// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { mergeAttributedPlacementHref } from './globalPlacementsClient';
import { PlacementShadowHtml } from './PlacementShadowHtml';
import { initializeTracking, resetMotionTrackingForTests, setMotionTrackingEnabled } from './tracking';
import { isTrackingV2OptedOut } from './trackingV2';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const ids = { gclid: 'g', gbraid: 'b', wbraid: 'w', twclid: 't', fbclid: 'f' };
const search = '?utm_source=studio&' + new URLSearchParams(ids);
const destination = 'https://partner.example.org/blog';
const link = () => mergeAttributedPlacementHref(destination, { currentUrl: window.location.origin + search });

afterEach(() => {
  resetMotionTrackingForTests();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

it('restores an explicit local opt-out after reload and allows a subsequent opt-in', async () => {
  setMotionTrackingEnabled(false);
  expect(isTrackingV2OptedOut()).toBe(true);
  resetMotionTrackingForTests();
  expect(isTrackingV2OptedOut()).toBe(false);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: false, userOptedOut: true })));
  await initializeTracking();
  expect(isTrackingV2OptedOut()).toBe(true);
  expect(link()).toBe(destination + '?utm_source=studio');
  setMotionTrackingEnabled(true);
  expect(link()).toBe(destination + search);
});

it.each([
  { enabled: false },
  { enabled: false, locked: true, reason: 'environment', protocol: 'v2' },
  { enabled: false, locked: true, reason: 'cloud', protocol: 'v2' },
  { enabled: true },
])('preserves placement links without a saved opt-out for %j', async config => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(config)));
  await initializeTracking();
  expect(isTrackingV2OptedOut()).toBe(false);
  expect(link()).toBe(destination + search);
});

it.each(['click', 'auxclick'])('rechecks a link rendered before startup preferences arrive on %s', async type => {
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  window.history.replaceState({}, '', '/explore' + search);
  const pending = initializeTracking();
  const host = document.createElement('div');
  const root = createRoot(host);
  const onLinkClick = vi.fn((_: unknown, event: MouseEvent) => event.preventDefault());
  try {
    act(() => root.render(<PlacementShadowHtml html='<a href="/pricing">Go</a>' onLinkClick={onLinkClick} />));
    const anchor = host.firstElementChild!.shadowRoot!.querySelector('a')!;
    expect(anchor.href).toBe(window.location.origin + '/pricing' + search);
    finish(Response.json({ enabled: false, userOptedOut: true }));
    await pending;
    anchor.dispatchEvent(new MouseEvent(type, { cancelable: true, button: type === 'click' ? 0 : 1 }));
    const expected = window.location.origin + '/pricing?utm_source=studio';
    expect(anchor.href).toBe(expected);
    expect(onLinkClick).toHaveBeenCalledWith(expect.objectContaining({ href: expected }), expect.anything());
  } finally {
    act(() => root.unmount());
  }
});
