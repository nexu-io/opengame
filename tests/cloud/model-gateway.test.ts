import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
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

describe('OpenDesignModelGateway Image Model Metadata Hydration (OPEND-6733)', () => {
  const MULTI_RATIO_CATALOG_MODELS = [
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
              { aspect_ratio: '16:9', resolution: '2K' },
              { aspect_ratio: '21:9', resolution: '2K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '2K' },
          },
          edits: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '2K' },
              { aspect_ratio: '16:9', resolution: '2K' },
            ],
            default: { aspect_ratio: '16:9', resolution: '2K' },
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
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '4:3', resolution: '1.5K' },
              { aspect_ratio: '16:9', resolution: '2K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
          edits: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '4:3', resolution: '1.5K' },
            ],
            default: { aspect_ratio: '4:3', resolution: '1.5K' },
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
              { aspect_ratio: '3:2', resolution: '1K' },
              { aspect_ratio: '2:3', resolution: '1K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
          edits: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '3:2', resolution: '1K' },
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
              { aspect_ratio: '3:2', resolution: '1K' },
              { aspect_ratio: '2:3', resolution: '1K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
          edits: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '3:2', resolution: '1K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
        },
      },
    },
  ] as const;

  function createMemoryCatalogCache() {
    const store = new Map<string, string>();
    return {
      store,
      cache: {
        async get(key: string) {
          return store.get(key) ?? null;
        },
        async set(key: string, value: string) {
          store.set(key, value);
        },
        async del(key: string) {
          store.delete(key);
        },
      },
    };
  }

  it('hydrates all four multi-ratio image models for generation, edit, background removal, and relighting when input.model is omitted', async () => {
    const { cache } = createMemoryCatalogCache();
    let catalogFetches = 0;
    const submitted: Array<{ path: string; body: Record<string, unknown>; idempotencyKey: string | null }> = [];

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      fetcher: async (input, init = {}) => {
        const url = new URL(String(input));
        const headers = new Headers(init.headers);
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          assert.equal(headers.get('x-workspace-team-id'), 'amr-ws-img');
          assert.equal(headers.get('x-workspace-member-id'), 'amr-mem-img');
          return Response.json({ models: MULTI_RATIO_CATALOG_MODELS });
        }
        if (url.pathname === '/api/v1/media/images/generations' || url.pathname === '/api/v1/media/images/edits') {
          submitted.push({
            path: url.pathname,
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            idempotencyKey: headers.get('idempotency-key'),
          });
          return Response.json({ task_id: `img_task_${submitted.length}` }, { status: 202 });
        }
        return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'amr-ws-img',
      appUserId: 'amr-user-img',
      amrWorkspaceMemberId: 'amr-mem-img',
      amrWorkspaceRole: 'owner' as const,
      amrWorkspaceLifecycleState: 'active',
    };

    const cases: Array<{
      label: string;
      modelId: string;
      prompt: string;
      parameters: Record<string, unknown>;
      inputs: Array<{ remoteAssetId: string }>;
      expectedPath: string;
      expectedOutput: { aspect_ratio: string; resolution: string };
      expectedExtra?: Record<string, unknown>;
    }> = [
      {
        label: 'seedream-5.5 generation',
        modelId: 'seedream-5.5',
        prompt: 'studio ceramic vase',
        parameters: { aspect_ratio: '21:9', resolution: '2K' },
        inputs: [],
        expectedPath: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '21:9', resolution: '2K' },
      },
      {
        label: 'seedream-5.5 relight edit',
        modelId: 'seedream-5.5',
        prompt: 'Relight this image with warm golden hour lighting',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        inputs: [{ remoteAssetId: 'ref_relight_1' }],
        expectedPath: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '16:9', resolution: '2K' },
      },
      {
        label: 'seedream-5.0-flash generation',
        modelId: 'seedream-5.0-flash',
        prompt: 'isometric game tile',
        parameters: { aspect_ratio: '4:3', resolution: '1.5K' },
        inputs: [],
        expectedPath: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '4:3', resolution: '1.5K' },
      },
      {
        label: 'seedream-5.0-flash edit',
        modelId: 'seedream-5.0-flash',
        prompt: 'turn daytime scene into dusk',
        parameters: { aspect_ratio: '4:3', resolution: '1.5K' },
        inputs: [{ remoteAssetId: 'ref_edit_2' }],
        expectedPath: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '4:3', resolution: '1.5K' },
      },
      {
        label: 'gpt-image-2.6-flare generation',
        modelId: 'gpt-image-2.6-flare',
        prompt: 'minimal editorial poster',
        parameters: { aspect_ratio: '3:2', resolution: '1K', quality: 'high' },
        inputs: [],
        expectedPath: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '3:2', resolution: '1K' },
        expectedExtra: { quality: 'high' },
      },
      {
        label: 'gpt-image-2.6-flare edit',
        modelId: 'gpt-image-2.6-flare',
        prompt: 'add soft rim lighting',
        parameters: { aspect_ratio: '3:2', resolution: '1K', quality: 'medium' },
        inputs: [{ remoteAssetId: 'ref_flare_3' }],
        expectedPath: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '3:2', resolution: '1K' },
        expectedExtra: { quality: 'medium' },
      },
      {
        label: 'gpt-image-2.6-sunburst generation',
        modelId: 'gpt-image-2.6-sunburst',
        prompt: 'botanical illustration',
        parameters: { aspect_ratio: '2:3', resolution: '1K', quality: 'high' },
        inputs: [],
        expectedPath: '/api/v1/media/images/generations',
        expectedOutput: { aspect_ratio: '2:3', resolution: '1K' },
        expectedExtra: { quality: 'high' },
      },
      {
        label: 'gpt-image-2.6-sunburst background removal edit',
        modelId: 'gpt-image-2.6-sunburst',
        prompt: 'Remove the entire background and isolate only the main subject cleanly on a transparent background.',
        parameters: { aspect_ratio: '1:1', resolution: '1K', quality: 'medium', background: 'transparent' },
        inputs: [{ remoteAssetId: 'ref_bg_4' }],
        expectedPath: '/api/v1/media/images/edits',
        expectedOutput: { aspect_ratio: '1:1', resolution: '1K' },
        expectedExtra: { quality: 'medium', background: 'transparent' },
      },
    ];

    for (const [idx, tc] of cases.entries()) {
      const jobId = `job-hydrate-${idx + 1}`;
      const res = await gateway.submitTask(
        { ...ctx, idempotencyKey: jobId },
        {
          jobId,
          modality: 'image',
          mode: 'text-to-image',
          modelId: tc.modelId,
          prompt: tc.prompt,
          parameters: tc.parameters,
          inputs: tc.inputs,
        },
      );
      assert.equal(res.remoteTaskId, `img_task_${idx + 1}`, tc.label);
      const call = submitted[idx];
      assert.equal(call.path, tc.expectedPath, tc.label);
      assert.equal(call.idempotencyKey, jobId, tc.label);
      assert.equal(call.body.model, tc.modelId, tc.label);
      assert.deepEqual(call.body.output, tc.expectedOutput, tc.label);
      assert.equal(call.body.aspect_ratio, undefined, `${tc.label} must map aspect_ratio into output`);
      assert.equal(call.body.resolution, undefined, `${tc.label} must map resolution into output`);
      if (tc.inputs.length > 0) {
        assert.deepEqual(call.body.images, tc.inputs.map((i) => i.remoteAssetId), tc.label);
      }
      for (const [k, v] of Object.entries(tc.expectedExtra ?? {})) {
        assert.equal(call.body[k], v, `${tc.label}: ${k}`);
      }
    }

    assert.equal(catalogFetches, 1, 'cached catalog should be reused across subsequent submissions');
  });

  it('rejects invalid aspect_ratio/resolution pairs and operation-specific edit mismatches before calling upstream submit', async () => {
    const { cache } = createMemoryCatalogCache();
    let submitAttempts = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          return Response.json({ models: MULTI_RATIO_CATALOG_MODELS });
        }
        submitAttempts += 1;
        return Response.json({ task_id: 'should_not_submit' }, { status: 202 });
      },
    });
    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ws-invalid', appUserId: 'usr-invalid' };

    // 1. Mismatched (aspect_ratio, resolution) pair for seedream-5.5 generation (16:9 only supports 2K, not 1K)
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-pair',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'bad pair',
          parameters: { aspect_ratio: '16:9', resolution: '1K' },
          inputs: [],
        }),
      /Resolution 1K is not available for aspect ratio 16:9/,
    );

    // 2. Generation-only ratio (21:9) rejected on image edit where profiles.edits only permits 1:1 and 16:9
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-bad-edit-ratio',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'bad edit ratio',
          parameters: { aspect_ratio: '21:9', resolution: '2K' },
          inputs: [{ remoteAssetId: 'ref_1' }],
        }),
      /Aspect ratio 21:9 is not available for this model/,
    );

    assert.equal(submitAttempts, 0, 'invalid parameters must fail before upstream submit');
  });

  it('refreshes the catalog once on cache miss and hits on the refreshed model', async () => {
    const { store, cache } = createMemoryCatalogCache();
    let catalogFetches = 0;
    let submitCalls = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          return Response.json({ models: MULTI_RATIO_CATALOG_MODELS });
        }
        submitCalls += 1;
        return Response.json({ task_id: `refreshed_task_${submitCalls}` }, { status: 202 });
      },
    });

    const ctx = {
      workspaceId: randomUUID(),
      externalWorkspaceId: 'ws-cache-miss',
      appUserId: 'usr-cache-miss',
    };
    // Seed stale cache without seedream-5.5
    store.set(
      'om:gateway:models:ws-cache-miss:usr-cache-miss',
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

    const first = await gateway.submitTask(ctx, {
      jobId: 'job-miss-1',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'fresh model',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(first.remoteTaskId, 'refreshed_task_1');
    assert.equal(catalogFetches, 1, 'cache miss must trigger exactly one catalog refresh');

    // Subsequent submit uses refreshed cache without another catalog request
    const second = await gateway.submitTask(ctx, {
      jobId: 'job-miss-2',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'cached model',
      parameters: { aspect_ratio: '16:9', resolution: '2K' },
      inputs: [],
    });
    assert.equal(second.remoteTaskId, 'refreshed_task_2');
    assert.equal(catalogFetches, 1, 'refreshed catalog should satisfy subsequent submissions from cache');
  });

  it('returns a retryable GatewayError on transient catalog lookup failures (HTTP 503, 429, and network errors)', async () => {
    let submitCalls = 0;
    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ws-transient', appUserId: 'usr-transient' };

    const makeTransientGateway = (failCatalog: () => Promise<Response>) =>
      new OpenDesignModelGateway({
        apiUrl: 'https://amr-api.open-design.ai',
        linkUrl: 'https://amr-link.open-design.ai',
        internalToken: 'test-token',
        retryBaseDelayMs: 1,
        fetcher: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === '/api/v1/media/models') {
            return failCatalog();
          }
          submitCalls += 1;
          return Response.json({ task_id: 'never' }, { status: 202 });
        },
      });

    // 1. Upstream 503
    const gw503 = makeTransientGateway(async () => new Response('upstream unavailable', { status: 503 }));
    await assert.rejects(
      () =>
        gw503.submitTask(ctx, {
          jobId: 'job-503',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'hello',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'provider_error' &&
        err.status === 503 &&
        err.retryable === true,
    );

    // 2. Upstream 429
    const gw429 = makeTransientGateway(async () => new Response(JSON.stringify({ error: { code: 'rate_limited' } }), { status: 429 }));
    await assert.rejects(
      () =>
        gw429.submitTask(ctx, {
          jobId: 'job-429',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'hello',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'rate_limited' &&
        err.status === 429 &&
        err.retryable === true,
    );

    // 3. Transient network error
    const gwNet = makeTransientGateway(async () => {
      throw new TypeError('fetch failed');
    });
    await assert.rejects(
      () =>
        gwNet.submitTask(ctx, {
          jobId: 'job-net',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'hello',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'provider_error' &&
        err.retryable === true,
    );

    // 4. Stale cache miss -> transient refresh failure must still return retryable error (never model_unavailable)
    const { store: staleStore, cache: staleCache } = createMemoryCatalogCache();
    staleStore.set(
      'om:gateway:models:ws-transient:usr-transient',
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
    const gwRefreshFail = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache: staleCache,
      retryBaseDelayMs: 1,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          return new Response('upstream unavailable', { status: 503 });
        }
        submitCalls += 1;
        return Response.json({ task_id: 'never' }, { status: 202 });
      },
    });
    await assert.rejects(
      () =>
        gwRefreshFail.submitTask(ctx, {
          jobId: 'job-refresh-503',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'hello',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'provider_error' &&
        err.status === 503 &&
        err.retryable === true,
    );

    assert.equal(submitCalls, 0, 'transient catalog errors must not submit upstream tasks');
  });

  it('returns a distinct non-retryable model_unavailable error when an image model is still missing after refresh (including wrong modality)', async () => {
    const { store, cache } = createMemoryCatalogCache();
    let catalogFetches = 0;
    let submitCalls = 0;

    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      cache,
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          return Response.json({
            models: [
              // Same modelId exists only as video modality — must NOT match image submission
              { model: 'retired-image-model', kind: 'video', enabled: true, capabilities: { durations: [5] } },
              MULTI_RATIO_CATALOG_MODELS[0],
            ],
          });
        }
        submitCalls += 1;
        return Response.json({ task_id: 'never' }, { status: 202 });
      },
    });

    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ws-missing', appUserId: 'usr-missing' };
    store.set(
      'om:gateway:models:ws-missing:usr-missing',
      JSON.stringify([
        {
          id: 'opendesign:seedream-5.5',
          provider: 'opendesign',
          modelId: 'seedream-5.5',
          label: 'Seedream 5.5',
          modality: 'image',
          mode: 'text-to-image',
          source: 'live',
        },
      ]),
    );

    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-missing-1',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'retired-image-model',
          prompt: 'missing model',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError &&
        err.code === 'model_unavailable' &&
        err.status === 400 &&
        err.retryable === false &&
        !/does not support/i.test(err.message),
    );
    assert.equal(catalogFetches, 1, 'should refresh catalog once before declaring model unavailable');
    assert.equal(submitCalls, 0);

    // Uncached / cold lookup that already fetched live must NOT perform a duplicate refresh.
    const uncachedGateway = new OpenDesignModelGateway({
      apiUrl: 'https://amr-api.open-design.ai',
      linkUrl: 'https://amr-link.open-design.ai',
      internalToken: 'test-token',
      fetcher: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/v1/media/models') {
          catalogFetches += 1;
          return Response.json({ models: [MULTI_RATIO_CATALOG_MODELS[0]] });
        }
        submitCalls += 1;
        return Response.json({ task_id: 'never' }, { status: 202 });
      },
    });
    catalogFetches = 0;
    await assert.rejects(
      () =>
        uncachedGateway.submitTask(ctx, {
          jobId: 'job-missing-2',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'nonexistent-model',
          prompt: 'missing',
          parameters: {},
          inputs: [],
        }),
      (err: unknown) =>
        err instanceof GatewayError && err.code === 'model_unavailable' && err.retryable === false,
    );
    assert.equal(catalogFetches, 1, 'cold live lookup should not repeat an identical catalog fetch');
    assert.equal(submitCalls, 0);
  });

  it('preserves fixed-shape validation for models whose catalog entry does not publish multi-ratio profiles', async () => {
    const submitted: Array<Record<string, unknown>> = [];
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
                model: 'seedream-5.5',
                label: 'Seedream 5.5 Fixed',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 10, sizes: ['1K', '2K'] },
              },
              {
                model: 'gpt-image-2.6-sunburst',
                label: 'GPT Image 2.6 Sunburst Fixed',
                kind: 'image',
                enabled: true,
                capabilities: { edits: true, max_input_images: 16, quality: { values: ['low', 'medium', 'high'], default: 'low' } },
              },
            ],
          });
        }
        submitted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Response.json({ task_id: `fixed_task_${submitted.length}` }, { status: 202 });
      },
    });

    const ctx = { workspaceId: randomUUID(), externalWorkspaceId: 'ws-fixed', appUserId: 'usr-fixed' };

    // Fixed-shape seedream-5.5 still rejects aspect_ratio/resolution
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-fixed-bad-seedream',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'fixed shape',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        }),
      (err: unknown) =>
        !(err instanceof GatewayError) &&
        err instanceof Error &&
        /does not support aspect_ratio, resolution/i.test(err.message),
    );

    // Fixed-shape gpt-image-2.6-sunburst still rejects aspect_ratio/resolution
    await assert.rejects(
      () =>
        gateway.submitTask(ctx, {
          jobId: 'job-fixed-bad-gpt',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'gpt-image-2.6-sunburst',
          prompt: 'fixed shape',
          parameters: { aspect_ratio: '3:2', resolution: '1K' },
          inputs: [],
        }),
      (err: unknown) =>
        !(err instanceof GatewayError) &&
        err instanceof Error &&
        /does not support aspect_ratio, resolution/i.test(err.message),
    );
    assert.equal(submitted.length, 0);

    // Valid fixed-shape parameters still succeed
    const okSeedream = await gateway.submitTask(ctx, {
      jobId: 'job-fixed-ok-seedream',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'seedream-5.5',
      prompt: 'fixed shape ok',
      parameters: { size: '2K' },
      inputs: [],
    });
    assert.equal(okSeedream.remoteTaskId, 'fixed_task_1');
    assert.equal(submitted[0].size, '2K');
    assert.equal(submitted[0].output, undefined);

    const okGpt = await gateway.submitTask(ctx, {
      jobId: 'job-fixed-ok-gpt',
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'gpt-image-2.6-sunburst',
      prompt: 'remove bg fixed shape',
      parameters: { quality: 'medium', background: 'transparent' },
      inputs: [{ remoteAssetId: 'ref_fixed_1' }],
    });
    assert.equal(okGpt.remoteTaskId, 'fixed_task_2');
    assert.equal(submitted[1].quality, 'medium');
    assert.equal(submitted[1].background, 'transparent');
    assert.deepEqual(submitted[1].images, ['ref_fixed_1']);
  });

  it('retries Node https/http-style internal timeout AbortError on catalog GET, returns retryable GatewayError when exhausted, and preserves caller cancellation', async () => {
    // Helper wrapping Node's real http.request so AbortSignal.timeout produces Node's
    // exact production AbortError ({ name: 'AbortError', code: 'ABORT_ERR', cause: TimeoutError }).
    const nodeHttpFetcher: typeof fetch = (raw, init = {}) =>
      new Promise<Response>((resolve, reject) => {
        const url = new URL(String(raw));
        const req = http.request(
          url,
          {
            method: init.method ?? 'GET',
            headers: Object.fromEntries(new Headers(init.headers)),
            signal: init.signal ?? undefined,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('error', reject);
            res.on('end', () => {
              resolve(
                new Response(Buffer.concat(chunks), {
                  status: res.statusCode ?? 502,
                  headers: Object.fromEntries(
                    Object.entries(res.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
                  ),
                }),
              );
            });
          },
        );
        req.on('error', reject);
        if (typeof init.body === 'string' || init.body instanceof Uint8Array) {
          req.write(init.body);
        }
        req.end();
      });

    let mode: 'recover-on-second' | 'always-hang' | 'cancel-hang' = 'recover-on-second';
    let catalogAttempts = 0;
    let submitCalls = 0;
    const openServerResponses: http.ServerResponse[] = [];
    let onFirstCatalogRequest: (() => void) | null = null;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api/v1/media/models') {
        catalogAttempts += 1;
        if (mode === 'recover-on-second' && catalogAttempts === 1) {
          openServerResponses.push(res);
          return; // Intentionally hang until requestJson internal timeout fires
        }
        if (mode === 'always-hang' || mode === 'cancel-hang') {
          openServerResponses.push(res);
          onFirstCatalogRequest?.();
          onFirstCatalogRequest = null;
          return; // Intentionally hang
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: MULTI_RATIO_CATALOG_MODELS }));
        return;
      }
      if (url.pathname === '/api/v1/media/images/generations') {
        submitCalls += 1;
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ task_id: `img_timeout_recover_${submitCalls}` }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const ctx = {
        workspaceId: randomUUID(),
        externalWorkspaceId: 'ws-timeout',
        appUserId: 'usr-timeout',
      };

      // 1. First catalog GET hits internal timeout (Node AbortError / ABORT_ERR), second attempt recovers via retryRead.
      const recoveringGateway = new OpenDesignModelGateway({
        apiUrl: baseUrl,
        linkUrl: baseUrl,
        internalToken: 'test-token',
        fetcher: nodeHttpFetcher,
        requestTimeoutMs: 250,
        retryBaseDelayMs: 1,
      });
      const recovered = await recoveringGateway.submitTask(ctx, {
        jobId: 'job-timeout-recover',
        modality: 'image',
        mode: 'text-to-image',
        modelId: 'seedream-5.5',
        prompt: 'ceramic bowl',
        parameters: { aspect_ratio: '16:9', resolution: '2K' },
        inputs: [],
      });
      assert.equal(recovered.remoteTaskId, 'img_timeout_recover_1');
      assert.equal(catalogAttempts, 2, 'first internal timeout should retry and recover on second attempt');
      assert.equal(submitCalls, 1);

      // 2. All 3 bounded catalog attempts time out -> returns retryable GatewayError (never ABORT_ERR).
      mode = 'always-hang';
      catalogAttempts = 0;
      const exhaustedGateway = new OpenDesignModelGateway({
        apiUrl: baseUrl,
        linkUrl: baseUrl,
        internalToken: 'test-token',
        fetcher: nodeHttpFetcher,
        requestTimeoutMs: 100,
        retryBaseDelayMs: 1,
      });
      await assert.rejects(
        () =>
          exhaustedGateway.submitTask(ctx, {
            jobId: 'job-timeout-exhausted',
            modality: 'image',
            mode: 'text-to-image',
            modelId: 'seedream-5.5',
            prompt: 'ceramic bowl',
            parameters: { aspect_ratio: '16:9', resolution: '2K' },
            inputs: [],
          }),
        (err: unknown) =>
          err instanceof GatewayError &&
          err.code === 'provider_error' &&
          err.status === 503 &&
          err.retryable === true,
      );
      assert.equal(catalogAttempts, 3, 'catalog timeout must use all 3 bounded retryRead attempts before failing');
      assert.equal(submitCalls, 1, 'exhausted catalog timeout must never submit paid task');

      // 3. Genuine caller-initiated cancellation during cache-miss refresh aborts immediately without retrying.
      mode = 'cancel-hang';
      catalogAttempts = 0;
      const { store, cache } = createMemoryCatalogCache();
      store.set(
        'om:gateway:models:ws-timeout:usr-timeout',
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
      const cancelGateway = new OpenDesignModelGateway({
        apiUrl: baseUrl,
        linkUrl: baseUrl,
        internalToken: 'test-token',
        cache,
        fetcher: nodeHttpFetcher,
        requestTimeoutMs: 5_000,
        retryBaseDelayMs: 1,
      });
      const callerAbort = new AbortController();
      const firstRequestArrived = new Promise<void>((resolve) => {
        onFirstCatalogRequest = resolve;
      });
      const pendingSubmit = cancelGateway.submitTask(
        { ...ctx, signal: callerAbort.signal },
        {
          jobId: 'job-caller-cancel',
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'seedream-5.5',
          prompt: 'ceramic bowl',
          parameters: { aspect_ratio: '16:9', resolution: '2K' },
          inputs: [],
        },
      );
      await firstRequestArrived;
      callerAbort.abort(new Error('COMMAND_CANCELLED'));
      await assert.rejects(
        () => pendingSubmit,
        (err: unknown) =>
          !(err instanceof GatewayError) &&
          err instanceof Error &&
          (err.name === 'AbortError' || err.message === 'COMMAND_CANCELLED'),
      );
      assert.equal(catalogAttempts, 1, 'caller-initiated cancellation must not retry catalog reads');
      assert.equal(submitCalls, 1);
    } finally {
      for (const res of openServerResponses) {
        res.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
