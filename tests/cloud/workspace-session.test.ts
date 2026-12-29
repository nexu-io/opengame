import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Hono } from 'hono';
import {
  createAuthMiddleware, createAuthRoutes, createBrowserSession, InMemoryAuthCache,
  InMemoryAuthStore, SESSION_COOKIE_NAME, type AuthEnv,
} from '../../src/auth/index.ts';
import { resolveBrowserSession, sessionCacheKey } from '../../src/auth/session.ts';
import { buildReproofReturnToPath, restoreReproofWorkspace } from '../../src/auth/upgrade-reproof.ts';
import { createAccountRoutes } from '../../src/routes/account.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';
import { makeGatewayConfig } from './gateway-config.fixture.ts';

async function fixture() {
  const config = makeGatewayConfig();
  const store = new InMemoryAuthStore();
  const cache = new InMemoryAuthCache();
  const profile = { oidcSub: 'subject', appUserId: 'actor', displayName: 'User', role: 'owner' as const };
  const { user, workspace: personal } = await store.projectAmrUserAndWorkspace({
    ...profile, externalWorkspaceId: 'personal', workspaceName: 'Personal', workspaceType: 'personal',
  });
  const { workspace: team } = await store.projectAmrUserAndWorkspace({
    ...profile, externalWorkspaceId: 'team', workspaceName: 'Team', workspaceType: 'team',
  });
  const session = await createBrowserSession(store, { userId: user.id, workspaceId: personal.id });
  const app = new Hono<AuthEnv>();
  app.route('/', createAuthRoutes({ config, store, cache }));
  app.use('/account/*', createAuthMiddleware({ config, store, cache }));
  app.route('/account', createAccountRoutes({ config, authStore: store, cache, gateway: new MockModelGateway() }));
  const headers = { Cookie: SESSION_COOKIE_NAME + '=' + session.token, Origin: config.APP_PUBLIC_ORIGIN };
  const select = (workspaceId: string) => app.request('/account/workspaces/switch', {
    method: 'POST', headers, body: JSON.stringify({ workspaceId }),
  });
  const me = async (path = '/auth/me') => {
    const response = await app.request(path, { headers });
    assert.equal(response.status, 200);
    return (await response.json()).activeWorkspaceId;
  };
  const current = () => store.findActiveSessionByTokenHash(session.tokenHash);
  return { config, store, cache, session, personal, team, select, me, current, app, headers };
}

function pauseOnce() {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let first = true;
  return {
    entered: entered.promise,
    resume: resume.resolve,
    async pause() {
      if (!first) return;
      first = false;
      entered.resolve();
      await resume.promise;
    },
  };
}

for (const stage of ['first session read', 'workspace write']) {
  it('rejects a late ' + stage + ' after switching to a team and back', async () => {
    const { store, team, personal, select, me, current } = await fixture();
    const barrier = pauseOnce();
    if (stage === 'first session read') {
      const read = store.findActiveSessionByTokenHash.bind(store);
      store.findActiveSessionByTokenHash = async hash => {
        const row = await read(hash);
        const snapshot = row && { ...row };
        await barrier.pause();
        return snapshot;
      };
    } else {
      const update = store.updateSessionWorkspace.bind(store);
      store.updateSessionWorkspace = async (...args) => {
        await barrier.pause();
        return update(...args);
      };
    }
    const late = select(team.id);
    await barrier.entered;
    assert.equal((await select(team.id)).status, 200);
    assert.equal((await select(personal.id)).status, 200);
    barrier.resume();
    const result = await late;
    assert.deepEqual([result.status, (await current())?.workspaceId, await me()], [409, personal.id, personal.id]);
  });
}

it('ignores a team cache fill that completes after switching back to personal', async () => {
  const { cache, session, team, personal, select, me, current } = await fixture();
  assert.equal((await select(team.id)).status, 200);
  const barrier = pauseOnce();
  const set = cache.set.bind(cache);
  cache.set = async (key, value, ttl) => {
    if (key === sessionCacheKey(session.tokenHash)) await barrier.pause();
    await set(key, value, ttl);
  };
  const late = me();
  await barrier.entered;
  assert.equal((await select(personal.id)).status, 200);
  barrier.resume();
  await late;
  assert.equal((await current())?.workspaceId, personal.id);
  assert.equal(await me(), personal.id);
});

it('does not report a successful switch for a session revoked before the update', async () => {
  const { store, session, team, select } = await fixture();
  const update = store.updateSessionWorkspace.bind(store);
  store.updateSessionWorkspace = async (...args) => {
    await store.revokeSessionById(session.sessionId);
    return update(...args);
  };
  const response = await select(team.id);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    ok: false, code: 'UNAUTHORIZED', errorCode: 'auth_required', sessionExpired: true, error: 'Session expired or revoked',
  });
});

