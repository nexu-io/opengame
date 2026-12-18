import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { OpenDesignAccount } from '../gateway/account.ts';
import { AssetLibrary } from '../gateway/asset-library.ts';
import type { Fetcher } from '../gateway/network.ts';
import { gatewayFor } from '../gateway/service.ts';
import type { GenerationJob, Model } from '../shared/gateway.ts';
import { fixture } from './fixtures.ts';
import { brandCoverPng, mediaBytes } from './media-fixtures.ts';

const mp4 = await mediaBytes('video');
const mp3 = await mediaBytes('audio');
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const mediaPath = (...parts: string[]) => ['', 'api', 'v1', 'media', ...parts].join('/');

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
  description: 'BytePlus Doubao Seed Audio 1.5 multimodal audio generation model.',
  limits: {},
};

async function importAsset(store: any, name: string, bytes: Buffer) {
  const file = path.join(store.directory, name);
  await writeFile(file, bytes);
  return new AssetLibrary(store).importFile(file, { requestId: name.replace(/\W/g, '-'), name });
}

async function finish(store: any, id: string) {
  const gateway = gatewayFor(store);
  await gateway.tick();
  await Promise.all([...gateway.active.values()].map(task => task.done));
  return gateway.getJob(id);
}

type CloudState = {
  taskId: string;
  assets: Array<Record<string, unknown>>;
  result?: Record<string, unknown>;
  subtitles: Record<string, string>;
  missingSubtitles: string[];
  submits: Array<{ path: string; body: Record<string, unknown> }>;
  uploadCreates: Array<Record<string, unknown>>;
  uploadedPuts: Array<{ mimeType: string | null; bytes: Buffer }>;
  subtitleRequests: Array<{ file: string; authorization: string | null }>;
  taskReads: number;
};

function cloudFetch(gateway: any, state: CloudState): Fetcher {
  let uploads = 0;
  gateway.options.fetcher = (async (url: any, init: RequestInit = {}) => {
    const target = new URL(String(url));
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    if (target.host === 'bucket.example') {
      assert.equal(method, 'PUT');
      assert.equal(headers.get('Authorization'), null);
      state.uploadedPuts.push({ mimeType: headers.get('Content-Type'), bytes: Buffer.from(init.body as Buffer) });
      return new Response(null, { status: 200 });
    }
    assert.equal(headers.get('Authorization'), 'Bearer cloud-key');
    if (target.pathname.endsWith('/models')) return Response.json({ models: [seedAudioRow] });
    if (target.pathname === mediaPath('uploads') && method === 'POST') {
      state.uploadCreates.push(JSON.parse(String(init.body)));
      return Response.json({ asset_id: `ma_${uploads}`, upload_url: `https://bucket.example/put/${uploads++}` }, { status: 201 });
    }
    if (target.pathname.endsWith('/commit')) return Response.json({ status: 'ready' });
    if (method === 'POST' && target.pathname === mediaPath('audio', 'generations')) {
      state.submits.push({ path: target.pathname, body: JSON.parse(String(init.body)) });
      return Response.json({ task_id: state.taskId }, { status: 202 });
    }
    if (method === 'GET' && target.pathname.includes('/audio/tasks/') && target.pathname.includes('/subtitles/')) {
      const file = decodeURIComponent(target.pathname.split('/').pop()!);
      state.subtitleRequests.push({ file, authorization: headers.get('Authorization') });
      if (state.missingSubtitles.includes(file)) return new Response('Task or subtitle unavailable', { status: 404 });
      return new Response(state.subtitles[file] ?? '', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (method === 'GET' && target.pathname === mediaPath('audio', 'tasks', state.taskId)) {
      state.taskReads++;
      return Response.json({ task_id: state.taskId, status: 'succeeded', assets: state.assets, ...(state.result ? { result: state.result } : {}) });
    }
    return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 });
  }) as Fetcher;
  return gateway.options.fetcher;
}

