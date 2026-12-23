import { hostAccountPaths } from '../../gateway/account-paths.ts';
import { apiUrl } from '../../shared/api-paths.ts';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { AmrIdentityClient, createBrowserSession } from '../../src/auth/index.ts';
import { sessionCacheKey } from '../../src/auth/session.ts';
import type { createApiFixture } from './api-integration.test.ts';

export function registerWorkspaceSyncCases(fixture: typeof createApiFixture) {
  it('OPEND-8180 verifies the current workspace and keeps projects, queued jobs and billing in their original scopes', async t => {
    const candidate = {
      userId: 'subject', appUserId: 'actor', workspaceId: 'team', activeWorkspaceId: 'team',
      workspaceType: 'team', workspaceMemberId: 'member-team', memberStatus: 'active', role: 'owner', lifecycleState: 'active',
    };
    let current = 'personal';
    let proof: Record<string, unknown> = {};
    let reads = 0;
    let reverseAfterRead = false;
    const amrIdentity = new AmrIdentityClient({
      apiUrl: 'https://identity.example.test', internalToken: 'fixture',
      fetcher: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.pathname, hostAccountPaths.identity + '/subject');
        const explicit = url.searchParams.get('workspaceId');
        if (!explicit) {
          assert.equal(url.search, '?includeWorkspaces=false');
          const headers = new Headers(init?.headers);
          for (const key of ['authorization', 'cookie', 'x-vela-workspace-id']) assert.equal(headers.has(key), false);
          reads++;
        }
        const id = explicit ?? current;
        if (!explicit && reverseAfterRead) current = 'personal';
        return Response.json({
          active: true, status: 'active', authUserId: 'subject', appUserId: 'actor',
          workspace: {
            workspaceId: id, workspaceType: id, workspaceMemberId: 'member-' + id, workspaceName: 'Workspace',
            role: 'owner', lifecycleState: 'active', effectiveWriteAccess: 'writable', ...(!explicit && proof),
          },
        });
      },
    });
    const { app, authStore, authCache, config, pgClient, gateway, enqueued } = fixture({
      config: { AUTH_MODE: 'oidc' }, deps: { amrIdentity },
    });
    const billing = t.mock.method(gateway, 'getBillingSummary');
    async function project(type: 'personal' | 'team') {
      const { user, workspace } = await authStore.projectAmrUserAndWorkspace({
        oidcSub: 'subject', appUserId: 'actor', displayName: 'User', role: type === 'team' ? 'viewer' : 'owner',
        externalWorkspaceId: type, workspaceName: 'Workspace', workspaceType: type,
      });
      pgClient.seed('workspaces', { id: workspace.id, slug: type, name: 'Workspace', owner_user_id: user.id,
        default_models: {}, active_project_id: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      return { userId: user.id, workspaceId: workspace.id };
    }
    const personal = await project('personal');
    const team = await project('team');
    const session = await createBrowserSession(authStore, personal);
    const headers = { Cookie: `om_session=${session.token}`, Origin: config.APP_PUBLIC_ORIGIN, 'Content-Type': 'application/json' };
    const post = (path: string, body: object) => app.request(apiUrl(path), {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    const sync = (overrides: object = {}) => post('account/workspaces/sync', {
      ...candidate, previousWorkspaceId: personal.workspaceId, ...overrides,
    });
    const queue = (requestId: string) => post('models/generate', {
      requestId, modality: 'image', model: 'opendesign:mock-image-1', prompt: 'Fixture',
    });
    const oldProject = await post('projects', { title: 'Personal project' });
    assert.equal(oldProject.status, 201);
    const { projectId } = await oldProject.json();
    assert.equal((await queue('before-workspace-sync')).status, 202);
    assert.equal((await queue('running-before-workspace-sync')).status, 202);
    const running = pgClient.rows('jobs').filter(row => row.kind === 'media_generate')[1];
    running.state = 'running';
    assert.equal((await sync({ userId: 'other' })).status, 409);
    assert.equal((await sync({ appUserId: 'other' })).status, 409);
    assert.equal((await sync({ activeWorkspaceId: 'other' })).status, 409);
    assert.equal(reads, 0);
    assert.equal((await sync()).status, 409);
    current = 'team';
    for (proof of [{ workspaceMemberId: 'other' }, { workspaceType: 'personal' }, { role: 'member' },
      { lifecycleState: 'locked' }, { effectiveWriteAccess: 'read_only' }, { effectiveWriteAccess: 'unknown' }]) {
      assert.equal((await sync()).status, 409);
    }
    assert.equal((await authStore.findActiveSessionByTokenHash(session.tokenHash))?.workspaceId, personal.workspaceId);
    proof = {};
    reverseAfterRead = true;
    assert.equal((await sync()).status, 409);
    reverseAfterRead = false;
    current = 'team';
    const cacheKey = sessionCacheKey(session.tokenHash);
    const previousSession = await authCache.get(cacheKey);
    assert.ok(previousSession);
    assert.equal((await sync()).status, 200);
    assert.equal(reads, 11);
    // Complete a stale cache fill after the successful switch evicted the old value.
    await authCache.set(cacheKey, previousSession, 60);
    const me = await app.request('/auth/me', { headers });
    assert.equal((await me.json()).activeWorkspaceId, team.workspaceId);
    assert.equal((await sync()).status, 409);
    assert.equal(await authStore.updateSessionWorkspace(session.sessionId, personal.workspaceId, {
      workspaceId: personal.workspaceId, revision: 0,
    }), false);
    const summary = await app.request(apiUrl('account/summary?refresh=true'), { headers });
    assert.equal((await summary.json()).activeWorkspace.id, team.workspaceId);
    const context = billing.mock.calls.at(-1)!.arguments[0];
    assert.equal(context.workspaceId, team.workspaceId);
    assert.equal(context.externalWorkspaceId, 'team');
    assert.equal(context.amrWorkspaceMemberId, 'member-team');
    assert.equal((await post('projects', { title: 'Team project' })).status, 201);
    const list = await app.request(apiUrl('projects'), { headers });
    assert.equal(list.status, 200);
    const projects = (await list.json()).projects;
    assert.equal(projects.length, 1);
    assert.notEqual(projects[0].id, projectId);
    assert.equal((await queue('after-workspace-sync')).status, 202);
    const jobs = pgClient.rows('jobs').filter(row => row.kind === 'media_generate');
    assert.equal(jobs[1].state, 'running');
    assert.deepEqual(jobs.map(row => row.workspace_id), [personal.workspaceId, personal.workspaceId, team.workspaceId]);
    assert.deepEqual(jobs.map(row => (row.input_payload as { externalWorkspaceId: string }).externalWorkspaceId), ['personal', 'personal', 'team']);
    assert.deepEqual(enqueued.filter(entry => entry.queue === 'media-generate').map(entry =>
      (entry.payload as { workspaceId: string }).workspaceId), [personal.workspaceId, personal.workspaceId, team.workspaceId]);
  });
}
