import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import sharp from 'sharp';
import { mediaType } from '../../gateway/network.ts';
import {
  InMemoryAuthCache,
  InMemoryAuthStore,
  SESSION_COOKIE_NAME,
  createAuthMiddleware,
  createBrowserSession,
  createPat,
  type AuthEnv,
} from '../../src/auth/index.ts';
import { createWorkerModelGateway } from '../../src/entrypoints/worker.ts';
import { isCloudError } from '../../src/contracts/errors.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';
import { createAccountRoutes } from '../../src/routes/account.ts';
import { createModelRoutes } from '../../src/routes/models.ts';
import {
  MockModelGateway,
  generateDeterministicMp4,
  generateDeterministicPng,
  generateDeterministicWav,
} from '../../src/services/mock-model-adapter.ts';
import {
  GatewayError,
  createPlatformModelGateway,
} from '../../src/services/model-gateway.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';

async function streamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function makeGatewayConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PRODUCT: 'openmotion',
    APP_PUBLIC_ORIGIN: 'https://motion.example.test',
    AUTH_MODE: 'oidc',
    PAT_AUTH_ENABLED: 'true',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'openmotion-cloud',
    SESSION_SECRET: '0'.repeat(32),
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    ...overrides,
  });
}

describe('MockModelGateway Deterministic Valid PNG/MP4/WAV Generation', () => {
  it('generates valid PNG (Sharp-decodable), WAV (RIFF/PCM), and MP4 (ISO BMFF) buffers deterministically', async () => {
    const gateway = new MockModelGateway({ pollCountBeforeSuccess: 1 });
    const ctx = { workspaceId: randomUUID(), idempotencyKey: 'idem-mock-1' };

    const models = await gateway.listMediaModels(ctx);
    assert.equal(models.length, 4);
    assert.ok(models.every((m) => m.provider === 'opendesign'));

    // Upload reference image
    const refPng = generateDeterministicPng('ref-seed');
    const uploaded = await gateway.uploadReference(ctx, {
      bytes: refPng,
      mimeType: 'image/png',
      idempotencyKey: 'ref-1',
    });
    assert.ok(uploaded.remoteAssetId.startsWith('mock_ref_'));

    // Image generation -> 1 running poll -> succeeded -> Sharp verifies 64x64 RGBA PNG
    const imgSubmit = await gateway.submitTask(ctx, {
      jobId: 'job-img-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'mock-image-1',
      prompt: 'neon city skyline',
      parameters: {},
      inputs: [{ remoteAssetId: uploaded.remoteAssetId }],
    });
    // Idempotent repeat returns same remoteTaskId
    const imgSubmitRepeat = await gateway.submitTask(ctx, {
      jobId: 'job-img-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'mock-image-1',
      prompt: 'neon city skyline',
      parameters: {},
      inputs: [{ remoteAssetId: uploaded.remoteAssetId }],
    });
    assert.equal(imgSubmitRepeat.remoteTaskId, imgSubmit.remoteTaskId);

    const poll1 = await gateway.pollTask(ctx, { modality: 'image', remoteTaskId: imgSubmit.remoteTaskId });
    assert.equal(poll1.status, 'running');
    const poll2 = await gateway.pollTask(ctx, { modality: 'image', remoteTaskId: imgSubmit.remoteTaskId });
    assert.equal(poll2.status, 'succeeded');
    const imgBytes = await streamToBuffer(await gateway.downloadOutput(ctx, poll2.outputs![0]));
    assert.deepEqual(mediaType(imgBytes, 'image'), { mimeType: 'image/png', extension: 'png' });
    const meta = await sharp(imgBytes).metadata();
    assert.equal(meta.format, 'png');
    assert.equal(meta.width, 64);
    assert.equal(meta.height, 64);

    // Video generation -> valid MP4 container
    const vidGateway = new MockModelGateway();
    const vidSubmit = await vidGateway.submitTask(
      { workspaceId: ctx.workspaceId, idempotencyKey: 'idem-vid' },
      {
        jobId: 'job-vid-1',
        modality: 'video',
        mode: 'text-to-video',
        modelId: 'mock-video-1',
        prompt: 'camera dolly shot',
        parameters: {},
        inputs: [],
      },
    );
    const vidPoll = await vidGateway.pollTask(ctx, { modality: 'video', remoteTaskId: vidSubmit.remoteTaskId });
    assert.equal(vidPoll.status, 'succeeded');
    const mp4Bytes = await streamToBuffer(await vidGateway.downloadOutput(ctx, vidPoll.outputs![0]));
    assert.deepEqual(mediaType(mp4Bytes, 'video'), { mimeType: 'video/mp4', extension: 'mp4' });
    assert.equal(mp4Bytes.subarray(4, 8).toString('ascii'), 'ftyp');
    assert.ok(mp4Bytes.includes(Buffer.from('moov', 'ascii')));
    assert.ok(mp4Bytes.includes(Buffer.from('mdat', 'ascii')));

    // Speech generation -> valid WAV + sentence timing metadata
    const audioSubmit = await vidGateway.submitTask(
      { workspaceId: ctx.workspaceId, idempotencyKey: 'idem-aud' },
      {
        jobId: 'job-aud-1',
        modality: 'audio',
        mode: 'text-to-speech',
        modelId: 'mock-speech-1',
        prompt: 'Welcome to OpenMotion',
        parameters: { voice: 'default' },
        inputs: [],
      },
    );
    const audioPoll = await vidGateway.pollTask(ctx, { modality: 'audio', remoteTaskId: audioSubmit.remoteTaskId });
    assert.equal(audioPoll.status, 'succeeded');
    assert.ok(Array.isArray(audioPoll.metadata?.sentences));
    const wavBytes = await streamToBuffer(await vidGateway.downloadOutput(ctx, audioPoll.outputs![0]));
    assert.deepEqual(mediaType(wavBytes, 'audio'), { mimeType: 'audio/wav', extension: 'wav' });
    assert.equal(wavBytes.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wavBytes.subarray(8, 12).toString('ascii'), 'WAVE');

    // Error hooks: insufficient_balance on submit & audio_outcome_unknown on poll
    await assert.rejects(
      () =>
        vidGateway.submitTask(ctx, {
          jobId: 'job-fail-1',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'mock-image-1',
          prompt: '[mock:fail=insufficient_balance] test',
          parameters: {},
          inputs: [],
        }),
      (err: unknown) => err instanceof GatewayError && err.code === 'insufficient_balance',
    );

    const unknownSub = await vidGateway.submitTask(
      { workspaceId: ctx.workspaceId, idempotencyKey: 'idem-unk' },
      {
        jobId: 'job-unk-1',
        modality: 'audio',
        mode: 'text-to-audio',
        modelId: 'mock-music-1',
        prompt: '[mock:fail=audio_outcome_unknown] track',
        parameters: {},
        inputs: [],
      },
    );
    const unknownPoll = await vidGateway.pollTask(ctx, { modality: 'audio', remoteTaskId: unknownSub.remoteTaskId });
    assert.equal(unknownPoll.status, 'failed');
    assert.equal(unknownPoll.error?.code, 'audio_outcome_unknown');
    assert.equal(unknownPoll.error?.outcomeUnknown, true);
  });
});

