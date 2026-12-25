// @vitest-environment happy-dom
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { setCloudFeatureOverridesForTest } from '../utils/cloudFeatures';
import type { TvSuperAgentLaunch, TvSuperAgentLaunchResult } from '../motion/TvStudioPage';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, ensureLocaleLoaded, translate, type Locale } from '../i18n/I18n';
import { discord, feishu } from '../motion/CommunityLink';
import { readWorkspacePage } from '../motion/workspacePageRouting';

vi.mock('../motion/diagnostics', () => ({ recordBrowserDiagnostic: vi.fn(), browserDiagnostics: () => [], nextDiagnosticRequest: () => 'fixture-request', diagnosticsActive: () => false }));
vi.mock('../super-agent/GameBuildReadyNotice', () => ({ GameBuildReadyNotice: () => null }));

const tv = vi.hoisted(() => ({
  workspace: 'first', upload: vi.fn(), queue: vi.fn(),
  launch: undefined as undefined | ((launch: TvSuperAgentLaunch) => Promise<TvSuperAgentLaunchResult>),
}));
vi.mock('../motion/AccountSettings', () => ({
  useAccountSummary: () => ({ account: { activeWorkspace: { id: tv.workspace } } }),
}));
vi.mock('../motion/superAgentHandoff', () => ({ queueSuperAgentHandoff: tv.queue }));
vi.mock('../super-agent/superAgentClient', async importOriginal => ({
  ...(await importOriginal<typeof import('../super-agent/superAgentClient')>()), uploadSuperAgentFile: tv.upload,
}));

const failing = vi.hoisted(() => ({ page: true }));
vi.mock('./lazyPages', async importOriginal => {
  const Page = ({ label }: { label: string }) => {
    if (failing.page) throw new Error(`${label} exploded`);
    return <div>{label} recovered</div>;
  };
  return {
    ...(await importOriginal<typeof import('./lazyPages')>()),
    LazyTvStudioPage: ({ onOpenSuperAgent }: { onOpenSuperAgent: typeof tv.launch }) => {
      tv.launch = onOpenSuperAgent;
      return null;
    },
    LazySuperAgentWorkspace: () => <Page label="Game page" />,
    LazySettingsCenter: () => <Page label="Settings page" />,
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
  tv.workspace = 'first';
  tv.launch = undefined;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // React logs the caught error itself; the boundaries are the thing under test.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  consoleError.mockRestore();
  setCachedCloudDisklessMode(null);
  setCloudFeatureOverridesForTest(null);
});

async function renderRoute(pathname: string, overrides: Partial<Props> = {}, locale?: Locale) {
  const noop = () => {};
  const props = {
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
  const router = createMemoryRouter([{ path: '*', element: <RouteViewport {...props} /> }], { initialEntries: [pathname] });
  if (locale) await ensureLocaleLoaded(locale);
  await act(async () => root.render(locale ? <I18nProvider initialLocale={locale}><RouterProvider router={router} /></I18nProvider> : <RouterProvider router={router} />));
}

it.each(['/studios/tv', '/studios/tv/projects/p/canvas/c', '/studios/tv/interactive', '/studios/tv/text-to-video'])(
  'renders only the legacy preview for %s without cloud TV', async path => {
    setCachedCloudDisklessMode(true);
    await renderRoute(path);
    expect(tv.launch).toBeUndefined();
    expect(container.querySelector('iframe')?.getAttribute('src')).toContain('/short-drama-preview/');
    expect(container.querySelector('.om-super-agent-host, .om-tv-studio-host, [src*="opentv-app"]')).toBeNull();
    expect(readWorkspacePage('?mode=tv', '', '/agent').superAgentMode).toBeFalsy();
  },
);

it('mounts OpenTV and allows TV mode in configured cloud shells', async () => {
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ opentvCloud: true });
  await renderRoute('/studios/tv');
  expect(tv.launch).toBeTypeOf('function');
  expect(container.querySelector('.om-short-drama-preview')).toBeNull();
  expect(readWorkspacePage('?mode=tv', '', '/agent').superAgentMode).toBe('tv');
});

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

it.each([false, true])('aborts a TV handoff when the workspace changes during upload (switch back %s)', async switchBack => {
  const navigatePage = vi.fn();
  const first = Promise.withResolvers<{ id: string }>();
  tv.upload.mockReturnValueOnce(first.promise).mockResolvedValue({ id: 'second-upload' });
  await renderRoute('/studios/tv', { navigatePage });
  const files = ['opening.txt', 'ending.txt'].map(name => new File(['scene'], name, { type: 'text/plain' }));
  const pending = tv.launch!({ prompt: 'draft', intent: 'interactive_drama', files });
  expect(tv.upload).toHaveBeenCalledTimes(1);
  tv.workspace = 'second';
  await renderRoute('/studios/tv', { navigatePage });
  if (switchBack) {
    tv.workspace = 'first';
    await renderRoute('/studios/tv', { navigatePage });
  }
  first.resolve({ id: 'first-upload' });
  const ack = await pending;
  expect.soft(tv.upload).toHaveBeenCalledTimes(1);
  expect.soft(tv.queue).not.toHaveBeenCalled();
  expect.soft(navigatePage).not.toHaveBeenCalled();
  expect(ack).toMatchObject({ ok: false, error: expect.any(String) });
});

it.each([
  [undefined, 'direct', false],
  ['interactive_drama', 'creative-align', true],
  ['adapt_drama', 'direct', false],
] as const)('queues the intended TV launch policy for %s in a stable workspace', async (intent, interactionTrack, supportsChoiceCard) => {
  const navigatePage = vi.fn();
  await renderRoute('/studios/tv', { navigatePage });
  expect(await tv.launch!({ prompt: 'Mystery', intent })).toEqual({ ok: true });
  expect(tv.queue).toHaveBeenCalledWith(expect.objectContaining({ interactionTrack, supportsChoiceCard, mode: 'tv' }));
  expect(navigatePage).toHaveBeenCalledTimes(1);
});
