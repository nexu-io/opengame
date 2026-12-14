// Cloud game trailers (OPEND-6533): the api stages, composes and renders them; worker-render records them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { cloudTrailerRunner, serveCloudTrailerMedia, type CloudTrailerServices, type TrailerRecordJobState } from '../gateway/cloud/game-trailer.ts';
import type { GameMediaStore, GameTrailerStore, StoredGameTrailer } from '../src/contracts/game-media.ts';
import type { StoragePort } from '../src/contracts/storage.ts';
import { gameTrailerRecordChannel, jobChannel } from '../src/infra/redis.ts';
import { gameTrailerStagingPrefix } from '../src/infra/storage.ts';

const runtimeRoot = path.resolve(import.meta.dirname, '..');
const owner = { workspaceId: randomUUID(), userId: randomUUID() };
const GAME = 'pop-balloons';

function fakeStorage() {
  const objects = new Map<string, Buffer>();
  const storage = {
    async putObject(key: string, body: Buffer) { objects.set(key, Buffer.from(body)); },
    async getObjectBuffer(key: string) {
      const body = objects.get(key);
      if (!body) throw new Error(`missing ${key}`);
      return body;
    },
    async getObjectStream(key: string) { return { stream: Readable.from([await storage.getObjectBuffer(key)]) }; },
    async listKeys(prefix: string) { return [...objects.keys()].filter(key => key.startsWith(prefix)); },
    async deletePrefix(prefix: string) {
      let removed = 0;
      for (const key of [...objects.keys()]) if (key.startsWith(prefix)) { objects.delete(key); removed += 1; }
      return removed;
    },
  };
  return { objects, storage: storage as unknown as StoragePort };
}

/** The PostgreSQL store's contract: a run is written only while it is running and, for `replace`, unchanged since read. */
function fakeTrailers(): GameTrailerStore & { current?: StoredGameTrailer; alive: boolean } {
  const runningNow = (runId: string) => store.current?.runId === runId && ['recording', 'composing', 'rendering'].includes(store.current.status);
  const store: GameTrailerStore & { current?: StoredGameTrailer; alive: boolean } = {
    alive: true,
    async read() { return store.current ? { ...store.current } : null; },
    async begin(_gameId, trailer) { store.current = trailer; return trailer; },
    async save(_gameId, trailer) { if (runningNow(trailer.runId)) store.current = trailer; },
    async replace(_gameId, expected, next) {
      if (!runningNow(expected.runId) || store.current!.updatedAt !== expected.updatedAt) return false;
      store.current = next;
      return true;
    },
    async ownerAlive() { return store.alive; },
    keepAlive() { return () => {}; },
    async remove() { store.current = undefined; },
  };
  return store;
}

function fakeMedia() {
  const kept = new Map<string, Buffer>();
  const media: GameMediaStore = {
    async keep(_gameId, name, file) { kept.set(name, await readFile(file)); },
    async read(_gameId, name) { return kept.get(name) ?? null; },
    async remove(_gameId, which) { for (const name of [...kept.keys()]) if (!which || which(name)) kept.delete(name); },
  };
  return { kept, media };
}

const EXPORT_ID = randomUUID();

function setup(overrides: Partial<CloudTrailerServices> = {}, shared?: { trailers: ReturnType<typeof fakeTrailers>; objects: Map<string, Buffer>; storage: StoragePort }) {
  const { objects, storage } = shared ?? fakeStorage();
  const trailers = shared?.trailers ?? fakeTrailers();
  const { kept, media } = fakeMedia();
  const calls: Record<string, unknown[]> = { enqueue: [], createProject: [], startExport: [] };
  const listeners = new Map<string, (event: unknown) => void>();
  let recordState: TrailerRecordJobState = 'pending';
  let exportState: { state: string; s3Key?: string; errorMessage?: string | null } = { state: 'running' };
  const services: CloudTrailerServices = {
    storage,
    runtimeRoot,
    async enqueueRecord(payload) { calls.enqueue.push(payload); },
    async recordJobState() { return recordState; },
    async createProject(ctx, input) {
      calls.createProject.push({ ctx, input });
      await new Promise(resolve => setTimeout(resolve, 5));
      return { projectId: 'project-1' };
    },
    async startExport(ctx, projectId, options) { calls.startExport.push({ ctx, projectId, options }); return { job: { id: EXPORT_ID } }; },
    async getExport() { return exportState as never; },
    authContext: o => ({ workspaceId: o.workspaceId, userId: o.userId, role: 'editor', scopes: ['projects:write', 'exports:write'], authMode: 'oidc', authMethod: 'pilot_turn' }),
    async subscribe(channel, onEvent) { listeners.set(channel, onEvent); return async () => { listeners.delete(channel); }; },
    ...overrides,
  };
  const runner = cloudTrailerRunner({ services, owner, trailers, media });
  return {
    runner, objects, storage, trailers, kept, calls, listeners,
    /** A status read, then the work it started in the background. */
    async read(job = trailers.current!) { await runner.advance(GAME, job); await runner.idle(); return trailers.current!; },
    setRecordState: (state: TrailerRecordJobState) => { recordState = state; },
    setExport: (value: typeof exportState) => { exportState = value; },
  };
}

