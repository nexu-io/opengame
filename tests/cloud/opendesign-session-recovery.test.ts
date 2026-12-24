import { accountPaths } from '../../gateway/account-paths.ts';
import { apiUrl } from '../../shared/api-paths.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AmrIdentityClient, amrIdentityCacheKey, type AmrWorkspaceDirectoryEntry, type AmrWorkspaceSnapshot } from '../../src/auth/amr-identity.ts';
import { SESSION_COOKIE_NAME, hasActiveBrowserSessionToken, oneTapUserLogoutEpochCacheKey, sessionCacheKey } from '../../src/auth/session.ts';
import { InMemoryAuthStore, sha256Hex, type AuthKeyValueCache } from '../../src/auth/store.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { createInternalSessionRoutes } from '../../src/routes/internal-session.ts';
import { createProjectsRouter } from '../../src/routes/projects.ts';
import { createAccountRoutes } from '../../src/routes/account.ts';
import { createAuthRoutes } from '../../src/auth/routes.ts';
import { createAuthMiddleware } from '../../src/auth/middleware.ts';
import { Hono } from 'hono';

const AMR_TEST_TOKEN = randomUUID();
const INTERNAL_TOKEN = 'contract1_recovery_secret_0123456789';

function createMemoryCache(): AuthKeyValueCache & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async set(key, value) {
      store.set(key, value);
    },
    async del(key) {
      store.delete(key);
    },
  };
}

function oidcConfig() {
  return parseConfig({
    NODE_ENV: 'test',
    APP_PRODUCT: 'opengame',
    APP_DEPLOYMENT_MODE: 'cloud',
    APP_TRACKING_ENV: 'test',
    AUTH_MODE: 'oidc',
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/opengame',
    REDIS_URL: 'redis://127.0.0.1:6379',
    APP_PUBLIC_ORIGIN: 'http://127.0.0.1:4173',
    OPENGAME_SESSION_RESOLVE_TOKEN: INTERNAL_TOKEN,
    OIDC_ISSUER: 'https://issuer.example.test',
    OIDC_CLIENT_ID: 'opengame-test',
    OIDC_CLIENT_SECRET: 'oidc-secret-test',
    OIDC_REDIRECT_URI: 'http://127.0.0.1:4173/api/auth/callback',
    SESSION_SECRET: 'test_session_secret_minimum_32_characters_long_012345',
    OPENDESIGN_API_URL: 'http://amr.internal.test',
    OPENDESIGN_INTERNAL_API_TOKEN: AMR_TEST_TOKEN,
  });
}

interface MockAmrUserState {
  active: boolean;
  status: string;
  authUserId: string;
  appUserId: string;
  email: string;
  name: string;
  defaultWorkspaceId: string;
  workspaces: Map<string, AmrWorkspaceSnapshot>;
  /** When true, unknown requested workspaceId returns 200 fallback to default instead of 404 workspace_not_found. */
  fallbackToDefaultOnMissing?: boolean;
}

