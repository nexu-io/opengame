// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { resetPublicBaseCache } from '../../../shared/public-base';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { redirectAfterLogout } from '../utils/motionLane';
import { dispatchPrivateAccountChanged, isVerifyingPrivateOwner, setPrivateSwrIdentity } from './swrCache';
import { useOwnerVerification, useWorkspaceOwner } from './useStudioDraftBoundary';
import { motionApi } from './useWorkspace';

vi.mock('../utils/motionLane', async original => ({
  ...await original<typeof import('../utils/motionLane')>(),
  redirectAfterLogout: vi.fn(),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  setPrivateSwrIdentity(null);
  setCloudAuthHint(null);
  setCachedCloudDisklessMode(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  resetPublicBaseCache();
  history.replaceState(null, '', '/');
});

it.each(['401', 'switch'])('removes a previously resolved editor on %s even when its parent retains the project', async reason => {
  const id = '11111111-1111-4111-8111-111111111111';
  history.replaceState(null, '', '/studio/editor/' + id);
  const meta = document.createElement('meta');
  meta.name = 'od-public-base';
  meta.content = '/studio';
  Object.assign(meta.dataset, {
    origin: location.origin, api: '/studio', auth: '/studio', assets: '/studio',
  });
  document.head.appendChild(meta);
  resetPublicBaseCache();
  setCachedCloudDisklessMode(true);
  setCloudAuthHint('authenticated');
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'w' });
  const host = document.createElement('div');
  const root = createRoot(host);
  function Editor() {
    const owner = useWorkspaceOwner(id);
    return owner === null ? null : <div key={owner}>Private project and timeline</div>;
  }
  try {
    act(() => root.render(<Editor />));
    expect(host.textContent).toContain('Private project');
    await act(async () => {
      if (reason === '401') {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Unauthorized' }, { status: 401 })));
        await expect(motionApi('/status', {}, id)).rejects.toMatchObject({ status: 401 });
      } else setPrivateSwrIdentity({ userId: 'b', workspaceId: 'w' });
    });
    expect(host.textContent).toBe('');
    expect(redirectAfterLogout).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    meta.remove();
  }
});

it('stops retrying while offline and resumes verification when the network returns', async () => {
  vi.useFakeTimers();
  const account = { userId: 'a', workspaceId: 'w' };
  const root = createRoot(document.createElement('div'));
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const listeners = vi.spyOn(window, 'addEventListener');
  const removed = vi.spyOn(window, 'removeEventListener');
  const refresh = vi.fn(async () => setPrivateSwrIdentity(account));
  function Probe() {
    return useOwnerVerification(refresh) ? null : 'verified';
  }
  try {
    setPrivateSwrIdentity(account);
    act(() => root.render(<Probe />));
    act(() => dispatchPrivateAccountChanged(false, true));
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    expect(refresh).not.toHaveBeenCalled();
    expect(isVerifyingPrivateOwner()).toBe(true);
    const resume = listeners.mock.calls.find(([type]) => type === 'online')?.[1];
    if (typeof resume !== 'function') throw new Error('Missing online listener');
    online.mockReturnValue(true);
    await act(async () => {
      resume(new Event('online'));
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(removed).toHaveBeenCalledWith('online', resume);
    expect(isVerifyingPrivateOwner()).toBe(false);
  } finally {
    act(() => root.unmount());
    listeners.mockRestore();
    removed.mockRestore();
    online.mockRestore();
    vi.useRealTimers();
  }
});
