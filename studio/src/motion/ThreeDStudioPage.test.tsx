// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LibraryAsset } from '../../../shared/asset-library';

const format = (text: string, values?: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? ''));
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: format, formatNumber: (value: number) => String(value), locale: 'en' }) }));
vi.mock('./ModelAssetPreview', () => ({ ModelAssetPreview: ({ src }: { src: string }) => <div data-model-preview={src} /> }));
vi.mock('./StudioTemplateShelf', () => ({ StudioTemplateShelf: () => <section data-template-shelf /> }));
vi.mock('./exploreTracking', () => ({ reportCreativeClick: vi.fn(), reportCreativePageView: vi.fn() }));
vi.mock('./monetization/monetizationGateBus', () => ({ detectMonetizationGateFromError: () => null, openMonetizationGate: vi.fn() }));
const chrome = { openInSuperAgent: vi.fn(), openAssets: vi.fn(), openAccountSettings: vi.fn() };
vi.mock('./WorkspaceChromeContext', () => ({ useOptionalWorkspaceChrome: () => chrome }));
const upload = vi.fn();
vi.mock('./assetClient', () => ({ uploadLibraryAsset: (file: File) => upload(file) }));
const client = vi.hoisted(() => ({ loadThreeDModels: vi.fn(), runThreeDGeneration: vi.fn(), listThreeDAssets: vi.fn() }));
vi.mock('./threeDStudioClient', async importOriginal => ({ ...await importOriginal<object>(), ...client }));

const { ThreeDStudioPage } = await import('./ThreeDStudioPage');

const model = { id: 'opendesign:tripo-3.0', modelId: 'tripo-3.0', label: 'Tripo 3.0', provider: 'opendesign' };
const glb = (id: string): LibraryAsset => ({ id, name: 'Magic sword', modality: '3d', createdAt: 1, updatedAt: 1, currentVersionId: `${id}-v1`, versions: [
  { id: `${id}-v1`, createdAt: 1, source: 'generated', filename: 'sword.glb', mimeType: 'model/gltf-binary', bytes: 2_097_152, sha256: 'x', references: [] },
] });
const image = (index: number): LibraryAsset => ({ id: `img-${index}`, name: `view-${index}.png`, modality: 'image', createdAt: 1, updatedAt: 1, currentVersionId: `img-${index}-v1`, versions: [] });

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  client.loadThreeDModels.mockResolvedValue({ models: [model], setupRequired: false });
  client.listThreeDAssets.mockResolvedValue([]);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const render = async () => { await act(async () => root.render(<ThreeDStudioPage />)); };
const button = (text: string) => [...container.querySelectorAll('button')].find(node => node.textContent?.includes(text));
const generateButton = () => button('Generate 3D model') ?? button('Generating…')!;
const radio = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(node => node.textContent?.startsWith(label))!;
const typePrompt = async (value: string) => {
  const field = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const addImages = async (count: number) => {
  const files = Array.from({ length: count }, (_, index) => new File(['x'], `view-${index}.png`, { type: 'image/png' }));
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
};

it('generates a GLB from one sentence, shows it turning, and hands it to the game agent or a download', async () => {
  client.runThreeDGeneration.mockResolvedValue({ asset: glb('mesh-1'), version: { id: 'mesh-1-v1' }, mediaUrl: '', result: { triangles: 4800, bytes: 2_097_152 } });
  await render();
  expect(generateButton().disabled).toBe(true);
  await typePrompt('A glowing magic sword');
  await act(async () => radio('Prop').click());
  expect(generateButton().disabled).toBe(false);
  await act(async () => generateButton().click());

  expect(client.runThreeDGeneration).toHaveBeenCalledWith(expect.objectContaining({
    prompt: 'A glowing magic sword', references: [], model: model.id, quality: 'prop-low', motion: 'none',
  }));
  expect(container.querySelector('[data-model-preview]')?.getAttribute('data-model-preview')).toContain('/assets/mesh-1/versions/mesh-1-v1/');
  expect(container.querySelector('.om-3d-result-facts')?.textContent).toBe('4800 faces · 2 MB');
  const download = container.querySelector<HTMLAnchorElement>('.om-3d-result a[download]')!;
  expect(download.getAttribute('download')).toBe('Magic sword.glb');
  expect(download.getAttribute('href')).toContain('/assets/mesh-1/versions/mesh-1-v1/');

  await act(async () => button('Use in my game')!.click());
  expect(chrome.openInSuperAgent).toHaveBeenCalledWith(expect.objectContaining({
    mode: 'game', newChat: true, autoSend: false,
    attachments: [expect.objectContaining({ kind: 'asset', id: 'mesh-1', versionId: 'mesh-1-v1', modality: '3d' })],
    hiddenInstructions: expect.stringContaining('/motion-api/assets/mesh-1/versions/mesh-1-v1/media'),
  }));
});

it('turns motions off for multiview input and asks for rigging only with one image', async () => {
  let next = 0;
  upload.mockImplementation(async () => image(next++));
  client.runThreeDGeneration.mockResolvedValue({ asset: glb('mesh-2'), version: { id: 'mesh-2-v1' }, mediaUrl: '' });
  await render();
  await addImages(1);
  await act(async () => radio('Combat').click());
  expect(radio('Combat').getAttribute('aria-checked')).toBe('true');
  expect(container.textContent).toContain('Adding motions runs 2 more steps');

  await addImages(1);
  expect(radio('Combat').disabled).toBe(true);
  expect(radio('No motion').getAttribute('aria-checked')).toBe('true');
  expect(container.textContent).toContain('Motions work with at most 1 image.');
  await act(async () => generateButton().click());
  expect(client.runThreeDGeneration).toHaveBeenCalledWith(expect.objectContaining({
    motion: 'none', references: [{ assetId: 'img-0', versionId: 'img-0-v1' }, { assetId: 'img-1', versionId: 'img-1-v1' }],
  }));
});

it('retries an interrupted run with the same request id so the model is not paid twice', async () => {
  client.runThreeDGeneration.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ asset: glb('mesh-3'), version: { id: 'mesh-3-v1' }, mediaUrl: '' })
    .mockResolvedValueOnce({ asset: glb('mesh-4'), version: { id: 'mesh-4-v1' }, mediaUrl: '' });
  await render();
  await typePrompt('A wooden cabin');
  await act(async () => generateButton().click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('you will not be charged twice');

  await act(async () => button('Retry')!.click());
  const [first, retry] = client.runThreeDGeneration.mock.calls.map(([request]) => request.requestId);
  expect(retry).toBe(first);
  await act(async () => generateButton().click());
  expect(client.runThreeDGeneration.mock.calls[2]![0].requestId).not.toBe(first);
});

