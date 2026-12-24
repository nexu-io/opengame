// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAsset } from '../../../shared/asset-library';
import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';
import { I18nProvider } from '../i18n/I18n';
import { uploadLibraryAsset } from '../motion/assetClient';
import { WorkspaceChromeContext } from '../motion/WorkspaceChromeContext';
import { safeLocalStorage } from '../utils/safeStorage';
import { saveProduct, type StudioProduct } from './productLibrary';
import { currentStudioProducts, setPendingAdsProductSelection } from './productStore';
import { ScenarioHub } from './ScenarioHub';

vi.mock('../motion/assetClient', () => ({
  uploadLibraryAsset: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function uploadedAsset(id: string, name: string): LibraryAsset {
  return {
    id,
    name,
    modality: 'image',
    createdAt: 1,
    updatedAt: 1,
    currentVersionId: `ver-${id}`,
    versions: [{
      id: `ver-${id}`,
      createdAt: 1,
      source: 'upload',
      filename: `${name}.png`,
      mimeType: 'image/png',
      bytes: 128,
      sha256: 'a'.repeat(64),
      references: [],
    }],
  };
}

function savedProduct(id: string, name: string, overrides: Partial<StudioProduct> = {}): StudioProduct {
  return {
    id,
    name,
    url: 'https://example.com/product',
    description: 'Lightweight merino wool sneaker',
    images: [
      { assetId: `${id}-img-1`, versionId: `${id}-v1`, name: `${name} front` },
      { assetId: `${id}-img-2`, versionId: `${id}-v2`, name: `${name} side` },
    ],
    createdAt: Date.now(),
    ...overrides,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  safeLocalStorage()?.clear();
  setPendingAdsProductSelection(null);
  vi.mocked(uploadLibraryAsset).mockReset();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ runs: [], nextOffset: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  safeLocalStorage()?.clear();
  setPendingAdsProductSelection(null);
  vi.restoreAllMocks();
});

describe('ScenarioHub product asset library integration', () => {
  it('opens My products dialog from + Product, lets users add a product, and reuses saved products', async () => {
    const existing = savedProduct('prod-existing', 'Allbirds Runner');
    saveProduct(existing);
    vi.mocked(uploadLibraryAsset).mockResolvedValue(uploadedAsset('asset-new', 'Ceramide Serum'));
    const openInSuperAgent = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <WorkspaceChromeContext.Provider
            value={{
              openHome: vi.fn(),
              openAccountSettings: vi.fn(),
              openInSuperAgent,
            }}
          >
            <ScenarioHub
              category={null}
              active
              onCategory={vi.fn()}
              onOpenScenario={vi.fn()}
            />
          </WorkspaceChromeContext.Provider>
        </I18nProvider>,
      );
    });
    await flush();

    // Open product picker dialog from the composer "+ Product" button.
    const trigger = container.querySelector<HTMLButtonElement>('[data-hero-product-trigger]')!;
    expect(trigger).toBeTruthy();
    await act(async () => { trigger.click(); });
    await flush();

    expect(document.querySelector('[data-product-dialog="list"]')).toBeTruthy();
    expect(document.querySelector(`[data-product-item="${existing.id}"]`)?.textContent).toContain('Allbirds Runner');

    // Add a new product inside the dialog.
    const addBtn = document.querySelector<HTMLButtonElement>('[data-product-add]')!;
    await act(async () => { addBtn.click(); });
    await flush();
    expect(document.querySelector('[data-product-dialog="add"]')).toBeTruthy();

    const fileInput = document.querySelector<HTMLInputElement>('.om-studio-product-media input[type="file"]')!;
    const file = new File(['png'], 'ceramide-serum.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    // Name is auto-populated from the uploaded file; save persists to My products and attaches to composer.
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Save product')!;
    await act(async () => { saveBtn.click(); });
    await flush();

    expect(currentStudioProducts().some(item => item.name === 'Ceramide Serum')).toBe(true);
    expect(container.querySelector('[data-product-chip]')?.textContent).toContain('Ceramide Serum');

    // Reopen picker and switch to the previously saved multi-photo product.
    await act(async () => { trigger.click(); });
    await flush();
    const existingCard = document.querySelector<HTMLButtonElement>(`[data-product-item="${existing.id}"]`)!;
    await act(async () => { existingCard.click(); });
    await flush();

    expect(container.querySelector('[data-product-chip]')?.textContent).toContain('Allbirds Runner');
    expect(container.querySelector('[data-product-chip]')?.textContent).toContain('2 photos');

    // Submitting passes structured product context (all photos + URL + selling points) to Super Agent.
    const submitBtn = container.querySelector<HTMLButtonElement>('.om-sume-submit-btn')!;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect(openInSuperAgent).toHaveBeenCalledTimes(1);
    const payload = openInSuperAgent.mock.calls[0][0] as SuperAgentHandoffPayload;
    const productAttachments = (payload.attachments ?? []).filter(item => item.kind === 'product');
    expect(productAttachments).toHaveLength(1);
    expect(productAttachments[0].id).toBe('prod-existing');
    expect(productAttachments[0].title).toBe('Allbirds Runner');
    expect(productAttachments[0].productUrl).toBe('https://example.com/product');
    expect(productAttachments[0].productDescription).toBe('Lightweight merino wool sneaker');
    expect(productAttachments[0].productImages?.map(item => item.assetId)).toEqual(['prod-existing-img-1', 'prod-existing-img-2']);
    expect(payload.hiddenInstructions).toContain('Allbirds Runner');
    expect(payload.hiddenInstructions).toContain('https://example.com/product');
  });

  it('persists dropped or pasted product photos into My products so they remain selectable later', async () => {
    vi.mocked(uploadLibraryAsset).mockResolvedValue(uploadedAsset('asset-drop', 'Linen Jacket'));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ScenarioHub
            category={null}
            active
            onCategory={vi.fn()}
            onOpenScenario={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush();

    const textarea = container.querySelector<HTMLTextAreaElement>('.om-sume-composer-input')!;
    const file = new File(['png'], 'linen-jacket.png', { type: 'image/png' });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
        files: [file],
      },
    });
    await act(async () => { textarea.dispatchEvent(pasteEvent); });
    await flush();

    // Persisted into My products and visible when opening the picker.
    const saved = currentStudioProducts();
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('Linen Jacket');
    expect(saved[0].images).toEqual([{ assetId: 'asset-drop', versionId: 'ver-asset-drop', name: 'Linen Jacket' }]);

    const trigger = container.querySelector<HTMLButtonElement>('[data-hero-product-trigger]')!;
    await act(async () => { trigger.click(); });
    await flush();
    expect(document.querySelector(`[data-product-item="${saved[0].id}"]`)?.textContent).toContain('Linen Jacket');
  });

  it('pre-selects a product queued from Workspace Assets on mount', async () => {
    const queued = savedProduct('prod-queued', 'Matcha Whisk Set');
    setPendingAdsProductSelection(queued);

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ScenarioHub
            category={null}
            active
            onCategory={vi.fn()}
            onOpenScenario={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush();

    expect(container.querySelector('[data-product-chip="prod-queued"]')?.textContent).toContain('Matcha Whisk Set');
  });
});
