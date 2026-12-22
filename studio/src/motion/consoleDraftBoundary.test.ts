// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, expect, it, vi } from 'vitest';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { safeSessionStorage } from '../utils/safeStorage';
import { useAccountSummary } from './AccountSettings';
import { AUTH_PENDING_DRAFT_KEY, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';
import { resetOdSessionChannelForTest } from './odSessionChannel';
import { useOwnerVerification } from './useStudioDraftBoundary';
import { activeWorkspaceInterval } from './workspaceRefresh';
import { dispatchPrivateAccountChanged, getPrivateSwrIdentity, isVerifyingPrivateOwner, setPrivateSwrIdentity } from './swrCache';

const request = vi.hoisted(() => {
  const meta = document.createElement('meta');
  meta.name = 'od-public-base';
  meta.content = '/studio';
  Object.assign(meta.dataset, {
    origin: window.location.origin, api: '/studio/_api/site', auth: '/studio/_api/game',
    assets: '/studio-assets/game/abc1234', amrSignoutEnabled: '1', amrSignoutOrigin: 'https://example.test',
  });
  document.head.appendChild(meta);
  return vi.fn();
});
vi.mock('./gatewayClient', () => ({ gatewayRequest: request }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
afterAll(() => resetOdSessionChannelForTest());

it.each(['a', 'b'])('protects private drafts while the console account reread is pending, then verifies %s', async userId => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  setCachedCloudDisklessMode(true);
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'w' });
  const saved = saveAuthPendingDraft({ action: 'create_brief', instruction: 'private draft' });
  const pending = Promise.withResolvers<unknown>();
  request.mockReset().mockReturnValue(pending.promise);
  const root = createRoot(document.createElement('div'));
  const consolePage = new BroadcastChannel('od-auth-session');
  function Consumer() {
    useOwnerVerification(useAccountSummary({ eager: false }).refresh);
    return null;
  }
  try {
    act(() => root.render(createElement(Consumer)));
    await act(async () => {
      consolePage.postMessage('changed');
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
    });
    expect(isVerifyingPrivateOwner()).toBe(true);
    expect(readAuthPendingDraft()).toBeNull();
    expect(JSON.parse(safeSessionStorage()!.getItem(AUTH_PENDING_DRAFT_KEY)!)).toEqual(saved);
    await act(async () => {
      pending.resolve({ authenticated: true, user: { id: userId }, activeWorkspace: { id: 'w' } });
      await vi.waitFor(() => expect(isVerifyingPrivateOwner()).toBe(false));
    });
    expect(getPrivateSwrIdentity()).toBe(userId + ':w');
    if (userId === 'a') expect(readAuthPendingDraft()?.instruction).toBe('private draft');
    else {
      expect(readAuthPendingDraft()).toBeNull();
      expect(safeSessionStorage()?.getItem(AUTH_PENDING_DRAFT_KEY)).toBeNull();
    }
  } finally {
    consolePage.close();
    act(() => root.unmount());
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
  }
});

it.each(['same', 'switch', 'logout'])('backs off on failed verification and resumes only after confirmation (%s)', async result => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  setCachedCloudDisklessMode(true);
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'w' });
  const saved = saveAuthPendingDraft({ action: 'create_project', instruction: 'private draft' });
  const root = createRoot(document.createElement('div'));
  function Consumer() {
    const { refresh } = useAccountSummary({ eager: false });
    return useOwnerVerification(refresh) ? null : getPrivateSwrIdentity();
  }
  try {
    request.mockReset().mockRejectedValueOnce(new TypeError('offline'))
      .mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }));
    if (result === 'logout') request.mockRejectedValue(Object.assign(new Error('expired'), { status: 401 }));
    else request.mockResolvedValue({ authenticated: true, user: { id: result === 'same' ? 'a' : 'b' }, activeWorkspace: { id: 'w' } });
    act(() => root.render(createElement(Consumer)));
    await act(async () => dispatchPrivateAccountChanged(false, true));
    expect(request).toHaveBeenCalledTimes(1);
    expect(isVerifyingPrivateOwner()).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(activeWorkspaceInterval));
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(2 * activeWorkspaceInterval - 1));
    expect(request).toHaveBeenCalledTimes(2);
    expect(readAuthPendingDraft()).toBeNull();
    saveAuthPendingDraft({ action: 'create_project', instruction: 'late write' });
    expect(JSON.parse(safeSessionStorage()!.getItem(AUTH_PENDING_DRAFT_KEY)!)).toEqual(saved);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(isVerifyingPrivateOwner()).toBe(false);
    expect(getPrivateSwrIdentity()).toBe(result === 'logout' ? null : result === 'same' ? 'a:w' : 'b:w');
    expect(readAuthPendingDraft()).toEqual(result === 'same' ? saved : null);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
    vi.useRealTimers();
  }
});
