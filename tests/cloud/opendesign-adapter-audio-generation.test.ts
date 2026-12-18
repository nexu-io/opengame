import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import type { GatewayCallContext } from '../../src/services/model-gateway.ts';

const mediaPath = (...parts: string[]) => ['', 'api', 'v1', 'media', ...parts].join('/');

const testCtx: GatewayCallContext = {
  workspaceId: 'ws-test',
  externalWorkspaceId: 'ext-ws-test',
  appUserId: 'user-test',
  amrWorkspaceMemberId: 'member-test',
  externalUserId: 'ext-user-test',
};

const seedAudioRow = {
  model: 'seed-audio-1.5',
  name: 'Doubao Seed Audio 1.5',
  kind: 'audio_generations',
  capabilities: {
    modes: ['text', 'reference_image', 'reference_audio', 'reference_video', 'separate_audio', 'dubbing_video'],
    max_input_images: 1,
    max_voice_references: 6,
    subtitle_delivery: ['inline', 'task_download'],
  },
  limits: {},
};

test('OpenDesignGatewayAdapter lists audio_generations and submits flat /audio/generations bodies per mode', async () => {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  let taskCounter = 0;
  const adapter = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-internal-token',
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.includes(mediaPath('models'))) return Response.json({ models: [seedAudioRow] });
      return Response.json({ task_id: `task-gen-${++taskCounter}` });
    },
  });

  const models = await adapter.listMediaModels(testCtx);
  const seed = models.find(m => m.modelId === 'seed-audio-1.5');
  assert.ok(seed, 'expected audio_generations model in catalog');
  assert.equal(seed.modality, 'audio');
  assert.equal(seed.mode, 'text-to-audio');
  assert.equal(seed.audioKind, 'generation');
  assert.equal((seed.nativeOptions as Record<string, unknown>).max_voice_references, 6);

  // Prompt-less dubbing hydrates the model from the catalog and maps the flat body.
  const dubbing = await adapter.submitTask(testCtx, {
    jobId: 'job-dub-1',
    modality: 'audio',
    mode: 'text-to-audio',
    modelId: 'seed-audio-1.5',
    prompt: '',
    parameters: { dubbing_config: { target_language: 'fr' }, include: ['subtitles.srt'] },
    inputs: [{ remoteAssetId: 'ma_video', role: 'dubbing_video', mimeType: 'video/mp4' }],
  });
  assert.equal(dubbing.remoteTaskId, 'task-gen-1');
  const dubbingCall = calls.find(call => call.method === 'POST');
  assert.equal(dubbingCall?.url, 'https://api.example.test/api/v1/media/audio/generations');
  assert.deepEqual(dubbingCall?.body, {
    model: 'seed-audio-1.5',
    dubbing_config: { target_language: 'fr' },
    include: ['subtitles.srt'],
    dubbing_video_asset_id: 'ma_video',
  });

  const reference = await adapter.submitTask(testCtx, {
    jobId: 'job-ref-1',
    modality: 'audio',
    mode: 'text-to-audio',
    modelId: 'seed-audio-1.5',
    prompt: 'Match this voice.',
    parameters: { output_format: 'wav', reference_speakers: ['spk_1'] },
    inputs: [
      { remoteAssetId: 'ma_audio', role: 'reference_audio', mimeType: 'audio/mpeg' },
      { remoteAssetId: 'ma_ref_video', role: 'reference_video', mimeType: 'video/mp4' },
    ],
  });
  assert.equal(reference.remoteTaskId, 'task-gen-2');
  const referenceCall = calls.filter(call => call.method === 'POST').at(-1);
  assert.deepEqual(referenceCall?.body, {
    model: 'seed-audio-1.5',
    prompt: 'Match this voice.',
    output_format: 'wav',
    reference_speakers: ['spk_1'],
    reference_audio_asset_ids: ['ma_audio'],
    reference_video_asset_id: 'ma_ref_video',
  });

  // Documented exclusion rejects before POST.
  const postsBefore = calls.filter(call => call.method === 'POST').length;
  await assert.rejects(
    adapter.submitTask(testCtx, {
      jobId: 'job-dub-invalid',
      modality: 'audio',
      mode: 'text-to-audio',
      modelId: 'seed-audio-1.5',
      prompt: 'Dub this',
      parameters: { dubbing_config: { target_language: 'fr' } },
      inputs: [{ remoteAssetId: 'ma_video', role: 'dubbing_video', mimeType: 'video/mp4' }],
    }),
    /does not accept a prompt/,
  );
  assert.equal(calls.filter(call => call.method === 'POST').length, postsBefore);
});

