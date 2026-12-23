import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { it, type TestContext } from 'node:test';
import { connectReplayStore } from '../../src/auth/game-test/boundary.ts';
import { buildRedisOptions, createRedisClient } from '../../src/infra/redis.ts';

for (const purpose of ['command', 'producer', 'pubsub', 'bullmq'] as const) {
  it(`${purpose} reconnects on READONLY without resending a rejected write`, () => {
    const options = buildRedisOptions(purpose);
    assert.equal(options.reconnectOnError?.(new Error('READONLY replica')), true);
    assert.equal(options.reconnectOnError?.(new Error('ERR unrelated READONLY')), false);
    assert.equal(options.reconnectOnError?.(new Error('OOM command not allowed')), false);
    assert.equal(options.autoResendUnfulfilledCommands, false);
    assert.equal(options.maxRetriesPerRequest, purpose === 'command' || purpose === 'producer' ? 3 : null);
  });
}

it('requires certificate verification on encrypted connections and their duplicates', t => {
  const client = createRedisClient('rediss://localhost:6379?lazyConnect=true&autoResendUnfulfilledCommands=true');
  const copy = client.duplicate();
  t.after(() => { client.disconnect(); copy.disconnect(); });
  for (const redis of [client, copy]) {
    assert.equal(redis.options.tls?.rejectUnauthorized, true);
    assert.equal(redis.options.autoResendUnfulfilledCommands, false);
  }
});

// Minimal RESP server for the ASCII commands below. Lose a reply after accepting a write.
async function fixture(t: TestContext, readonly: boolean) {
  let writes = 0;
  let reads = 0;
  const server = createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer) {
        const lines = buffer.split('\r\n');
        const size = 1 + Number(lines[0].slice(1)) * 2;
        if (lines.length <= size) return;
        buffer = lines.slice(size).join('\r\n');
        switch (lines[2].toLowerCase()) {
          case 'info': socket.write('$0\r\n\r\n'); break;
          case 'ping': socket.write('+PONG\r\n'); break;
          case 'get':
            if (++reads === 2 && readonly) socket.write('+recovered\r\n');
            else socket.destroy();
            break;
          case 'incr':
            if (++writes > 1) socket.write(':2\r\n');
            else if (readonly) socket.write('-READONLY replica\r\n');
            else socket.destroy();
            break;
          default: socket.write('+OK\r\n');
        }
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `redis://127.0.0.1:${(server.address() as AddressInfo).port}`, reads: () => reads, writes: () => writes };
}

for (const mode of ['command', 'blocking duplicate', 'replay store'] as const) {
  for (const readonly of [true, false]) {
    it(`${mode} settles the write once and recovers after ${readonly ? 'demotion' : 'reply loss'}`, { timeout: 3000 }, async t => {
      const { url, writes } = await fixture(t, readonly);
      const parent = createRedisClient(url, mode === 'blocking duplicate' ? 'bullmq' : 'command');
      t.after(() => parent.disconnect());
      const redis = mode === 'replay store' ? await connectReplayStore(url)
        : mode === 'blocking duplicate' ? parent.duplicate() : parent;
      t.after(() => redis.disconnect());
      await redis.ping();
      const recovered = once(redis, 'ready');
      await assert.rejects(redis.incr('counter'), readonly ? /READONLY/ : /closed|retries per request/i);
      await recovered;
      assert.equal(await redis.ping(), 'PONG');
      assert.equal(writes(), 1);
    });
  }
}

for (const recover of [true, false]) {
  it('retries a standalone read at most once even through repeated disconnects', { timeout: 3000 }, async t => {
    const { url, reads } = await fixture(t, recover);
    const redis = createRedisClient(url);
    t.after(() => redis.disconnect());
    if (recover) assert.equal(await redis.get('fixture'), 'recovered');
    else await assert.rejects(redis.get('fixture'), /closed/i);
    assert.equal(reads(), 2);
  });
}
