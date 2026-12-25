// @vitest-environment happy-dom
import { act, useLayoutEffect, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeStorage } from '../gameHostBoundary/storage';
import { RouteViewport } from '../router/RouteViewport';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { logoutRevision } from '../utils/loginResume';
import { armGuestStudioAutoSubmit, clearGuestStudioAutoSubmit, readPersistedStudioDrafts, savePersistedStudioDraft } from './authRecoveryStore';
import { setPrivateSwrIdentity } from './swrCache';
import { useStudioDraftBoundary } from './useStudioDraftBoundary';
import { readWorkspacePage } from './workspacePageRouting';

const { generate, refresh } = vi.hoisted(() => ({ generate: vi.fn(), refresh: vi.fn() }));
vi.mock('../utils/hostedPopup', async original => ({
  ...await original<typeof import('../utils/hostedPopup')>(), hostedPopupApi: 'https://login.example.test',
}));
let account: string | null;
let error: boolean;
vi.mock('./AccountSettings', async original => ({
  ...await original<typeof import('./AccountSettings')>(),
  useAccountSummary: () => ({
    account: account === null ? null : account === 'guest' ? { state: 'signed-out' }
      : { state: 'signed-in', userId: account, activeWorkspace: { id: 'ws' }, plan: 'pro' },
    error, refresh,
  }),
}));
vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({}) }));
vi.mock('./assetClient', () => ({
  assetRequest: async (request: { action: string }) => {
    if (request.action === 'generate') {
      generate(request);
      return { job: { id: 'new-job' } };
    }
    return { jobs: [], assets: [], total: 0, nextOffset: null };
  },
}));
vi.mock('./gatewayClient', () => ({
  gatewayRequest: async () => ({}),
  loadGateway: async () => ({
    models: [{ id: 'opendesign:image', modelId: 'image', provider: 'opendesign', modality: 'image', label: 'Image', source: 'live', mode: 'text-to-image' }],
    status: { providers: [{ id: 'opendesign', available: true }], routes: {} },
  }),
}));
vi.mock('../super-agent/GameBuildReadyNotice', () => ({ GameBuildReadyNotice: () => null }));

const key = 'assets/create';
const draft = { modality: 'image', model: 'opendesign:image', prompt: 'Private original', references: [] };
const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;
let renderAccount: () => void;
function Workspace() {
  const [, update] = useState(0);
  useLayoutEffect(() => { renderAccount = () => update(n => n + 1); }, []);
  const props = {
    page: readWorkspacePage('', '', '/assets'), lastExplore: { community: null, medium: null },
    skillBriefs: { current: new Map() }, libraryTrigger: { current: null },
  } as unknown as ComponentProps<typeof RouteViewport>;
  return <RouteViewport {...props} {...useStudioDraftBoundary()} />;
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  setCachedCloudDisklessMode(true);
  document.body.append(container);
  root = createRoot(container);
  router = createMemoryRouter([{ path: '*', element: <Workspace /> }], { initialEntries: ['/assets'] });
  account = null;
  error = false;
});
afterEach(async () => {
  await act(async () => root.unmount());
  router.dispose();
  container.remove();
  writeStorage('session', 'om:studio-login-success', null);
  setPrivateSwrIdentity(null);
  setCloudAuthHint(null);
  setCachedCloudDisklessMode(null);
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () => root.render(<RouterProvider router={router} />));
  await act(async () => { await vi.dynamicImportSettled(); });
}
async function confirm(userId: string) {
  await act(async () => {
    account = userId;
    error = false;
    setPrivateSwrIdentity({ userId, workspaceId: 'ws' });
    renderAccount();
  });
  await act(async () => { await vi.dynamicImportSettled(); });
}
const field = () => container.querySelector<HTMLTextAreaElement>('textarea');
async function send() {
  await act(async () => container.querySelector<HTMLButtonElement>('.om-creation-submit-button')?.click());
}

it.each(['401', 'sibling'])('cannot manually send another user’s guest session after %s', async reason => {
  savePersistedStudioDraft(key, draft);
  const pending = reason === '401' ? key : 'sound/music';
  if (pending !== key) savePersistedStudioDraft(pending, { modality: 'audio', prompt: 'Song' });
  armGuestStudioAutoSubmit(pending, draft.model, { ticket: 'redirect', revision: logoutRevision() });
  writeStorage('session', 'om:studio-login-success', JSON.stringify({ ticket: 'redirect', user: 'a', workspace: 'ws' }));
  if (reason === '401') account = 'guest';
  await mount();
  if (reason === '401') {
    expect(field()?.value).toBe(draft.prompt);
    clearGuestStudioAutoSubmit();
  }
  await confirm('b');
  await send();
  await act(async () => root.render(null));
  await mount();
  await send();
  expect(generate).not.toHaveBeenCalled();
  expect(field()?.value).not.toBe(draft.prompt);
  expect(readPersistedStudioDrafts()).toEqual({});
});

it.each([false, true])('cannot manually send a cached private draft before confirmation (error: %s)', async failed => {
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'ws' });
  savePersistedStudioDraft(key, draft);
  error = failed;
  await mount();
  await send();
  expect(generate).not.toHaveBeenCalled();
  expect(field()).toBeNull();
  if (failed) {
    const retry = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Try again');
    await act(async () => retry!.click());
    expect(refresh).toHaveBeenCalledOnce();
  }
  await confirm('a');
  expect(field()?.value).toBe(draft.prompt);
  const original = field();
  account = null;
  await act(async () => renderAccount());
  expect(field()).toBe(original);
  await send();
  expect(generate).not.toHaveBeenCalled();
  await confirm('a');
  await send();
  expect(generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: draft.prompt }));
});

it('does not expose a private draft when the guest hint precedes stale account cleanup', async () => {
  setPrivateSwrIdentity({ userId: 'a', workspaceId: 'ws' });
  savePersistedStudioDraft(key, draft);
  setCloudAuthHint('guest');
  account = 'guest';
  await mount();
  expect(field()).toBeNull();
  await act(async () => { setPrivateSwrIdentity(null); });
  expect(readPersistedStudioDrafts()).toEqual({});
});

it.each(['no receipt', 'matching receipt', 'new workspace'])('retains only eligible guest drafts after cancellation with %s', async scenario => {
  savePersistedStudioDraft(key, draft);
  armGuestStudioAutoSubmit(key, draft.model, { ticket: 'redirect', revision: logoutRevision() });
  if (scenario !== 'no receipt') {
    const workspace = scenario === 'new workspace' ? 'other' : 'ws';
    writeStorage('session', 'om:studio-login-success', JSON.stringify({ ticket: 'redirect', user: 'a', workspace }));
  }
  clearGuestStudioAutoSubmit();
  writeStorage('session', 'om:studio-login-success', null);
  expect(readPersistedStudioDrafts()[key]?.prompt).toBe(draft.prompt);
  await mount();
  await confirm('a');
  expect(generate).not.toHaveBeenCalled();
  const eligible = scenario !== 'new workspace';
  expect(field()?.value).toBe(eligible ? draft.prompt : undefined);
  await send();
  expect(generate).toHaveBeenCalledTimes(eligible ? 1 : 0);
});
