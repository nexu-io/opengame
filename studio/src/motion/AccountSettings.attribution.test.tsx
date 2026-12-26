// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountSummary } from '../../../shared/provider-directory';
import { I18nProvider, type Locale } from '../i18n/I18n';
import { AccountSettings } from './AccountSettings';
import {
  clearActiveTemplateAttribution,
  rememberActiveTemplateAttribution,
} from './entitlementAttribution';
import { resetUpgradeIntent } from './upgradeIntent';

const hooks = vi.hoisted(() => ({ account: undefined as unknown, request: vi.fn() }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: hooks.request }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued'), isBrowserTrackingSuppressed: vi.fn(() => true) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function open(account: Partial<AccountSummary>, locale: Locale = 'en', section: 'account' | 'subscription' = 'account') {
  if (root) {
    act(() => root!.unmount());
    root = undefined;
  }
  hooks.account = { consoleUrl: 'https://open-design.ai/cloud', ...account };
  hooks.request.mockImplementation(async () => hooks.account);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider initialLocale={locale}><AccountSettings subscription={section === 'subscription'} openProviders={() => {}} /></I18nProvider>));
  return container;
}

it('preserves /account MCP landing attribution without rendering the retired McpAccountRecoveryBanner', async () => {
  const originalUrl = window.location.href;
  try {
    resetUpgradeIntent();
    rememberActiveTemplateAttribution({ gameId: 'stale-game', templateId: 'stale-tpl', hubId: 'stale-hub' });
    window.history.replaceState(
      null,
      '',
      '/account?hook_id=mcp_balance_low&od_origin=opengame&od_placement_id=local_app__mcp__all__media__mcp_402',
    );
    const guestPage = await open({ state: 'signed-out' }, 'en', 'account');
    expect(guestPage.querySelector('[data-testid="mcp-upgrade-handoff-banner"]')).toBeNull();
  } finally {
    clearActiveTemplateAttribution();
    resetUpgradeIntent();
    window.history.replaceState(null, '', originalUrl);
  }
});
