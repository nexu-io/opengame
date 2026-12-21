import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import {
  INTERNAL_SERVICE_TOKEN_HEADER,
  type TvCanvasGraphDocument,
} from '../../../../../packages/opentv-contracts/index.ts';
import { createBlankStory } from '../../../../../packages/opentv-shared/interactive-templates.ts';
import { defaultEstimateNodeCredits, internalSuperAgentRoutes } from './internal.ts';
import { fingerprint as pilotQuoteFingerprint, signQuoteCard } from '../pilot/quotes.ts';
import { pilot as openTvPilotRouter } from '../pilot/index.ts';
import { storySchema } from './interactive/schema.ts';
import type { Transport } from '../workers/gen/queue.ts';

describe('OpenTV Internal SuperAgent Contract #2 Routes & Hardening', () => {
  it('enforces auth, single-write canvas create, author normalization, quote/retake parity with 0 jobs on failure, honest sculta/adapt, canonical interactive stories, and legacy deprecation', async () => {
    const token = 'test-internal-service-token-1234567890';
    const graph: TvCanvasGraphDocument = {
      aspectRatio: '9:16',
      nodes: [
        { id: 'script-1', type: 'script', data: { label: 'Beat 1', prompt: 'Opening beat' } },
        { id: 'shot-1', type: 'video', data: { label: 'Shot 1', prompt: 'Scene 1', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 80 } },
        { id: 'shot-2', type: 'video', data: { label: 'Shot 2', prompt: 'Scene 2', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 20 } },
        { id: 'shot-big', type: 'video', data: { label: 'Shot Big', prompt: 'Scene 3', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 25 } },
      ],
      edges: [{ id: 'e-1', source: 'script-1', target: 'shot-1' }],
    };
    const batchGraph: TvCanvasGraphDocument = {
      aspectRatio: '9:16',
      nodes: [
        { id: 'script-1', type: 'script', data: { label: 'Beat 1', prompt: 'Opening beat' } },
        { id: 'shot-1', type: 'video', data: { label: 'Shot 1', prompt: 'Scene 1', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 80 } },
        { id: 'shot-2', type: 'video', data: { label: 'Shot 2', prompt: 'Scene 2', durationSec: 5, model: 'happywan-i2v', estimatedCredits: 20 } },
      ],
      edges: [{ id: 'e-1', source: 'script-1', target: 'shot-1' }],
    };

    let activeGraph = batchGraph;
    let activeGraphText =
      '{ "edges": [ { "id": "e-1", "source": "script-1", "target": "shot-1" } ], "nodes": [ { "id": "script-1", "data": { "label": "Beat 1", "prompt": "Opening beat" }, "type": "script" }, { "id": "shot-1", "data": { "label": "Shot 1", "model": "happywan-i2v", "prompt": "Scene 1", "durationSec": 5, "estimatedCredits": 80 }, "type": "video" }, { "id": "shot-2", "data": { "label": "Shot 2", "model": "happywan-i2v", "prompt": "Scene 2", "durationSec": 5, "estimatedCredits": 20 }, "type": "video" } ], "aspectRatio": "9:16" }';

    const fp = pilotQuoteFingerprint('p1', { canvasId: 'c1', expectedRevision: '1', batchId: 'b1' }, activeGraphText);
    const expectedTupleHash = createHash('sha256')
      .update(JSON.stringify(['p1', 'c1', '1', 'b1', null, activeGraphText]))
      .digest('hex');
    assert.equal(fp, expectedTupleHash, 'pilot/quotes.ts fingerprint must match canonical 6-tuple SHA-256 over raw graph::text');

    let quoteConfirmedInDb = false;
    let confirmedQuoteNodeId: string | null = null;
    let confirmedQuoteFp = fp;
    let confirmedBaseline = 100n;
    let reservedCost = 0n;
    const insertedJobs: string[] = [];
    const enqueuedBusJobs: string[] = [];
    let canvasInsertCount = 0;
    let canvasUpdateCount = 0;
    let createdCanvasGraph: Record<string, unknown> | undefined;
    let authoredCanvasGraph: TvCanvasGraphDocument | undefined;
    const interactiveWrites: Array<{ projectId: string; storyId: string }> = [];

    const existingStory = createBlankStory({ projectId: 'p1', storyId: 'story-existing', title: 'Ep 1', aspectRatio: '9:16' });
    existingStory.revision = 'rev-initial';
    existingStory.nodes = [
      {
        id: 'scene-1',
        code: '01',
        title: 'Opening',
        role: 'branch',
        position: { x: 64, y: 64 },
        media: { kind: 'placeholder', durationMs: 8000 },
        choices: [{ id: 'ch-1', label: 'Enter alley', targetNodeId: 'scene-2' }],
        events: [],
      },
      {
        id: 'scene-2',
        code: '02',
        title: 'Ending',
        role: 'ending',
        position: { x: 420, y: 64 },
        media: { kind: 'placeholder', durationMs: 8000 },
        choices: [],
        events: [],
        ending: { id: 'end-1', title: 'Dawn', kind: 'good' },
      },
    ];
    const otherProjStory = createBlankStory({ projectId: 'p-other', storyId: 'story-other-proj', title: 'Other', aspectRatio: '16:9' });
    const interactiveRows = new Map<string, { project_id: string; story_id: string; draft: Record<string, unknown> }>([
      ['story-existing', { project_id: 'p1', story_id: 'story-existing', draft: existingStory as unknown as Record<string, unknown> }],
      ['story-other-proj', { project_id: 'p-other', story_id: 'story-other-proj', draft: otherProjStory as unknown as Record<string, unknown> }],
    ]);

    const adaptDoc = {
      version: 1 as const,
      updatedAt: '2026-12-20T00:00:00.000Z',
      media: {},
      analysis: {
        id: 'an-ready',
        sourceTitle: 'Neon Heist',
        sourceKind: 'story',
        aspectRatio: '9:16' as const,
        createdAt: '2026-12-20T00:00:00.000Z',
        suggestions: [],
      },
      runs: {
        'run-drafted': {
          draft: {
            analysisId: 'an-ready',
            runId: 'run-drafted',
            adaptedTitle: 'Cyber Heist Ep 1',
            recommendedVideoModel: 'happywan-i2v',
            aspectRatio: '9:16' as const,
            shots: [
              { index: 1, title: 'Hook', durationSec: 5, visualPrompt: 'Rainy roof', motionPrompt: 'Slow push-in' },
              { index: 2, title: 'Twist', durationSec: 5, visualPrompt: 'Vault opens', motionPrompt: 'Whip pan' },
            ],
          },
        },
        'run-empty': {},
      },
    };
    const adaptRows = [
      {
        source_id: 'an-ready',
        source_kind: 'story_text',
        source_text: JSON.stringify(adaptDoc),
        blob_sha256: null,
        run_id: 'run-drafted',
        status: 'drafted',
        project_id: null as string | null,
        created_at: new Date('2026-12-20T00:00:00.000Z'),
      },
      {
        source_id: 'an-ready',
        source_kind: 'story_text',
        source_text: JSON.stringify(adaptDoc),
        blob_sha256: null,
        run_id: 'run-empty',
        status: 'analyzed',
        project_id: null as string | null,
        created_at: new Date('2026-12-19T00:00:00.000Z'),
      },
    ];

    const mockBus: Transport = {
      client: {
        async publish() {
          return 1;
        },
      } as unknown as Transport['client'],
      queue: {} as unknown as Transport['queue'],
      async save() {},
      async load() {
        return null;
      },
      async reserve() {
        return true;
      },
      async release() {
        return 1;
      },
      async enqueue(_ws, jobId) {
        enqueuedBusJobs.push(jobId);
      },
      async close() {},
    };

    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('INSERT INTO tv_projects')) {
          return { rows: [{ id: 'p-new', title: String(params[3]), name: String(params[3]), createdAt: new Date() }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_canvases')) {
          canvasInsertCount += 1;
          const rawGraph = params[3];
          createdCanvasGraph = typeof rawGraph === 'string' ? JSON.parse(rawGraph) : (rawGraph as Record<string, unknown>);
          return { rows: [{ id: String(params[2]), revision: '1', graph: createdCanvasGraph }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_canvases') && sql.includes('SET graph = $5::jsonb')) {
          authoredCanvasGraph = JSON.parse(String(params[4])) as TvCanvasGraphDocument;
          return { rows: [{ revision: '2' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_canvases') && sql.includes('jsonb_set')) {
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_canvases')) {
          canvasUpdateCount += 1;
          return { rows: [{ revision: '2' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_canvases') && sql.includes('FOR UPDATE')) {
          return {
            rows: [{ canvas_id: 'c1', graph: activeGraph, node_positions: {}, revision: '1' }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_canvases') && sql.includes('FOR SHARE')) {
          return { rows: [{ graph: activeGraph, graph_text: activeGraphText, revision: '1' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_quote_confirmations') && sql.includes('FOR UPDATE')) {
          if (!quoteConfirmedInDb) return { rows: [], rowCount: 0 };
          return {
            rows: [{
              quote_id: String(params[2]),
              node_id: confirmedQuoteNodeId,
              input_fingerprint: confirmedQuoteFp,
              baseline_cost: String(confirmedBaseline),
              reserved_cost: String(reservedCost),
              execution_id: confirmedQuoteFp,
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('INSERT INTO tv_dag_runs')) {
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_quote_confirmations SET reserved_cost')) {
          const cost = BigInt(String(params[4]));
          if (cost <= 0n || cost > confirmedBaseline / 5n - reservedCost) return { rows: [], rowCount: 0 };
          reservedCost += cost;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_jobs')) {
          insertedJobs.push(String(params[1]));
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT j.job_id')) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('FROM tv_adapt_sources s JOIN tv_adapt_runs r')) {
          const sid = String(params[1]);
          const matched = adaptRows.filter(r => r.source_id === sid);
          return { rows: matched, rowCount: matched.length };
        }
        if (sql.includes('SELECT project_id, story_id, draft FROM tv_interactive_stories')) {
          const sid = String(params[1]);
          const row = interactiveRows.get(sid);
          return row ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        if (sql.includes('SELECT 1 FROM tv_canvases')) {
          return { rows: [{ '?column?': 1 }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_interactive_stories SET draft=$4')) {
          const proj = String(params[1]);
          const sid = String(params[2]);
          const draft = params[3] as Record<string, unknown>;
          const existing = interactiveRows.get(sid);
          if (!existing || existing.project_id !== proj) return { rows: [], rowCount: 0 };
          interactiveWrites.push({ projectId: proj, storyId: sid });
          interactiveRows.set(sid, { project_id: proj, story_id: sid, draft });
          return { rows: [{ story_id: sid }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO tv_interactive_stories')) {
          const proj = String(params[1]);
          const sid = String(params[2]);
          const draft = params[3] as Record<string, unknown>;
          interactiveWrites.push({ projectId: proj, storyId: sid });
          interactiveRows.set(sid, { project_id: proj, story_id: sid, draft });
          return { rows: [{ story_id: sid }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };

    const mockPool = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (sql.includes('SELECT title FROM tv_projects')) {
          return { rows: [{ title: 'Demo TV' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_canvases')) {
          return { rows: [{ canvas_id: 'c1', graph: activeGraph, graph_text: activeGraphText, revision: '1' }], rowCount: 1 };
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
              node_id: confirmedQuoteNodeId,
              input_fingerprint: confirmedQuoteFp,
              baseline_cost: String(confirmedBaseline),
              reserved_cost: String(reservedCost),
              revoked_at: null,
              expires_at: new Date(Date.now() + 3_600_000),
              canvas_id: 'c1',
              revision: '1',
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_adapt_sources s JOIN tv_adapt_runs r')) {
          if (sql.includes('DISTINCT ON')) {
            return { rows: [adaptRows[0]], rowCount: 1 };
          }
          const sid = String(params[1]);
          const matched = adaptRows.filter(r => r.source_id === sid);
          return { rows: matched, rowCount: matched.length };
        }
        if (sql.includes('SELECT story_id, project_id, draft FROM tv_interactive_stories')) {
          const proj = String(params[1]);
          const sid = params[2] as string | null | undefined;
          const matching = [...interactiveRows.values()].filter(r => r.project_id === proj && (!sid || r.story_id === sid));
          return { rows: matching, rowCount: matching.length };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return mockClient;
      },
    } as unknown as Pool;

    const app = internalSuperAgentRoutes(mockPool, token, {
      bus: mockBus,
      estimateNodeCredits: defaultEstimateNodeCredits,
    });

    // 0. Production fail-closed pricing: omitting estimateNodeCredits MUST return 503 PRICING_UNAVAILABLE
    const failClosedApp = internalSuperAgentRoutes(mockPool, token);
    const noPricingRes = await failClosedApp.request('/projects/p1/quotes/preview', {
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
    assert.equal(noPricingRes.status, 503);
    assert.equal(((await noPricingRes.json()) as { error?: string }).error, 'PRICING_UNAVAILABLE');

    // 1. Unauthorized without x-internal-service-token
    const unauth = await app.request('/health');
    assert.equal(unauth.status, 401);

    // 2. Canvas author rejects AI media output slot writes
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
      assert.equal(badAuthor.status, 400);
    }

    // 2a. Canvas author normalizes legacy image-edit -> image-to-image and end_frame -> last_frame before DB write
    const normAuthorRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-norm',
        workspaceId: 'ws-1',
        projectId: 'p1',
        expectedRevision: '1',
        graph: {
          aspectRatio: '9:16',
          nodes: [
            { id: 'img-1', type: 'image', data: { mode: 'image-edit', prompt: 'Hero start' } },
            { id: 'img-2', type: 'image', data: { mode: 'text-to-image', prompt: 'Hero end' } },
            { id: 'vid-flf', type: 'video', data: { mode: 'first-last-frame', prompt: 'Leap' } },
          ],
          edges: [
            { id: 'e-start', source: 'img-1', target: 'vid-flf', targetHandle: 'first_frame' },
            { id: 'e-end', source: 'img-2', target: 'vid-flf', targetHandle: 'end_frame' },
          ],
        },
      }),
    });
    assert.equal(normAuthorRes.status, 200);
    assert.equal(authoredCanvasGraph?.nodes.find(n => n.id === 'img-1')?.data.mode, 'image-to-image');
    assert.equal(authoredCanvasGraph?.edges.find(e => e.id === 'e-end')?.targetHandle, 'last_frame');

    // 2b. POST /canvases performs ONE single initial DB write (revision 1, 0 updates) with scenario + referenceUrl + initialPrompt
    const createdCanvas = await app.request('/canvases', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-create-single-write',
        workspaceId: 'ws-1',
        name: 'Vertical Short',
        aspectRatio: '9:16',
        scenario: 'short-drama',
        initialPrompt: 'Rainy alley chase',
        referenceUrl: 'https://cdn.example.com/ref.mp4',
      }),
    });
    assert.equal(createdCanvas.status, 201);
    const createdBody = (await createdCanvas.json()) as { revision: string };
    assert.equal(createdBody.revision, '1');
    assert.equal(canvasInsertCount, 1);
    assert.equal(canvasUpdateCount, 0, 'POST /canvases must write initial graph in a single DB insert without follow-up updates');
    assert.equal(createdCanvasGraph?.aspectRatio, '9:16');
    assert.equal(createdCanvasGraph?.scenario, 'short-drama');
    assert.equal(createdCanvasGraph?.referenceUrl, 'https://cdn.example.com/ref.mp4');

    // Blocked social URL rejected on POST /canvases in 0ms
    const blockedCreate = await app.request('/canvases', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-create-social',
        workspaceId: 'ws-1',
        name: 'Blocked',
        referenceUrl: 'https://www.douyin.com/video/12345',
      }),
    });
    assert.equal(blockedCreate.status, 422);

    // 3. Quote preview matches pilot/quotes.ts HMAC & rejects unsupported divergent nodeIds subsets
    const subsetRes = await app.request('/projects/p1/quotes/preview', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        nodeIds: ['shot-1', 'script-1'],
      }),
    });
    assert.equal(subsetRes.status, 400);
    assert.equal(((await subsetRes.json()) as { error?: string }).error, 'SUBSET_QUOTE_UNSUPPORTED');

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
    const quoteCard = (await preview.json()) as { quoteId: string; baselineCost: string; retakeCap: string; pricedNodeIds: string[] };
    assert.equal(quoteCard.baselineCost, '100');
    assert.equal(quoteCard.retakeCap, '20');
    assert.deepEqual(quoteCard.pricedNodeIds, ['shot-1', 'shot-2']);
    const expectedSig = signQuoteCard(
      token,
      { workspaceId: 'ws-1', memberId: 'm-1' },
      fp,
      new Map([['shot-1', 80n], ['shot-2', 20n]]),
    );
    assert.equal(quoteCard.quoteId, fp + expectedSig, 'preview quoteId HMAC must exactly match pilot/quotes.ts');
    assert.equal(insertedJobs.length, 0);
    assert.equal(enqueuedBusJobs.length, 0);

    // 4. Unconfirmed produce -> 409, 0 jobs, 0 bus enqueues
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
    assert.equal(enqueuedBusJobs.length, 0);

    // 5. Server-side retake verification: client-supplied retakeCost is rejected (400), over-cap (80 > 20) -> 409 with 0 jobs,
    //    non-model targetNodeId -> 400 with 0 jobs, mismatched single-node quote target -> 400 with 0 jobs!
    quoteConfirmedInDb = true;

    const clientCostAttempt = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-forged-cost',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
        stage: 'retake',
        targetNodeId: 'shot-1',
        retakeCost: '1',
      }),
    });
    assert.equal(clientCostAttempt.status, 400, 'client-supplied retakeCost must be rejected by strict schema');

    const overCapRetake = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-overcap',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
        stage: 'retake',
        targetNodeId: 'shot-1', // server-priced at 80 > 20 retake cap!
      }),
    });
    assert.equal(overCapRetake.status, 409);
    assert.equal(insertedJobs.length, 0);
    assert.equal(enqueuedBusJobs.length, 0);

    const nonModelRetake = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-non-model',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: quoteCard.quoteId,
        stage: 'retake',
        targetNodeId: 'script-1',
      }),
    });
    assert.equal(nonModelRetake.status, 400);
    assert.equal(insertedJobs.length, 0);
    assert.equal(enqueuedBusJobs.length, 0);

    // Single-node quote persists & returns nodeId and blocks retakes targeting a different node!
    const singleNodeFp = pilotQuoteFingerprint(
      'p1',
      { canvasId: 'c1', expectedRevision: '1', batchId: 'b1', nodeId: 'shot-2' },
      activeGraphText,
    );
    confirmedQuoteNodeId = 'shot-2';
    confirmedQuoteFp = singleNodeFp;
    confirmedBaseline = 100n;

    const singleQuoteLookup = await app.request(`/projects/p1/quotes/${singleNodeFp}?workspaceId=ws-1`, {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'x-od-member-id': 'm-1' },
    });
    assert.equal(singleQuoteLookup.status, 200);
    assert.equal(((await singleQuoteLookup.json()) as { nodeId?: string }).nodeId, 'shot-2');

    const wrongNodeRetake = await app.request('/projects/p1/produce', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'r-retake-wrong-single',
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        batchId: 'b1',
        quoteId: singleNodeFp,
        stage: 'retake',
        targetNodeId: 'shot-1',
      }),
    });
    assert.equal(wrongNodeRetake.status, 400);
    assert.equal(insertedJobs.length, 0);
    assert.equal(enqueuedBusJobs.length, 0);

    // 6. Valid batch-quote retake within 20% cap (shot-2 priced server-side at 20 <= 20) -> 202, 1 job, 1 enqueue!
    confirmedQuoteNodeId = null;
    confirmedQuoteFp = fp;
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
        targetNodeId: 'shot-2',
      }),
    });
    assert.equal(okRetake.status, 202);
    assert.equal(insertedJobs.length, 1);
    assert.equal(enqueuedBusJobs.length, 1);

    // 7. Honest Sculta 3D endpoints: GET /sculta/health (no projectId, ready: false), non-health -> 501 SCULTA_CLOUD_UNAVAILABLE
    const scultaHealth = await app.request('/sculta/health', {
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token },
    });
    assert.equal(scultaHealth.status, 200);
    assert.deepEqual(await scultaHealth.json(), { ok: true, mode: 'worker-media-offline', ready: false });

    const scultaRender = await app.request('/projects/p1/sculta', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', memberId: 'm-1', subAction: 'render_views', params: {} }),
    });
    assert.equal(scultaRender.status, 501);
    assert.equal(((await scultaRender.json()) as { code?: string }).code, 'SCULTA_CLOUD_UNAVAILABLE');

    // 8. Real adapt_drama endpoints: auth enforcement, real DB list/get/build_workflow, 422 social URL, honest 501 for analyze/draft_script
    const adaptNoMember = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'list', params: {} }),
    });
    assert.equal(adaptNoMember.status, 400);

    const adaptList = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', memberId: 'm-1', subAction: 'list', params: {} }),
    });
    assert.equal(adaptList.status, 200);
    assert.equal(((await adaptList.json()) as { sessions: unknown[] }).sessions.length, 1);

    const adaptGetMissing = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', memberId: 'm-1', subAction: 'get', params: { analysisId: 'an-missing' } }),
    });
    assert.equal(adaptGetMissing.status, 404);

    const adaptBuildMissingDraft = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        subAction: 'build_workflow',
        params: { analysisId: 'an-ready', runId: 'run-empty' },
      }),
    });
    assert.equal(adaptBuildMissingDraft.status, 422);

    const adaptBuildOk = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        subAction: 'build_workflow',
        params: { analysisId: 'an-ready', runId: 'run-drafted' },
      }),
    });
    assert.equal(adaptBuildOk.status, 201);
    const builtWorkflow = (await adaptBuildOk.json()) as { workflow: { nodeCount: number; adaptedTitle: string } };
    assert.equal(builtWorkflow.workflow.nodeCount, 2);
    assert.equal(builtWorkflow.workflow.adaptedTitle, 'Cyber Heist Ep 1');

    const adaptSocial = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        subAction: 'analyze',
        params: { videoUrl: 'https://www.douyin.com/video/73456789' },
      }),
    });
    assert.equal(adaptSocial.status, 422);
    assert.equal(((await adaptSocial.json()) as { code?: string }).code, 'SOCIAL_VIDEO_URL_UNSUPPORTED');

    const adaptAnalyzeHonest = await app.request('/projects/p1/adapt', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        subAction: 'analyze',
        params: { videoUrl: 'https://cdn.example.com/pilot.mp4' },
      }),
    });
    assert.equal(adaptAnalyzeHonest.status, 501);
    assert.equal(((await adaptAnalyzeHonest.json()) as { code?: string }).code, 'ADAPT_ASYNC_SESSION_REQUIRED');

    // 9. Canonical Interactive Story: get/list 0 writes, strict subAction + aspectRatio, storySchema-valid create/update/link_node/import_canvas
    const postGetRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'get', params: { storyId: 'story-existing' } }),
    });
    assert.equal(postGetRes.status, 200);
    assert.equal(interactiveWrites.length, 0);

    const badSubActionRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'save', params: { storyId: 'story-existing' } }),
    });
    assert.equal(badSubActionRes.status, 400);

    const badAspectRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'create', params: { title: 'Square', aspectRatio: '1:1' } }),
    });
    assert.equal(badAspectRes.status, 400);

    const missingUpdateRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'update', params: { storyId: 'story-missing', title: 'Nope' } }),
    });
    assert.equal(missingUpdateRes.status, 404);

    const conflictUpdateRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'update', params: { storyId: 'story-other-proj', title: 'Hijack' } }),
    });
    assert.equal(conflictUpdateRes.status, 409);

    // Targeted update preserves untouched nodes & validates through canonical storySchema!
    const okUpdateRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', subAction: 'update', params: { storyId: 'story-existing', title: 'Updated Ep 1' } }),
    });
    assert.equal(okUpdateRes.status, 200);
    const updatedPayload = (await okUpdateRes.json()) as { story: Record<string, unknown> };
    const parsedUpdated = storySchema.parse(updatedPayload.story);
    assert.equal(parsedUpdated.title, 'Updated Ep 1');
    assert.equal(parsedUpdated.nodes.length, 2, 'update must preserve untouched nodes');
    assert.equal(parsedUpdated.aspectRatio, '9:16');

    // Create canonical story respecting title & aspectRatio
    const createStoryRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'create',
        params: {
          storyId: 'story-created-1',
          title: 'Neon Fork',
          aspectRatio: '9:16',
          story: {
            startNodeId: 's1',
            nodes: [
              { id: 's1', title: 'Roof', role: 'branch', choices: [{ id: 'c1', label: 'Jump', targetNodeId: 's2' }] },
              { id: 's2', title: 'Escape', role: 'ending', ending: { id: 'end-1', title: 'Free', kind: 'good' } },
            ],
          },
        },
      }),
    });
    assert.equal(createStoryRes.status, 201);
    const createdStory = storySchema.parse(((await createStoryRes.json()) as { story: unknown }).story);
    assert.equal(createdStory.title, 'Neon Fork');
    assert.equal(createdStory.aspectRatio, '9:16');

    // Link story node to canvas node
    const linkRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'link_node',
        params: { storyId: 'story-created-1', nodeId: 's1', canvasId: 'c1' },
      }),
    });
    assert.equal(linkRes.status, 200);
    const linkedBody = (await linkRes.json()) as { canvasNodeId: string; story: unknown };
    assert.ok(linkedBody.canvasNodeId);
    storySchema.parse(linkedBody.story);

    // Import canvas produces a canonical storySchema-valid story
    const importRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'import_canvas',
        params: { canvasId: 'c1', title: 'Imported Cut', aspectRatio: '9:16' },
      }),
    });
    assert.equal(importRes.status, 201);
    const importedBody = (await importRes.json()) as { importedNodes: number; story: unknown };
    assert.equal(importedBody.importedNodes, 3);
    const parsedImported = storySchema.parse(importedBody.story);
    assert.equal(parsedImported.title, 'Imported Cut');
    assert.equal(parsedImported.aspectRatio, '9:16');

    // 10. Legacy /pilot/sessions/:session/turns rejects SuperAgent sessions with 410 LEGACY_TV_TOOLS_DEPRECATED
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
    void graph;
  });

  it('normalizes flat LLM canvas_author operations/fields into node.data, auto-generates edge IDs & positions, surfaces issues, and still blocks flat output slots', async () => {
    const token = 't'.repeat(32);
    let revision = 1;
    let storedGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> } = { nodes: [], edges: [] };

    const mockClient = {
      async query(sql: string, params?: unknown[]) {
        if (/SELECT canvas_id, graph, node_positions, revision::text FROM tv_canvases/i.test(sql)) {
          return {
            rowCount: 1,
            rows: [{ canvas_id: 'c1', graph: storedGraph, node_positions: {}, revision: String(revision) }],
          };
        }
        if (/UPDATE tv_canvases SET graph/i.test(sql)) {
          storedGraph = JSON.parse(String(params?.[4] ?? '{}'));
          revision += 1;
          return { rowCount: 1, rows: [{ revision: String(revision) }] };
        }
        return { rowCount: 0, rows: [] };
      },
      release() {},
    };
    const mockPool = {
      connect: async () => mockClient,
      query: mockClient.query.bind(mockClient),
    } as unknown as Pool;

    const app = internalSuperAgentRoutes(mockPool, token);

    // 1. Flat add_node + flat node fields + flat connect_nodes without edge.id -> normalized cleanly into data.label & data.prompt!
    const flatRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-flat-1',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        operations: [
          { op: 'add_node', node: { id: 'shot-01', type: 'text', label: '镜头1：雨夜开场', text: '赛博雨夜街头，霓虹倒映积水。' } },
          { op: 'add_node', id: 'shot-02', type: 'text', title: '镜头2：对峙特写', content: '黑客苏晚递出加密芯片。' },
          { op: 'connect_nodes', source: 'shot-01', target: 'shot-02' },
        ],
      }),
    });
    assert.equal(flatRes.status, 200);
    const flatBody = (await flatRes.json()) as {
      graph: {
        nodes: Array<{ id: string; position?: { x: number; y: number }; data: Record<string, unknown> }>;
        edges: Array<{ id?: string; source: string; target: string }>;
      };
    };
    assert.equal(flatBody.graph.nodes.length, 2);
    assert.equal(flatBody.graph.nodes[0].data.label, '镜头1：雨夜开场');
    assert.equal(flatBody.graph.nodes[0].data.prompt, '赛博雨夜街头，霓虹倒映积水。');
    assert.equal(flatBody.graph.nodes[1].data.label, '镜头2：对峙特写');
    assert.equal(flatBody.graph.nodes[1].data.prompt, '黑客苏晚递出加密芯片。');
    assert.ok(flatBody.graph.nodes[0].position && flatBody.graph.nodes[1].position);
    assert.notDeepEqual(flatBody.graph.nodes[0].position, flatBody.graph.nodes[1].position);
    assert.equal(flatBody.graph.edges.length, 1);
    assert.ok(flatBody.graph.edges[0].id && flatBody.graph.edges[0].id.startsWith('e-shot-01-shot-02-'));

    // 2. Flat update_node shorthand (using `id` + `text`) updates data.prompt cleanly
    const updateRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-flat-2',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '2',
        operations: [{ op: 'update_node', id: 'shot-01', prompt: '更新后的镜头1分镜脚本文本' }],
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedBody = (await updateRes.json()) as { graph: { nodes: Array<{ id: string; data: Record<string, unknown> }> } };
    assert.equal(updatedBody.graph.nodes[0].data.prompt, '更新后的镜头1分镜脚本文本');

    // 3. Flat forbidden output slot write at top-level node is STILL blocked!
    const badSlotRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-flat-bad',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '3',
        operations: [{ op: 'add_node', id: 'sneaky', type: 'image', outputAssets: [{ url: 'https://evil.test/x.png' }] }],
      }),
    });
    assert.equal(badSlotRes.status, 400);
    assert.equal(((await badSlotRes.json()) as { error?: string }).error, 'TV_OUTPUT_SLOT_WRITE_FORBIDDEN');

    // 4. Invalid request surfaces detailed human/LLM-readable `message` alongside `issues`
    const invalidRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-bad', workspaceId: 'ws-1', projectId: 'p1', expectedRevision: 'not-a-number' }),
    });
    assert.equal(invalidRes.status, 400);
    const invalidBody = (await invalidRes.json()) as { error?: string; message?: string; issues?: unknown[] };
    assert.equal(invalidBody.error, 'invalid_input');
    assert.match(invalidBody.message ?? '', /expectedRevision/);
    assert.ok(Array.isArray(invalidBody.issues) && invalidBody.issues.length > 0);
  });

  it('normalizes non-canonical LLM node types, preserves aspectRatio, emits actionable INVALID_BATCH hints, and normalizes flexible interactive_story payloads', async () => {
    const token = 't'.repeat(32);
    let revision = 1;
    let storedGraph: Record<string, unknown> = { aspectRatio: '16:9', nodes: [], edges: [] };
    const stories = new Map<string, { project_id: string; story_id: string; draft: Record<string, unknown> }>();

    const mockClient = {
      async query(sql: string, params?: unknown[]) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (/SELECT canvas_id, graph, node_positions, revision::text FROM tv_canvases/i.test(sql)) {
          return {
            rowCount: 1,
            rows: [{ canvas_id: 'c1', graph: storedGraph, node_positions: {}, revision: String(revision) }],
          };
        }
        if (/SELECT graph, graph::text AS graph_text, revision::text FROM tv_canvases/i.test(sql)) {
          return {
            rowCount: 1,
            rows: [{ graph: storedGraph, graph_text: JSON.stringify(storedGraph), revision: String(revision) }],
          };
        }
        if (/UPDATE tv_canvases SET graph/i.test(sql)) {
          storedGraph = JSON.parse(String(params?.[4] ?? '{}'));
          revision += 1;
          return { rowCount: 1, rows: [{ revision: String(revision) }] };
        }
        if (/SELECT story_id FROM tv_interactive_stories/i.test(sql)) {
          const rows = [...stories.values()]
            .filter(r => r.project_id === String(params?.[1] ?? ''))
            .map(r => ({ story_id: r.story_id }));
          return { rowCount: rows.length, rows };
        }
        if (/SELECT project_id, story_id, draft FROM tv_interactive_stories/i.test(sql)) {
          const row = stories.get(String(params?.[1] ?? ''));
          return row ? { rowCount: 1, rows: [row] } : { rowCount: 0, rows: [] };
        }
        if (/UPDATE tv_interactive_stories SET draft=\$4/i.test(sql)) {
          const proj = String(params?.[1] ?? '');
          const sid = String(params?.[2] ?? '');
          const prev = stories.get(sid);
          if (prev && prev.project_id === proj) {
            stories.set(sid, { ...prev, draft: params?.[3] as Record<string, unknown> });
            return { rowCount: 1, rows: [{ story_id: sid }] };
          }
          return { rowCount: 0, rows: [] };
        }
        if (/INSERT INTO tv_interactive_stories/i.test(sql)) {
          const sid = String(params?.[2] ?? '');
          stories.set(sid, { project_id: String(params?.[1] ?? ''), story_id: sid, draft: params?.[3] as Record<string, unknown> });
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      },
      release() {},
    };
    const mockPool = {
      connect: async () => mockClient,
      query: mockClient.query.bind(mockClient),
    } as unknown as Pool;

    const app = internalSuperAgentRoutes(mockPool, token, {
      estimateNodeCredits: async node => defaultEstimateNodeCredits(node),
    });

    // 1. Non-canonical node types (`shot`, `character`, `clip`, `voice`) map to canonical React Flow types & preserve canvas aspectRatio
    const authorRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-norm-1',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '1',
        graph: {
          nodes: [
            { id: 'n1', type: 'shot', title: '分镜1', text: '雨夜开场' },
            { id: 'n2', type: 'character', title: '主角设定', prompt: '赛博侦探' },
            { id: 'n3', type: 'clip', title: '镜头视频', prompt: '慢推镜头', duration: 4.6 },
            { id: 'n4', type: 'voice', title: '旁白', prompt: '低沉旁白' },
          ],
          edges: [{ source: 'n1', target: 'n2' }, { source: 'n2', target: 'n3' }],
        },
      }),
    });
    assert.equal(authorRes.status, 200);
    const authored = (await authorRes.json()) as {
      graph: {
        name?: string;
        aspectRatio?: string;
        nodes: Array<{ id: string; type: string; position?: { x: number; y: number }; data: Record<string, unknown> }>;
      };
    };
    assert.equal(authored.graph.name, 'Canvas 1', 'must preserve default canvas tab name instead of exposing raw UUID');
    assert.equal(authored.graph.aspectRatio, '16:9', 'must preserve existing canvas aspectRatio when omitted');
    assert.deepEqual(
      authored.graph.nodes.map(n => n.type),
      ['text', 'image', 'video', 'audio'],
    );
    assert.equal(authored.graph.nodes[2].data.durationSec, 5);
    assert.ok(
      authored.graph.nodes[0].position!.x < authored.graph.nodes[1].position!.x
      && authored.graph.nodes[1].position!.x < authored.graph.nodes[2].position!.x,
      'DAG auto-layout must arrange connected nodes cleanly left-to-right by topological depth',
    );

    // 1b. Edge `from`/`to`, node `nodeId`, numeric `type`, and `visual`/`videoShot` aliases all normalize cleanly
    const aliasEdgeRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-norm-edges',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '2',
        graph: {
          nodes: [
            { nodeId: 'vis-1', type: 'visual', title: '视觉图', prompt: '画面' },
            { id: 'vs-1', type: 'videoShot', title: '视频镜头', prompt: '运动' },
            { id: 'num-1', type: 123, title: '数字类型容错', prompt: '容错文本' },
          ],
          edges: [
            { from: 'vis-1', to: 'vs-1', toHandle: 'first_frame' },
            { fromNodeId: 'vs-1', toNodeId: 'num-1' },
          ],
        },
      }),
    });
    assert.equal(aliasEdgeRes.status, 200);
    const aliasEdgeBody = (await aliasEdgeRes.json()) as {
      graph: {
        nodes: Array<{ id: string; type?: string }>;
        edges: Array<{ source: string; target: string; targetHandle?: string }>;
      };
    };
    assert.deepEqual(
      aliasEdgeBody.graph.nodes.map(n => [n.id, n.type]),
      [['vis-1', 'image'], ['vs-1', 'video'], ['num-1', undefined]],
    );
    assert.equal(aliasEdgeBody.graph.edges[0].source, 'vis-1');
    assert.equal(aliasEdgeBody.graph.edges[0].target, 'vs-1');
    assert.equal(aliasEdgeBody.graph.edges[0].targetHandle, 'first_frame');
    assert.equal(aliasEdgeBody.graph.edges[1].source, 'vs-1');
    assert.equal(aliasEdgeBody.graph.edges[1].target, 'num-1');

    // 2. Quote preview on unpriced canvas returns actionable INVALID_BATCH message explaining data.model
    const unpricedQuoteRes = await app.request('/projects/p1/quotes/preview', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        memberId: 'm-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: '3',
        batchId: 'b-unpriced',
      }),
    });
    assert.equal(unpricedQuoteRes.status, 400);
    const unpricedBody = (await unpricedQuoteRes.json()) as { error?: string; message?: string };
    assert.equal(unpricedBody.error, 'INVALID_BATCH');
    assert.match(unpricedBody.message ?? '', /data\.model/);

    // 3. Flexible LLM interactive_story payload (top-level nodes, start, type->role, choice.text/next, auto ending)
    const storyRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'create',
        params: {
          title: '雨夜电梯',
          aspectRatio: '9:16',
          start: 's1',
          nodes: [
            {
              id: 's1',
              title: '电梯停电',
              type: 'branch',
              prompt: '昏暗应急灯闪烁',
              choices: [
                { text: '按紧急呼叫', next: 'e1' },
                { text: '撬开电梯门', target: 'e2' },
              ],
            },
            { id: 'e1', title: '救援抵达', type: 'ending' },
            { id: 'e2', title: '坠入井道', type: 'end' },
          ],
        },
      }),
    });
    assert.equal(storyRes.status, 201);
    const createdStory = storySchema.parse(((await storyRes.json()) as { story: unknown }).story);
    assert.equal(createdStory.startNodeId, 's1');
    assert.equal(createdStory.nodes[0].role, 'branch');
    assert.equal(createdStory.nodes[0].visualPrompt, '昏暗应急灯闪烁');
    assert.equal(createdStory.nodes[0].choices[0].label, '按紧急呼叫');
    assert.equal(createdStory.nodes[0].choices[0].targetNodeId, 'e1');
    assert.equal(createdStory.nodes[1].role, 'ending');
    assert.equal(createdStory.nodes[1].ending?.title, '救援抵达');
    assert.equal(createdStory.nodes[2].role, 'ending');
    assert.equal(createdStory.nodes[2].ending?.title, '坠入井道');

    // 4. interactive_story update auto-resolves single story when storyId is omitted, and lists choices when >1 stories exist
    const singleUpdateRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'update',
        params: { title: '雨夜电梯·修订版' },
      }),
    });
    assert.equal(singleUpdateRes.status, 200);
    const updatedStory = storySchema.parse(((await singleUpdateRes.json()) as { story: unknown }).story);
    assert.equal(updatedStory.id, createdStory.id);
    assert.equal(updatedStory.title, '雨夜电梯·修订版');

    // Creating a second story makes storyId ambiguous again -> 400 STORY_ID_REQUIRED with availableStoryIds
    const secondStoryRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'create',
        params: { title: '第二分支', start: 's1', nodes: [{ id: 's1', title: '结局', type: 'ending' }] },
      }),
    });
    assert.equal(secondStoryRes.status, 201);
    const ambiguousUpdateRes = await app.request('/projects/p1/interactive', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        subAction: 'update',
        params: { title: '歧义更新' },
      }),
    });
    assert.equal(ambiguousUpdateRes.status, 400);
    const ambiguousBody = (await ambiguousUpdateRes.json()) as { error?: string; availableStoryIds?: string[] };
    assert.equal(ambiguousBody.error, 'STORY_ID_REQUIRED');
    assert.equal(ambiguousBody.availableStoryIds?.length, 2);

    // 5. update_node accepts { id, patch: { data: { ... } } } alias cleanly
    const graphNodes = (storedGraph.nodes as Array<{ id: string; data: Record<string, unknown> }>) ?? [];
    const existingNodeId = graphNodes[0]!.id;
    const patchOpRes = await app.request('/projects/p1/canvas/author', {
      method: 'POST',
      headers: { [INTERNAL_SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-patch-alias-1',
        workspaceId: 'ws-1',
        projectId: 'p1',
        canvasId: 'c1',
        expectedRevision: String(revision),
        operations: [
          { op: 'update_node', id: existingNodeId, patch: { data: { prompt: 'Updated via patch alias' } } },
        ],
      }),
    });
    assert.equal(patchOpRes.status, 200);
    const updatedNodes = (storedGraph.nodes as Array<{ id: string; data: Record<string, unknown> }>) ?? [];
    const updatedTarget = updatedNodes.find(n => n.id === existingNodeId);
    assert.equal(updatedTarget?.data.prompt, 'Updated via patch alias');
  });
});