describe('OpenDesignModelGateway Direct S2S HTTP Contract (Zero vela-cli / Zero BYOK)', () => {
  it('sends speech speed in ElevenLabs voice settings and preserves other voice settings', async () => {
    const gateway = new OpenDesignModelGateway({ apiUrl: 'https://amr.example.test', linkUrl: 'https://link.example.test',
      fetcher: async (_url, init) => {
        const payload = JSON.parse(String(init?.body));
        assert.deepEqual(payload.parameters, { text: 'Hello', voice_settings: { stability: 0.5, speed: 1.2 } });
        return Response.json({ task_id: 'speech-task' });
      },
    });
    await gateway.submitTask({ workspaceId: 'workspace' }, { jobId: 'speech-job', modality: 'audio', mode: 'text-to-speech',
      modelId: 'elevenlabs-v3', prompt: 'Hello', parameters: { speed: 1.2, voice_settings: { stability: 0.5 } }, inputs: [] });
  });
  it('sends S2S Bearer, x-vela-workspace-id, Idempotency-Key and strips Authorization on presigned PUT and video redirect', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const sampleMp4 = generateDeterministicMp4('s2s-video');

    const mockFetcher: typeof fetch = async (input, init = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      const hdrs = Object.fromEntries(new Headers(init.headers).entries());
      calls.push({
        url,
        method,
        headers: hdrs,
        body: typeof init.body === 'string' ? init.body : undefined,
      });

      if (url === 'https://amr-api.open-design.ai/api/v1/media/models?include_audio=true') {
        return new Response(
          JSON.stringify({
            models: [
              {
                model: 'wan-2.7',
                kind: 'video',
                enabled: true,
                capabilities: { max_input_images: 1, ratios: ['16:9', '9:16'], durations: [5] },
              },
              {
                model: 'flux-pro',
                kind: 'image',
                enabled: true,
                capabilities: {
                  edits: true,
                  max_input_images: 4,
                  profiles: {
                    generations: {
                      profiles: [{ aspect_ratio: '16:9', resolution: '1K' }],
                      default: { aspect_ratio: '16:9', resolution: '1K' },
                    },
                  },
                },
              },
              {
                model: 'elevenlabs-v3',
                label: 'Eleven v3',
                kind: 'audio_speech',
                enabled: true,
              },
              {
                model: 'elevenlabs-music-v2',
                label: 'ElevenLabs Music',
                kind: 'audio_music',
                enabled: true,
              },
              {
                model: 'sound-fx-unsupported',
                kind: 'audio_sound_effects',
                enabled: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/uploads' && method === 'POST') {
        return new Response(
          JSON.stringify({
            asset_id: 'od_asset_123',
            upload_url: 'https://storage.example.test/presigned/od_asset_123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === 'https://storage.example.test/presigned/od_asset_123' && method === 'PUT') {
        // CRITICAL security invariant: presigned PUT must NEVER include Authorization header!
        assert.equal(hdrs.authorization, undefined);
        return new Response(null, { status: 200 });
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/uploads/od_asset_123/commit') {
        return new Response(JSON.stringify({ status: 'ready', asset_id: 'od_asset_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/images/edits') {
        return new Response(JSON.stringify({ task_id: 'img_task_99' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/videos/tasks') {
        return new Response(JSON.stringify({ task_id: 'vid_task_77' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/videos/tasks/vid_task_77') {
        return new Response(JSON.stringify({ task_id: 'vid_task_77', status: 'succeeded' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://amr-api.open-design.ai/api/v1/media/videos/tasks/vid_task_77/content') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn-signed.example.test/videos/vid_task_77.mp4' },
        });
      }

      if (url === 'https://cdn-signed.example.test/videos/vid_task_77.mp4') {
        // CRITICAL security invariant: redirected signed download MUST NOT receive Authorization header!
        assert.equal(hdrs.authorization, undefined);
        return new Response(new Uint8Array(sampleMp4), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        });
      }

      return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 });
    };

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      s2sApiKey: 'test-s2s-service-key',
      billingSyncEnabled: false,
      fetcher: mockFetcher,
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'vela-ws-88',
      externalUserId: 'vela-user-55',
      appUserId: 'app-user-55',
      amrWorkspaceMemberId: 'mem-88',
      amrWorkspaceRole: 'owner' as const,
      amrWorkspaceLifecycleState: 'active',
      idempotencyKey: 'idem-job-1',
    };

    // 1. Model catalog discovery (requests include_audio=true and maps live speech + music without unsupported kinds)
    const models = await gateway.listMediaModels(ctx);
    assert.ok(models.some((m) => m.id === 'opendesign:wan-2.7'));
    assert.ok(models.some((m) => m.id === 'opendesign:flux-pro' && m.supportsImageReference === true));
    assert.ok(models.some((m) => m.id === 'opendesign:elevenlabs-v3' && m.modality === 'audio' && m.mode === 'text-to-speech' && m.source === 'live'));
    assert.ok(models.some((m) => m.id === 'opendesign:elevenlabs-music-v2' && m.modality === 'audio' && m.mode === 'text-to-audio' && m.source === 'live'));
    assert.equal(models.some((m) => m.modelId === 'sound-fx-unsupported'), false);
    assert.equal(calls[0].headers.authorization, undefined);
    assert.equal(calls[0].headers['x-internal-token'], 'test-s2s-service-key');
    assert.equal(calls[0].headers['x-workspace-team-id'], 'vela-ws-88');
    assert.equal(calls[0].headers['x-workspace-member-id'], 'mem-88');
    assert.equal(calls[0].headers['x-workspace-role'], 'owner');
    assert.equal(calls[0].headers['x-workspace-lifecycle-state'], 'active');
    assert.equal(calls[0].headers['x-vela-workspace-id'], 'vela-ws-88');

    // 2. 3-step reference upload
    const refBytes = generateDeterministicPng('ref-s2s');
    const uploaded = await gateway.uploadReference(ctx, {
      bytes: refBytes,
      mimeType: 'image/png',
      idempotencyKey: 'upload-1',
    });
    assert.equal(uploaded.remoteAssetId, 'od_asset_123');
    assert.equal(calls[1].headers['idempotency-key'], 'upload-1-upload');
    assert.equal(calls[3].headers['idempotency-key'], 'upload-1-commit');

    // 3. Image edit with paired aspect_ratio + resolution -> wire output object
    const imgSubmitted = await gateway.submitTask(ctx, {
      jobId: 'job-edit-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'flux-pro',
      prompt: 'make it golden hour',
      parameters: { aspect_ratio: '16:9', resolution: '1K' },
      inputs: [{ remoteAssetId: 'od_asset_123' }],
    });
    assert.equal(imgSubmitted.remoteTaskId, 'img_task_99');
    const editCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/images/edits'));
    assert.ok(editCall?.body, 'expected POST /images/edits call');
    const editPayload = JSON.parse(editCall.body) as { output?: { aspect_ratio: string; resolution: string }; images?: string[] };
    assert.deepEqual(editPayload.output, { aspect_ratio: '16:9', resolution: '1K' });
    assert.deepEqual(editPayload.images, ['od_asset_123']);

    // 4. Video submit -> poll -> /content 302 credential-free download
    const vidSubmitted = await gateway.submitTask(ctx, {
      jobId: 'job-vid-s2s',
      modality: 'video',
      mode: 'text-to-video',
      modelId: 'wan-2.7',
      prompt: 'cinematic glide',
      parameters: {},
      inputs: [{ remoteAssetId: 'od_asset_123', role: 'first_frame' }],
    });
    assert.equal(vidSubmitted.remoteTaskId, 'vid_task_77');
    const polled = await gateway.pollTask(ctx, { modality: 'video', remoteTaskId: 'vid_task_77' });
    assert.equal(polled.status, 'succeeded');
    const downloaded = await streamToBuffer(await gateway.downloadOutput(ctx, polled.outputs![0]));
    assert.deepEqual(downloaded, sampleMp4);
    for (const call of calls) {
      const jobId = call.method === 'POST' && call.url.endsWith('/images/edits') ? 'job-edit-1'
        : call.method === 'POST' && call.url.endsWith('/videos/tasks') ? 'job-vid-s2s' : undefined;
      assert.equal(call.headers['x-openmotion-job-id'], jobId);
      assert.equal(call.headers['x-source-product'], jobId ? 'openmotion' : undefined);
      if (jobId) assert.equal(call.headers['idempotency-key'], ctx.idempotencyKey);
    }

    // 5. Billing sync disabled by default (no upstream call)
    const billing = await gateway.getBillingSummary(ctx);
    assert.equal(billing.unavailable, true);

    // 6. ASR without OPENDESIGN_ASR_URL returns explicit FEATURE_DEFERRED_P2 (501)
    await assert.rejects(
      () => gateway.transcribeAudio(ctx, { audioWav: generateDeterministicWav('asr') }),
      (err: unknown) => isCloudError(err) && err.code === 'FEATURE_DEFERRED_P2' && err.status === 501,
    );
  });

  it('keeps custom gateway task submissions on the existing idempotency protocol', async () => {
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://custom.example.test', linkUrl: 'https://link.example.test',
      fetcher: async (_url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('idempotency-key'), 'retry-key');
        assert.equal(headers.has('x-openmotion-job-id'), false);
        assert.equal(headers.has('x-source-product'), false);
        return Response.json({ task_id: 'custom-task' });
      },
    });
    const result = await gateway.submitTask({ workspaceId: 'workspace', idempotencyKey: 'retry-key' }, {
      jobId: 'internal-job', modality: 'video', mode: 'text-to-video', modelId: 'video-model',
      prompt: 'Ocean waves', parameters: {}, inputs: [],
    });
    assert.equal(result.remoteTaskId, 'custom-task');
  });

  it('fetches the media catalog without expand=schema, preserves actor scope, and surfaces HTTP errors', async () => {
    const calls: string[] = [];
    let status = 200;
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test',
      linkUrl: 'https://link.example.test',
      internalToken: 'test-token',
      fetcher: async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.search);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('x-internal-token'), 'test-token');
        assert.equal(headers.get('x-workspace-member-id'), 'member-a');
        if (status !== 200) return new Response(null, { status });
        return Response.json({ models: [{ model: 'elevenlabs-v3', kind: 'audio_speech' }] });
      },
    });
    const ctx = { workspaceId: randomUUID(), amrWorkspaceMemberId: 'member-a' };
    const [speech] = await gateway.listMediaModels(ctx);
    assert.deepEqual(calls, ['?include_audio=true']);
    assert.equal(speech.modelId, 'elevenlabs-v3');
    assert.ok((speech.generationOptions?.fields.find(field => field.key === 'voice')?.choices?.length ?? 0) > 0);
    calls.length = 0;
    status = 403;
    await assert.rejects(gateway.listMediaModels(ctx), (error: unknown) => error instanceof GatewayError && error.status === 403);
    assert.equal(calls.length, 1);
  });

  it('returns an honest empty catalog without fabricated fallback models, skips caching empty results, and scopes cache by actor', async () => {
    const store = new Map<string, string>();
    const deletedKeys: string[] = [];
    const cache = {
      async get(key: string) {
        return store.get(key) ?? null;
      },
      async set(key: string, value: string) {
        store.set(key, value);
      },
      async del(key: string) {
        deletedKeys.push(key);
        store.delete(key);
      },
    };

    let memberARequests = 0;
    let memberBRequests = 0;
    let grantMemberA = false;

    const mockFetcher: typeof fetch = async (input, init = {}) => {
      const url = String(input);
      assert.equal(url, 'https://amr-api.open-design.ai/api/v1/media/models?include_audio=true');
      const hdrs = new Headers(init.headers);
      const memberId = hdrs.get('x-workspace-member-id');
      if (memberId === 'mem-a') {
        memberARequests++;
        const models = grantMemberA
          ? [{ model: 'flux-pro', kind: 'image', enabled: true }]
          : [];
        return new Response(JSON.stringify({ models }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      memberBRequests++;
      return new Response(
        JSON.stringify({ models: [{ model: 'wan-2.7', kind: 'video', enabled: true }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      billingSyncEnabled: false,
      fetcher: mockFetcher,
      cache,
    });

    const ctxA = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ws-shared',
      appUserId: 'app-user-a',
      amrWorkspaceMemberId: 'mem-a',
    };
    const ctxB = {
      workspaceId: ctxA.workspaceId,
      externalWorkspaceId: 'ws-shared',
      appUserId: 'app-user-b',
      amrWorkspaceMemberId: 'mem-b',
    };

    // Member A initially receives 0 models: MUST be empty (no fabricated fallback) and NOT cached.
    const emptyModels = await gateway.listMediaModels(ctxA);
    assert.deepEqual(emptyModels, []);
    assert.equal(memberARequests, 1);
    assert.equal(store.size, 0);
    assert.equal(deletedKeys.length, 1);

    // Member B in the same external workspace has its own isolated cache entry.
    const memberBModels = await gateway.listMediaModels(ctxB);
    assert.deepEqual(
      memberBModels.map((m) => m.id),
      ['opendesign:wan-2.7'],
    );
    assert.equal(memberBRequests, 1);
    // Second call for Member B hits cache.
    await gateway.listMediaModels(ctxB);
    assert.equal(memberBRequests, 1);

    // After Member A upgrades, the next call re-fetches immediately (empty catalog was never cached).
    grantMemberA = true;
    const upgradedModels = await gateway.listMediaModels(ctxA);
    assert.deepEqual(
      upgradedModels.map((m) => m.id),
      ['opendesign:flux-pro'],
    );
    assert.equal(memberARequests, 2);
  });

  it('resolves catalog metadata for Seedream 5.5, Seedream 5.0 Flash, GPT Image 2.6 Flare, and Sunburst across generate, edit, remove-background, and relight while rejecting invalid pairs', async () => {
    const store = new Map<string, string>();
    let catalogFetches = 0;
    const submittedRequests: Array<{ endpoint: string; payload: Record<string, unknown>; idempotencyKey: string | null }> = [];

    const catalogRows = [
      {
        model: 'seedream-5.5',
        label: 'Seedream 5.5',
        kind: 'image',
        enabled: true,
        capabilities: {
          edits: true,
          max_input_images: 10,
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '2K' },
                { aspect_ratio: '16:9', resolution: '2K' },
                { aspect_ratio: '21:9', resolution: '4K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '2K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '2K' },
                { aspect_ratio: '16:9', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '2K' },
            },
          },
        },
      },
      {
        model: 'seedream-5.0-flash',
        label: 'Seedream 5.0 Flash',
        kind: 'image',
        enabled: true,
        capabilities: {
          edits: true,
          max_input_images: 10,
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1.5K' },
                { aspect_ratio: '16:9', resolution: '2K' },
                { aspect_ratio: '3:4', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1.5K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1.5K' },
                { aspect_ratio: '16:9', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1.5K' },
            },
          },
        },
      },
      {
        model: 'gpt-image-2.6-flare',
        label: 'GPT Image 2.6 Flare',
        kind: 'image',
        enabled: true,
        capabilities: {
          edits: true,
          max_input_images: 16,
          quality: { values: ['low', 'medium', 'high'], default: 'medium' },
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '3:2', resolution: '2K' },
                { aspect_ratio: '2:3', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '3:2', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
          },
        },
      },
      {
        model: 'gpt-image-2.6-sunburst',
        label: 'GPT Image 2.6 Sunburst',
        kind: 'image',
        enabled: true,
        capabilities: {
          edits: true,
          max_input_images: 16,
          quality: { values: ['low', 'medium', 'high'], default: 'high' },
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '2K' },
                { aspect_ratio: '4:5', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '2K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
          },
        },
      },
    ];

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache: {
        async get(key) { return store.get(key) ?? null; },
        async set(key, value) { store.set(key, value); },
        async del(key) { store.delete(key); },
      },
      fetcher: async (input, init = {}) => {
        const url = new URL(String(input));
        const headers = new Headers(init.headers);
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          assert.equal(headers.get('x-workspace-team-id'), 'ext-ws-img');
          assert.equal(headers.get('x-workspace-member-id'), 'mem-img');
          return Response.json({ models: catalogRows });
        }
        if (url.pathname === '/api/v1/media/images/generations' || url.pathname === '/api/v1/media/images/edits') {
          submittedRequests.push({
            endpoint: url.pathname,
            payload: JSON.parse(String(init.body)) as Record<string, unknown>,
            idempotencyKey: headers.get('idempotency-key'),
          });
          return Response.json({ task_id: `task_${submittedRequests.length}` }, { status: 202 });
        }
        return new Response('{}', { status: 404 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ext-ws-img',
      appUserId: 'app-user-img',
      amrWorkspaceMemberId: 'mem-img',
      amrWorkspaceRole: 'owner' as const,
      amrWorkspaceLifecycleState: 'active',
    };

    const cases: Array<{
      label: string;
      modelId: string;
      parameters: Record<string, unknown>;
      inputs: Array<{ remoteAssetId: string }>;
      expectedEndpoint: string;
      expectedOutput: { aspect_ratio: string; resolution: string };
      expectedExtra?: Record<string, unknown>;
    }> = [
      {
        label: 'seedream-5.5 generation',
        modelId: 'seedream-5.5',
        parameters: { aspect_ratio: '21:9', resolution: '4K' },
        inputs: [],
        expectedEndpoint: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '21:9', resolution: '4K' },
      },
      {
        label: 'seedream-5.5 relight edit',
        modelId: 'seedream-5.5',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        inputs: [{ remoteAssetId: 'ref_relight_1' }],
        expectedEndpoint: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '16:9', resolution: '2K' },
      },
      {
        label: 'seedream-5.0-flash generation',
        modelId: 'seedream-5.0-flash',
        parameters: { aspect_ratio: '3:4', resolution: '1K' },
        inputs: [],
        expectedEndpoint: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '3:4', resolution: '1K' },
      },
      {
        label: 'seedream-5.0-flash edit',
        modelId: 'seedream-5.0-flash',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        inputs: [{ remoteAssetId: 'ref_edit_2' }],
        expectedEndpoint: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '16:9', resolution: '2K' },
      },
      {
        label: 'gpt-image-2.6-flare generation',
        modelId: 'gpt-image-2.6-flare',
        parameters: { aspect_ratio: '2:3', resolution: '2K', quality: 'high' },
        inputs: [],
        expectedEndpoint: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '2:3', resolution: '2K' },
        expectedExtra: { quality: 'high' },
      },
      {
        label: 'gpt-image-2.6-flare remove-background edit',
        modelId: 'gpt-image-2.6-flare',
        parameters: { aspect_ratio: '3:2', resolution: '2K', quality: 'medium', background: 'transparent' },
        inputs: [{ remoteAssetId: 'ref_cutout_3' }],
        expectedEndpoint: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '3:2', resolution: '2K' },
        expectedExtra: { quality: 'medium', background: 'transparent' },
      },
      {
        label: 'gpt-image-2.6-sunburst generation',
        modelId: 'gpt-image-2.6-sunburst',
        parameters: { aspect_ratio: '4:5', resolution: '2K', quality: 'low' },
        inputs: [],
        expectedEndpoint: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '4:5', resolution: '2K' },
        expectedExtra: { quality: 'low' },
      },
      {
        label: 'gpt-image-2.6-sunburst remove-background edit',
        modelId: 'gpt-image-2.6-sunburst',
        parameters: { aspect_ratio: '16:9', resolution: '2K', quality: 'high', background: 'transparent' },
        inputs: [{ remoteAssetId: 'ref_cutout_4' }],
        expectedEndpoint: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '16:9', resolution: '2K' },
        expectedExtra: { quality: 'high', background: 'transparent' },
      },
    ];

    for (const [idx, testCase] of cases.entries()) {
      const jobId = `job-img-case-${idx}`;
      const res = await gateway.submitTask(
        { ...ctx, idempotencyKey: jobId },
        {
          jobId,
          modality: 'image',
          mode: 'text-to-image',
          modelId: testCase.modelId,
          prompt: `Prompt for ${testCase.label}`,
          parameters: testCase.parameters,
          inputs: testCase.inputs,
        },
      );
      assert.equal(res.remoteTaskId, `task_${idx + 1}`);
      const sent = submittedRequests[idx];
      assert.equal(sent.endpoint, testCase.expectedEndpoint, testCase.label);
      assert.equal(sent.idempotencyKey, jobId, testCase.label);
      assert.equal(sent.payload.model, testCase.modelId, testCase.label);
      assert.deepEqual(sent.payload.output, testCase.expectedOutput, testCase.label);
      assert.equal(sent.payload.aspect_ratio, undefined, testCase.label);
      assert.equal(sent.payload.resolution, undefined, testCase.label);
      if (testCase.inputs.length > 0) {
        assert.deepEqual(sent.payload.images, testCase.inputs.map((entry) => entry.remoteAssetId), testCase.label);
      }
      if (testCase.expectedExtra) {
        for (const [k, v] of Object.entries(testCase.expectedExtra)) {
          assert.equal(sent.payload[k], v, `${testCase.label}.${k}`);
        }
      }
    }

    // All 8 valid submissions reused the cached actor-scoped catalog after a single upstream fetch.
    assert.equal(catalogFetches, 1);

    const submittedBeforeInvalid = submittedRequests.length;
    // Asymmetric ratio/resolution mismatch on generation (16:9 only allows 2K, not 4K).
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-invalid-pair',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Bad pair',
          parameters: { aspect_ratio: '16:9', resolution: '4K' },
          inputs: [],
        }),
      /Resolution 4K is not available for aspect ratio 16:9/,
    );
    // Operation-specific edit restriction (21:9/4K is allowed for generations but NOT edits).
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-invalid-edit-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Bad edit ratio',
          parameters: { aspect_ratio: '21:9', resolution: '4K' },
          inputs: [{ remoteAssetId: 'ref_1' }],
        }),
      /Aspect ratio 21:9 is not available/,
    );
    // Unsupported resolution on Seedream 5.0 Flash.
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-invalid-res',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.0-flash',
          prompt: 'Bad resolution',
          parameters: { aspect_ratio: '16:9', resolution: '4K' },
          inputs: [],
        }),
      /Resolution 4K is not available/,
    );
    // Unsupported background value on GPT Image 2.6 Sunburst.
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-invalid-bg',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'gpt-image-2.6-sunburst',
          prompt: 'Bad background',
          parameters: { aspect_ratio: '16:9', resolution: '2K', background: 'opaque' },
          inputs: [{ remoteAssetId: 'ref_1' }],
        }),
      /Invalid Background/,
    );
    assert.equal(submittedRequests.length, submittedBeforeInvalid, 'invalid requests must never reach upstream submit');
    assert.equal(catalogFetches, 1, 'validation failures on present models must not trigger extra catalog refreshes');
  });

  it('refreshes once on catalog miss, returns non-retryable model_unavailable when still absent or wrong modality, and returns retryable error on transient catalog failure', async () => {
    const store = new Map<string, string>();
    const cache = {
      async get(key: string) { return store.get(key) ?? null; },
      async set(key: string, value: string) { store.set(key, value); },
      async del(key: string) { store.delete(key); },
    };

    let mode: 'stale_then_hit' | 'still_missing' | 'transient_503' | 'forbidden_403' = 'stale_then_hit';
    let catalogFetches = 0;
    let imageSubmits = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          if (mode === 'transient_503') {
            return new Response(JSON.stringify({ error: { code: 'provider_error' } }), { status: 503 });
          }
          if (mode === 'forbidden_403') {
            return new Response(JSON.stringify({ error: { code: 'forbidden_api_key' } }), { status: 403 });
          }
          if (mode === 'still_missing') {
            // Same modelId but video modality must NOT satisfy an image lookup.
            return Response.json({
              models: [{ model: 'seedream-5.5', kind: 'video', enabled: true }],
            });
          }
          return Response.json({
            models: [
              {
                model: 'seedream-5.5',
                kind: 'image',
                enabled: true,
                capabilities: {
                  edits: true,
                  profiles: {
                    generations: {
                      profiles: [
                        { aspect_ratio: '1:1', resolution: '2K' },
                        { aspect_ratio: '16:9', resolution: '2K' },
                      ],
                    },
                  },
                },
              },
            ],
          });
        }
        if (url.pathname === '/api/v1/media/images/generations') {
          imageSubmits += 1;
          return Response.json({ task_id: 'task_refreshed_1' }, { status: 202 });
        }
        return new Response('{}', { status: 404 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ext-ws-refresh',
      appUserId: 'app-user-refresh',
    };

    // 1. Seed a stale cache entry containing only a video model with the same modelId -> miss -> single refresh -> hit.
    const cacheKey = `om:gateway:models:${ctx.externalWorkspaceId}:${ctx.appUserId}`;
    store.set(
      cacheKey,
      JSON.stringify([
        {
          id: 'opendesign:seedream-5.5',
          provider: 'opendesign',
          modelId: 'seedream-5.5',
          label: 'Seedream Video Impostor',
          modality: 'video',
          mode: 'text-to-video',
          source: 'live',
        },
      ]),
    );

    const hitRes = await gateway.submitTask(ctx, {
      jobId: 'job-refresh-hit',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'Recovered after refresh',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(hitRes.remoteTaskId, 'task_refreshed_1');
    assert.equal(catalogFetches, 1, 'stale cache miss must refresh catalog exactly once');
    assert.equal(imageSubmits, 1);

    // 2a. Cached catalog miss -> single refresh -> still absent (video model with same modelId does not match).
    mode = 'still_missing';
    store.set(
      cacheKey,
      JSON.stringify([
        {
          id: 'opendesign:other-image',
          provider: 'opendesign',
          modelId: 'other-image',
          label: 'Other Image',
          modality: 'image',
          mode: 'text-to-image',
          source: 'live',
        },
      ]),
    );
    catalogFetches = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-missing-model',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Missing image model',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'model_unavailable' &&
        err.retryable === false &&
        err.status === 400 &&
        err.outcomeUnknown === false,
    );
    assert.equal(catalogFetches, 1, 'cached miss performs exactly one live refresh');

    // 2b. Uncached catalog miss -> single refresh -> still absent.
    store.delete(cacheKey);
    catalogFetches = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-missing-model-uncached',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Missing image model uncached',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'model_unavailable' &&
        err.retryable === false &&
        err.status === 400,
    );
    assert.equal(catalogFetches, 2, 'uncached miss performs initial lookup + single refresh');
    assert.equal(imageSubmits, 1, 'unavailable model must never submit upstream');

    // 3. Non-transient 403 auth failure preserves forbidden_api_key (non-retryable, distinct from model_unavailable).
    store.delete(cacheKey);
    mode = 'forbidden_403';
    catalogFetches = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-catalog-403',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Auth error',
          parameters: {},
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'forbidden_api_key' &&
        err.retryable === false &&
        err.status === 403,
    );
    assert.equal(catalogFetches, 1, '403 must not trigger retry or refresh');

    // 4. Transient catalog lookup failure (HTTP 503) surfaces retryable GatewayError (not model_unavailable).
    store.delete(cacheKey);
    mode = 'transient_503';
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-catalog-503',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Transient catalog outage',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.retryable === true &&
        err.code === 'provider_error' &&
        err.status === 503,
    );
    assert.equal(imageSubmits, 1, 'transient catalog error must never submit upstream');
  });

  it('preserves fixed-shape rejection and validation for genuinely fixed-shape catalog models', async () => {
    const submittedPayloads: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      fetcher: async (input, init = {}) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          return Response.json({
            models: [
              {
                model: 'seedream-5.0-flash',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 1, sizes: ['1K', '1.5K', '2K'] },
              },
              {
                model: 'gpt-image-2.6-flare',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 16, quality: ['low', 'medium', 'high'] },
              },
            ],
          });
        }
        if (url.pathname === '/api/v1/media/images/generations' || url.pathname === '/api/v1/media/images/edits') {
          submittedPayloads.push({
            endpoint: url.pathname,
            payload: JSON.parse(String(init.body)) as Record<string, unknown>,
          });
          return Response.json({ task_id: `fixed_${submittedPayloads.length}` }, { status: 202 });
        }
        return new Response('{}', { status: 404 });
      },
    });

    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ext-ws-fixed', appUserId: 'app-user-fixed' };

    // Genuinely fixed-shape Seedream 5.0 Flash rejects aspect_ratio/resolution and invalid size, accepts valid size.
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'fixed-seedream-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.0-flash',
          prompt: 'Fixed shape test',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      /does not support aspect_ratio, resolution/,
    );
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'fixed-seedream-bad-size',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.0-flash',
          prompt: 'Fixed shape bad size',
          parameters: { size: '4K' },
          inputs: [],
        }),
      /Invalid Resolution|not supported/,
    );
    const seedreamOk = await gateway.submitTask(ctx, {
      jobId: 'fixed-seedream-ok',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.0-flash',
      prompt: 'Fixed shape ok',
      parameters: { size: '1.5K' },
      inputs: [],
    });
    assert.equal(seedreamOk.remoteTaskId, 'fixed_1');
    assert.equal(submittedPayloads[0].payload.size, '1.5K');
    assert.equal(submittedPayloads[0].payload.output, undefined);

    // Genuinely fixed-shape GPT Image 2.6 Flare rejects aspect_ratio/resolution, accepts quality + transparent background edit.
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'fixed-gpt-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'gpt-image-2.6-flare',
          prompt: 'Fixed gpt ratio',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      /does not support aspect_ratio, resolution/,
    );
    const gptOk = await gateway.submitTask(ctx, {
      jobId: 'fixed-gpt-ok',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'gpt-image-2.6-flare',
      prompt: 'Remove background',
      parameters: { quality: 'high', background: 'transparent' },
      inputs: [{ remoteAssetId: 'ref_fixed_1' }],
    });
    assert.equal(gptOk.remoteTaskId, 'fixed_2');
    assert.equal(submittedPayloads[1].endpoint, '/api/v1/media/images/edits');
    assert.equal(submittedPayloads[1].payload.quality, 'high');
    assert.equal(submittedPayloads[1].payload.background, 'transparent');
    assert.equal(submittedPayloads[1].payload.output, undefined);
  });

  it('retries HTTPS deadline AbortError (ABORT_ERR + TimeoutError cause) during catalog lookup, submits once with original Idempotency-Key, exhausts to retryable GatewayError, and preserves caller cancellation', async () => {
    const makeHttpsDeadlineAbort = (): Error => {
      const err = new Error('The operation was aborted') as Error & { code?: string; cause?: unknown };
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      err.cause = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return err;
    };

    // 1. First catalog read times out with Node https.request AbortError/ABORT_ERR + TimeoutError cause;
    //    second read succeeds -> paid POST sent exactly once with original Idempotency-Key.
    let retryCatalogCalls = 0;
    const paidPosts: Array<{ idempotencyKey: string | null; payload: Record<string, unknown> }> = [];
    const recoveringGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      fetcher: async (input, init = {}) => {
        const url = new URL(String(input));
        const headers = new Headers(init.headers);
        if (url.pathname === '/api/v1/media/models') {
          retryCatalogCalls += 1;
          if (retryCatalogCalls === 1) {
            throw makeHttpsDeadlineAbort();
          }
          return Response.json({
            models: [
              {
                model: 'seedream-5.5',
                kind: 'image',
                enabled: true,
                capabilities: {
                  edits: true,
                  profiles: {
                    generations: {
                      profiles: [
                        { aspect_ratio: '1:1', resolution: '2K' },
                        { aspect_ratio: '16:9', resolution: '2K' },
                      ],
                    },
                  },
                },
              },
            ],
          });
        }
        if (url.pathname === '/api/v1/media/images/generations') {
          paidPosts.push({
            idempotencyKey: headers.get('idempotency-key'),
            payload: JSON.parse(String(init.body)) as Record<string, unknown>,
          });
          return Response.json({ task_id: 'img_recovered_1' }, { status: 202 });
        }
        return new Response('{}', { status: 404 });
      },
    });

    const activeCaller = new AbortController();
    const recovered = await recoveringGateway.submitTask(
      {
        workspaceId: randomUUID(),
        externalWorkspaceId: 'ext-ws-timeout',
        appUserId: 'app-user-timeout',
        idempotencyKey: 'idem-timeout-recover-1',
        signal: activeCaller.signal,
      },
      {
        jobId: 'job-timeout-recover-1',
        modality: 'image',
        mode: 'text-to-image',
        modelId: 'seedream-5.5',
        prompt: 'Recover from first catalog timeout',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        inputs: [],
      },
    );
    assert.equal(recovered.remoteTaskId, 'img_recovered_1');
    assert.equal(retryCatalogCalls, 2, 'first HTTPS deadline abort must be retried');
    assert.equal(paidPosts.length, 1, 'paid POST must be sent exactly once');
    assert.equal(paidPosts[0].idempotencyKey, 'idem-timeout-recover-1');
    assert.deepEqual(paidPosts[0].payload.output, { aspect_ratio: '16:9', resolution: '2K' });

    // 2. Exhausted HTTPS deadline aborts across all bounded catalog read attempts -> retryable 504 GatewayError (never raw ABORT_ERR).
    let exhaustedCatalogCalls = 0;
    let exhaustedPaidPosts = 0;
    const exhaustedGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          exhaustedCatalogCalls += 1;
          throw makeHttpsDeadlineAbort();
        }
        exhaustedPaidPosts += 1;
        return new Response('{}', { status: 500 });
      },
    });
    await assert.rejects(
      () =>
        exhaustedGateway.submitTask(
          {
            workspaceId: randomUUID(),
            externalWorkspaceId: 'ext-ws-timeout-exhaust',
            appUserId: 'app-user-timeout-exhaust',
            signal: activeCaller.signal,
          },
          {
            jobId: 'job-timeout-exhaust-1',
            modality: 'image',
            mode: 'text-to-image',
            modelId: 'seedream-5.5',
            prompt: 'All catalog reads time out',
            parameters: { aspect_ratio: '16:9', resolution: '2K' },
            inputs: [],
          },
        ),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.retryable === true &&
        err.code === 'provider_error' &&
        err.status === 504,
    );
    assert.equal(exhaustedCatalogCalls, 3, 'retryRead must attempt 3 bounded catalog reads before failing');
    assert.equal(exhaustedPaidPosts, 0, 'exhausted catalog timeout must never submit paid POST');

    // 3. Genuine caller cancellation (signal.aborted === true) is NOT retried and NOT converted to GatewayError.
    let cancelledCatalogCalls = 0;
    const cancelController = new AbortController();
    const cancelGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      fetcher: async (input, init = {}) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          cancelledCatalogCalls += 1;
          cancelController.abort(new Error('COMMAND_CANCELLED'));
          const err = new Error('The operation was aborted') as Error & { code?: string; cause?: unknown };
          err.name = 'AbortError';
          err.code = 'ABORT_ERR';
          err.cause = init.signal?.reason;
          throw err;
        }
        throw new Error('must not submit after cancellation');
      },
    });
    await assert.rejects(
      () =>
        cancelGateway.submitTask(
          {
            workspaceId: randomUUID(),
            externalWorkspaceId: 'ext-ws-cancel',
            appUserId: 'app-user-cancel',
            signal: cancelController.signal,
          },
          {
            jobId: 'job-cancel-catalog',
            modality: 'image',
            mode: 'text-to-image',
            modelId: 'seedream-5.5',
            prompt: 'Cancelled during catalog lookup',
            parameters: { aspect_ratio: '16:9', resolution: '2K' },
            inputs: [],
          },
        ),
      (err: unknown) => !(err instanceof GatewayError) && err instanceof Error && err.message === 'COMMAND_CANCELLED',
    );
    assert.equal(cancelledCatalogCalls, 1, 'caller cancellation must not be retried');
  });

  it('shares the Redis-compatible model catalog cache between API and worker gateway and degrades cleanly if cache errors', async () => {
    const sharedCache = new InMemoryAuthCache();
    let apiCatalogFetches = 0;
    let workerCatalogFetches = 0;
    const workerPosts: Array<Record<string, unknown>> = [];

    const catalogPayload = {
      models: [
        {
          model: 'seedream-5.5',
          kind: 'image',
          enabled: true,
          capabilities: {
            edits: true,
            profiles: {
              generations: {
                profiles: [
                  { aspect_ratio: '1:1', resolution: '2K' },
                  { aspect_ratio: '16:9', resolution: '2K' },
                ],
              },
            },
          },
        },
      ],
    };

    const apiGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache: sharedCache,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          apiCatalogFetches += 1;
          return Response.json(catalogPayload);
        }
        return new Response('{}', { status: 404 });
      },
    });

    const workerConfig = makeGatewayConfig({
      WORKER_ROLE: 'media',
      MODEL_GATEWAY_MODE: 'opendesign',
      OPENDESIGN_API_URL: 'https://amr-api.open-design.ai',
      OPENDESIGN_LINK_URL: 'https://amr-link.open-design.ai',
      OPENDESIGN_S2S_API_KEY: 'test-token',
    });
    const workerGateway = createWorkerModelGateway(workerConfig, {
      catalogCache: sharedCache,
      opendesign: {
        fetcher: async (input, init = {}) => {
          const url = new URL(String(input));
          if (url.pathname === '/api/v1/media/models') {
            workerCatalogFetches += 1;
            return Response.json(catalogPayload);
          }
          if (url.pathname === '/api/v1/media/images/generations') {
            workerPosts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
            return Response.json({ task_id: 'worker_cached_task_1' }, { status: 202 });
          }
          return new Response('{}', { status: 404 });
        },
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ext-ws-shared-cache',
      appUserId: 'app-user-shared-cache',
      amrWorkspaceMemberId: 'mem-shared-cache',
    };

    // API populates the shared cache when the user opens Image Studio.
    const listed = await apiGateway.listMediaModels(ctx);
    assert.equal(listed.length, 1);
    assert.equal(apiCatalogFetches, 1);

    // Media worker reuses the cached catalog entry with ZERO live catalog fetches.
    const submitted = await workerGateway.submitTask(ctx, {
      jobId: 'job-shared-cache-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'Cached worker submit',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(submitted.remoteTaskId, 'worker_cached_task_1');
    assert.equal(workerCatalogFetches, 0, 'worker must reuse API-populated catalog cache');
    assert.deepEqual(workerPosts[0]?.output, { aspect_ratio: '16:9', resolution: '2K' });

    // Best-effort cache degradation: a failing Redis cache falls through to live catalog fetch instead of failing the job.
    let fallbackCatalogFetches = 0;
    const degradedGateway = createWorkerModelGateway(workerConfig, {
      catalogCache: {
        async get() { throw new Error('Redis connection closed'); },
        async set() { throw new Error('Redis connection closed'); },
        async del() { throw new Error('Redis connection closed'); },
      },
      opendesign: {
        fetcher: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === '/api/v1/media/models') {
            fallbackCatalogFetches += 1;
            return Response.json(catalogPayload);
          }
          if (url.pathname === '/api/v1/media/images/generations') {
            return Response.json({ task_id: 'worker_degraded_task_1' }, { status: 202 });
          }
          return new Response('{}', { status: 404 });
        },
      },
    });
    const degradedSubmitted = await degradedGateway.submitTask(ctx, {
      jobId: 'job-degraded-cache-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'Redis down fallback',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(degradedSubmitted.remoteTaskId, 'worker_degraded_task_1');
    assert.equal(fallbackCatalogFetches, 1);
  });
});

