// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { preloadAllLocales } from '../i18n/messages';
import { studioEvents } from '../../../tracking/events.ts';
import { validProperties } from '../../../tracking/core.ts';
import { BLACK_FRIDAY_ENDS_AT } from './campaignAttribution';
import {
  HappyWanHubOffer, ModelHubSignInPill, HappyWanParamsOffer, showsHubSignInPill, happyWanBeyondLite,
  canSwitchToAnnual, happyWanAudience, isHappyWanModel,
  startHappyWanSignIn,
} from './HappyWanOffer';
import { gatewayRequest } from './gatewayClient';
import { SIGN_IN_HAPPYWAN_VIDEOS, SIGN_IN_NANO_IMAGES } from './signInPerks';
import { trackMotion } from './tracking';
import { routeUpgradeClick } from './upgradeRouting';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('./gatewayClient', async original => {
  const actual = await original<typeof import('./gatewayClient')>();
  // The sign-in a guest touchpoint starts; every other request (the account summary) goes through the stubbed fetch.
  return { ...actual, gatewayRequest: vi.fn((path: string, ...rest: unknown[]) => path === 'settings/account/login'
    ? Promise.resolve({ state: 'authorizing' }) : (actual.gatewayRequest as (...args: unknown[]) => Promise<unknown>)(path, ...rest)) };
});
vi.mock('./upgradeRouting', () => ({
  routeUpgradeClick: vi.fn((event: Event, _source: string, _entryId: string, options: { report: (destination: string) => void }) => {
    event.preventDefault();
    options.report('amr_plans');
  }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

const account = (value: Record<string, unknown>) => vi.stubGlobal('fetch', vi.fn(async () => Response.json(value)));
const GUEST = { state: 'signed-out' };
const FREE = { state: 'signed-in', plan: 'free' };
const PLUS_MONTHLY = { state: 'signed-in', plan: 'plus', billingInterval: 'month' };
const PRO_ANNUAL = { state: 'signed-in', plan: 'pro', billingInterval: 'year' };

beforeEach(async () => {
  localStorage.clear();
  await preloadAllLocales();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-15T12:00:00+08:00'));
  vi.mocked(trackMotion).mockClear();
  vi.mocked(routeUpgradeClick).mockClear();
  account(GUEST);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = async (node: ReactNode, locale: 'zh-CN' | 'en' = 'en') => {
  await act(async () => {
    root.render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
  });
  await act(async () => { await Promise.resolve(); });
};

const calls = () => vi.mocked(trackMotion).mock.calls as Array<[string, Record<string, unknown>]>;
const expectValid = () => {
  for (const [name, props] of calls()) expect(validProperties(studioEvents, name, props), `${name} ${JSON.stringify(props)}`).toBe(true);
};
const clickCta = async () => {
  const link = container.querySelector('a') as HTMLAnchorElement;
  await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
};

it('recognises HappyWan ids and labels, Lite included', () => {
  expect(isHappyWanModel('account:happywan')).toBe(true);
  expect(isHappyWanModel(undefined, 'HappyWan Lite')).toBe(true);
  expect(isHappyWanModel('account:wan-2.7', 'Wan 2.7')).toBe(false);
});

it('sorts viewers into guest, plans without video, and plans that can switch to annual', () => {
  expect(happyWanAudience({ state: 'signed-out' } as never).audience).toBe('guest');
  expect(happyWanAudience({ state: 'signed-in', plan: 'go' } as never).audience).toBe('needs_plus');
  expect(canSwitchToAnnual(happyWanAudience({ state: 'signed-in', plan: 'plus', billingInterval: 'month' } as never))).toBe(true);
  expect(canSwitchToAnnual(happyWanAudience({ state: 'signed-in', plan: 'pro', billingInterval: 'year' } as never))).toBe(false);
  expect(canSwitchToAnnual(happyWanAudience({ state: 'signed-in', plan: 'ultra', billingInterval: 'month' } as never))).toBe(true);
  expect(canSwitchToAnnual(happyWanAudience({ state: 'signed-in', plan: 'ultra' } as never))).toBe(false);
});

it('hw_02: the hub shows capabilities and a plan offer per account, with exposure, click and plans-dialog landing joined by entry', async () => {
  account(FREE);
  await render(<HappyWanHubOffer />, 'zh-CN');
  const hub = container.querySelector('[data-testid="happywan-hub-offer"]')!;
  expect(hub.textContent).toContain('最高 1080p');
  expect(hub.textContent).toContain('最多 5 张参考图');
  expect(hub.textContent).toContain('HappyWan 需 Plus 及以上 · 年终年付低至 4 折');
  await clickCta();
  expectValid();
  const [view] = calls().filter(([name]) => name === 'surface_view');
  const [click] = calls().filter(([name]) => name === 'ui_click');
  expect(view[1]).toMatchObject({ page_name: 'model_hub', area: 'model_offer', touchpoint_id: 'hw_02', offer_variant: 'needs_plus', hook_id: 'happywan_hub', hub_id: 'happywan' });
  expect(click[1]).toMatchObject({ area: 'model_offer', element: 'open_upgrade', touchpoint_id: 'hw_02', destination: 'amr_plans', entry_id: view[1].entry_id });
  expect(vi.mocked(routeUpgradeClick).mock.calls[0][1]).toBe('opengame_happywan_hub');
});

it('hw_02: guests see capabilities only under the title, monthly Plus is asked to switch to annual, and annual Pro sees capabilities only', async () => {
  account(GUEST);
  await render(<HappyWanHubOffer key="guest" />);
  expect(container.textContent).toContain('Up to 1080p');
  expect(container.textContent).not.toContain('Sign in to generate');
  expect(container.querySelector('[role="note"]')).toBeNull();

  account(PLUS_MONTHLY);
  await render(<HappyWanHubOffer key="plus" />);
  expect(container.textContent).toContain('Switch to annual: HappyWan up to 365 days unlimited');

  account(PRO_ANNUAL);
  await render(<HappyWanHubOffer key="pro" />);
  expect(container.textContent).toContain('Up to 1080p');
  expect(container.querySelector('[role="note"]')).toBeNull();
});

it('hw_02: a guest gets the sign-in perk as the title chip, and its click signs in with the hub entry', async () => {
  expect(showsHubSignInPill('happywan', { state: 'signed-out' } as never)).toBe(true);
  expect(showsHubSignInPill('nano-banana-3', { state: 'signed-out' } as never)).toBe(true);
  expect(showsHubSignInPill('seedance-2', { state: 'signed-out' } as never)).toBe(false);
  expect(showsHubSignInPill('happywan', { state: 'signed-in', plan: 'free' } as never)).toBe(false);
  expect(showsHubSignInPill('happywan', null)).toBe(false);
  account(GUEST);
  vi.mocked(trackMotion).mockClear();
  vi.mocked(routeUpgradeClick).mockClear();
  await render(<ModelHubSignInPill hubId="happywan" account={GUEST as never} />);
  const pill = container.querySelector('[data-testid="model-hub-signin"]')!;
  expect(pill.getAttribute('data-layout')).toBe('pill');
  expect(pill.textContent).toContain(`Sign in to generate ${SIGN_IN_HAPPYWAN_VIDEOS} HappyWan videos free`);
  expect(pill.textContent).toContain('Sign in now');
  await clickCta();
  expect(routeUpgradeClick).not.toHaveBeenCalled();
  const view = calls().find(([name]) => name === 'surface_view')?.[1];
  const click = calls().find(([name]) => name === 'ui_click')?.[1];
  expect(view).toMatchObject({ page_name: 'model_hub', touchpoint_id: 'hw_02', offer_variant: 'sign_in_first', hook_id: 'happywan_hub', plan_tier: 'guest' });
  expect(click).toMatchObject({ element: 'sign_in', destination: 'sign_in', touchpoint_id: 'hw_02', entry_id: view?.entry_id });
  expect(vi.mocked(gatewayRequest)).toHaveBeenCalledWith('settings/account/login', 'POST', expect.objectContaining({ hookId: 'happywan_hub', entryId: view?.entry_id }));
  expectValid();
});

it('hw_02: on the Nano Banana 3 hub a guest chip names the Nano images and signs in through model_hub_signin', async () => {
  account(GUEST);
  vi.mocked(trackMotion).mockClear();
  await render(<ModelHubSignInPill hubId="nano-banana-3" account={GUEST as never} />);
  const pill = container.querySelector('[data-testid="model-hub-signin"]')!;
  expect(pill.textContent).toContain(`Sign in to generate ${SIGN_IN_NANO_IMAGES} Nano images free`);
  expect(pill.textContent).not.toContain('HappyWan');
  await clickCta();
  const view = calls().find(([name]) => name === 'surface_view')?.[1];
  const click = calls().find(([name]) => name === 'ui_click')?.[1];
  expect(view).toMatchObject({ touchpoint_id: 'hw_02', offer_variant: 'sign_in_first', hook_id: 'model_hub_signin', hub_id: 'nano-banana-3', modality: 'image', plan_tier: 'guest' });
  expect(click).toMatchObject({ element: 'sign_in', destination: 'sign_in', hub_id: 'nano-banana-3', entry_id: view?.entry_id });
  expect(vi.mocked(gatewayRequest)).toHaveBeenCalledWith('settings/account/login', 'POST', expect.objectContaining({ hookId: 'model_hub_signin', entryId: view?.entry_id }));
  expectValid();
});

it('hw_02: outside Year-End a monthly plan sees no annual offer and Free sees no discount', async () => {
  vi.setSystemTime(BLACK_FRIDAY_ENDS_AT + 60_000);
  account(PLUS_MONTHLY);
  await render(<HappyWanHubOffer key="plus" />);
  expect(container.querySelector('[role="note"]')).toBeNull();
  account(FREE);
  await render(<HappyWanHubOffer key="free" />);
  expect(container.textContent).toContain('HappyWan needs Plus or above');
  expect(container.textContent).not.toContain('60%');
});

it('hw_07: marks only the options HappyWan Lite cannot make', () => {
  expect(happyWanBeyondLite('resolution', '480p')).toBe(false);
  expect(happyWanBeyondLite('resolution', '1080p')).toBe(true);
  expect(happyWanBeyondLite('duration', 5)).toBe(false);
  expect(happyWanBeyondLite('duration', 30)).toBe(true);
  expect(happyWanBeyondLite('duration', -1)).toBe(true);
  expect(happyWanBeyondLite('aspect_ratio', '9:16')).toBe(false);
  expect(happyWanBeyondLite('aspect_ratio', '21:9')).toBe(true);
  expect(happyWanBeyondLite('aspect_ratio', 'adaptive')).toBe(false);
  expect(happyWanBeyondLite('seed', 1)).toBe(false);
});

it('hw_07: the parameter line speaks to guests and plans without video, and its click hands its entry to the follower', async () => {
  const follower = vi.fn();
  account(FREE);
  await render(<HappyWanParamsOffer key="free" studioId="cinema" checkoutReturn={follower} />);
  expect(container.textContent).toContain('Plus and above unlock HappyWan 1080p, 30s and 7 aspect ratios');
  await clickCta();
  expectValid();
  const view = calls().find(([name]) => name === 'surface_view')?.[1];
  const click = calls().find(([name]) => name === 'ui_click')?.[1];
  expect(view).toMatchObject({ touchpoint_id: 'hw_07', offer_variant: 'needs_plus', hook_id: 'happywan_params' });
  expect(click?.entry_id).toBe(view?.entry_id);
  expect(follower).toHaveBeenCalledWith(click?.entry_id);

  account(GUEST);
  vi.mocked(trackMotion).mockClear();
  vi.mocked(routeUpgradeClick).mockClear();
  await render(<HappyWanParamsOffer key="guest" studioId="cinema" />);
  expect(container.textContent).toContain(`Sign in to generate ${SIGN_IN_HAPPYWAN_VIDEOS} HappyWan videos free`);
  await clickCta();
  // A guest's click signs in with the touchpoint's entry; it never opens the plans dialog.
  expect(routeUpgradeClick).not.toHaveBeenCalled();
  const guestView = calls().find(([name]) => name === 'surface_view')?.[1];
  const guestClick = calls().find(([name]) => name === 'ui_click')?.[1];
  expect(guestClick).toMatchObject({ element: 'sign_in', destination: 'sign_in', offer_variant: 'sign_in_first', entry_id: guestView?.entry_id });
  expect(vi.mocked(gatewayRequest)).toHaveBeenCalledWith('settings/account/login', 'POST', expect.objectContaining({ hookId: 'happywan_params', entryId: guestView?.entry_id }));
  expectValid();

  account(PLUS_MONTHLY);
  await render(<HappyWanParamsOffer key="plus" studioId="cinema" />);
  expect(container.textContent).not.toContain('Plus and above unlock');
});

it('treats a sign-in the service refused as a failure, so the click falls back', async () => {
  vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'signed-out', errorCode: 'login_backoff' });
  await expect(startHappyWanSignIn({ hookId: 'happywan_params', entryId: 'e1' })).rejects.toThrow();
  vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'authorizing' });
  await expect(startHappyWanSignIn({ hookId: 'happywan_params', entryId: 'e2' })).resolves.toBeUndefined();
});