function createMockAmrClient(
  state: MockAmrUserState,
  cache?: AuthKeyValueCache,
): { client: AmrIdentityClient; requests: Array<{ workspaceId: string | null }> } {
  const requests: Array<{ workspaceId: string | null }> = [];
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const requested = url.searchParams.get('workspaceId');
    requests.push({ workspaceId: requested });

    if (!state.active) {
      return new Response(JSON.stringify({ active: false, status: state.status }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let ws = requested ? state.workspaces.get(requested) : state.workspaces.get(state.defaultWorkspaceId);
    if (!ws) {
      if (requested && state.fallbackToDefaultOnMissing) {
        ws = state.workspaces.get(state.defaultWorkspaceId);
      } else {
        return new Response(JSON.stringify({ error: 'workspace_not_found', code: 'workspace_member_required' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // Mirror real AMR directory entries (which omit workspaceMemberId and effectiveWriteAccess).
    const directory: AmrWorkspaceDirectoryEntry[] = [...state.workspaces.values()].map(item => ({
      workspaceId: item.workspaceId,
      workspaceName: item.workspaceName,
      workspaceType: item.workspaceType,
      role: item.role,
      lifecycleState: item.lifecycleState,
      isDefault: item.workspaceId === state.defaultWorkspaceId,
    }));

    return new Response(
      JSON.stringify({
        active: true,
        status: state.status,
        authUserId: state.authUserId,
        appUserId: state.appUserId,
        email: state.email,
        name: state.name,
        image: null,
        workspace: ws,
        workspaces: directory,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const client = new AmrIdentityClient({
    apiUrl: 'http://amr.internal.test',
    internalToken: AMR_TEST_TOKEN,
    cache,
    fetcher,
  });
  return { client, requests };
}

async function seedDualWorkspaceUser(store: InMemoryAuthStore, amrState: MockAmrUserState, activeExternalId: string) {
  let activeInternalId = '';
  let userId = '';
  for (const ws of amrState.workspaces.values()) {
    const projected = await store.projectAmrUserAndWorkspace({
      oidcSub: amrState.authUserId,
      appUserId: amrState.appUserId,
      email: amrState.email,
      displayName: amrState.name,
      avatarUrl: null,
      externalWorkspaceId: ws.workspaceId,
      workspaceName: ws.workspaceName,
      workspaceType: ws.workspaceType === 'team' ? 'team' : 'personal',
      role: ws.role === 'owner' ? 'owner' : ws.role === 'admin' ? 'admin' : 'editor',
    });
    userId = projected.user.id;
    if (ws.workspaceId === activeExternalId) {
      activeInternalId = projected.workspace.id;
    }
  }
  const rawToken = 'sess_token_opendesign_recovery_0123456789';
  const tokenHash = sha256Hex(rawToken);
  const session = await store.createSession({
    userId,
    workspaceId: activeInternalId,
    tokenHash,
    csrfTokenHash: sha256Hex('csrf_token_0123456789'),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return {
    userId,
    session,
    rawToken,
    tokenHash,
    cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
  };
}

function postJson(routes: ReturnType<typeof createInternalSessionRoutes>, path: string, body: object) {
  return routes.request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-service-token': INTERNAL_TOKEN,
    },
    body: JSON.stringify(body),
  });
}

function teamMemberState(): MockAmrUserState {
  return {
    active: true,
    status: 'active',
    authUserId: 'oidc_member_1',
    appUserId: 'app_member_1',
    email: 'member@example.test',
    name: 'Team Member',
    defaultWorkspaceId: 'ws_personal_1',
    workspaces: new Map<string, AmrWorkspaceSnapshot>([
      [
        'ws_personal_1',
        {
          workspaceId: 'ws_personal_1',
          workspaceName: 'Personal',
          workspaceType: 'personal',
          role: 'owner',
          workspaceMemberId: 'mem_personal_1',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
      [
        'ws_team_1',
        {
          workspaceId: 'ws_team_1',
          workspaceName: 'Team Alpha',
          workspaceType: 'team',
          role: 'member',
          workspaceMemberId: 'mem_team_1',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
    ]),
  };
}

function browserApp(store: InMemoryAuthStore, cache: AuthKeyValueCache, amrIdentity: AmrIdentityClient) {
  const config = oidcConfig();
  const app = new Hono();
  app.route('/', createAuthRoutes({ config, store, cache, amrIdentity }));
  const accountAuth = createAuthMiddleware({ config, store, cache, amrIdentity });
  const accountRoutes = createAccountRoutes({
    config,
    authStore: store,
    amrIdentity,
    cache,
    gateway: {
      providerId: 'mock',
      mode: 'mock',
      listMediaModels: async () => [],
      getBillingSummary: async () => ({ plan: 'free', mediaEntitlement: 'free', unavailable: false }),
    } as never,
  });
  for (const prefix of [apiUrl('account'), accountPaths.globalRoot]) {
    app.use(prefix + '/*', accountAuth);
    app.route(prefix, accountRoutes);
  }
  return app;
}

for (const path of [apiUrl('account/summary'), accountPaths.globalSummary]) {
  test(`OPEND-8359: ${path} preserves a team lock during refresh and only recovers after removal`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const headers = { cookie: seeded.cookie };
    // AMR locks the team between authentication and the account directory read.
    const sync = client.syncAndListLiveWorkspaces.bind(client);
    client.syncAndListLiveWorkspaces = async (...args) => {
      const team = state.workspaces.get('ws_team_1');
      if (team) state.workspaces.set('ws_team_1', { ...team, lifecycleState: 'locked' });
      return sync(...args);
    };
    const locked = await app.request(path + '?refresh=true', { headers });
    assert.equal(locked.status, 200);
    const body = await locked.json();
    assert.equal(body.activeWorkspace.id, seeded.session.workspaceId);
    assert.equal(body.activeWorkspace.lifecycleState, 'locked');
    assert.equal(body.activeWorkspace.effectiveWriteAccess, 'read_only');
    assert.equal(body.recoveredFromTeam, undefined);
    assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, seeded.session.workspaceId);

    state.workspaces.delete('ws_team_1');
    const recovered = await app.request(path + '?refresh=true', { headers });
    assert.equal(recovered.status, 200);
    const personal = await recovered.json();
    assert.equal(personal.recoveredFromTeam, true);
    assert.equal(personal.activeWorkspace.externalWorkspaceId, state.defaultWorkspaceId);
    assert.equal(personal.activeWorkspace.lifecycleState, 'active');
    assert.equal(personal.activeWorkspace.effectiveWriteAccess, 'writable');
    assert.equal(personal.activeWorkspace.role, 'owner');
  });
}

for (const root of [accountPaths.globalRoot, accountPaths.root]) {
  test(`OPEND-8359: ${root} denies a switch from a revoked team without moving the session`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const teamId = seeded.session.workspaceId;
    const headers = { cookie: seeded.cookie, Origin: oidcConfig().APP_PUBLIC_ORIGIN };
    assert.equal((await app.request(root + '/summary', { headers })).status, 200);
    state.workspaces.delete('ws_team_1');
    const result = await app.request(root + '/workspaces/switch', {
      method: 'POST', headers, body: JSON.stringify({ workspaceId: teamId, expectedWorkspaceId: teamId }),
    });
    assert.equal(result.status, 403);
    assert.equal(result.headers.get('X-Workspace-Revoked'), '1');
    assert.equal((await result.json()).code, 'WORKSPACE_FORBIDDEN');
    assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, teamId);
  });
}

for (const owner of ['matching', 'different', 'revoked', 'unspecified'] as const) {
  test(`OPEND-8359: logout after team pruning (owner check: ${owner})`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const cookie = seeded.cookie;
    assert.equal(await hasActiveBrowserSessionToken(store, seeded.rawToken, { authMode: 'oidc', cache }), true);
    assert.ok(await cache.get(sessionCacheKey(seeded.tokenHash)));
    state.workspaces.delete('ws_team_1');
    assert.equal(await store.pruneStaleAmrMemberships(seeded.userId, [state.defaultWorkspaceId]), 1);
    if (owner === 'revoked') await store.revokeSessionByTokenHash(seeded.tokenHash);

    const headers = new Headers({ cookie, Origin: oidcConfig().APP_PUBLIC_ORIGIN });
    if (owner !== 'unspecified') {
      headers.set('x-expected-app-user-id', encodeURIComponent(owner === 'different' ? 'app_other' : state.appUserId));
    }
    const logout = await app.request('/auth/logout', { method: 'POST', headers });
    const active = await store.findActiveSessionByTokenHash(seeded.tokenHash);
    const barrier = await cache.get(oneTapUserLogoutEpochCacheKey(seeded.userId));
    if (owner === 'different' || owner === 'revoked') {
      assert.equal(logout.status, owner === 'different' ? 409 : 200);
      assert.deepEqual(await logout.json(), owner === 'different'
        ? { ok: false, code: 'ACCOUNT_MISMATCH' }
        : { ok: true, status: 'no_session' });
      assert.equal(logout.headers.has('set-cookie'), false);
      assert.equal(barrier, null);
      assert.equal(active?.workspaceId, owner === 'different' ? seeded.session.workspaceId : undefined);
      return;
    }
    assert.equal(logout.status, 200);
    assert.deepEqual(await logout.json(), { ok: true });
    assert.ok(logout.headers.get('set-cookie')?.includes(SESSION_COOKIE_NAME + '=; Path=/; Max-Age=0'));
    assert.equal(active, null);
    assert.ok(barrier);
    assert.equal(await cache.get(sessionCacheKey(seeded.tokenHash)), null);
    assert.equal((await app.request('/auth/me', { headers: { cookie } })).status, 401);
  });
}

for (const [bootstrap, membership] of [
  ['/auth/me', 'stale'],
  ['/auth/me', 'pruned'],
  [apiUrl('account/summary'), 'stale'],
  [apiUrl('account/summary'), 'pruned'],
  [accountPaths.globalSummary, 'stale'],
  [accountPaths.globalSummary, 'pruned'],
] as const) {
  test(`OPEND-8359: ${bootstrap} recovers the original cookie after team removal with ${membership} local membership`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const teamId = seeded.session.workspaceId;
    const personal = (await store.listUserWorkspaces(seeded.userId)).find(w => w.externalWorkspaceId === state.defaultWorkspaceId);
    assert.ok(personal);
    const headers = { cookie: seeded.cookie };
    const teamHeaders = { ...headers, 'X-OpenMotion-Workspace-Id': teamId };
    const resource = apiUrl('account/resolution-cap');
    assert.equal((await app.request(resource, { headers })).status, 200);

    state.workspaces.delete('ws_team_1');
    if (membership === 'pruned') {
      assert.equal(await store.pruneStaleAmrMemberships(seeded.userId, [state.defaultWorkspaceId]), 1);
    } else {
      // A member can lose access before the cached identity expires.
      assert.ok(await cache.get(amrIdentityCacheKey(state.authUserId, 'ws_team_1')));
    }
    assert.equal(await hasActiveBrowserSessionToken(store, seeded.rawToken, { authMode: 'oidc', cache }), true);
    if (membership === 'stale') {
      const write = await app.request(resource, {
        method: 'POST',
        headers: { ...headers, Origin: oidcConfig().APP_PUBLIC_ORIGIN },
      });
      assert.equal(write.status, 404);
      assert.equal(write.headers.get('X-Workspace-Revoked'), '1');
      assert.equal((await write.json() as { code: string }).code, 'PROJECT_NOT_FOUND');
      assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, teamId);
    }
    const protectedResponse = await app.request(resource, { headers });
    assert.equal(protectedResponse.headers.get('X-Workspace-Revoked'), '1');
    for (const denied of [
      protectedResponse,
      await app.request(bootstrap, { headers: teamHeaders }),
    ]) {
      assert.equal(denied.status, 403);
      assert.equal((await denied.json() as { code: string }).code, 'WORKSPACE_FORBIDDEN');
    }
    assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, teamId);

    const recovered = await app.request(bootstrap, { headers });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.headers.get('X-OpenMotion-Workspace-Recovered'), '1');
    const body = await recovered.json() as {
      authenticated: boolean;
      user: { id: string };
      recoveredFromTeam?: boolean;
      activeWorkspaceId?: string;
      activeWorkspace?: { id: string };
      workspaces: Array<{ id: string }>;
    };
    assert.equal(body.authenticated, true);
    assert.equal(body.recoveredFromTeam, true);
    assert.equal(body.user.id, seeded.userId);
    assert.equal(bootstrap === '/auth/me' ? body.activeWorkspaceId : body.activeWorkspace?.id, personal.id);
    assert.deepEqual(body.workspaces.map(w => w.id), [personal.id]);
    const session = await store.findActiveSessionByTokenHash(seeded.tokenHash);
    assert.equal(session?.id, seeded.session.id);
    assert.equal(session?.workspaceId, personal.id);

    const refreshed = await app.request('/auth/me', { headers });
    assert.equal(refreshed.status, 200);
    const current = await refreshed.json() as { activeWorkspaceId: string; recoveredFromTeam?: boolean };
    assert.equal(current.activeWorkspaceId, personal.id);
    assert.equal(current.recoveredFromTeam, undefined);
    assert.equal((await app.request(resource, { headers })).status, 200);
    const scoped = await app.request(resource, { headers: teamHeaders });
    assert.equal(scoped.status, 403);
    assert.equal(scoped.headers.has('X-Workspace-Revoked'), false);
  });
}

for (const bootstrap of ['/auth/me', apiUrl('account/summary')]) {
  test(`OPEND-8359: reloading ${bootstrap} bypasses a cached positive team membership`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const headers = { cookie: seeded.cookie };
    assert.equal((await app.request(bootstrap, { headers })).status, 200);
    assert.ok(await cache.get(amrIdentityCacheKey(state.authUserId, 'ws_team_1')));
    state.workspaces.delete('ws_team_1');
    const refreshed = await app.request(bootstrap, { headers });
    assert.equal(refreshed.status, 200);
    const session = await store.findActiveSessionByTokenHash(seeded.tokenHash);
    assert.ok(session);
    assert.equal((await store.findWorkspaceById(session.workspaceId))?.externalWorkspaceId, state.defaultWorkspaceId);
  });
}

test('OPEND-8359: an inactive AMR account cannot recover through its local Personal membership', async () => {
  const store = new InMemoryAuthStore();
  const cache = createMemoryCache();
  const state = teamMemberState();
  const { client } = createMockAmrClient(state, cache);
  const app = browserApp(store, cache, client);
  const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
  await store.pruneStaleAmrMemberships(seeded.userId, [state.defaultWorkspaceId]);
  state.active = false;
  const response = await app.request('/auth/me', { headers: { cookie: seeded.cookie } });
  assert.equal(response.status, 401);
  assert.equal(response.headers.has('X-Workspace-Revoked'), false);
  assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, seeded.session.workspaceId);
});

test('OPEND-7962: removed team member recovers to Personal on bootstrap, blocks non-bootstrap/re-login access, and can switch directly to Personal', async () => {
  const store = new InMemoryAuthStore();
  const cache = createMemoryCache();
  const amrState = teamMemberState();
  const { client: amrIdentity } = createMockAmrClient(amrState, cache);
  const seeded = await seedDualWorkspaceUser(store, amrState, 'ws_team_1');
  const routes = createInternalSessionRoutes({
    config: oidcConfig(),
    db: {} as never,
    store,
    cache,
    amrIdentity,
  });

  // Prime caches while still a member of Team Alpha.
  const beforeRemoval = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    allowPersonalRecovery: true,
  });
  assert.equal(beforeRemoval.status, 200);
  const beforeJson = (await beforeRemoval.json()) as { activeWorkspaceId: string; workspaces: Array<{ workspaceId: string }> };
  assert.equal(beforeJson.activeWorkspaceId, 'ws_team_1');
  assert.deepEqual(beforeJson.workspaces.map(w => w.workspaceId), ['ws_personal_1', 'ws_team_1']);

  // Admin removes the member from Team Alpha in AMR (local DB still retains stale workspace_members row!).
  amrState.workspaces.delete('ws_team_1');

  // 1. Non-bootstrap request (e.g. open editor state poll / export / copy) returns 403 WORKSPACE_FORBIDDEN (never 404/502) and never mutates session.
  const deniedPoll = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    workspaceId: 'ws_team_1',
  });
  assert.equal(deniedPoll.status, 403);
  const deniedBody = (await deniedPoll.json()) as { code: string };
  assert.equal(deniedBody.code, 'WORKSPACE_FORBIDDEN');

  // 2. Explicit switch away from revoked team directly to Personal returns 200 (never 503).
  const switchedToPersonal = await postJson(routes, '/api/internal/session/workspace', {
    cookie: seeded.cookie,
    workspaceId: 'ws_personal_1',
  });
  assert.equal(switchedToPersonal.status, 200);
  assert.deepEqual(await switchedToPersonal.json(), { ok: true, activeWorkspaceId: 'ws_personal_1' });

  // Switching back to the revoked team fails closed with 403 even though local DB row still exists.
  const switchBackDenied = await postJson(routes, '/api/internal/session/workspace', {
    cookie: seeded.cookie,
    workspaceId: 'ws_team_1',
  });
  assert.equal(switchBackDenied.status, 403);

  // 3. Put session back onto revoked team to verify bootstrap recovery (reload -> 200 Personal, never 502).
  const teamLocal = (await store.listUserWorkspaces(seeded.userId)).find(w => w.externalWorkspaceId === 'ws_team_1')!;
  const personalLocal = (await store.listUserWorkspaces(seeded.userId)).find(w => w.externalWorkspaceId === 'ws_personal_1')!;
  await store.updateSessionWorkspace(seeded.session.id, teamLocal.id);
  await cache.set(sessionCacheKey(seeded.tokenHash), JSON.stringify({ stale: true }), 60);

  const recovered = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    allowPersonalRecovery: true,
  });
  assert.equal(recovered.status, 200);
  const recoveredJson = (await recovered.json()) as {
    activeWorkspaceId: string;
    workspaces: Array<{ workspaceId: string }>;
  };
  assert.equal(recoveredJson.activeWorkspaceId, 'ws_personal_1');
  assert.deepEqual(recoveredJson.workspaces.map(w => w.workspaceId), ['ws_personal_1']);
  assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, personalLocal.id);
  assert.equal(cache.store.has(sessionCacheKey(seeded.tokenHash)), false);

  // 4. Simulate fresh re-login after removal (new session on Personal, stale Team row STILL in local DB).
  const reloginToken = 'sess_token_relogin_after_removal_01234567';
  const reloginSession = await store.createSession({
    userId: seeded.userId,
    workspaceId: personalLocal.id,
    tokenHash: sha256Hex(reloginToken),
    csrfTokenHash: sha256Hex('csrf_relogin_01234567'),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  assert.ok(reloginSession.id);
  const reloginCookie = `${SESSION_COOKIE_NAME}=${reloginToken}`;

  const reloginResolved = await postJson(routes, '/api/internal/session/resolve', {
    cookie: reloginCookie,
    allowPersonalRecovery: true,
  });
  assert.equal(reloginResolved.status, 200);
  const reloginJson = (await reloginResolved.json()) as {
    activeWorkspaceId: string;
    workspaces: Array<{ workspaceId: string }>;
  };
  assert.equal(reloginJson.activeWorkspaceId, 'ws_personal_1');
  // Revoked team MUST NOT leak into workspaces[] after re-login.
  assert.deepEqual(reloginJson.workspaces.map(w => w.workspaceId), ['ws_personal_1']);

  // Direct cross-workspace access to revoked team after re-login MUST return 403.
  const reloginTeamProbe = await postJson(routes, '/api/internal/session/resolve', {
    cookie: reloginCookie,
    workspaceId: 'ws_team_1',
  });
  assert.equal(reloginTeamProbe.status, 403);
});

