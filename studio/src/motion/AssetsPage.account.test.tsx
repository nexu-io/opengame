// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { AssetsPage } from './AssetsPage';
import { setCloudFeatureOverridesForTest } from '../utils/cloudFeatures';
import { RouteViewport } from '../router/RouteViewport';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { readPersistedStudioDrafts, savePersistedStudioDraft } from './authRecoveryStore';
import { setPrivateSwrIdentity } from './swrCache';
import { useStudioDraftBoundary } from './useStudioDraftBoundary';
import { readWorkspacePage } from './workspacePageRouting';
import type { AssetComposer } from './AssetComposer';

vi.mock('./AssetComposer', () => ({
  AssetComposer: ({ draft }: ComponentProps<typeof AssetComposer>) => <textarea readOnly value={draft.prompt} />,
}));
vi.mock('./AccountSettings', async original => ({
  ...await original<typeof import('./AccountSettings')>(),
  useAccountSummary: () => ({ account: { state: 'signed-in' }, refresh: vi.fn() }),
}));
vi.mock('./assetClient', () => ({ assetRequest: async () => ({ jobs: [], assets: [], total: 0, nextOffset: null }) }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: async () => ({}) }));
vi.mock('../super-agent/GameBuildReadyNotice', () => ({ GameBuildReadyNotice: () => null }));

it.each([false, true])('gates the cloud TV tab, shelf, and requests including bookmarked tabs (enabled: %s)', async enabled => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const render = (active = true) => act(async () => root.render(<AssetsPage active={active} />));
  const button = (text: string) => [...container.querySelectorAll('.om-asset-tabs button')].find(node => node.textContent === text);
  const originalUrl = location.href;
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
    if (path.startsWith('/api/opentv/')) requests.push(path);
    return Response.json({ projects: path === '/api/opentv/projects' ? [{ id: 'p', title: 'TV pilot' }] : [], assets: [] });
  }));
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ opentvCloud: enabled });
  try {
    await render();
    expect(Boolean(button('Short Drama'))).toBe(enabled);
    expect(Boolean(container.querySelector('[aria-label="Short Drama projects"]'))).toBe(enabled);
    expect(requests.sort()).toEqual(enabled ? ['/api/opentv/assets', '/api/opentv/projects'] : []);
    await render(false);
    history.replaceState(null, '', '/assets?tab=tv');
    await render();
    expect(button('Short Drama')?.getAttribute('aria-current')).toBe(enabled ? 'page' : undefined);
    if (!enabled) expect(requests).toEqual([]);
  } finally {
    history.replaceState(null, '', originalUrl);
    setCloudFeatureOverridesForTest(null);
    await act(async () => root.unmount());
    container.remove();
    setCachedCloudDisklessMode(null);
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('retires the kept-alive /assets composer on account change (hidden: %s)', async hidden => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const props = {
    page: readWorkspacePage('', '', '/assets'),
    lastExplore: { community: null, medium: null },
    skillBriefs: { current: new Map() },
    libraryTrigger: { current: null },
  } as unknown as ComponentProps<typeof RouteViewport>;
  let refresh!: () => void;
  function Workspace() {
    const { setStudioVisit, ...boundary } = useStudioDraftBoundary();
    refresh = () => setStudioVisit(n => n + 1);
    return <RouteViewport {...props} {...boundary} />;
  }
  const router = createMemoryRouter([{ path: '*', element: <Workspace /> }], { initialEntries: ['/assets'] });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  setCachedCloudDisklessMode(true);
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'one' });
  savePersistedStudioDraft('assets/create', { modality: 'image', prompt: 'private A', references: [] });
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => { await vi.dynamicImportSettled(); });
    const library = container.querySelector('.om-assets-page')!;
    const field = container.querySelector('.om-assets-host textarea');
    expect(field?.textContent).toBe('private A');
    props.templatesPage = hidden;
    await act(async () => refresh());
    expect(container.querySelector('.om-assets-host textarea')).toBe(field);
    expect(container.querySelector<HTMLElement>('.om-assets-host')?.hidden).toBe(hidden);
    await act(async () => { setPrivateSwrIdentity({ userId: 'b', workspaceId: 'two' }); });
    expect(readPersistedStudioDrafts()['assets/create']).toBeUndefined();
    expect(library.isConnected).toBe(false);
    expect(field?.isConnected).toBe(false);
    props.templatesPage = false;
    await act(async () => refresh());
    expect(container.querySelector('.om-assets-page')).not.toBeNull();
    expect(container.querySelector('.om-assets-host textarea')).toBeNull();
    expect(container.textContent).not.toContain('private A');
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
    vi.unstubAllGlobals();
    container.remove();
  }
});
