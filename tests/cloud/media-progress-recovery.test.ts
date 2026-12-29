import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { RedisEventBus } from '../../src/infra/redis.ts';
import { setImmediate } from 'node:timers/promises';
import { it, type TestContext } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { DisklessStudioDeps } from '../../src/studio/context.ts';
import { createStudioMediaRoutes } from '../../src/studio/routes/media.ts';

function progressPath(app: ReturnType<typeof createStudioMediaRoutes>, id: string) {
  const path = app.routes.find(route => route.path.endsWith('/media-jobs/:jobId/progress'))!.path;
  return path.replace(':jobId', id);
}

async function fixture(t: TestContext, mode: 'live' | 'pending' | 'failed' = 'live') {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const id = randomUUID(), workspaceId = randomUUID();
  const row = { id, workspaceId, state: 'running', stage: 'saving', progress: 42 };
  const queries: string[] = [];
  let read: () => Promise<unknown[]> = async () => [row];
  let publish!: (message: unknown) => void;
  const unsubscribe = t.mock.fn(async () => {});
  const pending = Promise.withResolvers<typeof unsubscribe>();
  const deps = {
    resolveAuth: () => ({ workspaceId, scopes: ['projects:read'], role: 'owner' }),
    db: { select: () => ({ from: () => ({ where: (condition: SQL) => {
      const { sql, params } = new PgDialect().sqlToQuery(condition);
      assert.deepEqual(params, [workspaceId, id]);
      queries.push(sql);
      return read();
    } }) }) },
    eventBus: { subscribe: async (_channel: string, listener: typeof publish) => {
      publish = listener;
      if (mode === 'pending') return pending.promise;
      if (mode === 'failed') throw new Error('subscription unavailable');
      return unsubscribe;
    } },
  } as unknown as DisklessStudioDeps;
  const app = createStudioMediaRoutes(deps);
  const response = await app.request(progressPath(app, id));
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const chunks: string[] = [];
  const stream = (async () => {
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      chunks.push(part.value);
    }
  })();
  await setImmediate();
  const events = () => chunks.join('').split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  const tick = async () => { t.mock.timers.tick(20_000); await setImmediate(); };
  t.after(async () => { await reader.cancel(); await stream; });
  return { id, workspaceId, pending, queries, reader, unsubscribe, publish, events, tick, setRead(fn: typeof read) { read = fn; } };
}

for (const state of ['completed', 'failed', 'cancelled']) {
  it(`recovers a missing ${state} event at the next heartbeat and stops reading`, async t => {
    const f = await fixture(t);
    const row = { state, progress: 100, stage: state, resultJson: { ok: true }, errorMessage: null };
    f.setRead(async () => [row]);
    await f.tick();
    assert.equal(f.events().length, 2);
    assert.deepEqual(f.events()[1], { jobId: f.id, state, progress: 100, stage: state, result: { ok: true }, error: null });
    assert.equal(f.unsubscribe.mock.callCount(), 1);
    await f.tick();
    assert.equal(f.queries.length, 2);
    assert.equal(f.queries[0], f.queries[1]);
  });
}

it('keeps a single read in flight and lets a live terminal event win the race', async t => {
  const f = await fixture(t);
  const pending = Promise.withResolvers<unknown[]>();
  f.setRead(() => pending.promise);
  await f.tick();
  await f.tick();
  assert.equal(f.queries.length, 2);
  f.publish({ workspaceId: randomUUID(), state: 'failed' });
  f.publish({ workspaceId: f.workspaceId, jobId: f.id, state: 'completed' });
  pending.resolve([{ state: 'failed' }]);
  await setImmediate();
  assert.deepEqual(f.events().map(e => e.state), ['running', 'completed']);
  assert.equal(f.unsubscribe.mock.callCount(), 1);
});

it('recovers after a read error and closes without disclosing missing or deleted rows', async t => {
  const f = await fixture(t);
  f.setRead(async () => { throw new Error('temporary'); });
  await f.tick();
  f.setRead(async () => [{ state: 'running' }]);
  await f.tick();
  f.setRead(async () => []);
  await f.tick();
  assert.equal(f.events().length, 1);
  assert.equal(f.queries.length, 4);
  assert.match(f.queries[0], /deleted_at.*is null/i);
  assert.equal(f.unsubscribe.mock.callCount(), 1);
});