it('rejects a revoked cached session before and after cache writes recover', async () => {
  const { store, cache, session, team, select, me, app, headers } = await fixture();
  await me();
  const set = cache.set.bind(cache);
  const del = cache.del.bind(cache);
  cache.set = cache.del = async () => { throw new Error('Read only'); };
  const update = store.updateSessionWorkspace.bind(store);
  store.updateSessionWorkspace = async (...args) => {
    await store.revokeSessionById(session.sessionId);
    return update(...args);
  };
  assert.equal((await select(team.id)).status, 401);
  const checkReads = async () => {
    assert.ok(await cache.get(sessionCacheKey(session.tokenHash)));
    assert.equal((await app.request('/auth/me', { headers })).status, 401);
    assert.equal((await app.request('/account/workspaces', { headers })).status, 401);
  };
  await checkReads();
  cache.set = set;
  cache.del = del;
  await checkReads();
  assert.equal((await select(team.id)).status, 401);
});

it('keeps the legacy switch request and response across a round trip with warm caches', async () => {
  const { team, personal, select, me, current } = await fixture();
  assert.equal(await me(), personal.id);
  for (const workspace of [team, personal]) {
    const response = await select(workspace.id);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(result.activeWorkspace.id, workspace.id);
    assert.equal((await current())?.workspaceId, workspace.id);
    assert.equal(await me(), workspace.id);
  }
});

it('rejects a cached session that expires before the switch', async () => {
  const { store, session, team, select, me, app, headers } = await fixture();
  await me();
  store.sessions.get(session.sessionId)!.expiresAt = new Date(Date.now() - 1);
  assert.equal((await app.request('/auth/me', { headers })).status, 401);
  assert.equal((await app.request('/account/workspaces', { headers })).status, 401);
  const response = await select(team.id);
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.errorCode, 'auth_required');
  assert.equal(body.sessionExpired, true);
});

it('does not restore an earlier selection after a manual round trip', async () => {
  const { config, store, cache, session, team, personal, select, me } = await fixture();
  const resolved = await resolveBrowserSession(store, session.token, { authMode: 'oidc', cache });
  assert.ok(resolved);
  const target = new URL('/auth/upgrade-handoff', config.APP_PUBLIC_ORIGIN);
  const grant = buildReproofReturnToPath(target, config.SESSION_SECRET!, 'login', resolved.auth.userId, 'team');
  assert.equal((await select(team.id)).status, 200);
  assert.equal((await select(personal.id)).status, 200);
  assert.equal(await restoreReproofWorkspace({
    store, cache, requestUrl: new URL(grant, target), secret: config.SESSION_SECRET!,
    rawSession: session.token, resolved, expectedWorkspace: 'team',
  }), false);
  assert.equal(await me(), personal.id);
});

it('evicts the old payload when writes are refused and ignores a delayed refill after recovery', async () => {
  const { cache, session, team, personal, select, me } = await fixture();
  const key = sessionCacheKey(session.tokenHash);
  await me();
  const previous = await cache.get(key);
  assert.ok(previous);
  const set = cache.set.bind(cache);
  cache.set = async () => { throw new Error('Write refused'); };
  assert.equal((await select(team.id)).status, 200);
  assert.equal(await cache.get(key), null);
  assert.equal(await me(), team.id);
  assert.equal(await me('/account/workspaces'), team.id);
  cache.set = set;
  await cache.set(key, previous, 60);
  assert.equal(await me(), team.id);
  assert.equal((await select(personal.id)).status, 200);
  assert.equal(await me('/account/workspaces'), personal.id);
});

it('checks the stored revision when neither the marker nor the payload could be invalidated', async () => {
  const { cache, team, personal, select, me } = await fixture();
  await me();
  cache.set = cache.del = async () => { throw new Error('Read only'); };
  assert.equal((await select(team.id)).status, 200);
  assert.equal(await me(), team.id);
  assert.equal((await select(personal.id)).status, 200);
  assert.equal(await me('/account/workspaces'), personal.id);
  assert.equal((await select(team.id)).status, 200);
});

it('clears a stale snapshot on conflict so the next selection can succeed', async () => {
  const { cache, session, store, team, personal, select, me } = await fixture();
  await me();
  const update = store.updateSessionWorkspace.bind(store);
  store.updateSessionWorkspace = async (...args) => {
    store.updateSessionWorkspace = update;
    await update(session.sessionId, team.id);
    return update(...args);
  };
  assert.equal((await select(personal.id)).status, 409);
  assert.equal(await cache.get(sessionCacheKey(session.tokenHash)), null);
  assert.equal(await me(), team.id);
  assert.equal((await select(personal.id)).status, 200);
});

it('recovers a workspace even when the cache cannot store the new marker', async () => {
  const { config, store, cache, session, team, me } = await fixture();
  const resolved = await resolveBrowserSession(store, session.token, { authMode: 'oidc', cache });
  assert.ok(resolved);
  const target = new URL('/auth/upgrade-handoff', config.APP_PUBLIC_ORIGIN);
  const grant = buildReproofReturnToPath(target, config.SESSION_SECRET!, 'login', resolved.auth.userId, 'team');
  cache.set = async () => { throw new Error('Write refused'); };
  assert.equal(await restoreReproofWorkspace({
    store, cache, requestUrl: new URL(grant, target), secret: config.SESSION_SECRET!,
    rawSession: session.token, resolved, expectedWorkspace: 'team',
  }), true);
  assert.equal(await cache.get(sessionCacheKey(session.tokenHash)), null);
  assert.equal(await me(), team.id);
});
