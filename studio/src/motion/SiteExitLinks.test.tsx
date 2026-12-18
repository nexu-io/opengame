// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, type Locale } from '../i18n/I18n';
import * as platformHost from '../utils/platformHost';
import { trackPendingDraft } from '../utils/motionLane';
import { Menu } from '../components/ui/Menu';
import { SiteExitLinks, SiteExitMenuItems } from './SiteExitLinks';
import { registerSiteLeaveBusy } from './siteLeaveBusy';
import { registerSiteLeaveFlush, siteExitVisibility, siteNavigation, SITE_LEAVE_FLUSH_TIMEOUT_MS } from './siteExit';
import * as trackingV2 from './trackingV2';


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let assign: ReturnType<typeof vi.fn>;

function render(node: React.ReactNode, locale: Locale = 'en') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>); });
  return container;
}

function setSiteOrigin(content: string | null) {
  document.head.querySelector('meta[name="opendesign-site-origin"]')?.remove();
  if (content === null) return;
  const meta = document.createElement('meta');
  meta.name = 'opendesign-site-origin';
  meta.content = content;
  document.head.appendChild(meta);
}

function link(el: HTMLElement, target: 'website' | 'download') {
  return el.querySelector<HTMLAnchorElement>(`a[data-site-exit="${target}"]`);
}

function setUrl(path: string) {
  window.history.replaceState(null, '', path);
}

