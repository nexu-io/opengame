import assert from 'node:assert/strict';
import test from 'node:test';
import { switchWorkspace } from '../web/src/api/cloud.ts';
import {
  MAX_PERSISTED_SIGNED_ENTRIES,
  SIGNED_ASSET_STORAGE_PREFIX,
  assetItem,
  seedSignedAssetUrls,
  signedUrl,
  type AssetRow,
} from '../web/src/api/cloudAssetCache.ts';
import { signAssets } from '../web/src/api/cloudAssets.ts';

function installMemorySessionStorage() {
  const store = new Map<string, string>();
  let throwOnSet = false;
  const storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    key(index: number) { return [...store.keys()][index] ?? null; },
    getItem(key: string) { return store.get(key) ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) {
      if (throwOnSet) throw new Error('QuotaExceededError');
      store.set(key, value);
    },
  } as unknown as Storage;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true });
  return {
    store,
    setThrowOnSet(next: boolean) { throwOnSet = next; },
    restore() {
      if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    },
  };
}

test('seedSignedAssetUrls caches presigned https URLs and returns only unsigned rows (OPEND-8412)', () => {
  switchWorkspace('ws_test_8412');
  try {
    const signedRow: AssetRow = {
      projectId: 'proj-1',
      assetId: '62e05806-cb43-45c4-ab8e-685d3dd0047c',
      relativePath: '62e05806-cb43-45c4-ab8e-685d3dd0047c.png',
      url: 'https://s3.example.test/ws/ws_test_8412/blobs/abc?X-Amz-Expires=900',
      previewUrl: 'https://s3.example.test/ws/ws_test_8412/blobs/abc?X-Amz-Expires=900',
    };
    const unsignedRow: AssetRow = {
      projectId: 'proj-2',
      assetId: 'assets/raw.png',
      url: '/api/opentv/assets/proj-2/assets%2Fraw.png/file',
    };

    const pending = seedSignedAssetUrls([signedRow, unsignedRow]);
    assert.deepEqual(
      pending.map(row => `${row.projectId}:${row.assetId}`),
      ['proj-2:assets/raw.png'],
    );
    assert.equal(
      signedUrl('proj-1', '62e05806-cb43-45c4-ab8e-685d3dd0047c.png'),
      signedRow.url,
    );
    assert.equal(
      signedUrl('proj-1', '62e05806-cb43-45c4-ab8e-685d3dd0047c'),
      signedRow.url,
    );
    assert.equal(signedUrl('proj-2', 'assets/raw.png'), '');
  } finally {
    switchWorkspace(undefined);
  }
});

