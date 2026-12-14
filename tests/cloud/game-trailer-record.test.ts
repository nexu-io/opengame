// Cloud game trailers (OPEND-6533): worker-render records the game revision the api staged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { StoragePort } from '../../src/contracts/storage.ts';
import { renderExportJobSchemas } from '../../src/contracts/jobs.ts';
import { gameTrailerRecordJobId } from '../../src/infra/queues.ts';
import { gameTrailerRecordChannel } from '../../src/infra/redis.ts';
import { gameTrailerStagingPrefix } from '../../src/infra/storage.ts';
import { processGameTrailerRecordJob, type RecordGameTrailerFn } from '../../src/workers/game-trailer-record.ts';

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
    async listKeys(prefix: string) { return [...objects.keys()].filter(key => key.startsWith(prefix)); },
    async deletePrefix(prefix: string) {
      let removed = 0;
      for (const key of [...objects.keys()]) if (key.startsWith(prefix)) { objects.delete(key); removed += 1; }
      return removed;
    },
  };
  return { objects, storage: storage as unknown as StoragePort };
}

test('the record job has one queue ID per run and records in the default mode unless asked', () => {
  assert.equal(gameTrailerRecordJobId('run-1'), 'trailer__run-1');
  assert.equal(renderExportJobSchemas.game_trailer_record.parse({ workspaceId: owner.workspaceId, runId: randomUUID(), gameId: GAME }).mode, 'default');
  assert.throws(() => renderExportJobSchemas.game_trailer_record.parse({ workspaceId: owner.workspaceId, runId: 'not-a-uuid', gameId: GAME }));
});

test('worker-render records the staged revision and leaves clips, cover and a manifest beside it', async () => {
  const { objects, storage } = fakeStorage();
  const runId = randomUUID();
  const prefix = gameTrailerStagingPrefix(owner.workspaceId, runId);
  objects.set(`${prefix}game/game.json`, Buffer.from(JSON.stringify({ title: 'Pop' })));
  objects.set(`${prefix}game/index.html`, Buffer.from('<canvas></canvas>'));
  const work = await mkdtemp(path.join(tmpdir(), 'trailer-worker-'));
  const seen: Array<Parameters<RecordGameTrailerFn>[0]> = [];
  const finished: unknown[] = [];
  const record: RecordGameTrailerFn = async input => {
    seen.push(input);
    await mkdir(path.join(work, 'trailer/clips'), { recursive: true });
    for (const index of [1, 2]) await writeFile(path.join(work, `trailer/clips/${runId}-${index}.mp4`), `clip-${index}`);
    await writeFile(path.join(work, 'poster.png'), 'poster');
    return { root: work, clips: [1, 2].map(index => `trailer/clips/${runId}-${index}.mp4`), hasAudio: true, cover: { file: path.join(work, 'poster.png'), path: 'assets/cover.png' }, dispose: () => rm(work, { recursive: true, force: true }) };
  };
  const logger = { warn() {} } as never;
  const events: Array<{ channel: string; payload: unknown }> = [];
  const eventBus = { async publish(channel: string, payload: unknown) { events.push({ channel, payload }); return 1; } };
  try {
    const result = await processGameTrailerRecordJob(
      { db: {} as never, storage, logger, eventBus, recordGameTrailerFn: record, finishRecording: async (_db, run, outcome) => { finished.push({ run, outcome }); return true; } },
      { workspaceId: owner.workspaceId, runId, gameId: GAME, mode: 'default' },
    );
    assert.deepEqual(result, { clips: 2 });
    assert.deepEqual(seen[0].files, [{ path: 'index.html' }], 'game.json is the metadata, not a game file');
    assert.deepEqual(seen[0].metadata, { title: 'Pop' });
    assert.equal(objects.get(`${prefix}trailer/clips/${runId}-2.mp4`)?.toString(), 'clip-2');
    assert.equal(objects.get(`${prefix}cover.png`)?.toString(), 'poster');
    assert.deepEqual(JSON.parse(objects.get(`${prefix}recording.json`)!.toString()), {
      clips: [1, 2].map(index => `trailer/clips/${runId}-${index}.mp4`), hasAudio: true, cover: { name: 'cover.png', path: 'assets/cover.png' },
    });
    assert.deepEqual(finished, [{ run: { workspaceId: owner.workspaceId, runId }, outcome: {} }]);
    assert.deepEqual(events, [{ channel: gameTrailerRecordChannel(runId), payload: { state: 'completed' } }], 'the api replica that follows the run hears of it');
    assert.equal(objects.has(`${prefix}recording.json`), true, 'a run moved on to composing keeps its recording');

    // A run that stopped recording meanwhile (failed by the api, or replaced) is never composed: nothing of it stays.
    await processGameTrailerRecordJob(
      { db: {} as never, storage, logger, eventBus, recordGameTrailerFn: record, finishRecording: async () => false },
      { workspaceId: owner.workspaceId, runId, gameId: GAME, mode: 'default' },
    );
    assert.equal([...objects.keys()].filter(key => key.startsWith(prefix)).length, 0);
    objects.set(`${prefix}game/game.json`, Buffer.from(JSON.stringify({ title: 'Pop' })));

    // A recording that fails fails the run, so the trailer shows why.
    const failures: unknown[] = [];
    const failing: RecordGameTrailerFn = async () => { throw new Error('No usable Chromium sandbox'); };
    await assert.rejects(processGameTrailerRecordJob(
      { db: {} as never, storage, logger, eventBus, recordGameTrailerFn: failing, finishRecording: async (_db, run, outcome) => { failures.push({ run, outcome }); return true; } },
      { workspaceId: owner.workspaceId, runId, gameId: GAME, mode: 'default' },
    ), /Chromium sandbox/);
    assert.deepEqual(failures, [{ run: { workspaceId: owner.workspaceId, runId }, outcome: { error: 'Recording failed: No usable Chromium sandbox' } }]);
    assert.equal([...objects.keys()].filter(key => key.startsWith(prefix)).length, 0, 'a failed run is never composed, so its staged copy goes');
    assert.deepEqual(events.at(-1), { channel: gameTrailerRecordChannel(runId), payload: { state: 'failed' } });

    // A completion write that errors may still have committed: the recording stays for the api, which reads the run
    // once this job ends and either composes it or fails it and removes the staged copy.
    objects.set(`${prefix}game/game.json`, Buffer.from(JSON.stringify({ title: 'Pop' })));
    const writes: unknown[] = [];
    await assert.rejects(processGameTrailerRecordJob(
      { db: {} as never, storage, logger, eventBus, recordGameTrailerFn: record, finishRecording: async (_db, run, outcome) => { writes.push({ run, outcome }); throw new Error('Connection terminated unexpectedly'); } },
      { workspaceId: owner.workspaceId, runId, gameId: GAME, mode: 'default' },
    ), /Connection terminated/);
    assert.deepEqual(writes, [{ run: { workspaceId: owner.workspaceId, runId }, outcome: {} }], 'a successful recording is not marked failed');
    assert.equal(objects.has(`${prefix}recording.json`), true, 'the recording stays for the api to compose or clean up');
    assert.equal(objects.get(`${prefix}trailer/clips/${runId}-1.mp4`)?.toString(), 'clip-1');
    assert.deepEqual(events.at(-1), { channel: gameTrailerRecordChannel(runId), payload: { state: 'completed' } });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
