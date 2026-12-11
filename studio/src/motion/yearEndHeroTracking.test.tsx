// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
// The real game runs a canvas loop and only offers Remix after a round ends; a stub exposes the same callbacks.
vi.mock('./ArcadeNeonChompGame', () => ({
  ArcadeNeonChompGame: ({ onRemixGame, onExit }: { onRemixGame: () => void; onExit: () => void }) => (
    <div data-test-chomp="true">
      <button type="button" data-test-chomp-remix="true" onClick={onRemixGame}>Build my own</button>
      <button type="button" data-test-chomp-exit="true" onClick={onExit}>ESC</button>
    </div>
  ),
}));

import { ExploreBlackFridaySpotlight } from './ExploreBlackFridaySpotlight';
import { ExploreYearEndArcadeHero } from './ExploreYearEndArcadeHero';
import { trackMotion } from './tracking';
import { studioEvents } from '../../../tracking/events.ts';
import { validProperties } from '../../../tracking/core.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Load the lazy report transport up front so every report lands before the assertions that follow it.
beforeAll(async () => { await (await import('./reporting')).loadReportingTransport(); });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.mocked(trackMotion).mockClear();
  window.sessionStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Reports load their transport lazily; let the dynamic import settle before reading calls. */
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); });
const calls = () => vi.mocked(trackMotion).mock.calls.map(([event, props]) => ({ event, ...(props as Record<string, unknown>) }));
const byElement = (element: string) => calls().filter(call => call.element === element);

function renderHero(onStartGame = vi.fn(), onOpenGameStudio = vi.fn()) {
  act(() => root.render(
    <I18nProvider initialLocale="en">
      <ExploreYearEndArcadeHero active onMarkCheckoutReturn={vi.fn()} onStartGame={onStartGame} onOpenGameStudio={onOpenGameStudio} />
    </I18nProvider>,
  ));
  const hero = container.querySelector<HTMLElement>('[data-arcade-hero="yearend-purple"]')!;
  return { hero, onStartGame, onOpenGameStudio };
}

