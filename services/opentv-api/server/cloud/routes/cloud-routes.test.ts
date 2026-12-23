import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import { sanitizeSafeText } from '../../../../../packages/opentv-contracts/text-sanitize.ts';
import { cloudPrefix, type WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { InteractiveStoryDocument } from '../../../../../packages/opentv-shared/interactive-types.ts';
import { digest, type Amr } from '../auth/amr.ts';
import type { CloudEnv } from '../auth/session.ts';
import { Denied } from '../pilot/access.ts';
import { media as pilotMedia, normalizeCloudCatalogRow, resolveCloudTextModels } from '../pilot/media.ts';
import { canonicalQuoteNodeScope, parseQuoteNodeScope, planQuotedSteps, quotes } from '../pilot/quotes.ts';
import type { Storage } from '../storage/index.ts';
import type { Transport } from '../workers/gen/queue.ts';
import { stores } from './assets/media.ts';
import { generation } from './generation/index.ts';
import { interactive, projectInteractive } from './interactive/index.ts';
import { projects } from './projects/index.ts';

const TEST_ACTOR: WorkspaceActor = {
  appUserId: 'u-1',
  workspaceId: 'ws-1',
  memberId: 'm-1',
  role: 'owner',
  writable: true,
};

function withActor(app: Hono<CloudEnv>, sessionSecret = 'session-secret-123456') {
  app.use('*', async (c, next) => {
    c.set('actor', TEST_ACTOR);
    c.set('sessionSecret', sessionSecret);
    await next();
  });
  return app;
}

describe('OpenTV Cloud Routes Integration (T1-02, T1-04, T1-05, T1-06, T1-08)', () => {
  it('T1-02 + T1-05 + T1-08: mounts all 15+ project-scoped interactive endpoints without hijacking /projects/:project or /projects/templates, updates project aspectRatio, defaults Canvas N, and serves Sculta presets', async () => {
    const stories = new Map<string, { project_id: string; story_id: string; draft: Record<string, unknown> }>();
    const canvasesByProject = new Map<string, Array<{ id: string; graph: Record<string, unknown>; nodePositions: Record<string, unknown>; revision: string }>>([
      ['p1', [{ id: 'c1', graph: { name: 'Canvas 1', nodes: [{ id: 'n1', type: 'image', data: { label: 'Opening', prompt: 'Rain' } }], edges: [] }, nodePositions: {}, revision: '1' }]],
    ]);
    const releases = new Map<string, Array<{ release_id: string; published_at: Date; revoked_at: Date | null; snapshot: Record<string, unknown> }>>();
    let projectTitle = 'Neon Drama';
    let deletedProjectId: string | null = null;
    let updatedAspectRatio: string | null = null;

    const fakeStorage = {
      async signGet(key: string) {
        return `https://signed.example.test/${encodeURIComponent(key)}`;
      },
    } as unknown as Storage;

    const client = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects p')) {
          return String(params[1]) === 'p1'
            ? { rows: [{ owner_member_id: 'mem-1', visibility: 'team' }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        if (sql.includes('SELECT project_id AS id, title, title AS name') && sql.includes('FROM tv_projects')) {
          const projectId = String(params[1]);
          if (projectId !== 'p1') return { rows: [], rowCount: 0 };
          return { rows: [{ id: 'p1', title: projectTitle, name: projectTitle, createdAt: '2026-12-21T00:00:00.000Z' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_projects') && sql.includes('SET')) {
          if (String(params[1]) !== 'p1') return { rows: [], rowCount: 0 };
          if (typeof params[2] === 'string' && params[2].length > 0 && !sql.includes('SET active_canvas_id')) {
            projectTitle = params[2];
          }
          if (typeof params[3] === 'string' && params[3].length > 0) {
            updatedAspectRatio = params[3];
          }
          return {
            rows: [
              {
                id: String(params[1]),
                title: projectTitle,
                name: projectTitle,
                activeCanvasId: null,
                aspectRatio: updatedAspectRatio || '16:9',
                kind: null,
                createdAt: '2026-12-21T00:00:00.000Z',
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes('UPDATE tv_canvases') && sql.includes("'{aspectRatio}'")) {
          updatedAspectRatio = String(params[2]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_canvases SET graph=jsonb_set(graph,\'{nodes}\'')) {
          const list = canvasesByProject.get(String(params[1])) ?? [];
          const addedNode = params[3] as Record<string, unknown>;
          if (list[0]) {
            const nodes = Array.isArray(list[0].graph.nodes) ? [...(list[0].graph.nodes as unknown[])] : [];
            nodes.push(addedNode);
            list[0].graph = { ...list[0].graph, nodes };
          }
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          return String(params[1]) === 'p1'
            ? { rows: [{ owner_member_id: 'mem-1', visibility: 'team' }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        if ((sql.includes('SELECT 1 FROM tv_projects') || sql.includes('SELECT owner_member_id FROM tv_projects')) && sql.includes('FOR UPDATE')) {
          return String(params[1]) === 'p1'
            ? { rows: [{ '?column?': 1, owner_member_id: 'mem-1' }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        if (sql.includes('UPDATE tv_upload_sessions')) return { rows: [], rowCount: 0 };
        if (sql.includes('DELETE FROM tv_projects')) {
          deletedProjectId = String(params[1]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT graph FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2')) {
          const list = canvasesByProject.get(String(params[1])) ?? [];
          return { rows: list.map(item => ({ graph: item.graph })), rowCount: list.length };
        }
        if (sql.includes('INSERT INTO tv_canvases')) {
          const projectId = String(params[1]);
          const canvasId = String(params[2]);
          const graph = params[3] as Record<string, unknown>;
          const nodePositions = (params[4] ?? {}) as Record<string, unknown>;
          const list = canvasesByProject.get(projectId) ?? [];
          const created = { id: canvasId, graph, nodePositions, revision: '1' };
          list.push(created);
          canvasesByProject.set(projectId, list);
          return { rows: [created], rowCount: 1 };
        }
        if (sql.includes('SELECT canvas_id,graph,revision FROM tv_canvases') || sql.includes('SELECT canvas_id, graph, revision::text FROM tv_canvases')) {
          const list = canvasesByProject.get(String(params[1])) ?? [];
          const found = list[0];
          return found ? { rows: [{ canvas_id: found.id, graph: found.graph, revision: found.revision }], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        if (sql.includes('UPDATE tv_canvases SET graph=$4')) {
          const list = canvasesByProject.get(String(params[1])) ?? [];
          if (list[0]) {
            list[0].graph = params[3] as Record<string, unknown>;
            list[0].revision = String(Number(list[0].revision) + 1);
          }
          return { rows: [{ revision: list[0]?.revision ?? '2' }], rowCount: 1 };
        }
        if (sql.includes('SELECT 1 FROM tv_canvases')) {
          return { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        if (sql.includes('SELECT p.title, s.story_id, s.project_id, s.draft FROM tv_projects p')) {
          const projectFilter = params[1] as string | undefined;
          if (projectFilter && projectFilter !== 'p1') return { rows: [], rowCount: 0 };
          const matching = [...stories.values()].filter(s => !projectFilter || s.project_id === projectFilter);
          if (matching.length === 0) {
            return { rows: [{ title: projectTitle, story_id: null, project_id: 'p1', draft: null }], rowCount: 1 };
          }
          return {
            rows: matching.map(s => ({ title: projectTitle, story_id: s.story_id, project_id: s.project_id, draft: s.draft })),
            rowCount: matching.length,
          };
        }
        if (sql.includes('FROM tv_interactive_stories') && sql.includes('story_id=$2')) {
          const storyId = String(params[1]);
          const projectId = params[2] as string | undefined;
          const row = stories.get(storyId);
          if (!row || (projectId && row.project_id !== projectId)) return { rows: [], rowCount: 0 };
          return { rows: [{ ...row, owner_member_id: 'mem-1' }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_interactive_stories')) {
          const projectId = String(params[1]);
          const storyId = String(params[2]);
          const draft = params[3] as Record<string, unknown>;
          stories.set(storyId, { project_id: projectId, story_id: storyId, draft });
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_interactive_stories SET draft=$4')) {
          const projectId = String(params[1]);
          const storyId = String(params[2]);
          const draft = params[3] as Record<string, unknown>;
          const existing = stories.get(storyId);
          if (!existing || existing.project_id !== projectId) return { rows: [], rowCount: 0 };
          stories.set(storyId, { project_id: projectId, story_id: storyId, draft });
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('DELETE FROM tv_interactive_stories')) {
          stories.delete(String(params[1]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_interactive_releases')) {
          const storyId = String(params[1]);
          const releaseId = String(params[2]);
          const snapshot = params[3] as Record<string, unknown>;
          const now = new Date();
          const list = releases.get(storyId) ?? [];
          list.unshift({ release_id: releaseId, published_at: now, revoked_at: null, snapshot });
          releases.set(storyId, list);
          return { rows: [{ published_at: now }], rowCount: 1 };
        }
        if (sql.includes('SELECT release_id, published_at, revoked_at')) {
          const list = releases.get(String(params[1])) ?? [];
          return {
            rows: list.map(r => ({
              release_id: r.release_id,
              published_at: r.published_at,
              revoked_at: r.revoked_at,
              revision: r.snapshot.revision,
              version: 1,
            })),
            rowCount: list.length,
          };
        }
        if (sql.includes('UPDATE tv_interactive_releases SET revoked_at')) {
          const storyId = String(params[1]);
          const list = releases.get(storyId) ?? [];
          const revoked: Array<{ release_id: string }> = [];
          for (const entry of list) {
            if (!entry.revoked_at) {
              entry.revoked_at = new Date();
              revoked.push({ release_id: entry.release_id });
            }
          }
          return { rows: revoked, rowCount: revoked.length };
        }
        if (sql.includes('DELETE FROM tv_project_assets')) return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT 1')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };

    const db = {
      query: client.query.bind(client),
      connect: async () => client,
    } as unknown as Pool;
    stores.set(db, fakeStorage);

    const app = withActor(new Hono<CloudEnv>());
    // Exact route mounting order from server/cloud/routes/index.ts
    app.route(cloudPrefix + '/projects/:project/interactive', projectInteractive(db, 'https://preview.example.test'));
    app.route(cloudPrefix + '/projects', projects(db, async () => new Response('offline', { status: 503 })));
    app.route(cloudPrefix + '/interactive', interactive(db, 'https://preview.example.test'));

    // Verify zero hijacking of /projects/:project and /projects/templates
    const getProjRes = await app.request(cloudPrefix + '/projects/p1');
    assert.equal(getProjRes.status, 200);
    assert.equal(((await getProjRes.json()) as { project: { id: string } }).project.id, 'p1');

    const getTemplatesRes = await app.request(cloudPrefix + '/projects/templates');
    assert.equal(getTemplatesRes.status, 200);
    const tplBody = (await getTemplatesRes.json()) as { templates: Array<{ id: string }> };
    assert.ok(tplBody.templates.some(t => t.id === 'tpl-short-drama-9x16'));

    const patchAspectRes = await app.request(cloudPrefix + '/projects/p1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ aspectRatio: '16:9' }),
    });
    assert.equal(patchAspectRes.status, 200);
    assert.equal(updatedAspectRatio, '16:9');

    // T1-08: POST /projects/:project/canvases assigns readable Canvas N when name is omitted
    const newCanvasRes = await app.request(cloudPrefix + '/projects/p1/canvases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ graph: { nodes: [], edges: [] } }),
    });
    assert.equal(newCanvasRes.status, 201);
    const newCanvasBody = (await newCanvasRes.json()) as { id: string; graph: { name?: string } };
    assert.equal(newCanvasBody.graph.name, 'Canvas 2');

    // T1-02: Exercise all project-scoped interactive sub-endpoints 1:1 with frontend api/interactive.ts
    const base = `${cloudPrefix}/projects/p1/interactive`;

    // 1. GET /projects/:project/interactive
    const listRes = await app.request(base);
    assert.equal(listRes.status, 200);
    assert.deepEqual(((await listRes.json()) as { stories: unknown[] }).stories, []);

    // 2. POST /projects/:project/interactive (create from template)
    const createRes = await app.request(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'template', templateId: 'fork-road', title: 'Fork Road Test' }),
    });
    assert.equal(createRes.status, 201);
    let currentStory = ((await createRes.json()) as { story: InteractiveStoryDocument }).story;
    assert.equal(currentStory.projectId, 'p1');
    const storyBase = `${base}/${encodeURIComponent(currentStory.id)}`;
    const firstNodeId = currentStory.nodes[0].id;

    // 3. POST /projects/:project/interactive/import-canvas
    const importCanvasRes = await app.request(`${base}/import-canvas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId: 'c1', title: 'From Canvas' }),
    });
    assert.equal(importCanvasRes.status, 201);

    // 4. POST /projects/:project/interactive/import-manifest
    const importManifestRes = await app.request(`${base}/import-manifest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'From Manifest',
        manifest: currentStory,
      }),
    });
    assert.equal(importManifestRes.status, 201);

    // 5. GET /projects/:project/interactive/:story
    const getStoryRes = await app.request(storyBase);
    assert.equal(getStoryRes.status, 200);
    currentStory = ((await getStoryRes.json()) as { story: InteractiveStoryDocument }).story;

    // 6. PUT /projects/:project/interactive/:story
    const putStoryRes = await app.request(storyBase, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ story: { ...currentStory, title: 'Fork Road Saved' } }),
    });
    assert.equal(putStoryRes.status, 200);
    currentStory = ((await putStoryRes.json()) as { story: InteractiveStoryDocument }).story;
    assert.equal(currentStory.title, 'Fork Road Saved');

    // 7. POST /:story/swap-media
    const swapRes = await app.request(`${storyBase}/swap-media`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nodeId: firstNodeId,
        media: { kind: 'placeholder', durationMs: 6000, placeholderConfirmed: true },
      }),
    });
    assert.equal(swapRes.status, 200);

    // 8. POST /:story/revert-media
    const revertRes = await app.request(`${storyBase}/revert-media`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: firstNodeId }),
    });
    assert.equal(revertRes.status, 200);

    // 9. POST /:story/fix-timing
    const fixTimingRes = await app.request(`${storyBase}/fix-timing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: firstNodeId }),
    });
    assert.equal(fixTimingRes.status, 200);

    // 10. POST /:story/canvas-link
    const linkRes = await app.request(`${storyBase}/canvas-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: firstNodeId, canvasId: 'c1' }),
    });
    assert.equal(linkRes.status, 200);

    // 11. POST /:story/canvas-sync
    const syncRes = await app.request(`${storyBase}/canvas-sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: firstNodeId }),
    });
    assert.equal(syncRes.status, 200);

    // 12. POST /:story/validate
    const validateRes = await app.request(`${storyBase}/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(validateRes.status, 200);

    // 13. POST /:story/simulate
    const simulateRes = await app.request(`${storyBase}/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(simulateRes.status, 200);

    // 14. POST /:story/export
    const exportRes = await app.request(`${storyBase}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'html', allowPlaceholders: true }),
    });
    assert.equal(exportRes.status, 200);

    // 15. GET/POST/DELETE /:story/share
    const publishRes = await app.request(`${storyBase}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowPlaceholders: true }),
    });
    assert.equal(publishRes.status, 201);

    const shareStatusRes = await app.request(`${storyBase}/share`);
    assert.equal(shareStatusRes.status, 200);
    assert.ok(((await shareStatusRes.json()) as { active: unknown }).active);

    const unpublishRes = await app.request(`${storyBase}/share`, { method: 'DELETE' });
    assert.equal(unpublishRes.status, 200);

    // 16-18. POST /:story/generate-node, generate-batch, render-videos (all routed properly, never 404)
    const genNodeRes = await app.request(`${storyBase}/generate-node`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: firstNodeId, target: 'video' }),
    });
    assert.equal(genNodeRes.status, 402);

    const genBatchRes = await app.request(`${storyBase}/generate-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'video' }),
    });
    assert.equal(genBatchRes.status, 402);

    const renderRes = await app.request(`${storyBase}/render-videos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(renderRes.status, 422);

    // 19. DELETE /:story
    const delStoryRes = await app.request(storyBase, { method: 'DELETE' });
    assert.equal(delStoryRes.status, 200);

    // Verify DELETE /projects/p1 still reaches projects(db) without being hijacked
    const delProjRes = await app.request(cloudPrefix + '/projects/p1', { method: 'DELETE' });
    assert.equal(delProjRes.status, 204);
    assert.equal(deletedProjectId, 'p1');
  });

  it('T1-04: pilot/quotes.ts supports subset quote preview/confirm/retake and pilot/media.ts passes through AMR 4xx business errors', async () => {
    const graphText = JSON.stringify({
      nodes: [
        { id: 'shot-1', type: 'video', data: { model: 'happywan-i2v', durationSec: 5 } },
        { id: 'shot-2', type: 'video', data: { model: 'happywan-i2v', durationSec: 2 } },
        { id: 'shot-3', type: 'video', data: { model: 'happywan-i2v', durationSec: 4 } },
      ],
      edges: [],
    });
    let persistedNodeId: string | null = null;
    let storedQuote: Record<string, unknown> | undefined;
    const confirmedRuns = new Set<string>();
    const insertedJobNodeIds: string[] = [];

    const client = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          return { rows: [{ owner_member_id: TEST_ACTOR.memberId, visibility: 'team' }], rowCount: 1 };
        }
        if (sql.includes('SELECT graph::text, revision::text FROM tv_canvases')) {
          return { rows: [{ graph: graphText, revision: '1' }], rowCount: 1 };
        }
        if (sql.includes('SELECT auth_user_id FROM tv_auth_sessions')) {
          return { rows: [{ auth_user_id: 'auth-u-1' }], rowCount: 1 };
        }
        if (sql.includes('SELECT 1 FROM tv_canvases c') && sql.includes('JOIN tv_auth_sessions s')) {
          return { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_quote_confirmations')) {
          persistedNodeId = (params[9] as string | null) ?? null;
          storedQuote = { input_fingerprint: params[6], execution_id: params[7], video_resolutions: params[11] };
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('FROM tv_quote_confirmations q')) {
          return { rows: storedQuote ? [storedQuote] : [], rowCount: Number(Boolean(storedQuote)) };
        }
        if (sql.includes('SELECT 1 FROM tv_quote_confirmations')) {
          return { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_dag_runs')) {
          const runId = String(params[3]);
          if (confirmedRuns.has(runId)) return { rows: [], rowCount: 0 };
          confirmedRuns.add(runId);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_jobs')) {
          const nodeIds = params[4] as string[];
          insertedJobNodeIds.push(...nodeIds);
          return { rows: [], rowCount: nodeIds.length };
        }
        if (sql.includes('UPDATE tv_quote_confirmations SET reserved_cost')) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const db = { query: client.query.bind(client), connect: async () => client } as unknown as Pool;
    const amrStub = {
      async membership() {
        return TEST_ACTOR;
      },
    } as unknown as Amr;
    const mediaStub = {
      async models() {
        return [];
      },
      async catalog() {
        return pilotMedia({ AMR_API_INTERNAL_URL: 'https://media.invalid', AMR_INTERNAL_TOKEN: 'test' },
          async () => Response.json({ models: [{ model: 'happywan', kind: 'video' }] })
        ).catalog(TEST_ACTOR);
      },
      async estimate(_actor: WorkspaceActor, data: unknown) {
        const dur = Number((data as { durationSec?: number }).durationSec ?? 5);
        return BigInt(dur * 20);
      },
    };

    const app = withActor(new Hono<CloudEnv>(), 'browser-session-cookie');
    app.route('/', quotes(db, amrStub, mediaStub, 'quote-secret'));

    // Preview proper subset ['shot-2', 'shot-1']
    const previewRes = await app.request('/projects/p1/quote-confirmations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-sub',
        nodeIds: ['shot-2', 'shot-1'],
      }),
    });
    assert.equal(previewRes.status, 200);
    const card = (await previewRes.json()) as { quoteId: string; nodeId?: string; nodeIds?: string[]; baselineCost: string };
    assert.equal(card.nodeId, undefined, 'subset quote card must never leak internal subset:... scope in nodeId');
    assert.deepEqual(card.nodeIds, ['shot-1', 'shot-2']);
    assert.equal(card.baselineCost, '140');

    // Tampered subset on confirm -> 409 QUOTE_CHANGED
    const tamperConfirmRes = await app.request(`/projects/p1/quote-confirmations/${card.quoteId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-sub',
        nodeIds: ['shot-1', 'shot-3'],
      }),
    });
    assert.equal(tamperConfirmRes.status, 409);

    // Matching subset confirm -> 200, persists subset:shot-1,shot-2 in tv_quote_confirmations.node_id
    const confirmRes = await app.request(`/projects/p1/quote-confirmations/${card.quoteId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-sub',
        nodeIds: ['shot-1', 'shot-2'],
      }),
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(persistedNodeId, 'subset:shot-1,shot-2');
    assert.deepEqual(insertedJobNodeIds, ['shot-1', 'shot-2']);

    // Retake outside subset -> 400 INVALID_RETAKE
    const badRetakeRes = await app.request(`/projects/p1/quote-confirmations/${card.quoteId}/retakes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-sub',
        nodeIds: ['shot-1', 'shot-2'],
        requestId: 'retake-out',
        targetNodeId: 'shot-3',
      }),
    });
    assert.equal(badRetakeRes.status, 400);

    // Retake inside subset -> 200
    const okRetakeRes = await app.request(`/projects/p1/quote-confirmations/${card.quoteId}/retakes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-sub',
        nodeIds: ['shot-1', 'shot-2'],
        requestId: 'retake-in',
        targetNodeId: 'shot-2',
      }),
    });
    assert.equal(okRetakeRes.status, 200);

    // Direct pilot/media.ts verification: 4xx preserved & sanitized, 5xx -> 503 MEDIA_UNAVAILABLE
    const amrEnv = { AMR_API_INTERNAL_URL: 'https://amr.internal.test', AMR_INTERNAL_TOKEN: 'tok' };
    const media422 = pilotMedia(amrEnv, async () =>
      new Response(JSON.stringify({ code: 'invalid_resolution', message: '4K unsupported for model at https://internal.local/x' }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await assert.rejects(
      () => media422.estimate(TEST_ACTOR, { model: 'happywan-i2v', resolution: '4K' }),
      (err: unknown) => {
        assert.ok(err instanceof Denied);
        assert.equal(err.status, 422);
        assert.equal(err.message, 'INVALID_RESOLUTION');
        assert.doesNotMatch(err.detail ?? '', /internal\.local/);
        return true;
      },
    );

    const media500 = pilotMedia(amrEnv, async () => new Response('upstream boom', { status: 500 }));
    await assert.rejects(
      () => media500.estimate(TEST_ACTOR, { model: 'happywan-i2v' }),
      (err: unknown) => err instanceof Denied && err.status === 503 && err.message === 'MEDIA_UNAVAILABLE',
    );
  });

  it('T1-07b: whole-canvas quote confirmation excludes director nodes in built-in tpl-short-drama-9x16', async () => {
    const { BUILTIN_WORKFLOW_TEMPLATES } = await import('../../../../../packages/opentv-shared/builtin-workflow-templates.ts');
    const { adaptWorkflowTemplateForCloud } = await import('../pilot/media.ts');
    const tpl = BUILTIN_WORKFLOW_TEMPLATES.find((t) => t.id === 'tpl-short-drama-9x16');
    assert.ok(tpl, 'tpl-short-drama-9x16 must exist');
    const adapted = adaptWorkflowTemplateForCloud(tpl, []);
    let graphText = JSON.stringify({ nodes: adapted.nodes, edges: adapted.edges });
    const queuedNodes: string[] = [];
    const stagedNodes: string[] = [];

    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_canvases c') && sql.includes('JOIN tv_auth_sessions')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (sql.includes('INSERT INTO tv_quote_confirmations')) return { rows: [], rowCount: 1 };
        if (sql.includes('SELECT 1 FROM tv_quote_confirmations')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (sql.includes('INSERT INTO tv_dag_runs')) return { rows: [], rowCount: 1 };
        if (sql.includes('INSERT INTO tv_jobs')) {
          queuedNodes.push(...(params[4] as string[]));
          return { rows: [], rowCount: (params[4] as string[]).length };
        }
        if (sql.includes('SELECT job_id, node_id FROM tv_jobs')) {
          return { rows: queuedNodes.map((n, i) => ({ job_id: `job-${i}`, node_id: n })), rowCount: queuedNodes.length };
        }
        if (sql.includes('SELECT COALESCE(max(order_seq)')) return { rows: [{ seq: '0' }], rowCount: 1 };
        if (sql.includes('INSERT INTO tv_video_orders')) {
          stagedNodes.push(String(params[3]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT 1 FROM tv_dag_runs')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (sql.includes('FROM tv_jobs j JOIN tv_dag_runs r')) {
          return {
            rows: queuedNodes.map((n, i) => ({
              id: `job-${i}`,
              runId: 'r1',
              projectId: 'p1',
              canvasId: 'c1',
              nodeId: n,
              status: 'queued',
            })),
            rowCount: queuedNodes.length,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const db = {
      async connect() {
        return mockClient;
      },
      async query(sql: string) {
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          return { rows: [{ owner_member_id: TEST_ACTOR.memberId, visibility: 'team' }], rowCount: 1 };
        }
        if (sql.includes('SELECT graph::text, revision::text FROM tv_canvases')) {
          return { rows: [{ graph: graphText, revision: '1' }], rowCount: 1 };
        }
        if (sql.includes('SELECT auth_user_id FROM tv_auth_sessions')) {
          return { rows: [{ auth_user_id: 'auth-u-1' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as Pool;
    const amrStub = {
      async membership() {
        return TEST_ACTOR;
      },
    } as unknown as Amr;
    const mediaStub = {
      async models() {
        return [];
      },
      async catalog() {
        return pilotMedia({ AMR_API_INTERNAL_URL: 'https://amr.test', AMR_INTERNAL_TOKEN: 'tok' },
          async () => Response.json({ models: [{ model: 'byteplus-tts-2', kind: 'audio_speech', voices: ['catalog-voice'] }] })
        ).catalog(TEST_ACTOR);
      },
      async estimate() {
        return 10n;
      },
    };
    let savedPlanSteps = 0;
    const busStub = {
      async save(_ws: string, _run: string, plan: { steps: { nodeId: string; body: string }[] }) {
        savedPlanSteps = plan.steps.length;
        assert.equal(JSON.parse(plan.steps.find(step => step.nodeId === 'n-tts-1')!.body).voice, 'catalog-voice');
      },
      async load() {
        return { sessionHash: 's', steps: [] };
      },
      async enqueue() {},
      queue: { async remove() {} },
      client: { async publish() {} },
    };

    const app = withActor(new Hono<CloudEnv>(), 'browser-session-cookie');
    app.route('/', quotes(db, amrStub, mediaStub, 'quote-secret', () => busStub as never));

    const previewRes = await app.request('/projects/p1/quote-confirmations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId: 'c1', expectedRevision: '1', batchId: 'b-tpl' }),
    });
    assert.equal(previewRes.status, 200);
    const card = (await previewRes.json()) as { quoteId: string; pricedNodeIds: string[] };
    assert.ok(!card.pricedNodeIds.includes('n-director'), 'director node must be excluded from whole-canvas quote');
    assert.ok(card.pricedNodeIds.length > 0, 'template must still price real media generation nodes');

    const confirmRes = await app.request(`/projects/p1/quote-confirmations/${card.quoteId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId: 'c1', expectedRevision: '1', batchId: 'b-tpl' }),
    });
    assert.equal(confirmRes.status, 200);
    assert.ok(!stagedNodes.includes('n-director'), 'director node must not be staged as a generation order');
    assert.ok(stagedNodes.includes('n-editor'), 'wired editor node must be staged as a 0-credit final stitch step');
    assert.equal(savedPlanSteps, card.pricedNodeIds.length + 1);

    // Scoped incremental / Run-From-Here quote with [priced video node, renderable editor node]
    queuedNodes.length = 0;
    stagedNodes.length = 0;
    let scopedSteps: Array<{ nodeId: string; parents: string[]; body: string }> = [];
    const origSave = busStub.save;
    busStub.save = async (_ws: string, _run: string, plan: { steps: Array<{ nodeId: string; parents: string[]; body: string }> }) => {
      scopedSteps = plan.steps;
    };
    const firstVideoNode = adapted.nodes.find((n) => n.type === 'video' && typeof n.data.model === 'string')!;
    assert.ok(firstVideoNode, 'adapted template must contain a priced video node');
    const previewScope = () => app.request('/projects/p1/quote-confirmations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-scoped-editor',
        nodeIds: [firstVideoNode.id, 'n-editor'],
      }),
    });
    // Only the video and editor will run. The keyframe must already have an output.
    const missing = await previewScope();
    assert.equal(missing.status, 400);
    assert.match(await missing.text(), /MISSING_UPSTREAM_ASSET/);
    assert.deepEqual(stagedNodes, []);
    const graph = JSON.parse(graphText);
    graph.nodes.find((n: { id: string }) => n.id === 'n-keyframe-1').data.outputAssets = [{ id: 'keyframe-image', kind: 'image' }];
    graphText = JSON.stringify(graph);
    const scopedPreviewRes = await previewScope();
    assert.equal(scopedPreviewRes.status, 200);
    const scopedCard = (await scopedPreviewRes.json()) as {
      quoteId: string;
      baselineCost: string;
      nodeId?: string;
      nodeIds?: string[];
      pricedNodeIds: string[];
    };
    assert.equal(scopedCard.baselineCost, '10', 'only the priced video node incurs credit cost; editor is 0 credits');
    assert.deepEqual(scopedCard.pricedNodeIds, [firstVideoNode.id]);
    assert.equal(
      scopedCard.nodeId,
      firstVideoNode.id,
      'canonical billable quote scope excludes non-billable editor to match internal preview/produce (OPEND-8556)',
    );

    const scopedConfirmRes = await app.request(`/projects/p1/quote-confirmations/${scopedCard.quoteId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b-scoped-editor',
        nodeIds: [firstVideoNode.id, 'n-editor'],
      }),
    });
    assert.equal(scopedConfirmRes.status, 200);
    assert.deepEqual(queuedNodes, [firstVideoNode.id, 'n-editor']);
    assert.deepEqual(stagedNodes, [firstVideoNode.id, 'n-editor']);
    const editorStep = scopedSteps.find((s) => s.nodeId === 'n-editor');
    assert.ok(editorStep, 'scoped run must include n-editor in DAG plan');
    assert.deepEqual(editorStep!.parents, [firstVideoNode.id], 'n-editor must wait on the newly queued clip before stitching');
    busStub.save = origSave;
  });

  it('T1-08: generation SSE stream emits graceful event: reconnect before expiry', async () => {
    class FakeSubscriber extends EventEmitter {
      async psubscribe() {}
      disconnect() {}
    }
    const fakeBus = {
      client: {
        duplicate: () => new FakeSubscriber(),
      },
    } as unknown as Transport;

    const genApp = withActor(new Hono<CloudEnv>());
    const sseDb = {
      async query(sql: string) {
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          return { rows: [{ owner_member_id: TEST_ACTOR.memberId, visibility: 'team' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as Pool;
    genApp.route('/generation', generation(sseDb, fakeBus, { sseMaxLifetimeMs: 25, sseHeartbeatMs: 1000 }));

    const sseRes = await genApp.request('/generation/events?projectId=p1');
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.match(sseText, /: connected/);
    assert.match(sseText, /event: reconnect/);
    assert.match(sseText, /"type":"reconnect"/);
    assert.match(sseText, /retry: 1000/);
  });

  it('T1-08b: team workspace SSE /events filters out private project, unowned adapt-studio, unscoped, and downgraded events', async () => {
    const teamActor = {
      ...TEST_ACTOR,
      workspaceId: 'ws-team-sse',
      workspaceType: 'team' as const,
      memberId: 'mem-teammate',
      appUserId: 'usr-teammate',
      role: 'editor' as const,
      writable: true,
    };
    const projectMeta = new Map<string, { owner_member_id: string; visibility: 'private' | 'team' }>([
      ['priv-other', { owner_member_id: 'mem-owner', visibility: 'private' }],
      ['team-shared', { owner_member_id: 'mem-owner', visibility: 'team' }],
      ['priv-mine', { owner_member_id: 'mem-teammate', visibility: 'private' }],
    ]);
    const jobOwners = new Map<string, string>([
      ['job-other-adapt', 'mem-owner'],
      ['job-my-adapt', 'mem-teammate'],
    ]);
    const sseDb = {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          const row = projectMeta.get(String(params[1]));
          const wsType = String(params[2]);
          const memberId = String(params[3]);
          const readable = row && (wsType !== 'team' || row.owner_member_id === memberId || row.visibility === 'team');
          return { rows: readable ? [row] : [], rowCount: readable ? 1 : 0 };
        }
        if (sql.includes('FROM tv_jobs WHERE workspace_id = $1 AND job_id = $2 AND amr_workspace_member_id = $3')) {
          const ok = jobOwners.get(String(params[1])) === String(params[2]);
          return { rows: ok ? [{ '?column?': 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as Pool;

    let activeSubscriber: EventEmitter | null = null;
    class ControlledSubscriber extends EventEmitter {
      async psubscribe() {
        activeSubscriber = this;
        const prefix = `tv:events:ws:${teamActor.workspaceId}:`;
        setTimeout(() => {
          this.emit('pmessage', prefix + '*', prefix + 'proj:priv-other', JSON.stringify({ type: 'job:progress', projectId: 'priv-other', jobId: 'j-secret' }));
          this.emit('pmessage', prefix + '*', prefix + 'proj:team-shared', JSON.stringify({ type: 'job:progress', projectId: 'team-shared', jobId: 'j-team' }));
          this.emit('pmessage', prefix + '*', prefix + 'proj:priv-mine', JSON.stringify({ type: 'canvas:updated', projectId: 'priv-mine' }));
          this.emit('pmessage', prefix + '*', prefix + 'proj:adapt-studio', JSON.stringify({ type: 'job:progress', projectId: 'adapt-studio', jobId: 'job-other-adapt' }));
          this.emit('pmessage', prefix + '*', prefix + 'proj:adapt-studio', JSON.stringify({ type: 'job:progress', projectId: 'adapt-studio', jobId: 'job-my-adapt' }));
          this.emit('pmessage', prefix + '*', prefix + 'unscoped:topic', JSON.stringify({ type: 'internal', secret: true }));
        }, 5);
      }
      disconnect() {}
    }

    const fakeBus = { client: { duplicate: () => new ControlledSubscriber() } } as unknown as Transport;
    const genApp = new Hono<CloudEnv>();
    genApp.use('*', async (c, next) => {
      c.set('actor', teamActor);
      await next();
    });
    genApp.route('/generation', generation(sseDb, fakeBus, { sseMaxLifetimeMs: 60, sseHeartbeatMs: 1000 }));

    // 1. Workspace-wide /events stream (no projectId, as opened by CloudStudio.tsx)
    const wsRes = await genApp.request('/generation/events');
    assert.equal(wsRes.status, 200);
    const wsText = await wsRes.text();
    assert.ok(activeSubscriber);
    assert.doesNotMatch(wsText, /priv-other/);
    assert.doesNotMatch(wsText, /j-secret/);
    assert.doesNotMatch(wsText, /job-other-adapt/);
    assert.doesNotMatch(wsText, /"secret":true/);
    assert.match(wsText, /"projectId":"team-shared"/);
    assert.match(wsText, /"projectId":"priv-mine"/);
    assert.match(wsText, /"jobId":"job-my-adapt"/);

    // 2. Project-scoped /events stream blocks mid-stream team -> private visibility downgrade
    class DowngradeSubscriber extends EventEmitter {
      async psubscribe() {
        const prefix = `tv:events:ws:${teamActor.workspaceId}:`;
        setTimeout(() => {
          this.emit('pmessage', prefix + '*', prefix + 'proj:team-shared', JSON.stringify({ type: 'job:progress', projectId: 'team-shared', seq: 1 }));
        }, 5);
        setTimeout(() => {
          projectMeta.set('team-shared', { owner_member_id: 'mem-owner', visibility: 'private' });
          this.emit('pmessage', prefix + '*', prefix + 'proj:team-shared', JSON.stringify({ type: 'job:progress', projectId: 'team-shared', seq: 2 }));
        }, 25);
      }
      disconnect() {}
    }
    const downgradeApp = new Hono<CloudEnv>();
    downgradeApp.use('*', async (c, next) => {
      c.set('actor', teamActor);
      await next();
    });
    downgradeApp.route('/generation', generation(sseDb, { client: { duplicate: () => new DowngradeSubscriber() } } as unknown as Transport, { sseMaxLifetimeMs: 70, sseHeartbeatMs: 1000 }));
    const scopedRes = await downgradeApp.request('/generation/events?projectId=team-shared');
    assert.equal(scopedRes.status, 200);
    const scopedText = await scopedRes.text();
    assert.match(scopedText, /"seq":1/);
    assert.doesNotMatch(scopedText, /"seq":2/);
  });

  it('hardening: sanitizes URIs/401/5xx/truncated JSON, preserves quote reference & transitive dependencies, and validates 4:3/3:4 project aspect ratios', async () => {
    // 1. Shared sanitizeSafeText redacts postgres/redis/s3 URIs, Basic/Bearer/API keys, and internal env var names
    const cleanText = sanitizeSafeText('connect postgres://user:pass@db.internal:5432/tv redis://:pw@cache:6379 s3://bucket/k Basic abc123 sk-secret123456789 AMR_INTERNAL_TOKEN');
    assert.doesNotMatch(cleanText, /postgres:|redis:|s3:|user:pass|abc123|sk-secret|AMR_INTERNAL_TOKEN/);

    // 2. pilot/media.ts maps upstream 401 -> 503 MEDIA_UPSTREAM_AUTH_FAILED with static fallback detail (never raw upstream code/message) and drops truncated JSON fragments
    const amrEnv = { AMR_API_INTERNAL_URL: 'https://amr.internal.test', AMR_INTERNAL_TOKEN: 'tok' };
    const media401 = pilotMedia(amrEnv, async () =>
      new Response(JSON.stringify({ code: 'INVALID_INTERNAL_SECRET', message: 'bad internal token xyz' }), { status: 401, headers: { 'content-type': 'application/json' } }),
    );
    await assert.rejects(
      () => media401.estimate(TEST_ACTOR, { model: 'happywan-i2v' }),
      (err: unknown) =>
        err instanceof Denied
        && err.status === 503
        && err.message === 'MEDIA_UPSTREAM_AUTH_FAILED'
        && !String(err.detail ?? '').includes('bad internal token'),
    );
    const truncatedJson = '{"error":{"message":"' + 'x'.repeat(5000);
    const mediaTrunc = pilotMedia(amrEnv, async () =>
      new Response(truncatedJson, { status: 422, headers: { 'content-type': 'application/json' } }),
    );
    await assert.rejects(
      () => mediaTrunc.estimate(TEST_ACTOR, { model: 'happywan-i2v' }),
      (err: unknown) => err instanceof Denied && err.status === 422 && !String(err.detail ?? '').startsWith('{'),
    );
    const media500 = pilotMedia(amrEnv, async (_, init) =>
      !init?.body ? Response.json({ models: [] }) : new Response(
        JSON.stringify({ code: 'model_unpriced', message: 'No pricing rule for model at https://amr.internal/p' }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      ),
    );
    await assert.rejects(
      () => media500.estimate(TEST_ACTOR, { model: 'happywan-i2v' }),
      (err: unknown) =>
        err instanceof Denied
        && err.status === 409
        && err.message === 'MODEL_UNPRICED'
        && String(err.detail ?? '').includes('Pricing is temporarily unavailable')
        && !String(err.detail ?? '').includes('amr.internal'),
    );

    // 3. canonicalQuoteNodeScope & parseQuoteNodeScope fail closed on nodeIds: [], non-array, malformed subset:
    assert.throws(() => canonicalQuoteNodeScope(undefined, [], ['n1']), (err: unknown) => err instanceof Denied && err.status === 400);
    assert.throws(() => canonicalQuoteNodeScope('subset:a,b', undefined, ['a', 'b']), (err: unknown) => err instanceof Denied && err.status === 400);
    assert.throws(() => parseQuoteNodeScope('subset:'), (err: unknown) => err instanceof Denied && err.status === 400);
    assert.throws(() => parseQuoteNodeScope('subset:a,,b'), (err: unknown) => err instanceof Denied && err.status === 400);

    // 4. planQuotedSteps keeps unpriced reference/director/editor nodes intact and preserves transitive A -> B -> C order
    const chainGraph = {
      nodes: [
        { id: 'txt-1', type: 'text' as const, position: { x: 0, y: 0 }, data: { nodeType: 'text' as const, status: 'idle' as const, label: 'Brief', prompt: 'Hero enters' } },
        { id: 'ref-img', type: 'image' as const, position: { x: 0, y: 0 }, data: { nodeType: 'image' as const, status: 'idle' as const, label: 'Uploaded ref', outputUrl: 'https://cdn.example/ref.png' } },
        { id: 'n-a', type: 'image' as const, position: { x: 0, y: 0 }, data: { nodeType: 'image' as const, status: 'idle' as const, label: 'A', model: 'nano-banana-3', prompt: 'Frame A' } },
        { id: 'n-b', type: 'video' as const, position: { x: 0, y: 0 }, data: { nodeType: 'video' as const, status: 'idle' as const, label: 'B', model: 'happywan', prompt: 'Clip B', durationSec: 5 } },
        { id: 'n-c', type: 'video' as const, position: { x: 0, y: 0 }, data: { nodeType: 'video' as const, status: 'idle' as const, label: 'C', model: 'happywan', prompt: 'Clip C', durationSec: 5 } },
        { id: 'ed-1', type: 'editor' as const, position: { x: 0, y: 0 }, data: { nodeType: 'editor' as const, status: 'idle' as const, label: 'Timeline' } },
      ],
      edges: [
        { id: 'e0', source: 'txt-1', target: 'n-a' },
        { id: 'e1', source: 'ref-img', target: 'n-a' },
        { id: 'e2', source: 'n-a', target: 'n-b' },
        { id: 'e3', source: 'n-b', target: 'n-c' },
        { id: 'e4', source: 'n-c', target: 'ed-1' },
      ],
    };
    const fullSteps = planQuotedSteps(chainGraph, new Set(['n-a', 'n-b', 'n-c']));
    assert.deepEqual(fullSteps.map(s => s.nodeId), ['n-a', 'n-b', 'n-c']);
    assert.deepEqual(fullSteps[0].parents, []);
    assert.deepEqual(fullSteps[1].parents, ['n-a']);
    assert.deepEqual(fullSteps[2].parents, ['n-b']);

    const subsetSteps = planQuotedSteps(chainGraph, new Set(['n-a', 'n-c']));
    assert.deepEqual(subsetSteps.map(s => s.nodeId), ['n-a', 'n-c']);
    assert.deepEqual(subsetSteps[1].parents, ['n-a'], 'subset {A, C} must retain transitive parent A via unquoted B');

    // 5. POST /generation/.../run sanitizes 503 errors without leaking raw PG/Redis URIs
    const failingGenDb = {
      async query() {
        throw new Error('ECONNREFUSED postgres://secret:pass@db.internal:5432/tv');
      },
      async connect() {
        throw new Error('ECONNREFUSED postgres://secret:pass@db.internal:5432/tv');
      },
    } as unknown as Pool;
    const genApp = withActor(new Hono<CloudEnv>());
    genApp.route('/generation', generation(failingGenDb, {} as unknown as Transport));

    const fail503 = await genApp.request('/generation/projects/p1/canvases/c1/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quoteId: 'q1' }),
    });
    assert.equal(fail503.status, 503);
    const body503 = (await fail503.json()) as { message?: string };
    assert.doesNotMatch(body503.message ?? '', /ECONNREFUSED|postgres|secret/);

    // 6. POST /projects preserves aspectRatio (incl. 4:3/3:4) & kind in initial canvas graph; PATCH /projects returns 404 atomically on unknown canvasId
    let insertedCanvasGraph: Record<string, unknown> | null = null;
    let projectTitleMutated = false;
    const projectTxClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('INSERT INTO tv_projects')) {
          return { rows: [{ id: 'p-16x9', title: params[3], name: params[3], createdAt: '2026-01-01T00:00:00Z' }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_canvases')) {
          insertedCanvasGraph = params[3] as Record<string, unknown>;
          return { rows: [{ id: 'c-16x9', revision: '1', graph: insertedCanvasGraph, nodePositions: {} }], rowCount: 1 };
        }
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects p')) {
          return { rows: [{ owner_member_id: 'mem-1', visibility: 'team' }], rowCount: 1 };
        }
        if (sql.includes('SELECT 1 FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3')) {
          return params[2] === 'c-missing' ? { rows: [], rowCount: 0 } : { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_projects SET title')) {
          projectTitleMutated = true;
          return { rows: [{ id: params[1], title: params[2], name: params[2], createdAt: '2026-01-01T00:00:00Z' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const projDb = {
      connect: async () => projectTxClient,
      query: projectTxClient.query.bind(projectTxClient),
    } as unknown as Pool;
    const projApp = withActor(new Hono<CloudEnv>());
    projApp.route('/projects', projects(projDb));

    const create16x9 = await projApp.request('/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Seedance Widescreen', aspectRatio: '16:9', kind: 'video' }),
    });
    assert.equal(create16x9.status, 201);
    const created16x9 = (await create16x9.json()) as { project: { aspectRatio?: string; kind?: string }; canvas: { graph?: { aspectRatio?: string; projectKind?: string } } };
    assert.equal(created16x9.project.aspectRatio, '16:9');
    assert.equal(created16x9.project.kind, 'video');
    assert.equal((insertedCanvasGraph as { aspectRatio?: string } | null)?.aspectRatio, '16:9');
    assert.equal((insertedCanvasGraph as { projectKind?: string } | null)?.projectKind, 'video');

    const create4x3 = await projApp.request('/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Classic 4:3 Drama', aspectRatio: '4:3', kind: 'short-drama' }),
    });
    assert.equal(create4x3.status, 201, 'POST /projects must accept client-supported 4:3 aspect ratio');
    assert.equal((insertedCanvasGraph as { aspectRatio?: string } | null)?.aspectRatio, '4:3');

    const create3x4 = await projApp.request('/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Portrait 3:4 Clip', aspectRatio: '3:4', kind: 'video' }),
    });
    assert.equal(create3x4.status, 201, 'POST /projects must accept client-supported 3:4 aspect ratio');
    assert.equal((insertedCanvasGraph as { aspectRatio?: string } | null)?.aspectRatio, '3:4');

    const patchMissingCanvas = await projApp.request('/projects/p-16x9', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Should Not Commit', aspectRatio: '1:1', canvasId: 'c-missing' }),
    });
    assert.equal(patchMissingCanvas.status, 404);
    assert.equal(projectTitleMutated, false, 'unknown canvasId must abort PATCH atomically before mutating project title');
  });
});

it('rejects a missing upstream image or malformed graph during preview before calling AMR', async () => {
  const graph = {
    nodes: [
      { id: 'hero', type: 'image', data: { model: 'nano-banana-3' } },
      { id: 'shot', type: 'image', data: { model: 'nano-banana-3' } },
    ],
    edges: [{ source: 'hero', target: 'shot' }],
  };
  const db = { query: async () => ({ rows: [{ graph: JSON.stringify(graph), revision: '1' }] }) } as unknown as Pool;
  const pricing = pilotMedia({}, async () => { throw new Error('Unexpected AMR request'); });
  const app = withActor(new Hono<CloudEnv>());
  app.route('/', quotes(db, {} as Amr, { ...pricing, catalog: async () => [normalizeCloudCatalogRow({ model: 'nano-banana-3', kind: 'image' }, {})!] }, 'fixture'));
  const preview = () => app.request('/projects/p1/quote-confirmations', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ canvasId: 'c1', expectedRevision: '1', batchId: 'batch', nodeId: 'shot' }),
  });
  const missing = await preview();
  assert.equal(missing.status, 400);
  assert.match((await missing.json() as { message: string }).message, /Generate the upstream image/);
  graph.edges[0].source = 'unknown';
  const invalid = await preview();
  assert.equal(invalid.status, 422);
  assert.match((await invalid.json() as { message: string }).message, /canvas connections/);
});

it('returns the same actionable media errors for Studio preview and confirmation before any write', async () => {
  for (const [code, status] of [
    ['INVALID_GRAPH', 422], ['MISSING_UPSTREAM_ASSET', 400], ['INVALID_RESOLUTION', 400],
    ['MODEL_UNPRICED', 409], ['INSUFFICIENT_BALANCE', 402], ['MEDIA_UNAVAILABLE', 503],
  ] as const) {
    const graph = {
      nodes: [
        { id: 'image', type: 'image', data: { model: 'nano-banana-3' } },
        { id: 'shot', type: 'video', data: {
          model: 'kling-4.5-preview', durationSec: 5, prompt: 'rain',
          ...(code === 'INVALID_RESOLUTION' ? { resolution: '720p' } : {}),
        } },
      ],
      edges: code === 'INVALID_GRAPH' ? [{ source: 'shot', target: 'image' }, { source: 'image', target: 'shot' }]
        : code === 'MISSING_UPSTREAM_ASSET' ? [{ source: 'image', target: 'shot' }] : [],
    };
    const db = { query: async () => ({ rows: [{ graph: JSON.stringify(graph), revision: '1' }] }) } as unknown as Pool;
    const pricing = pilotMedia({ AMR_API_INTERNAL_URL: 'https://media.invalid', AMR_INTERNAL_TOKEN: 'test' }, async (_, init) => {
      if (code === 'MEDIA_UNAVAILABLE') return Response.json({}, { status: 503 });
      if (!init?.body) return Response.json({ models: [
        { model: 'kling-4.5-preview', kind: 'video', capabilities: { resolutions: ['1080p', '480p'] } },
      ] });
      return Response.json({ error: { code: code.toLowerCase(), message: 'Provider detail' } }, { status: status === 409 ? 500 : status });
    });
    const app = withActor(new Hono<CloudEnv>());
    app.route('/', quotes(db, {} as Amr, pricing, 'fixture'));
    for (const suffix of ['', '/previous/confirm']) {
      const res = await app.request('/projects/p1/quote-confirmations' + suffix, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ canvasId: 'c1', expectedRevision: '1', batchId: 'batch', nodeId: 'shot' }),
      });
      assert.equal(res.status, status, code);
      assert.equal((await res.json() as { error: string }).error, code);
    }
  }
});

for (const [type, model] of [['video', 'happywan'], ['image', 'libtv/image']] as const) {
  for (const failure of ['empty', 'text-only', 'offline']) {
    it(`stops Studio preview and confirmation for ${model} when the catalog is ${failure}`, async () => {
      const graph = { nodes: [{ id: 'shot', type, data: { model, durationSec: 5, prompt: 'rain' } }], edges: [] };
      const db = { query: async () => ({ rows: [{ graph: JSON.stringify(graph), revision: '1' }] }) } as unknown as Pool;
      let estimates = 0;
      const app = withActor(new Hono<CloudEnv>());
      app.route('/', quotes(db, {} as Amr, {
        async catalog() {
          if (failure === 'offline') throw new Error('upstream unavailable');
          return failure === 'empty' ? [] : resolveCloudTextModels({});
        },
        async estimate() { estimates++; return 10n; },
      }, 'fixture'));
      for (const suffix of ['', '/previous/confirm']) {
        const res = await app.request('/projects/p1/quote-confirmations' + suffix, {
          method: 'POST', body: JSON.stringify({ canvasId: 'c1', expectedRevision: '1', batchId: 'batch' }),
        });
        assert.equal(res.status, 503);
        const body = await res.json() as { error: string; message: string };
        assert.equal(body.error, 'MEDIA_UNAVAILABLE');
        assert.match(body.message, /retry/i);
      }
      assert.equal(estimates, 0);
    });
  }
}
