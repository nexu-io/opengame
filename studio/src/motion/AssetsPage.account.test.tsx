// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { apiUrl } from '../../../shared/api-paths';
import { studioApiFetch } from '../utils/studioApiFetch';
import { RouteViewport } from '../router/RouteViewport';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { readPersistedStudioDrafts, savePersistedStudioDraft } from './authRecoveryStore';
import { uploadLibraryAsset } from './assetClient';
import { safeLocalStorage } from '../utils/safeStorage';
import { PRIVATE_SCOPE_STORAGE_KEY } from './privateAccountStorage';
import { acceptVerifiedSession, resetAccountSummaryCacheForTest } from './AccountSettings';
import { installPrivateSession, readPrivateView } from './privateSession';
import { AssetsPage } from './AssetsPage';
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
vi.mock('./assetClient', () => ({ uploadLibraryAsset: vi.fn(), assetRequest: async () => ({ jobs: [], assets: [], total: 0, nextOffset: null }) }));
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

it.each(['account', 'workspace', 'logout', 'same', 'initial', 'quota'])('checks the library batch owner before uploading another file after %s', async change => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const first = { userId: 'a', workspaceId: 'one' };
  const pending = Promise.withResolvers<never>();
  vi.mocked(uploadLibraryAsset).mockReset().mockRejectedValue(new Error('Not uploaded')).mockReturnValueOnce(pending.promise);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const storage = safeLocalStorage()!;
  const write = storage.setItem.bind(storage);
  const quota = change === 'quota' ? vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
    if (key === PRIVATE_SCOPE_STORAGE_KEY) throw new DOMException('Full', 'QuotaExceededError');
    write(key, value);
  }) : null;
  setPrivateSwrIdentity(change === 'initial' ? null : first);
  try {
    await act(async () => root.render(<AssetsPage active />));
    const input = container.querySelector<HTMLInputElement>('input[type=file][multiple]')!;
    Object.defineProperty(input, 'files', { value: ['one', 'two'].map(name => new File(['data'], name)) });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(uploadLibraryAsset).toHaveBeenCalledOnce();
    if (change === 'quota') expect(storage.getItem(PRIVATE_SCOPE_STORAGE_KEY)).toBeNull();
    quota?.mockRestore();
    await act(async () => {
      setPrivateSwrIdentity(change === 'logout' ? null : {
        userId: change === 'account' ? 'b' : first.userId,
        workspaceId: change === 'workspace' ? 'two' : first.workspaceId,
      });
      pending.reject(new Error('Interrupted'));
    });
    expect(uploadLibraryAsset).toHaveBeenCalledTimes(['same', 'initial', 'quota'].includes(change) ? 2 : 1);
    if (change === 'quota') expect(storage.getItem(PRIVATE_SCOPE_STORAGE_KEY)).toBe('a:one');
  } finally {
    quota?.mockRestore();
    await act(async () => root.unmount());
    setPrivateSwrIdentity(null);
    vi.unstubAllGlobals();
    container.remove();
  }
});

it('reports a blocked upload when another tab removes the marker before its event arrives', async () => {
  const storage = safeLocalStorage()!;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  vi.mocked(uploadLibraryAsset).mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'one' });
  try {
    await act(async () => root.render(<AssetsPage active />));
    storage.removeItem(PRIVATE_SCOPE_STORAGE_KEY);
    const input = container.querySelector<HTMLInputElement>('input[type=file][multiple]')!;
    Object.defineProperty(input, 'files', { value: [new File(['data'], 'one')] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(uploadLibraryAsset).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Uploaded 0, not uploaded 1.');
  } finally {
    await act(async () => root.unmount());
    setPrivateSwrIdentity(null);
    vi.unstubAllGlobals();
    container.remove();
  }
});

it('stops a mounted library batch when a labelled list precedes a different first summary', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const props = {
    page: readWorkspacePage('', '', '/assets'), lastExplore: { community: null, medium: null },
    skillBriefs: { current: new Map() }, libraryTrigger: { current: null },
  } as unknown as ComponentProps<typeof RouteViewport>;
  function Workspace() {
    const boundary = useStudioDraftBoundary();
    return <RouteViewport {...props} {...boundary} />;
  }
  const router = createMemoryRouter([{ path: '*', element: <Workspace /> }], { initialEntries: ['/assets'] });
  const summary = Promise.withResolvers<Response>();
  const first = Promise.withResolvers<never>();
  vi.mocked(uploadLibraryAsset).mockReset().mockRejectedValue(new Error('Unexpected upload')).mockReturnValueOnce(first.promise);
  vi.stubGlobal('fetch', async (path: string) => path.endsWith('/account/summary') ? summary.promise
    : Response.json({}, { headers: path.endsWith('/projects') ? { 'X-Studio-Owner': 'a' } : {} }));
  setPrivateSwrIdentity(null);
  setCachedCloudDisklessMode(true);
  const dispose = installPrivateSession(acceptVerifiedSession);
  try {
    const loading = studioApiFetch(apiUrl('account/summary'));
    await studioApiFetch(apiUrl('design/projects'));
    expect(readPrivateView().owner).toBe('a');
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => { await vi.dynamicImportSettled(); });
    const input = container.querySelector<HTMLInputElement>('input[type=file][multiple]')!;
    Object.defineProperty(input, 'files', { value: ['one', 'two'].map(name => new File(['data'], name)) });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(uploadLibraryAsset).toHaveBeenCalledOnce();
    await act(async () => {
      summary.resolve(Response.json({ authenticated: true, user: { id: 'b' }, activeWorkspaceId: 'one' },
        { headers: { 'X-Studio-Owner': 'b' } }));
      await loading;
    });
    expect(readPrivateView()).toMatchObject({ owner: 'b', revision: 1 });
    await act(async () => first.reject(new DOMException('Interrupted', 'AbortError')));
    expect(uploadLibraryAsset).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    dispose();
    setPrivateSwrIdentity(null);
    resetAccountSummaryCacheForTest();
    setCachedCloudDisklessMode(null);
    vi.unstubAllGlobals();
    container.remove();
  }
});
