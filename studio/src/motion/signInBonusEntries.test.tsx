// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Model } from '../../../shared/gateway';
import type { AccountSummary } from '../../../shared/provider-directory';
import { I18nProvider } from '../i18n/I18n';
import { gatewayRequest } from './gatewayClient';
import { trackMotion } from './tracking';

// Sign-in perk entries from the Feishu sign-in modal spec, rows 29 (home floating card) and 30 (image flyout),
// ported from Chen545-ENG's #539 with the copy switched to the either-or perk in signInPerks.ts.

let account: AccountSummary | undefined;
vi.mock('./AccountSettings', () => ({ useAccountSummary: () => ({ account }) }));
vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn() }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  account = { state: 'signed-out' };
  vi.mocked(trackMotion).mockClear();
  vi.mocked(gatewayRequest).mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const model = (modelId: string, label: string, provider = 'opendesign'): Model => ({
  id: provider + ':' + modelId, provider, modelId, label, modality: 'image', mode: 'text-to-image', source: 'live', maxInputImages: 1,
});
const catalog = {
  models: [model('gpt-image-2.6-flare', 'GPT Image 2.6 Flare'), model('nano-banana-3-lite', 'Nano Banana 3 Lite')],
  status: { routes: {}, providers: [{ id: 'opendesign', label: 'OpenDesign Cloud', available: true }] },
};

async function renderCard(locale = 'zh-CN') {
  const { SidebarLoginBonusCard } = await import('./SidebarLoginBonusCard');
  const openAccount = vi.fn();
  await act(async () => root.render(<I18nProvider initialLocale={locale}><SidebarLoginBonusCard trackingPage="explore" openAccount={openAccount} /></I18nProvider>));
  return openAccount;
}

async function renderMenu(locale = 'zh-CN') {
  const { ImageMegaMenu } = await import('./ImageMegaMenu');
  const navigate = vi.fn();
  await act(async () => root.render(<I18nProvider initialLocale={locale}><ImageMegaMenu catalog={catalog} destination={null} onNavigate={navigate} trackingPage="explore" openAccount={vi.fn()} /></I18nProvider>));
  return navigate;
}

const card = () => container.querySelector('[data-testid="sidebar-login-bonus-card"]');
const banner = () => container.querySelector('[data-testid="image-mega-login-banner"]');
const freeBadges = () => [...container.querySelectorAll('.om-image-menu-badge[data-tone="free"]')];

it('states the either-or perk on the home floating card and signs in in place', async () => {
  vi.mocked(gatewayRequest).mockResolvedValue({ state: 'authorizing' });
  await renderCard();
  expect(card()?.querySelector('h3')?.textContent).toBe('登录免费生成 100 张 Nano 图片或 10 条 HappyWan 视频');
  expect(card()?.textContent).toContain('登录后二选一');
  expect(card()?.textContent).not.toContain('5');
  await act(async () => card()!.querySelector('button')!.click());
  expect(gatewayRequest).toHaveBeenCalledWith('settings/account/login', 'POST', expect.objectContaining({ hookId: 'header_signin' }));
  expect(vi.mocked(trackMotion).mock.calls.find(([event]) => event === 'ui_click')?.[1]).toMatchObject({ hook_id: 'header_signin', element: 'start_sign_in' });
});

it('uses the same perk sentence in English', async () => {
  await renderCard('en');
  expect(card()?.querySelector('h3')?.textContent).toBe('Sign in to generate 100 Nano images or 10 HappyWan videos free');
});

it('hides the home floating card once signed in', async () => {
  account = { state: 'signed-in' };
  await renderCard();
  expect(card()).toBeNull();
});

it('marks only the Nano row free and offers 100 Nano images in the signed-out image flyout', async () => {
  vi.mocked(gatewayRequest).mockResolvedValue({ state: 'authorizing' });
  const navigate = await renderMenu();
  expect(freeBadges().map(badge => badge.closest('button')?.textContent)).toEqual([expect.stringContaining('Nano Banana 3 Lite')]);
  expect(freeBadges()[0]?.textContent).toBe('免费 100 张');
  // The perk row leads the model list so it is visible without expanding "More".
  expect(container.querySelector('section[aria-label="模型"] .om-media-mega-row, section[aria-label="Models"] .om-media-mega-row')?.textContent).toContain('Nano Banana 3 Lite');
  expect(banner()?.textContent).toContain('登录免费生成 100 张 Nano 图片');
  expect(banner()?.textContent).not.toContain('HappyWan');
  await act(async () => banner()!.querySelector('button')!.click());
  // Continues on the image page with Nano selected, then starts sign-in there.
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ model: 'account:nano-banana-3-lite' }));
  expect(gatewayRequest).toHaveBeenCalledWith('settings/account/login', 'POST', expect.objectContaining({ hookId: 'header_signin' }));
});

it('shows no sign-in perk in the image flyout when signed in or while the account is loading', async () => {
  for (const next of [{ state: 'signed-in' } as AccountSummary, undefined]) {
    account = next;
    await renderMenu();
    expect(banner()).toBeNull();
    expect(freeBadges()).toEqual([]);
  }
});

it('pins the account Nano route, not an API key or OpenDesign Cloud route, from the image flyout strip', async () => {
  vi.mocked(gatewayRequest).mockResolvedValue({ state: 'authorizing' });
  const { ImageMegaMenu } = await import('./ImageMegaMenu');
  const navigate = vi.fn();
  const byokCatalog = {
    models: [model('nano-banana-3-lite', 'Nano Banana 3 Lite', 'fal'), model('nano-banana-3-lite', 'Nano Banana 3 Lite')],
    status: { routes: {}, providers: [
      { id: 'fal', label: 'fal.ai', available: true },
      { id: 'opendesign', label: 'OpenDesign Cloud', available: false },
    ] },
  };
  await act(async () => root.render(<I18nProvider initialLocale="zh-CN"><ImageMegaMenu catalog={byokCatalog} destination={null} onNavigate={navigate} trackingPage="explore" openAccount={vi.fn()} /></I18nProvider>));
  await act(async () => banner()!.querySelector('button')!.click());
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ model: 'account:nano-banana-3-lite' }));
});
