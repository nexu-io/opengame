// @vitest-environment happy-dom
import { apiUrl } from '../../../shared/api-paths';
import { hostAccountPaths } from '../../../gateway/account-paths';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CloudAccountSummary } from './cloudAccountTypes';

const personal = { id: 'local-1', externalWorkspaceId: 'personal', workspaceType: 'personal' };
const team = { id: 'local-2', externalWorkspaceId: 'team', workspaceType: 'team' };
const user = { id: 'local-user', appUserId: 'actor' };
const account = { userId: user.id, appUserId: user.appUserId, activeWorkspace: personal } as CloudAccountSummary;
const session = {
  authenticated: true, authMode: 'oidc', authMethod: 'session_cookie', user,
  workspaces: [personal, team], authUserId: 'subject', workspaceMemberId: 'member', activeWorkspaceId: personal.id,
};
const selection = {
  userId: 'subject', appUserId: 'actor', workspaceMemberId: 'member', memberStatus: 'active',
  role: 'owner', lifecycleState: 'active', workspaceId: 'team', activeWorkspaceId: 'team',
  workspaceType: 'team', activeWorkspaceVersion: 2,
};
const returned = {
  ...selection, workspaceId: 'personal', activeWorkspaceId: 'personal', workspaceType: 'personal',
  activeWorkspaceVersion: 3,
};
const teamSession = { ...session, activeWorkspaceId: team.id };
const summary = { ...session, activeWorkspace: personal };
const teamSummary = { ...teamSession, activeWorkspace: team };
const requests = vi.fn<typeof fetch>();
const reload = vi.fn();
let stop: () => void;
let notify: (data?: unknown) => void;
let blocked: () => boolean;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('location', Object.assign(new URL('https://studio.example/explore'), { reload }));
  vi.stubGlobal('navigator', { locks: { request: vi.fn(async (_key, options, run) => {
    if (options.signal && options.ifAvailable) throw new Error('Incompatible lock options');
    return run({});
  }) } });
  vi.stubGlobal('BroadcastChannel', class {
    onmessage?: (event: { data: unknown }) => void;
    constructor() { notify = (data = { type: 'workspace_changed' }) => this.onmessage?.({ data }); }
    close() {}
  });
  vi.stubGlobal('fetch', requests);
  blocked = (await import('./workspaceTransition')).workspaceBlocked;
  stop = (await import('./cloudWorkspaceSync')).watchCloudWorkspace(() => account);
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  document.body.inert = false;
  safeLocalStorage()?.clear();
  safeSessionStorage()?.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});
function respond(...values: unknown[]) {
  for (const value of values) requests.mockResolvedValueOnce(Response.json(value));
}
const settle = () => vi.advanceTimersByTimeAsync(1);

it.each([200, 409, 503, 0])('keeps input and mutations locked through sign-out and reload on status %i', async status => {
  const post = Promise.withResolvers<Response>();
  respond(session, selection);
  requests.mockReturnValueOnce(post.promise);
  notify();
  await settle();
  expect(requests.mock.calls.map(([url]) => url)).toEqual([
    '/auth/me', hostAccountPaths.currentWorkspace, apiUrl('account/workspaces/sync'),
  ]);
  expect(JSON.parse(String(requests.mock.calls[2][1]?.body))).toMatchObject({
    previousWorkspaceId: personal.id, workspaceId: 'team', userId: 'subject',
  });
  expect(document.body.inert).toBe(true);
  notify({ type: 'signing_out' });
  expect(blocked()).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  if (status) post.resolve(Response.json({}, { status }));
  else post.reject(new Error('Connection lost'));
  await settle();
  expect(reload).toHaveBeenCalledOnce();
  expect(blocked()).toBe(true);
});

it('ignores unrelated notices and cancels preflight when sign-out starts', async () => {
  notify({ type: 'workspace_changed', workspaceId: 'team' });
  expect(requests).not.toHaveBeenCalled();
  respond(session, selection);
  notify();
  notify({ type: 'signing_out' });
  await settle();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(blocked()).toBe(false);
});

it.each([
  ['wrong account', session, { ...selection, appUserId: 'other' }],
  ['wrong subject', session, { ...selection, userId: 'other' }],
  ['ambiguous mapping', { ...session, workspaces: [team, team] }, selection],
  ['missing mapping', { ...session, workspaces: [] }, selection],
  ['invalid version', session, { ...selection, activeWorkspaceVersion: -1 }],
  ['inactive member', session, { ...selection, memberStatus: 'removed' }],
])('keeps writes blocked without syncing on %s', async (_, me, current) => {
  respond(me, current);
  notify();
  await settle();
  expect(requests).toHaveBeenCalledTimes(2);
  expect(blocked()).toBe(true);
});

it('preserves an existing draft but rejects mutations after another tab changed the session', async () => {
  const editor = document.body.appendChild(document.createElement('textarea'));
  editor.value = 'Private draft';
  respond(teamSession, teamSession, selection, teamSummary);
  notify();
  await settle();
  expect(blocked()).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  expect(editor.value).toBe('Private draft');
  editor.value = '';
  editor.dispatchEvent(new Event('focusout'));
  await settle();
  expect(reload).toHaveBeenCalledOnce();
  expect(requests).toHaveBeenCalledTimes(4);
});

