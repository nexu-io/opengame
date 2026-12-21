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

test('createOpengameSessionResolver forwards Bearer PAT without CSRF Origin and refuses cross-workspace AMR widening', async () => {
  let capturedAuth = '';
  let amrCalled = false;

  const resolver = createOpengameSessionResolver({
    baseUrl: 'http://opengame-api.internal:4173',
    serviceToken: 'tok_test_resolve_123',
    allowedOrigins: ['https://apps.example.test'],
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

  // POST without Origin/Referer succeeds for Bearer PAT
  const testBearer = `Bearer om_pat_${'test'.repeat(3)}`;
  const okRes = await app.request('https://apps.example.test/ok', {
    method: 'POST',
    headers: { authorization: testBearer },
  });
  assert.equal(capturedAuth, testBearer);
  assert.deepEqual(await okRes.json(), {
    actor: {
      appUserId: 'app-u1',
      workspaceId: 'ws-1',
      memberId: 'mem-1',
      role: 'editor',
      writable: true,
    },
    authUserId: 'auth-u1',
    sessionSecret: 'om-pat:pat:tok-42',
  });

  // Cross-workspace request with PAT must NEVER widen via AMR fallback
  const crossRes = await app.request('https://apps.example.test/cross', {
    method: 'POST',
    headers: { authorization: 'Bearer om_pat_secret_123' },
  });
  assert.equal(await crossRes.json(), null);
  assert.equal(amrCalled, false);
});
