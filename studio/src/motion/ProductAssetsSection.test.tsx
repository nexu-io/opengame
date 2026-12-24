// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { saveProduct, type StudioProduct } from '../scenario/productLibrary';
import { consumePendingAdsProductSelection, setPendingAdsProductSelection } from '../scenario/productStore';
import { safeLocalStorage } from '../utils/safeStorage';
import {
  ProductAssetsGrid,
  ProductAssetsRow,
  openMarketingStudioWithProduct,
  useProductAssetsController,
} from './ProductAssetsSection';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function sampleProduct(id: string, name: string, overrides: Partial<StudioProduct> = {}): StudioProduct {
  return {
    id,
    name,
    url: 'https://shop.example.com/musk',
    description: 'Clean botanical body lotion',
    images: [
      { assetId: `${id}-a1`, versionId: `${id}-v1`, name: 'front.png' },
      { assetId: `${id}-a2`, versionId: `${id}-v2`, name: 'back.png' },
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

function Harness({ view, query = '' }: { view: 'row' | 'grid'; query?: string }) {
  const toast = { showToast: vi.fn() };
  const ctrl = useProductAssetsController(true, toast);
  return view === 'row' ? (
    <ProductAssetsRow
      data={ctrl.data}
      deletingId={ctrl.deletingId}
      onViewAll={vi.fn()}
      onEdit={ctrl.openEdit}
      onDelete={ctrl.remove}
      onUseInAds={ctrl.useInAds}
    />
  ) : (
    <ProductAssetsGrid
      data={ctrl.data}
      query={query}
      deletingId={ctrl.deletingId}
      onAdd={ctrl.openAdd}
      onEdit={ctrl.openEdit}
      onDelete={ctrl.remove}
      onUseInAds={ctrl.useInAds}
    />
  );
}

beforeEach(() => {
  safeLocalStorage()?.clear();
  setPendingAdsProductSelection(null);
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

describe('ProductAssetsSection', () => {
  it('renders saved products in the All row and Products grid, filters by query, and supports reuse and delete', async () => {
    saveProduct(sampleProduct('prod-1', 'White Musk Lotion'));
    saveProduct(sampleProduct('prod-2', 'Matcha Ceramic Set', { url: '', description: 'Handcrafted tea kit' }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <Harness view="row" />
        </I18nProvider>,
      );
    });
    await flush();

    const row = container.querySelector('.om-asset-products')!;
    expect(row).toBeTruthy();
    expect(row.querySelector('h2')?.textContent).toBe('Products');
    expect(row.textContent).toContain('White Musk Lotion');
    expect(row.textContent).toContain('2 photos');

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <Harness view="grid" query="matcha" />
        </I18nProvider>,
      );
    });
    await flush();

    expect(container.querySelector('[data-product-asset="prod-2"]')).toBeTruthy();
    expect(container.querySelector('[data-product-asset="prod-1"]')).toBeNull();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <Harness view="grid" />
        </I18nProvider>,
      );
    });
    await flush();

    expect(container.querySelector('[data-product-library-add]')).toBeTruthy();
    const useButtons = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Use in Marketing Studio"]')];
    expect(useButtons.length).toBeGreaterThan(0);

    // Click the actual "Use in Marketing Studio" action button on the tile.
    await act(async () => { useButtons[0].click(); });
    expect(new URL(location.href).pathname).toBe('/studios/ads');
    expect(consumePendingAdsProductSelection()?.id).toBe('prod-2');

    openMarketingStudioWithProduct(sampleProduct('prod-1', 'White Musk Lotion'));
    expect(consumePendingAdsProductSelection()?.id).toBe('prod-1');

    const deleteButtons = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Delete product"]')];
    await act(async () => { deleteButtons[0].click(); });
    await flush();
    expect(container.querySelectorAll('[data-product-asset]').length).toBe(1);
  });

  it('shows the empty state when no saved products exist', async () => {
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <Harness view="grid" />
        </I18nProvider>,
      );
    });
    await flush();

    expect(container.textContent).toContain('No products yet');
    expect(container.textContent).toContain('Add a product');
  });
});
