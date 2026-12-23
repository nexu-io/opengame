import type { AssetItem } from '../../../../../packages/opentv-shared/types.ts';
import { classifyDroppedFile } from '../../../../../packages/opentv-shared/asset-drop.ts';
import { cloudSignal } from './cloud.ts';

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

export type SignedAssetEntry = { url: string; expiresAt: string };

const caches = new WeakMap<AbortSignal, Map<string, SignedAssetEntry>>();
const cacheKey = (project: string, id: string) => JSON.stringify([project, id]);

// Generated media (video/image/audio) have a job UUID as the asset key and an extension display path.
export function cloudAssetId(path: string) {
  return path.replace(
    /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(?:mp4|png|jpe?g|webp|mp3|wav|m4a)$/i,
    '$1',
  );
}

export function getSignedCache(signal: AbortSignal): Map<string, SignedAssetEntry> {
  const existing = caches.get(signal);
  if (existing) return existing;
  const created = new Map<string, SignedAssetEntry>();
  caches.set(signal, created);
  return created;
}

export function setSignedCacheEntry(cache: Map<string, SignedAssetEntry>, project: string, id: string, entry: SignedAssetEntry) {
  cache.set(cacheKey(project, cloudAssetId(id)), entry);
}

export function signedUrl(project: string, id: string) {
  const signal = cloudSignal();
  const entry = signal && caches.get(signal)?.get(cacheKey(project, cloudAssetId(id)));
  return entry && Date.parse(entry.expiresAt) > Date.now() ? entry.url : '';
}

function parseSignedUrlExpiryMs(url: string): number {
  const fallbackMs = 9 * 60_000;
  try {
    const parsed = new URL(url);
    const amzExpires = Number(parsed.searchParams.get('X-Amz-Expires'));
    if (Number.isFinite(amzExpires) && amzExpires > 120) {
      return (amzExpires - 60) * 1000;
    }
  } catch {
    // ignore malformed URL
  }
  return fallbackMs;
}

/**
 * Seeds the per-workspace signed URL cache from presigned `url`/`previewUrl` already returned by
 * `GET /api/opentv/assets` (or `/projects/:id/assets`), returning only rows that still need
 * an explicit `POST /assets/sign` call. Eliminates N+1 signing storms on large workspaces (OPEND-8412).
 */
export function seedSignedAssetUrls(rows: readonly AssetRow[]): AssetRow[] {
  const signal = cloudSignal();
  const cache = signal ? getSignedCache(signal) : undefined;
  const unsigned: AssetRow[] = [];
  for (const row of rows) {
    const candidate = row.url || row.previewUrl || row.remoteCdnUrl;
    if (typeof candidate === 'string' && /^https:\/\//i.test(candidate)) {
      if (cache && row.projectId) {
        const entry: SignedAssetEntry = {
          url: candidate,
          expiresAt: new Date(Date.now() + parseSignedUrlExpiryMs(candidate)).toISOString(),
        };
        const ids = new Set([row.assetId, row.relativePath].filter((v): v is string => Boolean(v)));
        for (const rawId of ids) {
          setSignedCacheEntry(cache, row.projectId, rawId, entry);
        }
      }
      continue;
    }
    unsigned.push(row);
  }
  return unsigned;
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
