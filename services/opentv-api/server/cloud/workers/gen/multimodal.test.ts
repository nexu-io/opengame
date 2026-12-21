import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import { media as createPilotMedia } from '../../pilot/media.ts';
import { amr as createAmr, digest } from '../../auth/amr.ts';
import { dispatch, type Services } from './orders.ts';
import { orderKey, planSteps, type Plan } from './plan.ts';
import type { Transport } from './queue.ts';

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
});
