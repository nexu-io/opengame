import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { AmrIdentityClient, amrIdentityCacheKey } from '../../src/auth/amr-identity.ts';
import { createRedisAuthCache, InMemoryAuthCache, type AuthKeyValueCache } from '../../src/auth/key-value-cache.ts';
import { InMemoryAuthStore } from '../../src/auth/store.ts';

const team = { externalWorkspaceId: 'team' };
const refresh = { ...team, bypassCache: true };
const unavailable = { status: 503, code: 'AUTH_UNAVAILABLE' };
const options = { apiUrl: 'https://identity.example.test', internalToken: 'test-service', logger: { warn() {} } };

function owner(authUserId: string, effectiveWriteAccess = 'writable') {
  return {
    active: true, authUserId, appUserId: 'app', status: 'active',
    workspace: { workspaceId: 'team', workspaceMemberId: 'member', role: 'owner', effectiveWriteAccess },
  };
}

function browser(client: AmrIdentityClient, authUserId: string) {
  return client.verifyAndEnrichAuthContext(new InMemoryAuthStore(), {
    ...team, authUserId, userId: 'local', workspaceId: 'local-team', role: 'owner',
    authMode: 'oidc', authMethod: 'session_cookie', sessionId: 'session', scopes: [],
  });
}

async function failedRefresh(cache: AuthKeyValueCache, failureFirst: boolean) {
  const id = randomUUID();
  await cache.set(amrIdentityCacheKey(id, 'team'), JSON.stringify(owner(id)), 60);
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  let calls = 0;
  const client = new AmrIdentityClient({
    ...options, cache, fetcher: () => ++calls === 1 ? first.promise : second.promise,
  });
  assert.ok((await browser(client, id)).scopes.includes('workspace:admin'));
  const restricted = client.lookupIdentity(id, refresh);
  const failed = assert.rejects(client.lookupIdentity(id, refresh), unavailable);
  const fail = () => second.resolve(new Response(null, { status: 503 }));
  if (failureFirst) {
    fail();
    await failed;
  }
  first.resolve(Response.json(owner(id, 'read_only')));
  assert.equal((await restricted).kind, 'ok');
  if (!failureFirst) fail();
  await failed;
  assert.equal((await browser(client, id)).scopes.includes('workspace:admin'), false);
  assert.equal(calls, 2);
}

for (const failureFirst of [true, false]) {
  test(`a later failed refresh cannot mask read_only (failure first: ${failureFirst})`, async () => {
    await failedRefresh(new InMemoryAuthCache(), failureFirst);
  });
}

test('an adapter without ordered mutations cannot supply stale permissions', async () => {
  const client = new AmrIdentityClient({
    ...options,
    cache: {
      get: async () => JSON.stringify(owner('alice')),
      set: async () => assert.fail('unexpected write'),
      del: async () => assert.fail('unexpected eviction'),
    },
    fetcher: async () => Response.json({ active: false }),
  });
  await assert.rejects(browser(client, 'alice'), { status: 401 });
});

test('a delayed cache miss cannot reserve a newer revision than a forced denial', async () => {
  const cache = new InMemoryAuthCache();
  const miss = Promise.withResolvers<null>();
  const get = cache.get.bind(cache);
  cache.get = () => miss.promise;
  let denied = false;
  const client = new AmrIdentityClient({
    ...options, cache,
    fetcher: async () => Response.json(denied ? owner('alice') : { active: false }),
  });
  const earlier = client.lookupIdentity('alice', team);
  assert.equal((await client.lookupIdentity('alice', refresh)).kind, 'inactive');
  denied = true;
  miss.resolve(null);
  assert.equal((await earlier).kind, 'ok');
  assert.equal(await get(amrIdentityCacheKey('alice', 'team')), null);
});

const { env: testEnv } = await import('node:process');
const redisUrl = testEnv.OPENMOTION_TEST_REDIS_URL;
test('Redis preserves a confirmed restriction in both failed refresh orders', { skip: !redisUrl }, async t => {
  const redis = new Redis(redisUrl!);
  t.after(() => redis.disconnect());
  for (const failureFirst of [true, false]) await failedRefresh(createRedisAuthCache(redis), failureFirst);
});

test('Redis rejects a late eviction after another client confirms read_only', { skip: !redisUrl }, async t => {
  const a = new Redis(redisUrl!);
  const b = a.duplicate();
  t.after(() => { a.disconnect(); b.disconnect(); });
  const id = randomUUID();
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const revoker = new AmrIdentityClient({
    ...options, cache: createRedisAuthCache(a),
    fetcher() { started.resolve(); return late.promise; },
  });
  const reader = new AmrIdentityClient({
    ...options, cache: createRedisAuthCache(b),
    fetcher: async () => Response.json(owner(id, 'read_only')),
  });
  const pending = revoker.lookupIdentity(id, refresh);
  await started.promise;
  const confirmed = await reader.lookupIdentity(id, refresh);
  assert.equal(confirmed.kind, 'ok');
  late.resolve(Response.json({ active: false, authUserId: id }));
  assert.equal((await pending).kind, 'inactive');
  assert.equal(await a.get(amrIdentityCacheKey(id, 'team')), JSON.stringify(confirmed.data));
});

test('Redis rejects an older success after another client evicts a revoked identity', { skip: !redisUrl }, async t => {
  const a = new Redis(redisUrl!);
  const b = a.duplicate();
  t.after(() => { a.disconnect(); b.disconnect(); });
  const id = randomUUID();
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const reader = new AmrIdentityClient({
    ...options, cache: createRedisAuthCache(a),
    fetcher() { started.resolve(); return late.promise; },
  });
  const revoker = new AmrIdentityClient({
    ...options, cache: createRedisAuthCache(b),
    fetcher: async () => Response.json({ active: false, authUserId: id }),
  });
  const pending = reader.lookupIdentity(id, team);
  await started.promise;
  assert.equal((await revoker.lookupIdentity(id, refresh)).kind, 'inactive');
  late.resolve(Response.json(owner(id)));
  assert.equal((await pending).kind, 'ok');
  assert.equal(await b.get(amrIdentityCacheKey(id, 'team')), null);
  await assert.rejects(browser(revoker, id), { status: 401 });
});

test('early identity errors release stalled HTTP responses', async t => {
  const statuses = [429, 500, 502, 503];
  let received = 0;
  let open = 0;
  const server = createServer((_req, res) => {
    open++;
    res.once('close', () => { open--; });
    res.writeHead(statuses[received++]!);
    res.flushHeaders();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new AmrIdentityClient({ ...options, apiUrl: `http://127.0.0.1:${address.port}`, timeoutMs: 1_000 });
  for (const status of statuses) {
    await assert.rejects(client.lookupIdentity('alice'), { ...unavailable, message: new RegExp(`HTTP ${status}`) });
  }
  assert.equal(received, statuses.length);
  for (let i = 0; i < 50 && open; i++) await delay(10);
  assert.equal(open, 0);
});
