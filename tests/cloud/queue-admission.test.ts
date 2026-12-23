import assert from 'node:assert/strict';
import { it } from 'node:test';
import { EventEmitter } from 'node:events';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Database } from '../../src/db/client.ts';
import { addQueueJob } from '../../src/infra/queue-admission.ts';
import { RedisReplyLost } from '../../src/infra/redis-client.ts';

function fixture(name = 'generate_media') {
  const row = { state: 'queued', kind: 'media_generate', stage: 'queued', savePending: false } as Record<string, unknown>;
  const state = { adds: 0, reads: 0, exists: false, reconnect: true, error: new RedisReplyLost() as Error };
  const client = Object.assign(new EventEmitter(), {
    status: 'ready', stream: {}, info: async () => 'role:master\r\n',
  });
  const queue = {
    async add(_name: string, _data: object, { jobId }: { jobId: string }) {
      assert.equal(jobId, 'stable');
      if (++state.adds === 1) {
        if (state.reconnect) client.stream = {};
        throw state.error;
      }
      return { id: jobId };
    },
    async getJob(id: string) {
      assert.equal(id, 'stable');
      return state.exists ? { id } : undefined;
    },
  };
  const query = {
    select: () => query, from: () => query, where: () => query,
    async limit() { state.reads++; return [row]; },
  };
  const run = (jobId = 'stable') => addQueueJob({
    name, options: { jobId: 'stable' }, data: { jobId, workspaceId: 'tenant' },
    client: client as unknown as Redis, queue: queue as unknown as Queue, db: query as unknown as Database,
  });
  return { row, client, queue, state, run };
}

for (const name of ['generate_media', 'resume_generation', 'retry_save_generation', 'export_render',
  'freeze_frame', 'loudness_normalize', 'upload_commit', 'url_fetch']) {
  it(`keeps the existing ${name} admission and does not invoke rollback on lost replies`, async () => {
    const { state, run } = fixture(name);
    state.exists = true;
    assert.equal((await run())?.id, 'stable');
    assert.equal(state.reads, 0);
    assert.equal(state.adds, 1);
    state.adds = 0;
    state.exists = false;
    await run();
    assert.equal(state.adds, name === 'generate_media' ? 2 : 1);
  });
}

it('does not replay claimed, settled, remote, deleted or ambiguous jobs', async () => {
  for (const patch of [{ state: 'running' }, { state: 'completed' }, { remoteId: 'upstream' },
    { deleted: new Date() }, { claim: 'claimed' }, { started: new Date() }, { kind: 'other' },
    { terminal: new Date() }, { savePending: true }, { stage: 'saving' }]) {
    const { row, state, run } = fixture();
    Object.assign(row, patch);
    await run();
    assert.equal(state.adds, 1);
  }
  for (const failure of ['replica', 'read error', 'repair rejected']) {
    const { client, state, queue, run } = fixture();
    if (failure === 'replica') client.info = async () => 'role:slave\r\n';
    if (failure === 'read error') queue.getJob = async () => { throw new Error('offline'); };
    if (failure === 'repair rejected') queue.add = async () => { client.stream = {}; state.adds++; throw state.error; };
    assert.equal(await run(), undefined);
    assert.equal(state.adds, failure === 'repair rejected' ? 2 : 1);
  }
});

it('keeps the existing rejection path for a definite rejection', async () => {
  const { state, run } = fixture();
  state.error = new Error('OOM');
  await assert.rejects(run(), /OOM/);
  assert.equal(state.reads, 0);
});

it('bounds reconnection and removes the ready listener without late dispatch', async t => {
  const { client, state, run } = fixture();
  client.status = 'reconnecting';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = run();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3001);
  await pending;
  assert.equal(client.listenerCount('ready'), 0);
  assert.equal(state.adds, 1);
});

it('bounds a pending add without ever issuing a second add', async t => {
  const { queue, state, run } = fixture();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  queue.add = async () => { state.adds++; return new Promise<never>(() => {}); };
  const pending = run();
  t.mock.timers.tick(10001);
  assert.equal(await pending, undefined);
  assert.equal(state.reads, 0);
  assert.equal(state.adds, 1);
});

it('keeps the success path to one add without inspecting Redis or PostgreSQL', async () => {
  const { queue, state, client, run } = fixture('export_render');
  queue.add = async () => { state.adds++; return { id: 'stable' }; };
  client.info = queue.getJob = async () => { throw new Error('unexpected lookup'); };
  assert.equal((await run())?.id, 'stable');
  assert.equal(state.adds, 1);
  assert.equal(state.reads, 0);
});

it('requires a new primary socket that stays ready and a matching fixed ID', async () => {
  for (const reason of ['same', 'changed', 'closed', 'id', 'no role', 'replica']) {
    const { state, client, run } = fixture('generate_media');
    state.reconnect = reason !== 'same';
    client.info = async () => {
      if (reason === 'changed') client.stream = {};
      if (reason === 'closed') client.status = 'reconnecting';
      if (reason === 'no role') return '';
      return reason === 'replica' ? 'role:slave\r\n' : 'role:master\r\n';
    };
    await run(reason === 'id' ? 'different' : 'stable');
    assert.equal(state.adds, 1, reason);
  }
});

it('does not dispatch after a queue lookup outlives its budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { queue, state, run } = fixture('generate_media');
  const late = Promise.withResolvers<undefined>();
  queue.getJob = () => late.promise;
  const pending = run();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3001);
  await pending;
  late.resolve(undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.adds, 1);
});

it('reads the durable state after checking a removed queue record', async () => {
  const { row, queue, state, run } = fixture();
  queue.getJob = async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.reads, 0);
    row.state = 'completed';
    return undefined;
  };
  await run();
  assert.equal(state.reads, 1);
  assert.equal(state.adds, 1);
});
