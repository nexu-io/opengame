export type CachedImageDimensions = {
  width: number;
  height: number;
  scaled: boolean;
};

export const MAX_READY_PREVIEW_KEYS = 500;
export const MAX_IMAGE_DIM_ENTRIES = 500;

const readyPreviewKeys = new Set<string>();
const imageDimensionsCache = new Map<string, CachedImageDimensions>();

/**
 * Builds a cache key for an already-loaded image preview so React Flow viewport
 * virtualization (`onlyRenderVisibleElements`) can remount cached `<ImageNode>`
 * cards without flashing `Loading asset…` / hidden preview boxes.
 *
 * Scoped strictly to `image` assets with a non-empty resolved `mediaUrl` so:
 * - Video/audio metadata loading & timeout behavior stays unchanged.
 * - Expired cloud signed URLs (where `mediaUrl` resolves to `""`) never claim ready.
 */
export function buildReadyPreviewCacheKey(
  previewKey: string,
  mediaUrl: string,
  kind?: string,
): string | null {
  if (kind !== 'image') return null;
  if (!previewKey || !mediaUrl) return null;
  return `${previewKey}\0${mediaUrl}`;
}

export function isMediaPreviewReady(cacheKey: string | null): boolean {
  if (!cacheKey || !readyPreviewKeys.has(cacheKey)) return false;
  // Refresh LRU recency on hit.
  readyPreviewKeys.delete(cacheKey);
  readyPreviewKeys.add(cacheKey);
  return true;
}

export function markMediaPreviewReady(cacheKey: string | null): void {
  if (!cacheKey) return;
  readyPreviewKeys.delete(cacheKey);
  readyPreviewKeys.add(cacheKey);
  while (readyPreviewKeys.size > MAX_READY_PREVIEW_KEYS) {
    const oldest = readyPreviewKeys.values().next().value;
    if (oldest === undefined) break;
    readyPreviewKeys.delete(oldest);
  }
}

export function forgetMediaPreviewReady(cacheKey: string | null): void {
  if (!cacheKey) return;
  readyPreviewKeys.delete(cacheKey);
}

export function clearMediaPreviewReadyCache(): void {
  readyPreviewKeys.clear();
}

export function getCachedImageDimensions(url: string): CachedImageDimensions | null {
  if (!url) return null;
  const hit = imageDimensionsCache.get(url);
  if (!hit) return null;
  // Refresh LRU recency on hit.
  imageDimensionsCache.delete(url);
  imageDimensionsCache.set(url, hit);
  return hit;
}

export function setCachedImageDimensions(url: string, dims: CachedImageDimensions): void {
  if (!url || !Number.isFinite(dims.width) || !Number.isFinite(dims.height) || dims.width <= 0 || dims.height <= 0) {
    return;
  }
  imageDimensionsCache.delete(url);
  imageDimensionsCache.set(url, dims);
  while (imageDimensionsCache.size > MAX_IMAGE_DIM_ENTRIES) {
    const oldest = imageDimensionsCache.keys().next().value;
    if (oldest === undefined) break;
    imageDimensionsCache.delete(oldest);
  }
}

export function clearImageDimensionsCache(): void {
  imageDimensionsCache.clear();
}
