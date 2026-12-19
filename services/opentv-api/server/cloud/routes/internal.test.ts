import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import {
  INTERNAL_SERVICE_TOKEN_HEADER,
  type TvCanvasGraphDocument,
} from '../../../../../packages/opentv-contracts/index.ts';
import { internalSuperAgentRoutes } from './internal.ts';
import { fingerprint as pilotQuoteFingerprint } from '../pilot/quotes.ts';
import { pilot as openTvPilotRouter } from '../pilot/index.ts';

describe('OpenTV Internal SuperAgent Contract #2 Routes & Legacy Pilot Deprecation', () => {
  it('enforces token auth, AI output-slot rejection, quote confirmation + <=20% retake cap, interactive upsert guards, and deprecates legacy tv_* for SuperAgent', async () => {
    const token = 'test-internal-service-token-1234567890';
    const graph: TvCanvasGraphDocument = {
      aspectRatio: '9:16',
      nodes: [{ id: 'shot-1', type: 'video', data: { prompt: 'Scene', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 100 } }],
      edges: [],
    };
    // Simulate PostgreSQL jsonb::text formatting (spaces + length-first key order)
    const pgGraphText = '{ "edges": [], "nodes": [ { "id": "shot-1", "data": { "model": "happywan-i2v", "prompt": "Scene", "durationSec": 5, "estimatedCredits": 100 }, "type": "video" } ], "aspectRatio": "9:16" }';
    const fp = pilotQuoteFingerprint('p1', { canvasId: 'c1', expectedRevision: '1', batchId: 'b1' }, pgGraphText);
    const expectedTupleHash = createHash('sha256')
      .update(JSON.stringify(['p1', 'c1', '1', 'b1', null, pgGraphText]))
      .digest('hex');
    assert.equal(fp, expectedTupleHash, 'pilot/quotes.ts fingerprint must match canonical 6-tuple SHA-256 over raw graph::text');

    let quoteConfirmedInDb = false;
    let reservedCost = 0n;
    const insertedJobs: string[] = [];
    let persistedAspectRatio: string | undefined;
    const interactiveWrites: Array<{ projectId: string; storyId: string }> = [];
    const interactiveRows = new Map<string, { project_id: string; story_id: string; draft: Record<string, unknown> }>([
      ['story-existing', { project_id: 'p1', story_id: 'story-existing', draft: { title: 'Ep 1', startNodeId: 's1', nodes: [] } }],
      ['story-other-proj', { project_id: 'p-other', story_id: 'story-other-proj', draft: { title: 'Other', startNodeId: 's1', nodes: [] } }],
    ]);

    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('INSERT INTO tv_projects')) {
          return { rows: [{ id: 'p-ar', title: String(params[2]), name: String(params[2]), createdAt: new Date() }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_canvases')) {
          return { rows: [{ id: 'c-ar', revision: '1', graph: { name: 'Canvas 1' } }], rowCount: 1 };
        }
        if (sql.includes("jsonb_build_object('aspectRatio'")) {
          persistedAspectRatio = String(params[3]);
          return { rows: [{ revision: '2' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_canvases') && sql.includes('FOR SHARE')) {
          return { rows: [{ graph, graph_text: pgGraphText, revision: '1' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_quote_confirmations') && sql.includes('FOR UPDATE')) {
          if (!quoteConfirmedInDb) return { rows: [], rowCount: 0 };
          return {
            rows: [{ input_fingerprint: fp, baseline_cost: '100', reserved_cost: String(reservedCost), execution_id: fp }],
            rowCount: 1,
          };
        }
        if (sql.includes('INSERT INTO tv_dag_runs')) {
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_quote_confirmations SET reserved_cost')) {
          const cost = BigInt(String(params[4]));
          if (cost <= 0n || cost > 100n / 5n - reservedCost) return { rows: [], rowCount: 0 };
          reservedCost += cost;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_jobs')) {
          insertedJobs.push(String(params[1]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT job_id FROM tv_jobs')) {
          return { rows: insertedJobs.map(id => ({ job_id: id })), rowCount: insertedJobs.length };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };

    const mockPool = {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('SELECT title FROM tv_projects')) {
          return { rows: [{ title: 'Demo TV' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_canvases')) {
          return { rows: [{ canvas_id: 'c1', graph, graph_text: pgGraphText, revision: '1' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_quote_confirmations q')) {
          const memberFilter = params[3] as string | null;
          if (!quoteConfirmedInDb || (memberFilter && memberFilter !== 'm-1')) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [{
              quote_id: String(params[2]),
              batch_id: 'b1',
              input_fingerprint: fp,
              baseline_cost: '100',
              reserved_cost: String(reservedCost),
              revoked_at: null,
              expires_at: new Date(Date.now() + 3_600_000),
              canvas_id: 'c1',
              revision: '1',
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('SELECT story_id, project_id, draft FROM tv_interactive_stories')) {
          const proj = String(params[1]);
          const sid = params[2] as string | null | undefined;
          const matching = [...interactiveRows.values()].filter(r => r.project_id === proj && (!sid || r.story_id === sid));
          return { rows: matching, rowCount: matching.length };
        }
        if (sql.includes('INSERT INTO tv_interactive_stories')) {
          assert.ok(sql.includes('ON CONFLICT (workspace_id, story_id)'), 'must match 0007_interactive.sql PRIMARY KEY (workspace_id, story_id)');
          assert.ok(sql.includes('WHERE tv_interactive_stories.project_id = EXCLUDED.project_id'), 'must guard project_id on upsert');
          const proj = String(params[1]);
          const sid = String(params[2]);
          const existing = interactiveRows.get(sid);
          if (existing && existing.project_id !== proj) {
            return { rows: [], rowCount: 0 };
          }
          interactiveWrites.push({ projectId: proj, storyId: sid });
          interactiveRows.set(sid, { project_id: proj, story_id: sid, draft: JSON.parse(String(params[3])) });
          return { rows: [{ story_id: sid }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return mockClient;
      },
    } as unknown as Pool;

    const app = internalSuperAgentRoutes(mockPool, token);

    // 1. Unauthorized without x-internal-service-token
    const unauth = await app.request('/health');
    assert.equal(unauth.status, 401);

    // 2. Canvas author rejects AI media output slot write (including real OpenTV takeHistory & nested arrays)
    for (const badData of [
      { outputUrl: 'https://forged.example/x.png' },
      { takeHistory: [{ id: 't1', outputAssets: [{ id: 'a1' }] }] },
      { nested: { items: [{ outputAssets: [{ id: 'a2' }] }] } },
    ]) {
      const badAuthor = await app.request('/projects/p1/canvas/author', {
        method: 'POST',
        headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'r1',
          workspaceId: 'ws-1',
          projectId: 'p1',
          expectedRevision: '1',
          graph: { nodes: [{ id: 'n1', type: 'image', data: badData }], edges: [] },
        }),
      });
      assert.equal(badAuthor.status, 400, `Expected 400 for forbidden data ${JSON.stringify(badData)}`);
    }

    // 2b. GET /canvas returns rawGraphText matching PostgreSQL graph::text
    const readCanvasRes = await app.request('/projects/p1/canvas?workspaceId=ws-1&canvasId=c1', {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token },
    });
    assert.equal(readCanvasRes.status, 200);
    const canvasPayload = (await readCanvasRes.json()) as { rawGraphText?: string };
    assert.equal(canvasPayload.rawGraphText, pgGraphText);

    // 2c. POST /canvases persists aspectRatio on initial canvas graph
    const createdCanvas = await app.request('/canvases', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-create-ar',
        workspaceId: 'ws-1',
        name: 'Vertical Short',
        aspectRatio: '9:16',
      }),
    });
    assert.equal(createdCanvas.status, 201);
    assert.equal(persistedAspectRatio, '9:16');

    // 3. Quote preview returns exact baseline + 20% retake cap with 0 jobs inserted
    const preview = await app.request('/projects/p1/quotes/preview', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
      }),
    });
    assert.equal(preview.status, 200);
    const quoteCard = (await preview.json()) as { quoteId: string; baselineCost: string; retakeCap: string };
    assert.equal(quoteCard.baselineCost, '100');
    assert.equal(quoteCard.retakeCap, '20');
    assert.equal(insertedJobs.length, 0);

    // 4. Produce without human confirmation in tv_quote_confirmations -> 409, 0 jobs
    const unconfirmedProduce = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-prod-1',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
      }),
    });
    assert.equal(unconfirmedProduce.status, 409);
    assert.equal(insertedJobs.length, 0);

    // 5. After human confirmation, retake over 20% cap (25 > 20) fails with 409 and 0 jobs
    quoteConfirmedInDb = true;
    const overRetake = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-big',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
        stage: 'retake',
        targetNodeId: 'shot-1',
        retakeCost: '25',
      }),
    });
    assert.equal(overRetake.status, 409);
    assert.equal(insertedJobs.length, 0);

    // 6. Retake within 20% cap (20 <= 20) succeeds and inserts 1 job
    const okRetake = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-ok',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
        stage: 'retake',
        targetNodeId: 'shot-1',
        retakeCost: '20',
      }),
    });
    assert.equal(okRetake.status, 202);
    assert.equal(insertedJobs.length, 1);

    // 6b. GET /quotes/:quoteId scopes by x-od-member-id
    const otherMemberQuote = await app.request(`/projects/p1/quotes/${quoteCard.quoteId}?workspaceId=ws-1`, {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'x-od-member-id': 'm-other' },
    });
    assert.equal(otherMemberQuote.status, 404);
    const ownerQuote = await app.request(`/projects/p1/quotes/${quoteCard.quoteId}?workspaceId=ws-1`, {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'x-od-member-id': 'm-1' },
    });
    assert.equal(ownerQuote.status, 200);

    // 6c. Interactive story read-only get/list perform 0 DB writes, and cross-project upsert returns 409
    const listStoriesRes = await app.request('/projects/p1/interactive?workspaceId=ws-1&list=1', {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token },
    });
    assert.equal(listStoriesRes.status, 200);
    assert.equal(((await listStoriesRes.json()) as { stories: unknown[] }).stories.length, 1);

    const postGetRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'get', params: { storyId: 'story-existing' } }),
    });
    assert.equal(postGetRes.status, 200);
    assert.equal(interactiveWrites.length, 0, 'POST interactive with subAction=get must never write to DB');

    const conflictWriteRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'save', params: { storyId: 'story-other-proj', story: { title: 'Hijack' } } }),
    });
    assert.equal(conflictWriteRes.status, 409, 'Upsert targeting another project storyId must return 409');
    assert.equal(interactiveWrites.length, 0);

    const okWriteRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'save', params: { storyId: 'story-existing', story: { title: 'Updated Ep 1' } } }),
    });
    assert.equal(okWriteRes.status, 200);
    assert.equal(interactiveWrites.length, 1);

    // 7. Legacy /pilot/sessions/:session/turns rejects SuperAgent sessions with 410 LEGACY_TV_TOOLS_DEPRECATED
    const legacyPilotToken = 'p'.repeat(32);
    const legacyApp = openTvPilotRouter(
      mockPool,
      {} as never,
      { OPENTV_PILOT_SERVICE_TOKEN: legacyPilotToken, SESSION_SECRET: 's'.repeat(32) },
    );
    const deprecatedRes = await legacyApp.request('/pilot/sessions/pilot-1/turns', {
      method: 'POST',
      headers: {
        'x-opentv-pilot-service-token': legacyPilotToken,
        'x-opendesign-super-agent': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'tv_get_canvas', arguments: { canvasId: 'c1' } }),
    });
    assert.equal(deprecatedRes.status, 410);
    assert.equal(((await deprecatedRes.json()) as { error?: string }).error, 'LEGACY_TV_TOOLS_DEPRECATED');
  });
});
