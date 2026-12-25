import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../web/src/api/client';
import { ProviderSetupModal } from '../../web/src/components/modals/ProviderSetupModal';
import { switchWorkspace } from '../../web/src/api/cloud';
import { initializeStore, useAppStore } from '../../web/src/store/useAppStore';
import { InteractiveHubComposer } from '../../web/src/components/interactive/InteractiveHubComposer';
import { InteractiveHubView, ScriptImport } from '../../web/src/components/interactive/InteractiveHubView';
import {
  MAX_SCRIPT_FILE_BYTES,
  ScriptImportDialog,
} from '../../web/src/components/interactive/ScriptImportDialog';
import { launchCloudPrompt } from '../../web/src/components/home/cloudLaunch';

vi.mock('../../web/src/components/home/cloudLaunch', () => ({ launchCloudPrompt: vi.fn() }));
let container: HTMLElement;
let root: Root;
let app: ReturnType<typeof initializeStore>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  app = initializeStore({ get: () => null, set() {} });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  app.dispose();
  switchWorkspace();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount(workspace: string) {
  act(() => root.render(null));
  switchWorkspace(workspace);
  act(() => root.render(createElement(MemoryRouter, {}, createElement(InteractiveHubComposer, {
    zh: false, busy: false, setCreating() {}, onImport() {},
  }))));
}
function select(file: File, scope: ParentNode = container) {
  const input = scope.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

it('restores only the original workspace draft and ignores a stale success after remount', async () => {
  const ack = Promise.withResolvers<void>();
  vi.mocked(launchCloudPrompt).mockImplementationOnce(async options => { await ack.promise; options.onSuccess(); })
    .mockImplementationOnce(async options => options.onSuccess());
  mount('first');
  const textarea = () => container.querySelector('textarea')!;
  const send = () => container.querySelector<HTMLButtonElement>('[data-testid="interactive-composer-launch"]')!.click();
  const file = new File(['opening'], 'opening.txt', { type: 'text/plain' });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), 'Mystery');
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => select(file));
  act(send);
  expect(launchCloudPrompt).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Mystery', files: [file] }));
  mount('second');
  expect(textarea().value).toBe('');
  expect(container.textContent).not.toContain(file.name);
  mount('first');
  expect(textarea().value).toBe('Mystery');
  expect(container.textContent).toContain(file.name);
  await act(async () => ack.resolve());
  await act(async () => send());
  expect(vi.mocked(launchCloudPrompt).mock.calls[1][0].files![0]).toBe(file);
  mount('first');
  expect(textarea().value).toBe('');
  expect(container.textContent).not.toContain(file.name);
});

it('marks composer settings as active only while open', () => {
  mount('settings');
  const trigger = container.querySelector<HTMLButtonElement>('.otv-composer-settings-btn')!;
  act(() => trigger.click());
  expect(trigger.classList.contains('is-open')).toBe(true);
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(trigger.classList.contains('is-open')).toBe(false);
});

const EXPECTED_SCRIPT_ACCEPT = '.txt,.md,.markdown,text/plain,text/markdown,text/x-markdown';