test('OPEND-7962: bootstrap also recovers cleanly when AMR returns fallback Personal workspace instead of 404', async () => {
  const store = new InMemoryAuthStore();
  const amrState: MockAmrUserState = {
    active: true,
    status: 'active',
    authUserId: 'oidc_member_fallback',
    appUserId: 'app_member_fallback',
    email: 'fallback@example.test',
    name: 'Fallback Member',
    defaultWorkspaceId: 'ws_personal_fb',
    fallbackToDefaultOnMissing: true,
    workspaces: new Map<string, AmrWorkspaceSnapshot>([
      [
        'ws_personal_fb',
        {
          workspaceId: 'ws_personal_fb',
          workspaceName: 'Personal',
          workspaceType: 'personal',
          role: 'owner',
          workspaceMemberId: 'mem_personal_fb',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
      [
        'ws_team_fb',
        {
          workspaceId: 'ws_team_fb',
          workspaceName: 'Team Fallback',
          workspaceType: 'team',
          role: 'member',
          workspaceMemberId: 'mem_team_fb',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
    ]),
  };
  const { client: amrIdentity } = createMockAmrClient(amrState);
  const seeded = await seedDualWorkspaceUser(store, amrState, 'ws_team_fb');
  const routes = createInternalSessionRoutes({
    config: oidcConfig(),
    db: {} as never,
    store,
    amrIdentity,
  });

  // Remove team membership.
  amrState.workspaces.delete('ws_team_fb');

  // Non-bootstrap must still reject with 403.
  const nonBootstrap = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
  });
  assert.equal(nonBootstrap.status, 403);

  // Bootstrap recovers to Personal.
  const bootstrap = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    allowPersonalRecovery: true,
  });
  assert.equal(bootstrap.status, 200);
  const body = (await bootstrap.json()) as { activeWorkspaceId: string; workspaces: Array<{ workspaceId: string }> };
  assert.equal(body.activeWorkspaceId, 'ws_personal_fb');
  assert.deepEqual(body.workspaces.map(w => w.workspaceId), ['ws_personal_fb']);
});

