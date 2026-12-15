import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getRequestListener } from '@hono/node-server';
import { AmrPilotAuthClient } from '../../src/auth/amr-pilot-auth.ts';
import { fixedTestOrigin, patPolicy } from '../../src/auth/pat-policy.ts';
import { createPat } from '../../src/auth/pat.ts';
import {
  amrPilotPatCacheKey,
  amrPilotPatSessionKey,
  createBrowserSession,
} from '../../src/auth/session.ts';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/store.ts';
import type { AuthContext, PatScope } from '../../src/contracts/auth.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import {
  amrPilotPatSession,
  createApiApp,
  loadCloudBridge,
  type CreateApiAppDeps,
} from '../../src/entrypoints/api.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';

const PUBLIC_ORIGIN = 'https://app.example.test';
const PREVIEW_ORIGIN = 'https://preview.example.test';

function makeApiConfig(
  dataDir: string,
  overrides: Record<string, string | undefined> = {},
): AppConfig {
  return parseConfig({
    APP_PRODUCT: 'opengame',
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
    PREVIEW_PUBLIC_ORIGIN: PREVIEW_ORIGIN,
    APP_DATA_DIR: dataDir,
    AUTH_MODE: 'oidc',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'opengame-test',
    OIDC_CLIENT_SECRET: 'opengame-test-secret',
    SESSION_SECRET: 's'.repeat(40),
    MODEL_GATEWAY_MODE: 'mock',
    LOG_LEVEL: 'error',
    DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/opengame',
    REDIS_URL: 'redis://127.0.0.1:6379',
    ...overrides,
  });
}

async function seedUserAndPat(
  scopes?: readonly PatScope[],
  role: 'owner' | 'editor' | 'viewer' = 'editor',
  externalWorkspaceId = 'ext-ws-eval-1',
) {
  const store = new InMemoryAuthStore();
  if (role === 'owner') {
    const owner = await store.upsertOidcUserAndWorkspace({
      oidcSub: 'oidc-eval-owner',
      email: 'eval-owner@example.test',
      displayName: 'Eval Owner',
      externalWorkspaceId,
    });
    const auth: AuthContext = {
      workspaceId: owner.workspace.id,
      userId: owner.user.id,
      role: 'owner',
      scopes: ['projects:read', 'projects:write', 'mcp:tools', 'workspace:admin'],
      authMode: 'oidc',
      authMethod: 'session_cookie',
    };
    const pat = await createPat(store, auth, {
      name: 'eval-owner-pat',
      ...(scopes ? { scopes } : {}),
    });
    return { store, workspaceId: owner.workspace.id, userId: owner.user.id, pat };
  }

  const member = await store.projectAmrUserAndWorkspace({
    oidcSub: `oidc-eval-${role}`,
    appUserId: `amr-user-${role}`,
    email: `eval-${role}@example.test`,
    displayName: `Eval ${role}`,
    externalWorkspaceId,
    workspaceName: 'Eval Workspace',
    role,
  });
  const auth: AuthContext = {
    workspaceId: member.workspace.id,
    userId: member.user.id,
    role,
    scopes:
      role === 'viewer'
        ? ['projects:read', 'mcp:tools']
        : ['projects:read', 'projects:write', 'mcp:tools'],
    authMode: 'oidc',
    authMethod: 'session_cookie',
  };
  const pat = await createPat(store, auth, {
    name: `eval-${role}-pat`,
    ...(scopes ? { scopes } : {}),
  });
  return { store, workspaceId: member.workspace.id, userId: member.user.id, pat };
}

test('parseConfig defaults all three declarative eval/PAT flags to false and parses explicit true', () => {
  const baseEnv = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/opengame',
    REDIS_URL: 'redis://127.0.0.1:6379',
    AUTH_MODE: 'dev',
    MODEL_GATEWAY_MODE: 'mock',
    SESSION_SECRET: 's'.repeat(40),
  };
  const defaults = parseConfig(baseEnv);
  assert.equal(defaults.PAT_AUTH_ENABLED, false);
  assert.equal(defaults.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE, false);
  assert.equal(defaults.APP_GAME_ARCHIVE_IMPORT_ENABLED, false);

  const enabled = parseConfig({
    ...baseEnv,
    PAT_AUTH_ENABLED: 'true',
    APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE: 'true',
    APP_GAME_ARCHIVE_IMPORT_ENABLED: 'true',
  });
  assert.equal(enabled.PAT_AUTH_ENABLED, true);
  assert.equal(enabled.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE, true);
  assert.equal(enabled.APP_GAME_ARCHIVE_IMPORT_ENABLED, true);
});

