// @vitest-environment happy-dom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanupMounted, mountHost } from '../components/ui/mountHost.testHelpers';
import { I18nProvider } from '../i18n/I18n';
import { ApplicationAccountMenu } from './ApplicationChrome';
import { USAGE_REFRESH_DELAY_MS, generationsSettled, notifyUsageChanged, watchGenerationsUntilSettled } from './usageSignal';

const summary = vi.hoisted(() => ({ account: null as unknown, refresh: vi.fn(async () => undefined) }));
vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({ openHome: vi.fn(), openLibrary: vi.fn(), switchingDisabled: false, navigationCollapsed: false }) }));
vi.mock('./AccountSettings', () => ({ useAccountSummary: () => ({ account: summary.account, refresh: summary.refresh }), AccountSettings: () => null }));
vi.mock('./ModelSwitcher', () => ({ ModelSwitcher: () => null }));
vi.mock('./GitHubLink', () => ({ GitHubLink: () => null }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn(async () => ({ version: 'test' })) }));

const signedIn = { state: 'signed-in', user: { name: 'Ada', email: 'ada@example.com' }, quota: { used: 2, limit: 60 } };

beforeEach(() => {
  vi.useFakeTimers();
  summary.refresh.mockClear();
});
afterEach(() => {
  cleanupMounted();
  vi.useRealTimers();
});

const mount = () => mountHost(<I18nProvider initialLocale="en"><ApplicationAccountMenu settings={null} openSettings={() => {}} trackingPage="home" /></I18nProvider>);
const billingReads = () => summary.refresh.mock.calls.filter(call => (call as unknown[])[0] === true).length;

it('reads billing once shortly after a burst of usage signals while signed in', () => {
  summary.account = signedIn;
  mount();
  const initial = billingReads();
  act(() => { notifyUsageChanged(); notifyUsageChanged(); notifyUsageChanged(); });
  expect(billingReads()).toBe(initial);
  act(() => { vi.advanceTimersByTime(USAGE_REFRESH_DELAY_MS); });
  expect(billingReads()).toBe(initial + 1);
  act(() => { notifyUsageChanged(); vi.advanceTimersByTime(USAGE_REFRESH_DELAY_MS); });
  expect(billingReads()).toBe(initial + 2);
});

it('ignores usage signals when signed out', () => {
  summary.account = { state: 'signed-out' };
  mount();
  act(() => { notifyUsageChanged(); vi.advanceTimersByTime(USAGE_REFRESH_DELAY_MS * 2); });
  expect(summary.refresh).not.toHaveBeenCalled();
});

it('treats only a queued or running generation that finished as settled', () => {
  expect(generationsSettled([{ id: 'a', state: 'running' }], [{ id: 'a', state: 'completed' }])).toBe(true);
  expect(generationsSettled([{ id: 'a', state: 'queued' }], [{ id: 'a', state: 'failed' }])).toBe(true);
  expect(generationsSettled([{ id: 'a', state: 'queued' }], [{ id: 'a', state: 'running' }])).toBe(false);
  expect(generationsSettled([{ id: 'a', state: 'completed' }], [{ id: 'a', state: 'completed' }])).toBe(false);
  // A job first seen already finished is history, not a new charge.
  expect(generationsSettled([], [{ id: 'b', state: 'completed' }])).toBe(false);
});

it('watches closed-view generations until they settle, keeping jobs missing from a capped list', async () => {
  const signals = vi.fn();
  window.addEventListener('motion:usage-changed', signals);
  const reads = [[{ id: 'a', state: 'running' }], [], [{ id: 'a', state: 'completed' }]];
  const readJobs = vi.fn(async () => reads.shift() ?? []);
  watchGenerationsUntilSettled(['a'], readJobs);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(signals).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(signals).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  expect(readJobs).toHaveBeenCalledTimes(3);
  window.removeEventListener('motion:usage-changed', signals);
});