async function gameDir() {
  const root = await mkdtemp(path.join(tmpdir(), 'trailer-test-'));
  const dir = path.join(root, 'games', GAME);
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  await writeFile(path.join(dir, 'game.json'), JSON.stringify({ title: 'Pop', cover: 'assets/cover.png' }));
  await writeFile(path.join(dir, 'index.html'), '<canvas></canvas>');
  await writeFile(path.join(dir, 'assets/cover.png'), 'png');
  return { root, dir };
}

const card = { title: 'Pop', description: 'Pop balloons', controls: 'Tap', genre: 'casual', orientation: 'landscape' } as never;
const recordingRun = (runId: string, updatedAt = new Date().toISOString()): StoredGameTrailer => ({ runId, status: 'recording', progress: 0, clips: [], updatedAt });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** What worker-render leaves beside the staged game once it has recorded it, and its write to the run. */
function workerRecorded(objects: Map<string, Buffer>, runId: string, trailers: ReturnType<typeof fakeTrailers>) {
  const prefix = gameTrailerStagingPrefix(owner.workspaceId, runId);
  objects.set(`${prefix}card.json`, Buffer.from(JSON.stringify({ publicId: GAME, mode: 'default', game: card })));
  for (const index of [1, 2, 3]) objects.set(`${prefix}trailer/clips/${runId}-${index}.mp4`, Buffer.from(`clip-${index}`));
  objects.set(`${prefix}cover.png`, Buffer.from('cover'));
  objects.set(`${prefix}recording.json`, Buffer.from(JSON.stringify({
    clips: [1, 2, 3].map(index => `trailer/clips/${runId}-${index}.mp4`), hasAudio: false, cover: { name: 'cover.png', path: 'assets/cover.png' },
  })));
  trailers.current = { ...trailers.current!, status: 'composing', progress: 0.4, updatedAt: new Date(Date.parse(trailers.current!.updatedAt) + 7).toISOString() };
}
const staged = (objects: Map<string, Buffer>, runId: string) => [...objects.keys()].filter(key => key.startsWith(gameTrailerStagingPrefix(owner.workspaceId, runId)));