function submitPrompt(hero: HTMLElement, value: string) {
  const input = hero.querySelector<HTMLInputElement>('input[type="text"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { hero.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

it('reports each hero interaction once with the campaign entry, and every report passes the v1 registry', async () => {
  const { hero, onStartGame, onOpenGameStudio } = renderHero();
  await flush();
  const entryId = calls().find(call => call.event === 'surface_view')?.entry_id;
  expect(entryId).toEqual(expect.any(String));

  // CRT click: the first one only reveals the screen, later ones switch the perk channel.
  const crt = hero.querySelector<HTMLElement>('[role="button"][tabindex="0"]')!;
  act(() => crt.click());
  act(() => crt.click());
  await flush();
  const switches = byElement('section_select');
  expect(switches.length).toBeGreaterThanOrEqual(1);
  expect(switches.at(-1)).toMatchObject({ event: 'ui_click', page_name: 'explore', area: 'campaign_banner', hook_id: 'explore_bf_hero', campaign_id: 'year_end_2026', entry_id: entryId, interaction_method: 'pointer' });
  expect(switches.at(-1)!.slide_id).toMatch(/^(year-end-60|nano-banana-happywan|play-remix-studio|plans-from-7)$/);
  // Positions are 1-based like the v2 dictionary: the channel after the switch, never 0.
  for (const call of switches) expect(call.position).toBeGreaterThanOrEqual(1);

  // Empty submit opens the starter ideas: one view, even when submitted twice.
  submitPrompt(hero, '  ');
  submitPrompt(hero, '');
  await flush();
  expect(calls().filter(call => call.event === 'surface_view' && call.element === 'prompt')).toHaveLength(1);

  act(() => hero.querySelector<HTMLElement>('[data-hero-idea="neon-racer"]')!.click());
  await flush();
  expect(byElement('try_prompt')).toEqual([expect.objectContaining({ slide_id: 'neon-racer', position: 2, entry_id: entryId })]);
  expect(onStartGame).toHaveBeenCalledTimes(1);

  submitPrompt(hero, '');
  act(() => hero.querySelector<HTMLElement>('[data-hero-idea="surprise"]')!.click());
  submitPrompt(hero, '');
  act(() => hero.querySelector<HTMLElement>('[data-hero-ideas-studio]')!.click());
  await flush();
  expect(byElement('surprise_me')).toHaveLength(1);
  expect(byElement('nav_item')).toHaveLength(1);
  expect(onOpenGameStudio).toHaveBeenCalledTimes(1);

  // A typed prompt is reported without its text.
  submitPrompt(hero, 'my secret game idea');
  await flush();
  expect(byElement('create')).toHaveLength(1);
  expect(JSON.stringify(calls())).not.toContain('secret');

  for (const call of calls()) {
    const { event, ...props } = call;
    expect(validProperties(studioEvents, event, props), `${event} ${String(props.element)}`).toBe(true);
  }
});

it('reports the Year-End hero, including its existing exposure, and its Pricing link under year_end_2026', async () => {
  const { hero } = renderHero();
  const crt = hero.querySelector<HTMLElement>('[role="button"][tabindex="0"]')!;
  act(() => crt.click());
  act(() => crt.click());
  submitPrompt(hero, '');
  await flush();
  // The claim_offer report waits for the async upgrade routing; it is covered by the browser run instead.
  expect(calls().find(call => call.event === 'surface_view' && call.element === 'banner')).toMatchObject({ campaign_id: 'year_end_2026', hook_id: 'explore_bf_hero' });
  expect(calls().length).toBeGreaterThan(2);
  expect(calls().every(call => call.campaign_id === 'year_end_2026')).toBe(true);
  // The Pricing link carries the same campaign as the reports.
  const start = hero.querySelector<HTMLAnchorElement>('a[title]')!;
  expect(new URL(start.href).searchParams.get('od_campaign_id')).toBe('year_end_2026');
});

it('reports the Neon Chomp easter egg opening once, its exit and its remix', async () => {
  const { hero, onStartGame } = renderHero();
  const crt = hero.querySelector<HTMLElement>('[role="button"][tabindex="0"]')!;
  act(() => crt.click());
  await flush();

  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); });
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); });
  await flush();
  expect(byElement('play')).toEqual([expect.objectContaining({ slide_id: 'neon-chomp', interaction_method: 'keyboard', area: 'campaign_banner' })]);

  // Enter on a control inside the game screen belongs to that control, not to the CRT channel switch.
  const switchesBefore = byElement('section_select').length;
  act(() => { hero.querySelector<HTMLButtonElement>('[data-test-chomp-remix]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await flush();
  expect(byElement('section_select')).toHaveLength(switchesBefore);
  // Enter on the CRT itself while the game is open restarts the game, not the channel.
  act(() => { crt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await flush();
  expect(byElement('section_select')).toHaveLength(switchesBefore);

  act(() => hero.querySelector<HTMLButtonElement>('[data-test-chomp-remix]')!.click());
  await flush();
  expect(byElement('remix')).toHaveLength(1);
  expect(onStartGame).toHaveBeenCalledTimes(1);

  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); });
  await flush();
  expect(byElement('play')).toHaveLength(2);
  act(() => hero.querySelector<HTMLButtonElement>('[data-test-chomp-exit]')!.click());
  await flush();
  expect(byElement('dismiss')).toEqual([expect.objectContaining({ slide_id: 'neon-chomp' })]);
});

it('reports Enter or Space on the joystick hotspot as a keyboard start', async () => {
  const { hero } = renderHero();
  const joystick = hero.querySelector<HTMLButtonElement>('[data-arcade-easter-joystick]')!;
  // Enter and Space on a button fire a click with detail 0.
  act(() => { joystick.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); });
  await flush();
  expect(byElement('play')).toEqual([expect.objectContaining({ slide_id: 'neon-chomp', interaction_method: 'keyboard', campaign_id: 'year_end_2026' })]);
  for (const call of byElement('play')) {
    const { event, ...props } = call;
    expect(validProperties(studioEvents, event, props)).toBe(true);
  }
});

