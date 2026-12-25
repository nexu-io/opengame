// @vitest-environment happy-dom
import { authPrefixes, mountAuthPrefix } from './publicBaseTestUtils';
import { registerStudioRoutes } from '../utils/publicBase';
import { isSpaRoutePath } from '../../../shared/spa-routes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EntitlementPromoModal, type EntitlementPromoModalProps } from './EntitlementPromoModal';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { setHostedSubscriptionAccount } from './accountOffer';
import { attributedEntryId, currentProductId } from '../../../shared/product-identity';

const openAuthPopup = vi.hoisted(() => vi.fn<typeof import('./popupAuth').openAuthPopup>());
const probeHostedAccountAfterSignIn = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
const syncHostedAccountAfterSignIn = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ state: 'signed-in' })));
vi.mock('./popupAuth', async importOriginal => ({
  ...(await importOriginal<typeof import('./popupAuth')>()), openAuthPopup,
}));
vi.mock('./AccountSettings', async importOriginal => ({
  ...(await importOriginal<typeof import('./AccountSettings')>()),
  probeHostedAccountAfterSignIn, syncHostedAccountAfterSignIn,
}));

vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (text: string) => text, locale: 'en' }) }));
vi.mock('./tracking', () => ({ trackMotion: vi.fn(), isBrowserTrackingSuppressed: () => true }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let intersect: (slot: string, visible: boolean) => void;
let motion: EventTarget & { matches: boolean };
let connection: EventTarget & { saveData: boolean };
let finishDecode: () => void;

function render(open = true, props: Partial<EntitlementPromoModalProps> = {}) {
  act(() => root.render(<StrictMode><EntitlementPromoModal open={open} mode="guest" hookId="header_pricing" onClose={() => {}} {...props} /></StrictMode>));
}

beforeEach(() => {
  openAuthPopup.mockReset();
  probeHostedAccountAfterSignIn.mockReset();
  probeHostedAccountAfterSignIn.mockResolvedValue(null);
  syncHostedAccountAfterSignIn.mockReset();
  syncHostedAccountAfterSignIn.mockResolvedValue({ state: 'signed-in' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const decoded = new Promise<void>(resolve => { finishDecode = resolve; });
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockReturnValue(decoded);
  motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => motion);
  connection = Object.assign(new EventTarget(), { saveData: false });
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      intersect = (slot, visible) => {
        const target = host.querySelector(`[data-promo-slot="${slot}"]`)!;
        act(() => callback([{ target, isIntersecting: visible, intersectionRatio: Number(visible) }]));
      };
    }
    observe() {}
    disconnect() {}
  });
});

const clickSignIn = async () => {
  await act(async () => { host.querySelector<HTMLButtonElement>('.om-epm-cta')!.click(); });
};

it.each([true, false])('joins the close probe before completing correlated popup sign-in (probe signed in: %s)', async probeSignedIn => {
  let finishProbe!: (value: unknown) => void;
  probeHostedAccountAfterSignIn.mockImplementation(() => new Promise(resolve => { finishProbe = resolve; }));
  openAuthPopup.mockImplementation(async (_url, options) => {
    void options!.verifySessionOnClose!();
    return { kind: 'success' };
  });
  const onAuthSuccess = vi.fn();
  const onBeforeAuthRedirect = vi.fn();
  const listener = vi.fn();
  window.addEventListener('motion:account-changed', listener);
  try {
    render(true, { preferPopup: true, autoSendDraft: true, onAuthSuccess, onBeforeAuthRedirect });
    await clickSignIn();
    expect(openAuthPopup).toHaveBeenCalledWith(expect.stringContaining('popup=1'), expect.any(Object));
    expect(syncHostedAccountAfterSignIn).not.toHaveBeenCalled();
    expect(onAuthSuccess).not.toHaveBeenCalled();
    await act(async () => { finishProbe(probeSignedIn ? { state: 'signed-in' } : null); });
    expect(syncHostedAccountAfterSignIn).toHaveBeenCalledTimes(probeSignedIn ? 0 : 1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(onAuthSuccess).toHaveBeenCalledTimes(1);
    expect(onBeforeAuthRedirect).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('motion:account-changed', listener);
  }
});

it('persists caller state only when a blocked popup falls back to full-page sign-in', async () => {
  openAuthPopup.mockResolvedValue({ kind: 'blocked' });
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const onBeforeAuthRedirect = vi.fn();
  render(true, { preferPopup: true, onBeforeAuthRedirect });
  expect(onBeforeAuthRedirect).not.toHaveBeenCalled();
  await clickSignIn();
  expect(onBeforeAuthRedirect).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledTimes(1);
});

it('commits the shared loading surface before a normal sign-in redirect and restores the gate on browser Back', async () => {
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {
    expect(host.querySelector('.motion-loading[role="status"]')).not.toBeNull();
    expect(host.querySelector('.om-epm-cta')).toBeNull();
  });
  const persist = vi.fn();
  render(true, { onBeforeAuthRedirect: persist });
  await clickSignIn();
  expect(openAuthPopup).not.toHaveBeenCalled();
  expect(persist).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
  expect(host.querySelector('.motion-loading')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.om-epm-cta')?.disabled).toBe(false);
});

it('keeps the saved draft when Escape cancels a pending full-page navigation', async () => {
  vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const persist = vi.fn();
  const onClose = vi.fn();
  render(true, { onBeforeAuthRedirect: persist, onClose });
  await clickSignIn();
  expect(persist).toHaveBeenCalledTimes(1);
  act(() => host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })));
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelector('.motion-loading')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.om-epm-cta')?.disabled).toBe(false);
});