test('OPEND-7961: read-only team membership keeps canonical read_only write access and workspaceMemberId when Personal workspace is active', async () => {
  const store = new InMemoryAuthStore();
  const amrState: MockAmrUserState = {
    active: true,
    status: 'active',
    authUserId: 'oidc_dual_ro',
    appUserId: 'app_dual_ro',
    email: 'dual-ro@example.test',
    name: 'Dual ReadOnly',
    defaultWorkspaceId: 'ws_personal_ro',
    workspaces: new Map<string, AmrWorkspaceSnapshot>([
      [
        'ws_personal_ro',
        {
          workspaceId: 'ws_personal_ro',
          workspaceName: 'Personal',
          workspaceType: 'personal',
          role: 'owner',
          workspaceMemberId: 'mem_personal_ro',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
      [
        'ws_team_ro',
        {
          workspaceId: 'ws_team_ro',
          workspaceName: 'Team Frozen',
          workspaceType: 'team',
          role: 'member',
          workspaceMemberId: 'mem_team_ro',
          lifecycleState: 'active',
          effectiveWriteAccess: 'read_only',
        },
      ],
    ]),
  };
  const { client: amrIdentity } = createMockAmrClient(amrState);
  const seeded = await seedDualWorkspaceUser(store, amrState, 'ws_personal_ro');
  const routes = createInternalSessionRoutes({
    config: oidcConfig(),
    db: {} as never,
    store,
    amrIdentity,
  });

  // 1. Active workspace is Personal -> session resolve MUST still report Team as read_only with its canonical workspaceMemberId.
  const resolved = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    allowPersonalRecovery: true,
  });
  assert.equal(resolved.status, 200);
  const json = (await resolved.json()) as {
    activeWorkspaceId: string;
    workspaces: Array<{
      workspaceId: string;
      workspaceMemberId: string;
      effectiveWriteAccess: string;
    }>;
  };
  assert.equal(json.activeWorkspaceId, 'ws_personal_ro');
  const personal = json.workspaces.find(w => w.workspaceId === 'ws_personal_ro');
  const team = json.workspaces.find(w => w.workspaceId === 'ws_team_ro');
  assert.equal(personal?.effectiveWriteAccess, 'writable');
  assert.equal(personal?.workspaceMemberId, 'mem_personal_ro');
  assert.equal(team?.effectiveWriteAccess, 'read_only');
  assert.equal(team?.workspaceMemberId, 'mem_team_ro');
  assert.notEqual(team?.workspaceMemberId, amrState.appUserId);

  // 2. Explicit cross-workspace query targeting the Team while Personal is active also preserves read_only + canonical member ID.
  const teamScoped = await postJson(routes, '/api/internal/session/resolve', {
    cookie: seeded.cookie,
    workspaceId: 'ws_team_ro',
  });
  assert.equal(teamScoped.status, 200);
  const scopedJson = (await teamScoped.json()) as {
    workspaces: Array<{
      workspaceId: string;
      workspaceMemberId: string;
      effectiveWriteAccess: string;
    }>;
  };
  const scopedTeam = scopedJson.workspaces.find(w => w.workspaceId === 'ws_team_ro');
  assert.equal(scopedTeam?.effectiveWriteAccess, 'read_only');
  assert.equal(scopedTeam?.workspaceMemberId, 'mem_team_ro');
});

