// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { designAttachments } from '../../../packages/opendesign-studio/src/platform/design-companion';
import { workbenchHost } from '../../../packages/opendesign-studio/src/platform/hosted-runtime';
import { Dialog } from '../../../packages/opendesign-studio/src/shims/components';
import { SketchEditor } from '../../../packages/opendesign-studio/src/components/SketchEditor';
import { I18nProvider } from '../i18n/I18n';
import { queueSuperAgentHandoff } from '../motion/superAgentHandoff';
import { isLegacyWorkspaceHref, readWorkspacePage } from '../motion/workspacePageRouting';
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

it.each(['projects', 'design-systems'])('keeps /design/%s in Design Studio', slug => {
  const path = '/design/' + slug;
  const page = readWorkspacePage('', '', path);
  expect(page.designScene).toBeTruthy();
  expect(isLegacyWorkspaceHref('', page, path)).toBe(false);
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
    await render({ onAttachAnnotations: () => result });
    expect(workbenchHost()!.onSendToSuperAgent!(items)).toBe(result);
  }
  await render();
  expect(workbenchHost()!.onSendToSuperAgent!(items)).toBe('attached');
  expect(queueSuperAgentHandoff).toHaveBeenCalledWith(expect.objectContaining({ autoSend: false }));
});

it('explains the Cloud sketch preview limitation', () => {
  act(() => root.render(<SketchEditor />));
  expect(document.body.textContent).toContain('Interactive Excalidraw preview is unavailable in Cloud. Open Code to inspect the JSON or export the project.');
});