it('defers until persisted and pending drafts have both cleared', async () => {
  const store = await import('./authRecoveryStore');
  store.savePersistedStudioDraft('image', { prompt: 'retain me' });
  store.saveAuthPendingDraft({ instruction: 'pending', action: 'generic' });
  respond(session);
  notify();
  await settle();
  store.clearPersistedStudioDraft('image');
  expect(blocked()).toBe(false);
  respond(session, selection, {});
  await vi.advanceTimersByTimeAsync(store.PENDING_DRAFT_TTL_MS + 1);
  expect(reload).toHaveBeenCalledOnce();
});

it('keeps the document locked while following a newer selection before reload', async () => {
  respond(session, selection, { ok: true, activeWorkspaceId: team.id }, returned,
    teamSession, returned, { ok: true, activeWorkspaceId: personal.id }, returned);
  notify();
  await settle();
  const posts = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(posts.map(([, init]) => JSON.parse(String(init?.body)).previousWorkspaceId)).toEqual([personal.id, team.id]);
  expect(blocked()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

it('does not interrupt a scrolled view or media playback', async () => {
  const view = document.body.appendChild(document.createElement('div'));
  const video = document.body.appendChild(document.createElement('video'));
  view.scrollTop = 25;
  Object.defineProperty(video, 'paused', { value: false, configurable: true });
  respond(session, session, selection, {});
  notify();
  await settle();
  view.scrollTop = 0;
  view.dispatchEvent(new Event('scrollend'));
  await settle();
  expect(blocked()).toBe(false);
  Object.defineProperty(video, 'paused', { value: true });
  video.dispatchEvent(new Event('pause'));
  await settle();
  expect(reload).toHaveBeenCalledOnce();
});

it('discards an old confirmation when another notice arrives during the read', async () => {
  const late = Promise.withResolvers<Response>();
  respond(session, selection, { ok: true, activeWorkspaceId: team.id });
  requests.mockReturnValueOnce(late.promise);
  notify();
  await settle();
  notify();
  respond(teamSession, returned, { ok: true, activeWorkspaceId: personal.id }, returned);
  late.resolve(Response.json(selection));
  await settle();
  expect(requests.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  expect(reload).toHaveBeenCalledOnce();
  expect(blocked()).toBe(true);
});

it('requires a fresh matching account after reload and retries until recovery', async () => {
  respond(session, selection, { ok: true, activeWorkspaceId: team.id }, selection);
  notify();
  await settle();
  stop();
  vi.resetModules();
  blocked = (await import('./workspaceTransition')).workspaceBlocked;
  expect(blocked()).toBe(true);
  respond(teamSession, selection);
  requests.mockResolvedValueOnce(new Response(null, { status: 503 }));
  stop = (await import('./cloudWorkspaceSync')).watchCloudWorkspace(() => ({ ...account, activeWorkspace: team }));
  await settle();
  expect(blocked()).toBe(true);
  respond(teamSession, selection, summary);
  await vi.advanceTimersByTimeAsync(500);
  expect(blocked()).toBe(true);
  respond(teamSession, selection, teamSummary);
  await vi.advanceTimersByTimeAsync(1000);
  await settle();
  expect(blocked()).toBe(false);
  expect(document.body.inert).toBe(false);
});

it('rechecks before retrying an uncommitted navigation', async () => {
  respond(session, selection, { ok: true, activeWorkspaceId: team.id }, selection);
  notify();
  await settle();
  expect(reload).toHaveBeenCalledOnce();
  respond(teamSession, selection, teamSummary);
  await vi.advanceTimersByTimeAsync(3000);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(blocked()).toBe(true);
});

it('recovers an unchanged owner after a failed sync even when a draft appeared', async () => {
  const post = Promise.withResolvers<Response>();
  respond(session, selection);
  requests.mockReturnValueOnce(post.promise);
  notify();
  await settle();
  const editor = document.body.appendChild(document.createElement('textarea'));
  editor.value = 'Private draft';
  post.resolve(new Response(null, { status: 503 }));
  await settle();
  expect(blocked()).toBe(true);
  respond(session, selection, summary);
  await vi.advanceTimersByTimeAsync(500);
  await settle();
  expect(blocked()).toBe(false);
  expect(editor.value).toBe('Private draft');
  expect(reload).not.toHaveBeenCalled();
});

it('rechecks after a concurrent selection wins the revision even if the original workspace is still active', async () => {
  respond(session, selection);
  requests.mockResolvedValueOnce(Response.json({ code: 'WORKSPACE_CHANGED' }, { status: 409 }));
  notify();
  await settle();
  expect(blocked()).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  respond(session, selection, { ok: true, activeWorkspaceId: team.id }, selection);
  await vi.advanceTimersByTimeAsync(500);
  expect(requests.mock.calls.slice(3, 6).map(([url]) => url)).toEqual([
    '/auth/me', hostAccountPaths.currentWorkspace, apiUrl('account/workspaces/sync'),
  ]);
  expect(reload).toHaveBeenCalledOnce();
  expect(blocked()).toBe(true);
});
