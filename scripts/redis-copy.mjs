// Offline, single logical database only. Stop all writers on both sides before either command.
// Unset NODE_DEBUG, NODE_DEBUG_NATIVE and NODE_OPTIONS before starting Node.
// Preloads and Node itself can log before this script runs. Confirm both write fences,
// copy, then run a separate verify while still fenced. Writes after either final
// sample are invisible. Keep the old side fenced when enabling the new writer.
// Set REDIS_SOURCE_URL and REDIS_TARGET_URL in the environment, then run
// node scripts/redis-copy.mjs copy --write  (empty target only, includes verification)
// Supply independent REDIS_SOURCE_{RUN_ID,DB,ENGINE} and REDIS_TARGET_{RUN_ID,DB,ENGINE}
// expectations for writes. Use the approved INFO server run_id, DB number and engine
// (redis-7.4, valkey-8.1 or valkey-8.2). Never derive approval from the supplied URLs.
// node scripts/redis-copy.mjs verify  (default, read-only)
// After any failure discard the partial target and retry into a fresh empty database.
// Memory scales with the key names and largest individual value. No server configuration,
// ACLs, subscriptions, or consumer activity clocks are transferred.
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeEnv } from '../shared/runtime-env.ts';
import { isDeepStrictEqual } from 'node:util';

class Stop extends Error {}
function requireCondition(ok, reason) {
  if (!ok) throw new Stop(reason);
}

function connect(Redis, raw) {
  const url = URL.parse(raw);
  requireCondition(url?.hostname && /^rediss?:$/.test(url.protocol) && !url.search && !url.hash &&
    /^\/?\d*$/.test(url.pathname), 'invalid connection settings');
  const client = new Redis({
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 6379),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    db: Number(url.pathname.slice(1)),
    tls: url.protocol === 'rediss:' ? { rejectUnauthorized: true } : undefined,
    lazyConnect: true,
    retryStrategy: null,
    autoResendUnfulfilledCommands: false,
    stringNumbers: true,
    commandTimeout: 30000,
  });
  client.on('error', () => {});
  return client;
}

async function open(client, side, writing) {
  await client.connect();
  // ioredis reports failed initial SELECT through an error event and can stay on DB 0.
  if (client.options.db) await client.select(client.options.db);
  const info = await client.info('server');
  const valkey = /^valkey_version:(\d+\.\d+)\./m.exec(info);
  requireCondition(valkey ? ['8.1', '8.2'].includes(valkey[1]) : /^redis_version:7\.4\./m.test(info),
    'unsupported engine version');
  const runId = /^run_id:([a-f0-9]{40})\r?$/m.exec(info)?.[1];
  const engine = valkey ? `valkey-${valkey[1]}` : 'redis-7.4';
  const db = /(?:^| )db=(\d+)(?: |$)/.exec(await client.call('CLIENT', 'INFO'))?.[1];
  requireCondition(runId && db === String(client.options.db), 'cannot confirm connection identity');
  const expected = key => runtimeEnv.source[`REDIS_${side}_${key}`];
  if (writing || ['RUN_ID', 'DB', 'ENGINE'].some(key => expected(key) !== undefined)) {
    requireCondition(expected('RUN_ID') === runId && expected('DB') === db && expected('ENGINE') === engine,
      'endpoint identity mismatch or missing expectations');
  }
  // Probe both directions. A provider may backport field expiration independently of its version.
  const [readExpiry, setExpiry] = await client.call('COMMAND', 'INFO', 'HPEXPIRETIME', 'HPEXPIRE');
  requireCondition(readExpiry || (valkey && readExpiry === null && setExpiry === null),
    'cannot inspect hash field expiration');
  return { client, runId, fieldTtl: Boolean(readExpiry), writes: new Map() };
}

// Conservative, instance-wide tripwire, not a snapshot or write barrier. Ignore only
// known reads and connection/transaction bookkeeping. Count actual EXEC subcommands.
// Unknown traffic (even another DB) can abort a run. A stats reset, replication or a
// write after the last sample cannot be ruled out. Fence writers through cutover.
const ignored = new Set([
  'info', 'ping', 'auth', 'hello', 'select', 'client|info', 'client|setinfo', 'client|setname',
  'command|info', 'replconf', 'dbsize', 'scan', 'exists', 'watch', 'multi', 'exec', 'time',
  'type', 'get', 'lrange', 'smembers', 'zrange', 'hkeys', 'hmget', 'hpexpiretime', 'xinfo|stream', 'pexpiretime',
]);

async function sample({ client, runId }) {
  const info = await client.call('INFO', 'server', 'replication', 'stats', 'commandstats');
  const evicted = /^evicted_keys:(\d+)\r?$/m.exec(info)?.[1];
  const calls = new Map();
  for (const [, name, count] of info.matchAll(/^cmdstat_([^:]+):calls=(\d+),/gm)) {
    if (!ignored.has(name)) calls.set(name, BigInt(count));
  }
  requireCondition(/^run_id:([a-f0-9]{40})\r?$/m.exec(info)?.[1] === runId &&
    /^role:master\r?$/m.test(info) && /^cmdstat_info:calls=\d+,/m.test(info) && evicted !== undefined,
    'cannot confirm primary or command counters');
  return { calls, evicted };
}

