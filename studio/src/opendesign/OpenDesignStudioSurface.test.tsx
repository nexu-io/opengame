// @vitest-environment happy-dom
import { createMemoryRouter, RouterProvider } from 'react-router';
import { CloudTrashDialog } from '../../../packages/opendesign-studio/src/components/cloud/CloudTrashDialog';
import { createDesignCloudClient } from '../../../packages/opendesign-studio/src/providers/design-cloud-client';
import * as designRouter from '../../../packages/opendesign-studio/src/router';
import { registerWorkspaceHistoryBridge } from '../utils/workspaceHistory';
import { useWorkspaceBlocker } from '../router/useWorkspaceBlocker';
import { allowViewerChange } from './designNavigation';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenDesignLocaleProvider } from '../../../packages/opendesign-studio/src/i18n';
import { OPEN_DESIGN_MESSAGES } from '../../../packages/opendesign-studio/src/i18n/messages';
import { designAttachments } from '../../../packages/opendesign-studio/src/platform/design-companion';
import { workbenchHost } from '../../../packages/opendesign-studio/src/platform/hosted-runtime';
import { Dialog } from '../../../packages/opendesign-studio/src/shims/components';
import { SketchEditor } from '../../../packages/opendesign-studio/src/components/SketchEditor';
import { I18nProvider } from '../i18n/I18n';
import { queueSuperAgentHandoff } from '../motion/superAgentHandoff';
import { isLegacyWorkspaceHref, readWorkspacePage, workspacePageHref } from '../motion/workspacePageRouting';
import Surface, { type OpenDesignStudioSurfaceProps } from './OpenDesignStudioSurface';

vi.mock('../motion/superAgentHandoff', () => ({ queueSuperAgentHandoff: vi.fn() }));
vi.mock('../../../packages/opendesign-studio/src/components/cloud/useCloudWorkspaceSession', () => ({
  useCloudWorkspaceSession: () => ({ runtime: null }),
}));

let root: Root;
const navigate = vi.fn();
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function render(props: Partial<OpenDesignStudioSurfaceProps> = {}) {
  await act(async () => root.render(
    <I18nProvider initialLocale="en">
      <Surface catalogOnly projectId={null} scene="prototype" onNavigateDesign={navigate} {...props} />
      <Dialog>Review</Dialog>
    </I18nProvider>,
  ));
}

it.each([
  ['projects', 'projects'],
  ['design-systems', 'systems'],
] as const)('keeps /design/%s in Design Studio and round-trips through workspacePageHref', (slug, expectedScene) => {
  const path = '/design/' + slug;
  const page = readWorkspacePage('', '', path);
  expect(page.designScene).toBe(expectedScene);
  expect(isLegacyWorkspaceHref('', page, path)).toBe(false);
  expect(workspacePageHref(`https://example.test${path}`, { templates: false })).toBe(path);
});

it('follows catalog routes without resetting manual tab selection', async () => {
  const selected = () => document.querySelector('button[aria-pressed="true"]')?.textContent;
  await render({ scene: 'projects' });
  expect(selected()).toContain('Designs');
  await render({ scene: 'systems' });
  expect(selected()).toContain('Design systems');
  await render({ activeScenario: 'prototype' });
  expect(selected()).toContain('Prototype');
  const designs = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'))
    .find(button => button.textContent?.startsWith('Designs'));
  act(() => designs!.click());
  await render({ activeScenario: 'prototype' });
  expect(selected()).toContain('Designs');
  await workbenchHost()!.navigate('/design/design-systems');
  expect(navigate).toHaveBeenLastCalledWith({ scene: 'systems', projectId: null }, false);
  await workbenchHost()!.navigate('/projects');
  expect(navigate).toHaveBeenLastCalledWith({ scene: 'projects', projectId: null }, false);
});

it('updates the surface, portal and live snapshot together', async () => {
  await render();
  const host = workbenchHost()!;
  const listener = vi.fn();
  const unsubscribe = host.subscribe(listener);
  const themes = () => Array.from(document.querySelectorAll<HTMLElement>('.od-cloud-surface'), el => el.dataset.theme);
  expect(themes()).toEqual(['dark', 'dark']);
  await act(async () => { document.documentElement.dataset.theme = 'paper'; });
  expect(themes()).toEqual(['light', 'light']);
  expect(host.snapshot().theme).toBe('light');
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({ theme: 'light' }));
  unsubscribe();
  await act(async () => { delete document.documentElement.dataset.theme; });
  expect(themes()).toEqual(['dark', 'dark']);
  expect(listener).toHaveBeenCalledTimes(1);
});

