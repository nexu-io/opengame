import { gameArtifactPath } from '../gameHostBoundary/chrome';
import { assetMediaUrl, parseLibraryAssetRef } from '../../../shared/asset-library';
import { detectGameAssetPreview } from '../../../shared/game-asset-preview';
import { selectedGameRevision } from '../../../shared/taptap-publish';
import { type SuperAgentArtifact } from '../../../shared/super-agent';

import { LEGACY_API_PREFIX } from '../../../shared/api-paths';
type InternalArtifactRoute =
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'library-asset'; assetId: string; versionId: string; canonicalUrl: string }
  | { kind: 'workspace-file'; path: string; rootKey?: string };

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

function isSameAppOrigin(parsed: URL, currentOrigin?: string): boolean {
  if (!currentOrigin) return false;
  if (!URL.canParse(currentOrigin)) return false;
  const current = new URL(currentOrigin);
  if (parsed.origin === current.origin) return true;
  return parsed.protocol === current.protocol
    && parsed.port === current.port
    && isLoopbackHost(parsed.hostname)
    && isLoopbackHost(current.hostname);
}

function decodePathSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseLibraryAssetPath(pathname: string): { assetId: string; versionId: string } | null {
  const match = pathname.match(/^\/(?:motion-api|api)\/assets\/([^/?#]+)\/versions\/([^/?#]+)\/(?:file|media)\/?$/i);
  if (!match) return null;
  const assetId = decodePathSegment(match[1]);
  const versionId = decodePathSegment(match[2]);
  return assetId && versionId ? { assetId, versionId } : null;
}

export function normalizeInternalPathForMatch(rawUrl: string, currentOrigin?: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return gameArtifactPath(trimmed.split(/[?#]/)[0]).replace(/^\/api\//i, LEGACY_API_PREFIX + '/');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!URL.canParse(trimmed)) return null;
    const parsed = new URL(trimmed);
    if (!isSameAppOrigin(parsed, currentOrigin)) return null;
    return gameArtifactPath(parsed.pathname).replace(/^\/api\//i, LEGACY_API_PREFIX + '/');
  }
  return null;
}

function matchLibraryAssetRoute(
  assetRef: { assetId: string; versionId: string },
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
): InternalArtifactRoute {
  const existing =
    artifacts.find(
      item => !item.animation && item.assetId === assetRef.assetId && (!item.versionId || item.versionId === assetRef.versionId),
    )
    ?? artifacts.find(item => item.id === `asset:${assetRef.assetId}:${assetRef.versionId}`)
    ?? artifacts.find(item => {
      if (!item.url) return false;
      const itemPath = normalizeInternalPathForMatch(item.url, currentOrigin);
      const itemRef = itemPath ? parseLibraryAssetPath(itemPath) : null;
      return Boolean(itemRef && itemRef.assetId === assetRef.assetId && itemRef.versionId === assetRef.versionId);
    });
  if (existing) return { kind: 'artifact', artifactId: existing.id };
  return {
    kind: 'library-asset',
    assetId: assetRef.assetId,
    versionId: assetRef.versionId,
    canonicalUrl: assetMediaUrl(assetRef.assetId, assetRef.versionId),
  };
}

export function resolveInternalArtifactRoute(
  rawTarget: string,
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
): InternalArtifactRoute | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;

  // Resolve local disk paths under `<dataDir>/asset-library/files/<assetId>/<versionId>/<file>`
  // (e.g. from tool-output filePath links in assistant Markdown) into native library assets.
  const directLibraryRef = parseLibraryAssetRef(trimmed, currentOrigin);
  if (directLibraryRef) {
    return matchLibraryAssetRoute(directLibraryRef, artifacts, currentOrigin);
  }

  let parsed: URL;
  if (trimmed.startsWith('/')) {
    if (!URL.canParse(trimmed, currentOrigin || 'http://localhost')) return null;
    parsed = new URL(trimmed, currentOrigin || 'http://localhost');
  } else if (/^https?:\/\//i.test(trimmed)) {
    if (!URL.canParse(trimmed)) return null;
    parsed = new URL(trimmed);
    if (!isSameAppOrigin(parsed, currentOrigin)) return null;
  } else {
    return null;
  }

  const pathname = gameArtifactPath(parsed.pathname);

  const assetRef = parseLibraryAssetPath(pathname);
  if (assetRef) {
    return matchLibraryAssetRoute(assetRef, artifacts, currentOrigin);
  }

  const fileContentMatch = pathname.match(/^\/(?:motion-api|api)\/super-agent\/file-content\/?$/i);
  if (fileContentMatch) {
    const filePath = parsed.searchParams.get('path')?.trim();
    if (filePath) {
      const nestedLibraryRef = parseLibraryAssetRef(filePath, currentOrigin);
      if (nestedLibraryRef) {
        return matchLibraryAssetRoute(nestedLibraryRef, artifacts, currentOrigin);
      }
      const rootKey = parsed.searchParams.get('rootKey')?.trim() || undefined;
      return { kind: 'workspace-file', path: filePath, rootKey };
    }
  }

  const requestedGameRevision = parsed.searchParams.get('revision')?.trim() || parsed.searchParams.get('rev')?.trim() || '';
  const findMatchingGameArtifact = (gameId: string) => {
    const matches = artifacts.filter(
      item => item.kind === 'game-project'
        && (item.projectId === gameId || item.id === `game:${gameId}` || item.id.startsWith(`game:${gameId}@`)),
    );
    if (!matches.length) return undefined;
    if (requestedGameRevision) {
      const exact = matches.find(
        item => item.id === `game:${gameId}@${requestedGameRevision}`
          || selectedGameRevision(gameId, item.url) === requestedGameRevision,
      );
      if (exact) return exact;
    }
    return matches[matches.length - 1];
  };

  const gamePlayMatch = pathname.match(/^\/(?:motion-api|api)\/games\/([^/?#]+)\/play(?:\/(.+))?$/i);
  if (gamePlayMatch) {
    const gameId = decodePathSegment(gamePlayMatch[1]);
    const rawSubpath = gamePlayMatch[2]
      ? gamePlayMatch[2].split('/').map(decodePathSegment).join('/').replace(/^\/+/, '')
      : '';
    if (rawSubpath && detectGameAssetPreview(rawSubpath) !== null) {
      return { kind: 'workspace-file', path: rawSubpath, rootKey: `game:${gameId}` };
    }
    const existing = findMatchingGameArtifact(gameId);
    if (existing) return { kind: 'artifact', artifactId: existing.id };
  }

  const gameMatch = pathname.match(/^\/(?:motion-api|api)\/games\/([^/?#]+)\//i);
  if (gameMatch) {
    const gameId = decodePathSegment(gameMatch[1]);
    const existing = findMatchingGameArtifact(gameId);
    if (existing) return { kind: 'artifact', artifactId: existing.id };
  }

  const designMatch = pathname.match(/^\/(?:motion-api|api)\/design\/raw\/([^/?#]+)\//i);
  if (designMatch) {
    const designId = decodePathSegment(designMatch[1]);
    const existing = artifacts.find(
      item => item.kind === 'design-project' && (item.projectId === designId || item.id === `design:${designId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
  }

  const normalizedTargetPath = pathname.replace(/^\/api\//i, LEGACY_API_PREFIX + '/');
  const directMatch = artifacts.find(item => {
    if (!item.url) return false;
    const itemPath = normalizeInternalPathForMatch(item.url, currentOrigin);
    return Boolean(itemPath && itemPath === normalizedTargetPath);
  });
  return directMatch ? { kind: 'artifact', artifactId: directMatch.id } : null;
}
