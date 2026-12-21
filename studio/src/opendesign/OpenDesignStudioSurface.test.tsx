// @vitest-environment happy-dom
import { act } from 'react';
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
