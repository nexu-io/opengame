import { smallUploadLimit, type InitUploadRequest } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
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
type Plan = { deduplicated: true } & Bound | {
  deduplicated: false; uploadId: string; partSizeBytes: number;
  parts: { partNumber: number; putUrl: string }[];
};

export async function upload(request: CloudRequest, file: Blob, projectId?: string): Promise<Bound> {
  const signal = cloudSignal();
  if (!signal || !file.size) throw new Error('Invalid cloud upload');
  const input: InitUploadRequest = { projectId, sizeBytes: file.size };
  if (file.size < smallUploadLimit && globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    input.sha256 = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  }
  signal.throwIfAborted();
  const path = '/assets/uploads/';
  const plan = await request<Plan>(path + 'init', { method: 'POST', body: JSON.stringify(input), signal });
  if (plan.deduplicated) return plan;
  const { partSizeBytes: size } = plan;
  if (!Number.isSafeInteger(size) || size <= 0 || plan.parts.length !== Math.ceil(file.size / size)) {
    throw new Error('Invalid upload plan');
  }
  const parts = [];
  for (const [index, { putUrl, partNumber }] of plan.parts.entries()) {
    if (partNumber !== index + 1) throw new Error('Invalid upload order');
    const etag = await putPart(putUrl, file.slice(index * size, partNumber * size), signal);
    parts.push({ partNumber, etag });
  }
  signal.throwIfAborted();
  return request(path + encodeURIComponent(plan.uploadId) + '/commit', {
    method: 'POST', body: JSON.stringify({ parts }), signal,
  });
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