beforeEach(() => {
  setUrl('/explore');
  assign = vi.fn();
  vi.spyOn(siteNavigation, 'assign').mockImplementation(assign);
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  setSiteOrigin(null);
  document.head.querySelector('meta[data-game-shell]')?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('siteExitVisibility', () => {
  const at = (path: string) => new URL(path, 'https://studio.example.test');
  it('shows both links on ordinary pages in the browser', () => {
    for (const path of ['/', '/explore', '/agent', '/editor/00000000-0000-4000-8000-000000000000']) {
      expect(siteExitVisibility(at(path), false)).toEqual({ website: true, download: true });
    }
  });
  it('hides both links inside embedding hosts', () => {
    expect(siteExitVisibility(at('/editor/a?embed=1'), false)).toEqual({ website: false, download: false });
    expect(siteExitVisibility(at('/agent?hostChrome=1'), false)).toEqual({ website: false, download: false });
  });
  it('keeps the website link but hides the download in the desktop client', () => {
    expect(siteExitVisibility(at('/explore'), true)).toEqual({ website: true, download: false });
  });
  it('leaves shell-mounted Game routes to the platform shell', () => {
    const meta = document.createElement('meta');
    meta.name = 'openmotion-runtime';
    meta.setAttribute('data-game-shell', '1');
    document.head.appendChild(meta);
    expect(siteExitVisibility(at('/game/app'), false)).toEqual({ website: false, download: false });
    expect(siteExitVisibility(at('/explore'), false)).toEqual({ website: true, download: true });
  });
});

describe('SiteExitLinks', () => {
  it('links to the localized website home and download page on the server-declared origin', () => {
    setSiteOrigin('https://site.test.example');
    const el = render(<SiteExitLinks area="header" />, 'zh-CN');
    expect(link(el, 'website')?.getAttribute('href')).toBe('https://site.test.example/zh/');
    expect(link(el, 'website')?.getAttribute('aria-label')).toBe('返回官网');
    expect(link(el, 'website')?.hasAttribute('target')).toBe(false);
    expect(link(el, 'download')?.getAttribute('href')).toBe('https://site.test.example/zh/download/');
    expect(link(el, 'download')?.getAttribute('aria-label')).toBe('下载客户端');
    expect(link(el, 'download')?.getAttribute('target')).toBe('_blank');
    expect(link(el, 'download')?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('falls back to the production website without a usable server origin', () => {
    setSiteOrigin('javascript:alert(1)');
    const el = render(<SiteExitLinks area="header" />, 'en');
    expect(link(el, 'website')?.getAttribute('href')).toBe('https://open-design.ai/');
    expect(link(el, 'download')?.getAttribute('href')).toBe('https://open-design.ai/download/');
    expect(link(el, 'website')?.getAttribute('aria-label')).toBe('Back to website');
    expect(link(el, 'download')?.getAttribute('aria-label')).toBe('Download app');
  });

  it('renders a labeled sidebar row with the same destinations', () => {
    const el = render(<SiteExitLinks area="sidebar" variant="row" />, 'de');
    expect(link(el, 'website')?.textContent).toBe('Zurück zur Website');
    expect(link(el, 'website')?.getAttribute('href')).toBe('https://open-design.ai/de/');
    expect(link(el, 'download')?.textContent).toBe('App herunterladen');
    expect(link(el, 'download')?.getAttribute('href')).toBe('https://open-design.ai/de/download/');
    expect(link(el, 'download')?.getAttribute('target')).toBe('_blank');
  });

  it('renders nothing in embedding hosts', () => {
    setUrl('/editor/a?embed=1');
    expect(render(<SiteExitLinks area="header" />).querySelector('a')).toBeNull();
  });

  it('tracks both exits and lets the download open its new tab natively', () => {
    const track = vi.spyOn(trackingV2, 'trackV2ElementClicked').mockReturnValue('queued');
    const el = render(<SiteExitLinks area="sidebar" />);
    const download = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { link(el, 'download')!.dispatchEvent(download); });
    expect(download.defaultPrevented).toBe(false);
    expect(track).toHaveBeenLastCalledWith(
      expect.objectContaining({ area: 'sidebar', element: 'download_app', nav_target: 'download_page' }),
      expect.anything(),
    );
    act(() => { link(el, 'website')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(track).toHaveBeenLastCalledWith(
      expect.objectContaining({ area: 'sidebar', element: 'open_official_site', nav_target: 'official_site' }),
      expect.anything(),
    );
  });

  it('opens the website in the system browser and hides the download in the desktop client', () => {
    vi.spyOn(platformHost, 'isDesktopApp').mockReturnValue(true);
    const external = vi.spyOn(platformHost, 'openExternalUrl').mockResolvedValue(undefined);
    const el = render(<SiteExitLinks area="header" />);
    expect(link(el, 'download')).toBeNull();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => { link(el, 'website')!.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(external).toHaveBeenCalledWith('https://open-design.ai/');
    expect(assign).not.toHaveBeenCalled();
  });

  it('sends pending saves before leaving for the website in the same tab', async () => {
    const order: string[] = [];
    const release = registerSiteLeaveFlush(async () => { order.push('flush'); });
    assign.mockImplementation(() => order.push('assign'));
    const addListener = vi.spyOn(window, 'addEventListener');
    const el = render(<SiteExitLinks area="header" />);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { link(el, 'website')!.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(order).toEqual(['flush', 'assign']);
    expect(assign).toHaveBeenCalledWith('https://open-design.ai/');
    expect(addListener.mock.calls.some(([type]) => type === 'beforeunload')).toBe(false);
    release();
  });

  it('arms the leave prompt for unsent input, running tasks and failed saves', async () => {
    const el = render(<SiteExitLinks area="header" />);

    const untrack = trackPendingDraft();
    let spy = vi.spyOn(window, 'addEventListener');
    await act(async () => { link(el, 'website')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(spy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true);
    untrack();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    spy.mockRestore();

    const release = registerSiteLeaveFlush(() => Promise.reject(new Error('Working…')));
    spy = vi.spyOn(window, 'addEventListener');
    await act(async () => { link(el, 'website')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(spy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true);
    release();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    spy.mockRestore();
  });

  it('arms the leave prompt while an Agent task is running', async () => {
    const releaseBusy = registerSiteLeaveBusy(() => true);
    const el = render(<SiteExitLinks area="header" />);
    const spy = vi.spyOn(window, 'addEventListener');
    await act(async () => { link(el, 'website')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(spy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true);
    expect(assign).toHaveBeenCalledWith('https://open-design.ai/');
    releaseBusy();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });

  it('still leaves when saving hangs, with the leave prompt armed', async () => {
    vi.useFakeTimers();
    const release = registerSiteLeaveFlush(() => new Promise(() => {}));
    const el = render(<SiteExitLinks area="header" />);
    const spy = vi.spyOn(window, 'addEventListener');
    act(() => { link(el, 'website')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(assign).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(SITE_LEAVE_FLUSH_TIMEOUT_MS); });
    expect(assign).toHaveBeenCalledWith('https://open-design.ai/');
    expect(spy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true);
    release();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
  });

  it('keeps modified clicks on the browser default', () => {
    const release = registerSiteLeaveFlush(async () => {});
    const el = render(<SiteExitLinks area="header" />);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => { link(el, 'website')!.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    release();
  });
});

describe('SiteExitMenuItems', () => {
  function mockViewport(narrow: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: narrow, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }) as MediaQueryList);
  }
  function openMenu(locale: Locale = 'en') {
    const el = render(
      <Menu aria-label="Account menu" trigger={<button type="button">Open</button>}>
        <SiteExitMenuItems />
      </Menu>,
      locale,
    );
    act(() => { el.querySelector('button')!.click(); });
  }

  it('adds both exits to the account menu on narrow layouts', () => {
    mockViewport(true);
    openMenu('ja');
    const website = document.body.querySelector<HTMLAnchorElement>('[data-site-exit="website"]');
    const download = document.body.querySelector<HTMLAnchorElement>('[data-site-exit="download"]');
    expect(website?.getAttribute('href')).toBe('https://open-design.ai/ja/');
    expect(website?.textContent).toContain('公式サイトに戻る');
    expect(download?.getAttribute('href')).toBe('https://open-design.ai/ja/download/');
    expect(download?.getAttribute('target')).toBe('_blank');
  });

  it('leaves wide layouts to the top-bar links', () => {
    mockViewport(false);
    openMenu();
    expect(document.body.querySelector('[data-site-exit]')).toBeNull();
  });
});
