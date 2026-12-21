import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import {
  HOST_SESSION_RESOLVE_PATH,
  INTERNAL_SERVICE_TOKEN_HEADER,
} from '../../../../../packages/opentv-contracts/index.ts';
import { createOpengameSessionResolver, verifySameOriginCsrf } from './identityResolver.ts';
import { requireWorkspace, resolveSessionSecret, sessionCookie, type CloudEnv } from './session.ts';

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

test('createOpengameSessionResolver forwards Bearer PAT without CSRF Origin and refuses cross-workspace AMR widening', async () => {
  let capturedAuth = '';
  let amrCalled = false;

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    sessionSecretKey: 'test-server-hmac-key',
    amr: {
      async membership() {
        amrCalled = true;
        return { appUserId: 'app-u1', workspaceId: 'ws-other', memberId: 'mem-other', role: 'owner', writable: true };
      },
    },
    fetchImpl: async (_input, init) => {
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get('authorization') ?? '';
      return new Response(
        JSON.stringify({
          authenticated: true,
          authUserId: 'auth-u1',
          appUserId: 'app-u1',
          activeWorkspaceId: 'ws-1',
          sessionId: 'pat:tok-42',
          workspaces: [{ workspaceId: 'ws-1', memberId: 'mem-1', role: 'editor', writable: true }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const app = new Hono();
  app.post('/ok', async c => c.json(await resolver.resolve(c, 'ws-1')));
  app.post('/cross', async c => c.json(await resolver.resolve(c, 'ws-other')));

  // POST without Origin/Referer succeeds for Bearer PAT and derives an unguessable HMAC sessionSecret (never pat:<id>)
  const testBearer = `Bearer om_pat_${'test'.repeat(3)}`;
  const okRes = await app.request('https://apps.example.test/ok', {
    method: 'POST',
    headers: { authorization: testBearer },
  });
  assert.equal(capturedAuth, testBearer);
  const okBody = (await okRes.json()) as {
    actor: Record<string, unknown>;
    authUserId: string;
    sessionSecret?: string;
  };
  assert.deepEqual(okBody.actor, {
    appUserId: 'app-u1',
    workspaceId: 'ws-1',
    memberId: 'mem-1',
    role: 'editor',
    writable: true,
  });
  assert.equal(okBody.authUserId, 'auth-u1');
  assert.match(okBody.sessionSecret ?? '', /^om-pat:[0-9a-f]{64}$/);
  assert.notEqual(okBody.sessionSecret, 'om-pat:pat:tok-42');

  // Cross-workspace request with PAT must NEVER widen via AMR fallback
  const crossRes = await app.request('https://apps.example.test/cross', {
    method: 'POST',
    headers: { authorization: testBearer },
  });
  assert.equal(await crossRes.json(), null);
  assert.equal(amrCalled, false);
});

test('read-only PAT cannot seed tv_auth_sessions or escalate to writes through __Host-opentv fallback cookie', async () => {
  const insertedSessions: Array<{ sha: string; workspaceId: string }> = [];
  const fakeDb = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO tv_auth_sessions')) {
        insertedSessions.push({ sha: String(params[0]), workspaceId: String(params[3]) });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM tv_auth_sessions')) {
        const hit = insertedSessions.find(s => s.sha === params[0] && s.workspaceId === params[1]);
        return hit ? { rows: [{ auth_user_id: 'auth-u1', app_user_id: 'app-u1' }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    sessionSecretKey: 'test-server-hmac-key',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authenticated: true,
          authUserId: 'auth-u1',
          appUserId: 'app-u1',
          activeWorkspaceId: 'ws-1',
          sessionId: 'pat:tok-ro-99',
          workspaces: [{ workspaceId: 'ws-1', memberId: 'mem-1', role: 'owner', writable: false }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });

  const app = new Hono<CloudEnv>();
  app.use(
    '*',
    requireWorkspace(
      fakeDb,
      {
        async membership() {
          return { appUserId: 'app-u1', workspaceId: 'ws-1', memberId: 'mem-1', role: 'owner', writable: true };
        },
      },
      [resolver],
    ),
  );
  app.get('/items', c => c.json({ ok: true, writable: c.get('actor').writable }));
  app.post('/items', c => c.json({ ok: true }));

  const roBearer = `Bearer om_pat_${'read'.repeat(3)}`;
  const getRes = await app.request('https://apps.example.test/items', {
    method: 'GET',
    headers: { authorization: roBearer },
  });
  assert.equal(getRes.status, 200);
  assert.equal(insertedSessions.length, 0);

  // Direct POST with read-only PAT fails 403.
  const postPatRes = await app.request('https://apps.example.test/items', {
    method: 'POST',
    headers: { authorization: roBearer },
  });
  assert.equal(postPatRes.status, 403);

  // Forging __Host-opentv=om-pat:pat:<tokenId> against cookie fallback also fails 403.
  const forgedCookieRes = await app.request('https://apps.example.test/items', {
    method: 'POST',
    headers: {
      cookie: `${sessionCookie}=om-pat:pat:tok-ro-99`,
      'x-workspace-id': 'ws-1',
    },
  });
  assert.equal(forgedCookieRes.status, 403);
});

test('read-only browser om_session GET preserves sessionSecret binding for cookieHash routes', async () => {
  const insertedSessions: Array<{ sha: string; workspaceId: string }> = [];
  const fakeDb = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO tv_auth_sessions')) {
        insertedSessions.push({ sha: String(params[0]), workspaceId: String(params[3]) });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
    sessionSecretKey: 'test-server-hmac-key',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          authenticated: true,
          authUserId: 'auth-u1',
          appUserId: 'app-u1',
          activeWorkspaceId: 'ws-1',
          sessionId: 'sess-ro-1',
          workspaces: [{ workspaceId: 'ws-1', memberId: 'mem-1', role: 'viewer', writable: false }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });

  const app = new Hono<CloudEnv>();
  app.use(
    '*',
    requireWorkspace(
      fakeDb,
      {
        async membership() {
          return { appUserId: 'app-u1', workspaceId: 'ws-1', memberId: 'mem-1', role: 'viewer', writable: false };
        },
      },
      [resolver],
    ),
  );
  app.get('/session-bound', c => c.json({ secret: resolveSessionSecret(c), writable: c.get('actor').writable }));

  const res = await app.request('https://apps.example.test/session-bound', {
    method: 'GET',
    headers: { cookie: 'om_session=browser-ro-cookie' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { secret: 'om-session:sess-ro-1', writable: false });
  assert.equal(insertedSessions.length, 1);
});
