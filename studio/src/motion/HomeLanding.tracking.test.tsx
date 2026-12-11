// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';

const sent: { event: string; properties: Record<string, unknown> }[] = [];
vi.mock('./tracking', () => ({ trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => { sent.push({ event, properties }); return 'queued'; }) }));

const { HomeLanding } = await import('./HomeLanding');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** A stand-in IntersectionObserver the test drives by hand: `show(card)` reports that card as half visible. */
class FakeObserver {
  static all: FakeObserver[] = [];
  observed = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) { FakeObserver.all.push(this); }
  observe(target: Element) { this.observed.add(target); }
  unobserve(target: Element) { this.observed.delete(target); }
  disconnect() { this.observed.clear(); }
  takeRecords() { return []; }
  static show(target: Element, intersectionRatio = 0.6) {
    for (const observer of FakeObserver.all) {
      if (!observer.observed.has(target)) continue;
      observer.callback([{ target, isIntersecting: intersectionRatio > 0, intersectionRatio } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    }
  }
}

let container: HTMLDivElement;
let root: Root;
beforeAll(async () => { await (await import('./reporting')).loadReportingTransport(); });
beforeEach(() => {
  sent.length = 0;
  FakeObserver.all = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

function render(active: boolean, onOpenModelHub = vi.fn()) {
  act(() => root.render(
    <I18nProvider initialLocale="en">
      <HomeLanding showCampaignHero={false} active={active} onOpenModelHub={onOpenModelHub} onOpenAgent={vi.fn()} onOpenModel={vi.fn()} />
    </I18nProvider>,
  ));
  return onOpenModelHub;
}
const card = (hubId: string) => container.querySelector<HTMLElement>(`[data-hub="${hubId}"]`)!;

it('reports each model card once when it comes into view, and joins its click by the same entry_id', async () => {
  const onOpenModelHub = render(true);
  expect(card('happywan')).toBeTruthy();
  vi.useFakeTimers();
  // A sliver at the rail's edge is not a view.
  act(() => FakeObserver.show(card('happywan'), 0.1));
  act(() => { vi.advanceTimersByTime(2000); });
  expect(sent.filter(row => row.event === 'surface_view')).toEqual([]);
  // Half visible but scrolled past within a second is not a view either.
  act(() => FakeObserver.show(card('happywan')));
  act(() => { vi.advanceTimersByTime(500); });
  act(() => FakeObserver.show(card('happywan'), 0));
  act(() => { vi.advanceTimersByTime(2000); });
  expect(sent.filter(row => row.event === 'surface_view')).toEqual([]);
  // Half visible for a second: one view, even if the observer reports it again.
  act(() => FakeObserver.show(card('happywan')));
  act(() => FakeObserver.show(card('happywan')));
  act(() => { vi.advanceTimersByTime(1000); });
  vi.useRealTimers();
  await flush();
  const views = sent.filter(row => row.event === 'surface_view');
  expect(views).toEqual([{ event: 'surface_view', properties: { page_name: 'explore', area: 'explore_featured', element: 'card', hub_id: 'happywan', entry_id: expect.any(String) } }]);

  act(() => (card('happywan').querySelector<HTMLElement>('button, a, [role="button"]') ?? card('happywan')).click());
  await flush();
  const click = sent.find(row => row.event === 'ui_click');
  expect(click?.properties).toMatchObject({ page_name: 'explore', area: 'explore_featured', element: 'open_studio', hub_id: 'happywan', nav_target: 'model-hub',
    entry_id: views[0].properties.entry_id });
  expect(onOpenModelHub).toHaveBeenCalledWith('happywan');
  for (const row of sent) expect(validProperties(studioEvents, row.event, row.properties), `${row.event} ${JSON.stringify(row.properties)}`).toBe(true);
});

it('reports nothing while Explore is hidden', async () => {
  vi.useFakeTimers();
  render(false);
  act(() => FakeObserver.show(card('happywan')));
  act(() => { vi.advanceTimersByTime(2000); });
  vi.useRealTimers();
  await flush();
  expect(sent.filter(row => row.event === 'surface_view')).toEqual([]);
});