function cloudState(overrides: Partial<CloudState> = {}): CloudState {
  return {
    taskId: 'gen-task-1',
    assets: [{ url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', asset_id: 'aud-1', size_bytes: mp3.length }],
    subtitles: {},
    missingSubtitles: [],
    submits: [],
    uploadCreates: [],
    uploadedPuts: [],
    subtitleRequests: [],
    taskReads: 0,
    ...overrides,
  };
}

test('Cloud Seed Audio: flat body, raw audio upload, multi-asset audio-first save and subtitle 404 metadata', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async (url: string) => url.endsWith('.mp4') ? mp4 : mp3;
  const srt = '1\n00:00:00,000 --> 00:00:01,000\nBonjour\n';
  const state = cloudState({
    assets: [
      { url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', asset_id: 'vid-1', size_bytes: mp4.length },
      { url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', asset_id: 'aud-1', size_bytes: mp3.length },
    ],
    result: { subtitles: [{ language: 'fr' }] },
    subtitles: { 'subtitles.srt': srt },
    missingSubtitles: ['subtitles.jsonl'],
  });
  cloudFetch(gateway, state);
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    const models = (await gateway.listModels({ provider: 'opendesign', refresh: true })).models;
    const seed = models.find(m => m.modelId === 'seed-audio-1.5')!;
    assert.equal(seed.audioKind, 'generation');
    assert.equal(seed.mode, 'text-to-audio');

    const audioAsset = await importAsset(store, 'voice.mp3', mp3);
    const queued = await gateway.submit({
      library: { references: [{ assetId: audioAsset.id, versionId: audioAsset.currentVersionId }] },
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: 'Welcome to OpenDesign.',
      parameters: {
        output_format: 'mp3',
        include: ['video_url', 'subtitles.srt', 'subtitles.jsonl'],
        reference_speakers: ['spk_1'],
      },
    });
    const job = await finish(store, queued.id);
    assert.equal(job.state, 'completed', job.error);

    assert.deepEqual(state.uploadCreates, [{ size_bytes: mp3.length, mime_type: 'audio/mpeg' }]);
    assert.deepEqual(state.uploadedPuts[0].bytes, mp3);
    assert.equal(state.uploadedPuts[0].mimeType, 'audio/mpeg');
    assert.deepEqual(state.submits, [{
      path: mediaPath('audio', 'generations'),
      body: {
        model: 'seed-audio-1.5',
        prompt: 'Welcome to OpenDesign.',
        output_format: 'mp3',
        include: ['video_url', 'subtitles.srt', 'subtitles.jsonl'],
        reference_speakers: ['spk_1'],
        reference_audio_asset_ids: ['ma_0'],
      },
    }]);
    assert.deepEqual(state.subtitleRequests, [
      { file: 'subtitles.srt', authorization: 'Bearer cloud-key' },
      { file: 'subtitles.jsonl', authorization: 'Bearer cloud-key' },
    ]);
    assert.deepEqual(job.result, {
      subtitles: [{ language: 'fr' }],
      subtitleFiles: [{ file: 'subtitles.srt', text: srt, bytes: Buffer.byteLength(srt), sha256: sha256(srt) }],
      missingSubtitles: ['subtitles.jsonl'],
    });

    // Primary audio is saved first; the dubbed video is a separate video library asset.
    assert.equal(job.libraryAssets?.length, 2);
    const library = new AssetLibrary(store);
    const audioSaved = await library.get(job.libraryAssets![0].assetId);
    const videoSaved = await library.get(job.libraryAssets![1].assetId);
    assert.equal(audioSaved.modality, 'audio');
    assert.equal(audioSaved.versions[0].audioKind, 'generation');
    assert.equal(audioSaved.versions[0].filename, 'media.mp3');
    assert.equal(videoSaved.modality, 'video');
    assert.equal(videoSaved.versions[0].audioKind, undefined);
    assert.equal(videoSaved.versions[0].filename, 'media.mp4');
  } finally {
    await gateway.close();
  }
}));

test('Cloud Seed Audio dubbing is prompt-less, uploads video references raw, and rejects invalid modes before upload or POST', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async () => mp3;
  const state = cloudState();
  cloudFetch(gateway, state);
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    await gateway.listModels({ provider: 'opendesign', refresh: true });
    const videoAsset = await importAsset(store, 'talk.mp4', mp4);
    const videoRef = { assetId: videoAsset.id, versionId: videoAsset.currentVersionId, role: 'dubbing_video' as const };
    const queued = await gateway.submit({
      library: { references: [videoRef] },
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: '',
      parameters: { dubbing_config: { target_language: 'fr' }, include: ['video_url', 'subtitles.srt'] },
    });
    const job = await finish(store, queued.id);
    assert.equal(job.state, 'completed', job.error);
    assert.deepEqual(state.uploadCreates, [{ size_bytes: mp4.length, mime_type: 'video/mp4' }]);
    assert.deepEqual(state.uploadedPuts[0].bytes, mp4);
    assert.deepEqual(state.submits[0].body, {
      model: 'seed-audio-1.5',
      dubbing_config: { target_language: 'fr' },
      include: ['video_url', 'subtitles.srt'],
      dubbing_video_asset_id: 'ma_0',
    });
    assert.equal('prompt' in state.submits[0].body, false);

    // Documented exclusions reject locally before any upload or POST.
    const uploadsBefore = state.uploadCreates.length;
    await assert.rejects(
      gateway.submit({ library: { references: [videoRef] }, model: 'opendesign:seed-audio-1.5', modality: 'audio', prompt: 'Dub this', parameters: { dubbing_config: { target_language: 'fr' } } }),
      /does not accept a prompt/,
    );
    await assert.rejects(
      gateway.submit({ library: { references: [{ ...videoRef, role: 'reference_image' }] }, model: 'opendesign:seed-audio-1.5', modality: 'audio', prompt: 'Describe', parameters: {} }),
      /requires image media/,
    );
    await assert.rejects(
      gateway.submit({ library: { references: [videoRef] }, model: 'opendesign:seed-audio-1.5', modality: 'audio', prompt: '', parameters: { dubbing_config: { target_language: 'fr' }, output_format: 'pcm' } }),
      /allowed: wav, mp3, ogg_opus/,
    );
    await assert.rejects(
      gateway.submit({ library: {}, model: 'opendesign:seed-audio-1.5', modality: 'audio', prompt: '', parameters: {} }),
      /non-empty prompt/,
    );
    assert.equal(state.uploadCreates.length, uploadsBefore);
    assert.equal(state.submits.length, 1);
  } finally {
    await gateway.close();
  }
}));

