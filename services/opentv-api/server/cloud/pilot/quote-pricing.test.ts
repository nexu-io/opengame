import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import { TV_MAX_BATCH_COUNT, TV_QUOTE_MAX_NODES } from '../../../../../packages/opentv-contracts/quote-scope.ts';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { CanvasNode } from '../../../../../packages/opentv-shared/types.ts';
import type { Amr } from '../auth/amr.ts';
import type { CloudEnv } from '../auth/session.ts';
import { quoteInputs } from './estimate-inputs.ts';
import { createBlankStory } from '../../../../../packages/opentv-shared/interactive-templates.ts';
import { jobs } from '../routes/interactive/jobs.ts';
import { start } from '../routes/generation/runs.ts';
import type { Denied } from './access.ts';
import { planSteps } from '../workers/gen/plan.ts';
import { advance, type JobView, type Transport } from '../workers/gen/queue.ts';
import {
  media as pilotMedia,
  normalizeCloudCatalogRow,
  prepareMediaEstimateSpec,
  type CloudCatalogModelEntry,
} from './media.ts';
import { NodePricingDenied, priceNodesWithDedup } from './quote-pricing.ts';
import { fingerprint, quotes, selectQuotedNodes, signQuoteCard } from './quotes.ts';
import { adaptCanvasNodesForCloud, resolveKnownLegacyTemplateModelSlug } from './template-models.ts';

const ACTOR: WorkspaceActor = {
  appUserId: 'u-1',
  workspaceId: 'ws-1',
  memberId: 'm-1',
  role: 'owner',
  writable: true,
};

const LIVE_CATALOG: CloudCatalogModelEntry[] = [
  {
    id: 'opendesign:nano-banana-3',
    name: 'Nano Banana 3',
    displayName: 'Nano Banana 3',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'image',
    categories: ['IMAGE'],
    description: '',
    supportedModes: ['text-to-image'],
    source: 'live',
  },
  {
    id: 'opendesign:seedream-5.5',
    name: 'Seedream 5.5',
    displayName: 'Seedream 5.5',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'image',
    categories: ['IMAGE'],
    description: '',
    supportedModes: ['text-to-image'],
    source: 'live',
  },
  {
    id: 'opendesign:doubao-seedance-2-5-260628',
    name: 'Seedance 2.5',
    displayName: 'Seedance 2.5',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'video',
    categories: ['VIDEO'],
    description: '',
    supportedModes: ['image-to-video'],
    source: 'live',
  },
  {
    id: 'opendesign:happywan',
    name: 'HappyWan',
    displayName: 'HappyWan',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'video',
    categories: ['VIDEO'],
    description: '',
    supportedModes: ['image-to-video'],
    source: 'live',
  },
  {
    id: 'opendesign:wan3.0-video',
    name: 'Wan 3.0',
    displayName: 'Wan 3.0',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'video',
    categories: ['VIDEO'],
    description: '',
    supportedModes: ['image-to-video'],
    source: 'live',
  },
  {
    id: 'opendesign:byteplus-tts-2',
    name: 'BytePlus TTS 2',
    displayName: 'BytePlus TTS 2',
    providerId: 'opendesign-account',
    providerKind: 'opendesign-account',
    modality: 'audio',
    audioSubKind: 'tts',
    categories: ['AUDIO'],
    description: '',
    supportedModes: ['text-to-speech'],
    source: 'live',
  },
];

