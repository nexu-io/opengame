import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AmrIdentityClient } from '../../src/auth/amr-identity.ts';
import { InMemoryAuthCache } from '../../src/auth/key-value-cache.ts';
import { CloudError } from '../../src/contracts/errors.ts';

const config = { apiUrl: 'https://identity.example.test', internalToken: 'private-token' };

function active(role = 'member') {
  return Response.json({
    active: true, status: 'active', authUserId: 'user', appUserId: 'app',
    workspaces: [], workspace: { workspaceId: 'ws', workspaceMemberId: 'member', role },
  });
}

test('only identical concurrent cache misses share a lookup and a single TTL write', async (t) => {
  const cache = new InMemoryAuthCache();
  const write = t.mock.method(cache, 'set');
  const fetcher = t.mock.fn(async () => active());
  const client = new AmrIdentityClient({ ...config, cache, fetcher, cacheTtlSec: 17 });
  const [a, b] = await Promise.all([client.lookupIdentity('user'), client.lookupIdentity('user')]);
  assert.equal(fetcher.mock.callCount(), 1);
  assert.deepEqual(a, b);
  assert.ok(a.kind === 'ok' && b.kind === 'ok');
  assert.notEqual(a.data.workspace, b.data.workspace);
  assert.deepEqual(await client.lookupIdentity('user'), a);
  assert.deepEqual(write.mock.calls.map(call => call.arguments[2]), [17]);
});

test('client, user, raw workspace, strict, bypass and uncached lookups stay independent', async (t) => {
  const fetcher = t.mock.fn(async () => active());
  const cached = () => new AmrIdentityClient({ ...config, cache: new InMemoryAuthCache(), fetcher });
  const client = cached();
  const uncached = new AmrIdentityClient({ ...config, fetcher });
  const requests = [
    client.lookupIdentity('user'), cached().lookupIdentity('user'), client.lookupIdentity('other'),
    client.lookupIdentity('user', { externalWorkspaceId: 'ws' }),
    client.lookupIdentity('user', { externalWorkspaceId: ' ws ' }),
    ...[1, 2].flatMap(() => [
      client.lookupIdentity('user', { strictGame: true }),
      client.lookupIdentity('user', { bypassCache: true }),
      uncached.lookupIdentity('user'),
    ]),
  ];
  await Promise.all(requests);
  assert.equal(fetcher.mock.callCount(), requests.length);
});

test('shared failures retain independent sanitized diagnostics and allow an immediate retry', async () => {
  const warnings: unknown[] = [];
  let calls = 0;
  const client = new AmrIdentityClient({
    ...config, cache: new InMemoryAuthCache(),
    logger: { warn: (_message, fields) => warnings.push(fields) },
    fetcher: async () => ++calls === 1 ? new Response('private body', { status: 503 }) : active(),
  });
  const results = await Promise.allSettled([client.lookupIdentity('user'), client.lookupIdentity('user')]);
  assert.equal(calls, 1);
  const ids = results.map(result => {
    assert.ok(result.status === 'rejected' && result.reason instanceof CloudError);
    assert.equal(result.reason.status, 503);
    return result.reason.details?.diagnosticId;
  });
  assert.ok(ids.every(id => typeof id === 'string'));
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(warnings, ids.map(diagnosticId => ({ diagnosticId, reason: 'upstream_http', upstreamStatus: 503 })));
  assert.equal((await client.lookupIdentity('user')).kind, 'ok');
  assert.equal(calls, 2);
});

test('a late ordinary response cannot overwrite a bypass refresh', async () => {
  const started = Promise.withResolvers<void>();
  const old = Promise.withResolvers<Response>();
  let calls = 0;
  const client = new AmrIdentityClient({
    ...config, cache: new InMemoryAuthCache(),
    fetcher: async () => {
      started.resolve();
      return ++calls === 1 ? old.promise : active('member');
    },
  });
  const first = client.lookupIdentity('user');
  await started.promise;
  const fresh = await client.lookupIdentity('user', { bypassCache: true });
  old.resolve(active('owner'));
  await first;
  assert.deepEqual(await client.lookupIdentity('user'), fresh);
  assert.equal(calls, 2);
});