it.each([true, false])('shows script format/size hints and rejects invalid scripts before reading (zh=%s)', async zh => {
  act(() => root.render(createElement(ScriptImport, { zh, busy: false, onImport() {} })));
  const hint = container.querySelector('[data-testid="interactive-script-hint"]');
  expect(hint?.textContent).toMatch(/\.txt.*\.md.*\.markdown/);
  expect(hint?.textContent).toContain('2 MB');
  expect(hint?.textContent).toContain(zh ? '支持' : 'Supports');
  const input = container.querySelector<HTMLInputElement>('[data-testid="interactive-script-file"]')!;
  expect(input.accept).toBe(EXPECTED_SCRIPT_ACCEPT);
  expect(input.getAttribute('aria-describedby')).toBe(hint?.id);
  const typeAlertPattern = zh ? /请选择.*\.txt.*\.md/ : /Choose a plain-text.*\.txt.*\.md/i;
  const sizeAlertPattern = zh ? /剧本文件不能超过 2 MB/ : /must be 2 MB or smaller/i;
  for (const [name, size, type, pattern] of [
    ['scene.pdf', 10, 'application/pdf', typeAlertPattern],
    ['scene.md', MAX_SCRIPT_FILE_BYTES + 1, '', sizeAlertPattern],
    ['scene.txt', 20, 'image/png', typeAlertPattern],
  ] as const) {
    const text = vi.fn(async () => 'not a script');
    await act(async () => select({ name, size, type, text } as File));
    expect(text).not.toHaveBeenCalled();
    expect(container.querySelector('[role=alert]')?.textContent).toMatch(pattern);
  }
  await act(async () => select({ name: 'scene.MD', size: MAX_SCRIPT_FILE_BYTES, type: 'text/markdown', text: async () => 'Scene' } as File));
  expect(container.querySelector('textarea')!.value).toBe('Scene');
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it.each([true, false])('exposes accept filter and upfront format/size hint in ScriptImportDialog (zh=%s)', async zh => {
  act(() => root.render(createElement(ScriptImportDialog, { zh, busy: false, onClose() {}, onImport() {} })));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const hint = dialog.querySelector('[data-testid="interactive-script-hint"]');
  expect(hint?.textContent).toMatch(/\.txt.*\.md.*\.markdown/);
  expect(hint?.textContent).toContain('2 MB');
  expect(hint?.textContent).toContain(zh ? '支持' : 'Supports');
  const input = dialog.querySelector<HTMLInputElement>('[data-testid="interactive-script-file"]')!;
  expect(input.accept).toBe(EXPECTED_SCRIPT_ACCEPT);
  expect(input.getAttribute('aria-describedby')).toBe(hint?.id);
  const trigger = dialog.querySelector<HTMLButtonElement>('button[aria-describedby]')!;
  expect(trigger.getAttribute('aria-describedby')).toBe(hint?.id);
  const oversizedText = vi.fn(async () => 'too big');
  await act(async () => select({ name: 'huge.txt', size: MAX_SCRIPT_FILE_BYTES + 1, type: 'text/plain', text: oversizedText } as File, dialog));
  expect(oversizedText).not.toHaveBeenCalled();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(zh ? /剧本文件不能超过 2 MB/ : /must be 2 MB or smaller/i);
  const badExtText = vi.fn(async () => 'bad');
  await act(async () => select({ name: 'script.docx', size: 128, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: badExtText } as File, dialog));
  expect(badExtText).not.toHaveBeenCalled();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(zh ? /请选择.*\.txt.*\.md/ : /Choose a plain-text.*\.txt.*\.md/i);
});

it('disables creation in read-only workspaces while keeping template browsing available', async () => {
  switchWorkspace('viewer');
  useAppStore.setState({ accountStatus: { signedIn: true, mode: 'opendesign', workspaceRole: 'viewer' } });
  await act(async () => root.render(createElement(MemoryRouter, {}, createElement(InteractiveHubView))));
  const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="interactive-${id}"]`)!;
  for (const id of ['create-blank', 'open-canvas', 'open-script-dialog', 'composer-launch']) {
    expect(button(id).disabled, id).toBe(true);
  }
  expect(container.querySelector<HTMLButtonElement>('button[data-testid^="interactive-template-"]')!.disabled).toBe(true);
  expect(button('refresh-templates').disabled).toBe(false);
});

function Setup() {
  const modal = useAppStore(state => state.modal);
  return modal?.kind === 'provider-setup' ? createElement(ProviderSetupModal, { pendingAction: modal.pendingAction }) : null;
}

it('resumes only the failed file from the composer after dismissing provider setup', async () => {
  switchWorkspace();
  const create = vi.spyOn(api, 'createProject').mockImplementation(async input => ({
    project: { ...input, id: 'p', activeCanvasId: 'c', canvases: [{ id: 'c' }] }, canvas: { id: 'c' },
  }));
  const upload = vi.spyOn(api, 'uploadAsset').mockImplementation(async (_, file) => {
    if (upload.mock.calls.length === 2) throw Error('offline');
    return { name: file.name };
  });
  const start = vi.fn(async () => true);
  useAppStore.setState({
    bootstrapped: true, accountStatus: { signedIn: false, mode: 'opendesign' },
    providers: [{ id: 'od', kind: 'opendesign-account', enabled: true }],
    loadSessions: async () => {}, refreshProjectAssets: async () => {}, startAgentTurn: start,
  });
  act(() => root.render(createElement(MemoryRouter, {}, createElement(InteractiveHubComposer, {
    zh: false, busy: false, setCreating() {}, onImport() {},
  }), createElement(Setup))));
  const files = ['opening.txt', 'ending.txt'].map(name => new File(['story'], name, { type: 'text/plain' }));
  for (const file of files) act(() => select(file));
  const send = () => container.querySelector<HTMLButtonElement>('[data-testid="interactive-composer-launch"]')!.click();
  await act(async () => send());
  expect(useAppStore.getState().modal?.kind).toBe('provider-setup');
  act(() => useAppStore.setState({
    accountStatus: { signedIn: true, mode: 'opendesign' }, modelsStatus: 'ready', modelsLoaded: true,
    models: [{ id: 'od-text', displayName: 'Text', providerId: 'od', modality: 'text', providerKind: 'opendesign-account' }],
  }));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="provider-setup-continue-btn"]')!.click());
  expect(upload).toHaveBeenCalledTimes(2);
  expect(start).not.toHaveBeenCalled();
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(container.textContent).toContain(files[0].name);
  await act(async () => send());
  expect.soft(create).toHaveBeenCalledTimes(1);
  expect.soft(upload.mock.calls.map(([id, file]) => [id, file.name])).toEqual([
    ['p', 'opening.txt'], ['p', 'ending.txt'], ['p', 'ending.txt'],
  ]);
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0][2].attachments).toEqual(files.map(file => ({ name: file.name })));
  expect(container.textContent).not.toContain(files[0].name);
});