test('Cloud Seed Audio project destination writes mixed audio and video outputs', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async (url: string) => url.endsWith('.mp4') ? mp4 : mp3;
  const state = cloudState({
    assets: [
      { url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', asset_id: 'vid-1', size_bytes: mp4.length },
      { url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', asset_id: 'aud-1', size_bytes: mp3.length },
    ],
  });
  cloudFetch(gateway, state);
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    await gateway.listModels({ provider: 'opendesign', refresh: true });
    const queued = await gateway.submit({
      projectId: store.projectId,
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: 'Narrate the scene.',
    });
    const job = await finish(store, queued.id);
    assert.equal(job.state, 'completed', job.error);
    assert.deepEqual(job.assets.map(asset => [asset.mimeType, asset.path.endsWith('.mp3'), asset.path.endsWith('.mp4')]), [
      ['audio/mpeg', true, false],
      ['video/mp4', false, true],
    ]);
    assert.equal(await readFile(path.join(store.projectDirectoryFor(job.projectId!), job.assets[0].path)).then(bytes => bytes.equals(mp3)), true);
    assert.equal(await readFile(path.join(store.projectDirectoryFor(job.projectId!), job.assets[1].path)).then(bytes => bytes.equals(mp4)), true);
  } finally {
    await gateway.close();
  }
}));

