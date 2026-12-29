import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { monitorPublisher } from '../../src/infra/redis-publisher.ts';
import { setImmediate } from 'node:timers/promises';
import { it, type TestContext } from 'node:test';
import { Redis } from 'ioredis';
import { RedisEventBus } from '../../src/infra/redis.ts';

function publisher(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  t.mock.method(Redis.prototype, 'connect', async () => {});
  const bus = new RedisEventBus('redis://127.0.0.1');
  const { pub, sub } = bus as unknown as { pub: Redis; sub: Redis };
  pub.status = 'ready';
  t.mock.method(pub, 'quit', async () => 'OK');
  t.mock.method(sub, 'quit', async () => 'OK');
  const disconnect = t.mock.method(pub, 'disconnect', () => {});
  const subscriber = t.mock.method(sub, 'disconnect', () => {});
  const info = t.mock.method(pub, 'info', async () => 'role:slave\r\n');
  async function tick(ms: number) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  return { info, tick, disconnect, subscriber, bus, pub, sub };
}

it('backs off and caps publisher reconnects on stale DNS without disrupting subscriptions', async t => {
  const { info, tick, disconnect, subscriber, bus } = publisher(t);
  for (const ms of [2000, 4000, 8000, 16000]) await tick(ms);
  assert.equal(disconnect.mock.callCount(), 4);
  await tick(59999);
  assert.equal(info.mock.callCount(), 4);
  info.mock.mockImplementation(async () => 'role:master\r\n');
  await tick(1);
  await tick(2000);
  assert.equal(info.mock.callCount(), 6);
  assert.equal(disconnect.mock.callCount(), 4);
  assert.equal(subscriber.mock.callCount(), 0);
  await bus.close();
  await tick(60000);
  assert.equal(info.mock.callCount(), 6);
});

it('ignores failed, incomplete, late and post-close role probes', async t => {
  const { info, tick, disconnect, bus } = publisher(t);
  info.mock.mockImplementationOnce(async () => { throw new Error('INFO unavailable'); });
  await tick(2000);
  info.mock.mockImplementationOnce(async () => 'other_role:slave\r\n');
  await tick(2000);
  const late = Promise.withResolvers<string>();
  info.mock.mockImplementationOnce(() => late.promise);

  await tick(2000);
  await tick(1001);
  late.resolve('role:slave\r\n');
  await setImmediate();
  const pending = Promise.withResolvers<string>();
  info.mock.mockImplementationOnce(() => pending.promise);
  await tick(2000);
  await bus.close();
  pending.resolve('role:slave\r\n');
  await tick(60000);
  assert.equal(info.mock.callCount(), 4);
  assert.equal(disconnect.mock.callCount(), 0);
});

it('times out INFO once per stuck socket and resumes on a new connection', async t => {
  const { pub, info, tick, disconnect, bus } = publisher(t);
  const stuck = Promise.withResolvers<string>();
  info.mock.mockImplementationOnce(() => stuck.promise);
  await tick(2000);
  await tick(1000);
  await tick(2000);
  assert.equal(info.mock.callCount(), 1);
  assert.equal(disconnect.mock.callCount(), 0);
  pub.stream = new (await import('node:net')).Socket();
  await tick(2000);
  assert.equal(info.mock.callCount(), 1);
  stuck.resolve('role:slave\r\n');
  await tick(100);
  assert.equal(disconnect.mock.callCount(), 0);
  await tick(1900);
  assert.equal(info.mock.callCount(), 2);
  assert.equal(disconnect.mock.callCount(), 1);
  await bus.close();
});

it('keeps a relaying replica and moves a stranded subscriber when the primary has no replicas', async t => {
  const { pub, sub, info, tick, disconnect, subscriber, bus } = publisher(t);
  pub.stream = { remoteAddress: '127.0.0.1', remotePort: 3001 } as Redis['stream'];
  sub.stream = { remoteAddress: '127.0.0.1', remotePort: 3002 } as Redis['stream'];
  sub.status = 'ready';
  info.mock.mockImplementationOnce(async () => 'role:master\r\nconnected_slaves:1\r\n');
  await tick(2000);
  assert.equal(subscriber.mock.callCount(), 0);
  info.mock.mockImplementation(async () => 'role:master\r\nconnected_slaves:0\r\n');
  await tick(2000);
  assert.equal(subscriber.mock.callCount(), 1);
  assert.equal(disconnect.mock.callCount(), 0);
  await bus.close();
});

it('bounds shutdown when a probe and QUIT are both stuck', { timeout: 2000 }, async t => {
  const { pub, info, tick, disconnect, bus } = publisher(t);
  info.mock.mockImplementationOnce(() => new Promise<string>(() => {}));
  t.mock.method(pub, 'quit', () => new Promise<string>(() => {}));
  await tick(2000);
  const closed = bus.close();
  await tick(1001);
  assert.equal(disconnect.mock.callCount(), 1);
  await closed;
  await tick(60000);
  assert.equal(info.mock.callCount(), 1);
});

it('limits alternating roles to four reconnects per minute', async t => {
  const { info, tick, disconnect, bus } = publisher(t);
  let calls = 0;
  info.mock.mockImplementation(async () => ++calls % 2 ? 'role:slave\r\n' : 'role:master\r\n');
  for (let i = 0; i < 30; i++) await tick(2000);
  assert.equal(disconnect.mock.callCount(), 4);
  await bus.close();
});

it('never resends the monitor INFO across reconnects or drops an unrelated command', { timeout: 5000 }, async t => {
  assert.equal(createRequire(import.meta.url)('ioredis/package.json').version, '5.11.1');
  // Accept commands without replying, including on each subsequent connection.
  const server = createServer(socket => socket.resume());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const pub = new Redis({
    host: '127.0.0.1', port: (server.address() as AddressInfo).port, disableClientInfo: true,
    enableReadyCheck: false, retryStrategy: () => 1,
  });
  await once(pub, 'ready');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  const stop = monitorPublisher(pub);
  t.after(() => { stop(); pub.disconnect(); server.close(); });
  const commands = () => pub.commandQueue.toArray().map(item => item.command.name);
  const other = assert.rejects(pub.get('fixture'), /Connection is closed/);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(commands(), ['get']);
    t.mock.timers.tick(2000);
    await setImmediate();
    assert.deepEqual(commands(), ['get', 'info']);
    t.mock.timers.tick(1000);
    await setImmediate();
    const reconnecting = once(pub, 'reconnecting');
    pub.stream.destroy();
    await reconnecting;
    const ready = once(pub, 'ready');
    t.mock.timers.tick(1);
    await ready;
  }
  assert.deepEqual(commands(), ['get']);
  pub.disconnect();
  await other;
});

it('resets the burst budget only after a stable minute on one primary', async t => {
  const { info, tick, disconnect, bus } = publisher(t);
  await tick(2000);
  info.mock.mockImplementation(async () => 'role:master\r\n');
  await tick(4000);
  for (let i = 1; i < 30; i++) await tick(2000);
  info.mock.mockImplementation(async () => 'role:slave\r\n');
  await tick(2000);
  await tick(4000);
  assert.equal(disconnect.mock.callCount(), 3);
  await bus.close();
});
