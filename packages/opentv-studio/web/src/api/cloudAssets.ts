import { smallUploadLimit, type InitUploadRequest } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { AssetItem, CanvasDocument } from '../../../../../packages/opentv-shared/types.ts';
import { classifyDroppedFile } from '../../../../../packages/opentv-shared/asset-drop.ts';
import { cloudSignal } from './cloud.ts';
import type { CloudRequest } from './cloudCanvas.ts';
import { putPart } from './transport.ts';

export type AssetRow = {
  assetId: string;
  projectId: string;
  projectName?: string;
  blobSha256?: string;
  remoteCdnUrl?: string;
  sizeBytes?: string | number;
  createdAt?: string;
  kind?: AssetItem['kind'];
  mimeType?: string;
  name?: string;
  relativePath?: string;
  category?: AssetItem['category'];
  prompt?: string;
  source?: AssetItem['source'];
  canvasId?: string;
  url?: string;
  previewUrl?: string;
};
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

export function assetItem(row: AssetRow, file?: File): AssetItem {
  const leaf = file?.name ?? row.name ?? row.assetId.split('/').pop() ?? row.assetId;
  const size = file?.size ?? (row.sizeBytes !== undefined ? Number(row.sizeBytes) : undefined);
  const mimeType = file?.type || row.mimeType;
  const inferredKind = classifyDroppedFile(leaf, mimeType)?.assetKind;
  const kind: AssetItem['kind'] =
    (row.kind && row.kind !== 'other' ? row.kind : undefined)
    ?? inferredKind
    ?? row.kind
    ?? 'other';
  const resolvedUrl = row.url || row.previewUrl || row.remoteCdnUrl;
  return {
    id: row.assetId,
    projectId: row.projectId,
    projectName: row.projectName,
    canvasId: row.canvasId,
    relativePath: row.relativePath || row.assetId,
    name: leaf,
    kind,
    category: row.category,
    mimeType,
    sizeBytes: Number.isFinite(size) ? size : undefined,
    prompt: row.prompt,
    source: row.source ?? 'uploaded',
    sha256: row.blobSha256,
    url: resolvedUrl,
    createdAt: row.createdAt ?? new Date().toISOString(),
  };
}

type Signed = { url: string; expiresAt: string };
const caches = new WeakMap<AbortSignal, Map<string, Signed>>();
const key = (project: string, id: string) => JSON.stringify([project, id]);

// Generated media (video/image/audio) have a job UUID as the asset key and an extension display path.
export function cloudAssetId(path: string) {
  return path.replace(
    /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(?:mp4|png|jpe?g|webp|mp3|wav|m4a)$/i,
    '$1',
  );
}

export function signedUrl(project: string, id: string) {
  const signal = cloudSignal();
  const entry = signal && caches.get(signal)?.get(key(project, cloudAssetId(id)));
  return entry && Date.parse(entry.expiresAt) > Date.now() ? entry.url : '';
}

// Keep temporary bearer URLs out of the persisted graph and undo history.
export async function signAssets(request: CloudRequest, projectId: string, ids: string[], refresh = false) {
  const signal = cloudSignal();
  if (!signal) return;
  const cache = caches.get(signal) ?? new Map<string, Signed>();
  caches.set(signal, cache);
  const pending = [...new Set(ids.map(cloudAssetId))].filter(id => id && (refresh || !signedUrl(projectId, id)));
  for (let i = 0; i < pending.length; i += 100) {
    signal.throwIfAborted();
    const assetIds = pending.slice(i, i + 100);
    const { urls } = await request<{ urls: Record<string, Signed> }>('/assets/sign', {
      method: 'POST', signal, body: JSON.stringify({ projectId, assetIds }),
    });
    signal.throwIfAborted();
    for (const [id, value] of Object.entries(urls)) cache.set(key(projectId, id), value);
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