test('amrPilotPatSession aligns active workspace externalWorkspaceId, caches identity, respects patAuthEnabled=false, and invalidates on revocation', async () => {
  const { store, workspaceId, userId, pat } = await seedUserAndPat(
    ['projects:read', 'projects:write', 'mcp:tools'],
    'editor',
    'ext-ws-team-active',
  );
  const cacheMap = new Map<string, string>();
  const cache = {
    get: async (k: string) => cacheMap.get(k) ?? null,
    set: async (k: string, v: string) => {
      cacheMap.set(k, v);
    },
  };
  let resolveCalls = 0;
  const amrClient = {
    resolveIdentity: async (oidcSub: string) => {
      resolveCalls += 1;
      assert.equal(oidcSub, 'oidc-eval-editor');
      // Upstream AMR returns the user's personal default workspace; session must align to active PAT workspace.
      return { actor: 'amr-eval-actor', workspace: 'ext-ws-personal-default' };
    },
  };

  // Fail-closed when patAuthEnabled is false: zero AMR calls.
  const disabledSession = amrPilotPatSession(pat.id, cache, store, amrClient, patPolicy({ PAT_AUTH_ENABLED: false }));
  assert.equal(await disabledSession.readIdentity(), null);
  assert.equal(resolveCalls, 0);

  const session = amrPilotPatSession(pat.id, cache, store, amrClient, patPolicy({ PAT_AUTH_ENABLED: true }));
  assert.equal(session.key, amrPilotPatSessionKey(pat.id));
  assert.deepEqual(await session.readIdentity(), {
    actor: 'amr-eval-actor',
    workspace: 'ext-ws-team-active',
  });
  assert.equal(resolveCalls, 1);
  assert.ok(cacheMap.has(amrPilotPatCacheKey(pat.id)));

  // Second read hits cache without calling AMR again.
  assert.deepEqual(await session.readIdentity(), {
    actor: 'amr-eval-actor',
    workspace: 'ext-ws-team-active',
  });
  assert.equal(resolveCalls, 1);

  // Revoking the PAT immediately returns null even while cache still holds the entry.
  await store.revokePat(workspaceId, pat.id, userId);
  assert.equal(await session.readIdentity(), null);
  assert.equal(resolveCalls, 1);
});

test('amrPilotPatSession denies read-only PATs, viewer members, and inactive AMR 403 while propagating transient 503', async () => {
  const readOnly = await seedUserAndPat(['projects:read', 'assets:read'], 'owner');
  let amrCalls = 0;
  const spyAmr = {
    resolveIdentity: async () => {
      amrCalls += 1;
      return { actor: 'amr-eval-actor', workspace: 'ext-ws-eval-1' };
    },
  };
  assert.equal(
    await amrPilotPatSession(readOnly.pat.id, { get: async () => null }, readOnly.store, spyAmr, patPolicy({ PAT_AUTH_ENABLED: true })).readIdentity(),
    null,
  );
  assert.equal(amrCalls, 0);

  const viewer = await seedUserAndPat(['projects:read', 'mcp:tools'], 'viewer');
  assert.equal(
    await amrPilotPatSession(viewer.pat.id, { get: async () => null }, viewer.store, spyAmr, patPolicy({ PAT_AUTH_ENABLED: true })).readIdentity(),
    null,
  );
  assert.equal(amrCalls, 0);

  const { store, pat } = await seedUserAndPat(['projects:write', 'mcp:tools'], 'editor');
  const forbiddenSession = amrPilotPatSession(pat.id, { get: async () => null }, store, {
    resolveIdentity: async () => {
      throw new CloudError('FORBIDDEN', 'Your AMR account is inactive.', { status: 403 });
    },
  }, patPolicy({ PAT_AUTH_ENABLED: true }));
  assert.equal(await forbiddenSession.readIdentity(), null);

  const transientClient = new AmrPilotAuthClient({
    baseUrl: 'https://amr.example.test',
    serviceToken: 'x'.repeat(40),
    fetch: async () => new Response('unavailable', { status: 503 }),
  });
  await assert.rejects(
    amrPilotPatSession(pat.id, { get: async () => null }, store, transientClient, patPolicy({ PAT_AUTH_ENABLED: true })).readIdentity(),
    (err: unknown) => {
      assert.ok(err instanceof CloudError);
      assert.equal(err.status, 503);
      return true;
    },
  );
});

