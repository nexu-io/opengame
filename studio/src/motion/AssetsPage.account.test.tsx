// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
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
    const create = container.querySelector<HTMLButtonElement>('.om-assets-heading [data-primary]')!;
    await act(async () => create.click());
    expect(container.querySelector('.om-assets-host textarea')?.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
    vi.unstubAllGlobals();
    container.remove();
  }
});