it('reports the Hot Games rail view once and leaves arrow browsing unreported', async () => {
  // happy-dom never intersects; report the rail as fully visible on observe, twice, to prove the view is sent once.
  class VisibleObserver {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      const entry = { isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry;
      this.callback([entry], this as unknown as IntersectionObserver);
      this.callback([entry], this as unknown as IntersectionObserver);
    }
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
  }
  vi.stubGlobal('IntersectionObserver', VisibleObserver);
  act(() => root.render(
    <I18nProvider initialLocale="en">
      <ExploreBlackFridaySpotlight active onOpenGame={vi.fn()} />
    </I18nProvider>,
  ));
  await flush();
  const views = calls().filter(call => call.event === 'surface_view' && call.area === 'explore_spotlight');
  expect(views).toEqual([expect.objectContaining({ page_name: 'explore', element: 'banner' })]);

  // Arrow browsing is a high-frequency micro interaction and is not reported; opening a card keeps its existing report.
  act(() => container.querySelector<HTMLButtonElement>('.om-editorial-rail-nav-next')!.click());
  await flush();
  expect(calls().filter(call => call.event === 'ui_click')).toHaveLength(0);
  for (const call of calls()) {
    const { event, ...props } = call;
    expect(validProperties(studioEvents, event, props)).toBe(true);
  }
});