async function checkWrites(db, before) {
  const after = await sample(db);
  for (const [name, count] of db.writes) {
    before.calls.set(name, (before.calls.get(name) ?? 0n) + count);
  }
  requireCondition(isDeepStrictEqual(before, after), 'unexpected activity during transfer or verification');
}

async function keys({ client }) {
  const names = new Map();
  let cursor = '0';
  do {
    const [next, page] = await client.scanBuffer(cursor, 'COUNT', 500);
    for (const key of page) names.set(key.toString('base64'), key);
    cursor = next.toString();
  } while (cursor !== '0');
  return names;
}

const fields = pairs => {
  const result = new Map();
  for (let i = 0; i < pairs.length; i += 2) result.set(pairs[i].toString(), pairs[i + 1]);
  return result;
};

function streamData(reply) {
  const stream = fields(reply);
  const groups = stream.get('groups').map(row => {
    const group = fields(row);
    const consumers = group.get('consumers').map(c => fields(c).get('name')).sort(Buffer.compare);
    const pending = group.get('pending');
    requireCondition(String(pending.length) === String(group.get('pel-count')), 'incomplete pending list');
    return {
      name: group.get('name'), last: group.get('last-delivered-id'),
      read: group.get('entries-read'), consumers, pending,
    };
  }).sort((a, b) => Buffer.compare(a.name, b.name));
  return {
    entries: stream.get('entries'), last: stream.get('last-generated-id'),
    added: stream.get('entries-added'), deleted: stream.get('max-deleted-entry-id'), groups,
  };
}

async function hashData({ client, fieldTtl }, key) {
  // HGETALL's object transformer would coerce binary field names into UTF-8 strings.
  const names = (await client.hkeysBuffer(key)).sort(Buffer.compare);
  const pairs = [];
  for (let i = 0; i < names.length; i += 512) {
    const batch = names.slice(i, i + 512);
    if (fieldTtl) {
      const times = await client.call('HPEXPIRETIME', key, 'FIELDS', batch.length, ...batch);
      requireCondition(times.every(time => String(time) === '-1'), 'hash field expiry or concurrent change');
    }
    const values = await client.hmgetBuffer(key, ...batch);
    batch.forEach((name, j) => pairs.push(name, values[j]));
  }
  return pairs;
}

async function read(db, key) {
  const { client } = db;
  const type = await client.type(key);
  if (type === 'none') return null;
  let data;
  switch (type) {
    case 'string': data = await client.getBuffer(key); break;
    case 'list': data = await client.lrangeBuffer(key, 0, -1); break;
    case 'set': data = (await client.smembersBuffer(key)).sort(Buffer.compare); break;
    case 'zset': data = await client.zrangeBuffer(key, 0, -1, 'WITHSCORES'); break;
    case 'hash': data = await hashData(db, key); break;
    case 'stream':
      try {
        data = streamData(await client.callBuffer('XINFO', 'STREAM', key, 'FULL', 'COUNT', 0));
      } catch (error) {
        // Unlike collection reads, XINFO errors when a key expires after TYPE.
        if (String(await client.exists(key)) === '0') return null;
        throw error;
      }
      break;
    default: throw new Stop('unsupported key type');
  }
  const expires = String(await client.pexpiretime(key));
  return expires === '-2' ? null : { type, expires, data };
}

function writeStream(add, key, data) {
  // A deleted entry can still be pending. Recreate it until XCLAIM has restored its owner.
  const entries = new Map(data.entries.map(([id, args]) => [id.toString(), args]));
  const missing = new Set();
  for (const group of data.groups) {
    for (const [id] of group.pending) {
      if (!entries.has(id.toString())) missing.add(id.toString());
    }
  }
  for (const id of missing) entries.set(id, ['placeholder', '']);
  const ids = [...entries.keys()];
  if (missing.size) ids.sort((a, b) => {
    const [am, as] = a.split('-').map(BigInt);
    const [bm, bs] = b.split('-').map(BigInt);
    return Number(am - bm || as - bs);
  });
  for (const id of ids) add('xadd', key, id, ...entries.get(id));
  if (!ids.length) {
    add('xgroup', 'CREATE', key, 'temporary', '0', 'MKSTREAM');
    add('xgroup', 'DESTROY', key, 'temporary');
  }
  for (const group of data.groups) {
    add('xgroup', 'CREATE', key, group.name, group.last, 'ENTRIESREAD', group.read ?? -1);
    for (const name of group.consumers) add('xgroup', 'CREATECONSUMER', key, group.name, name);
    for (const [id, owner, time, deliveries] of group.pending) {
      add('xclaim', key, group.name, owner, 0, id, 'TIME', time, 'RETRYCOUNT', deliveries, 'FORCE', 'JUSTID');
    }
  }
  for (const id of missing) add('xdel', key, id);
  add('xsetid', key, data.last, 'ENTRIESADDED', data.added, 'MAXDELETEDID', data.deleted);
}