it('preserves delivery outcomes and queues fallback annotations as a draft', async () => {
  const items = designAttachments({
    kind: 'design_comment_batch_handoff', workspaceId: 'w', projectId: 'p', projectRevision: 'r',
    commentIds: ['c'], prompt: '', items: [{
      commentId: 'c', filePath: 'index.html', body: 'Align', status: 'open', anchor: {},
      authorDisplayName: '', sourceRevision: null, isStale: false, hasPreview: false,
    }],
  }, '');
  for (const result of ['sent', 'attached', false] as const) {
    await render({ onAttachAnnotations: async () => result });
    expect(await workbenchHost()!.onSendToSuperAgent!(items)).toBe(result);
  }
  await render();
  expect(await workbenchHost()!.onSendToSuperAgent!(items)).toBe('attached');
  expect(queueSuperAgentHandoff).toHaveBeenCalledWith(expect.objectContaining({ autoSend: false }));
});

it('explains the Cloud sketch preview limitation using localized messages across all locales', () => {
  for (const locale of Object.keys(OPEN_DESIGN_MESSAGES) as Array<keyof typeof OPEN_DESIGN_MESSAGES>) {
    expect(OPEN_DESIGN_MESSAGES[locale]['fileViewer.sketchUnavailableInCloud']).toBeTruthy();
  }
  act(() => root.render(
    <OpenDesignLocaleProvider locale="zh-CN">
      <SketchEditor />
    </OpenDesignLocaleProvider>,
  ));
  expect(document.body.textContent).toContain(OPEN_DESIGN_MESSAGES['zh-CN']['fileViewer.sketchUnavailableInCloud']);
  act(() => root.render(
    <OpenDesignLocaleProvider locale="en">
      <SketchEditor />
    </OpenDesignLocaleProvider>,
  ));
  expect(document.body.textContent).toContain(OPEN_DESIGN_MESSAGES.en['fileViewer.sketchUnavailableInCloud']);
});

const projectPath = '/design/projects/demo?file=style.css';

it('passes the selected file to the project and scopes it to that project', async () => {
  const route = vi.spyOn(designRouter, 'useRoute');
  const router = createMemoryRouter([{ path: '*', element: (
    <I18nProvider initialLocale="en">
      <Surface projectId="demo" scene="projects" onNavigateDesign={navigate} />
    </I18nProvider>
  ) }], { initialEntries: [projectPath] });
  await act(async () => root.render(<RouterProvider router={router} />));
  expect(route).toHaveReturnedWith({ kind: 'project', projectId: 'demo', fileName: 'style.css' });
  const bridge = vi.fn(async (to: string | number, options?: { replace?: boolean }) => {
    if (typeof to === 'string') await router.navigate(to, options);
  });
  const disconnect = registerWorkspaceHistoryBridge({ navigate: bridge, getLocationState: () => null, getIndex: () => 0 });
  const original = window.location.href;
  try {
    window.history.replaceState(null, '', projectPath);
    await act(async () => designRouter.navigate({ kind: 'project', projectId: 'demo', fileName: 'index.html' }, { replace: true }));
    expect(bridge).toHaveBeenCalledWith('/design/projects/demo?file=index.html', expect.objectContaining({ replace: true }));
    expect(route).toHaveLastReturnedWith({ kind: 'project', projectId: 'demo', fileName: 'index.html' });
  } finally {
    disconnect();
    window.history.replaceState(null, '', original);
  }
  const href = 'https://example.org' + projectPath;
  expect(workspacePageHref(href, {})).toContain('file=style.css');
  expect(workspacePageHref(href, { designScene: 'projects', designProject: null })).not.toContain('file=');
  expect(workspacePageHref('https://example.org/agent/chatA?file=style.css', { superAgent: true, superAgentChat: 'chatB' })).not.toContain('file=');
  router.dispose();
});

