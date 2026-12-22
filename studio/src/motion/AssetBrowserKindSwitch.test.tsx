// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAsset } from '../../../shared/asset-library';
import { invalidateAssetListCache } from './assetCache';
import { useAssetBrowser, type AssetKind } from './AssetBrowser';

const mocks = vi.hoisted(() => ({
  assetRequest: vi.fn(),
}));

vi.mock('./assetClient', () => ({
  assetRequest: mocks.assetRequest,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function makeAsset(id: string, modality: 'video' | 'image'): LibraryAsset {
  return {
    id,
    name: `${modality}-${id}`,
    modality,
    source: 'generated',
    createdAt: '2026-12-22T00:00:00Z',
    updatedAt: '2026-12-22T00:00:00Z',
    activeVersionId: 'v1',
    versions: [{ id: 'v1', mimeType: modality === 'video' ? 'video/mp4' : 'image/png', sizeBytes: 100 }],
  } as unknown as LibraryAsset;
}

function Probe({ kind }: { kind: AssetKind }) {
  const browser = useAssetBrowser({ kind, active: true });
  return (
    <div>
      <span data-testid="loading">{String(browser.loading)}</span>
      <span data-testid="total">{browser.data ? String(browser.data.total) : 'none'}</span>
      <span data-testid="ids">{browser.data ? browser.data.assets.map(a => a.id).join(',') : 'none'}</span>
    </div>
  );
}

beforeEach(() => {
  invalidateAssetListCache();
  mocks.assetRequest.mockReset();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  invalidateAssetListCache();
});

describe('OPEND-8532 useAssetBrowser kind-tab switch stale-data guard', () => {
  it('hides stale video assets from the All tab while the Images tab request is in flight', async () => {
    let resolveImages!: (value: unknown) => void;
    mocks.assetRequest.mockImplementation((args: { modality?: string }) => {
      if (args.modality === 'image') {
        return new Promise(resolve => { resolveImages = resolve; });
      }
      return Promise.resolve({
        assets: [makeAsset('vid-1', 'video')],
        total: 822,
        nextOffset: 40,
      });
    });

    await act(async () => {
      root.render(<Probe kind="all" />);
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('vid-1');
    expect(container.querySelector('[data-testid="total"]')?.textContent).toBe('822');

    // Switch to Images tab while image request is still pending: stale video list must NOT linger.
    await act(async () => {
      root.render(<Probe kind="image" />);
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(mocks.assetRequest).toHaveBeenCalledWith(expect.objectContaining({ action: 'list', modality: 'image' }));
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('true');
    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('none');
    expect(container.querySelector('[data-testid="total"]')?.textContent).toBe('none');

    // Once Images resolves, image assets render cleanly.
    await act(async () => {
      resolveImages({
        assets: [makeAsset('img-1', 'image')],
        total: 14,
        nextOffset: null,
      });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('false');
    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('img-1');
    expect(container.querySelector('[data-testid="total"]')?.textContent).toBe('14');
  });
});
