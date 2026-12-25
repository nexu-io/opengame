import { startBackgroundSuperAgentTask } from './backgroundSuperAgentTask';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chatHeaders, manualSubmission } from '../../../shared/chat-submission';
import { bindChatAccount, captureChatSubmission } from '../motion/chatOwner';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { consumeSuperAgentHandoff, queueSuperAgentHandoff } from '../motion/superAgentHandoff';
import { createSuperAgentChat, enqueueSuperAgentMessage, startSuperAgentTurn } from './superAgentClient';

const bind = (userId: string, id: string) => bindChatAccount({
  state: 'signed-in', userId, activeWorkspace: { id },
} as Parameters<typeof bindChatAccount>[0]);
const turn = { text: 'Keep this draft', requestId: 'first-turn' };
beforeEach(() => setCachedCloudDisklessMode(true));
afterEach(() => {
  vi.unstubAllGlobals();
  bindChatAccount(null);
  setCloudAuthHint(null);
  setCachedCloudDisklessMode(null);
});

it.each([['second', 'shared'], ['first', 'other']])('pins Home through a queued handoff and fallback turn for %s/%s', async (user, workspace) => {
  bind('first', 'shared');
  queueSuperAgentHandoff({ prompt: turn.text, autoSend: true });
  const sent: Headers[] = [];
  const created = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    sent.push(new Headers(init.headers));
    if (sent.length === 1) return created.promise;
    return Response.json({ code: 'DRAFT_OWNER_MISMATCH', current: { user, workspace } }, { status: 409 });
  }));
  const draft = consumeSuperAgentHandoff()!.submission;
  const request = createSuperAgentChat({ turn }, draft);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  bind(user, workspace);
  created.resolve(Response.json({ conversation: { id: 'chat' } }));
  await expect(request).rejects.toMatchObject({ status: 409 });
  await expect(enqueueSuperAgentMessage('chat', turn, draft)).rejects.toMatchObject({ status: 409 });
  expect(sent.map(h => [h.get('x-studio-draft-user-id'), h.get('x-studio-draft-workspace-id')]))
    .toEqual(Array(3).fill(['first', 'shared']));
});

it('keeps the first guest login even on manual retry after a conflict', async () => {
  setCloudAuthHint('guest');
  const draft = captureChatSubmission()!;
  bind('first', 'shared');
  bind('second', 'shared');
  draft.ownerMismatch = { revision: draft.session?.revision };
  expect((await chatHeaders(draft))['x-studio-draft-user-id']).toBe('first');
  expect((await chatHeaders(manualSubmission(draft)))['x-studio-draft-user-id']).toBe('first');
  expect((await chatHeaders(draft))['x-studio-draft-user-id']).toBe('first');
});

it.each([['first', 'shared'], ['second', 'shared'], ['first', 'other']])(
  'keeps the first observed account when a cold read fails and recovers as %s/%s', async (user, workspace) => {
    const { resetAccountSummaryCacheForTest } = await import('../motion/AccountSettings');
    resetAccountSummaryCacheForTest();
    const first = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json({ authenticated: true, user: { id: user }, activeWorkspace: { id: workspace } }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const draft = captureChatSubmission();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    bind('first', 'shared');
    bind(user, workspace);
    first.reject(new TypeError('Offline'));
    await startSuperAgentTurn('chat', turn, draft);
    const writes = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(writes).toHaveLength(1);
    const headers = new Headers(writes[0][1].headers);
    expect([headers.get('x-studio-draft-user-id'), headers.get('x-studio-draft-workspace-id')]).toEqual(['first', 'shared']);
  },
);

it('requires a new click when only the retry can identify an account', async () => {
  const { resetAccountSummaryCacheForTest } = await import('../motion/AccountSettings');
  resetAccountSummaryCacheForTest();
  const retry = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('Offline')).mockReturnValueOnce(retry.promise)
    .mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const draft = captureChatSubmission();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  bind('second', 'shared');
  retry.resolve(Response.json({ authenticated: true, user: { id: 'second' }, activeWorkspace: { id: 'shared' } }));
  await expect(startSuperAgentTurn('chat', turn, draft)).rejects.toThrow('Could not update account');
  await expect(startSuperAgentTurn('chat', turn, draft)).rejects.toThrow('Could not update account');
  expect(fetch).toHaveBeenCalledTimes(2);
  await startSuperAgentTurn('chat', turn, manualSubmission(draft) ?? captureChatSubmission());
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([['second', 'shared'], ['first', 'other']])('retains the workflow click before a save and a switch to %s/%s', async (user, workspace) => {
  bind('first', 'shared');
  const submission = captureChatSubmission();
  const save = Promise.withResolvers<void>();
  const request = save.promise.then(() => startBackgroundSuperAgentTask({ prompt: turn.text, submission }, { cloudMode: true }));
  const fetch = vi.fn().mockResolvedValue(Response.json({ code: 'DRAFT_OWNER_MISMATCH' }, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  bind(user, workspace);
  save.resolve();
  await expect(request).rejects.toMatchObject({ status: 409 });
  const headers = new Headers(fetch.mock.calls[0][1].headers);
  expect([headers.get('x-studio-draft-user-id'), headers.get('x-studio-draft-workspace-id')]).toEqual(['first', 'shared']);
});

it('starts cold account hydration on click before a delayed send is dispatched', async () => {
  const { resetAccountSummaryCacheForTest } = await import('../motion/AccountSettings');
  resetAccountSummaryCacheForTest();
  const response = Promise.withResolvers<Response>();
  const read = vi.fn().mockReturnValue(response.promise);
  vi.stubGlobal('fetch', read);
  const draft = captureChatSubmission();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  bind('second', 'shared');
  response.resolve(Response.json({ authenticated: true, user: { id: 'first' }, activeWorkspace: { id: 'shared' } }));
  expect((await chatHeaders(draft))['x-studio-draft-user-id']).toBe('first');
  expect((await chatHeaders(captureChatSubmission()))['x-studio-draft-user-id']).toBe('second');
});

it('keeps an unreadable submission pending without dispatching an untagged write', async () => {
  const { resetAccountSummaryCacheForTest } = await import('../motion/AccountSettings');
  resetAccountSummaryCacheForTest();
  const read = vi.fn().mockRejectedValue(new TypeError('Offline'));
  vi.stubGlobal('fetch', read);
  const draft = captureChatSubmission();
  await expect(startSuperAgentTurn('chat', turn, draft)).rejects.toThrow('Could not update account');
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  bind('first', 'shared');
  read.mockResolvedValueOnce(Response.json({}));
  await startSuperAgentTurn('chat', turn, manualSubmission(draft) ?? captureChatSubmission());
  expect(read).toHaveBeenCalledTimes(3);
  expect(new Headers(read.mock.calls[2][1].headers).get('x-studio-draft-user-id')).toBe('first');
});

it('rejects a cloud turn when a successful account response lacks an owner', async () => {
  const { resetAccountSummaryCacheForTest } = await import('../motion/AccountSettings');
  resetAccountSummaryCacheForTest();
  const read = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', read);
  await expect(startSuperAgentTurn('chat', turn, captureChatSubmission())).rejects.toThrow('Could not update account');
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(expect.stringContaining('/account/summary'), expect.objectContaining({ method: 'GET' }));
});
