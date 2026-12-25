import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { Redis } from 'ioredis';
import { runtimeEnv } from '../../shared/runtime-env.ts';

type Expected = Record<string, string>;

async function identity(client: Redis, side: string): Promise<Expected> {
  const server = await client.info('server');
  const version = /^valkey_version:(\d+\.\d+)\./m.exec(server)?.[1];
  return {
    [`REDIS_${side}_RUN_ID`]: /^run_id:(\w+)/m.exec(server)![1],
    [`REDIS_${side}_DB`]: String(client.options.db),
    [`REDIS_${side}_ENGINE`]: version ? `valkey-${version}` : 'redis-7.4',
  };
}

function invoke(args: string[], from: string, to: string, expected: Expected, failure?: string, inject?: string) {
  const hook = inject ? ['--import', 'data:text/javascript,' + encodeURIComponent(
    `import { Redis } from '${import.meta.resolve('ioredis')}';\n${inject}`)] : [];
  const result = spawnSync(process.execPath, [...hook, 'scripts/redis-copy.mjs', ...args], {
    encoding: 'utf8', timeout: 15000,
    env: { NODE_EXTRA_CA_CERTS: runtimeEnv.source.NODE_EXTRA_CA_CERTS,
      REDIS_SOURCE_URL: from, REDIS_TARGET_URL: to, ...expected },
  });
  assert.equal(result.stderr.trim(), failure ?? '');
  assert.equal(result.status, failure ? 1 : 0);
  if (failure) assert.equal(result.stdout, '');
  return result.stdout.trim();
}

it('rejects invalid settings and unsafe arguments without echoing input', () => {
  invoke([], 'invalid-sensitive-input', '', {}, 'invalid connection settings');
  for (const args of [['copy'], ['--write'], ['verify', '--write'], ['copy', '--write', 'extra']]) {
    invoke(args, '', '', {}, 'expected verify or copy --write');
  }
});

function checkPrivateFailure(endpoint: string, options: string[], debug: string, expected: string) {
  const url = new URL(endpoint);
  assert.equal(url.hostname, '127.0.0.1');
  const marker = randomUUID();
  url.username = 'fixture';
  url.password = marker;
  const result = spawnSync(process.execPath, [...options, 'scripts/redis-copy.mjs', 'verify'], {
    encoding: 'utf8', timeout: 15000,
    env: { DEBUG: debug, REDIS_SOURCE_URL: url.href, REDIS_TARGET_URL: endpoint },
  });
  // Never include the raw child output in assertion diagnostics, even on regression.
  for (const output of [result.stdout, result.stderr]) {
    assert.equal(output.includes(marker), false);
    assert.equal(output.includes(url.hostname), false);
  }
  assert.equal(result.status, 1);
  assert.ok(result.stdout === '' && result.stderr.trim() === expected);
}

for (const preload of ['debug', 'ioredis']) {
  it(`refuses cached debug settings before connecting when ${preload} was preloaded`, () => {
    const clear = `import { runtimeEnv } from '${import.meta.resolve('../../shared/runtime-env.ts')}';
      delete runtimeEnv.source.DEBUG;`;
    checkPrivateFailure('redis://127.0.0.1:1', [
      '--import', preload, '--import', 'data:text/javascript,' + encodeURIComponent(clear),
    ], 'ioredis:*', 'debug logging must be disabled');
  });
}

it('refuses active debug logging without a preload', () => {
  checkPrivateFailure('redis://127.0.0.1:1', [], 'ioredis:*', 'debug logging must be disabled');
});

const diagnostics = [
  { NODE_DEBUG: 'net' },
  { NODE_DEBUG_NATIVE: 'tcp' },
  { NODE_OPTIONS: '--trace-warnings' },
  { NODE_OPTIONS: '--require=debug' },
  { NODE_OPTIONS: '--import=ioredis' },
];

function refusesDiagnostics(env: NodeJS.ProcessEnv, source: string, target: string) {
  const result = spawnSync(process.execPath, ['scripts/redis-copy.mjs', 'verify'], {
    encoding: 'utf8', timeout: 15000,
    env: { ...env, REDIS_SOURCE_URL: source, REDIS_TARGET_URL: target },
  });
  // Compare both streams exactly without exposing child output on assertion failure.
  return result.status === 1 && result.stdout === '' && result.stderr === 'Node diagnostics must be disabled\n';
}