describe('Hono Routes: /motion-api/models/* & /motion-api/account/*', () => {
  it('enforces RBAC + strict scope checks on model defaults and workspace switch', async () => {
    const config = makeGatewayConfig();
    const authStore = new InMemoryAuthStore();
    const ws1 = authStore.seedWorkspace({ role: 'owner', name: 'Studio Alpha' });
    const ws2 = authStore.seedWorkspace({ role: 'owner', name: 'Studio Beta' });
    // Grant ws1.user editor membership in ws2
    authStore.setRole(ws2.workspace.id, ws1.user.id, 'editor');
    const ws3 = authStore.seedWorkspace({ role: 'owner', name: 'Forbidden Studio' });

    const session = await createBrowserSession(authStore, {
      userId: ws1.user.id,
      workspaceId: ws1.workspace.id,
    });
    const restrictedOwnerPat = await createPat(
      authStore,
      {
        workspaceId: ws1.workspace.id,
        userId: ws1.user.id,
        role: 'owner',
        scopes: ['assets:read'],
        authMode: 'oidc',
        authMethod: 'session_cookie',
      },
      { name: 'Read Only Owner PAT' },
    );

    const gateway = createPlatformModelGateway(config);
    const app = new Hono<AuthEnv>();
    const authMw = createAuthMiddleware({ config, store: authStore });
    app.use('/motion-api/*', authMw);
    app.route('/motion-api/models', createModelRoutes({ gateway, authStore }));
    app.route('/motion-api/account', createAccountRoutes({ config, authStore, gateway }));

    // 1. Model catalog & status
    const catalogRes = await app.request('/motion-api/models', {
      headers: { Authorization: `Bearer ${restrictedOwnerPat.token}` },
    });
    assert.equal(catalogRes.status, 200);
    const catalogBody = (await catalogRes.json()) as { provider: string; models: unknown[] };
    assert.equal(catalogBody.provider, 'opendesign');
    assert.equal(catalogBody.models.length, 4);

    // 2. Removed BYOK providers return 404; opendesign reference returns guide
    const falRef = await app.request('/motion-api/models/providers/fal/reference', {
      headers: { Authorization: `Bearer ${restrictedOwnerPat.token}` },
    });
    assert.equal(falRef.status, 404);

    const odRef = await app.request('/motion-api/models/providers/opendesign/reference', {
      headers: { Authorization: `Bearer ${restrictedOwnerPat.token}` },
    });
    assert.equal(odRef.status, 200);

    // 3. PUT /motion-api/models/defaults rejects restricted owner PAT (403) and succeeds for full browser admin session
    const patPutRes = await app.request('/motion-api/models/defaults', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${restrictedOwnerPat.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ image: 'opendesign:mock-image-1' }),
    });
    assert.equal(patPutRes.status, 403);

    const browserPutRes = await app.request('/motion-api/models/defaults', {
      method: 'PUT',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: 'https://motion.example.test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ image: 'opendesign:mock-image-1', video: 'opendesign:mock-video-1' }),
    });
    assert.equal(browserPutRes.status, 200);
    const savedDefaults = (await browserPutRes.json()) as {
      defaults: { image: string; video: string };
    };
    assert.equal(savedDefaults.defaults.image, 'opendesign:mock-image-1');

    // 4. Account summary, integration discovery & workspace switch isolation
    const summaryRes = await app.request('/motion-api/account/summary', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      activeWorkspace: { id: string };
      workspaces: Array<{ id: string }>;
    };
    assert.equal(summary.activeWorkspace.id, ws1.workspace.id);
    assert.equal(summary.workspaces.length, 2);

    const integrationRes = await app.request('/motion-api/account/integration', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(integrationRes.status, 200);
    const integration = (await integrationRes.json()) as {
      transport: { type: string; url: string };
      tools: unknown[];
    };
    assert.equal(integration.transport.type, 'streamable-http');
    assert.equal(integration.transport.url, 'https://motion.example.test/mcp');
    assert.equal(integration.tools.length, 23);

    // Switching to non-member workspace ws3 is rejected with 403 WORKSPACE_FORBIDDEN
    const forbiddenSwitch = await app.request('/motion-api/account/workspaces/switch', {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: 'https://motion.example.test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: ws3.workspace.id }),
    });
    assert.equal(forbiddenSwitch.status, 403);

    // Switching to member workspace ws2 succeeds
    const okSwitch = await app.request('/motion-api/account/workspaces/switch', {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
        Origin: 'https://motion.example.test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: ws2.workspace.id }),
    });
    assert.equal(okSwitch.status, 200);
    assert.equal(((await okSwitch.json()) as { activeWorkspace: { id: string } }).activeWorkspace.id, ws2.workspace.id);
  });

  it('reports unavailable status, honest reason, omits placeholder plan, and exposes availableModelCount=0 when upstream returns no models', async () => {
    const config = makeGatewayConfig({
      OPENDESIGN_CONSOLE_URL: 'https://console.example.test',
    });
    const authStore = new InMemoryAuthStore();
    const ws = authStore.seedWorkspace({ role: 'owner', name: 'Free Studio' });
    const session = await createBrowserSession(authStore, {
      userId: ws.user.id,
      workspaceId: ws.workspace.id,
    });

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      billingSyncEnabled: false,
      fetcher: async () =>
        new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });

    const app = new Hono<AuthEnv>();
    app.use('/motion-api/*', createAuthMiddleware({ config, store: authStore }));
    app.route(
      '/motion-api/models',
      createModelRoutes({ gateway, authStore, consoleUrl: config.OPENDESIGN_CONSOLE_URL }),
    );
    app.route('/motion-api/account', createAccountRoutes({ config, authStore, gateway }));

    const statusRes = await app.request('/motion-api/models/status', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(statusRes.status, 200);
    // Signed-in answers carry per-user billing/defaults: shared caches must never reuse them.
    assert.equal(statusRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(statusRes.headers.get('vary'), 'Cookie, Authorization');
    const statusBody = (await statusRes.json()) as {
      consoleUrl?: string;
      providers: Array<{ available: boolean; plan?: string; reason: string }>;
      capabilities: Array<{ available: boolean; modelIds: string[] }>;
    };
    assert.equal(statusBody.consoleUrl, 'https://console.example.test');
    assert.equal(statusBody.providers[0].available, false);
    assert.equal(statusBody.providers[0].plan, undefined);
    assert.match(statusBody.providers[0].reason, /No media models are currently available/i);
    assert.ok(statusBody.capabilities.every((cap) => !cap.available && cap.modelIds.length === 0));

    const summaryRes = await app.request('/motion-api/account/summary', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(summaryRes.status, 200);
    const summaryBody = (await summaryRes.json()) as {
      billing: { unavailable?: boolean };
      modelGateway: { provider: string; mode: string; availableModelCount?: number };
    };
    assert.equal(summaryBody.billing.unavailable, true);
    assert.equal(summaryBody.modelGateway.availableModelCount, 0);

    // When billing is unavailable (not confirmed Free/Go), /models/catalog preserves the honest empty list.
    const unavailableCatalogRes = await app.request('/motion-api/models/catalog', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
    });
    assert.equal(unavailableCatalogRes.status, 200);
    assert.equal(unavailableCatalogRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(unavailableCatalogRes.headers.get('vary'), 'Cookie, Authorization');
    const unavailableCatalogBody = (await unavailableCatalogRes.json()) as { models: unknown[] };
    assert.equal(unavailableCatalogBody.models.length, 0);
  });

  it('serves built-in preview models on /models/catalog only for non-entitled workspaces and keeps IDs/caps aligned with shared tables', async () => {
    const { openDesignModels, openDesignImageReferenceCap } = await import('../../shared/opendesign-models.ts');
    const { modelReferenceLimit } = await import('../../shared/gateway.ts');
    type SharedModel = import('../../shared/gateway.ts').Model;
    const config = makeGatewayConfig({ OPENDESIGN_CONSOLE_URL: 'https://console.example.test' });
    const authStore = new InMemoryAuthStore();
    const freeWs = authStore.seedWorkspace({ role: 'owner', name: 'Free Workspace' });
    const plusWs = authStore.seedWorkspace({ role: 'owner', name: 'Plus Workspace' });
    const freeSession = await createBrowserSession(authStore, { userId: freeWs.user.id, workspaceId: freeWs.workspace.id });
    const plusSession = await createBrowserSession(authStore, { userId: plusWs.user.id, workspaceId: plusWs.workspace.id });

    const makeEmptyGateway = (plan: string, mediaEntitlement: 'included' | 'not-included') => {
      const base = new OpenDesignModelGateway({
        apiUrl: 'https://amr-api.open-design.ai',
        linkUrl: 'https://amr-link.open-design.ai',
        internalToken: 'test-token',
        billingSyncEnabled: false,
        fetcher: async () =>
          new Response(JSON.stringify({ models: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      base.getBillingSummary = async () => ({
        plan,
        mediaEntitlement,
        hasBalance: mediaEntitlement === 'included',
      });
      return base;
    };

    const freeApp = new Hono<AuthEnv>();
    freeApp.use('/motion-api/*', createAuthMiddleware({ config, store: authStore }));
    freeApp.route('/motion-api/models', createModelRoutes({ gateway: makeEmptyGateway('free', 'not-included'), authStore }));

    const freeCatalogRes = await freeApp.request('/motion-api/models/catalog', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${freeSession.token}` },
    });
    assert.equal(freeCatalogRes.status, 200);
    const freeCatalogBody = (await freeCatalogRes.json()) as { models: SharedModel[] };
    assert.deepEqual(
      freeCatalogBody.models.map((m) => m.modelId),
      openDesignModels.map((m) => m.modelId),
    );
    assert.ok(freeCatalogBody.models.every((m) => m.source === 'builtin'));
    for (const model of freeCatalogBody.models) {
      const expectedCap = openDesignImageReferenceCap(model.modelId);
      if (expectedCap !== undefined) {
        assert.equal(modelReferenceLimit(model), expectedCap);
      }
      if (model.modality === 'video') {
        assert.ok(Array.isArray(model.nativeOptions?.ratios));
        assert.ok(model.generationOptions?.fields.some((f) => f.key === 'ratio'));
      }
    }

    const plusApp = new Hono<AuthEnv>();
    plusApp.use('/motion-api/*', createAuthMiddleware({ config, store: authStore }));
    plusApp.route('/motion-api/models', createModelRoutes({ gateway: makeEmptyGateway('plus', 'included'), authStore }));

    const plusCatalogRes = await plusApp.request('/motion-api/models/catalog', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${plusSession.token}` },
    });
    assert.equal(plusCatalogRes.status, 200);
    const plusCatalogBody = (await plusCatalogRes.json()) as { models: unknown[] };
    assert.equal(plusCatalogBody.models.length, 0);
  });

  it('coalesces concurrent listMediaModels and getBillingSummary fetches without letting one caller abort its peer', async () => {
    let modelFetches = 0;
    let billingFetches = 0;
    const modelGate = Promise.withResolvers<void>();
    const billingGate = Promise.withResolvers<void>();

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test',
      linkUrl: 'https://link.example.test',
      internalToken: 'test-token',
      billingSyncEnabled: true,
      fetcher: async (url) => {
        const href = String(url);
        if (href.includes('/media/models')) {
          modelFetches++;
          await modelGate.promise;
          return new Response(
            JSON.stringify({
              models: [{ model: 'flux-2', kind: 'image', label: 'Flux 2', enabled: true }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (href.includes('/billing/')) {
          billingFetches++;
          await billingGate.promise;
          return new Response(
            JSON.stringify({ membershipTier: 'plus', balanceUsd: '12.50' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      },
    });

    const abortedModels = new AbortController();
    const abortedBilling = new AbortController();
    const baseCtx = { workspaceId: 'ws-coalesce', appUserId: 'usr-coalesce' };

    const pModelA = gateway.listMediaModels({ ...baseCtx, signal: abortedModels.signal });
    const pModelB = gateway.listMediaModels({ ...baseCtx });
    abortedModels.abort();
    await assert.rejects(pModelA, /Abort/);
    modelGate.resolve();
    const modelsB = await pModelB;
    assert.equal(modelFetches, 1, 'concurrent listMediaModels should share one upstream request');
    assert.equal(modelsB.length, 1);
    assert.equal(modelsB[0]?.modelId, 'flux-2');

    const pBillA = gateway.getBillingSummary({ ...baseCtx, signal: abortedBilling.signal });
    const pBillB = gateway.getBillingSummary({ ...baseCtx });
    abortedBilling.abort();
    const billA = await pBillA;
    assert.equal(billA.unavailable, true);
    billingGate.resolve();
    const billB = await pBillB;
    assert.equal(billingFetches, 1, 'concurrent getBillingSummary should share one upstream request');
    assert.equal(billB.plan, 'plus');
    assert.equal(billB.mediaEntitlement, 'included');
  });

  it('reads current AMR membership without retaining a stale Free or paid gateway snapshot (OPEND-6714)', async () => {
    const store = new Map<string, string>();
    let billingRequests = 0;
    let mode: 'unavailable' | 'free' | 'plus' | 'pro' = 'unavailable';

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test',
      linkUrl: 'https://link.example.test',
      internalToken: 'test-token',
      billingSyncEnabled: true,
      cache: {
        async get(key) { return store.get(key) ?? null; },
        async set(key, value) { store.set(key, value); },
        async del(key) { store.delete(key); },
      },
      fetcher: async () => {
        billingRequests++;
        if (mode === 'unavailable') {
          return new Response(JSON.stringify({ error: 'upstream_down' }), { status: 503 });
        }
        return Response.json({
          membershipTier: mode === 'free' ? null : mode,
          subscriptionEntitlementStatus: mode === 'free' ? null : 'active',
          totalAvailableCreditsUsd: '1.00',
        });
      },
    });

    const ctx = { workspaceId: 'ws-bill-cache', appUserId: 'usr-bill-cache' };
    const read = async (plan: string, entitlement: string, refresh = false) => {
      const summary = await gateway.getBillingSummary(ctx, { refresh });
      assert.deepEqual([summary.plan, summary.mediaEntitlement], [plan, entitlement]);
      return summary;
    };

    const first = await read('unknown', 'unknown');
    assert.equal(first.unavailable, true);
    assert.equal(billingRequests, 1);
    mode = 'free';
    await read('free', 'not-included');

    // An existing cache from the previous deployment must not mask the current subscription.
    store.set('om:gateway:billing:om:gateway:models:global:usr-bill-cache:/api/internal/billing/summary/usr-bill-cache',
      JSON.stringify({ plan: 'free', mediaEntitlement: 'not-included', hasBalance: true }));
    mode = 'plus';
    await read('plus', 'included');
    mode = 'pro';
    await read('pro', 'included');
    mode = 'free';
    await read('free', 'not-included');
    mode = 'pro';
    await read('pro', 'included', true);
    mode = 'unavailable';
    assert.equal((await read('unknown', 'unknown')).unavailable, true);
    assert.equal(billingRequests, 7);
  });

  it('keeps the paid tier until AMR paid coverage ends, including canceled and past_due subscriptions (OPEND-6571)', async () => {
    let body: Record<string, unknown> = {};
    const requestedUrls: string[] = [];
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test',
      linkUrl: 'https://link.example.test',
      internalToken: 'test-token',
      billingSyncEnabled: true,
      fetcher: async (url) => {
        requestedUrls.push(String(url));
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const userCtx = { workspaceId: 'ws-6571', appUserId: 'usr-6571' };
    const periodEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const summaryFor = async (next: Record<string, unknown>, ctx: Parameters<typeof gateway.getBillingSummary>[0] = userCtx) => {
      body = next;
      return gateway.getBillingSummary(ctx, { refresh: true });
    };

    // 1. Active subscription.
    const active = await summaryFor({
      membershipTier: 'plus',
      subscriptionEntitlementStatus: 'active',
      subscriptionCancelAtPeriodEnd: false,
      subscriptionCurrentPeriodEnd: periodEnd,
      totalAvailableCreditsUsd: '20.00',
    });
    assert.deepEqual([active.plan, active.mediaEntitlement], ['plus', 'included']);

    // 2. Auto-renew turned off: canceled but still inside the paid period.
    const canceled = await summaryFor({
      membershipTier: 'max',
      subscriptionEntitlementStatus: 'canceled',
      subscriptionCancelAtPeriodEnd: true,
      subscriptionCurrentPeriodEnd: periodEnd,
      totalAvailableCreditsUsd: '80.00',
    });
    assert.deepEqual([canceled.plan, canceled.mediaEntitlement], ['max', 'included']);

    // 3. Payment retry grace period.
    const pastDue = await summaryFor({
      membershipTier: 'pro',
      subscriptionEntitlementStatus: 'past_due',
      subscriptionCurrentPeriodEnd: periodEnd,
      totalAvailableCreditsUsd: '5.00',
    });
    assert.deepEqual([pastDue.plan, pastDue.mediaEntitlement], ['pro', 'included']);

    // 4. Paid coverage ended: AMR omits the tier and the entitlement status.
    const expired = await summaryFor({
      membershipTier: null,
      subscriptionEntitlementStatus: null,
      totalAvailableCreditsUsd: '0',
    });
    assert.deepEqual([expired.plan, expired.mediaEntitlement], ['free', 'not-included']);

    // An inactive entitlement never grants the tier it still carries.
    const inactive = await summaryFor({
      membershipTier: 'plus',
      subscriptionEntitlementStatus: 'inactive',
      totalAvailableCreditsUsd: '0',
    });
    assert.deepEqual([inactive.plan, inactive.mediaEntitlement], ['free', 'not-included']);

    // 5. Legacy Personal subscription not yet bound to a workspace (OPEND-6306),
    // read through the shared workspace snapshot path.
    const legacyUnbound = await summaryFor(
      {
        membershipTier: 'plus',
        subscriptionEntitlementStatus: 'canceled',
        subscriptionCancelAtPeriodEnd: true,
        subscriptionCurrentPeriodEnd: periodEnd,
        balanceUsd: '3.00',
      },
      { workspaceId: 'ws-6571-shared', externalWorkspaceId: 'amr-ws-6571' },
    );
    assert.deepEqual([legacyUnbound.plan, legacyUnbound.mediaEntitlement], ['plus', 'included']);
    assert.match(requestedUrls.at(-1) ?? '', /\/api\/v1\/workspaces\/amr-ws-6571\/billing\/snapshot$/);
    assert.ok(requestedUrls.slice(0, -1).every((url) => url.endsWith('/api/internal/billing/summary/usr-6571')));
  });
});

describe('NB3 Lite signup gift projection', () => {
  it('preserves scoped gift detail independently of the aggregate balance and redacts it from model status', async () => {
    const { buildGatewayStatus } = await import('../../src/services/model-gateway.ts');
    const { buildOpenDesignPreviewModels } = await import('../../shared/opendesign-preview-catalog.ts');
    const preview = buildOpenDesignPreviewModels().find(model => model.modelId === 'nano-banana-3-lite')!;
    const live = { ...preview, source: 'live' as const };
    const grant = {
      status: 'active', remainingUsd: '0.09', expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      allowedModels: ['nano-banana-3-lite'],
    };
    let signupGrant: unknown = grant;
    const ctx = { workspaceId: 'workspace', externalWorkspaceId: 'amr-workspace', appUserId: 'app-user' };
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test', linkUrl: 'https://link.example.test', internalToken: 'test-token',
      billingSyncEnabled: true,
      fetcher: async (_url, init) => {
        assert.equal(new Headers(init?.headers).get('x-vela-workspace-id'), 'amr-workspace');
        return Response.json({ membershipTier: 'free', totalAvailableCreditsUsd: '9.10', signupGrant });
      },
    });
    const billing = await gateway.getBillingSummary(ctx, { refresh: true });
    assert.equal(billing.mediaEntitlement, 'not-included');
    assert.equal(billing.balanceUsd, '9.10');
    assert.deepEqual(billing.signupGrant, grant);
    const status = buildGatewayStatus([live], {}, billing).providers[0]!;
    assert.equal(status.mediaEntitlement, 'not-included');
    assert.equal(status.signupGrantState, 'active');
    assert.equal(status.signupGrantCoversLite, true);
    assert.deepEqual(status.entitledModelIds, [live.id]);
    assert.ok(!JSON.stringify(status).includes('0.09'));
    assert.deepEqual(buildGatewayStatus([preview], {}, billing).providers[0]!.entitledModelIds, []);
    assert.deepEqual(buildGatewayStatus([], {}, billing).providers[0]!.entitledModelIds, []);

    for (const [value, state] of [
      [undefined, 'unknown'], [null, 'none'], [{ ...grant, remainingUsd: '0' }, 'exhausted'],
      [{ ...grant, expiresAt: '2020-01-01T00:00:00Z' }, 'expired'],
      [{ ...grant, remainingUsd: 'invalid' }, 'unknown'],
      [{ ...grant, allowedModels: ['another-model'] }, 'active'],
    ] as const) {
      signupGrant = value;
      const nextBilling = await gateway.getBillingSummary(ctx, { refresh: true });
      const nextStatus = buildGatewayStatus([live], {}, nextBilling).providers[0]!;
      assert.equal(nextStatus.signupGrantState, state);
      if (state === 'active') assert.equal(nextStatus.signupGrantCoversLite, false);
      assert.deepEqual(nextStatus.entitledModelIds, []);
    }
  });

  it('distinguishes balance, invalid parameters, tier denial, session and service credentials', async () => {
    const { normalizeGatewayErrorMessage } = await import('../../src/services/model-gateway.ts');
    assert.match(normalizeGatewayErrorMessage(undefined, 402), /balance is too low/);
    assert.match(normalizeGatewayErrorMessage(undefined, 400), /adjust parameters/);
    assert.match(normalizeGatewayErrorMessage('tier_model_not_entitled', 403), /plan does not include/);
    assert.match(normalizeGatewayErrorMessage('unauthenticated', 401), /Sign in again/);
    assert.match(normalizeGatewayErrorMessage(undefined, 403), /API key/);
    assert.match(normalizeGatewayErrorMessage(undefined, 429), /Wait for running tasks/);
  });
});

it('retains actionable upstream failure categories when NB3 task admission is rejected', async () => {
  for (const [httpStatus, errorBody, expectedCode, message] of [
    [402, {}, 'insufficient_balance', /balance is too low/],
    [400, { error: { code: 'unsupported_resolution' } }, 'unsupported_resolution', /adjust parameters/],
    [403, { error: { code: 'tier_model_not_entitled' } }, 'tier_model_not_entitled', /plan does not include/],
    [401, { error: { code: 'unauthenticated' } }, 'unauthenticated', /Sign in again/],
    [403, {}, 'forbidden_api_key', /API key/],
    [429, {}, 'rate_limited', /Wait for running tasks/],
  ] as const) {
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.test', linkUrl: 'https://link.example.test', internalToken: 'test-token',
      billingSyncEnabled: false, fetcher: async () => Response.json(errorBody, { status: httpStatus }),
    });
    await assert.rejects(gateway.submitTask({ workspaceId: 'workspace' }, {
      jobId: 'job', modality: 'image', mode: 'text-to-image', modelId: 'nano-banana-3-lite',
      prompt: 'A glass orchid', parameters: { size: '1K' }, inputs: [],
    }), (error: unknown) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, expectedCode);
      assert.equal(error.status, httpStatus);
      assert.match(error.message, message);
      return true;
    });
  }
});

it('keeps Go Lite access, rejects its flagship, and trusts a scoped live flagship during a billing outage', async () => {
  const { buildGatewayStatus } = await import('../../src/services/model-gateway.ts');
  const { isModelRunnableOnProvider } = await import('../../shared/gateway.ts');
  const { buildOpenDesignPreviewModels } = await import('../../shared/opendesign-preview-catalog.ts');
  const lite = { ...buildOpenDesignPreviewModels().find(model => model.modelId === 'nano-banana-3-lite')!, source: 'live' as const };
  const flagship = { ...lite, id: 'opendesign:nano-banana-3', modelId: 'nano-banana-3' };
  const go = buildGatewayStatus([flagship, lite], {}, { plan: 'go', mediaEntitlement: 'not-included' }).providers;
  assert.deepEqual(go[0]!.entitledModelIds, [lite.id]);
  assert.equal(isModelRunnableOnProvider(lite, go), true);
  assert.equal(isModelRunnableOnProvider(flagship, go), false);
  const unknown = buildGatewayStatus([flagship, lite], {}, { plan: 'unknown', mediaEntitlement: 'unknown', unavailable: true }).providers;
  assert.equal(isModelRunnableOnProvider(flagship, unknown), true);
  assert.equal(isModelRunnableOnProvider(lite, unknown), false);
  const publicStatus = buildGatewayStatus([flagship, lite], {}, null).providers;
  assert.equal(isModelRunnableOnProvider(flagship, publicStatus), false);
  assert.equal(isModelRunnableOnProvider(lite, publicStatus), false);
});