test('OpenDesignGatewayAdapter falls back to the known audio_generations model family when catalog hydration fails', async () => {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  const adapter = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-internal-token',
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.includes(mediaPath('models'))) return new Response(null, { status: 404 });
      return Response.json({ task_id: 'task-fallback-1' });
    },
  });
  const submitted = await adapter.submitTask(testCtx, {
    jobId: 'job-fallback',
    modality: 'audio',
    mode: 'text-to-audio',
    modelId: 'seed-audio-1.5',
    prompt: 'Welcome.',
    parameters: {},
    inputs: [],
  });
  assert.equal(submitted.remoteTaskId, 'task-fallback-1');
  const post = calls.find(call => call.method === 'POST');
  assert.equal(post?.url, 'https://api.example.test/api/v1/media/audio/generations');
  assert.deepEqual(post?.body, { model: 'seed-audio-1.5', prompt: 'Welcome.' });
});

test('OpenDesignGatewayAdapter uploadReference accepts raw audio/video MIME with a media cap and credential-free PUT', async () => {
  const calls: Array<{ url: string; method: string; headers: Headers; body?: unknown }> = [];
  const adapter = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-internal-token',
    maxRefImageBytes: 1024,
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method, headers: new Headers(init?.headers), body: init?.body });
      if (url.endsWith(mediaPath('uploads'))) {
        return Response.json({ asset_id: 'ma_audio_1', upload_url: 'https://bucket.example/put/1' });
      }
      if (url === 'https://bucket.example/put/1') return new Response(null, { status: 200 });
      if (url.endsWith('/commit')) return Response.json({ status: 'ready' });
      return new Response(null, { status: 404 });
    },
  });
  const bytes = Buffer.alloc(4096, 7);
  const uploaded = await adapter.uploadReference(testCtx, {
    bytes,
    mimeType: 'audio/mpeg',
    idempotencyKey: 'upload-audio-1',
  });
  assert.equal(uploaded.remoteAssetId, 'ma_audio_1');
  const create = calls.find(call => call.url.endsWith('/uploads'));
  assert.deepEqual(JSON.parse(String(create?.body)), { size_bytes: bytes.byteLength, mime_type: 'audio/mpeg' });
  const put = calls.find(call => call.url === 'https://bucket.example/put/1');
  assert.equal(put?.headers.get('Authorization'), null);
  assert.equal(put?.headers.get('Content-Type'), 'audio/mpeg');
});

test('OpenDesignGatewayAdapter pollTask returns all assets audio-first and fetches requested subtitles with 404 tracking', async () => {
  const srt = '1\n00:00:00,000 --> 00:00:01,000\nBonjour\n';
  const subtitleCalls: Array<{ file: string; headers: Headers }> = [];
  const adapter = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-internal-token',
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      if (url === 'https://api.example.test/api/v1/media/audio/tasks/task-gen-1') {
        return Response.json({
          task_id: 'task-gen-1',
          status: 'succeeded',
          result: { subtitles: [{ language: 'fr' }] },
          assets: [
            { asset_id: 'vid-1', url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', size_bytes: 100 },
            { asset_id: 'aud-1', url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', size_bytes: 50 },
          ],
        });
      }
      if (method === 'GET' && url.includes('/audio/tasks/task-gen-1/subtitles/')) {
        const file = decodeURIComponent(url.split('/').pop()!);
        subtitleCalls.push({ file, headers });
        if (file === 'subtitles.jsonl') return new Response('Task or subtitle unavailable', { status: 404 });
        return new Response(srt, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      return new Response(null, { status: 404 });
    },
  });

  const polled = await adapter.pollTask(testCtx, {
    modality: 'audio',
    remoteTaskId: 'task-gen-1',
    modelId: 'seed-audio-1.5',
    parameters: { include: ['video_url', 'subtitles.srt', 'subtitles.jsonl'] },
  });
  assert.equal(polled.status, 'succeeded');
  assert.deepEqual(polled.outputs?.map(output => [output.mimeType, output.downloadUrl]), [
    ['audio/mpeg', 'https://cdn.example/voice.mp3'],
    ['video/mp4', 'https://cdn.example/dubbed.mp4'],
  ]);
  assert.deepEqual(polled.metadata, {
    subtitles: [{ language: 'fr' }],
    subtitleFiles: [{ file: 'subtitles.srt', text: srt, bytes: Buffer.byteLength(srt), sha256: createHash('sha256').update(srt).digest('hex') }],
    missingSubtitles: ['subtitles.jsonl'],
  });
  assert.deepEqual(subtitleCalls.map(call => call.file), ['subtitles.srt', 'subtitles.jsonl']);
  for (const call of subtitleCalls) {
    assert.equal(call.headers.get('x-internal-token'), 'test-internal-token');
    assert.equal(call.headers.get('Authorization'), null);
  }

  // No requested subtitle files: no subtitle requests and inline provider metadata is preserved unchanged.
  const polledAgain = await adapter.pollTask(testCtx, {
    modality: 'audio',
    remoteTaskId: 'task-gen-1',
    modelId: 'seed-audio-1.5',
    parameters: { include: ['video_url'] },
  });
  assert.deepEqual(polledAgain.metadata, { subtitles: [{ language: 'fr' }] });
  assert.equal(subtitleCalls.length, 2);
});