test('a stalled transport cannot pin the shared lookup after its deadline', { timeout: 2000 }, async () => {
  const warnings: unknown[] = [];
  let calls = 0;
  const client = new AmrIdentityClient({
    ...config, cache: new InMemoryAuthCache(), timeoutMs: 10,
    logger: { warn: (_message, fields) => warnings.push(fields) },
    fetcher: async () => ++calls === 1 ? new Promise<Response>(() => {}) : active(),
  });
  const results = await Promise.allSettled([client.lookupIdentity('user'), client.lookupIdentity('user')]);
  for (const result of results) {
    assert.ok(result.status === 'rejected' && result.reason instanceof CloudError);
    assert.equal(result.reason.status, 503);
  }
  assert.equal(warnings.length, 2);
  assert.equal((await client.lookupIdentity('user')).kind, 'ok');
  assert.equal(calls, 2);
});

test('inactive lookups are shared only until they settle', async () => {
  let calls = 0;
  const client = new AmrIdentityClient({
    ...config, cache: new InMemoryAuthCache(),
    fetcher: async () => ++calls === 1 ? Response.json({ active: false, status: 'revoked' }) : active(),
  });
  const results = await Promise.all([client.lookupIdentity('user'), client.lookupIdentity('user')]);
  assert.deepEqual(results.map(result => result.kind), ['inactive', 'inactive']);
  assert.equal((await client.lookupIdentity('user')).kind, 'ok');
  assert.equal(calls, 2);
});

test('all waiters observe a failed cache write and the next call retries', async (t) => {
  const cache = new InMemoryAuthCache();
  const failure = new Error('write failed');
  const write = t.mock.method(cache, 'set', async () => { throw failure; }, { times: 1 });
  const fetcher = t.mock.fn(async () => active());
  const client = new AmrIdentityClient({ ...config, cache, fetcher });
  const results = await Promise.allSettled([client.lookupIdentity('user'), client.lookupIdentity('user')]);
  assert.deepEqual(results, Array(2).fill({ status: 'rejected', reason: failure }));
  assert.equal(write.mock.callCount(), 1);
  assert.equal((await client.lookupIdentity('user')).kind, 'ok');
  assert.equal(fetcher.mock.callCount(), 2);
});

test('authoritative bypass denials evict a warm grant without caching the denial', async () => {
  for (const denied of [
    Response.json({ active: false, status: 'revoked' }),
    Response.json({ active: true, accessRevokedAt: '2026-01-01T00:00:00Z' }),
    Response.json({ error: 'user_not_found' }, { status: 404 }),
    Response.json({ error: 'workspace_not_found' }, { status: 404 }),
  ]) {
    let calls = 0;
    const client = new AmrIdentityClient({
      ...config, cache: new InMemoryAuthCache(),
      fetcher: async () => ++calls === 2 ? denied : active(calls === 1 ? 'owner' : 'member'),
    });
    const options = { externalWorkspaceId: 'ws' };
    await client.lookupIdentity('user', options);
    assert.notEqual((await client.lookupIdentity('user', { ...options, bypassCache: true })).kind, 'ok');
    const next = await client.lookupIdentity('user', options);
    assert.ok(next.kind === 'ok' && next.data.workspace?.role === 'member');
    assert.equal(calls, 3);
  }
});

test('a live login lookup requests the full directory even after a cached membership check', async () => {
  const requests: URL[] = [];
  const client = new AmrIdentityClient({
    ...config, cache: new InMemoryAuthCache(),
    fetcher: async input => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url);
      return active();
    },
  });
  const options = { externalWorkspaceId: 'ws' };
  await client.lookupIdentity('user', options);
  await client.lookupIdentity('user', { ...options, bypassCache: true });
  assert.deepEqual(requests.map(url => url.searchParams.get('workspaceId')), ['ws', 'ws']);
  assert.deepEqual(requests.map(url => url.searchParams.get('includeWorkspaces')), ['false', null]);
});
