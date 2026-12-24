import { uploadCloudBlob } from '../../../../../packages/opentv-shared/cloud-upload.ts';
import type { CanvasDocument } from '../../../../../packages/opentv-shared/types.ts';
import { cloudSignal } from './cloud.ts';
import {
  assetItem,
  cloudAssetId,
  evictSignedCacheEntry,
  flushSignedCache,
  getSignedCache,
  seedSignedAssetUrls,
  setSignedCacheEntry,
  signedUrl,
  type AssetRow,
  type SignedAssetEntry,
} from './cloudAssetCache.ts';
import type { CloudRequest } from './cloudCanvas.ts';
import { putPart } from './transport.ts';

export { assetItem, cloudAssetId, seedSignedAssetUrls, signedUrl, type AssetRow };

type Bound = { blobSha256: string; asset?: AssetRow };

export async function upload(request: CloudRequest, file: Blob, projectId?: string): Promise<Bound> {
  const signal = cloudSignal();
  if (!signal) throw new Error('Invalid cloud upload');
  return uploadCloudBlob<Bound>(request, putPart, signal, file, projectId);
}

// Keep temporary bearer URLs out of the persisted graph and undo history.
export async function signAssets(request: CloudRequest, projectId: string, ids: string[], refresh = false) {
  const signal = cloudSignal();
  if (!signal) return;
  const cache = getSignedCache(signal);
  const pending = [...new Set(ids.map(cloudAssetId))].filter(id => id && (refresh || !signedUrl(projectId, id)));
  if (refresh && pending.length > 0) {
    for (const id of pending) evictSignedCacheEntry(cache, projectId, id, { persist: false });
    flushSignedCache(cache);
  }
  for (let i = 0; i < pending.length; i += 100) {
    signal.throwIfAborted();
    const assetIds = pending.slice(i, i + 100);
    const { urls } = await request<{ urls: Record<string, SignedAssetEntry> }>('/assets/sign', {
      method: 'POST', signal, body: JSON.stringify({ projectId, assetIds }),
    });
    signal.throwIfAborted();
    for (const [id, value] of Object.entries(urls)) {
      setSignedCacheEntry(cache, projectId, id, value, { persist: false });
    }
    flushSignedCache(cache);
  }
}

export async function signCanvases(request: CloudRequest, docs: CanvasDocument[]) {
  const groups = new Map<string, string[]>();
  for (const doc of docs) for (const { data } of doc.nodes) {
    const takeOutputs = (data.takeHistory ?? []).flatMap(take => take.outputAssets ?? []);
    for (const asset of [...data.inputAssets ?? [], ...data.outputAssets ?? [], ...takeOutputs]) {
      const project = asset.sourceProjectId || doc.projectId;
      const ids = groups.get(project) ?? [];
      ids.push(asset.relativePath || asset.id);
      groups.set(project, ids);
    }
  }
  // Missing media must not prevent opening a project or recovering a draft.
  await Promise.allSettled([...groups].map(([project, ids]) => signAssets(request, project, ids)));
}