it('stops checks on client disconnect and ignores late results', async t => {
  const f = await fixture(t);
  const pending = Promise.withResolvers<unknown[]>();
  f.setRead(() => pending.promise);
  await f.tick();
  await f.reader.cancel();
  await setImmediate();
  pending.resolve([{ state: 'completed' }]);
  await f.tick();
  assert.equal(f.events().length, 1);
  assert.equal(f.queries.length, 2);
  assert.equal(f.unsubscribe.mock.callCount(), 1);
});

it('drops publications with no workspace, no job, or a different workspace or job', async t => {
  const f = await fixture(t);
  for (const ids of [{ jobId: f.id }, { workspaceId: f.workspaceId },
    { jobId: randomUUID(), workspaceId: f.workspaceId }, { jobId: f.id, workspaceId: randomUUID() }]) {
    f.publish({ ...ids, state: 'failed' });
  }
  await setImmediate();
  assert.equal(f.events().length, 1);
  f.publish({ workspaceId: f.workspaceId, jobId: f.id, state: 'completed' });
  await setImmediate();
  assert.equal(f.events()[1].state, 'completed');
});

for (const mode of ['pending', 'failed'] as const) {
  it(`recovers a terminal state even when subscription is ${mode}`, async t => {
    const f = await fixture(t, mode);
    f.setRead(async () => [{ state: 'completed' }]);
    await f.tick();
    assert.deepEqual(f.events().map(e => e.state), ['running', 'completed']);
    f.pending.resolve(f.unsubscribe);
    await f.tick();
    assert.equal(f.queries.length, 2);
    assert.equal(f.unsubscribe.mock.callCount(), mode === 'pending' ? 1 : 0);
  });
}

it('closes on a matching deletion without sending deleted data', async t => {
  const f = await fixture(t);
  f.publish({ jobId: f.id, workspaceId: f.workspaceId, state: 'deleted', resultJson: { hidden: true } });
  await setImmediate();
  await f.tick();
  assert.equal(f.events().length, 1);
  assert.equal(f.queries.length, 1);
  assert.equal(f.unsubscribe.mock.callCount(), 1);
});

for (const phase of ['before first frame', 'during first frame', 'before subscription ACK', 'after subscription ACK']) {
  it(`releases media listeners and timers on disconnect ${phase}`, async t => {
    const id = randomUUID(), workspaceId = randomUUID();
    const ack = Promise.withResolvers<void>();
    t.mock.method(Redis.prototype, 'connect', async () => {});
    const subscribe = t.mock.method(Redis.prototype, 'subscribe', () => ack.promise);
    const unsubscribe = t.mock.method(Redis.prototype, 'unsubscribe', async () => {});
    t.mock.method(Redis.prototype, 'quit', async () => 'OK');
    const eventBus = new RedisEventBus('redis://127.0.0.1');
    t.after(() => eventBus.close());
    const { channels } = eventBus as unknown as { channels: Map<string, unknown> };
    const start = t.mock.method(globalThis, 'setInterval');
    const stop = t.mock.method(globalThis, 'clearInterval');
    t.after(() => { for (const call of start.mock.calls) clearInterval(call.result); });
    const app = createStudioMediaRoutes({
      resolveAuth: () => ({ workspaceId, scopes: ['projects:read'], role: 'owner' }),
      db: { select: () => ({ from: () => ({ where: async () => [{ id, state: 'running' }] }) }) },
      eventBus,
    } as unknown as DisklessStudioDeps);
    const controller = new AbortController();
    if (phase === 'before first frame') controller.abort();
    const response = await app.request(progressPath(app, id), { signal: controller.signal });
    const early = phase.endsWith('first frame');
    if (!early) {
      if (phase === 'after subscription ACK') ack.resolve();
      await setImmediate();
      assert.equal(channels.size, 1);
      assert.equal(start.mock.callCount(), 1);
    }
    await response.body!.cancel();
    await setImmediate();
    assert.equal(channels.size, 0);
    assert.equal(subscribe.mock.callCount(), early ? 0 : 1);
    assert.equal(unsubscribe.mock.callCount(), early ? 0 : 1);
    assert.equal(start.mock.callCount(), early ? 0 : 1);
    assert.deepEqual(stop.mock.calls.map(call => call.arguments[0]), start.mock.calls.map(call => call.result));
    ack.resolve();
    await setImmediate();
    assert.equal(channels.size, 0);
    assert.equal(unsubscribe.mock.callCount(), early ? 0 : 1);
  });
}
