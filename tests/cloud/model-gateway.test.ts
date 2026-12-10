import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import sharp from 'sharp';
import { mediaType } from '../../gateway/network.ts';
import {
  InMemoryAuthStore,
  SESSION_COOKIE_NAME,
  createAuthMiddleware,
  createBrowserSession,
  createPat,
  type AuthEnv,
} from '../../src/auth/index.ts';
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
    assert.ok(editCall?.body, 'expected POST /images/edits request');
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

  it('hydrates image model profiles for Seedream 5.5, Seedream 5.0 Flash, GPT Image 2.6 Flare, and Sunburst across generate, edit, cutout, and relight (OPEND-6733)', async () => {
    const multiRatioCatalog = [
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
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '1:1', resolution: '2K' },
                { aspect_ratio: '16:9', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '2K' },
                { aspect_ratio: '9:16', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '2K' },
                { aspect_ratio: '4:3', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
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
                { aspect_ratio: '1:1', resolution: '2K' },
                { aspect_ratio: '16:9', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '2K' },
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
        model: 'gpt-image-2.6-flare',
        label: 'GPT Image 2.6 Flare',
        kind: 'image',
        enabled: true,
        capabilities: {
          edits: true,
          max_input_images: 16,
          quality: { values: ['low', 'medium', 'high'], default: 'low' },
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '1K' },
                { aspect_ratio: '9:16', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '4:3', resolution: '1K' },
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
          quality: { values: ['low', 'medium', 'high'], default: 'low' },
          profiles: {
            generations: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
            edits: {
              profiles: [
                { aspect_ratio: '1:1', resolution: '1K' },
                { aspect_ratio: '16:9', resolution: '1K' },
              ],
              default: { aspect_ratio: '1:1', resolution: '1K' },
            },
          },
        },
      },
    ];

    const store = new Map<string, string>();
    const cache = {
      async get(key: string) {
        return store.get(key) ?? null;
      },
      async set(key: string, value: string) {
        store.set(key, value);
      },
      async del(key: string) {
        store.delete(key);
      },
    };

    const requests: Array<{ url: string; method: string; headers: Record<string, string>; body?: Record<string, unknown> }> = [];
    let catalogFetches = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      retryBaseDelayMs: 1,
      fetcher: async (input, init = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        requests.push({ url, method, headers, body });

        if (url.endsWith('/api/v1/media/models?include_audio=true')) {
          catalogFetches += 1;
          return Response.json({ models: multiRatioCatalog });
        }
        if (url.endsWith('/api/v1/media/images/generations') || url.endsWith('/api/v1/media/images/edits')) {
          return Response.json({ task_id: `task_${requests.length}` }, { status: 202 });
        }
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ws-img-6733',
      externalUserId: 'ext-user-6733',
      appUserId: 'app-user-6733',
      amrWorkspaceMemberId: 'mem-6733',
      amrWorkspaceRole: 'owner' as const,
      amrWorkspaceLifecycleState: 'active',
    };

    // 1. Text-to-image across all 4 models without passing input.model
    const t2iCases = [
      {
        modelId: 'seedream-5.5',
        parameters: { aspect_ratio: '1:1', resolution: '1K' },
        expectedOutput: { aspect_ratio: '1:1', resolution: '1K' },
      },
      {
        modelId: 'seedream-5.0-flash',
        parameters: { aspect_ratio: '1:1', resolution: '2K' },
        expectedOutput: { aspect_ratio: '1:1', resolution: '2K' },
      },
      {
        // Single-sided aspect_ratio auto-completes default resolution from hydrated profiles
        modelId: 'gpt-image-2.6-flare',
        parameters: { aspect_ratio: '1:1', quality: 'medium' },
        expectedOutput: { aspect_ratio: '1:1', resolution: '1K' },
      },
      {
        modelId: 'gpt-image-2.6-sunburst',
        parameters: { aspect_ratio: '16:9', resolution: '1K', quality: 'high' },
        expectedOutput: { aspect_ratio: '16:9', resolution: '1K' },
      },
    ];

    for (const [idx, tc] of t2iCases.entries()) {
      const submitted = await gateway.submitTask(ctx, {
        jobId: `job-t2i-${idx}`,
        modality: 'image',
        mode: 'text-to-image',
        modelId: tc.modelId,
        prompt: 'A red ceramic mug on a plain white background',
        parameters: tc.parameters,
        inputs: [],
      });
      assert.ok(submitted.remoteTaskId.startsWith('task_'));
      const last = requests.at(-1)!;
      assert.equal(last.url, 'https://amr-api.open-design.ai/api/v1/media/images/generations');
      assert.equal(last.body?.model, tc.modelId);
      assert.deepEqual(last.body?.output, tc.expectedOutput);
      assert.equal(last.body?.aspect_ratio, undefined);
      assert.equal(last.body?.resolution, undefined);
    }

    // Catalog was fetched once and reused via workspace/actor-scoped cache
    assert.equal(catalogFetches, 1);
    assert.equal(requests[0].headers['x-workspace-team-id'], 'ws-img-6733');
    assert.equal(requests[0].headers['x-workspace-member-id'], 'mem-6733');
    assert.equal(requests[0].headers['x-opendesign-user-id'], 'ext-user-6733');

    // 2. Reference-image edit (Seedream 5.5 + Seedream 5.0 Flash), cutout (Sunburst), and relight (Seedream 5.5 + Flare)
    const editCases = [
      {
        name: 'edit-seedream-5.5',
        modelId: 'seedream-5.5',
        prompt: 'Turn the red mug into matte cobalt blue',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        expectedOutput: { aspect_ratio: '16:9', resolution: '2K' },
      },
      {
        name: 'edit-seedream-5.0-flash',
        modelId: 'seedream-5.0-flash',
        prompt: 'Add steam rising from the mug',
        parameters: { aspect_ratio: '1:1', resolution: '2K' },
        expectedOutput: { aspect_ratio: '1:1', resolution: '2K' },
      },
      {
        name: 'cutout-sunburst',
        modelId: 'gpt-image-2.6-sunburst',
        prompt: 'Remove the entire background and isolate only the main subject cleanly on a transparent background.',
        parameters: { background: 'transparent', quality: 'medium', aspect_ratio: '1:1', resolution: '1K' },
        expectedOutput: { aspect_ratio: '1:1', resolution: '1K' },
        expectedBackground: 'transparent',
      },
      {
        name: 'relight-seedream-5.5',
        modelId: 'seedream-5.5',
        prompt: 'Relight this image with golden-hour sunlight from the left side.',
        parameters: { aspect_ratio: '4:3', resolution: '1K' },
        expectedOutput: { aspect_ratio: '4:3', resolution: '1K' },
      },
      {
        name: 'relight-flare',
        modelId: 'gpt-image-2.6-flare',
        prompt: 'Relight this image with cool studio key light.',
        parameters: { aspect_ratio: '4:3', resolution: '1K', quality: 'medium' },
        expectedOutput: { aspect_ratio: '4:3', resolution: '1K' },
      },
    ];

    for (const tc of editCases) {
      await gateway.submitTask(ctx, {
        jobId: `job-${tc.name}`,
        modality: 'image',
        mode: 'text-to-image',
        modelId: tc.modelId,
        prompt: tc.prompt,
        parameters: tc.parameters,
        inputs: [{ remoteAssetId: 'od_ref_mug' }],
      });
      const last = requests.at(-1)!;
      assert.equal(last.url, 'https://amr-api.open-design.ai/api/v1/media/images/edits');
      assert.equal(last.body?.model, tc.modelId);
      assert.deepEqual(last.body?.images, ['od_ref_mug']);
      assert.deepEqual(last.body?.output, tc.expectedOutput);
      if (tc.expectedBackground) {
        assert.equal(last.body?.background, tc.expectedBackground);
      }
    }

    // 3. Invalid aspect_ratio / resolution combinations fail validation BEFORE any submit POST
    const postsBeforeInvalid = requests.filter((r) => r.method === 'POST').length;

    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'mug',
          parameters: { aspect_ratio: '21:9', resolution: '1K' },
          inputs: [],
        }),
      /Aspect ratio 21:9 is not available/i,
    );

    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-res',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'mug',
          parameters: { aspect_ratio: '1:1', resolution: '4K' },
          inputs: [],
        }),
      /Resolution 4K is not available/i,
    );

    // 9:16 only allows 1K on seedream-5.5 generations (2K is valid for 1:1/16:9, not 9:16)
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-pair',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'mug',
          parameters: { aspect_ratio: '9:16', resolution: '2K' },
          inputs: [],
        }),
      /Resolution 2K is not available for aspect ratio 9:16/i,
    );

    // Generation-only profile (9:16 / 1K) is rejected on edit when edits profile excludes 9:16
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-edit-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'relight mug',
          parameters: { aspect_ratio: '9:16', resolution: '1K' },
          inputs: [{ remoteAssetId: 'od_ref_mug' }],
        }),
      /Aspect ratio 9:16 is not available/i,
    );

    const postsAfterInvalid = requests.filter((r) => r.method === 'POST').length;
    assert.equal(postsAfterInvalid, postsBeforeInvalid, 'invalid parameters must fail before posting to AMR');
  });

  it('handles catalog miss -> single refresh -> hit, persistent miss -> model_unavailable, modality mismatch, and transient fetch failure -> retryable error (OPEND-6733)', async () => {
    const store = new Map<string, string>();
    const cache = {
      async get(key: string) {
        return store.get(key) ?? null;
      },
      async set(key: string, value: string) {
        store.set(key, value);
      },
      async del(key: string) {
        store.delete(key);
      },
    };

    const seedreamEntry = {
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
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '16:9', resolution: '2K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
        },
      },
    };

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ws-refresh-6733',
      appUserId: 'user-refresh-6733',
    };

    // 1. Stale cache miss -> single refresh -> hit
    let mode: 'stale_then_hit' | 'always_missing' | 'wrong_modality' | 'http_503' | 'network_err' = 'stale_then_hit';
    let catalogFetches = 0;
    let submitPosts = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      retryBaseDelayMs: 1,
      fetcher: async (input, init = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.endsWith('/api/v1/media/models?include_audio=true')) {
          catalogFetches += 1;
          if (mode === 'http_503') {
            return Response.json({ error: { code: 'service_unavailable' } }, { status: 503 });
          }
          if (mode === 'network_err') {
            throw new TypeError('fetch failed');
          }
          if (mode === 'always_missing') {
            return Response.json({ models: [{ model: 'other-image', kind: 'image', enabled: true }] });
          }
          if (mode === 'wrong_modality') {
            return Response.json({
              models: [
                { model: 'seedream-5.5', kind: 'video', enabled: true },
                { model: 'seedream-5.5-pro', kind: 'image', enabled: true },
              ],
            });
          }
          return Response.json({ models: [seedreamEntry] });
        }
        if (method === 'POST' && url.includes('/api/v1/media/images/')) {
          submitPosts += 1;
          return Response.json({ task_id: `task_refresh_${submitPosts}` }, { status: 202 });
        }
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
      },
    });

    // Seed stale cache with a different model so the initial cached read misses seedream-5.5
    await cache.set(
      'om:gateway:models:ws-refresh-6733:user-refresh-6733',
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

    const hitAfterRefresh = await gateway.submitTask(ctx, {
      jobId: 'job-refresh-hit',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'Studio mug',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(hitAfterRefresh.remoteTaskId, 'task_refresh_1');
    assert.equal(catalogFetches, 1, 'stale cache miss must trigger exactly one live refresh');
    assert.equal(submitPosts, 1);

    // 2. Still missing after single refresh -> explicit non-retryable model_unavailable error
    mode = 'always_missing';
    catalogFetches = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-missing-model',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'retired-image-model',
          prompt: 'Studio mug',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'model_unavailable' &&
        err.status === 400 &&
        err.retryable === false,
    );
    assert.equal(catalogFetches, 1, 'cache miss for missing model must refresh at most once');
    assert.equal(submitPosts, 1, 'missing model must not POST to AMR');

    // 3. Exact modelId + modality match rejects video same-ID and prefix-similar image models
    mode = 'wrong_modality';
    store.clear();
    catalogFetches = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-wrong-modality',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Studio mug',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) => err instanceof GatewayError && err.code === 'model_unavailable' && err.retryable === false,
    );
    assert.equal(catalogFetches, 2, 'uncached miss fetches once then refreshes once');
    assert.equal(submitPosts, 1);

    // 4. Transient HTTP 503 during catalog hydration -> retryable GatewayError
    mode = 'http_503';
    store.clear();
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-503',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Studio mug',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) => err instanceof GatewayError && err.status === 503 && err.retryable === true,
    );
    assert.equal(submitPosts, 1);

    // 5. Transient network error on refresh after cache miss -> retryable GatewayError
    mode = 'network_err';
    await cache.set(
      'om:gateway:models:ws-refresh-6733:user-refresh-6733',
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
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-net-err',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'Studio mug',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'provider_error' &&
        err.status === 503 &&
        err.retryable === true,
    );
    assert.equal(submitPosts, 1);

    // 6. Caller abort during catalog hydration propagates abort directly (not wrapped as retryable provider_error)
    const abortController = new AbortController();
    abortController.abort(new Error('COMMAND_CANCELLED'));
    store.clear();
    await assert.rejects(
      () =>
        gateway.submitTask(
          { ...ctx, signal: abortController.signal },
          {
            jobId: 'job-aborted',
            modality: 'image',
            mode: 'text-to-image',
            modelId: 'seedream-5.5',
            prompt: 'Studio mug',
            parameters: { aspect_ratio: '1:1', resolution: '1K' },
            inputs: [],
          },
        ),
      (err: unknown) => !(err instanceof GatewayError) && err instanceof Error && err.message === 'COMMAND_CANCELLED',
    );
    assert.equal(submitPosts, 1);
  });

  it('retries Node HTTPS AbortError caused by TimeoutError on catalog GET and submits paid generation POST once, while never retrying manual aborts (OPEND-6733)', async () => {
    const makeHttpsTimeoutAbortError = () =>
      Object.assign(
        new Error('The operation was aborted', {
          cause: new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        }),
        { name: 'AbortError', code: 'ABORT_ERR' },
      );

    let catalogAttempts = 0;
    let generationPosts = 0;
    let firstAttemptMode: 'https_timeout' | 'manual_abort' = 'https_timeout';

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      retryBaseDelayMs: 1,
      fetcher: async (input, init = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.endsWith('/api/v1/media/models?include_audio=true')) {
          catalogAttempts += 1;
          if (catalogAttempts === 1) {
            if (firstAttemptMode === 'https_timeout') {
              throw makeHttpsTimeoutAbortError();
            }
            throw Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
              code: 'ABORT_ERR',
            });
          }
          return Response.json({
            models: [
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
                        { aspect_ratio: '1:1', resolution: '1K' },
                        { aspect_ratio: '16:9', resolution: '2K' },
                      ],
                      default: { aspect_ratio: '1:1', resolution: '1K' },
                    },
                  },
                },
              },
            ],
          });
        }
        if (method === 'POST' && url.endsWith('/api/v1/media/images/generations')) {
          generationPosts += 1;
          const payload = JSON.parse(String(init.body)) as { output?: { aspect_ratio: string; resolution: string } };
          assert.deepEqual(payload.output, { aspect_ratio: '1:1', resolution: '1K' });
          return Response.json({ task_id: 'task_after_timeout_retry' }, { status: 202 });
        }
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ws-timeout-retry',
      appUserId: 'usr-timeout-retry',
    };

    // 1. First catalog GET hits Node HTTPS AbortSignal.timeout (ABORT_ERR + cause TimeoutError),
    //    second GET succeeds, and generation POST is sent exactly once.
    const submitted = await gateway.submitTask(ctx, {
      jobId: 'job-https-timeout-retry',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'A red ceramic mug on a plain white background',
      parameters: { aspect_ratio: '1:1', resolution: '1K' },
      inputs: [],
    });
    assert.equal(submitted.remoteTaskId, 'task_after_timeout_retry');
    assert.equal(catalogAttempts, 2, 'first HTTPS timeout must be retried once');
    assert.equal(generationPosts, 1, 'paid generation POST must be sent exactly once');

    // 2. Manual AbortError without TimeoutError cause must NOT be retried.
    firstAttemptMode = 'manual_abort';
    catalogAttempts = 0;
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-manual-abort',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'A red ceramic mug',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) => err instanceof GatewayError && err.code === 'provider_error',
    );
    assert.equal(catalogAttempts, 1, 'non-timeout AbortError must not trigger read retries');
    assert.equal(generationPosts, 1);

    // 3. Explicit caller AbortController cancellation during refresh must NOT retry even if reason is TimeoutError.
    firstAttemptMode = 'https_timeout';
    catalogAttempts = 0;
    const callerAbort = new AbortController();
    const abortGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      retryBaseDelayMs: 1,
      fetcher: async () => {
        catalogAttempts += 1;
        callerAbort.abort(new DOMException('Caller aborted', 'TimeoutError'));
        throw makeHttpsTimeoutAbortError();
      },
    });
    await assert.rejects(
      () => abortGateway.listMediaModels({ ...ctx, signal: callerAbort.signal }, { refresh: true }),
      (err: unknown) => (err as { code?: string })?.code === 'ABORT_ERR',
    );
    assert.equal(catalogAttempts, 1, 'aborted caller signal must stop retries immediately');
  });

  it('preserves fixed-size validation for real fixed-size models that publish no multi-ratio profiles (OPEND-6733)', async () => {
    const submittedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      retryBaseDelayMs: 1,
      fetcher: async (input, init = {}) => {
        const url = String(input);
        if (url.endsWith('/api/v1/media/models?include_audio=true')) {
          return Response.json({
            models: [
              {
                model: 'seedream-5.5',
                label: 'Seedream 5.5',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 10, sizes: ['1K', '2K'] },
              },
              {
                model: 'gpt-image-2.6-sunburst',
                label: 'GPT Image 2.6 Sunburst',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 16, quality: ['low', 'medium', 'high'] },
              },
            ],
          });
        }
        submittedBodies.push({
          url,
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        });
        return Response.json({ task_id: `task_fixed_${submittedBodies.length}` }, { status: 202 });
      },
    });

    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ws-fixed', appUserId: 'usr-fixed' };

    // Real fixed-size seedream-5.5 still rejects aspect_ratio/resolution and accepts size
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-fixed-sd-bad',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'mug',
          parameters: { aspect_ratio: '16:9', resolution: '1K' },
          inputs: [],
        }),
      /does not support aspect_ratio, resolution\. Supported parameters: size \(1K\|2K\)/,
    );
    assert.equal(submittedBodies.length, 0);

    await gateway.submitTask(ctx, {
      jobId: 'job-fixed-sd-ok',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'mug',
      parameters: { size: '2K' },
      inputs: [],
    });
    assert.equal(submittedBodies.length, 1);
    assert.equal(submittedBodies[0].url, 'https://amr-api.open-design.ai/api/v1/media/images/generations');
    assert.equal(submittedBodies[0].body.size, '2K');
    assert.equal(submittedBodies[0].body.output, undefined);

    // Real fixed-size gpt-image-2.6-sunburst still rejects aspect_ratio/resolution and accepts quality + transparent background
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-fixed-gpt-bad',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'gpt-image-2.6-sunburst',
          prompt: 'cutout',
          parameters: { aspect_ratio: '1:1', resolution: '1K' },
          inputs: [{ remoteAssetId: 'ref_1' }],
        }),
      /does not support aspect_ratio, resolution\. Supported parameters: quality/,
    );
    assert.equal(submittedBodies.length, 1);

    await gateway.submitTask(ctx, {
      jobId: 'job-fixed-gpt-ok',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'gpt-image-2.6-sunburst',
      prompt: 'cutout',
      parameters: { quality: 'medium', background: 'transparent' },
      inputs: [{ remoteAssetId: 'ref_1' }],
    });
    assert.equal(submittedBodies.length, 2);
    assert.equal(submittedBodies[1].url, 'https://amr-api.open-design.ai/api/v1/media/images/edits');
    assert.equal(submittedBodies[1].body.background, 'transparent');
    assert.equal(submittedBodies[1].body.quality, 'medium');
    assert.equal(submittedBodies[1].body.output, undefined);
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