async function waitForDeliveryClock(client, groups) {
  let latest = 0;
  for (const { pending } of groups) {
    for (const [, , time] of pending) latest = Math.max(latest, Number(time));
  }
  if (!latest) return;
  const [seconds, micros] = await client.time();
  const ahead = latest - (Number(seconds) * 1000 + Math.floor(Number(micros) / 1000));
  // Never shorten an idle period or discard a delivery timestamp to make verification pass.
  requireCondition(ahead <= 1000, 'target clock behind pending delivery time');
  if (ahead > 0) await delay(ahead + 1);
}

async function write({ client, writes }, key, { type, data, expires }) {
  if (type === 'stream') await waitForDeliveryClock(client, data.groups);
  await client.watch(key);
  requireCondition(String(await client.exists(key)) === '0', 'target changed during copy');
  const tx = client.multi();
  const add = (command, ...args) => {
    const name = command === 'xgroup' ? `xgroup|${args[0].toLowerCase()}` : command;
    writes.set(name, (writes.get(name) ?? 0n) + 1n);
    tx[command](...args);
  };
  if (type === 'stream') writeStream(add, key, data);
  else if (type === 'string') add('set', key, data);
  else {
    const command = { hash: 'hset', list: 'rpush', set: 'sadd', zset: 'zadd' }[type];
    for (let i = 0; i < data.length; i += 512) {
      const args = data.slice(i, i + 512);
      if (type === 'zset') {
        for (let j = 0; j < args.length; j += 2) [args[j], args[j + 1]] = [args[j + 1], args[j]];
      }
      add(command, key, ...args);
    }
  }
  if (expires !== '-1') add('pexpireat', key, expires);
  const results = await tx.exec();
  requireCondition(results?.length && results.every(([error]) => !error), 'target transaction failed');
}

async function verify(source, target) {
  const union = new Map([...await keys(source), ...await keys(target)]);
  const counts = {};
  let total = 0;
  for (const key of union.values()) {
    let [left, right] = await Promise.all([read(source, key), read(target, key)]);
    if (!left || !right) {
      // An absolute expiration may have passed between the two reads.
      [left, right] = await Promise.all([read(source, key), read(target, key)]);
      if (!left && !right) continue;
    }
    requireCondition(left && right, 'key sets differ');
    requireCondition(left.type === right.type, 'types differ');
    requireCondition(left.expires === right.expires, 'expiration times differ');
    requireCondition(isDeepStrictEqual(left.data, right.data), 'contents differ');
    counts[left.type] = (counts[left.type] ?? 0) + 1;
    total++;
  }
  return { verified: total, counts };
}

async function run([mode = 'verify', flag, ...extra]) {
  // Node can trace socket addresses independently of ioredis. Reject all inherited
  // options to cover flag aliases, quoting and both forms of module preload.
  const { NODE_DEBUG, NODE_DEBUG_NATIVE, NODE_OPTIONS } = runtimeEnv.source;
  requireCondition(!NODE_DEBUG && !NODE_DEBUG_NATIVE && !NODE_OPTIONS, 'Node diagnostics must be disabled');
  const writing = mode === 'copy' && flag === '--write';
  requireCondition(!extra.length && (writing || (mode === 'verify' && flag === undefined)),
    'expected verify or copy --write');
  // A preload can cache enabled namespaces even after DEBUG is removed. Inspect
  // the exact debug instance used by ioredis before reading either endpoint.
  const debug = createRequire(import.meta.resolve('ioredis'))('debug');
  const enabled = debug.disable();
  requireCondition(!enabled, 'debug logging must be disabled');
  const { Redis } = await import('ioredis');
  const from = connect(Redis, runtimeEnv.source.REDIS_SOURCE_URL);
  const to = connect(Redis, runtimeEnv.source.REDIS_TARGET_URL);
  try {
    const source = await open(from, 'SOURCE', writing);
    const target = await open(to, 'TARGET', writing);
    requireCondition(source.runId !== target.runId, 'endpoints must be distinct instances');
    const [startSource, startTarget] = await Promise.all([sample(source), sample(target)]);
    let copied = 0;
    if (writing) {
      requireCondition(String(await to.dbsize()) === '0', 'target must be empty');
      for (const key of (await keys(source)).values()) {
        const record = await read(source, key);
        if (!record) continue;
        await write(target, key, record);
        copied++;
      }
    }
    const report = await verify(source, target);
    await Promise.all([checkWrites(source, startSource), checkWrites(target, startTarget)]);
    if (writing) console.log(JSON.stringify({ copied }));
    console.log(JSON.stringify(report));
  } finally {
    from.disconnect();
    to.disconnect();
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Stop ? error.message : 'Redis operation failed');
  process.exitCode = 1;
}
