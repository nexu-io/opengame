import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import {
  HOST_SESSION_RESOLVE_PATH,
  INTERNAL_SERVICE_TOKEN_HEADER,
} from '../../../../../packages/opentv-contracts/index.ts';
import { createOpengameSessionResolver, verifySameOriginCsrf } from './identityResolver.ts';

test('verifySameOriginCsrf allows safe methods and matching origins, rejects cross-origin writes', async () => {
  const app = new Hono();
  app.all('*', c => c.json({ ok: verifySameOriginCsrf(c, ['https://apps.example.test']) }));

  const getRes = await app.request('https://apps.example.test/api/opentv/projects');
  assert.deepEqual(await getRes.json(), { ok: true });

  const postNoOrigin = await app.request('https://apps.example.test/api/opentv/projects', { method: 'POST' });
  assert.deepEqual(await postNoOrigin.json(), { ok: false });

  const postBadOrigin = await app.request('https://apps.example.test/api/opentv/projects', {
    method: 'POST',
    headers: { origin: 'https://evil.example.test' },
  });
  assert.deepEqual(await postBadOrigin.json(), { ok: false });

  const postGoodOrigin = await app.request('https://apps.example.test/api/opentv/projects', {
    method: 'POST',
    headers: { origin: 'https://apps.example.test' },
  });
  assert.deepEqual(await postGoodOrigin.json(), { ok: true });
});

test('createOpengameSessionResolver forwards om_session cookie + internal service token to Contract 1 endpoint', async () => {
  let capturedUrl = '';
  let capturedToken = '';
  let capturedCookie = '';

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedToken = headers.get(INTERNAL_SERVICE_TOKEN_HEADER) ?? '';
      capturedCookie = headers.get('cookie') ?? '';
      return new Response(
        JSON.stringify({
          identity: {
            authenticated: true,
            authUserId: 'auth-u1',
            appUserId: 'app-u1',
            activeWorkspaceId: 'ws-1',
            workspaces: [{ workspaceId: 'ws-1', memberId: 'mem-1', role: 'owner', writable: true }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const app = new Hono();
  app.get('/test', async c => c.json(await resolver.resolve(c, 'ws-1')));

  const res = await app.request('https://apps.example.test/test', {
    headers: { cookie: 'om_session=abc123' },
  });
  assert.equal(capturedUrl, `http://opengame-api.internal:4173${HOST_SESSION_RESOLVE_PATH}`);
  assert.equal(capturedToken, 'tok_test_resolve_123');
  assert.equal(capturedCookie, 'om_session=abc123');
  assert.deepEqual(await res.json(), {
    actor: {
      appUserId: 'app-u1',
      workspaceId: 'ws-1',
      memberId: 'mem-1',
      role: 'owner',
      writable: true,
    },
    authUserId: 'auth-u1',
    sessionSecret: 'om-session:abc123',
  });
});

test('createOpengameSessionResolver parses canonical unified Contract 1 OpenGameSessionResolveResponse', async () => {
  let capturedBody: Record<string, unknown> = {};

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    fetchImpl: async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          authenticated: true,
          mode: 'oidc',
          sessionId: 'sess-canonical-1',
          credentialRevision: 'rev-1',
          user: {
            authUserId: 'auth-u2',
            appUserId: 'app-u2',
            displayName: 'Unified User',
            email: 'u2@example.test',
            avatarUrl: null,
          },
          activeWorkspaceId: 'ws-team-1',
          workspaces: [
            {
              workspaceId: 'ws-team-1',
              workspaceName: 'Team 1',
              workspaceType: 'team',
              workspaceMemberId: 'mem-team-1',
              role: 'member',
              lifecycleState: 'active',
              effectiveWriteAccess: 'writable',
              isDefault: false,
              planTier: 'pro',
            },
            {
              workspaceId: 'ws-locked-1',
              workspaceName: 'Locked Team',
              workspaceType: 'team',
              workspaceMemberId: 'mem-locked-1',
              role: 'owner',
              lifecycleState: 'locked',
              effectiveWriteAccess: 'read_only',
              isDefault: false,
              planTier: 'free',
            },
          ],
          canSwitchWorkspace: true,
          amrConsoleUrl: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const app = new Hono();
  app.get('/team', async c => c.json(await resolver.resolve(c, 'ws-team-1')));
  app.get('/locked', async c => c.json(await resolver.resolve(c, 'ws-locked-1')));

  const teamRes = await app.request('https://apps.example.test/team', {
    headers: { cookie: 'om_session=xyz789' },
  });
  assert.deepEqual(capturedBody, { cookie: 'om_session=xyz789', workspaceId: 'ws-team-1' });
  assert.deepEqual(await teamRes.json(), {
    actor: {
      appUserId: 'app-u2',
      workspaceId: 'ws-team-1',
      memberId: 'mem-team-1',
      role: 'member',
      writable: true,
    },
    authUserId: 'auth-u2',
    sessionSecret: 'om-session:sess-canonical-1',
  });

  const lockedRes = await app.request('https://apps.example.test/locked', {
    headers: { cookie: 'om_session=xyz789' },
  });
  assert.deepEqual(await lockedRes.json(), {
    actor: {
      appUserId: 'app-u2',
      workspaceId: 'ws-locked-1',
      memberId: 'mem-locked-1',
      role: 'owner',
      writable: false,
    },
    authUserId: 'auth-u2',
    sessionSecret: 'om-session:sess-canonical-1',
  });
});

test('createOpengameSessionResolver supports silent SSO (om_sso_session) and cookie-less dev sessions', async () => {
  const seenPayloads: Array<Record<string, unknown>> = [];

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    fetchImpl: async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenPayloads.push(parsed);
      return new Response(
        JSON.stringify({
          authenticated: true,
          mode: parsed.cookie ? 'oidc' : 'dev',
          sessionId: parsed.cookie ? 'sso-sess-1' : 'dev-session',
          user: { authUserId: 'auth-sso', appUserId: 'app-sso' },
          activeWorkspaceId: 'ws-default',
          workspaces: [
            {
              workspaceId: 'ws-default',
              workspaceMemberId: 'mem-default',
              role: 'owner',
              lifecycleState: 'active',
              effectiveWriteAccess: 'writable',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const app = new Hono();
  app.get('/probe', async c => c.json(await resolver.resolve(c)));

  const ssoRes = await app.request('https://apps.example.test/probe', {
    headers: { cookie: 'om_sso_session=binding.intent.secret' },
  });
  assert.equal((await ssoRes.json()).sessionSecret, 'om-session:sso-sess-1');

  const devRes = await app.request('https://apps.example.test/probe');
  assert.equal((await devRes.json()).sessionSecret, 'om-session:dev-session');

  assert.deepEqual(seenPayloads, [
    { cookie: 'om_sso_session=binding.intent.secret' },
    {},
  ]);
});
