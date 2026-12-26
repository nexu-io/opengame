// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { GenerationJob } from '../../../shared/gateway';
import { renderPublicBaseMeta, resetPublicBaseCache } from '../../../shared/public-base';
import { useMediaJobReporter } from './mediaJobReporter';
import { WORKSPACE_LOCATION_CHANGED, writeWorkspaceHistory } from '../utils/workspaceHistory';
import { AssetsPage } from './AssetsPage';
import { assetRequest } from './assetClient';
import { gatewayRequest } from './gatewayClient';
import { readWorkspacePage, workspacePageHref } from './workspacePageRouting';

vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({}) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./assetClient', () => ({ assetRequest: vi.fn(), uploadLibraryAsset: vi.fn() }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn(), peekCachedGateway: vi.fn(), loadGateway: vi.fn(async () => ({ models: [], status: { providers: [], routes: {} } })) }));
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (text: string) => text, formatDate: () => 'Today' }) }));

it.each(['/create/text-to-image', '/design/image-edit'].flatMap(path =>
  ['recover', 'pending', 'tracking', 'outside', 'late submission'].map(scenario => ({ path, scenario })),
))('handles $scenario across the library transition from $path', async ({ path, scenario }) => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const original = location.href;
  const originalState = history.state;
  history.replaceState(null, '', path);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const queued = { id: 'edit', state: 'queued', modality: 'image', updatedAt: 1, createdAt: 1, prompt: 'A tree', assets: [] };
  const saved = { ...queued, updatedAt: 3, state: 'completed', libraryAssets: [{ assetId: 'a', versionId: 'v' }] };
  const model = { id: 'codex:image', provider: 'codex', modelId: 'image', label: 'Image', modality: 'image' as const,
    source: 'builtin' as const, mode: 'text-to-image', supportsImageReference: true };
  const catalog = { models: [model], status: { routes: {}, providers: [{ id: 'codex', label: 'Codex', available: true }] } };
  const first = Promise.withResolvers<{ ok: boolean; data?: null }>();
  const oldReport = vi.fn(() => first.promise);
  const report = vi.fn().mockResolvedValue({ ok: true, data: null });
  const generated = Promise.withResolvers<void>();
  vi.stubGlobal('odJobsV1', scenario === 'pending' ? undefined : { report: oldReport });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  vi.mocked(assetRequest).mockImplementation(async args => {
    if (args.action === 'generate') {
      if (scenario === 'late submission') await generated.promise;
      return { job: { ...queued, model, parameters: {} } };
    }
    if (args.action === 'jobs') return { jobs: [] };
    if (args.action === 'list') return { assets: [], total: 0, nextOffset: null };
    throw Error(String(args.action));
  });
  vi.mocked(gatewayRequest).mockImplementation(async route => route === 'phase1/call' ? { job: saved } : { conversations: [] });
  const renderPage = () => {
    const page = readWorkspacePage(location.search, '', location.pathname);
    if (!page.studio) return root.render(<AssetsPage active />);
    root.render(<AssetsPage active studio={{
      destination: page.studio!, initialTab: page.studioTab, chooseModel: vi.fn(), remember: vi.fn(),
      catalog: { catalog, failed: false, retry: vi.fn() },
      initialDraft: { modality: 'image', model: model.id, prompt: queued.prompt,
        references: path === '/design/image-edit' ? [{ name: 'Tree', reference: { assetId: 'source', versionId: 'v1' } }] : [] },
      onSelectStudioTab(studioTab, communityHub, replace) {
        writeWorkspaceHistory(workspacePageHref(location.href, { studioTab, communityHub }), replace);
        renderPage();
      },
    }} />);
  };
  try {
    await act(async () => renderPage());
    const submit = container.querySelector<HTMLButtonElement>('.om-creation-submit-button')!;
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    if (scenario !== 'late submission') {
      expect(location.pathname + location.search).toBe(path.replace('/design/', '/create/') + '?tab=library');
    }
    if (scenario !== 'recover') {
      history.replaceState(null, '', scenario === 'outside' ? '/assets' : '/create/relight');
      await act(async () => renderPage());
      vi.stubGlobal('odJobsV1', { report });
      first.resolve({ ok: true, data: null });
      generated.resolve();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      window.dispatchEvent(new Event('od-jobs-v1-ready'));
      window.dispatchEvent(new Event('od-jobs-v1-reconcile'));
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(report).not.toHaveBeenCalled();
      expect(vi.mocked(gatewayRequest).mock.calls.filter(([route]) => route === 'phase1/call')).toHaveLength(0);
      expect(vi.mocked(assetRequest).mock.calls.filter(([args]) => args.action === 'generate')).toHaveLength(1);
      return;
    }
    expect(oldReport).toHaveBeenCalledTimes(1);
    vi.stubGlobal('odJobsV1', undefined);
    first.resolve({ ok: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    vi.stubGlobal('odJobsV1', { report });
    window.dispatchEvent(new Event('od-jobs-v1-ready'));
    window.dispatchEvent(new Event('od-jobs-v1-ready'));
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(report).toHaveBeenCalledExactlyOnceWith({ jobId: 'opengame/image/edit', state: 'QUEUED', seq: 1 });
    window.dispatchEvent(new Event('od-jobs-v1-reconcile'));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith({ jobId: 'opengame/image/edit', state: 'SUCCEEDED', seq: 2 });
    expect(vi.mocked(assetRequest).mock.calls.filter(([args]) => args.action === 'generate')).toHaveLength(1);
    expect(vi.mocked(gatewayRequest).mock.calls.filter(([route]) => route === 'phase1/call').map(([, , body]) => body))
      .toEqual([{ name: 'openmotion_assets_use', arguments: { action: 'status', jobId: 'edit' }, channel: 'gui' }]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    history.replaceState(originalState, '', original);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([
  ['workspace', '/pricing#x'],
  ['render', '/auth/login'],
  ['pushState', '/pricing#x'],
  ['replaceState', '/studio/_api/game/auth/login'],
  ['in flight', '/pricing#x'],
] as const)('stops hidden reporting across %s navigation to %s', async (mode, target) => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const original = location.href;
  const state = history.state;
  const path = '/studio/create/text-to-image';
  document.head.insertAdjacentHTML('beforeend', renderPublicBaseMeta({
    origin: location.origin, pagePrefix: '/studio', apiPrefix: '/api', authPrefix: '/auth', assetPrefix: '/assets',
  }));
  resetPublicBaseCache();
  history.replaceState(null, '', path);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const initial = { id: 'active', modality: 'image', state: 'running', updatedAt: 1 } as GenerationJob;
  const completed = { ...initial, state: 'failed' as const, updatedAt: 2 };
  const pending = Promise.withResolvers<{ ok: boolean }>();
  const report = vi.fn().mockResolvedValue({ ok: true, data: null })
    .mockResolvedValueOnce({ ok: true, data: null }).mockReturnValueOnce(pending.promise);
  vi.stubGlobal('odJobsV1', { report });
  vi.mocked(assetRequest).mockResolvedValue({ job: initial });
  const root = createRoot(document.createElement('div'));
  let session: ReturnType<typeof useMediaJobReporter>;
  function Page() {
    session = useMediaJobReporter(true, useRef<GenerationJob[]>([]));
    return null;
  }
  try {
    await act(async () => root.render(<Page />));
    const { job } = await assetRequest<{ job: GenerationJob }>({ action: 'generate' });
    session!.created(job);
    await vi.advanceTimersByTimeAsync(500);
    expect(session!.connected).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    session!.beginPoll()!([completed]);
    if (mode !== 'in flight') pending.resolve({ ok: false });
    await vi.advanceTimersByTimeAsync(0);
    vi.stubGlobal('odJobsV1', undefined);
    if (mode === 'pushState') history.pushState(null, '', target);
    else history.replaceState(null, '', target);
    if (mode === 'workspace') window.dispatchEvent(new Event(WORKSPACE_LOCATION_CHANGED));
    if (mode === 'render') await act(async () => root.render(<Page />));
    history.replaceState(null, '', path);
    if (mode === 'in flight') pending.resolve({ ok: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(session?.connected ?? false).toBe(false);
    window.dispatchEvent(new Event('od-jobs-v1-ready'));
    window.dispatchEvent(new Event('od-jobs-v1-reconcile'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(report).toHaveBeenCalledTimes(2);
    expect(gatewayRequest).not.toHaveBeenCalled();
    expect(assetRequest).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    // A fresh page may observe old history but only reports its own submissions.
    vi.stubGlobal('odJobsV1', { report });
    await act(async () => root.render(<Page key="new-document" />));
    session!.beginPoll()!([completed]);
    expect(report).toHaveBeenCalledTimes(2);
    session!.created({ ...initial, id: 'new' });
    expect(report).toHaveBeenLastCalledWith({ jobId: 'opengame/image/new', state: 'RUNNING', seq: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => root.render(null));
    expect(session!.connected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event('od-jobs-v1-ready'));
    window.dispatchEvent(new Event('od-jobs-v1-reconcile'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(report).toHaveBeenCalledTimes(3);
    expect(gatewayRequest).not.toHaveBeenCalled();
    expect(assetRequest).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    history.replaceState(state, '', original);
    document.querySelector('meta[name="od-public-base"]')?.remove();
    resetPublicBaseCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