test('API app enforces PAT_AUTH_ENABLED declarative gate, integration discovery, MCP guidance, and Cloud Bridge scope/RBAC/CSRF invariants', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'og-pat-gate-'));
  try {
    const authStore = new InMemoryAuthStore();
    const authCache = new InMemoryAuthCache();
    const owner = await authStore.upsertOidcUserAndWorkspace({
      oidcSub: 'oidc-owner-1',
      email: 'owner@example.test',
      displayName: 'Owner',
      externalWorkspaceId: 'ext-ws-1',
    });
    const viewer = await authStore.projectAmrUserAndWorkspace({
      oidcSub: 'oidc-viewer-1',
      appUserId: 'amr-viewer-1',
      email: 'viewer@example.test',
      displayName: 'Viewer',
      externalWorkspaceId: 'ext-ws-1',
      workspaceName: 'Team',
      role: 'viewer',
    });
    const ownerBrowser = await createBrowserSession(authStore, {
      workspaceId: owner.workspace.id,
      userId: owner.user.id,
    });
    const ownerAuth: AuthContext = {
      workspaceId: owner.workspace.id,
      userId: owner.user.id,
      role: 'owner',
      scopes: ['projects:read', 'projects:write', 'mcp:tools', 'workspace:admin'],
      authMode: 'oidc',
      authMethod: 'session_cookie',
    };
    const viewerAuth: AuthContext = {
      workspaceId: viewer.workspace.id,
      userId: viewer.user.id,
      role: 'viewer',
      scopes: ['projects:read', 'mcp:tools'],
      authMode: 'oidc',
      authMethod: 'session_cookie',
    };
    const fullPat = await createPat(authStore, ownerAuth, {
      name: 'full-eval-pat',
      scopes: ['projects:read', 'projects:write', 'mcp:tools'],
    });
    const readOnlyPat = await createPat(authStore, ownerAuth, {
      name: 'readonly-pat',
      scopes: ['projects:read'],
    });
    const viewerPat = await createPat(authStore, viewerAuth, {
      name: 'viewer-pat',
      scopes: ['projects:read', 'mcp:tools'],
    });

    const mkApp = (patEnabled: boolean) => {
      const cfg = makeApiConfig(root, patEnabled ? { PAT_AUTH_ENABLED: 'true' } : {});
      return {
        cfg,
        app: createApiApp({
          config: cfg,
          authStore,
          authCache,
          disableWelcomeBootstrap: true,
          db: {} as CreateApiAppDeps['db'],
          storage: {} as CreateApiAppDeps['storage'],
          queues: {} as CreateApiAppDeps['queues'],
          eventBus: {} as CreateApiAppDeps['eventBus'],
        }).app,
      };
    };

    // 1. Default fail-closed (PAT_AUTH_ENABLED=false)
    const disabled = mkApp(false);
    const listDisabled = await disabled.app.request(`${PUBLIC_ORIGIN}/motion-api/tokens`, {
      headers: { Cookie: `om_session=${ownerBrowser.token}` },
    });
    assert.equal(listDisabled.status, 403);
    assert.equal(((await listDisabled.json()) as { code?: string }).code, 'PAT_AUTH_DISABLED');

    const createDisabled = await disabled.app.request(`${PUBLIC_ORIGIN}/motion-api/tokens`, {
      method: 'POST',
      headers: {
        Cookie: `om_session=${ownerBrowser.token}`,
        Origin: PUBLIC_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'blocked' }),
    });
    assert.equal(createDisabled.status, 403);
    assert.equal(((await createDisabled.json()) as { code?: string }).code, 'PAT_AUTH_DISABLED');

    const deleteDisabled = await disabled.app.request(
      `${PUBLIC_ORIGIN}/motion-api/tokens/${randomUUID()}`,
      {
        method: 'DELETE',
        headers: { Cookie: `om_session=${ownerBrowser.token}`, Origin: PUBLIC_ORIGIN },
      },
    );
    assert.equal(deleteDisabled.status, 403);
    assert.equal(((await deleteDisabled.json()) as { code?: string }).code, 'PAT_AUTH_DISABLED');

    // Valid Bearer PAT is rejected on both API and /mcp when PAT_AUTH_ENABLED=false.
    const apiBearerDisabled = await disabled.app.request(`${PUBLIC_ORIGIN}/motion-api/account/summary`, {
      headers: { Authorization: `Bearer ${fullPat.token}` },
    });
    assert.equal(apiBearerDisabled.status, 401);

    const mcpDisabled = await disabled.app.request(`${PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${fullPat.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(mcpDisabled.status, 401);
    const mcpDisabledBody = (await mcpDisabled.json()) as {
      authGuidance?: { patSettingsUrl?: string };
    };
    assert.equal(mcpDisabledBody.authGuidance?.patSettingsUrl, undefined);

    const summaryDisabled = await disabled.app.request(`${PUBLIC_ORIGIN}/motion-api/account/summary`, {
      headers: { Cookie: `om_session=${ownerBrowser.token}` },
    });
    assert.equal(summaryDisabled.status, 200);
    assert.equal(
      ((await summaryDisabled.json()) as { patAuthEnabled?: boolean }).patAuthEnabled,
      false,
    );

    for (const endpoint of ['/connect/integration', '/motion-api/account/integration']) {
      const resp = await disabled.app.request(`${PUBLIC_ORIGIN}${endpoint}`, {
        headers: { Cookie: `om_session=${ownerBrowser.token}` },
      });
      assert.equal(resp.status, 200);
      const payload = (await resp.json()) as {
        transport?: { auth?: { pat?: boolean } };
      };
      assert.equal(payload.transport?.auth?.pat, false, `${endpoint} must report pat=false`);
    }

    // 2. Enabled (PAT_AUTH_ENABLED=true): discovery, MCP guidance, and Cloud Bridge scope/RBAC/CSRF checks.
    const enabled = mkApp(true);
    const server = createServer(getRequestListener(enabled.app.fetch));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const summaryEnabled = await fetch(`${base}/motion-api/account/summary`, {
        headers: { Cookie: `om_session=${ownerBrowser.token}` },
      });
      assert.equal(summaryEnabled.status, 200);
      assert.equal(
        ((await summaryEnabled.json()) as { patAuthEnabled?: boolean }).patAuthEnabled,
        true,
      );

      for (const endpoint of ['/connect/integration', '/motion-api/account/integration']) {
        const resp = await fetch(`${base}${endpoint}`, {
          headers: { Cookie: `om_session=${ownerBrowser.token}` },
        });
        assert.equal(resp.status, 200);
        const payload = (await resp.json()) as {
          transport?: { auth?: { pat?: boolean } };
        };
        assert.equal(payload.transport?.auth?.pat, true, `${endpoint} must report pat=true`);
      }

      const mcpUnauth = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(mcpUnauth.status, 401);
      const mcpUnauthBody = (await mcpUnauth.json()) as {
        authGuidance?: { patSettingsUrl?: string };
      };
      assert.equal(
        mcpUnauthBody.authGuidance?.patSettingsUrl,
        `${PUBLIC_ORIGIN}/settings/account#account-tokens`,
      );

      // Read-only PAT can GET capabilities, but is blocked with 403 INSUFFICIENT_SCOPE on POST /cloud-api/super-agent/chats.
      const roRead = await fetch(`${base}/cloud-api/super-agent/capabilities`, {
        headers: { Authorization: `Bearer ${readOnlyPat.token}` },
      });
      assert.equal(roRead.status, 200);

      const roWrite = await fetch(`${base}/cloud-api/super-agent/chats`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${readOnlyPat.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Should fail scope check' }),
      });
      assert.equal(roWrite.status, 403);
      assert.equal(((await roWrite.json()) as { code?: string }).code, 'INSUFFICIENT_SCOPE');

      // Viewer PAT cannot mutate Cloud Bridge routes.
      const viewerWrite = await fetch(`${base}/cloud-api/super-agent/chats`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${viewerPat.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Viewer write blocked' }),
      });
      assert.equal(viewerWrite.status, 403);

      // Browser cookie mutation with foreign Origin is still blocked by CSRF defense.
      const cookieCsrf = await fetch(`${base}/cloud-api/super-agent/chats`, {
        method: 'POST',
        headers: {
          Cookie: `om_session=${ownerBrowser.token}`,
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Cross-site cookie blocked' }),
      });
      assert.equal(cookieCsrf.status, 403);

      // Verified Bearer PAT succeeds on POST /cloud-api/super-agent/chats even with foreign Origin / Sec-Fetch-Site headers.
      const patWrite = await fetch(`${base}/cloud-api/super-agent/chats`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${fullPat.token}`,
          Origin: 'https://cli-tool.example',
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Headless eval conversation' }),
      });
      assert.equal(patWrite.status, 200);
      const patWriteBody = (await patWrite.json()) as { conversation?: { title?: string } };
      assert.equal(patWriteBody.conversation?.title, 'Headless eval conversation');

      // DELETE /motion-api/tokens/:id evicts the PAT Pilot cache entry and revokes the token immediately.
      await authCache.set(amrPilotPatCacheKey(fullPat.id), JSON.stringify({ actor: 'a', workspace: 'w' }), 900);
      const revokeResp = await fetch(`${base}/motion-api/tokens/${fullPat.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `om_session=${ownerBrowser.token}`,
          Origin: PUBLIC_ORIGIN,
        },
      });
      assert.equal(revokeResp.status, 200);
      assert.equal(await authCache.get(amrPilotPatCacheKey(fullPat.id)), null);

      const postRevoke = await fetch(`${base}/cloud-api/super-agent/capabilities`, {
        headers: { Authorization: `Bearer ${fullPat.token}` },
      });
      assert.equal(postRevoke.status, 401);
    } finally {
      await (await loadCloudBridge(enabled.cfg)).close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const FIXED = 'https://fixed.example.test';

test('fixed Test requires the whole explicit roster, exact deployment and a newer PAT for this pair', async t => {
  t.mock.method(fixedTestOrigin, 'matches', (value: string) => value === FIXED);
  const { store, userId, workspaceId, pat } = await seedUserAndPat();
  const row = (await store.findActivePatById(pat.id))!;
  const subject = { userId, workspaceId, issuedAfter: '2026-01-01T00:00:00Z' };
  const config = makeApiConfig(tmpdir(), {
    APP_DEPLOYMENT_MODE: 'cloud', APP_TRACKING_ENV: 'test', APP_PUBLIC_ORIGIN: FIXED,
    PAT_AUTH_ENABLED: 'true', PAT_ALLOWLIST_REQUIRED: 'true', PAT_ALLOWLIST: JSON.stringify([subject]),
  });
  const cutoff = Date.parse(subject.issuedAfter);
  const record = { ...row, createdAt: new Date(cutoff + 1) };
  const policy = patPolicy(config);
  assert.equal(policy.accepts(record), true);
  for (const time of [cutoff - 1, cutoff]) assert.equal(policy.accepts({ ...row, createdAt: new Date(time) }), false);
  assert.equal(policy.accepts({ ...record, userId: randomUUID() }), false);
  assert.equal(policy.accepts({ ...record, workspaceId: randomUUID() }), false);
  for (const raw of [
    undefined, '', ' ', 'null', '{}', '[]', '[', '*', JSON.stringify([subject, subject]),
    JSON.stringify([subject, { ...subject, userId: '*' }]),
    JSON.stringify([{ ...subject, extra: 'x' }]), JSON.stringify([{ ...subject, issuedAfter: '2026-02-30T00:00:00Z' }]),
    JSON.stringify([{ ...subject, issuedAfter: '2026-01-01T00:00:00+00:00' }]),
    JSON.stringify([subject]).replace('{', '{"userId":"bad",'),
  ]) assert.equal(patPolicy({ ...config, PAT_ALLOWLIST: raw }).accepts(record), false);
  for (const patch of [
    { PAT_ALLOWLIST_REQUIRED: undefined, PAT_ALLOWLIST: undefined }, { PAT_ALLOWLIST_REQUIRED: 'false' },
    { PAT_ALLOWLIST: undefined }, { PAT_AUTH_ENABLED: false }, { APP_TRACKING_ENV: 'production' },
    { APP_TRACKING_ENV: undefined }, { APP_TRACKING_ENV: 'TEST' }, { APP_PUBLIC_ORIGIN: FIXED + '/' },
    { APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai' }, { APP_PUBLIC_ORIGIN: FIXED + '.example.test' },
    { PAT_ALLOWLIST: JSON.stringify([{ ...subject, issuedAfter: '2026-01-01T00:00:01Z' }]) },
  ]) assert.equal(patPolicy({ ...config, ...patch }).accepts(record), false);
  assert.equal(patPolicy({ ...config, APP_PUBLIC_ORIGIN: PUBLIC_ORIGIN, PAT_ALLOWLIST: undefined,
    PAT_ALLOWLIST_REQUIRED: undefined }).accepts(record), true);
});

test('fixed Test applies one policy to session management, discovery, Bearer, MCP and hot Pilot identity', async t => {
  t.mock.method(fixedTestOrigin, 'matches', (value: string) => value === FIXED);
  const root = await mkdtemp(path.join(tmpdir(), 'og-fixed-pat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { store, workspaceId, userId, pat: old } = await seedUserAndPat();
  const session = await createBrowserSession(store, { userId, workspaceId });
  const subject = { userId, workspaceId, issuedAfter: '2025-01-01T00:00:00Z' };
  store.pats.get(old.id)!.createdAt = new Date('2024-12-31T23:59:59Z');
  const config = { ...makeApiConfig(root, {
    APP_DEPLOYMENT_MODE: 'cloud', APP_TRACKING_ENV: 'test', APP_PUBLIC_ORIGIN: FIXED,
    PAT_AUTH_ENABLED: 'true', PAT_ALLOWLIST_REQUIRED: 'true', PAT_ALLOWLIST: JSON.stringify([subject]),
  }) };
  const authCache = new InMemoryAuthCache();
  const { app } = createApiApp({
    config, authStore: store, authCache, disableWelcomeBootstrap: true,
    db: {} as CreateApiAppDeps['db'], storage: {} as CreateApiAppDeps['storage'],
    queues: {} as CreateApiAppDeps['queues'], eventBus: {} as CreateApiAppDeps['eventBus'],
  });
  const headers = { Cookie: `om_session=${session.token}`, Origin: FIXED, 'Content-Type': 'application/json' };
  const tokens = FIXED + '/motion-api/tokens';
  const summary = FIXED + '/motion-api/account/summary';
  const mint = (expiresInDays: number | null) => app.request(tokens, {
    method: 'POST', headers, body: JSON.stringify({ name: 'fixture', expiresInDays }),
  });
  const bearer = (token: string) => app.request(summary, { headers: { Authorization: 'Bearer ' + token } });
  const mcp = (token: string) => app.request(FIXED + '/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal((await bearer(old.token)).status, 401);
  assert.equal((await mcp(old.token)).status, 401);
  assert.deepEqual(await (await app.request(tokens, { headers })).json(), { tokens: [] });
  assert.equal((await mint(null)).status, 400);
  const created = await mint(1);
  assert.equal(created.status, 201);
  const fresh = await created.json() as { id: string; token: string };
  assert.equal((await bearer(fresh.token)).status, 200);
  assert.equal((await mcp(fresh.token)).status, 200);
  const cached = { get: async () => JSON.stringify({ actor: 'actor', workspace: 'fixture' }) };
  const pilot = () => amrPilotPatSession(fresh.id, cached, store, undefined, patPolicy(config)).readIdentity();
  assert.ok(await pilot());
  const original = config.PAT_ALLOWLIST;
  config.PAT_ALLOWLIST = JSON.stringify([{ ...subject, workspaceId: randomUUID() }]);
  assert.equal((await bearer(fresh.token)).status, 401);
  assert.equal((await mcp(fresh.token)).status, 401);
  assert.equal(await pilot(), null);
  assert.equal((await mint(1)).status, 403);
  assert.equal((await app.request(tokens, { headers })).status, 403);
  assert.equal((await app.request(tokens + '/' + fresh.id, { method: 'DELETE', headers })).status, 403);
  const account = await app.request(summary, { headers });
  assert.equal(account.status, 200);
  assert.equal((await account.json() as { patAuthEnabled: boolean }).patAuthEnabled, false);
  config.PAT_ALLOWLIST = original;
  assert.equal((await app.request(tokens + '/' + fresh.id, { method: 'DELETE', headers })).status, 200);
  assert.equal((await bearer(fresh.token)).status, 401);
  assert.equal(await pilot(), null);
});