it('rejects Node diagnostics and preloads before parsing even invalid endpoints', () => {
  for (const env of diagnostics) assert.ok(refusesDiagnostics(env, 'invalid', 'invalid'));
});

// Opt in with two empty disposable loopback databases, Redis 7.4 then Valkey 8.1.
const { REDIS_COPY_TEST_FROM: from, REDIS_COPY_TEST_TO: to } = runtimeEnv.source;
it('keeps the endpoint and authentication arguments private on rejected AUTH', { skip: !from }, () => {
  if (from) checkPrivateFailure(from, [], '', 'Redis operation failed');
});

it('opens neither endpoint under diagnostics regardless of authentication', { skip: !from || !to }, async t => {
  if (!from || !to) return;
  const endpoints = [new URL(from), new URL(to)];
  for (const url of endpoints) assert.equal(url.hostname, '127.0.0.1');
  const observers = endpoints.map(url => new Redis(url.href));
  t.after(() => { for (const client of observers) client.disconnect(); });
  const totals = () => Promise.all(observers.map(async client => {
    const match = /^total_connections_received:(\d+)/m.exec(await client.info('stats'));
    assert.ok(match);
    return Number(match[1]);
  }));
  assert.equal(JSON.parse(invoke(['verify'], from, to, {})).verified, 0);
  for (const invalid of [-1, 0, 1]) {
    const urls = endpoints.map((endpoint, index) => {
      const url = new URL(endpoint);
      if (index === invalid) {
        url.username ||= 'fixture';
        url.password = randomUUID();
      }
      return url.href;
    });
    const before = await totals();
    for (const env of diagnostics) assert.ok(refusesDiagnostics(env, urls[0], urls[1]));
    assert.deepEqual(await totals(), before);
  }
});