test('start stages the game revision and its card under the run, queues its recording and moves on when the worker reports back', async () => {
  const { runner, objects, calls, trailers, listeners, setRecordState } = setup();
  const { root, dir } = await gameDir();
  const runId = randomUUID();
  try {
    trailers.current = recordingRun(runId);
    await runner.start({ gameId: GAME, publicId: GAME, runId, mode: 'playable_fail_close', game: card, gameDir: dir, job: trailers.current });
    const prefix = gameTrailerStagingPrefix(owner.workspaceId, runId);
    assert.deepEqual(staged(objects, runId).sort(), [`${prefix}card.json`, `${prefix}game/assets/cover.png`, `${prefix}game/game.json`, `${prefix}game/index.html`]);
    assert.equal(JSON.parse(objects.get(`${prefix}card.json`)!.toString()).mode, 'playable_fail_close');
    assert.deepEqual(calls.enqueue, [{ workspaceId: owner.workspaceId, runId, gameId: GAME, mode: 'playable_fail_close' }]);

    // Nobody reads the status: the worker's event alone composes the run and starts its export.
    workerRecorded(objects, runId, trailers);
    setRecordState('completed');
    listeners.get(gameTrailerRecordChannel(runId))!({ state: 'completed' });
    await runner.idle();
    assert.equal(trailers.current.status, 'rendering');
    assert.ok(listeners.has(jobChannel(EXPORT_ID)), 'the composing replica listens for the export');
    assert.ok(!listeners.has(gameTrailerRecordChannel(runId)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('start stages only the files the game is played from, its cover and its metadata without the Shelf binding', async () => {
  const { runner, objects, trailers } = setup();
  const { root, dir } = await gameDir();
  const runId = randomUUID();
  try {
    await writeFile(path.join(dir, 'game.json'), JSON.stringify({ title: 'Pop', cover: 'design/cover.png', shelfProjectId: 'shelf-1', shelfRevision: 'r1', shelfFiles: [], createRequest: 'c1' }));
    for (const file of ['design/cover.png', 'design/brief.md', 'publish/record.json', 'trailer/trailer.mp4', 'trailer/clips/old-1.mp4', 'assets/playtests/shot.png', '.env', 'assets/.cache/x', 'exports/game.zip']) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), 'private');
    }
    trailers.current = recordingRun(runId);
    await runner.start({ gameId: GAME, publicId: GAME, runId, mode: 'default', game: card, gameDir: dir, job: trailers.current });
    const prefix = gameTrailerStagingPrefix(owner.workspaceId, runId);
    assert.deepEqual(staged(objects, runId).sort(), [
      `${prefix}card.json`, `${prefix}game/assets/cover.png`, `${prefix}game/design/cover.png`, `${prefix}game/game.json`, `${prefix}game/index.html`,
    ]);
    assert.deepEqual(JSON.parse(objects.get(`${prefix}game/game.json`)!.toString()), { title: 'Pop', cover: 'design/cover.png' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed start leaves nothing staged and listens for nothing', async () => {
  const { runner, objects, listeners } = setup({ async enqueueRecord() { throw new Error('queue down'); } });
  const { root, dir } = await gameDir();
  const runId = randomUUID();
  try {
    await assert.rejects(runner.start({ gameId: GAME, publicId: GAME, runId, mode: 'default', game: card, gameDir: dir, job: recordingRun(runId) }), /queue down/);
    assert.equal(objects.size, 0);
    assert.equal(listeners.size, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a status read while the game is still being staged leaves the run recording', async () => {
  const { trailers, objects, read, setRecordState } = setup();
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  objects.set(`${gameTrailerStagingPrefix(owner.workspaceId, runId)}game/index.html`, Buffer.from('x'));
  setRecordState('missing');
  assert.equal((await read()).status, 'recording', 'the recording job is not queued yet');
  assert.equal(staged(objects, runId).length, 1, 'the staged game stays');
  // Staging a large game may outlast the grace window; the replica staging it keeps the run marked as worked on.
  trailers.current = recordingRun(runId, minutesAgo(11));
  assert.equal((await read()).status, 'recording', 'a run still being staged is not failed');
  assert.equal(staged(objects, runId).length, 1);
  // A run whose recording job never showed up, and that nobody stages any more, fails.
  trailers.alive = false;
  const failed = await read();
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /^Recording failed/);
  assert.equal(staged(objects, runId).length, 0);
});

test('a run stays alive while its recording job may still finish, and fails once the job failed', async () => {
  const { trailers, read, setRecordState } = setup();
  const runId = randomUUID();
  trailers.current = recordingRun(runId, '2026-01-01T00:00:00.000Z');
  assert.equal((await read()).status, 'recording');
  assert.notEqual(trailers.current.updatedAt, '2026-01-01T00:00:00.000Z', 'reading the status renews the run');
  setRecordState('failed');
  assert.equal((await read()).status, 'failed');
});

test('renewing a run read before the worker moved it on keeps the worker\'s state', async () => {
  const shared = { trailers: fakeTrailers(), ...fakeStorage() };
  const runId = randomUUID();
  let composing: StoredGameTrailer | undefined;
  // The job is still active when this replica looks, and the worker writes composing right after.
  const { runner, trailers } = setup({
    async recordJobState() { workerRecorded(shared.objects, runId, shared.trailers); composing = { ...shared.trailers.current! }; return 'pending'; },
  }, shared);
  trailers.current = recordingRun(runId);
  await runner.advance(GAME, trailers.current);
  await runner.idle();
  assert.deepEqual(trailers.current, composing);
});

test('two replicas reading a recorded run at once compose it once', async () => {
  const first = setup();
  const runId = randomUUID();
  first.trailers.current = recordingRun(runId);
  workerRecorded(first.objects, runId, first.trailers);
  const second = setup({}, { trailers: first.trailers, objects: first.objects, storage: first.storage });
  const seen = { ...first.trailers.current! };
  await Promise.all([first.runner.advance(GAME, seen), second.runner.advance(GAME, seen)]);
  await Promise.all([first.runner.idle(), second.runner.idle()]);
  assert.equal(first.calls.createProject.length + second.calls.createProject.length, 1);
  assert.equal(first.trailers.current!.status, 'rendering');
  assert.equal(first.trailers.current!.claimedAt, undefined);
});

test('a recorded run is composed into an editable project and rendered with the cloud export under run-scoped request IDs', async () => {
  const { trailers, objects, calls, read } = setup();
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  workerRecorded(objects, runId, trailers);
  const rendering = await read();
  assert.equal(rendering.status, 'rendering');
  assert.equal(rendering.projectId, 'project-1');
  assert.equal(rendering.exportJobId, EXPORT_ID);

  const [{ ctx, input }] = calls.createProject as Array<{ ctx: { authMethod: string; role: string }; input: { requestId: string; initialFiles: Array<{ path: string; data?: Buffer; content?: string }> } }>;
  assert.equal(ctx.role, 'editor');
  assert.equal(input.requestId, `trailer-${runId}`);
  const files = new Map(input.initialFiles.map(file => [file.path, file]));
  for (const name of ['index.html', 'compositions/title-card.html', 'compositions/end-card.html', 'trailer.json', 'hyperframes.json', 'motion-project.json', 'assets/gsap.min.js', 'assets/cover.png']) {
    assert.ok(files.has(name), name);
  }
  assert.deepEqual([1, 2, 3].map(index => files.get(`assets/gameplay-${index}.mp4`)?.data?.toString()), ['clip-1', 'clip-2', 'clip-3']);
  const hyperframes = JSON.parse(files.get('hyperframes.json')!.content!);
  const [{ projectId, options }] = calls.startExport as Array<{ projectId: string; options: { requestId: string; expected: Record<string, unknown> } }>;
  assert.equal(projectId, 'project-1');
  assert.equal(options.requestId, `trailer-${runId}`);
  assert.deepEqual(options.expected, { width: hyperframes.width, height: hyperframes.height, fps: 30, duration: hyperframes.duration, audio: 'silent' });
});

test('a step that fails in a way a later try may get past is tried again, and fails the run only after ten minutes', async () => {
  let exportError: Error | undefined = new Error('connect ETIMEDOUT');
  const { trailers, objects, read, setExport } = setup({ async getExport() { if (exportError) throw exportError; return { state: 'running' } as never; } });
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  workerRecorded(objects, runId, trailers);
  trailers.current = { ...trailers.current, status: 'rendering', projectId: 'project-1', exportJobId: EXPORT_ID };
  const retrying = await read();
  assert.equal(retrying.status, 'rendering');
  assert.equal(retrying.retrying?.step, 'rendering');
  assert.ok(staged(objects, runId).length > 0, 'the staged copy stays for the next try');
  exportError = undefined;
  assert.equal((await read()).retrying, undefined, 'a later success clears it');
  exportError = new Error('connect ETIMEDOUT');
  // Failures an earlier step left behind do not count against this one.
  trailers.current = { ...trailers.current, retrying: { step: 'recording', since: minutesAgo(11) } };
  assert.equal((await read()).status, 'rendering');
  trailers.current = { ...trailers.current, retrying: { step: 'rendering', since: minutesAgo(11) } };
  const failed = await read();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Rendering failed: connect ETIMEDOUT');
  void setExport;
});

test('a refused request fails the run at once', async () => {
  const refused = Object.assign(new Error('Project files are invalid'), { status: 400 });
  const { trailers, objects, read } = setup({ async createProject() { throw refused; } });
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  workerRecorded(objects, runId, trailers);
  const failed = await read();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Composing failed: Project files are invalid');
  assert.equal(staged(objects, runId).length, 0);
});

test('a finished export is kept with the game in Shelf, earlier clips are dropped and the staged copy is removed', async () => {
  const { runner, trailers, objects, kept, listeners, read, setExport } = setup();
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  workerRecorded(objects, runId, trailers);
  kept.set('trailer/clips/old-run-1.mp4', Buffer.from('old'));
  assert.equal((await read()).status, 'rendering');
  assert.equal((await read()).status, 'rendering', 'a running export keeps the run rendering');

  objects.set(`workspaces/${owner.workspaceId}/exports/${EXPORT_ID}/trailer.mp4`, Buffer.from('mp4'));
  setExport({ state: 'completed', s3Key: `workspaces/${owner.workspaceId}/exports/${EXPORT_ID}/trailer.mp4` });
  // Progress events do not move the run on; the export's end does.
  listeners.get(jobChannel(EXPORT_ID))!({ state: 'running', progress: 40 });
  await runner.idle();
  assert.equal(trailers.current.status, 'rendering');
  listeners.get(jobChannel(EXPORT_ID))!({ state: 'completed' });
  await runner.idle();
  const ready = trailers.current;
  assert.equal(ready.status, 'ready');
  // The file name stays fixed, so the run ID versions the URL: a CDN copy of an earlier run is never served (OPEND-6533).
  assert.equal(ready.videoUrl, `/motion-api/games/${GAME}/trailer/video?run=${runId}`);
  assert.deepEqual(ready.clips, [1, 2, 3].map(index => `/motion-api/games/${GAME}/trailer/clips/${runId}-${index}`));
  assert.equal(ready.exportJobId, undefined);
  assert.equal(kept.get('trailer/trailer.mp4')?.toString(), 'mp4');
  assert.ok(!kept.has('trailer/clips/old-run-1.mp4'));
  assert.equal(staged(objects, runId).length, 0);
  assert.equal(listeners.size, 0, 'nothing is listened to once the run ended');
});

test('a range read discards a replacement MP4 if the recording changed during the read', async () => {
  const videoUrl = `/motion-api/games/${GAME}/trailer/video?run=${randomUUID()}`;
  let current = videoUrl;
  const response = await serveCloudTrailerMedia({
    async trailer() {
      return { status: 'ready', videoUrl: current, updatedAt: new Date().toISOString() };
    },
    async staticFile() {
      current = `/motion-api/games/${GAME}/trailer/video?run=${randomUUID()}`;
      return { data: Buffer.from('replacement video'), mime: 'video/mp4' };
    },
  }, GAME, new Request(new URL(videoUrl, 'https://studio.example.test'), { headers: { Range: 'bytes=1-4' } }));
  assert.notEqual(current, videoUrl);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
});

test('an export that ends while a status read is moving the run on still moves it on', async () => {
  let releaseRead: () => void = () => {};
  let exportState = { state: 'running' } as { state: string; s3Key?: string };
  let reads = 0;
  const { runner, trailers, objects, listeners } = setup({
    async getExport() {
      reads += 1;
      // The first read is slow; the export ends while it is under way.
      if (reads === 1) await new Promise<void>(resolve => { releaseRead = resolve; });
      return exportState as never;
    },
  });
  const runId = randomUUID();
  trailers.current = recordingRun(runId);
  workerRecorded(objects, runId, trailers);
  trailers.current = { ...trailers.current, status: 'rendering', projectId: 'project-1', exportJobId: EXPORT_ID };
  await runner.advance(GAME, trailers.current);
  await new Promise(resolve => setImmediate(resolve));
  objects.set(`workspaces/${owner.workspaceId}/exports/${EXPORT_ID}/trailer.mp4`, Buffer.from('mp4'));
  exportState = { state: 'completed', s3Key: `workspaces/${owner.workspaceId}/exports/${EXPORT_ID}/trailer.mp4` };
  // This replica did not compose the run, so it only hears the export end through a status read in progress.
  assert.equal(listeners.size, 0);
  await runner.advance(GAME, trailers.current);
  releaseRead();
  await runner.idle();
  assert.equal(trailers.current.status, 'ready');
});

test('a failed export fails the run with its reason', async () => {
  const { trailers, read, setExport } = setup();
  const runId = randomUUID();
  trailers.current = { ...recordingRun(runId), status: 'rendering', projectId: 'project-1', exportJobId: EXPORT_ID };
  setExport({ state: 'failed', errorMessage: 'verification failed' });
  const failed = await read();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Rendering failed: verification failed');
});
