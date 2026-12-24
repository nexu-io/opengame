// @vitest-environment happy-dom
import { act, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, ensureLocaleLoaded, translate, type Locale } from '../i18n/I18n';
import { discord, feishu } from '../motion/CommunityLink';
import { readWorkspacePage } from '../motion/workspacePageRouting';
import { initBrowserObservability, resetBrowserObservabilityForTests, type SentryBrowserSdkLike } from '@openmotion/observability/browser';

vi.mock('../motion/diagnostics', () => ({ recordBrowserDiagnostic: vi.fn(), browserDiagnostics: () => [], nextDiagnosticRequest: () => 'fixture-request', diagnosticsActive: () => false }));
vi.mock('../super-agent/GameBuildReadyNotice', () => ({ GameBuildReadyNotice: () => null }));

const failing = vi.hoisted(() => ({ page: true, tvCrashWhenHidden: false }));
vi.mock('./lazyPages', async importOriginal => {
  const Page = ({ label }: { label: string }) => {
    if (failing.page) throw new Error(`${label} exploded`);
    return <div>{label} recovered</div>;
  };
  return {
    ...(await importOriginal<typeof import('./lazyPages')>()),
    LazySuperAgentWorkspace: () => <Page label="Game page" />,
    LazySettingsCenter: () => <Page label="Settings page" />,
    LazyCreativeWorkspace: () => <Page label="Creative workspace" />,
    LazyTvStudioPage: ({ active }: { active?: boolean }) => {
      if (failing.tvCrashWhenHidden && !active) throw new Error('Tv hidden exploded');
      return <div data-tv-studio>{active ? 'tv active' : 'tv hidden'}</div>;
    },
  };
});

const { RouteViewport } = await import('./RouteViewport');
const { recordBrowserDiagnostic } = await import('../motion/diagnostics');
type Props = ComponentProps<typeof RouteViewport>;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  failing.page = true;
  failing.tvCrashWhenHidden = false;
  resetBrowserObservabilityForTests();
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // React logs the caught error itself; the boundaries are the thing under test.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  resetBrowserObservabilityForTests();
  container.remove();
  consoleError.mockRestore();
});

