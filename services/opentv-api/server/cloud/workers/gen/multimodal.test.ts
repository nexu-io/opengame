import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import { media as createPilotMedia, normalizeCloudMediaModel } from '../../pilot/media.ts';
import { normalizeGeneratedAssetId } from '../../routes/assets/media.ts';
import { assets as createAssetsRoutes } from '../../routes/assets/index.ts';
import { Hono } from 'hono';
import type { CloudEnv } from '../../auth/session.ts';
import type { Storage } from '../../storage/index.ts';
import { amr as createAmr, digest } from '../../auth/amr.ts';
import { dispatch, inspectDue, type Services } from './orders.ts';
import { orderKey, planSteps, type Plan } from './plan.ts';
import { advance, sanitizeJobError, type Transport } from './queue.ts';
import { processMedia } from '../media/jobs.ts';
import type { MediaObjects } from '../media/objects.ts';
import type { MediaConfig } from '../media/runtime.ts';

describe('Cloud Multimodal Generation Pipeline (Image / Video / Audio / Text)', () => {
  it('plans image, video, audio (speech & music), and text steps with opendesign: prefix stripped and DAG dependencies preserved', () => {
    const graph = {
      nodes: [
        { id: 'txt-1', type: 'text' as const, position: { x: 0, y: 0 }, data: { nodeType: 'text' as const, status: 'idle' as const, label: 'Brief', prompt: 'Cyberpunk rain alley' } },
        { id: 'img-1', type: 'image' as const, position: { x: 320, y: 0 }, data: { nodeType: 'image' as const, status: 'idle' as const, label: 'KF1', model: 'opendesign:nano-banana-2', prompt: 'Hero detective', aspectRatio: '9:16' as const, resolution: '1K' } },
        { id: 'vid-1', type: 'video' as const, position: { x: 640, y: 0 }, data: { nodeType: 'video' as const, status: 'idle' as const, label: 'Shot1', model: 'opendesign:happywan', prompt: 'Slow push-in', durationSec: 5, aspectRatio: '9:16' as const, resolution: '720p', generateAudio: false } },
        { id: 'aud-tts', type: 'audio' as const, position: { x: 640, y: 320 }, data: { nodeType: 'audio' as const, status: 'idle' as const, label: 'VO', model: 'opendesign:byteplus-tts-2', mode: 'text-to-speech' as const, prompt: '雨夜降临了', voiceId: 'zh_female_vv_uranus_bigtts' } },
        { id: 'aud-bgm', type: 'audio' as const, position: { x: 640, y: 640 }, data: { nodeType: 'audio' as const, status: 'idle' as const, label: 'BGM', model: 'opendesign:elevenlabs-music-v2', mode: 'text-to-music' as const, prompt: 'dark synthwave pulse' } },
      ],
      edges: [
        { id: 'e1', source: 'txt-1', target: 'img-1' },
        { id: 'e2', source: 'img-1', target: 'vid-1' },
      ],
    };

    const steps = planSteps(graph);
    assert.deepEqual(
      steps.map(s => [s.nodeId, s.modality, s.parents]),
      [
        ['img-1', 'image', []],
        ['vid-1', 'video', ['img-1']],
        ['aud-tts', 'audio', []],
        ['aud-bgm', 'audio', []],
      ],
    );
    const imgBody = JSON.parse(steps[0].body);
    assert.equal(imgBody.model, 'nano-banana-2');
    assert.equal(imgBody.prompt, 'Cyberpunk rain alley\nHero detective');
    assert.deepEqual(imgBody.output, { aspect_ratio: '9:16', resolution: '1K' });

    const vidBody = JSON.parse(steps[1].body);
    assert.equal(vidBody.model, 'happywan');
    assert.equal(vidBody.duration, 5);
    assert.equal(vidBody.resolution, '720p');
    assert.equal(vidBody.generate_audio, false);

    const ttsBody = JSON.parse(steps[2].body);
    assert.equal(ttsBody.model, 'byteplus-tts-2');
    assert.equal(ttsBody.voice, 'zh_female_vv_uranus_bigtts');
    assert.deepEqual(ttsBody.parameters, { text: '雨夜降临了' });

    const bgmBody = JSON.parse(steps[3].body);
    assert.equal(bgmBody.model, 'elevenlabs-music-v2');
    assert.deepEqual(bgmBody.parameters, { prompt: 'dark synthwave pulse' });

    // Single targeted text node planning succeeds with chat/completions payload
    const textOnly = planSteps(graph, 'txt-1');
    assert.equal(textOnly.length, 1);
    assert.equal(textOnly[0].modality, 'text');
    assert.equal(JSON.parse(textOnly[0].body).messages[0].content, 'Cyberpunk rain alley');
  });

  it('calls AMR pricing/estimate without hardcoded operation="generations" and maps /v1/media/models catalog', async () => {
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ url, method: init?.method ?? 'GET', body });
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            models: [
              { model: 'nano-banana-2', kind: 'image', display_name: 'Nano Banana 2', capabilities: { resolutions: ['1K', '2K'] } },
              { model: 'happywan', kind: 'video', display_name: 'HappyWan', capabilities: { resolutions: ['480p', '720p'], durations: [5, 10] } },
              { model: 'byteplus-tts-2', kind: 'audio_speech', display_name: 'BytePlus TTS 2' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ exact: true, credits: 250 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const pm = createPilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'test-token-1234' },
      mockFetch,
    );
    const actor = { workspaceId: 'ws-1', memberId: 'm-1', role: 'editor', appUserId: 'u-1', writable: true };

    const catalog = await pm.catalog(actor);
    assert.ok(catalog.some(m => m.id === 'opendesign:nano-banana-2' && m.modality === 'image'));
    assert.ok(catalog.some(m => m.id === 'opendesign:happywan' && m.modality === 'video'));
    assert.ok(catalog.some(m => m.id === 'opendesign:byteplus-tts-2' && m.modality === 'audio'));
    assert.ok(catalog.some(m => m.modality === 'text'));

    const vidCredits = await pm.estimate(actor, {
      model: 'opendesign:happywan',
      nodeType: 'video',
      resolution: '720p',
      durationSec: 5,
      aspectRatio: '9:16',
      generateAudio: false,
    });
    assert.equal(vidCredits, 250n);
    const vidEstimateBody = calls[1].body!;
    assert.equal(vidEstimateBody.model, 'happywan');
    assert.equal('operation' in vidEstimateBody, false, 'must NOT hardcode operation="generations" on video pricing');
    assert.equal(vidEstimateBody.duration, 5);
    assert.equal(vidEstimateBody.resolution, '720p');
    assert.equal(vidEstimateBody.audio, 'off');

    const imgCredits = await pm.estimate(actor, {
      model: 'opendesign:nano-banana-2',
      nodeType: 'image',
      aspectRatio: '9:16',
    });
    assert.equal(imgCredits, 250n);
    const imgEstimateBody = calls[2].body!;
    assert.equal(imgEstimateBody.size, '1K');
    assert.equal(imgEstimateBody.resolution, '1K');
    assert.equal('operation' in imgEstimateBody, false);
  });

  it('dispatches sync image, sync audio bytes, and text chat completions to AMR and writes takes + canvas:updated SSE', async () => {
    const amrCalls: Array<{ url: string; body?: string }> = [];
    const savedUrls: string[] = [];
    const savedBytes: string[] = [];
    const publishedEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    const writtenTakes: Array<{ kind: string; text?: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      amrCalls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.includes('/internal/identity/')) {
        return new Response(
          JSON.stringify({
            active: true,
            status: 'active',
            accessRevokedAt: null,
            authUserId: 'auth-1',
            appUserId: 'app-1',
            workspace: {
              workspaceId: 'ws-1',
              workspaceMemberId: 'm-1',
              role: 'editor',
              lifecycleState: 'active',
              effectiveWriteAccess: 'writable',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/media/images/generations')) {
        return new Response(
          JSON.stringify({ task_id: 'img-task-1', status: 'succeeded', assets: [{ url: 'https://cdn.example.test/out.png', content_type: 'image/png' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/media/audio/speech')) {
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        });
      }
      if (url.includes('/v1/chat/completions')) {
        return new Response(
          JSON.stringify({ id: 'chat-1', choices: [{ message: { content: '第一镜：雨夜霓虹闪耀' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const api = createAmr({ AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'amr-tok-1234' }, mockFetch);
    const runPlan: Plan = {
      sessionHash: 'sess-hash-1',
      steps: [
        { nodeId: 'img-1', parents: [], body: JSON.stringify({ model: 'nano-banana-2', prompt: 'lotus', output: { aspect_ratio: '9:16', resolution: '1K' } }), modality: 'image' },
        { nodeId: 'aud-1', parents: [], body: JSON.stringify({ model: 'byteplus-tts-2', voice: 'zh_female_vv_uranus_bigtts', parameters: { text: '你好' } }), modality: 'audio' },
        { nodeId: 'txt-1', parents: [], body: JSON.stringify({ model: 'google/gemini-3.8-flash', messages: [{ role: 'user', content: '写一镜' }] }), modality: 'text' },
      ],
    };

    const jobStates = new Map<string, { nodeId: string; status: string; seq: string; bodySha: string }>([
      ['job-img', { nodeId: 'img-1', status: 'queued', seq: '1', bodySha: digest(runPlan.steps[0].body) }],
      ['job-aud', { nodeId: 'aud-1', status: 'queued', seq: '2', bodySha: digest(runPlan.steps[1].body) }],
      ['job-txt', { nodeId: 'txt-1', status: 'queued', seq: '3', bodySha: digest(runPlan.steps[2].body) }],
    ]);

    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_video_orders o JOIN tv_jobs j')) {
          const jid = String(params[1]);
          const j = jobStates.get(jid);
          if (!j || j.status !== 'queued') return { rows: [], rowCount: 0 };
          return {
            rows: [{
              workspaceId: 'ws-1',
              job_id: jid,
              run_id: 'run-1',
              node_id: j.nodeId,
              order_seq: j.seq,
              idempotency_key: orderKey('ws-1', jid, j.seq),
              request_body_sha256: j.bodySha,
              task_id: null,
              status: 'queued',
              memberId: 'm-1',
              role: 'editor',
              wait: -1,
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2') && sql.includes('AND node_id=ANY')) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('FROM tv_auth_sessions')) {
          return { rows: [{ auth_user_id: 'auth-1', app_user_id: 'app-1' }], rowCount: 1 };
        }
        if (sql.includes("UPDATE tv_jobs SET status='submitting'")) {
          const j = jobStates.get(String(params[1]));
          if (j) j.status = 'submitting';
          return { rows: [{ job_id: params[1] }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_video_orders SET status=\'submitting\'')) return { rows: [], rowCount: 1 };
        if (sql.includes('UPDATE tv_video_orders SET task_id=$2')) return { rows: [], rowCount: 1 };
        if (sql.includes('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE')) {
          const j = jobStates.get(String(params[1]));
          return { rows: [{ status: j?.status ?? 'submitting' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_video_orders SET status=$2, task_id=$3')) return { rows: [{ status: params[1] }], rowCount: 1 };
        if (sql.includes('UPDATE tv_jobs SET status=$3')) {
          const j = jobStates.get(String(params[1]));
          if (j) j.status = String(params[2]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT r.project_id, r.canvas_id, j.node_id')) {
          const j = jobStates.get(String(params[1]));
          return { rows: [{ project_id: 'p1', canvas_id: 'c1', node_id: j?.nodeId ?? 'img-1' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_canvases c SET graph=jsonb_set')) {
          if (sql.includes("'outputText'")) {
            writtenTakes.push({ kind: 'text', text: String(params[4]) });
          } else {
            const take = params[4] as { outputAssets: Array<{ kind: string }> };
            writtenTakes.push({ kind: take.outputAssets[0].kind });
          }
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT j.job_id AS id')) {
          return {
            rows: [...jobStates.entries()].map(([id, j]) => ({
              id, runId: 'run-1', projectId: 'p1', canvasId: 'c1', nodeId: j.nodeId, status: j.status,
            })),
            rowCount: jobStates.size,
          };
        }
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const mockDb = { connect: async () => mockClient, query: mockClient.query.bind(mockClient) } as unknown as Pool;
    const bus: Transport = {
      client: {
        async publish(topic: string, msg: string) {
          publishedEvents.push({ topic, payload: JSON.parse(msg) });
          return 1;
        },
      } as unknown as Transport['client'],
      queue: { async remove() {} } as unknown as Transport['queue'],
      async save() {},
      async load() { return runPlan; },
      async reserve() { return true; },
      async release() { return 1; },
      async enqueue() {},
      async close() {},
    };
    const services: Services = {
      bus,
      media: {
        async cancel() {},
        async save() { return { sha: 'a'.repeat(64), size: 100 }; },
        async saveUrl(_actor, url) { savedUrls.push(url); return { sha: 'b'.repeat(64), size: 2048 }; },
        async saveBytes(_actor, bytes, ct) { savedBytes.push(`${ct}:${bytes.byteLength}`); return { sha: 'c'.repeat(64), size: bytes.byteLength }; },
      },
    };

    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-img' });
    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-aud' });
    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-txt' });

    assert.equal(jobStates.get('job-img')?.status, 'succeeded');
    assert.equal(jobStates.get('job-aud')?.status, 'succeeded');
    assert.equal(jobStates.get('job-txt')?.status, 'succeeded');
    assert.deepEqual(savedUrls, ['https://cdn.example.test/out.png']);
    assert.deepEqual(savedBytes, ['audio/mpeg:4']);
    assert.deepEqual(writtenTakes, [
      { kind: 'image' },
      { kind: 'audio' },
      { kind: 'text', text: '第一镜：雨夜霓虹闪耀' },
    ]);
    assert.ok(amrCalls.some(c => c.url.includes('/v1/media/images/generations')));
    assert.ok(amrCalls.some(c => c.url.includes('/v1/media/audio/speech')));
    assert.ok(amrCalls.some(c => c.url.includes('/v1/chat/completions')));
    assert.ok(publishedEvents.some(e => e.payload.type === 'canvas:updated'));
  });

  it('accepts exact 0-credit waiver quotes, normalizes legacy model aliases, handles text LLM nodes, and emits opendesign-account providerKind', async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ url, body });
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({
            models: [
              { model: 'nano-banana-3', kind: 'image', display_name: 'Nano Banana 3' },
              { model: 'happywan', kind: 'video', display_name: 'HappyWan' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body?.model === 'bad-ranged') {
        return new Response(JSON.stringify({ exact: true, range: true, credits: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body?.model === 'bad-inexact-zero') {
        return new Response(JSON.stringify({ exact: false, range: false, credits: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body?.model === 'minimax-h3') {
        if (body.resolution !== '768p') {
          return new Response(JSON.stringify({ error: { message: 'unsupported resolution for minimax-h3' } }), {
            status: 422,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ exact: false, range: false, credits: 4000 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body?.model === 'byteplus-tts-2') {
        if (!body.input_characters) {
          return new Response(JSON.stringify({ message: 'input_characters is required for TTS pricing' }), {
            status: 422,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ exact: false, range: false, credits: 9 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body?.model === 'google/gemini-2.5-flash-tts') {
        return new Response(JSON.stringify({ error: 'model_not_found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ exact: true, credits: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    assert.equal(normalizeCloudMediaModel('opendesign:happywan-i2v'), 'happywan');
    assert.equal(normalizeCloudMediaModel('alibaba/happywan/image-to-video'), 'happywan');
    assert.equal(normalizeCloudMediaModel('minimax/h3-developer/image-to-video'), 'minimax-h3');
    assert.equal(normalizeCloudMediaModel('sand-ai/magi-2/image-to-video'), 'magi-2');
    assert.equal(normalizeCloudMediaModel('openai/gpt-image-2.5-flare/text-to-image'), 'gpt-image-2.6-flare');
    assert.equal(
      normalizeCloudMediaModel('google/gemini-2.5-flash-tts'),
      'google/gemini-2.5-flash-tts',
      'must NOT silently swap cross-vendor TTS models',
    );
    assert.equal(normalizeCloudMediaModel('seedream-5.0-lite'), 'seedream-5.0-flash');
    assert.equal(normalizeCloudMediaModel('doubao-seedance-2-5-flash'), 'doubao-seedance-2-5-flash-261115');

    // Text completions route to AMR_LINK_INTERNAL_URL when configured
    const linkUrls: string[] = [];
    const linkAmr = createAmr(
      {
        AMR_API_INTERNAL_URL: 'https://amr-api.internal/',
        AMR_LINK_INTERNAL_URL: 'https://amr-link.internal/',
        AMR_INTERNAL_TOKEN: 'tok-1234',
      },
      async input => {
        linkUrls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return new Response(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    );
    await linkAmr.submit({ workspaceId: 'ws-1', memberId: 'm-1', role: 'editor' }, 'k1', '{}', 'text');
    assert.equal(linkUrls[0], 'https://amr-link.internal/v1/chat/completions');

    const pm = createPilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'test-token-1234' },
      mockFetch,
    );
    const actor = { workspaceId: 'ws-1', memberId: 'm-1', role: 'editor', appUserId: 'u-1', writable: true };

    const catalog = await pm.catalog(actor);
    assert.ok(catalog.every(m => m.providerKind === 'opendesign-account'));

    // 0-credit membership waiver for happywan via legacy happywan-i2v alias
    const waiverCredits = await pm.estimate(actor, {
      model: 'happywan-i2v',
      nodeType: 'video',
      durationSec: 5,
    });
    assert.equal(waiverCredits, 0n);
    assert.equal(calls.at(-1)?.body?.model, 'happywan');

    // Text LLM node resolves to 0n without calling AMR /pricing/estimate
    const callsBeforeText = calls.length;
    const textCredits = await pm.estimate(actor, {
      model: 'google/gemini-3.8-flash',
      nodeType: 'text',
    });
    assert.equal(textCredits, 0n);
    assert.equal(calls.length, callsBeforeText);

    // Ranged price and inexact 0-credit responses still fail closed with EXACT_PRICE_REQUIRED
    await assert.rejects(
      () => pm.estimate(actor, { model: 'bad-ranged', nodeType: 'image' }),
      /EXACT_PRICE_REQUIRED/,
    );
    await assert.rejects(
      () => pm.estimate(actor, { model: 'bad-inexact-zero', nodeType: 'image' }),
      /EXACT_PRICE_REQUIRED/,
    );

    // MiniMax H3 normalizes 720p -> 768p and accepts single-point positive paid estimate (exact: false, credits: 4000)
    const h3Credits = await pm.estimate(actor, {
      model: 'minimax/h3-developer/image-to-video',
      nodeType: 'video',
      resolution: '720p',
      durationSec: 5,
    });
    assert.equal(h3Credits, 4000n);
    assert.equal(calls.at(-1)?.body?.resolution, '768p');

    // TTS forwards input_characters count (AMR pricing/estimate schema) and maps missing-text 422 with detail
    const ttsCredits = await pm.estimate(actor, {
      model: 'opendesign:byteplus-tts-2',
      nodeType: 'audio',
      dialogueText: '雨夜霓虹，独白测试。',
    });
    assert.equal(ttsCredits, 9n);
    assert.equal(calls.at(-1)?.body?.input_characters, 10);
    await assert.rejects(
      () => pm.estimate(actor, { model: 'opendesign:byteplus-tts-2', nodeType: 'audio' }),
      (err: unknown) =>
        err instanceof Error
        && err.message === 'MEDIA_REQUEST_INVALID'
        && (err as { status?: number; detail?: string }).status === 422
        && /input_characters is required/i.test((err as { detail?: string }).detail ?? ''),
    );

    // Unsupported upstream model returns accurate 404 MEDIA_MODEL_NOT_FOUND instead of opaque 503 MEDIA_UNAVAILABLE
    await assert.rejects(
      () => pm.estimate(actor, { model: 'google/gemini-2.5-flash-tts', nodeType: 'audio' }),
      (err: unknown) => err instanceof Error && err.message === 'MEDIA_MODEL_NOT_FOUND' && (err as { status?: number }).status === 404,
    );
  });

  it('signs generated image/audio/video asset paths (<uuid>.png/.mp3/.mp4) against bare UUID tv_project_assets rows', async () => {
    const uuidImg = 'de6df3aa-42d7-4ea6-9f51-044d04032b7a';
    const uuidAud = '11111111-2222-3333-4444-555555555555';
    assert.equal(normalizeGeneratedAssetId(`${uuidImg}.png`), uuidImg);
    assert.equal(normalizeGeneratedAssetId(`${uuidAud}.mp3`), uuidAud);
    assert.equal(normalizeGeneratedAssetId('custom/hero.png'), 'custom/hero.png');

    const db = {
      async query(_sql: string, params: unknown[]) {
        const lookup = params[2] as string[];
        const rows = [];
        if (lookup.includes(uuidImg)) {
          rows.push({ asset_id: uuidImg, blob_sha256: 'a'.repeat(64), remote_cdn_url: null });
        }
        if (lookup.includes(uuidAud)) {
          rows.push({ asset_id: uuidAud, blob_sha256: 'b'.repeat(64), remote_cdn_url: null });
        }
        return { rows, rowCount: rows.length };
      },
    } as unknown as Pool;

    const storage = {
      async signGet(key: string) {
        return `https://s3.example.test/${key}?X-Amz-Expires=900`;
      },
      async exists() {
        return true;
      },
    } as unknown as Storage;

    const app = new Hono<CloudEnv>();
    app.use('*', async (c, next) => {
      c.set('actor', { workspaceId: 'ws-1', memberId: 'm-1', role: 'editor', appUserId: 'u-1', writable: true });
      await next();
    });
    app.route('/assets', createAssetsRoutes(db, storage));

    const res = await app.request('/assets/sign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', assetIds: [`${uuidImg}.png`, `${uuidAud}.mp3`, uuidImg] }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { urls: Record<string, { url: string }> };
    assert.ok(body.urls[`${uuidImg}.png`]?.url.includes('a'.repeat(64)));
    assert.ok(body.urls[`${uuidAud}.mp3`]?.url.includes('b'.repeat(64)));
    assert.ok(body.urls[uuidImg]?.url.includes('a'.repeat(64)));
  });

  it('OPEND-8353: backs off on multi-modality 429 & transient identity 503, persists sanitized errors, and explains skipped_upstream_failed', async () => {
    const sanitized = sanitizeJobError('http_422', 'Bearer secret_tok_123 failed at https://r2.test/a?X-Amz-Signature=abc123&foo=1');
    assert.equal(sanitized.errorCode, 'http_422');
    assert.ok(!sanitized.errorMessage?.includes('secret_tok_123'));
    assert.ok(!sanitized.errorMessage?.includes('abc123'));

    let identityStatus = 503;
    let imageStatus = 429;
    let imageErrorBody = JSON.stringify({ error: { code: 'image_concurrency_limit_exceeded', message: 'Workspace image limit reached' } });
    let retryCount = 0;
    let releasedCount = 0;
    let failCode: string | null = null;
    let failMsg: string | null = null;
    let jobStatus = 'queued';
    let orderStatus = 'queued';

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/internal/identity/')) {
        if (identityStatus !== 200) return new Response('busy', { status: identityStatus, headers: { 'retry-after': '2' } });
        return new Response(
          JSON.stringify({
            active: true, status: 'active', accessRevokedAt: null, authUserId: 'auth-1', appUserId: 'app-1',
            workspace: { workspaceId: 'ws-1', workspaceMemberId: 'm-1', role: 'editor', lifecycleState: 'active', effectiveWriteAccess: 'writable' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/media/images/generations')) {
        return new Response(imageErrorBody, { status: imageStatus, headers: { 'content-type': 'application/json', 'retry-after': '3' } });
      }
      return new Response('{}', { status: 404 });
    };

    const api = createAmr({ AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'amr-tok-1234' }, mockFetch);
    const stepBody = JSON.stringify({ model: 'nano-banana-2', prompt: 'hero portrait', output: { aspect_ratio: '9:16', resolution: '1K' } });
    const stepSha = digest(stepBody);
    const runPlan: Plan = {
      sessionHash: 'sess-hash-1',
      steps: [
        { nodeId: 'img-1', parents: [], body: stepBody, modality: 'image' },
        { nodeId: 'vid-1', parents: ['img-1'], body: JSON.stringify({ model: 'happywan', prompt: 'pan' }), modality: 'video' },
      ],
    };
    const childState = { status: 'queued', errorCode: null as string | null, errorMessage: null as string | null };

    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_video_orders o JOIN tv_jobs j')) {
          if (jobStatus !== 'queued' || orderStatus !== 'queued') return { rows: [], rowCount: 0 };
          return {
            rows: [{
              workspaceId: 'ws-1', job_id: 'job-1', run_id: 'run-1', project_id: 'p1', canvas_id: 'c1',
              node_id: 'img-1', order_seq: '1', idempotency_key: orderKey('ws-1', 'job-1', '1'),
              request_body_sha256: stepSha, task_id: null, status: 'queued', memberId: 'm-1', role: 'editor', wait: -1,
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2') && sql.includes('AND node_id=ANY')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_auth_sessions')) return { rows: [{ auth_user_id: 'auth-1', app_user_id: 'app-1' }], rowCount: 1 };
        if (sql.includes("UPDATE tv_jobs SET status='submitting'")) { jobStatus = 'submitting'; return { rows: [{ job_id: 'job-1' }], rowCount: 1 }; }
        if (sql.includes("UPDATE tv_video_orders SET status='submitting'")) { orderStatus = 'submitting'; return { rows: [], rowCount: 1 }; }
        if (sql.includes("UPDATE tv_jobs SET status=CASE WHEN status='cancelling'")) { jobStatus = 'queued'; return { rows: [{ status: 'queued' }], rowCount: 1 }; }
        if (sql.includes('UPDATE tv_video_orders SET status=$2, request_body_sha256=$4')) { orderStatus = 'queued'; return { rows: [], rowCount: 1 }; }
        if (sql.includes('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE')) return { rows: [{ status: jobStatus }], rowCount: 1 };
        if (sql.includes('UPDATE tv_video_orders SET status=$2, task_id=$3')) { orderStatus = String(params[1]); return { rows: [{ status: orderStatus }], rowCount: 1 }; }
        if (sql.includes('UPDATE tv_jobs SET status=$3, error_code=$4, error_message=$5')) {
          jobStatus = String(params[2]);
          failCode = (params[3] as string | null) ?? null;
          failMsg = (params[4] as string | null) ?? null;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("UPDATE tv_jobs SET status='skipped_upstream_failed'")) {
          childState.status = 'skipped_upstream_failed';
          childState.errorCode = (params[2] as string | null) ?? null;
          childState.errorMessage = (params[3] as string | null) ?? null;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT j.job_id AS id')) {
          return {
            rows: [
              { id: 'job-1', runId: 'run-1', projectId: 'p1', canvasId: 'c1', nodeId: 'img-1', status: jobStatus, errorCode: failCode, errorMessage: failMsg },
              { id: 'job-2', runId: 'run-1', projectId: 'p1', canvasId: 'c1', nodeId: 'vid-1', status: childState.status, errorCode: childState.errorCode, errorMessage: childState.errorMessage },
            ],
            rowCount: 2,
          };
        }
        if (sql.includes('FROM tv_quote_confirmations')) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const mockDb = { connect: async () => mockClient, query: mockClient.query.bind(mockClient) } as unknown as Pool;
    const bus = {
      client: { async publish() { return 1; } },
      queue: { async remove() {} },
      async save() {},
      async load() { return runPlan; },
      async reserve() { return true; },
      async release() { releasedCount++; return 1; },
      async bumpRetry429() { return ++retryCount; },
      async clearRetry429() {},
      async enqueue() {},
      async enqueueMedia() {},
      async close() {},
    } as unknown as Transport;
    const services: Services = {
      bus,
      media: { async cancel() {}, async save() { return { sha: 'a'.repeat(64), size: 1 }; } },
    };

    // 1. Transient 503 on identity lookup delays & releases slot without marking failed
    const delay1 = await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-1' });
    assert.ok(typeof delay1 === 'number' && delay1 >= 2000);
    assert.equal(jobStatus, 'queued');
    assert.equal(releasedCount, 1);

    // 2. Multi-modality 429 (image_concurrency_limit_exceeded) re-queues cleanly instead of failing or hanging
    identityStatus = 200;
    const delay2 = await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-1' });
    assert.ok(typeof delay2 === 'number' && delay2 >= 1500);
    assert.equal(jobStatus, 'queued');
    assert.equal(orderStatus, 'queued');
    assert.equal(retryCount, 1);

    // 3. Real 422 upstream error persists structured errorCode & errorMessage and propagates cause to skipped child
    imageStatus = 422;
    imageErrorBody = JSON.stringify({ error: { code: 'unsupported_aspect_ratio', message: 'Aspect ratio 21:9 is not supported' } });
    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-1' });
    assert.equal(jobStatus, 'failed');
    assert.equal(failCode, 'unsupported_aspect_ratio');
    assert.match(failMsg ?? '', /Aspect ratio 21:9/);
    assert.equal(childState.status, 'skipped_upstream_failed');
    assert.equal(childState.errorCode, 'skipped_upstream_failed');
    assert.match(childState.errorMessage ?? '', /img-1/);
  });

  it('OPEND-8354: preserves ref/first_frame/last_frame edges, shields audio TTS from script leakage, and hydrates AMR uploads at dispatch', async () => {
    const graph = {
      nodes: [
        { id: 'script-1', type: 'script' as const, position: { x: 0, y: 0 }, data: { nodeType: 'script' as const, status: 'idle' as const, label: 'Full Script', prompt: 'WHOLE EPISODE SYNOPSIS MUST NOT LEAK INTO TTS' } },
        { id: 'char-1', type: 'image' as const, position: { x: 0, y: 200 }, data: { nodeType: 'image' as const, role: 'character' as const, status: 'idle' as const, label: 'Hero Turnaround', model: 'opendesign:nano-banana-3', prompt: 'Hero turnaround sheet', aspectRatio: '16:9' as const, outputAssets: [{ id: 'asset-char-1', kind: 'image' as const, name: 'char.png', relativePath: 'asset-char-1.png', createdAt: '' }] } },
        { id: 'kf-start', type: 'image' as const, position: { x: 320, y: 100 }, data: { nodeType: 'image' as const, status: 'idle' as const, label: 'Start KF', model: 'opendesign:nano-banana-3', mode: 'image-to-image' as const, prompt: 'Hero standing on deck', aspectRatio: '16:9' as const, outputAssets: [{ id: 'asset-kf-start', kind: 'image' as const, name: 'kf1.png', relativePath: 'asset-kf-start.png', createdAt: '' }] } },
        { id: 'kf-end', type: 'image' as const, position: { x: 320, y: 300 }, data: { nodeType: 'image' as const, status: 'idle' as const, label: 'End KF', model: 'opendesign:nano-banana-3', mode: 'image-to-image' as const, prompt: 'Hero turning to camera close-up', aspectRatio: '16:9' as const, outputAssets: [{ id: 'asset-kf-end', kind: 'image' as const, name: 'kf2.png', relativePath: 'asset-kf-end.png', createdAt: '' }] } },
        { id: 'vid-flf', type: 'video' as const, position: { x: 640, y: 200 }, data: { nodeType: 'video' as const, status: 'idle' as const, label: 'Shot 2 FLF', model: 'opendesign:minimax-h3', prompt: 'Smooth dolly into shocked turn', durationSec: 5, aspectRatio: '16:9' as const, resolution: '720p', generateAudio: false } },
        { id: 'vo-1', type: 'audio' as const, position: { x: 640, y: 420 }, data: { nodeType: 'audio' as const, status: 'idle' as const, label: 'VO', model: 'opendesign:byteplus-tts-2', mode: 'text-to-speech' as const, dialogueText: '谁在后面？', prompt: '谁在后面？', voiceId: 'zh_female_vv_uranus_bigtts' } },
      ],
      edges: [
        { id: 'e-char-kf1', source: 'char-1', target: 'kf-start', sourceHandle: 'out_image', targetHandle: 'ref_image' },
        { id: 'e-kf1-vid', source: 'kf-start', target: 'vid-flf', sourceHandle: 'out_image', targetHandle: 'first_frame' },
        { id: 'e-kf2-vid', source: 'kf-end', target: 'vid-flf', sourceHandle: 'out_image', targetHandle: 'end_frame' },
        { id: 'e-char-vid', source: 'char-1', target: 'vid-flf', sourceHandle: 'out_image', targetHandle: 'ref_image' },
        { id: 'e-script-vo', source: 'script-1', target: 'vo-1' },
      ],
    };

    const steps = planSteps(graph);
    const kfStep = steps.find(s => s.nodeId === 'kf-start')!;
    const vidStep = steps.find(s => s.nodeId === 'vid-flf')!;
    const voStep = steps.find(s => s.nodeId === 'vo-1')!;

    // Image & video steps capture semantic upstream refs; single-node rerun keeps refs too!
    assert.deepEqual(kfStep.imageRefs, [{ sourceNodeId: 'char-1', role: 'reference' }]);
    assert.deepEqual(vidStep.imageRefs, [
      { sourceNodeId: 'kf-start', role: 'first_frame' },
      { sourceNodeId: 'kf-end', role: 'last_frame' },
      { sourceNodeId: 'char-1', role: 'reference' },
    ]);
    assert.equal(JSON.parse(vidStep.body).resolution, '768p', 'minimax-h3 720p normalized to 768p');
    assert.equal(JSON.parse(voStep.body).parameters.text, '谁在后面？', 'script synopsis must not leak into audio TTS');

    const singleVidSteps = planSteps(graph, 'vid-flf');
    assert.equal(singleVidSteps.length, 1);
    assert.deepEqual(singleVidSteps[0].parents, []);
    assert.deepEqual(singleVidSteps[0].imageRefs, vidStep.imageRefs);

    // Dispatch hydrates refs via 3-step AMR upload -> /images/edits (for image) & /videos/tasks with roles (for video)
    const amrRequests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    let uploadSeq = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      amrRequests.push({ url, method, body: parsedBody });
      if (url.includes('/internal/identity/')) {
        return new Response(
          JSON.stringify({
            active: true, status: 'active', accessRevokedAt: null, authUserId: 'auth-1', appUserId: 'app-1',
            workspace: { workspaceId: 'ws-1', workspaceMemberId: 'm-1', role: 'editor', lifecycleState: 'active', effectiveWriteAccess: 'writable' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/media/uploads') && method === 'POST') {
        const assetId = `amr_asset_${++uploadSeq}`;
        return new Response(JSON.stringify({ asset_id: assetId, upload_url: `https://r2-upload.test/${assetId}` }), { status: 200 });
      }
      if (url.startsWith('https://r2-upload.test/') && method === 'PUT') {
        return new Response(null, { status: 200 });
      }
      if (url.includes('/v1/media/uploads/') && url.endsWith('/commit')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/v1/media/images/edits')) {
        return new Response(
          JSON.stringify({ task_id: 'edit-task-1', status: 'succeeded', assets: [{ url: 'https://cdn.example.test/kf.png', content_type: 'image/png' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/v1/media/videos/tasks')) {
        return new Response(JSON.stringify({ task_id: 'vid-task-1', status: 'running' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    };

    const api = createAmr({ AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'amr-tok-1234' }, mockFetch);
    const runPlan: Plan = { sessionHash: 'sess-hash-1', steps: [kfStep, vidStep] };
    const jobStates = new Map([
      ['job-kf', { nodeId: 'kf-start', status: 'queued', seq: '1', bodySha: digest(kfStep.body) }],
      ['job-vid', { nodeId: 'vid-flf', status: 'queued', seq: '2', bodySha: digest(vidStep.body) }],
    ]);
    const mockClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_video_orders o JOIN tv_jobs j')) {
          const jid = String(params[1]);
          const j = jobStates.get(jid);
          if (!j || j.status !== 'queued') return { rows: [], rowCount: 0 };
          return {
            rows: [{
              workspaceId: 'ws-1', job_id: jid, run_id: 'run-1', project_id: 'p1', canvas_id: 'c1',
              node_id: j.nodeId, order_seq: j.seq, idempotency_key: orderKey('ws-1', jid, j.seq),
              request_body_sha256: j.bodySha, task_id: null, status: 'queued', memberId: 'm-1', role: 'editor', wait: -1,
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2') && sql.includes('AND node_id=ANY')) {
          const needed = (params[2] as string[]) ?? [];
          return { rows: needed.map(() => ({ '?column?': 1 })), rowCount: needed.length };
        }
        if (sql.includes('SELECT graph FROM tv_canvases')) return { rows: [{ graph }], rowCount: 1 };
        if (sql.includes('FROM tv_auth_sessions')) return { rows: [{ auth_user_id: 'auth-1', app_user_id: 'app-1' }], rowCount: 1 };
        if (sql.includes("UPDATE tv_jobs SET status='submitting'")) {
          const j = jobStates.get(String(params[1]));
          if (j) j.status = 'submitting';
          return { rows: [{ job_id: params[1] }], rowCount: 1 };
        }
        if (sql.includes("UPDATE tv_video_orders SET status='submitting'")) return { rows: [], rowCount: 1 };
        if (sql.includes('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE')) {
          const j = jobStates.get(String(params[1]));
          return { rows: [{ status: j?.status ?? 'submitting' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE tv_video_orders SET status=$2, task_id=$3')) return { rows: [{ status: params[1] }], rowCount: 1 };
        if (sql.includes('UPDATE tv_jobs SET status=$3')) {
          const j = jobStates.get(String(params[1]));
          if (j) j.status = String(params[2]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT r.project_id, r.canvas_id, j.node_id')) {
          return { rows: [{ project_id: 'p1', canvas_id: 'c1', node_id: 'kf-start' }], rowCount: 1 };
        }
        if (sql.includes('SELECT j.job_id AS id')) {
          return { rows: [...jobStates.entries()].map(([id, j]) => ({ id, runId: 'run-1', projectId: 'p1', canvasId: 'c1', nodeId: j.nodeId, status: j.status })), rowCount: jobStates.size };
        }
        if (sql.includes('FROM tv_quote_confirmations')) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const mockDb = { connect: async () => mockClient, query: mockClient.query.bind(mockClient) } as unknown as Pool;
    const bus = {
      client: { async publish() { return 1; } },
      queue: { async remove() {} },
      async save() {},
      async load() { return runPlan; },
      async reserve() { return true; },
      async release() { return 1; },
      async clearRetry429() {},
      async enqueue() {},
      async close() {},
    } as unknown as Transport;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const services: Services = {
      bus,
      media: {
        async cancel() {},
        async save() { return { sha: 'a'.repeat(64), size: 100 }; },
        async saveUrl() { return { sha: 'b'.repeat(64), size: 2048 }; },
        async readAsset() { return { bytes: pngBytes, mimeType: 'image/png' }; },
      },
    };

    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-kf' });
    await dispatch(mockDb, api, services, { workspaceId: 'ws-1', jobId: 'job-vid' });

    const editCall = amrRequests.find(r => r.url.includes('/v1/media/images/edits'));
    assert.ok(editCall, 'image node with upstream ref must route to /v1/media/images/edits');
    assert.deepEqual(editCall.body?.images, ['amr_asset_1']);

    const vidCall = amrRequests.find(r => r.url.includes('/v1/media/videos/tasks'));
    assert.ok(vidCall, 'video node must submit to /v1/media/videos/tasks');
    assert.deepEqual(vidCall.body?.images, [
      { asset_id: 'amr_asset_2', role: 'first_frame' },
      { asset_id: 'amr_asset_3', role: 'last_frame' },
      { asset_id: 'amr_asset_4', role: 'reference' },
    ]);
  });

  it('OPEND-8355: plans editor node, auto-enrolls on Run All, skips on upstream failure, dispatches stitch to tv-worker-media, and skips AMR polling', async () => {
    const graph = {
      nodes: [
        { id: 'vid-1', type: 'video' as const, position: { x: 0, y: 0 }, data: { nodeType: 'video' as const, status: 'completed' as const, label: 'Shot 1', model: 'opendesign:happywan', prompt: 's1', durationSec: 5, outputAssets: [{ id: 'clip-job-1', kind: 'video' as const, name: 'clip-job-1.mp4', relativePath: 'clip-job-1.mp4', createdAt: '' }] } },
        { id: 'vid-2', type: 'video' as const, position: { x: 0, y: 200 }, data: { nodeType: 'video' as const, status: 'completed' as const, label: 'Shot 2', model: 'opendesign:happywan', prompt: 's2', durationSec: 5, outputAssets: [{ id: 'clip-job-2', kind: 'video' as const, name: 'clip-job-2.mp4', relativePath: 'clip-job-2.mp4', createdAt: '' }] } },
        { id: 'vo-1', type: 'audio' as const, position: { x: 0, y: 400 }, data: { nodeType: 'audio' as const, status: 'completed' as const, label: 'VO 1', model: 'opendesign:byteplus-tts-2', mode: 'text-to-speech' as const, dialogueText: '灯亮前把账算清。', prompt: '灯亮前把账算清。', outputAssets: [{ id: 'vo-job-1', kind: 'audio' as const, name: 'vo-job-1.mp3', relativePath: 'vo-job-1.mp3', createdAt: '' }] } },
        { id: 'bgm-1', type: 'audio' as const, position: { x: 0, y: 560 }, data: { nodeType: 'audio' as const, status: 'completed' as const, label: 'BGM', model: 'opendesign:elevenlabs-music-v2', mode: 'text-to-music' as const, prompt: 'noir synth', outputAssets: [{ id: 'bgm-job-1', kind: 'audio' as const, name: 'bgm-job-1.mp3', relativePath: 'bgm-job-1.mp3', createdAt: '' }] } },
        { id: 'n-editor', type: 'editor' as const, position: { x: 400, y: 200 }, data: { nodeType: 'editor' as const, status: 'idle' as const, label: '终剪合成', aspectRatio: '9:16' as const, resolution: '1080p' } },
      ],
      edges: [
        { id: 'e1', source: 'vid-1', target: 'n-editor' },
        { id: 'e2', source: 'vid-2', target: 'n-editor' },
        { id: 'e3', source: 'vo-1', target: 'n-editor' },
        { id: 'e4', source: 'bgm-1', target: 'n-editor' },
      ],
    };

    const steps = planSteps(graph);
    const editorStep = steps.find(s => s.nodeId === 'n-editor')!;
    assert.ok(editorStep, 'editor node must be included in whole-canvas plan');
    assert.equal(editorStep.modality, 'editor');
    assert.deepEqual(editorStep.parents.sort(), ['bgm-1', 'vid-1', 'vid-2', 'vo-1']);
    assert.deepEqual(editorStep.editorInputs, {
      videoNodeIds: ['vid-1', 'vid-2'],
      audioNodeIds: ['vo-1'],
      bgmNodeIds: ['bgm-1'],
    });

    // Single-node targeted editor planning succeeds with empty parents so it stitches existing clips
    const singleEditor = planSteps(graph, 'n-editor');
    assert.equal(singleEditor.length, 1);
    assert.deepEqual(singleEditor[0].parents, []);
    assert.deepEqual(singleEditor[0].editorInputs?.videoNodeIds, ['vid-1', 'vid-2']);

    // Editor node estimates at 0 credits without requiring a paid model
    const editorPricing = createPilotMedia(
      { AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'test-token-1234' },
      async () => { throw new Error('AMR pricing must not be called for free editor stitch'); },
    );
    const editorCredits = await editorPricing.estimate(
      { workspaceId: 'ws-1', memberId: 'm-1', role: 'editor', appUserId: 'u-1', writable: true },
      { nodeType: 'editor', aspectRatio: '9:16', resolution: '1080p' },
    );
    assert.equal(editorCredits, 0n);

    // Auto-enrollment via advance() when upstream fails skips editor cleanly (never produces partial film!)
    const enrolledJobs: Array<{ id: string; runId: string; projectId: string; canvasId: string; nodeId: string; status: string; errorCode?: string | null; errorMessage?: string | null }> = [
      { id: 'j-v1', runId: 'run-ed', projectId: 'p1', canvasId: 'c1', nodeId: 'vid-1', status: 'succeeded' },
      { id: 'j-v2', runId: 'run-ed', projectId: 'p1', canvasId: 'c1', nodeId: 'vid-2', status: 'failed', errorCode: 'provider_error', errorMessage: 'Shot 2 failed' },
      { id: 'j-vo', runId: 'run-ed', projectId: 'p1', canvasId: 'c1', nodeId: 'vo-1', status: 'succeeded' },
      { id: 'j-bgm', runId: 'run-ed', projectId: 'p1', canvasId: 'c1', nodeId: 'bgm-1', status: 'succeeded' },
    ];
    let savedPlan: Plan | null = {
      sessionHash: 'sess-hash-1',
      steps: steps.filter(s => s.modality !== 'editor'),
    };
    const enrollClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT j.job_id AS id')) return { rows: enrolledJobs.map(j => ({ ...j })), rowCount: enrolledJobs.length };
        if (sql.includes('FROM tv_quote_confirmations')) return { rows: [{ node_id: null, quote_id: 'q-1' }], rowCount: 1 };
        if (sql.includes('SELECT graph FROM tv_canvases')) return { rows: [{ graph }], rowCount: 1 };
        if (sql.includes('SELECT amr_workspace_member_id')) return { rows: [{ amr_workspace_member_id: 'm-1', amr_workspace_role: 'editor' }], rowCount: 1 };
        if (sql.includes('COALESCE(max(order_seq), 0)')) return { rows: [{ seq: '4' }], rowCount: 1 };
        if (sql.includes('INSERT INTO tv_jobs')) return { rows: [{ job_id: 'j-editor' }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const enrollDb = { connect: async () => enrollClient, query: enrollClient.query.bind(enrollClient) } as unknown as Pool;
    const enqueuedMedia: unknown[] = [];
    const enrollBus = {
      client: { async publish() { return 1; } },
      queue: { async remove() {} },
      async save(_ws: string, _run: string, p: Plan) { savedPlan = p; },
      async load() { return savedPlan; },
      async reserve() { return true; },
      async release() { return 1; },
      async enqueue() {},
      async enqueueMedia(job: unknown) { enqueuedMedia.push(job); },
      async close() {},
    } as unknown as Transport;

    const afterFail = await advance(enrollDb, enrollBus, 'ws-1', 'run-ed');
    const editorJob = afterFail.find(j => j.nodeId === 'n-editor');
    assert.ok(editorJob, 'whole-canvas Run All must auto-enroll wired editor node');
    assert.equal(editorJob.status, 'skipped_upstream_failed');
    assert.match(editorJob.errorMessage ?? '', /vid-2/);

    // Dispatching editor step when all upstreams succeeded enqueues stitch job onto tv-worker-media & releases slot
    const mediaEnqueued: Array<Record<string, unknown>> = [];
    let releasedSlot = false;
    const dispatchClient = {
      async query(sql: string, params: unknown[] = []) {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM tv_video_orders o JOIN tv_jobs j')) {
          return {
            rows: [{
              workspaceId: 'ws-1', job_id: 'j-editor', run_id: 'run-ed', project_id: 'p1', canvas_id: 'c1',
              node_id: 'n-editor', order_seq: '5', idempotency_key: orderKey('ws-1', 'j-editor', '5'),
              request_body_sha256: digest(editorStep.body), task_id: null, status: 'queued', memberId: 'm-1', role: 'editor', wait: -1,
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2') && sql.includes('AND node_id=ANY')) {
          return { rows: editorStep.parents.map(() => ({ '?column?': 1 })), rowCount: editorStep.parents.length };
        }
        if (sql.includes('FROM tv_auth_sessions')) return { rows: [{ auth_user_id: 'auth-1', app_user_id: 'app-1' }], rowCount: 1 };
        if (sql.includes('SELECT graph FROM tv_canvases')) return { rows: [{ graph }], rowCount: 1 };
        if (sql.includes("UPDATE tv_jobs SET status='running'")) return { rows: [{ job_id: 'j-editor' }], rowCount: 1 };
        if (sql.includes("UPDATE tv_video_orders SET status='running'")) return { rows: [], rowCount: 1 };
        if (sql.includes('SELECT j.job_id AS id')) {
          return { rows: [{ id: 'j-editor', runId: 'run-ed', projectId: 'p1', canvasId: 'c1', nodeId: 'n-editor', status: 'running' }], rowCount: 1 };
        }
        if (sql.includes('FROM tv_quote_confirmations')) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const dispatchDb = { connect: async () => dispatchClient, query: dispatchClient.query.bind(dispatchClient) } as unknown as Pool;
    const identityFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          active: true, status: 'active', accessRevokedAt: null, authUserId: 'auth-1', appUserId: 'app-1',
          workspace: { workspaceId: 'ws-1', workspaceMemberId: 'm-1', role: 'editor', lifecycleState: 'active', effectiveWriteAccess: 'writable' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const api = createAmr({ AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'amr-tok-1234' }, identityFetch);
    const dispatchBus = {
      client: { async publish() { return 1; } },
      queue: { async remove() {} },
      async save() {},
      async load() { return { sessionHash: 'sess-hash-1', steps }; },
      async reserve() { return true; },
      async release() { releasedSlot = true; return 1; },
      async enqueue() {},
      async enqueueMedia(job: Record<string, unknown>) { mediaEnqueued.push(job); },
      async close() {},
    } as unknown as Transport;
    const services: Services = {
      bus: dispatchBus,
      media: { async cancel() {}, async save() { return { sha: 'a'.repeat(64), size: 1 }; } },
    };

    await dispatch(dispatchDb, api, services, { workspaceId: 'ws-1', jobId: 'j-editor' });
    assert.equal(releasedSlot, true, 'AMR slot released immediately once handed off to tv-worker-media');
    assert.equal(mediaEnqueued.length, 1);
    assert.equal(mediaEnqueued[0].kind, 'stitch');
    assert.equal(mediaEnqueued[0].canvasEditor, true);
    assert.deepEqual(mediaEnqueued[0].clips, ['clip-job-1', 'clip-job-2']);
    assert.deepEqual(mediaEnqueued[0].audio, ['vo-job-1']);
    assert.deepEqual(mediaEnqueued[0].bgmAudio, ['bgm-job-1']);
    assert.deepEqual(mediaEnqueued[0].voiceoverLines, ['灯亮前把账算清。']);

    // inspectDue must NOT poll AMR for media:* tasks
    let amrInspected = false;
    const inspectApi = createAmr({ AMR_API_INTERNAL_URL: 'https://amr.internal/', AMR_INTERNAL_TOKEN: 'amr-tok-1234' }, async () => {
      amrInspected = true;
      return new Response('{}', { status: 200 });
    });
    const inspectDb = {
      async query() {
        return {
          rows: [{
            workspaceId: 'ws-1', job_id: 'j-editor', run_id: 'run-ed', node_id: 'n-editor',
            order_seq: '5', idempotency_key: 'k', request_body_sha256: 'a'.repeat(64),
            task_id: 'media:j-editor', status: 'running', memberId: 'm-1', role: 'editor',
          }],
          rowCount: 1,
        };
      },
    } as unknown as Pool;
    await inspectDue(inspectDb, inspectApi, services, true);
    assert.equal(amrInspected, false, 'media:* editor orders must never be polled against AMR');
    void processMedia;
    void ({} as MediaObjects);
    void ({} as MediaConfig);
  });
});