describe('OPEND-8396: Large canvas quote deduplication, bounded concurrency & 500-node cap', () => {
  it('deduplicates 120 identical-spec nodes into 2 AMR estimate calls and preserves deterministic costs', async () => {
    const nodes: Array<{ id: string; type: string; data: Record<string, unknown> }> = [];
    for (let i = 0; i < 60; i++) {
      nodes.push({
        id: `img-${i}`,
        type: 'image',
        data: { model: 'opendesign:nano-banana-3', aspectRatio: '9:16', resolution: '1K', prompt: `Shot ${i}` },
      });
    }
    for (let i = 0; i < 60; i++) {
      nodes.push({
        id: `vid-${i}`,
        type: 'video',
        data: { model: 'opendesign:happywan', aspectRatio: '9:16', resolution: '720p', durationSec: 5, prompt: `Motion ${i}` },
      });
    }

    assert.equal(TV_QUOTE_MAX_NODES, 500);
    assert.equal(selectQuotedNodes(nodes).length, 120);

    let amrCalls = 0;
    const fakeFetch: typeof fetch = async (_url, init) => {
      amrCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      const credits = body.model === 'happywan' ? 20 : 5;
      return new Response(JSON.stringify({ exact: true, range: false, credits }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const mediaApi = pilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal', AMR_INTERNAL_TOKEN: 'secret-token' },
      fakeFetch,
    );

    const result = await priceNodesWithDedup(nodes, {
      getCacheKey: (n) => {
        const prepared = mediaApi.prepareEstimate({ ...n.data, nodeType: n.type });
        return { key: prepared.cacheKey, batchCount: prepared.batchCount, zeroCost: prepared.modality === 'text' };
      },
      estimateUnit: (n) => mediaApi.estimateUnit(ACTOR, { ...n.data, nodeType: n.type, batchCount: 1 }),
    });

    assert.equal(amrCalls, 2, '120 nodes across 2 specs must trigger exactly 2 AMR estimate calls');
    assert.equal(result.uniqueEstimates, 2);
    assert.equal(result.baseline, BigInt(60 * 5 + 60 * 20));
    assert.deepEqual([...result.costs.keys()].slice(0, 3), ['img-0', 'img-1', 'img-2']);
  });

  it('retries transient 503 once on AMR pricing/estimate before succeeding', async () => {
    let attempts = 0;
    const fakeFetch: typeof fetch = async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503 });
      }
      return new Response(JSON.stringify({ exact: true, range: false, credits: 12 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const mediaApi = pilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal', AMR_INTERNAL_TOKEN: 'secret-token' },
      fakeFetch,
    );
    const cost = await mediaApi.estimate(ACTOR, { model: 'opendesign:nano-banana-3', nodeType: 'image' });
    assert.equal(attempts, 2);
    assert.equal(cost, 12n);
  });
});

describe('OPEND-8454: Prism/desktop template model adaptation & actionable pricing errors', () => {
  it('rebinds all legacy Prism/LibTV template models (白骨借皮 / 赛博修仙 / 机械纪元) to authorized cloud models', () => {
    const rawNodes: CanvasNode[] = [
      { id: 'n1', type: 'image', position: { x: 0, y: 0 }, data: { nodeType: 'image', label: 'Img1', model: 'libtv/image', status: 'completed' } },
      { id: 'n2', type: 'image', position: { x: 0, y: 0 }, data: { nodeType: 'image', label: 'Img2', model: 'nebula-ultra', status: 'completed' } },
      { id: 'n3', type: 'image', position: { x: 0, y: 0 }, data: { nodeType: 'image', label: 'Img3', model: 'doubao-seedream-5-5', status: 'completed' } },
      { id: 'n4', type: 'video', position: { x: 0, y: 0 }, data: { nodeType: 'video', label: 'Vid1', model: 'star-video2.5', status: 'completed' } },
      { id: 'n5', type: 'video', position: { x: 0, y: 0 }, data: { nodeType: 'video', label: 'Vid2', model: 'wanx3.0', status: 'completed' } },
      { id: 'n6', type: 'video', position: { x: 0, y: 0 }, data: { nodeType: 'video', label: 'Vid3', model: 'topaz-video-upscaler', status: 'completed' } },
      { id: 'n7', type: 'video', position: { x: 0, y: 0 }, data: { nodeType: 'video', label: 'Vid4', model: 'unknown-future-vendor/v9', status: 'completed' } },
      { id: 'n8', type: 'editor', position: { x: 0, y: 0 }, data: { nodeType: 'editor', label: 'Editor', status: 'completed' } },
    ];

    const adapted = adaptCanvasNodesForCloud(rawNodes, LIVE_CATALOG, {}, { fallbackUnknownModels: true });
    assert.equal(adapted[0].data.model, 'opendesign:nano-banana-3');
    assert.equal(adapted[1].data.model, 'opendesign:nano-banana-3');
    assert.equal(adapted[2].data.model, 'opendesign:seedream-5.5');
    assert.equal(adapted[3].data.model, 'opendesign:doubao-seedance-2-5-260628');
    assert.equal(adapted[4].data.model, 'opendesign:wan3.0-video');
    assert.equal(adapted[5].data.model, 'opendesign:happywan');
    assert.equal(adapted[6].data.model, 'opendesign:happywan', 'unknown third-party model falls back to authorized cloud model');
    assert.equal(adapted[7].data.model, undefined, 'editor node remains unpriced');
  });

  it('remaps historical saved canvases containing legacy libtv/image & star-video2.5 in quotes and planSteps while refusing unknown models like sound-effects', async () => {
    assert.equal(resolveKnownLegacyTemplateModelSlug('libtv/image', LIVE_CATALOG), 'nano-banana-3');
    assert.equal(resolveKnownLegacyTemplateModelSlug('star-video2.5', LIVE_CATALOG), 'doubao-seedance-2-5-260628');
    assert.equal(resolveKnownLegacyTemplateModelSlug('sound-effects', LIVE_CATALOG), undefined);
    assert.equal(resolveKnownLegacyTemplateModelSlug('opendesign:nano-banana-3', LIVE_CATALOG), undefined);

    const legacyGraph = {
      nodes: [
        { id: 'img-old', type: 'image', position: { x: 0, y: 0 }, data: { label: 'Old', model: 'libtv/image', prompt: 'hero' } },
        { id: 'vid-old', type: 'video', position: { x: 300, y: 0 }, data: { label: 'OldV', model: 'star-video2.5', prompt: 'pan', durationSec: 5 } },
      ] as unknown as CanvasNode[],
      edges: [{ id: 'e1', source: 'img-old', target: 'vid-old' }],
    };

    const steps = planSteps(legacyGraph, undefined, LIVE_CATALOG);
    assert.equal(JSON.parse(steps[0].body).model, 'nano-banana-3');
    assert.equal(JSON.parse(steps[1].body).model, 'doubao-seedance-2-5-260628');

    const pricedModels: string[] = [];
    const fakeDb = {
      async query(sql: string) {
        if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
          return { rows: [{ owner_member_id: ACTOR.memberId, visibility: 'team' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_canvases')) {
          return { rows: [{ graph: JSON.stringify(legacyGraph), revision: '1' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    } as unknown as Pool;
    const fakeMedia = {
      async catalog() {
        return LIVE_CATALOG;
      },
      prepareEstimate(spec: unknown) {
        return prepareMediaEstimateSpec(spec);
      },
      async estimateUnit(_actor: WorkspaceActor, spec: Record<string, unknown>) {
        pricedModels.push(String(spec.model));
        return 10n;
      },
      async estimate(_actor: WorkspaceActor, spec: Record<string, unknown>) {
        pricedModels.push(String(spec.model));
        return 10n;
      },
    };
    const app = new Hono<CloudEnv>();
    app.use('*', async (c, next) => {
      c.set('actor', ACTOR);
      c.set('sessionSecret', 'sess-secret-legacy');
      await next();
    });
    app.route('/', quotes(fakeDb, {} as Amr, fakeMedia, 'quote-secret-123'));

    const res = await app.request('http://opentv.test/projects/p-old/quote-confirmations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ canvasId: 'c-old', expectedRevision: '1', batchId: 'b-old' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(pricedModels.sort(), ['opendesign:doubao-seedance-2-5-260628', 'opendesign:nano-banana-3']);
  });

  it('enriches AMR 400 invalid_request with offending nodeId and model name', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'INVALID_REQUEST', message: 'invalid_request' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const mediaApi = pilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal', AMR_INTERNAL_TOKEN: 'secret-token' },
      fakeFetch,
    );

    await assert.rejects(
      () =>
        priceNodesWithDedup(
          [{ id: 'node-legacy-1', type: 'image', data: { model: 'libtv/image' } }],
          {
            getCacheKey: (n) => {
              const prepared = prepareMediaEstimateSpec({ ...n.data, nodeType: n.type });
              return { key: prepared.cacheKey, batchCount: prepared.batchCount };
            },
            estimateUnit: (n) => mediaApi.estimateUnit(ACTOR, { ...n.data, nodeType: n.type, batchCount: 1 }),
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof NodePricingDenied);
        assert.equal(err.status, 400);
        assert.equal(err.nodeId, 'node-legacy-1');
        assert.equal(err.model, 'libtv/image');
        assert.match(err.detail ?? '', /node-legacy-1/);
        assert.match(err.detail ?? '', /libtv\/image/);
        return true;
      },
    );
  });
});

describe('OPEND-8400: Multi-take batchCount (1-4) pricing, job expansion & DAG fan-in', () => {
  it('prices batchCount 2 and 4 with a single shared AMR call and multiplies credits accurately', async () => {
    let amrCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      amrCalls += 1;
      return new Response(JSON.stringify({ exact: true, range: false, credits: 10 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const mediaApi = pilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal', AMR_INTERNAL_TOKEN: 'secret-token' },
      fakeFetch,
    );

    const nodes = [
      { id: 'img-x1', type: 'image', data: { model: 'opendesign:nano-banana-3', batchCount: 1 } },
      { id: 'img-x2', type: 'image', data: { model: 'opendesign:nano-banana-3', batchCount: 2 } },
      { id: 'img-x4', type: 'image', data: { model: 'opendesign:nano-banana-3', batchCount: 4 } },
    ];

    const res = await priceNodesWithDedup(nodes, {
      getCacheKey: (n) => {
        const prepared = mediaApi.prepareEstimate({ ...n.data, nodeType: n.type });
        return { key: prepared.cacheKey, batchCount: prepared.batchCount };
      },
      estimateUnit: (n) => mediaApi.estimateUnit(ACTOR, { ...n.data, nodeType: n.type, batchCount: 1 }),
    });

    assert.equal(amrCalls, 1, 'batchCount 1, 2, 4 with identical spec must share 1 AMR estimate');
    assert.equal(res.costs.get('img-x1'), 10n);
    assert.equal(res.costs.get('img-x2'), 20n);
    assert.equal(res.costs.get('img-x4'), 40n);
    assert.equal(res.baseline, 70n);

    // Rejects batchCount > TV_MAX_BATCH_COUNT
    assert.throws(() => prepareMediaEstimateSpec({ model: 'opendesign:nano-banana-3', batchCount: TV_MAX_BATCH_COUNT + 1 }));
  });

  it('expands batchCount=3 into 3 jobs/orders on quote confirm and advances downstream only after all parent takes settle', async () => {
    const graph = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { label: 'Hero', model: 'opendesign:nano-banana-3', prompt: 'Hero shot', resolution: '1K', batchCount: 3 },
        },
        {
          id: 'vid-1',
          type: 'video',
          position: { x: 300, y: 0 },
          data: { label: 'Motion', model: 'kling-video-o3', prompt: 'Animate', durationSec: 5 },
        },
      ],
      edges: [{ id: 'e1', source: 'img-1', target: 'vid-1' }],
    } as { nodes: CanvasNode[]; edges: Array<{ id: string; source: string; target: string }> };

    const steps = planSteps(graph);
    assert.equal(steps[0].nodeId, 'img-1');
    assert.equal(steps[0].batchCount, 3);
    assert.equal(steps[1].nodeId, 'vid-1');
    assert.equal(steps[1].batchCount, undefined);

    // Confirm quote creates 3 jobs for img-1 + 1 job for vid-1 = 4 jobs and 4 orders
    const createdJobs: Array<{ job_id: string; node_id: string; status: JobView['status'] }> = [];
    const createdOrders: Array<{ job_id: string; node_id: string; order_seq: string; idempotency_key: string }> = [];
    const graphText = JSON.stringify(graph);
    let jobSeq = 0;

    const queryImpl = async (sql: string, params: unknown[] = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects')) {
        return { rows: [{ owner_member_id: 'm-1', visibility: 'team' }], rowCount: 1 };
      }
      if (sql.includes('SELECT graph::text, revision::text FROM tv_canvases')) {
        return { rows: [{ graph: graphText, revision: '1' }], rowCount: 1 };
      }
      if (sql.includes('SELECT auth_user_id FROM tv_auth_sessions')) {
        return { rows: [{ auth_user_id: 'auth-1' }], rowCount: 1 };
      }
      if (sql.includes('SELECT 1 FROM tv_canvases c') && sql.includes('JOIN tv_auth_sessions')) {
        return { rows: [{ '?column?': 1 }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO tv_quote_confirmations')) return { rows: [], rowCount: 1 };
      if (sql.includes('SELECT 1 FROM tv_quote_confirmations')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (sql.includes('INSERT INTO tv_dag_runs')) return { rows: [], rowCount: 1 };
      if (sql.includes('INSERT INTO tv_jobs')) {
        const nodeIds = params[4] as string[];
        for (const nid of nodeIds) {
          createdJobs.push({ job_id: `job-${++jobSeq}`, node_id: nid, status: 'queued' });
        }
        return { rows: [], rowCount: nodeIds.length };
      }
      if (sql.includes('SELECT job_id, node_id FROM tv_jobs')) {
        return { rows: createdJobs.map((j) => ({ job_id: j.job_id, node_id: j.node_id })), rowCount: createdJobs.length };
      }
      if (sql.includes('SELECT COALESCE(max(order_seq)')) {
        return { rows: [{ seq: String(createdOrders.length) }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO tv_video_orders')) {
        createdOrders.push({
          job_id: String(params[4]),
          node_id: String(params[3]),
          order_seq: String(params[5]),
          idempotency_key: String(params[6]),
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT 1 FROM tv_dag_runs')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (sql.includes('FROM tv_jobs j JOIN tv_dag_runs r')) {
        return {
          rows: createdJobs.map((j) => ({
            id: j.job_id,
            runId: 'run-1',
            projectId: 'p-1',
            canvasId: 'c-1',
            nodeId: j.node_id,
            status: j.status,
          })),
          rowCount: createdJobs.length,
        };
      }
      if (sql.includes('UPDATE tv_dag_runs SET status=')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    };
    const db = { query: queryImpl, async connect() { return { query: queryImpl, release() {} }; } } as unknown as Pool;

    const enqueued: string[] = [];
    let savedPlan: { sessionHash: string; steps: typeof steps } | null = null;
    const bus = {
      client: { async publish() { return 1; } },
      queue: { async remove() {} },
      async save(_ws: string, _run: string, plan: { sessionHash: string; steps: typeof steps }) { savedPlan = plan; },
      async load() { return savedPlan; },
      async enqueue(_ws: string, jobId: string) { enqueued.push(jobId); },
      async reserve() { return true; },
      async release() { return 1; },
      async close() {},
    } as unknown as Transport;

    const amr = {
      async membership() { return ACTOR; },
    } as unknown as Amr;

    // A historical alias prefers Kling 4.0, but only 4.5 Preview is in this workspace.
    const videoQuotes: unknown[] = [];
    const imageQuotes: unknown[] = [];
    const fakeFetch: typeof fetch = async (_u, init) => {
      if (!init?.body) return Response.json({ models: [
        { model: 'nano-banana-3', kind: 'image', capabilities: { resolutions: ['2K'] } },
        { model: 'kling-4.5-preview', kind: 'video', capabilities: { resolutions: ['1080p', '480p'] } },
      ] });
      const b = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      if (b.model === 'kling-4.5-preview') videoQuotes.push(b);
      else imageQuotes.push(b);
      return new Response(JSON.stringify({ exact: true, range: false, credits: b.model === 'kling-4.5-preview' ? 25 : 10 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const mediaApi = pilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal', AMR_INTERNAL_TOKEN: 'secret-token' },
      fakeFetch,
    );

    const app = new Hono<CloudEnv>();
    app.use('*', async (c, next) => {
      c.set('actor', ACTOR);
      c.set('sessionSecret', 'session-secret-xyz');
      await next();
    });
    app.route('/', quotes(db, amr, mediaApi, 'quote-secret-123', () => bus));

    const batchPayload = { canvasId: 'c-1', expectedRevision: '1', batchId: 'b-multi' };
    const previewRes = await app.request('http://opentv.test/projects/p-1/quote-confirmations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(batchPayload),
    });
    assert.equal(previewRes.status, 200);
    const card = (await previewRes.json()) as { quoteId: string; baselineCost: string };
    assert.equal(card.baselineCost, String(3 * 10 + 25), 'baseline must include 3 takes of img-1 + 1 take of vid-1');

    const confirmRes = await app.request(
      `http://opentv.test/projects/p-1/quote-confirmations/${encodeURIComponent(card.quoteId)}/confirm`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batchPayload),
      },
    );
    assert.equal(confirmRes.status, 200);
    assert.equal(imageQuotes.length, 2);
    for (const quote of imageQuotes) assert.partialDeepStrictEqual(quote, { size: '2K', resolution: '2K' });
    const image = (await bus.load('ws-1', 'run-1'))?.steps.find(step => step.nodeId === 'img-1');
    assert.equal(JSON.parse(image!.body).output.resolution, '2K');
    assert.equal(image!.quotedImageResolution, '2K');
    assert.equal(videoQuotes.length, 2);
    for (const quote of videoQuotes) {
      assert.partialDeepStrictEqual(quote, { resolution: '480p', input_images: 1 });
    }
    const dispatched = (await bus.load('ws-1', 'run-1'))?.steps.find(step => step.nodeId === 'vid-1');
    assert.equal(dispatched!.quotedVideoResolution, '480p');
    assert.partialDeepStrictEqual(JSON.parse(dispatched!.body), { model: 'kling-4.5-preview', resolution: '480p' });
    assert.equal(createdJobs.filter((j) => j.node_id === 'img-1').length, 3);
    assert.equal(createdJobs.filter((j) => j.node_id === 'vid-1').length, 1);
    assert.equal(createdOrders.length, 4);
    assert.equal(new Set(createdOrders.map((o) => o.idempotency_key)).size, 4, 'every take order must have a unique idempotency key');
    assert.equal(enqueued.length, 3, 'all 3 img-1 takes enqueue immediately; vid-1 waits');

    // Only 1 of 3 takes finished -> vid-1 must still wait for remaining 2 in-flight takes
    createdJobs[0].status = 'succeeded';
    enqueued.length = 0;
    await advance(db, bus, 'ws-1', 'run-1');
    assert.equal(enqueued.includes(createdJobs[3].job_id), false, 'vid-1 must wait while sibling img-1 takes are in-flight');

    // All 3 takes settled (2 succeeded, 1 failed) -> vid-1 now advances!
    createdJobs[1].status = 'succeeded';
    createdJobs[2].status = 'failed';
    enqueued.length = 0;
    await advance(db, bus, 'ws-1', 'run-1');
    assert.equal(enqueued.includes(createdJobs[3].job_id), true, 'vid-1 advances once all parent takes settle with >= 1 succeeded');
  });
});

describe('OPEND-8364: Catalog non-TV modality filtering & video estimate audio capability parity', () => {
  it('excludes 3D mesh and unknown AMR modalities (e.g. Hunyuan 3D 3.6) instead of misclassifying them as image', () => {
    assert.equal(
      normalizeCloudCatalogRow({ id: 'hunyuan-3d-3.6', display_name: 'Hunyuan 3D 3.6', kind: '3d' }, {}),
      null,
    );
    assert.equal(
      normalizeCloudCatalogRow({ id: 'hunyuan-3d-3.6', display_name: 'Hunyuan 3D 3.6' }, {}),
      null,
    );
    assert.equal(
      normalizeCloudCatalogRow({ id: 'future-gaussian-v1', kind: 'mesh' }, {}),
      null,
    );
    assert.equal(
      normalizeCloudCatalogRow({ id: 'future-4d-gen', kind: '4d' }, {}),
      null,
    );
    assert.equal(
      normalizeCloudCatalogRow({ id: 'unknown-modality-model', kind: 'experimental_cad' }, {}),
      null,
    );

    const validImage = normalizeCloudCatalogRow({ id: 'nano-banana-3', kind: 'image' }, {});
    assert.equal(validImage?.modality, 'image');
    assert.equal(validImage?.id, 'opendesign:nano-banana-3');

    const legacyImageNoKind = normalizeCloudCatalogRow({ id: 'seedream-5.5' }, {});
    assert.equal(legacyImageNoKind?.modality, 'image');

    const validVideo = normalizeCloudCatalogRow({ id: 'happywan', kind: 'video' }, {});
    assert.equal(validVideo?.modality, 'video');
  });

  it('aligns prepareMediaEstimateSpec video audio parameter with live catalog capabilities.audio', () => {
    // Model with audio unsupported (e.g. wan-2.7 / kling-4.5-preview) omits `audio` even when generateAudio is set
    const noAudioEst = prepareMediaEstimateSpec(
      { model: 'opendesign:wan-2.7', nodeType: 'video', durationSec: 5, resolution: '720p', generateAudio: true },
      {},
      { capabilities: { audio: { values: [] } } },
    );
    assert.equal(noAudioEst.amrBody?.audio, undefined);

    // Always-on audio model (e.g. magi-2) omits `audio: "off"` when generateAudio is false, keeps `audio: "on"` when true
    const alwaysOnOff = prepareMediaEstimateSpec(
      { model: 'opendesign:magi-2', nodeType: 'video', durationSec: 5, generateAudio: false },
      {},
      { capabilities: { audio: { values: ['on'], default: 'on' } } },
    );
    assert.equal(alwaysOnOff.amrBody?.audio, undefined);

    const alwaysOnTrue = prepareMediaEstimateSpec(
      { model: 'opendesign:magi-2', nodeType: 'video', durationSec: 5, generateAudio: true },
      {},
      { capabilities: { audio: { values: ['on'], default: 'on' } } },
    );
    assert.equal(alwaysOnTrue.amrBody?.audio, 'on');

    // Realistic AMR rows omit `capabilities.audio` altogether — SSOT bare-model fallback must still align with execution
    const realisticNoAudioCap = { capabilities: { resolutions: ['720p', '1080p'], durations: [5, 10] } };
    assert.equal(
      prepareMediaEstimateSpec(
        { model: 'opendesign:wan-2.7', nodeType: 'video', durationSec: 5, resolution: '720p', generateAudio: true },
        {},
        realisticNoAudioCap,
      ).amrBody?.audio,
      undefined,
    );
    assert.equal(
      prepareMediaEstimateSpec(
        { model: 'opendesign:kling-4.5-preview', nodeType: 'video', durationSec: 5, resolution: '1080p', generateAudio: false },
        {},
        realisticNoAudioCap,
      ).amrBody?.audio,
      undefined,
    );
    assert.equal(
      prepareMediaEstimateSpec(
        { model: 'opendesign:magi-2', nodeType: 'video', durationSec: 5, generateAudio: false },
        {},
        realisticNoAudioCap,
      ).amrBody?.audio,
      undefined,
    );
    assert.equal(
      prepareMediaEstimateSpec(
        { model: 'opendesign:magi-2', nodeType: 'video', durationSec: 5, generateAudio: true },
        {},
        realisticNoAudioCap,
      ).amrBody?.audio,
      'on',
    );

    // Offline/no-capabilities fallback preserves existing generateAudio -> audio mapping for standard models
    const fallbackEst = prepareMediaEstimateSpec(
      { model: 'opendesign:happywan', nodeType: 'video', durationSec: 5, generateAudio: false },
      {},
    );
    assert.equal(fallbackEst.amrBody?.audio, 'off');
  });
});

it('groups equal estimate payloads without sharing a price across tiers or image operations', async () => {
  const nodes = [
    ['video', 'kling-4.5-preview', '480p', 0],
    ['video', 'kling-4.5-preview', '1080p', 0],
    ['video', 'minimax-h3', '720p', 0],
    ['video', 'minimax-h3', '768p', 0],
    ['image', 'nano-banana-3', '2K', 0],
    ['image', 'nano-banana-3', '4K', 0],
    ['image', 'nano-banana-3', '2K', 1],
  ].map(([nodeType, model, resolution, inputImages], index) => ({
    id: String(index), data: { nodeType, model, resolution, inputImages },
  }));
  const requests: string[] = [];
  const pricing = pilotMedia({ AMR_API_INTERNAL_URL: 'https://media.invalid', AMR_INTERNAL_TOKEN: 'fixture' },
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push([body.resolution, body.operation, body.input_images].join('/'));
      return Response.json({ exact: true, credits: requests.length });
    });
  const result = await priceNodesWithDedup(nodes, {
    getCacheKey: node => ({ key: pricing.prepareEstimate(node.data).cacheKey, batchCount: 1 }),
    estimateUnit: node => pricing.estimateUnit(ACTOR, node.data),
  });
  assert.equal(result.uniqueEstimates, 6);
  assert.deepEqual(requests.sort(), ['480p//0', '1080p//0', '768p//0', '2K/generations/0', '4K/generations/0', '2K/edits/1'].sort());
  assert.equal(result.costs.get('2'), result.costs.get('3'));
  assert.notEqual(result.costs.get('0'), result.costs.get('1'));
  assert.notEqual(result.costs.get('4'), result.costs.get('5'));
});

it('excludes 480p from both Seedance 2.6 variants even when published as the default', async () => {
  for (const model of ['doubao-seedance-2-6-261215', 'doubao-seedance-2-6-flash-261215']) {
    const entry = normalizeCloudCatalogRow({ model, kind: 'video',
      capabilities: { resolutions: { values: ['480p', '720p', '1080p'], default: '480p' } } }, {})!;
    assert.deepEqual(entry.capabilities?.resolutions, ['720p', '1080p']);
    const data = { nodeType: 'video', model, resolution: '480P' };
    let calls = 0;
    const pricing = pilotMedia({}, async () => { calls++; throw new Error('Unexpected request'); });
    await assert.rejects(pricing.estimateUnit(ACTOR, data, entry), /INVALID_RESOLUTION/);
    assert.throws(() => planSteps({ nodes: [{ id: 'v', type: 'video', data } as never] }, 'v', [entry]), /INVALID_RESOLUTION/);
    assert.equal(calls, 0);
  }
});

describe('Media quote tiers', () => {
  for (const [resolution, edits] of [['1K', false], ['720p', false], ['', false], ['   ', false], ['1K', true]] as const) {
    it(`adapts ${JSON.stringify(resolution)} to the published ${edits ? 'edit' : 'generation'} tier before pricing`, async () => {
      const node = { id: 'image', type: 'image', data: {
        model: 'nano-banana-3', prompt: 'scene', resolution, ...(edits ? { referenceImages: ['still'] } : {}),
      } };
      const graph = { nodes: [node], edges: [] };
      const profile = (tier: string) => ({ profiles: [{ aspect_ratio: '1:1', resolution: tier }] });
      const entry = { ...LIVE_CATALOG[0], capabilities: { outputProfiles: {
        generations: profile(edits ? '1K' : '2K'), edits: profile('2K'),
      } } };
      const tiers = new Map<string, string>();
      const { items } = await quoteInputs([node], graph, tiers, async () => [entry]);
      const spec = prepareMediaEstimateSpec(items[0].data, {}, entry);
      assert.partialDeepStrictEqual(spec.amrBody, {
        operation: edits ? 'edits' : 'generations', size: '2K', resolution: '2K', ratio: '1:1',
      });
      assert.equal(tiers.get(node.id), '2K');
      const [step] = planSteps(graph as never, node.id, [entry], Object.fromEntries(tiers));
      assert.deepEqual(JSON.parse(step.body).output, { aspect_ratio: '1:1', resolution: '2K' });
    });
  }

  it('pins the confirmed image tier across catalog changes and rejects a delisted tier', () => {
    const graph = { nodes: [{ id: 'image', type: 'image', data: { model: 'nano-banana-3', resolution: '1K' } }] };
    const plan = (resolutions: string[]) => planSteps(graph as never, 'image', [
      { ...LIVE_CATALOG[0], capabilities: { resolutions } },
    ], { image: '2K' });
    assert.equal(JSON.parse(plan(['1K', '2K'])[0].body).output.resolution, '2K');
    assert.throws(() => plan(['1K']), /INVALID_RESOLUTION/);
  });

  it('binds effective video parameters at equal prices and rejects drift before deferred dispatch', async () => {
    const node = { id: 'v', type: 'video', data: {
      model: 'happywan', aspectRatio: '16:9', durationSec: 6, generateAudio: true, batchCount: 2,
    } };
    const graph = { nodes: [node], edges: [] };
    const entry = { ...LIVE_CATALOG[3], capabilities: { durations: [6], resolutions: ['720p'] } };
    const quote = async (duration: number) => {
      const tiers = new Map<string, string>();
      await quoteInputs([node], graph, tiers, async () => [{ ...entry, capabilities: { ...entry.capabilities, durations: [duration] } }]);
      return tiers;
    };
    const tiers = await quote(6);
    const signature = (bindings: Map<string, string>) => signQuoteCard('fixture', ACTOR, 'graph', new Map([['v', 10n]]), bindings);
    assert.notEqual(signature(tiers), signature(await quote(8)));
    for (const data of [{ durationSec: 8 }, { aspectRatio: '1:1' }, { batchCount: 3 },
      { generateAudio: false }, { model: 'other' }, { referenceImages: ['extra'] }]) {
      const changed = { nodes: [{ ...node, data: { ...node.data, ...data } }] };
      assert.throws(() => planSteps(changed as never, 'v', [], Object.fromEntries(tiers)), /QUOTE_CHANGED/, JSON.stringify(data));
    }
    assert.throws(() => planSteps(graph as never, 'v', [
      { ...entry, capabilities: { durations: [8] } },
    ], Object.fromEntries(tiers)), /QUOTE_CHANGED/);
  });
});

describe('Deferred generation from confirmed video inputs', () => {
  for (const interactive of [true, false]) {
    for (const change of ['same', 'duration', 'unavailable', 'price']) {
      it(`${interactive ? 'interactive story' : 'first generation'} dispatch with ${change} catalog`, async () => {
        const graph = { nodes: [{ id: 'shot', type: 'video', data: {
          model: 'kling-video-o3', prompt: 'night', durationSec: 5,
        } }], edges: [] };
        const binding = { canvasId: 'canvas', batchId: 'batch', expectedRevision: '1', nodeId: 'shot' };
        const draft = createBlankStory({ projectId: 'project' });
        Object.assign(draft.nodes[0].media, { sourceCanvasId: 'canvas', sourceCanvasNodeId: 'shot' });
        const entry = { ...LIVE_CATALOG[3], id: 'opendesign:kling-4.5-preview',
          capabilities: { durations: [8], resolutions: ['480p'] } };
        const tiers = new Map<string, string>();
        await quoteInputs(graph.nodes, graph, tiers, async () => [entry]);
        tiers.set('unit:shot', '10');
        tiers.set('quote:inputs', 'bound');
        const quote = { node_id: 'shot', video_resolutions: Object.fromEntries(tiers), execution_id: 'run', batch_id: 'batch',
          input_fingerprint: fingerprint('project', binding, JSON.stringify(graph)), graph: JSON.stringify(graph), revision: '1' };
        let locked = false;
        let orders = 0;
        let loads = 0;
        const query = async (sql: string) => {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) locked = sql === 'BEGIN';
          if (sql.includes('FROM tv_interactive_stories')) return { rows: [{ draft, story_id: draft.id, project_id: 'project' }] };
          if (sql.includes('FROM tv_quote_confirmations')) return { rows: [quote], rowCount: 1 };
          if (sql.includes('FROM tv_canvases')) return { rows: [{ graph, graph_text: JSON.stringify(graph), revision: '1' }] };
          if (sql.includes('SELECT job_id, node_id, status')) return { rows: [{ job_id: 'job', node_id: 'shot', status: 'queued' }] };
          if (sql.startsWith('SELECT 1 FROM tv_video_orders')) return { rowCount: orders };
          if (sql.includes('COALESCE(max')) return { rows: [{ seq: '0' }] };
          if (sql.includes('INSERT INTO tv_video_orders')) orders++;
          if (sql.includes('FROM tv_jobs j') && orders) return {
            rows: [{ id: 'job', nodeId: 'shot', runId: 'run', canvasId: 'canvas', status: 'running' }], rowCount: 1,
          };
          return { rows: [], rowCount: 0 };
        };
        const db = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
        let steps: ReturnType<typeof planSteps> = [];
        const bus = { async save(_ws: string, _run: string, plan: { steps: typeof steps }) { steps = plan.steps; },
          async load() { return { steps }; }, client: { async publish() {} },
        } as unknown as Transport;
        const media = { estimateUnit: async () => {
          assert.equal(locked, false);
          return change === 'price' ? 11n : 10n;
        }, catalog: async () => {
          assert.equal(locked, false);
          loads++;
          if (change === 'unavailable' || orders) throw new Error('offline');
          return [{ ...entry, capabilities: { ...entry.capabilities, durations: [change === 'duration' ? 10 : 8] } }];
        } };
        const app = new Hono<CloudEnv>();
        app.use('*', async (c, next) => {
          c.set('actor', ACTOR);
          c.set('sessionSecret', 'session');
          await next();
        });
        app.onError((error, c) => c.json({ error: error.message }, (error as Denied).status ?? 500));
        jobs(app, db, bus, undefined, media);
        const submit = async () => {
          if (!interactive) {
            const result = await start(db, bus, ACTOR, {
              project: 'project', canvas: 'canvas', node: 'shot', quoteId: 'quote', sessionHash: 'session', media,
            }).catch((error: Denied) => ({ code: error.status, error: error.message }));
            return 'jobs' in result ? 202 : result.code;
          }
          const res = await app.request('/' + draft.id + '/generate-node', { method: 'POST',
            body: JSON.stringify({ nodeId: draft.nodes[0].id, target: 'video', quoteId: 'quote' }) });
          if (res.status === 202) assert.partialDeepStrictEqual(await res.json(), { runId: 'run', jobs: [{ id: 'job' }] });
          return res.status;
        };
        assert.equal(await submit(), change === 'same' ? 202 : change === 'unavailable' ? 503 : 409);
        if (change === 'same') {
          assert.partialDeepStrictEqual(JSON.parse(steps[0].body), { duration: 8, model: 'kling-4.5-preview' });
          assert.equal(await submit(), 202);
        }
        assert.equal(orders, change === 'same' ? 1 : 0);
        assert.equal(loads, 1);
      });
    }
  }
});

describe('Batch confirmation and pilot retake', () => {
  for (const scenario of ['same', 'price', 'replacement', 'edited', 'retake-price']) {
    it(`checks the signed batch and the completed upstream take on ${scenario}`, async () => {
      const frame = { id: 'frame', type: 'image', data: { model: 'nano-banana-3', prompt: 'sun',
        outputAssets: [] as { id: string; kind: string }[] } };
      const shot = { id: 'shot', type: 'video', data: { model: 'happywan', durationSec: 5, prompt: 'rise' } };
      const graph = { nodes: [frame, shot], edges: [{ id: 'e', source: 'frame', target: 'shot' }] };
      let confirmation: Record<string, unknown> | undefined;
      let amount = 10n;
      let reserves = 0;
      let orders = 0;
      const query = async (sql: string, params: unknown[] = []) => {
        const rows = (values: unknown[]) => ({ rows: values, rowCount: values.length });
        if (sql.includes('FROM tv_projects')) return rows([{ owner_member_id: ACTOR.memberId, visibility: 'team' }]);
        if (sql.includes('SELECT graph::text')) return rows([{ graph: JSON.stringify(graph), revision: '1' }]);
        if (sql.includes('SELECT auth_user_id')) return rows([{ auth_user_id: 'user' }]);
        if (sql.includes('INSERT INTO tv_quote_confirmations')) confirmation = {
          input_fingerprint: params[6], execution_id: params[7], video_resolutions: params[11],
        };
        if (sql.includes('FROM tv_quote_confirmations')) return rows(confirmation
          ? [{ ...confirmation, replay: !params[7] || orders > 0 }] : []);
        if (sql.includes("status='succeeded'") && sql.includes('FROM tv_jobs')) {
          assert.deepEqual(params.slice(0, 2), [ACTOR.workspaceId, confirmation?.execution_id]);
          return rows([{ node_id: 'frame', job_id: 'made' }]);
        }
        if (sql.includes('UPDATE tv_quote_confirmations')) reserves++;
        if (sql.includes('SELECT job_id, node_id FROM tv_jobs')) return rows([{ job_id: 'video-job', node_id: 'shot' }]);
        if (sql.includes('COALESCE(max(order_seq)')) return rows([{ seq: '0' }]);
        if (sql.includes('INSERT INTO tv_video_orders')) orders++;
        if (sql.includes('FROM tv_jobs')) return rows([]);
        return { rows: [], rowCount: 1 };
      };
      const db = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
      const app = new Hono<CloudEnv>();
      app.use('*', async (c, next) => {
        c.set('actor', ACTOR);
        c.set('sessionSecret', 'session');
        await next();
      });
      app.route('/', quotes(db, { membership: async () => ACTOR } as unknown as Amr,
        { estimate: async (_actor, data) => (data as { nodeType: string }).nodeType === 'image' ? 100n : amount,
          catalog: async () => LIVE_CATALOG }, 'fixture'));
      const post = (path = '', extra = {}) => app.request('/projects/p/quote-confirmations' + path, {
        method: 'POST', body: JSON.stringify({ canvasId: 'c', expectedRevision: '1', batchId: 'b', ...extra }),
      });
      const preview = await post();
      assert.equal(preview.status, 200);
      const { quoteId } = await preview.json() as { quoteId: string };
      if (scenario === 'price') amount++;
      const confirm = await post('/' + quoteId + '/confirm');
      assert.equal(confirm.status, scenario === 'price' ? 409 : 200);
      if (scenario === 'price') return;
      frame.data.outputAssets.push({ id: scenario === 'replacement' ? 'other' : 'made', kind: 'image' });
      if (scenario === 'edited') shot.data.prompt = 'other';
      if (scenario === 'retake-price') amount++;
      const retry = await post('/' + quoteId + '/retakes', { targetNodeId: 'shot', requestId: 'retry' });
      assert.equal(retry.status, scenario === 'same' ? 200 : 409, await retry.text());
      assert.equal(reserves, scenario === 'same' ? 1 : 0);
      if (scenario === 'same') {
        amount++;
        const repeated = await post('/' + quoteId + '/retakes', { targetNodeId: 'shot', requestId: 'retry' });
        assert.equal(repeated.status, 200);
        const repeatConfirm = await post('/' + quoteId + '/confirm');
        assert.equal(repeatConfirm.status, 200);
        assert.equal(reserves, 1);
      }
      assert.equal(orders, reserves);
    });
  }
});
