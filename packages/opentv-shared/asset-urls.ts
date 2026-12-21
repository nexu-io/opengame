import { standaloneApiPrefix } from './api-prefix.ts';
import type { AssetRef, EditorTimelineClip } from './types.ts';

type AssetLocation = Pick<AssetRef, 'relativePath' | 'url' | 'sourceProjectId'>;

// A thumbnail from the exporting machine must never override an owned or archived clip.
export function timelineThumbnailUrl(clip: Pick<EditorTimelineClip, 'sourceProjectId' | 'assetPath' | 'thumbnailUrl'>) {
  if (clip.sourceProjectId || /^assets\/(?:shared|missing)\//.test(clip.assetPath)) return undefined;
  return clip.thumbnailUrl;
}

export function isSubtitlePath(relativePath: string): boolean {
  return /\.(srt|vtt|lrc|ass|ssa)$/i.test(relativePath);
}

export function isExternalAssetUrl(url?: string): boolean {
  return !!url && /^(?:https?:\/\/|data:|blob:)/i.test(url);
}

export function isSafeRelativeAssetPath(value: string): boolean {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0') && !value.includes('\\')
    && !/^[a-z][a-z\d+.-]*:/i.test(value)
    && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

// Match only root-relative file endpoints. Never interpret a query value as an external URL.
export function localAssetLocation(asset: AssetLocation) {
  const value = asset.url || asset.relativePath || '';
  if (typeof value !== 'string') return { relativePath: '' };
  const endpoint = value.split('#', 1)[0];
  const match = /^\/(?:[^/?#]+\/)*projects\/([^/?#]+)\/assets\/file\?(.*)$/.exec(endpoint);
  let sourceProjectId = asset.sourceProjectId;
  let relativePath = asset.relativePath;
  if (match) {
    if (!relativePath || relativePath === value) {
      relativePath = new URLSearchParams(match[2]).get('path') ?? '';
    }
    try {
      sourceProjectId ??= decodeURIComponent(match[1]);
    } catch {
      return { relativePath: '' };
    }
  }
  if (sourceProjectId && (!isSafeRelativeAssetPath(sourceProjectId) || sourceProjectId.includes('/'))) {
    return { relativePath: '' };
  }
  return { relativePath: isSafeRelativeAssetPath(relativePath) ? relativePath : '', sourceProjectId };
}

export function buildAssetUrl(
  projectId: string | null | undefined,
  asset: AssetLocation | string,
  apiBase = standaloneApiPrefix,
): string {
  if (typeof asset === 'string' && isExternalAssetUrl(asset)) return asset;
  const ref = typeof asset === 'string' ? { relativePath: asset } : asset;
  if (ref.url && isExternalAssetUrl(ref.url)) return ref.url;
  const { relativePath, sourceProjectId } = localAssetLocation(ref);
  const owner = sourceProjectId || projectId;
  if (!owner || !relativePath) return '';
  return `${apiBase.replace(/\/+$/, '')}/projects/${encodeURIComponent(owner)}/assets/file?path=${encodeURIComponent(relativePath)}`;
}
