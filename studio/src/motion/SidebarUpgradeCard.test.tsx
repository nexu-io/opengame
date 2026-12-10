// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { preloadAllLocales } from '../i18n/messages';
import { studioEvents } from '../../../tracking/events.ts';
import { validProperties } from '../../../tracking/core.ts';
import { BLACK_FRIDAY_ENDS_AT } from './campaignAttribution';
import { SidebarUpgradeCard } from './SidebarUpgradeCard';
import { trackMotion } from './tracking';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  localStorage.clear();
  await preloadAllLocales();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-15T12:00:00+08:00'));
  vi.mocked(trackMotion).mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-out' })));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = async (node: ReactNode, locale: 'zh-CN' | 'en' = 'zh-CN') => {
  await act(async () => {
    root.render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
  });
};

it('renders Year-End annual-first upgrade card with clear price discount badge, 3 perks, and attributed CTA during campaign window', async () => {
  await render(<SidebarUpgradeCard trackingPage="explore" />);

  const card = container.querySelector('section[data-campaign="year-end"][data-strategy="non-annual-free"]');
  expect(card).toBeTruthy();
  expect(card?.textContent).toContain('升级年付 · 低至 4 折');
  expect(card?.textContent).toContain('低至 4 折');
  expect(card?.querySelectorAll('li').length).toBe(3);

  const link = card?.querySelector('a') as HTMLAnchorElement | null;
  expect(link).toBeTruthy();
  expect(link?.textContent).toContain('开通年付享 4 折');
  const url = new URL(link!.href);
  expect(url.searchParams.get('od_entry_source')).toBe('header_pricing');
  expect(url.searchParams.get('od_campaign_id')).toBe('black_friday_2026');

  await act(async () => {
    link!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  expect(trackMotion).toHaveBeenCalledTimes(1);
  const [eventName, props] = vi.mocked(trackMotion).mock.calls[0];
  expect(eventName).toBe('ui_click');
  expect(validProperties(studioEvents, eventName, props as Record<string, unknown>)).toBe(true);
});

it('renders standard annual pricing card outside the campaign window', async () => {
  vi.setSystemTime(BLACK_FRIDAY_ENDS_AT + 60_000);
  await render(<SidebarUpgradeCard trackingPage="explore" />);

  const card = container.querySelector('section[data-campaign="standard"]');
  expect(card).toBeTruthy();
  expect(card?.textContent).toContain('升级年付套餐');
  expect(card?.textContent).toContain('$7/月起');

  const link = card?.querySelector('a') as HTMLAnchorElement | null;
  expect(link?.textContent).toContain('查看年付套餐');
  const url = new URL(link!.href);
  expect(url.searchParams.has('od_campaign_id')).toBe(false);
});

it('promotes annual plans for non-annual subscribers and upgrades annual lower tiers to higher annual tiers while hiding annual Ultra', async () => {
  // Non-annual Free -> Go Annual
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'free' })));
  await render(<SidebarUpgradeCard key="free" trackingPage="explore" />);
  expect(container.querySelector('section')?.getAttribute('data-strategy')).toBe('non-annual-free');
  expect(container.textContent).toContain('升级年付 · 低至 4 折');
  expect(container.textContent).toContain('Nano Banana 3 & HappyWan');
  expect(container.textContent).toContain('10 款旗舰无限用');
  expect(container.querySelector('a')?.textContent).toContain('开通年付享 4 折');

  // Non-annual monthly Plus / Pro / Max / Ultra -> unified Switch to Annual
  for (const plan of ['plus', 'pro', 'max', 'ultra']) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan, billingInterval: 'month' })));
    await render(<SidebarUpgradeCard key={`monthly-${plan}`} trackingPage="explore" />);
    expect(container.querySelector('section')?.getAttribute('data-strategy')).toBe('non-annual-paid');
    expect(container.textContent).toContain('转年付 · 低至 4 折');
    expect(container.querySelector('a')?.textContent).toContain('升级年付享 4 折');
  }

  // Annual lower tiers -> higher Annual tier
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'plus', billingInterval: 'year' })));
  await render(<SidebarUpgradeCard key="annual-plus" trackingPage="explore" />);
  expect(container.querySelector('section')?.getAttribute('data-strategy')).toBe('annual-low');
  expect(container.textContent).toContain('升级年付 Pro · 6 折');
  expect(container.textContent).toContain('10 款旗舰无限用');
  expect(container.textContent).toContain('解锁高速队列');
  expect(container.querySelector('a')?.textContent).toContain('升级年付 Pro');

  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'pro', billingInterval: 'year' })));
  await render(<SidebarUpgradeCard key="annual-pro" trackingPage="explore" />);
  expect(container.querySelector('section')?.getAttribute('data-strategy')).toBe('annual-pro');
  expect(container.textContent).toContain('升级年付 Max · 5 折');
  expect(container.textContent).toContain('Nano Banana 3 2K & HappyWan');
  expect(container.querySelector('a')?.textContent).toContain('升级年付 Max');

  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'max', billingInterval: 'year' })));
  await render(<SidebarUpgradeCard key="annual-max" trackingPage="explore" />);
  expect(container.querySelector('section')?.getAttribute('data-strategy')).toBe('annual-max');
  expect(container.textContent).toContain('升级年付 Ultra · 4 折');
  expect(container.textContent).toContain('Nano Banana 3 4K & HappyWan');
  expect(container.querySelector('a')?.textContent).toContain('升级年付 Ultra');

  // Annual Ultra (and Ultra without interval) -> hidden
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'ultra', billingInterval: 'year' })));
  await render(<SidebarUpgradeCard key="annual-ultra" trackingPage="explore" />);
  expect(container.querySelector('section')).toBeNull();

  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'signed-in', plan: 'ultra' })));
  await render(<SidebarUpgradeCard key="ultra-unknown" trackingPage="explore" />);
  expect(container.querySelector('section')).toBeNull();
});

it('collapses into a single-row bar and expands back while persisting preference', async () => {
  await render(<SidebarUpgradeCard trackingPage="explore" />);

  const collapseBtn = container.querySelector('button[aria-expanded="true"]') as HTMLButtonElement | null;
  expect(collapseBtn).toBeTruthy();

  await act(async () => {
    collapseBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

  const collapsedCard = container.querySelector('section[data-collapsed="true"]');
  expect(collapsedCard).toBeTruthy();
  expect(collapsedCard?.querySelectorAll('li').length).toBe(0);
  expect(collapsedCard?.textContent).toContain('升级年付 · 低至 4 折');
  expect(collapsedCard?.textContent).toContain('低至 4 折');
  expect(localStorage.getItem('openmotion.sidebar-upgrade.collapsed')).toBe('1');

  const compactLink = collapsedCard?.querySelector('a') as HTMLAnchorElement | null;
  expect(compactLink).toBeTruthy();
  await act(async () => {
    compactLink!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  expect(trackMotion).toHaveBeenCalledTimes(1);

  const expandBtn = container.querySelector('button[aria-expanded="false"]') as HTMLButtonElement | null;
  expect(expandBtn).toBeTruthy();
  await act(async () => {
    expandBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

  expect(container.querySelector('section[data-collapsed="false"]')).toBeTruthy();
  expect(container.querySelectorAll('li').length).toBe(3);
  expect(localStorage.getItem('openmotion.sidebar-upgrade.collapsed')).toBe('0');
});