it('reports each perk channel once while it is on screen, after the screen is revealed', async () => {
  // The hero reports channels only once its own visibility observer has seen it in view.
  const observers: { callback: IntersectionObserverCallback; target?: Element }[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    record: { callback: IntersectionObserverCallback; target?: Element };
    constructor(callback: IntersectionObserverCallback) { this.record = { callback }; observers.push(this.record); }
    observe(target: Element) { this.record.target = target; }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  });
  const seeHero = (isIntersecting: boolean) => act(() => {
    for (const { callback, target } of observers) if (target) callback([{ target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
  });
  const { hero } = renderHero();
  const crt = hero.querySelector<HTMLElement>('[role="button"][tabindex="0"]')!;
  act(() => crt.click());
  await flush();
  // Revealed but not yet confirmed in view (e.g. a restored scroll position below the hero): nothing yet.
  expect(calls().filter(call => call.element === 'slide')).toEqual([]);
  seeHero(true);
  await flush();
  const entryId = calls().find(call => call.event === 'surface_view')?.entry_id;
  for (let i = 0; i < 6; i++) act(() => crt.click());
  await flush();
  const slides = calls().filter(call => call.event === 'surface_view' && call.element === 'slide');
  expect(slides.length).toBeGreaterThanOrEqual(1);
  // Coming back to a channel does not report it again.
  expect(new Set(slides.map(call => call.slide_id)).size).toBe(slides.length);
  for (const call of slides) {
    expect(call).toMatchObject({ page_name: 'explore', area: 'campaign_banner', hook_id: 'explore_bf_hero', campaign_id: 'year_end_2026', entry_id: entryId });
    expect(call.slide_id).toMatch(/^(year-end-60|nano-banana-happywan|play-remix-studio|plans-from-7)$/);
    expect(call.position).toBeGreaterThanOrEqual(1);
    const { event, ...props } = call;
    expect(validProperties(studioEvents, event, props)).toBe(true);
  }
});

it('shows the bottom-floating prompt dock after the hero prompt scrolls out, syncs drafts, submits, and dismisses for the session', async () => {
  vi.useFakeTimers();
  let emitIntersection: ((entry: Partial<IntersectionObserverEntry>) => void) | null = null;
  class ControllableObserver {
    private target: Element | null = null;
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.target = target;
      emitIntersection = (partial) => {
        if (!this.target) return;
        const entry = {
          isIntersecting: false,
          boundingClientRect: { bottom: -40 } as DOMRectReadOnly,
          rootBounds: { top: 0, height: 800 } as DOMRectReadOnly,
          target: this.target,
          ...partial,
        } as IntersectionObserverEntry;
        this.callback([entry], this as unknown as IntersectionObserver);
      };
    }
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
  }
  vi.stubGlobal('IntersectionObserver', ControllableObserver);

  const { hero, onStartGame } = renderHero();
  // Advance past the hero UI reveal timer so the floating dock is eligible to appear.
  act(() => { vi.advanceTimersByTime(1700); });
  const dock = () => container.querySelector<HTMLElement>('[data-explore-floating-prompt="true"]')!;
  expect(dock().dataset.visible).toBe('false');

  // Typing in the hero input shares the draft with the floating dock once scrolled out.
  const heroInput = hero.querySelector<HTMLInputElement>('input[type="text"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(heroInput, 'cyber racer');
    heroInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { emitIntersection!({ isIntersecting: false, boundingClientRect: { bottom: -24 } as DOMRectReadOnly }); });
  expect(dock().dataset.visible).toBe('true');

  const dockInput = dock().querySelector<HTMLInputElement>('input[type="text"]')!;
  expect(dockInput.value).toBe('cyber racer');

  // Submitting from the floating dock sends the shared draft to Game Studio and clears both inputs.
  act(() => { dock().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(onStartGame).toHaveBeenCalledWith('cyber racer');
  expect(dockInput.value).toBe('');
  expect(heroInput.value).toBe('');

  // Empty submit on the floating dock opens starter ideas above the pill.
  act(() => { dock().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(dock().querySelector('[data-floating-ideas-popover="true"]')).not.toBeNull();
  act(() => { dock().querySelector<HTMLButtonElement>('[data-floating-idea="pixel-platformer"]')!.click(); });
  expect(onStartGame).toHaveBeenCalledTimes(2);
  expect(dock().querySelector('[data-floating-ideas-popover="true"]')).toBeNull();

  // Scrolling back to the hero while focused inside the dock transfers focus to the hero input even if setting `inert`
  // synchronously blurs the dock input before React's passive effect runs (as real browsers do).
  act(() => { dockInput.focus(); });
  expect(document.activeElement).toBe(dockInput);
  const origSetAttribute = dock().setAttribute.bind(dock());
  const setAttrSpy = vi.spyOn(dock(), 'setAttribute').mockImplementation((name, value) => {
    origSetAttribute(name, value);
    if (name === 'inert' && document.activeElement === dockInput) {
      dockInput.blur();
    }
  });
  act(() => { emitIntersection!({ isIntersecting: true, boundingClientRect: { bottom: 320 } as DOMRectReadOnly }); });
  setAttrSpy.mockRestore();
  expect(dock().dataset.visible).toBe('false');
  expect(dock().hasAttribute('inert')).toBe(true);
  expect(document.activeElement).toBe(heroInput);

  // Scroll back out and verify dismiss blurs focus out of the hidden dock and persists session dismissal.
  act(() => { emitIntersection!({ isIntersecting: false, boundingClientRect: { bottom: -24 } as DOMRectReadOnly }); });
  const dismissBtn = dock().querySelector<HTMLButtonElement>('[data-floating-prompt-dismiss="true"]')!;
  act(() => { dismissBtn.focus(); dismissBtn.click(); });
  expect(dock().dataset.visible).toBe('false');
  expect(dock().hasAttribute('inert')).toBe(true);
  expect(dock().contains(document.activeElement)).toBe(false);
  expect(window.sessionStorage.getItem('opengame.explore.floating-prompt.dismissed')).toBe('1');

  vi.useRealTimers();
  await flush();
  expect(byElement('dismiss')).toEqual([expect.objectContaining({ slide_id: 'floating-prompt', campaign_id: 'year_end_2026' })]);
  for (const call of calls()) {
    const { event, ...props } = call;
    expect(validProperties(studioEvents, event, props), `${event} ${String(props.element)}`).toBe(true);
  }
});
