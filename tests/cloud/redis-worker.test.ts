import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { it, type TestContext } from 'node:test';
import { ConnectionClosedError, Job, UnrecoverableError, type MinimalQueue } from 'bullmq';
import { Redis, ReplyError } from 'ioredis';
import { buildRedisOptions } from '../../src/infra/redis-client.ts';
import { RedisWorker } from '../../src/infra/redis-worker.ts';

it('pins the queue and client versions whose disconnect behavior is exercised', () => {
  const load = createRequire(import.meta.url);
  assert.equal(load('bullmq/package.json').version, '5.81.5');
  assert.equal(load('ioredis/package.json').version, '5.11.1');
});

class TestWorker extends RedisWorker {
  static get jobType() { return this.prototype.Job; }
}

function fixture(t: TestContext) {
  const redis = new Redis({ lazyConnect: true, ...buildRedisOptions('bullmq') });
  t.after(() => redis.disconnect());
  const errors: Error[] = [];
  const queue = {
    toKey: (key: string) => key, opts: { connection: redis }, scripts: {},
    emit: (_event: string, error: Error) => errors.push(error),
  } as unknown as MinimalQueue;
  const job = new TestWorker.jobType(queue, 'work', {});
  const demotion = new ReplyError('READONLY replica');
  assert.equal(redis.options.reconnectOnError?.(demotion), true);
  const disconnect = t.mock.method(redis, 'disconnect', () => {});
  const reconnect = (primary: boolean) => {
    redis.stream = new Socket();
    redis.status = 'ready';
    t.mock.method(redis, 'info', async () => primary ? 'role:master\r\n' : 'role:slave\r\n');
  };
  reconnect(false);
  return { job, errors, demotion, disconnect, reconnect };
}

it('only retries settlement on a new primary and leaves the processor alone', async t => {
  const { job, demotion, disconnect, reconnect } = fixture(t);
  const submit = t.mock.method(Job.prototype, 'moveToCompleted', async () => {});
  submit.mock.mockImplementationOnce(async () => { throw demotion; });
  const complete = () => job.moveToCompleted('ok', 'lock');
  await assert.rejects(complete(), ConnectionClosedError);
  await assert.rejects(complete(), ConnectionClosedError);
  reconnect(false);
  await assert.rejects(complete(), ConnectionClosedError);
  assert.equal(disconnect.mock.callCount(), 2);
  assert.equal(submit.mock.callCount(), 1);
  reconnect(true);
  await complete();
  assert.equal(submit.mock.callCount(), 2);
});

it('reports a bounded settlement failure when no writable endpoint returns', async t => {
  const { job, demotion, errors } = fixture(t);
  const submit = t.mock.method(Job.prototype, 'moveToFailed', async () => { throw demotion; });
  const fail = () => job.moveToFailed(new Error('business failure'), 'lock');
  for (let i = 0; i < 3; i++) await assert.rejects(fail(), ConnectionClosedError);
  await assert.rejects(fail(), UnrecoverableError);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(errors.length, 1);
});

it('does not classify application exceptions or unrelated server errors as demotions', async t => {
  const { job } = fixture(t);
  const submit = t.mock.method(Job.prototype, 'moveToCompleted');
  for (const error of [new Error('READONLY replica'), new ReplyError('READONLY replica'), new ReplyError('OOM')]) {
    submit.mock.mockImplementationOnce(async () => { throw error; });
    await assert.rejects(job.moveToCompleted('ok', 'lock'), cause => cause === error);
  }
});

it('settles without claiming a second job in the same potentially lost reply', async t => {
  const { job } = fixture(t);
  const complete = t.mock.method(Job.prototype, 'moveToCompleted', async () => {});
  const fail = t.mock.method(Job.prototype, 'moveToFailed', async () => {});
  await job.moveToCompleted('ok', 'token', true);
  await job.moveToFailed(new Error('failed'), 'token', true);
  assert.equal(complete.mock.calls[0].arguments[2], false);
  assert.equal(fail.mock.calls[0].arguments[2], false);
});

it('defers a low-disk render across a demotion without entering the renderer', async t => {
  const { RENDER_DELAYED, runWithRenderScratch } = await import('../../src/workers/render-scratch.ts');
  const { createLogger } = await import('../../src/infra/logger.ts');
  const { job, demotion, reconnect } = fixture(t);
  const move = t.mock.method(Job.prototype, 'moveToDelayed', async () => {});
  move.mock.mockImplementationOnce(async () => { setImmediate(() => reconnect(true)); throw demotion; });
  const result = await runWithRenderScratch(job, 'lease', 1, createLogger({ level: 'error', sink: () => {} }),
    async () => assert.fail('unexpected render'), true,
    async () => ({ free: 0, used: 0, available: 0, low: true }));
  assert.equal(result, RENDER_DELAYED);
  assert.equal(move.mock.callCount(), 2);
  assert.deepEqual(move.mock.calls[0].arguments, move.mock.calls[1].arguments);
});