it('keeps embedded agent design viewer file selection out of the browser URL', async () => {
  const route = vi.spyOn(designRouter, 'useRoute');
  const bridge = vi.fn(async () => {});
  const disconnect = registerWorkspaceHistoryBridge({ navigate: bridge, getLocationState: () => null, getIndex: () => 0 });
  const router = createMemoryRouter([{ path: '*', element: (
    <I18nProvider initialLocale="en">
      <Surface embedded projectId="demo" scene="projects" onNavigateDesign={navigate} />
    </I18nProvider>
  ) }], { initialEntries: ['/agent/chatA?file=stale.css'] });
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    expect(route).toHaveReturnedWith({ kind: 'project', projectId: 'demo', fileName: null });
    await act(async () => designRouter.navigate({ kind: 'project', projectId: 'demo', fileName: 'about.html' }, { replace: true }));
    expect(bridge).not.toHaveBeenCalled();
    expect(route).toHaveLastReturnedWith({ kind: 'project', projectId: 'demo', fileName: 'about.html' });
  } finally {
    disconnect();
    router.dispose();
  }
});

it.each(['/design/projects', '/design/projects/demo?file=index.html'])('keeps a dirty document on cancelled Back to %s', async target => {
  function Guard() {
    useWorkspaceBlocker({
      enabled: false, actingRef: useRef(false), waitForSaves: async () => {}, onBlockedError: vi.fn(),
      hasDesignDraft: designRouter.hasActiveNavigationGuards,
    });
    return null;
  }
  const guard = vi.fn(() => false);
  const unregister = designRouter.registerNavigationGuard(guard);
  const router = createMemoryRouter([{ path: '*', element: <I18nProvider initialLocale="en"><Guard /></I18nProvider> }],
    { initialEntries: [target, projectPath] });
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => { await router.navigate(-1); });
    expect(guard).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname + router.state.location.search).toBe(projectPath);
    guard.mockReturnValue(true);
    await act(async () => { await router.navigate(-1); });
    expect(router.state.location.pathname + router.state.location.search).toBe(target);
  } finally {
    unregister();
    router.dispose();
  }
});

it('guards switching, new tabs, closing design tabs and closing the pane', () => {
  const unregister = designRouter.registerNavigationGuard(() => false);
  try {
    expect(allowViewerChange('design:a', 'design:a')).toBe(true);
    expect(allowViewerChange('design:a', 'web')).toBe(false);
    expect(allowViewerChange('design:a', 'new')).toBe(false);
    expect(allowViewerChange('design:a', undefined, 'design:b')).toBe(false);
    expect(allowViewerChange('design:a', undefined, 'design:a')).toBe(false);
    expect(allowViewerChange('design:a')).toBe(false);
  } finally {
    unregister();
  }
});

const row = { projectId: 'p', title: 'Demo', workspaceId: 'w', deletedAt: 'stamp', canManageProject: true };
const click = (label: string) => act(async () => {
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
});
async function trash() {
  const changed = vi.fn();
  const client = createDesignCloudClient('w');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ projects: [row] }));
  await act(async () => root.render(<CloudTrashDialog client={client} onChanged={changed} onClose={vi.fn()} />));
  return changed;
}

it.each([['Restore Demo', 'restore'], ['Delete Demo permanently', 'delete']])('runs %s with the exact trash timestamp', async (label, action) => {
  const changed = await trash();
  await click(label);
  expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining('/projects/p/' + action), expect.objectContaining({
    method: 'POST', body: JSON.stringify({ workspaceId: 'w', deletedAt: 'stamp' }), signal: expect.any(AbortSignal),
  }));
  expect(changed).toHaveBeenCalledOnce();
  expect(document.body.textContent).not.toContain('Demo');
});

it('refreshes stale trash timestamps and keeps the conflict visible', async () => {
  const changed = await trash();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { code: 'CONFLICT', message: 'Entry changed' } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ projects: [{ ...row, deletedAt: 'fresh' }] }));
  await click('Restore Demo');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Entry changed');
  expect(changed).not.toHaveBeenCalled();
  await click('Restore Demo');
  expect(vi.mocked(fetch).mock.lastCall?.[1]?.body).toContain('fresh');
});

it.each(['close', 'unmount'])('ignores a late restore after %s', async method => {
  const changed = await trash();
  let resolve!: (response: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await click('Restore Demo');
  if (method === 'close') act(() => { Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Close')!.click(); });
  else act(() => root.render(null));
  expect(vi.mocked(fetch).mock.lastCall?.[1]?.signal?.aborted).toBe(true);
  await act(async () => resolve(Response.json({})));
  expect(changed).not.toHaveBeenCalled();
});