test('Account Seed Audio downloads every asset audio-first and merges requested subtitles with 404 tracking', () => fixture(async store => {
  const srt = '1\n00:00:00,000 --> 00:00:01,000\nBonjour\n';
  const subtitleRequests: Array<{ file: string; authorization: string | null }> = [];
  const uploadCreates: Array<Record<string, unknown>> = [];
  const uploadedPuts: Array<{ mimeType: string | null; bytes: Buffer }> = [];
  let taskReads = 0;
  let submittedBody: Record<string, unknown> | undefined;
  const audioPath = path.join(store.directory, 'account-ref.mp3');
  await writeFile(audioPath, mp3);
  const account = new OpenDesignAccount(store.directory, {
    pollMs: 1,
    fetcher: async (input, init = {}) => {
      const target = new URL(String(input));
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      if (target.host === 'bucket.example') {
        assert.equal(method, 'PUT');
        assert.equal(headers.get('Authorization'), null);
        uploadedPuts.push({ mimeType: headers.get('Content-Type'), bytes: Buffer.from(init.body as Buffer) });
        return new Response(null, { status: 200 });
      }
      if (target.pathname === mediaPath('uploads') && method === 'POST') {
        uploadCreates.push(JSON.parse(String(init.body)));
        return Response.json({ asset_id: 'ma_0', upload_url: 'https://bucket.example/put/0' }, { status: 201 });
      }
      if (target.pathname === mediaPath('uploads', 'ma_0', 'commit')) return Response.json({ status: 'ready' });
      if (method === 'POST' && target.pathname === mediaPath('audio', 'generations')) {
        assert.equal(headers.get('Authorization'), 'Bearer acct-key');
        submittedBody = JSON.parse(String(init.body));
        return Response.json({ task_id: 'acct-task-1' }, { status: 202 });
      }
      if (method === 'GET' && target.pathname === mediaPath('audio', 'tasks', 'acct-task-1')) {
        taskReads++;
        return Response.json({
          task_id: 'acct-task-1',
          status: 'succeeded',
          result: { duration_sec: 1.5, subtitles: [{ language: 'fr' }] },
          assets: [
            { asset_id: 'vid-1', url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', size_bytes: mp4.length },
            { asset_id: 'aud-1', url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', size_bytes: mp3.length },
          ],
        });
      }
      if (method === 'GET' && target.pathname.includes('/audio/tasks/acct-task-1/subtitles/')) {
        const file = decodeURIComponent(target.pathname.split('/').pop()!);
        subtitleRequests.push({ file, authorization: headers.get('Authorization') });
        if (file === 'subtitles.jsonl') return new Response('Task or subtitle unavailable', { status: 404 });
        return new Response(srt, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      return new Response(null, { status: 404 });
    },
    download: async (url) => {
      const bytes = String(url).endsWith('.mp4') ? mp4 : mp3;
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': String(url).endsWith('.mp4') ? 'video/mp4' : 'audio/mpeg',
          'content-length': String(bytes.length),
          etag: '"acct-etag"',
        },
      });
    },
  });
  account.identity = async () => 'acct-session';
  account.summary = async () => ({ state: 'signed-in' }) as never;
  account.mediaAccess = async () => ({ baseUrl: 'https://amr-api.open-design.ai', key: 'acct-key', keyId: 'key-1' });
  const model: Model = {
    id: 'account:seed-audio-1.5',
    provider: 'account',
    modelId: 'seed-audio-1.5',
    label: 'Seed Audio 1.5',
    modality: 'audio',
    mode: 'text-to-audio',
    source: 'live',
    audioKind: 'generation',
    nativeOptions: seedAudioRow.capabilities,
  };
  const reference = { path: audioPath, sha256: sha256(mp3), mimeType: 'audio/mpeg', bytes: mp3.length, role: 'reference_audio' as const };
  const providerReference = { file: audioPath, mimeType: 'audio/mpeg', bytes: mp3.length, role: 'reference_audio' as const };
  const job = {
    id: randomUUID(),
    modality: 'audio',
    prompt: 'Welcome to OpenDesign.',
    model,
    parameters: { output_format: 'mp3', include: ['subtitles.srt', 'subtitles.jsonl'] },
    providerOrigin: 'acct-session',
    references: [reference],
  } as GenerationJob;
  const metadata: Record<string, unknown>[] = [];
  try {
    await mkdir(account.home, { recursive: true });
    const buffers = await account.generate(
      job,
      store.directory,
      new AbortController().signal,
      async () => {},
      audioPath,
      [providerReference],
      async (data) => { metadata.push(data); },
    );
    assert.deepEqual(buffers, [mp3, mp4]);
    assert.deepEqual(uploadCreates, [{ size_bytes: mp3.length, mime_type: 'audio/mpeg' }]);
    assert.deepEqual(uploadedPuts[0].bytes, mp3);
    assert.deepEqual(submittedBody, {
      model: 'seed-audio-1.5',
      prompt: 'Welcome to OpenDesign.',
      output_format: 'mp3',
      include: ['subtitles.srt', 'subtitles.jsonl'],
      reference_audio_asset_ids: ['ma_0'],
    });
    assert.deepEqual(subtitleRequests, [
      { file: 'subtitles.srt', authorization: 'Bearer acct-key' },
      { file: 'subtitles.jsonl', authorization: 'Bearer acct-key' },
    ]);
    assert.equal(taskReads, 3, 'one poll plus one task read per resumable asset');
    assert.deepEqual(metadata.at(-1), {
      duration_sec: 1.5,
      subtitles: [{ language: 'fr' }],
      subtitleFiles: [{ file: 'subtitles.srt', text: srt, bytes: Buffer.byteLength(srt), sha256: sha256(srt) }],
      missingSubtitles: ['subtitles.jsonl'],
    });
  } finally {
    account.close();
  }
}));

test('Cloud Seed Audio attaches only primary audio to an existing audio asset and saves the dubbed video separately', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async (url: string) => url.endsWith('.mp4') ? mp4 : mp3;
  const state = cloudState({
    assets: [
      { url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', asset_id: 'vid-1', size_bytes: mp4.length },
      { url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', asset_id: 'aud-1', size_bytes: mp3.length },
    ],
  });
  cloudFetch(gateway, state);
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    await gateway.listModels({ provider: 'opendesign', refresh: true });
    const existing = await importAsset(store, 'existing.mp3', mp3);
    const queued = await gateway.submit({
      library: { assetId: existing.id, title: 'Existing voice' },
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: 'Continue the narration.',
    });
    const job = await finish(store, queued.id);
    assert.equal(job.state, 'completed', job.error);
    assert.equal(job.libraryAssets?.length, 2);
    assert.equal(job.libraryAssets![0].assetId, existing.id);
    assert.notEqual(job.libraryAssets![1].assetId, existing.id);
    const library = new AssetLibrary(store);
    const updated = await library.get(existing.id);
    assert.equal(updated.modality, 'audio');
    assert.equal(updated.versions.length, 2);
    assert.equal(updated.versions[1].audioKind, 'generation');
    const dubbed = await library.get(job.libraryAssets![1].assetId);
    assert.equal(dubbed.modality, 'video');
  } finally {
    await gateway.close();
  }
}));