it('asks the user to sign in when no 3D model is available', async () => {
  client.loadThreeDModels.mockResolvedValue({ models: [], setupRequired: true });
  await render();
  await typePrompt('A wooden cabin');
  expect(generateButton().disabled).toBe(true);
  expect(container.textContent).toContain('Sign in with OpenDesign to use Tripo.');
  await act(async () => button('Sign in with OpenDesign')!.click());
  expect(chrome.openAccountSettings).toHaveBeenCalledOnce();
});

it('retries the failed request itself even after the inputs changed', async () => {
  client.runThreeDGeneration.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ asset: glb('mesh-5'), version: { id: 'mesh-5-v1' }, mediaUrl: '' });
  await render();
  await typePrompt('A wooden cabin');
  await act(async () => generateButton().click());
  await typePrompt('A stone tower');
  await act(async () => radio('Main character').click());
  await act(async () => button('Retry')!.click());
  const [first, retry] = client.runThreeDGeneration.mock.calls.map(([request]) => request);
  expect(retry).toEqual(first);
});

it('offers motions only on Tripo models and picks Tripo by default', async () => {
  const hunyuan = { id: 'opendesign:hy-3d-3.6', modelId: 'hy-3d-3.6', label: 'Hunyuan 3D', provider: 'opendesign' };
  client.loadThreeDModels.mockResolvedValue({ models: [hunyuan, model], setupRequired: false });
  client.runThreeDGeneration.mockResolvedValue({ asset: glb('mesh-6'), version: { id: 'mesh-6-v1' }, mediaUrl: '' });
  await render();
  await typePrompt('A knight');
  await act(async () => radio('Combat').click());
  await act(async () => generateButton().click());
  expect(client.runThreeDGeneration).toHaveBeenLastCalledWith(expect.objectContaining({ model: model.id, motion: 'mixamo-combat' }));
});

it('starts a fresh request after the server ends the run, so a retry is not refused', async () => {
  client.runThreeDGeneration.mockRejectedValueOnce(Object.assign(new Error('task ended in terminal state'), { status: 500 }))
    .mockResolvedValueOnce({ asset: glb('mesh-7'), version: { id: 'mesh-7-v1' }, mediaUrl: '' });
  await render();
  await typePrompt('A wooden cabin');
  await act(async () => generateButton().click());
  await act(async () => button('Retry')!.click());
  const [first, retry] = client.runThreeDGeneration.mock.calls.map(([request]) => request);
  expect(retry.requestId).not.toBe(first.requestId);
  expect({ ...retry, requestId: '' }).toEqual({ ...first, requestId: '' });
});
