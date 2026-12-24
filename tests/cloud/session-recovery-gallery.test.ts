import { LEGACY_API_PREFIX, apiUrl } from '../../shared/api-paths.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import {
  AmrIdentityClient, createBrowserSession, InMemoryAuthCache, InMemoryAuthStore, SESSION_COOKIE_NAME,
} from '../../src/auth/index.ts';
import { createApiApp } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';

async function fixture(t: TestContext) {
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'opengame-recovery-'));
  t.after(() => rm(runtimeRoot, { recursive: true, force: true }));
  const template = path.join(runtimeRoot, 'templates/games/sample-tpl');
  await mkdir(template, { recursive: true });
  await writeFile(path.join(template, 'game.json'), JSON.stringify({ id: 'sample-tpl', title: 'Sample' }));
  await mkdir(path.join(runtimeRoot, 'studio/build'), { recursive: true });
  await writeFile(path.join(runtimeRoot, 'studio/build/index.html'), '<html><head></head><body></body></html>');
  const authStore = new InMemoryAuthStore();
  const project = (id: string, workspaceType: 'personal' | 'team') => authStore.projectAmrUserAndWorkspace({
    oidcSub: 'subject', appUserId: 'app', displayName: 'Tester', externalWorkspaceId: id,
    workspaceName: id, workspaceType, role: 'owner',
  });
  const home = await project('home', 'personal');
  const team = await project('removed', 'team');
  const session = await createBrowserSession(authStore, { userId: team.user.id, workspaceId: team.workspace.id });
  const state = { unavailable: false };
  const { app } = createApiApp({
    runtimeRoot, authStore, authCache: new InMemoryAuthCache(), disableWelcomeBootstrap: true,
    db: {} as never, storage: {} as never, queues: {} as never, gateway: new MockModelGateway(),
    eventBus: { publish: async () => {}, subscribe: () => () => {}, checkHealth: async () => true } as never,
    config: parseConfig({
      NODE_ENV: 'test', WORKER_ROLE: 'api', APP_PRODUCT: 'opengame', APP_DATA_DIR: runtimeRoot,
      APP_PUBLIC_ORIGIN: 'https://game.example.test', AUTH_MODE: 'oidc', SESSION_SECRET: 'a'.repeat(32),
      OIDC_ISSUER: 'https://identity.example.test/oauth', OIDC_CLIENT_ID: 'test', OIDC_CLIENT_SECRET: 'fixture',
      MODEL_GATEWAY_MODE: 'mock', DATABASE_URL: 'postgres://localhost/test', REDIS_URL: 'redis://localhost',
      S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'test',
    }),
    amrIdentity: new AmrIdentityClient({
      apiUrl: 'https://identity.example.test', internalToken: 'test',
      fetcher: async url => {
        if (state.unavailable) return Response.json({}, { status: 503 });
        if (new URL(String(url)).searchParams.get('workspaceId') !== 'home') {
          return Response.json({ error: 'workspace_not_found', code: 'workspace_member_required' }, { status: 404 });
        }
        const workspace = {
          workspaceId: 'home', workspaceType: 'personal', workspaceName: 'Home', workspaceMemberId: 'member',
          role: 'owner', lifecycleState: 'active', effectiveWriteAccess: 'writable',
        };
        return Response.json({ active: true, status: 'active', authUserId: 'subject', appUserId: 'app', workspace, workspaces: [workspace] });
      },
    }),
  });
  const headers = { cookie: SESSION_COOKIE_NAME + '=' + session.token };
  const prune = () => authStore.pruneStaleAmrMemberships(team.user.id, ['home']);
  return { app, headers, authStore, team, home, session, prune, state };
}

it('a pruned team still bootstraps the account without preloading project data or resurrecting a revoked session', async t => {
  const { app, headers, authStore, team, session, prune } = await fixture(t);
  const page = async () => (await app.request('/editor/10000000-0000-4000-8000-000000000001', { headers })).text();
  assert.match(await page(), /data-editor-bootstrap/);
  await prune();
  const shell = await page();
  assert.match(shell, /name="openmotion-auth" content="session"/);
  assert.doesNotMatch(shell, /data-editor-bootstrap/);
  assert.equal((await authStore.findActiveSessionByTokenHash(session.tokenHash))?.workspaceId, team.workspace.id);
  await authStore.revokeSessionById(session.sessionId);
  assert.match(await page(), /name="openmotion-auth" content="guest"/);
});

it('only unscoped public gallery reads use guest data during removed-team recovery', async t => {
  const { app, headers, authStore, team, home, session, prune, state } = await fixture(t);
  const gallery = apiUrl('games');
  state.unavailable = true;
  assert.equal((await app.request(gallery, { headers })).status, 503);
  state.unavailable = false;
  for (const url of [gallery, `${LEGACY_API_PREFIX}/games`]) {
    const guest = await app.request(url);
    assert.equal(guest.status, 200);
    const racing = await app.request(url, { headers });
    assert.equal(racing.status, 200);
    assert.equal(racing.headers.get('X-Workspace-Revoked'), null);
    assert.deepEqual(await racing.json(), await guest.json());
    assert.equal((await app.request(url, {
      headers: { ...headers, 'X-OpenMotion-Workspace-Id': team.workspace.id, 'X-Workspace-Revoked': '1' },
    })).status, 403);
    const card = await app.request(url + '/sample-tpl/card', { headers });
    assert.equal(card.status, 200);
    assert.equal((await card.json()).id, 'sample-tpl');
    await prune();
  }
  assert.equal((await app.request(gallery + '/random-trial', { headers, method: 'POST' })).status, 403);
  assert.equal((await authStore.findActiveSessionByTokenHash(session.tokenHash))?.workspaceId, team.workspace.id);
  const account = await app.request('/auth/me', { headers });
  assert.equal(account.status, 200);
  assert.equal((await account.json()).activeWorkspaceId, home.workspace.id);
  assert.equal((await authStore.findActiveSessionByTokenHash(session.tokenHash))?.workspaceId, home.workspace.id);
});