test('OPEND-7962: removing a team member prunes stale local team on re-login and filters /motion-api/account/summary, /workspaces, and /workspaces/switch against live AMR', async () => {
  const store = new InMemoryAuthStore();
  const cache = createMemoryCache();
  const amrState: MockAmrUserState = {
    active: true,
    status: 'active',
    authUserId: 'auth_u_7962',
    appUserId: 'app_u_7962',
    email: 'amy.7962@example.test',
    name: 'Amy Shang',
    defaultWorkspaceId: 'ws_personal_7962',
    workspaces: new Map([
      [
        'ws_personal_7962',
        {
          workspaceId: 'ws_personal_7962',
          workspaceName: "Amy Shang's workspace",
          workspaceType: 'personal',
          role: 'owner',
          workspaceMemberId: 'mem_personal_7962',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
      [
        'ws_team_max',
        {
          workspaceId: 'ws_team_max',
          workspaceName: 'max',
          workspaceType: 'team',
          role: 'member',
          workspaceMemberId: 'mem_team_max',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
    ]),
  };
  const { client: amrIdentity } = createMockAmrClient(amrState, cache);
  const config = oidcConfig();

  // 1. Initial login while still a member of team `max` projects both Personal and `max`.
  const initialLogin = await amrIdentity.resolveAndProjectLogin(store, {
    authUserId: amrState.authUserId,
    email: amrState.email,
    displayName: amrState.name,
  });
  const beforeRemoval = await store.listUserWorkspaces(initialLogin.membership.user.id);
  const teamLocalRow = beforeRemoval.find(w => w.externalWorkspaceId === 'ws_team_max');
  assert.ok(teamLocalRow, 'Team max should be projected before removal');
  assert.equal(beforeRemoval.length, 2);

  // Create an active cookie session on Personal workspace.
  const rawToken = `tok_${randomUUID().replaceAll('-', '')}`;
  await store.createSession({
    userId: initialLogin.membership.user.id,
    workspaceId: initialLogin.membership.workspace.id,
    tokenHash: sha256Hex(rawToken),
    csrfTokenHash: sha256Hex('csrf_7962'),
    expiresAt: new Date(Date.now() + 3_600_000),
  });

  // 2. Owner removes Amy from team `max` in AMR.
  amrState.workspaces.delete('ws_team_max');

  // Mount /motion-api/account with live AMR identity wired.
  const app = browserApp(store, cache, amrIdentity);

  // 3. Attempting to switch into stale local team UUID MUST be rejected 403 WORKSPACE_FORBIDDEN.
  const switchRes = await app.request('http://127.0.0.1:4173/motion-api/account/workspaces/switch', {
    method: 'POST',
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
      origin: config.APP_PUBLIC_ORIGIN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ workspaceId: teamLocalRow.id }),
  });
  assert.equal(switchRes.status, 403);
  const switchBody = (await switchRes.json()) as { code: string };
  assert.equal(switchBody.code, 'WORKSPACE_FORBIDDEN');

  // 4. GET /motion-api/account/summary and /workspaces MUST NOT return removed team `max`.
  const summaryRes = await app.request('http://127.0.0.1:4173/motion-api/account/summary', {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${rawToken}` },
  });
  assert.equal(summaryRes.status, 200);
  const summary = (await summaryRes.json()) as {
    workspaces: Array<{ id: string; name: string; externalWorkspaceId: string | null }>;
  };
  assert.deepEqual(
    summary.workspaces.map(w => w.externalWorkspaceId),
    ['ws_personal_7962'],
  );

  const workspacesRes = await app.request('http://127.0.0.1:4173/motion-api/account/workspaces', {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${rawToken}` },
  });
  assert.equal(workspacesRes.status, 200);
  const wsList = (await workspacesRes.json()) as {
    workspaces: Array<{ externalWorkspaceId: string | null }>;
  };
  assert.deepEqual(
    wsList.workspaces.map(w => w.externalWorkspaceId),
    ['ws_personal_7962'],
  );

  // 5. Even if a stale team row existed in local store before incognito re-login, resolveAndProjectLogin prunes it immediately.
  await store.projectAmrUserAndWorkspace({
    oidcSub: amrState.authUserId,
    appUserId: amrState.appUserId,
    email: amrState.email,
    displayName: amrState.name,
    externalWorkspaceId: 'ws_team_max',
    workspaceName: 'max',
    workspaceType: 'team',
    role: 'editor',
  });
  assert.equal((await store.listUserWorkspaces(initialLogin.membership.user.id)).length, 2);

  await amrIdentity.resolveAndProjectLogin(store, {
    authUserId: amrState.authUserId,
    email: amrState.email,
    displayName: amrState.name,
  });
  const afterRelogin = await store.listUserWorkspaces(initialLogin.membership.user.id);
  assert.deepEqual(
    afterRelogin.map(w => w.externalWorkspaceId),
    ['ws_personal_7962'],
  );
});

test('OPEND-8359: removing a member while their active browser session is on the team auto-recovers to personal workspace without forcing logout', async () => {
  const store = new InMemoryAuthStore();
  const cache = createMemoryCache();
  const amrState: MockAmrUserState = {
    active: true,
    status: 'active',
    authUserId: 'auth_u_8359',
    appUserId: 'app_u_8359',
    email: 'amy.8359@example.test',
    name: 'Amy Shang',
    defaultWorkspaceId: 'ws_personal_8359',
    workspaces: new Map([
      [
        'ws_personal_8359',
        {
          workspaceId: 'ws_personal_8359',
          workspaceName: "Amy Shang's workspace",
          workspaceType: 'personal',
          role: 'owner',
          workspaceMemberId: 'mem_personal_8359',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
      [
        'ws_team_max_8359',
        {
          workspaceId: 'ws_team_max_8359',
          workspaceName: 'max',
          workspaceType: 'team',
          role: 'member',
          workspaceMemberId: 'mem_team_max_8359',
          lifecycleState: 'active',
          effectiveWriteAccess: 'writable',
        },
      ],
    ]),
  };
  const { client: amrIdentity } = createMockAmrClient(amrState, cache);
  const config = oidcConfig();

  const initialLogin = await amrIdentity.resolveAndProjectLogin(store, {
    authUserId: amrState.authUserId,
    email: amrState.email,
    displayName: amrState.name,
  });
  const allWorkspaces = await store.listUserWorkspaces(initialLogin.membership.user.id);
  const teamRow = allWorkspaces.find(w => w.externalWorkspaceId === 'ws_team_max_8359')!;
  const personalRow = allWorkspaces.find(w => w.externalWorkspaceId === 'ws_personal_8359')!;
  assert.ok(teamRow && personalRow);

  // Active browser cookie session is currently on team `max`.
  const rawToken = `tok_${randomUUID().replaceAll('-', '')}`;
  await store.createSession({
    userId: initialLogin.membership.user.id,
    workspaceId: teamRow.id,
    tokenHash: sha256Hex(rawToken),
    csrfTokenHash: sha256Hex('csrf_8359'),
    expiresAt: new Date(Date.now() + 3_600_000),
  });

  // Owner removes Amy from team `max` in AMR.
  amrState.workspaces.delete('ws_team_max_8359');

  const app = new Hono();
  app.use('/motion-api/account/*', createAuthMiddleware({ config, store, cache, amrIdentity }));
  app.route(
    '/motion-api/account',
    createAccountRoutes({
      config,
      authStore: store,
      amrIdentity,
      cache,
      gateway: {
        providerId: 'mock',
        mode: 'mock',
        listMediaModels: async () => [],
        getBillingSummary: async () => ({ plan: 'free', mediaEntitlement: 'free', unavailable: false }),
      } as never,
    }),
  );

  // 1. Account summary MUST recover cleanly to personal workspace (200) instead of 404 or logging out.
  const summaryRes = await app.request('http://127.0.0.1:4173/motion-api/account/summary', {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${rawToken}` },
  });
  assert.equal(summaryRes.status, 200);
  const summary = (await summaryRes.json()) as {
    authenticated: boolean;
    activeWorkspace: { id: string; externalWorkspaceId: string | null };
    workspaces: Array<{ id: string; externalWorkspaceId: string | null }>;
  };
  assert.equal(summary.authenticated, true);
  assert.equal(summary.activeWorkspace.id, personalRow.id);
  assert.equal(summary.activeWorkspace.externalWorkspaceId, 'ws_personal_8359');
  assert.deepEqual(
    summary.workspaces.map(w => w.externalWorkspaceId),
    ['ws_personal_8359'],
  );

  // 2. Hard-refresh session probe MUST stay signed in (never reverts to guest).
  const activeAfterPrune = await hasActiveBrowserSessionToken(store, rawToken, {
    authMode: 'oidc',
    cache,
  });
  assert.equal(activeAfterPrune, true);

  // 3. Explicit header targeting the removed team workspace MUST still fail closed (403).
  const explicitTeamRes = await app.request('http://127.0.0.1:4173/motion-api/account/summary', {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
      'x-openmotion-workspace-id': teamRow.id,
    },
  });
  assert.equal(explicitTeamRes.status, 403);
});

for (const method of ['GET', 'PATCH']) {
  test(`OPEND-8359: a cached team role cannot authorize project ${method} before recovery`, async () => {
    const store = new InMemoryAuthStore();
    const cache = createMemoryCache();
    const state = teamMemberState();
    const { client } = createMockAmrClient(state, cache);
    const app = browserApp(store, cache, client);
    const seeded = await seedDualWorkspaceUser(store, state, 'ws_team_1');
    const calls: string[] = [];
    app.use(apiUrl('projects') + '*', createAuthMiddleware({ config: oidcConfig(), store, cache, amrIdentity: client }));
    app.route('/', createProjectsRouter({
      workspace: {
        async getCatalog() { calls.push('read'); return { projects: [] }; },
        async renameProject() { calls.push('rename'); return { applied: true }; },
      },
    } as never));
    const headers = { cookie: seeded.cookie, Origin: oidcConfig().APP_PUBLIC_ORIGIN };
    const request = () => app.request(apiUrl(method === 'GET' ? 'projects' : 'projects/fixture'), {
      method, headers, body: method === 'PATCH' ? JSON.stringify({ title: 'After' }) : undefined,
    });
    assert.equal((await request()).status, 200);
    assert.deepEqual(calls, method === 'GET' ? ['read'] : ['rename', 'read']);
    calls.length = 0;
    assert.ok(await cache.get(amrIdentityCacheKey(state.authUserId, 'ws_team_1')));
    state.workspaces.delete('ws_team_1');
    const denied = await request();
    assert.equal(denied.status, method === 'GET' ? 403 : 404);
    assert.equal(denied.headers.get('X-Workspace-Revoked'), '1');
    assert.equal((await store.findActiveSessionByTokenHash(seeded.tokenHash))?.workspaceId, seeded.session.workspaceId);
    assert.equal((await app.request('/auth/me', { headers })).status, 200);
    assert.deepEqual(calls, [], 'Do not execute or replay the revoked operation');
  });
}