it('round trips binary values, absolute expirations, stream history and pending deliveries', {
  skip: !from || !to,
}, async t => {
  if (!from || !to) return;
  for (const url of [from, to]) {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(new URL(url).search, '');
  }
  const source = new Redis(from);
  const target = new Redis(to);
  t.after(() => { source.disconnect(); target.disconnect(); });
  for (const database of [source, target]) assert.equal(await database.dbsize(), 0);
  const forward = { ...await identity(source, 'SOURCE'), ...await identity(target, 'TARGET') };
  const reverse = { ...await identity(target, 'SOURCE'), ...await identity(source, 'TARGET') };
  const write = ['copy', '--write'];
  const run = (mode: string, left: string, right: string, failure?: string) =>
    invoke(mode === 'copy' ? write : [mode], left, right, left === from ? forward : reverse, failure);
  const mismatch = 'endpoint identity mismatch or missing expectations';
  invoke(write, from, to, {}, mismatch);
  for (const field of Object.keys(forward)) {
    invoke(write, from, to, { ...forward, [field]: 'wrong' }, mismatch);
  }
  invoke(write, to, from, forward, mismatch);
  const other = new URL(from);
  const db = source.options.db === 0 ? '1' : '0';
  other.pathname = '/' + db;
  invoke(write, from, other.href, { ...forward, ...await identity(source, 'TARGET'), REDIS_TARGET_DB: db },
    'endpoints must be distinct instances');
  assert.equal(await target.dbsize(), 0);
  assert.equal(JSON.parse(invoke([], from, to, {})).verified, 0);
  const prefix = randomUUID();
  const keys = Array.from({ length: 9 }, (_, i) => Buffer.concat([Buffer.from(prefix), Buffer.from([0, 255, i])]));
  const [str, hash, list, set, zset, stream, empty, extra, expiring] = keys;
  const a = Buffer.from([0, 255]), b = Buffer.from([0, 254]);
  const deadline = Date.now() + 600_000;
  try {
    await source.set(str, a);
    invoke([], from, to, {}, 'key sets differ');
    assert.equal(await target.dbsize(), 0);
    for (const side of ['SOURCE', 'TARGET']) {
      // Write the same bytes after the last read. Repeated scans cannot detect this.
      const inject = (last: number) => `
        const original = Redis.prototype.pexpiretime;
        let reads = 0;
        Redis.prototype.pexpiretime = async function (key) {
          const result = await original.call(this, key);
          if (++reads === ${last}) {
            const writer = new Redis(process.env.REDIS_${side}_URL);
            const value = await writer.getBuffer(key);
            await writer.set(key, value);
            writer.disconnect();
          }
          return result;
        };`;
      const unexpected = 'unexpected activity during transfer or verification';
      invoke(write, from, to, forward, unexpected, inject(3));
      invoke([], from, to, {}, unexpected, inject(2));
      await target.del(str);
    }
    await source.set(extra, b);
    invoke(write, from, to, forward, 'Redis operation failed', `
      const watch = Redis.prototype.watch;
      let count = 0;
      Redis.prototype.watch = async function (key) {
        if (++count === 2) throw new Error('private test marker');
        return watch.call(this, key);
      };`);
    assert.equal(await source.dbsize(), 2);
    assert.equal(await target.dbsize(), 1);
    run('copy', from, to, 'target must be empty');
    await Promise.all([source.del(str, extra), target.del(str, extra)]);
    await source.hset(expiring, a, b);
    await source.call('HPEXPIRE', expiring, 600_000, 'FIELDS', 1, a);
    run('copy', from, to, 'hash field expiry or concurrent change');
    assert.equal(await target.dbsize(), 0);
    await source.del(expiring);
    const [supportsExpiry] = await target.call('COMMAND', 'INFO', 'HPEXPIRE') as unknown[];
    if (supportsExpiry) {
      await target.hset(expiring, a, b);
      await target.call('HPEXPIRE', expiring, 600_000, 'FIELDS', 1, a);
      run('copy', to, from, 'hash field expiry or concurrent change');
      assert.equal(await source.dbsize(), 0);
      await target.del(expiring);
    }
    await source.set(str, a, 'PXAT', deadline);
    await source.hset(hash, a, b, b, a);
    await source.rpush(list, b, a, b);
    await source.sadd(set, b, a);
    await source.zadd(zset, '-inf', b, '0.12345678901234567', a);
    await source.xadd(stream, '1-0', b, a);
    await source.xadd(stream, '2-0', a, b, a, a);
    await source.xgroup('CREATE', stream, a, '0');
    await source.xreadgroup('GROUP', a, b, 'STREAMS', stream, '>');
    await source.xclaim(stream, a, b, 0, '2-0', 'RETRYCOUNT', 7);
    await source.xdel(stream, '1-0');
    await source.xgroup('CREATECONSUMER', stream, a, a);
    await source.xgroup('CREATE', empty, b, '0', 'MKSTREAM');
    const report = run('copy', from, to);
    assert.deepEqual(JSON.parse(report.split('\n')[1]).counts,
      { string: 1, hash: 1, list: 1, set: 1, zset: 1, stream: 2 });
    assert.equal(await target.pexpiretime(str), deadline);
    assert.deepEqual(await target.hmgetBuffer(hash, a, b), [b, a]);
    assert.deepEqual(await target.lrangeBuffer(list, 0, -1), [b, a, b]);
    assert.equal((await target.xpending(stream, a) as unknown[])[0], 2);
    run('copy', from, to, 'target must be empty');
    await target.set(extra, a);
    run('verify', from, to, 'key sets differ');
    assert.deepEqual(await target.getBuffer(extra), a);
    await target.del(extra);
    await target.persist(str);
    run('verify', from, to, 'expiration times differ');
    await target.set(str, b, 'PXAT', deadline);
    run('verify', from, to, 'contents differ');
    await target.del(str);
    await target.sadd(str, a);
    run('verify', from, to, 'types differ');
    await target.set(str, a, 'PXAT', deadline);
    await source.del(...keys);
    assert.equal(run('copy', to, from).split('\n')[0], '{"copied":7}');
    run('verify', from, to);
  } finally {
    await Promise.all([source.del(...keys), target.del(...keys)]);
  }
});