it('restores the sign-in gate when the browser rejects a document navigation', async () => {
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => { throw new Error('Navigation rejected'); });
  const persist = vi.fn();
  const onClose = vi.fn();
  render(true, { onBeforeAuthRedirect: persist, onClose });
  await clickSignIn();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelector('.motion-loading')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.om-epm-cta')?.disabled).toBe(false);
  expect(document.body.textContent).toContain('Sign-in failed. Please try again or choose another sign-in method.');
});

it('allows retry after disconnect and ignores the abandoned popup timeout', async () => {
  let finishPopup!: (outcome: { kind: 'timeout' }) => void;
  openAuthPopup.mockImplementation((_url, options) => new Promise(resolve => {
    finishPopup = resolve;
    options?.onPopupDisconnected?.();
  }));
  const onAuthSuccess = vi.fn();
  render(true, { preferPopup: true, onAuthSuccess });
  await clickSignIn();
  expect(host.querySelector<HTMLButtonElement>('.om-epm-cta')!.disabled).toBe(false);
  await act(async () => { finishPopup({ kind: 'timeout' }); });
  expect(document.body.textContent).not.toContain('Sign-in failed. Please try again or choose another sign-in method.');
  expect(onAuthSuccess).not.toHaveBeenCalled();
});

it('announces a late verified session after unmount without replaying the cancelled prompt', async () => {
  let finishProbe!: (value: unknown) => void;
  let verify!: Promise<boolean>;
  probeHostedAccountAfterSignIn.mockImplementation(() => new Promise(resolve => { finishProbe = resolve; }));
  openAuthPopup.mockImplementation((_url, options) => new Promise(resolve => {
    verify = options!.verifySessionOnClose!();
    options?.signal?.addEventListener('abort', () => resolve({ kind: 'closed' }), { once: true });
  }));
  const onAuthSuccess = vi.fn();
  const listener = vi.fn();
  window.addEventListener('motion:account-changed', listener);
  try {
    render(true, { preferPopup: true, onAuthSuccess });
    await clickSignIn();
    const signal = openAuthPopup.mock.calls[0]![1]!.signal!;
    act(() => root.render(null));
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finishProbe({ state: 'signed-in' });
      expect(await verify).toBe(true);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(onAuthSuccess).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('motion:account-changed', listener);
  }
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(navigator, 'connection');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('ships a WebP first frame for every clip and prioritizes the leading card', () => {
  render();
  expect(host.querySelector('video')).toBeNull();
  const previews = [...host.querySelectorAll<HTMLImageElement>('[data-promo-slot] img')];
  const posters = new Set(previews.map(image => image.getAttribute('src')!));
  expect(previews).toHaveLength(20);
  expect(posters.size).toBe(14);
  for (const poster of posters) {
    const file = readFileSync(resolve(import.meta.dirname, `../../public${poster}`));
    expect(file.toString('ascii', 8, 12)).toBe('WEBP');
  }
  expect(host.querySelector('.om-epm-card img')?.getAttribute('fetchpriority')).toBe('high');
  for (const image of host.querySelectorAll('.om-epm-side img')) {
    expect(image.getAttribute('loading')).toBe('lazy');
    expect(image.getAttribute('fetchpriority')).toBe('low');
  }
});

it('waits for the visible poster to decode and paint, then releases video on exit and close', async () => {
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
  render();
  intersect('hadal-play.mp4', true);
  expect(HTMLImageElement.prototype.decode).not.toHaveBeenCalled();
  const image = host.querySelector('[data-promo-slot="hadal-play.mp4"] img')!;
  act(() => image.dispatchEvent(new Event('load')));
  act(() => vi.advanceTimersToNextFrame());
  expect(host.querySelector('video')).toBeNull();
  await act(async () => finishDecode());
  act(() => vi.advanceTimersToNextFrame());
  expect(host.querySelector('video')).toBeNull();
  act(() => vi.advanceTimersToNextFrame());
  const first = host.querySelector('video')!;
  expect(host.querySelectorAll('video')).toHaveLength(1);
  expect(first.src).toMatch(/epm-hadal-play\.mp4$/);
  expect(first.getAttribute('poster')).toMatch(/epm-hadal-play-poster\.webp$/);
  expect(first.autoplay && first.muted && first.loop && first.hasAttribute('playsinline')).toBe(true);
  intersect('hadal-play.mp4', false);
  expect(first.hasAttribute('src')).toBe(false);
  intersect('hadal-play.mp4', true);
  const resumed = host.querySelector('video')!;
  render(false);
  expect(host.querySelector('dialog')).toBeNull();
  expect(resumed.hasAttribute('src')).toBe(false);
});

it('keeps posters for reduced motion, Save-Data, and background tabs', async () => {
  motion.matches = true;
  render();
  intersect('left-0', true);
  intersect('left-4', true);
  await act(async () => finishDecode());
  expect(HTMLImageElement.prototype.decode).not.toHaveBeenCalled();
  connection.saveData = true;
  motion.matches = false;
  act(() => motion.dispatchEvent(new Event('change')));
  expect(HTMLImageElement.prototype.decode).not.toHaveBeenCalled();
  connection.saveData = false;
  await act(async () => { connection.dispatchEvent(new Event('change')); });
  act(() => vi.advanceTimersToNextFrame());
  act(() => vi.advanceTimersToNextFrame());
  expect(host.querySelectorAll('video')).toHaveLength(1);
  expect(host.querySelector('[data-promo-slot="left-4"] img')).toBeTruthy();
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(host.querySelector('video')).toBeNull();
  visible.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(host.querySelectorAll('video')).toHaveLength(1);
});

it('keeps animations compositor-only and avoids full-layer CSS blur in EntitlementPromoModal.css', () => {
  const css = readFileSync(resolve(import.meta.dirname, './EntitlementPromoModal.css'), 'utf8');
  expect(css).not.toMatch(/filter\s*:\s*blur\(/i);
  const waveKeyframes = css.match(/@keyframes\s+omEpmWv\s*\{[\s\S]*?\}\s*\}/)?.[0]
    ?? css.match(/@keyframes\s+omEpmWv\s*\{[^\n]+\}/)?.[0]
    ?? '';
  expect(waveKeyframes).toContain('scaleY(');
  expect(waveKeyframes).not.toMatch(/\bheight\s*:/);
  expect(css).toMatch(/@keyframes\s+omEpmKb\s*\{[\s\S]*?from\s*\{/);
  expect(css).toContain(':not(.om-epm-kb)');
});

it('uses slot-matched thumbnails for the gift fan and avoids lazy loading on visible main cards', () => {
  render();
  const fanImages = [...host.querySelectorAll<HTMLImageElement>('.om-epm-fan img')];
  expect(fanImages.map(img => img.getAttribute('src'))).toEqual([
    '/editor-assets/epm-graphic-1-thumb.webp',
    '/editor-assets/epm-card-media.webp',
    '/editor-assets/epm-strip-image-thumb.webp',
  ]);
  for (const img of fanImages) {
    expect(img.getAttribute('width')).toBe('58');
    expect(img.getAttribute('height')).toBe('72');
    expect(img.getAttribute('decoding')).toBe('async');
  }
  for (const img of host.querySelectorAll<HTMLImageElement>('.om-epm-main img')) {
    expect(img.getAttribute('loading')).not.toBe('lazy');
  }
});

it('preserves active side-rail slot ownership and staggers secondary waves via timers without rAF bursts', async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  render();

  // Duplicate side-rail slot left-4 starts active first; when left-0 enters later, left-4 retains playback ownership.
  intersect('left-4', true);
  await act(async () => finishDecode());
  act(() => vi.advanceTimersToNextFrame());
  act(() => vi.advanceTimersToNextFrame());
  expect(host.querySelector('[data-promo-slot="left-4"] video')).not.toBeNull();
  expect(host.querySelector('[data-promo-slot="left-0"] video')).toBeNull();

  intersect('left-0', true);
  expect(host.querySelector('[data-promo-slot="left-4"] video')).not.toBeNull();
  expect(host.querySelector('[data-promo-slot="left-0"] video')).toBeNull();

  // Leading high-tier clip attaches after 2 rAFs, while secondary high-tier clip waits for its timer wave.
  intersect('hadal-play.mp4', true);
  intersect('top1-figma.mp4', true);
  await act(async () => finishDecode());
  act(() => vi.advanceTimersToNextFrame());
  act(() => vi.advanceTimersToNextFrame());
  expect(host.querySelector('[data-promo-slot="hadal-play.mp4"] video')).not.toBeNull();
  expect(host.querySelector('[data-promo-slot="top1-figma.mp4"] video')).toBeNull();
  act(() => vi.advanceTimersByTime(310));
  expect(host.querySelector('[data-promo-slot="top1-figma.mp4"] video')).not.toBeNull();
});

it('routes cloud mode="upgrade" CTA through /auth/upgrade-handoff with attribution, same-tab fallback, and iframe guard', async () => {
  const originalUrl = window.location.href;
  const originalParent = Object.getOwnPropertyDescriptor(window, 'parent');
  const entryId = '11111111-2222-4333-8444-555555555555';
  const attribution = { studioId: 'game', modality: 'image' as const, gameId: 'gold-miner', templateId: 'tpl-1' };
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const openSpy = vi.spyOn(window, 'open');
  try {
    window.history.replaceState(null, '', '/explore');
    setCachedCloudDisklessMode(true);
    setHostedSubscriptionAccount(null);

    // 1) Normal cloud upgrade opens /auth/upgrade-handoff in a new tab with full attribution & requireAuth=1.
    const openedTab = { opener: window as Window | null };
    openSpy.mockReturnValueOnce(openedTab as unknown as Window);
    const onClose = vi.fn();
    render(true, { mode: 'upgrade', hookId: 'studio_free_gate', entryId, attribution, onClose });
    await clickSignIn();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[1]).toBe('_blank');
    expect(openedTab.opener).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    const handoff = new URL(String(openSpy.mock.calls[0]?.[0]));
    expect(handoff.pathname).toBe('/auth/upgrade-handoff');
    expect(handoff.searchParams.get('requireAuth')).toBe('1');
    expect(handoff.searchParams.get('targetPath')).toBe('/dashboard');
    expect(handoff.searchParams.get('billing')).toBe('plan');
    expect(handoff.searchParams.get('od_origin')).toBe(currentProductId());
    expect(handoff.searchParams.get('od_entry_source')).toBe('studio_free_gate');
    expect(handoff.searchParams.get('od_entry_id')).toBe(attributedEntryId(entryId));
    expect(handoff.searchParams.get('od_placement_id')).toBe('gui__studio__game__image__tpl_tpl-1');
    expect(handoff.searchParams.get('game_id')).toBe('gold-miner');
    expect(handoff.searchParams.get('template_id')).toBe('tpl-1');
    expect(handoff.searchParams.get('studioReturnPage')).toBe('/explore');

    // 2) Popup blocked in top-level browser tab falls back to same-tab location.assign with the handoff URL.
    openSpy.mockClear().mockReturnValueOnce(null);
    assign.mockClear();
    onClose.mockClear();
    await clickSignIn();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(1);
    const fallbackUrl = new URL(String(assign.mock.calls[0]?.[0]));
    expect(fallbackUrl.pathname).toBe('/auth/upgrade-handoff');
    expect(fallbackUrl.searchParams.get('requireAuth')).toBe('1');
    expect(fallbackUrl.searchParams.get('od_entry_id')).toBe(attributedEntryId(entryId));
    expect(onClose).toHaveBeenCalledTimes(1);

    // 3) Popup blocked inside an embedded iframe never navigates the iframe via location.assign.
    Object.defineProperty(window, 'parent', { value: {} as Window, configurable: true });
    openSpy.mockClear().mockReturnValueOnce(null);
    assign.mockClear();
    onClose.mockClear();
    await clickSignIn();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    if (originalParent) Object.defineProperty(window, 'parent', originalParent);
    else Reflect.deleteProperty(window, 'parent');
    setHostedSubscriptionAccount(null);
    setCachedCloudDisklessMode(null);
    window.history.replaceState(null, '', originalUrl);
  }
});

it.each(authPrefixes)('only prefixes the blocked upgrade handoff and leaves public Pricing intact with auth prefix "%s"', async prefix => {
  mountAuthPrefix(prefix);
  registerStudioRoutes(isSpaRoutePath);
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    for (const cloud of [true, false]) {
      setCachedCloudDisklessMode(cloud);
      render(true, { mode: 'upgrade', hookId: 'studio_free_gate' });
      await clickSignIn();
      const target = new URL(String(open.mock.calls.at(-1)![0]));
      expect(target.pathname).toBe(cloud ? '/auth/upgrade-handoff' : '/pricing/');
      expect(assign).toHaveBeenCalledExactlyOnceWith(cloud ? target.origin + prefix + target.pathname + target.search : target.href);
      assign.mockClear();
    }
  } finally {
    setCachedCloudDisklessMode(null);
  }
});