test('Cloud Seed Audio retry_save reuses retained mixed outputs without resubmitting', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async (url: string) => url.endsWith('.mp4') ? mp4 : mp3;
  const state = cloudState({
    assets: [
      { url: 'https://cdn.example/dubbed.mp4', mime_type: 'video/mp4', asset_id: 'vid-1', size_bytes: mp4.length },
      { url: 'https://cdn.example/voice.mp3', mime_type: 'audio/mpeg', asset_id: 'aud-1', size_bytes: mp3.length },
    ],
  });
  cloudFetch(gateway, state);
  const originalAddLocked = AssetLibrary.prototype.addLocked;
  let addCalls = 0;
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    await gateway.listModels({ provider: 'opendesign', refresh: true });
    AssetLibrary.prototype.addLocked = async function (this: AssetLibrary, ...args: Parameters<AssetLibrary['addLocked']>) {
      addCalls += 1;
      if (addCalls === 2) throw new Error('simulated save failure');
      return originalAddLocked.apply(this, args);
    };
    const queued = await gateway.submit({
      library: {},
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: 'Narrate the scene.',
    });
    const failed = await finish(store, queued.id);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.savePending, true);
    assert.equal(state.submits.length, 1);
    const readsAfterFailure = state.taskReads;
    AssetLibrary.prototype.addLocked = originalAddLocked;

    const retried = await gateway.retrySave(failed.id);
    const completed = await finish(store, retried.id);
    assert.equal(completed.state, 'completed', completed.error);
    assert.equal(state.submits.length, 1, 'retry_save must not submit again');
    assert.equal(state.taskReads, readsAfterFailure, 'retry_save reuses retained outputs without polling');
    assert.equal(completed.libraryAssets?.length, 2);
    const library = new AssetLibrary(store);
    const audioSaved = await library.get(completed.libraryAssets![0].assetId);
    const videoSaved = await library.get(completed.libraryAssets![1].assetId);
    assert.deepEqual([audioSaved.modality, audioSaved.versions.length, audioSaved.versions[0].audioKind], ['audio', 1, 'generation']);
    assert.deepEqual([videoSaved.modality, videoSaved.versions.length], ['video', 1]);
  } finally {
    AssetLibrary.prototype.addLocked = originalAddLocked;
    await gateway.close();
  }
}));

test('Seed Audio image reference upload keeps the existing PNG upload path', () => fixture(async store => {
  const gateway = gatewayFor(store);
  gateway.options.detect = async () => [];
  gateway.options.pollMs = 1;
  gateway.options.download = async () => mp3;
  const state = cloudState();
  cloudFetch(gateway, state);
  try {
    await gateway.configureProvider('opendesign', { apiKey: 'cloud-key', baseUrl: 'https://cloud.example' });
    await gateway.listModels({ provider: 'opendesign', refresh: true });
    const imageAsset = await importAsset(store, 'still.png', brandCoverPng);
    const queued = await gateway.submit({
      library: { references: [{ assetId: imageAsset.id, versionId: imageAsset.currentVersionId, role: 'reference_image' }] },
      model: 'opendesign:seed-audio-1.5',
      modality: 'audio',
      prompt: 'Describe the picture.',
    });
    const job = await finish(store, queued.id);
    assert.equal(job.state, 'completed', job.error);
    assert.equal(state.uploadCreates[0].mime_type, 'image/png');
    assert.equal(state.uploadedPuts[0].mimeType, 'image/png');
    assert.deepEqual(state.submits[0].body, {
      model: 'seed-audio-1.5',
      prompt: 'Describe the picture.',
      reference_image_asset_id: 'ma_0',
    });
  } finally {
    await gateway.close();
  }
}));
