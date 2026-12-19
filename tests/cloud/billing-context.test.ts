import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Hono } from 'hono';
import { AmrIdentityClient, createBrowserSession, InMemoryAuthStore, SESSION_COOKIE_NAME } from '../../src/auth/index.ts';
import { billingContextHandler } from '../../src/routes/billing-context.ts';

const origin = 'https://studio.example';
const endpoint = '/billing-context';
const opaque = ' opaque.not/a+ticket== ';

async function fixture(options: {
  ws?: Record<string, unknown>;
  response?: Record<string, unknown>;
  status?: number;
  unmapped?: boolean;
} = {}) {
  const store = new InMemoryAuthStore();
  const { user, workspace } = await store.projectAmrUserAndWorkspace({
    oidcSub: 'subject', appUserId: 'app', email: 'owner@example.org', displayName: 'Owner',
    avatarUrl: null, externalWorkspaceId: 'external', workspaceName: 'Team', role: 'owner',
  });
  if (options.unmapped) workspace.externalWorkspaceId = null;
  const session = await createBrowserSession(store, { userId: user.id, workspaceId: workspace.id });
  const calls: unknown[] = [];
  const logs: unknown[] = [];
  const amr = new AmrIdentityClient({
    apiUrl: 'https://identity.example', internalToken: 'identity-test',
    oneTapApiUrl: 'https://internal.example', oneTapInternalToken: 'dedicated-test',
    logger: { warn: (...args) => logs.push(args) },
    fetcher: async (url, init) => {
      if (init?.method === 'GET') return Response.json({
        active: true, status: 'active', authUserId: 'subject', appUserId: 'app',
        workspace: { workspaceId: 'external', workspaceMemberId: 'member', lifecycleState: 'active', role: 'owner', ...options.ws },
      });
      calls.push({ url, method: init?.method, redirect: init?.redirect,
        dedicated: new Headers(init?.headers).get('x-internal-token') === 'dedicated-test',
        payload: JSON.parse(String(init?.body)) });
      return Response.json({ appUserId: 'app', workspaceId: 'external', billingReturnContext: opaque, ...options.response },
        { status: options.status ?? 200 });
    },
  });
  const app = new Hono();
  app.post(endpoint, billingContextHandler({ AUTH_MODE: 'oidc', APP_PUBLIC_ORIGIN: origin, WEB_URL: origin }, store, amr));
  const body = { expectedAppUserId: 'app', expectedWorkspaceId: workspace.id, billingReturnTo: origin + '/studio/game/' };
  async function post(change = {}, headers = {}, raw?: string) {
    const res = await app.request(endpoint, { method: 'POST', headers: {
      cookie: SESSION_COOKIE_NAME + '=' + session.token, origin, 'content-type': 'application/json', ...headers,
    }, body: raw ?? JSON.stringify({ ...body, ...change }) });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(!JSON.stringify(logs).includes(opaque.trim()));
    if (!res.ok) assert.ok(!(await res.clone().text()).includes(opaque.trim()));
    return res;
  }
  return { post, body, calls };
}

it('binds a dedicated non-redirecting request to the session and preserves the sealed value', async () => {
  const { post, body, calls } = await fixture();
  const res = await post({}, { 'x-openmotion-workspace-id': 'ignored' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { appUserId: 'app', workspaceId: body.expectedWorkspaceId,
    externalWorkspaceId: 'external', billingReturnContext: opaque });
  assert.deepEqual(calls, [{ url: 'https://internal.example/api/internal/auth/billing-context', method: 'POST',
    dedicated: true, redirect: 'error', payload: { authUserId: 'subject', appUserId: 'app',
      workspaceId: 'external', billingReturnTo: body.billingReturnTo } }]);
});

it('allows only Studio business paths and unique navigation keys', async () => {
  const { post, calls } = await fixture();
  for (const path of ['motion/', 'game/editor/a', 'motion/editor/b', 'editor/a-1',
    'game/?game=g&id=i&project=p&task=t&chat=c&model=m&template=t&view=v&section=s&tab=t&scene=s&skill=s&mode=m&billingReturn=1']) {
    assert.equal((await post({ billingReturnTo: origin + '/studio/' + path })).status, 200, path);
  }
  for (const path of ['game', 'game/#', 'game/#x', 'game/?game=a&game=b', 'game/?next=x', 'game/?billingReturn=0',
    'game/?billingReturn=1&billingReturn=1', 'game/?%69d=a', 'game/?id=%252f', '../studio/game/', 'x/../game/',
    '%2e%2e/game/', 'editor/.', 'editor/..', 'editor/%2F', 'editor/a/b', 'editor/a\\b', 'editor/' + 'x'.repeat(512)]) {
    assert.equal((await post({ billingReturnTo: origin + '/studio/' + path })).status, 400, path);
  }
  for (const base of ['http://studio.example', 'https://other.example', 'https://u@studio.example', '//studio.example', '']) {
    assert.equal((await post({ billingReturnTo: base + '/studio/game/' })).status, 400);
  }
  assert.equal(calls.length, 5);
});

it('requires session, CSRF, JSON and matching local identifiers', async () => {
  const { post, calls } = await fixture();
  assert.equal((await post({}, { cookie: '' })).status, 401);
  assert.equal((await post({}, { authorization: 'Bearer test' })).status, 401);
  assert.equal((await post({}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await post({}, { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await post({}, {}, '{')).status, 400);
  for (const key of ['expectedAppUserId', 'expectedWorkspaceId', 'billingReturnTo']) {
    assert.equal((await post({ [key]: undefined })).status, 400);
    assert.equal((await post({ [key]: 1 })).status, 400);
  }
  assert.equal((await post({ expectedAppUserId: 'other' })).status, 409);
  assert.equal((await post({ expectedWorkspaceId: crypto.randomUUID() })).status, 409);
  assert.equal(calls.length, 0);
  const missing = await fixture({ unmapped: true });
  assert.equal((await missing.post()).status, 409);
  assert.equal(missing.calls.length, 0);
});

it('rejects denied membership and lifecycle snapshots before issuance', async () => {
  for (const ws of [{ role: 'admin' }, { role: 'member' }, { memberStatus: 'removed' },
    { lifecycleState: 'deleting' }, { lifecycleState: 'deleted' }, { permissions: { canManageBilling: false } }]) {
    const { post, calls } = await fixture({ ws });
    assert.equal((await post()).status, 403);
    assert.equal(calls.length, 0);
  }
});

it('honors final AMR denials and fails closed on service errors or mismatched bindings without retries', async () => {
  for (const status of [400, 403, 409, 401, 500, 503]) {
    const { post, calls } = await fixture({ status, response: { message: opaque } });
    assert.equal((await post()).status, [400, 403, 409].includes(status) ? status : 503);
    assert.equal(calls.length, 1);
  }
  for (const response of [{ appUserId: 'other' }, { workspaceId: 'other' }, { billingReturnContext: '' }]) {
    const { post } = await fixture({ response });
    assert.equal((await post()).status, 'billingReturnContext' in response ? 503 : 409);
  }
});