function setAppPath(pathname: string) {
  const happyDom = (globalThis as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM;
  happyDom?.setURL('https://studio.example.test' + pathname);
}

function buildRouteProps(pathname: string, overrides: Partial<Props> = {}) {
  const noop = () => {};
  return {
    page: readWorkspacePage('', '', pathname),
    source: null,
    fromExplore: false,
    fromSuperAgent: false,
    hostChrome: false,
    templatesPage: false,
    connectionsOpen: false,
    lastExplore: { community: null, medium: null },
    exploreCampaign: null,
    motionEditorDisabled: false,
    motionTemplatesOpen: false,
    standaloneMcp: false,
    visibleSettings: null,
    showStudioBackToExplore: false,
    connectionEntry: 'settings',
    studioVisit: 0,
    agentHomeVisit: 0,
    studioDrafts: { current: new Map() },
    skillBriefs: { current: new Map() },
    libraryTrigger: { current: null },
    openLibrary: noop, openModelSettings: noop, navigatePage: noop, openHome: noop, openSettings: noop,
    closeSettings: noop, openMcp: noop, openSkill: noop, closeSkills: noop, openStudio: noop,
    openStudioFromPage: noop, chooseStudio: noop, openModelFromPage: noop, openModelHub: noop,
    openScenarioHub: noop, openScenario: noop, openMotionEditor: async () => {}, openMotionProject: async () => true,
    returnToExplore: noop, returnToSuperAgent: noop, selectAssetRoute: noop,
    ...overrides,
  } as unknown as Props;
}

function createCrashSdk() {
  const sent: Array<Record<string, any>> = [];
  const sdk = {
    init: vi.fn(() => ({
      sendEvent: vi.fn((event: Record<string, unknown>) => { sent.push(event); }),
      getOptions: () => ({ beforeSend: (event: Record<string, unknown>) => event, sampleRate: 1 }),
    })),
    browserTracingIntegration: vi.fn(),
    captureException: vi.fn(),
    captureReactException: vi.fn(),
    reactErrorHandler: vi.fn(),
    setUser: vi.fn(),
    setTag: vi.fn(),
    setContext: vi.fn(),
    addBreadcrumb: vi.fn(),
    flush: vi.fn(async () => true),
    metrics: { count: vi.fn(), gauge: vi.fn(), distribution: vi.fn() },
  } as unknown as SentryBrowserSdkLike;
  return { sdk, sent };
}

function enableCrashCapture() {
  const { sdk, sent } = createCrashSdk();
  expect(initBrowserObservability({
    sdk,
    config: {
      dsn: 'https://publickey@sentry.example.invalid/42',
      environment: 'test',
      tracesSampleRate: 0,
      errorSampleRate: 1,
    },
  })).toBe(true);
  return sent;
}

async function renderRoute(pathname: string, overrides: Partial<Props> = {}, locale?: Locale) {
  const props = buildRouteProps(pathname, overrides);
  setAppPath(pathname);
  const router = createMemoryRouter([{ path: '*', element: <RouteViewport {...props} /> }], { initialEntries: [pathname] });
  if (locale) await ensureLocaleLoaded(locale);
  await act(async () => root.render(locale ? <I18nProvider initialLocale={locale}><RouterProvider router={router} /></I18nProvider> : <RouterProvider router={router} />));
}

it('shows the generic page error, not the settings error, when a game page fails to render', async () => {
  await renderRoute('/studios/game');
  const surface = container.querySelector('[data-route-error]');
  expect(surface).toBeTruthy();
  expect(surface?.closest('.om-super-agent-host')).toBeTruthy();
  expect(container.textContent).toContain('This page ran into a problem');
  expect(container.textContent).not.toContain('Could not load settings');
  expect(recordBrowserDiagnostic).toHaveBeenCalledWith('route_error', 'Route render failed', 'unknown', 'route_error:unknown');
  expect(JSON.stringify(vi.mocked(recordBrowserDiagnostic).mock.calls)).not.toContain('Game page exploded');

  failing.page = false;
  const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Try again')!;
  await act(async () => retry.click());
  expect(container.textContent).toContain('Game page recovered');
  expect(container.querySelector('[data-route-error]')).toBeNull();
});

it('invites the user to the locale-routed community from the page error', async () => {
  await renderRoute('/studios/game');
  const link = container.querySelector('a[data-route-error-community]');
  // One row with two controls and one line of copy under it.
  const row = link?.parentElement;
  expect(row?.className).toBe('om-recovery-actions');
  expect([...row!.children].map(control => control.textContent)).toEqual(['Export diagnostic ZIP', 'Join us on Discord']);
  const notes = container.querySelectorAll('.om-recovery-diagnostics p');
  expect(notes).toHaveLength(1);
  expect(notes[0]?.textContent).toBe('Logs are redacted and stay on your device. Still stuck? Send us the ZIP on Discord.');
  expect(link?.getAttribute('href')).toBe(discord.href);
  expect(link?.getAttribute('target')).toBe('_blank');
  expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(link?.textContent).toBe('Join us on Discord');
});

it('sends Chinese users to the Feishu group', async () => {
  await renderRoute('/studios/game', {}, 'zh-CN');
  expect(container.textContent).toContain(translate('zh-CN', 'This page ran into a problem'));
  const link = container.querySelector('a[data-route-error-community]');
  expect(link?.getAttribute('href')).toBe(feishu.href);
  expect(container.querySelector('.om-recovery-diagnostics p')?.textContent).toBe('日志已脱敏，仅保存在本机。没解决？进飞书群把 ZIP 发给我们。');
  expect(link?.textContent).toBe('加入飞书用户群');
});

it('keeps the settings error for a failing settings route', async () => {
  const page = readWorkspacePage('', '', '/settings/general');
  expect(page.settings).toBe('general');
  await renderRoute('/settings/general', { page, visibleSettings: 'general' });
  expect(container.textContent).toContain('Could not load settings');
  expect(container.textContent).not.toContain('This page ran into a problem');
  expect(container.querySelector('[data-route-error]')).toBeNull();
  expect(container.querySelector('[data-route-error-community]')).toBeNull();
  expect(recordBrowserDiagnostic).toHaveBeenCalledWith('settings_error', 'Settings render failed', 'unknown', 'settings_error:unknown');
  expect(JSON.stringify(vi.mocked(recordBrowserDiagnostic).mock.calls)).not.toContain('Settings page exploded');
});

it('reports shared agent boundary crashes under the hosted Game Studio domain', async () => {
  const sent = enableCrashCapture();
  await renderRoute('/studios/game');
  await Promise.resolve();
  expect(sent).toHaveLength(1);
  expect(sent[0].tags).toMatchObject({
    error_boundary: 'RouteErrorBoundary',
    boundary_surface: 'agent',
    product_domain: 'game',
    route_template: '/studios/game',
  });
});

it('reports creative studio crashes under the Design Studio domain', async () => {
  const sent = enableCrashCapture();
  await renderRoute('/create/text-to-image');
  await Promise.resolve();
  expect(sent).toHaveLength(1);
  expect(sent[0].tags).toMatchObject({
    error_boundary: 'RouteErrorBoundary',
    boundary_surface: 'creative_studio',
    product_domain: 'design',
  });
});

it('keeps a hidden KeepAlive tv crash on the OpenTV domain and route template', async () => {
  const sent = enableCrashCapture();
  const initialProps = buildRouteProps('/studios/tv');
  let setProps: (props: Props) => void = () => {};
  function Shell() {
    const [props, update] = useState<Props>(initialProps);
    setProps = update;
    return <RouteViewport {...props} />;
  }
  const router = createMemoryRouter([{ path: '*', element: <Shell /> }], { initialEntries: ['/studios/tv'] });
  setAppPath('/studios/tv');
  await act(async () => root.render(<RouterProvider router={router} />));
  expect(container.querySelector('[data-tv-studio]')?.textContent).toBe('tv active');

  failing.page = false;
  failing.tvCrashWhenHidden = true;
  setAppPath('/studios/game');
  await act(async () => setProps(buildRouteProps('/studios/game')));
  await Promise.resolve();
  expect(container.querySelector('[data-route-error]')).toBeTruthy();
  expect(sent).toHaveLength(1);
  expect(sent[0].tags).toMatchObject({
    error_boundary: 'RouteErrorBoundary',
    boundary_surface: 'tv',
    product_domain: 'opentv',
    route_template: '/studios/tv',
  });
  expect(sent[0].tags?.route_template).not.toBe('/studios/game');
});