test('signed URLs persist across same-workspace reloads in sessionStorage, respect safety buffer, cap size, and clear on workspace switch', async () => {
  const ss = installMemorySessionStorage();
  try {
    switchWorkspace('ws_cache_a');
    let signCalls = 0;
    const futureExpiry = new Date(Date.now() + 15 * 60_000).toISOString();
    const stableUrl = 'https://s3.example.test/ws/ws_cache_a/blobs/sha1?X-Amz-Expires=900&response-cache-control=private%2C%20max-age%3D900%2C%20immutable';

    await signAssets(
      async <T,>() => {
        signCalls += 1;
        return { urls: { 'asset-1': { url: stableUrl, expiresAt: futureExpiry } } } as T;
      },
      'proj-a',
      ['asset-1'],
    );
    assert.equal(signCalls, 1);
    assert.equal(signedUrl('proj-a', 'asset-1'), stableUrl);
    assert.ok(ss.store.has(SIGNED_ASSET_STORAGE_PREFIX + 'ws_cache_a'));

    // Simulate iframe/page reload in the same workspace (fresh AbortSignal, same workspaceId).
    switchWorkspace('ws_cache_a');
    assert.equal(signedUrl('proj-a', 'asset-1'), stableUrl);

    // signAssets skips network call because hydrated URL is still fresh.
    await signAssets(
      async <T,>() => {
        signCalls += 1;
        return { urls: {} } as T;
      },
      'proj-a',
      ['asset-1'],
    );
    assert.equal(signCalls, 1);

    // seedSignedAssetUrls preserves the already-cached URL when the immutable S3 blob path is
    // unchanged (so background GET /assets refreshes never bust browser disk cache), but replaces
    // it immediately if the asset points to a new SHA-256 blob path.
    const sameBlobNewSig = 'https://s3.example.test/ws/ws_cache_a/blobs/sha1?X-Amz-Date=20261223T090500Z&X-Amz-Expires=900&X-Amz-Signature=different';
    seedSignedAssetUrls([{ projectId: 'proj-a', assetId: 'asset-1', url: sameBlobNewSig }]);
    assert.equal(signedUrl('proj-a', 'asset-1'), stableUrl);
    assert.equal(assetItem({ projectId: 'proj-a', assetId: 'asset-1', url: sameBlobNewSig }).url, stableUrl);

    const newBlobUrl = 'https://s3.example.test/ws/ws_cache_a/blobs/sha2?X-Amz-Expires=900';
    seedSignedAssetUrls([{ projectId: 'proj-a', assetId: 'asset-1', url: newBlobUrl }]);
    assert.equal(signedUrl('proj-a', 'asset-1'), newBlobUrl);
    assert.equal(assetItem({ projectId: 'proj-a', assetId: 'asset-1', url: newBlobUrl }).url, newBlobUrl);

    // Explicit refresh=true (e.g. RecoverableMedia retry) evicts and replaces persisted entry.
    const renewedUrl = 'https://s3.example.test/ws/ws_cache_a/blobs/sha1?renewed=1';
    await signAssets(
      async <T,>() => {
        signCalls += 1;
        return { urls: { 'asset-1': { url: renewedUrl, expiresAt: futureExpiry } } } as T;
      },
      'proj-a',
      ['asset-1'],
      true,
    );
    assert.equal(signCalls, 2);
    assert.equal(signedUrl('proj-a', 'asset-1'), renewedUrl);

    // Near-expiry entries (within 60s safety buffer) are dropped automatically.
    const nearExpiry = new Date(Date.now() + 20_000).toISOString();
    ss.store.set(
      SIGNED_ASSET_STORAGE_PREFIX + 'ws_cache_a',
      JSON.stringify([[JSON.stringify(['proj-a', 'asset-near']), { url: 'https://s3.example.test/near', expiresAt: nearExpiry }]]),
    );
    switchWorkspace('ws_cache_a');
    assert.equal(signedUrl('proj-a', 'asset-near'), '');

    // Switching to another workspace clears the previous workspace's persisted URLs.
    switchWorkspace('ws_cache_b');
    assert.equal(ss.store.has(SIGNED_ASSET_STORAGE_PREFIX + 'ws_cache_a'), false);
    assert.equal(signedUrl('proj-a', 'asset-1'), '');

    // Bounded persistence keeps at most MAX_PERSISTED_SIGNED_ENTRIES and survives QuotaExceededError.
    const bulkRows: AssetRow[] = Array.from({ length: MAX_PERSISTED_SIGNED_ENTRIES + 25 }, (_, i) => ({
      projectId: 'proj-b',
      assetId: `a-${i}`,
      url: `https://s3.example.test/ws/ws_cache_b/blobs/${i}?X-Amz-Expires=900`,
    }));
    seedSignedAssetUrls(bulkRows);
    const persisted = JSON.parse(ss.store.get(SIGNED_ASSET_STORAGE_PREFIX + 'ws_cache_b') || '[]') as unknown[];
    assert.equal(persisted.length, MAX_PERSISTED_SIGNED_ENTRIES);

    ss.setThrowOnSet(true);
    seedSignedAssetUrls([{ projectId: 'proj-b', assetId: 'a-quota', url: 'https://s3.example.test/quota?X-Amz-Expires=900' }]);
    assert.equal(signedUrl('proj-b', 'a-quota'), 'https://s3.example.test/quota?X-Amz-Expires=900');
  } finally {
    switchWorkspace(undefined);
    ss.restore();
  }
});
