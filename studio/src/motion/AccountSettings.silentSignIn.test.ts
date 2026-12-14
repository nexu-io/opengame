// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: hooks.request }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
vi.mock('./entitlementModalBus', async importOriginal => ({
  ...await importOriginal<typeof import('./entitlementModalBus')>(),
  isCloudWebMode: () => true,
}));

import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { readHostedAccountSummary, resetAccountSummaryCacheForTest, useAccountSummary } from './AccountSettings';
import { isOdSilentSignInPending, odSilentSignInFrame, optOutOfOdSilentSignIn, resetOdSilentSignInForTest } from './odSilentSignIn';
import { setPrivateSwrIdentity } from './swrCache';
import { resetAgentRuntimesCacheForTest, useAgentRuntimes } from './useAgentRuntimes';

const originalRun = odSilentSignInFrame.run;
const unauthorized = () => Object.assign(new Error('Unauthorized'), { status: 401 });
const signedInSummary = { authenticated: true, user: { id: 'u1', email: 'a@example.test', displayName: 'A' } };

beforeEach(() => {
  resetOdSilentSignInForTest();
  resetAccountSummaryCacheForTest();
  window.localStorage.clear();
  hooks.request.mockReset();
});

afterEach(() => {
  odSilentSignInFrame.run = originalRun;
});

it('adopts an OpenDesign session in the background and publishes the signed-in account', async () => {
  hooks.request.mockRejectedValueOnce(unauthorized()).mockResolvedValueOnce(signedInSummary);
  let pendingDuringSync = false;
  odSilentSignInFrame.run = vi.fn(async () => { await Promise.resolve(); pendingDuringSync = isOdSilentSignInPending(); return true; });

  const account = await readHostedAccountSummary(false, true);
  expect(pendingDuringSync).toBe(true);
  expect(odSilentSignInFrame.run).toHaveBeenCalledTimes(1);
  expect(account?.state).toBe('signed-in');
  expect(isOdSilentSignInPending()).toBe(false);
});

it('publishes signed-out after the sync when there is no OpenDesign session', async () => {
  hooks.request.mockRejectedValue(unauthorized());
  odSilentSignInFrame.run = vi.fn(async () => false);

  const account = await readHostedAccountSummary(false, true);
  expect(account?.state).toBe('signed-out');
  expect(odSilentSignInFrame.run).toHaveBeenCalledTimes(1);
  // Later reads in the same page never start another sync.
  expect((await readHostedAccountSummary(false, true))?.state).toBe('signed-out');
  expect(odSilentSignInFrame.run).toHaveBeenCalledTimes(1);
});

it('does not sync after a manual sign-out', async () => {
  hooks.request.mockRejectedValue(unauthorized());
  odSilentSignInFrame.run = vi.fn(async () => false);
  optOutOfOdSilentSignIn();

  expect((await readHostedAccountSummary(false, true))?.state).toBe('signed-out');
  expect(odSilentSignInFrame.run).not.toHaveBeenCalled();
});

it('keeps the hosted guest shell free of private account reads when silent sign-in misses', async () => {
  odSilentSignInFrame.run = vi.fn(async () => false);
  expect((await readHostedAccountSummary(false, true, true)).state).toBe('signed-out');
  expect(hooks.request).not.toHaveBeenCalled();
});

it('preserves a development account response without starting browser OIDC', async () => {
  hooks.request.mockResolvedValue({ state: 'signed-out', authMode: 'dev', consoleUrl: 'https://console.example.test' });
  odSilentSignInFrame.run = vi.fn(async () => false);
  expect(await readHostedAccountSummary(false, true)).toMatchObject({ authMode: 'dev', consoleUrl: 'https://console.example.test' });
  expect(odSilentSignInFrame.run).not.toHaveBeenCalled();
});

it('publishes silent sign-in across multiple mounted useAccountSummary hooks with one summary refetch and refreshes agent-runtimes (OPEND-6709)', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setCachedCloudDisklessMode(true);
  setPrivateSwrIdentity(null);
  resetAgentRuntimesCacheForTest();
  let summaryCalls = 0;
  let runtimeCalls = 0;
  hooks.request.mockImplementation(async (route: string) => {
    if (route === 'agent-runtimes') {
      runtimeCalls += 1;
      return {
        deploymentMode: 'cloud',
        defaultRuntimeId: 'pilot',
        runtimes: [{ id: runtimeCalls === 1 ? 'guest-pilot' : 'authed-bridge', kind: 'cloud', label: 'Cloud', status: 'online', agents: [] }],
      };
    }
    summaryCalls += 1;
    if (summaryCalls === 1) throw unauthorized();
    return signedInSummary;
  });
  odSilentSignInFrame.run = vi.fn(async () => {
    await Promise.resolve();
    return true;
  });

  const states: Array<string | undefined> = [];
  let runtimeIds: string[] = [];
  const AccountConsumer = ({ index }: { index: number }) => {
    states[index] = useAccountSummary().account?.state;
    return null;
  };
  const RuntimeConsumer = () => {
    runtimeIds = useAgentRuntimes().data?.runtimes.map(r => r.id) ?? [];
    return null;
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(
        Fragment,
        null,
        createElement(AccountConsumer, { index: 0 }),
        createElement(AccountConsumer, { index: 1 }),
        createElement(AccountConsumer, { index: 2 }),
        createElement(RuntimeConsumer),
      ));
    });
    expect(odSilentSignInFrame.run).toHaveBeenCalledTimes(1);
    // 1 initial 401 + 1 coalesced post-silent-sign-in summary read across all 3 hooks.
    expect(summaryCalls).toBe(2);
    expect(states).toEqual(['signed-in', 'signed-in', 'signed-in']);
    // Silent sign-in changed the browser session cookie, so agent-runtimes must refetch.
    expect(runtimeCalls).toBe(2);
    expect(runtimeIds).toEqual(['authed-bridge']);
  } finally {
    act(() => root.unmount());
    container.remove();
    resetAccountSummaryCacheForTest();
    resetAgentRuntimesCacheForTest();
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
  }
});
