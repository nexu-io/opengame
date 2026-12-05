import { assetMediaUrl, parseLibraryAssetRef } from '../../../shared/asset-library';
import { detectGameAssetPreview } from '../../../shared/game-asset-preview';
import { findScenario } from '../../../shared/scenarios';
import { editorProjectIdFromPath, isSpaRoutePath, spaPathnameToSearch } from '../../../shared/spa-routes';
import { findLandingScene, findMediaStudio, findTechniqueStudio, exploreCommunities } from '../../../shared/studio-catalog';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import {
  providerSetupEntries,
  resolveProviderSetupEntry,
  workspacePageName,
  type ProviderSetupEntry,
} from '../../../shared/workspace-url';
import {
  readWorkspacePage,
  settingsSections,
  workspacePageHref,
  type WorkspacePage,
} from '../motion/workspacePageRouting';
import { isValidProjectId, parseProjectIdFromHash } from '../utils/projectRouting';

declare const __OPENMOTION_DEV_BACKEND_ORIGIN__: string | undefined;

export type InternalArtifactRoute =
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'library-asset'; assetId: string; versionId: string; canonicalUrl: string }
  | { kind: 'workspace-file'; path: string; rootKey?: string }
  | { kind: 'motion-editor'; projectId: string; sessionId?: string }
  | { kind: 'motion-export'; jobId: string; downloadUrl: string }
  | { kind: 'design-editor'; projectId: string }
  | { kind: 'game-editor'; projectId: string; url: string }
  | { kind: 'brand-kit-preview'; kitId: string }
  | { kind: 'workspace-page'; href: string; page: WorkspacePage; entryFrom?: ProviderSetupEntry };

const EMBED_STRIP_PARAMS = ['embed', 'hostChrome', 'superAgent', 'saBridge', 'openArtifact'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETTINGS_SECTION_SET = new Set<string>(settingsSections);
const PROVIDER_ENTRY_SET = new Set<string>(providerSetupEntries);
const KNOWN_ROOT_PAGE_VALUES = new Set<string>([
  'settings',
  'mcp',
  'assets',
  'skills',
  'brand-kit',
  'explore',
  'motion',
  'audio',
  'sound',
  'cinema',
  'design',
  'game',
  'agent',
  'scenario',
  'scenarios',
  'model',
  'model-hub',
  'create',
  'editor',
]);

export function getDefaultKnownAppOrigins(): string[] {
  if (typeof __OPENMOTION_DEV_BACKEND_ORIGIN__ === 'string' && __OPENMOTION_DEV_BACKEND_ORIGIN__) {
    return [__OPENMOTION_DEV_BACKEND_ORIGIN__];
  }
  return [];
}

export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

export function isSameAppOrigin(
  parsed: URL,
  currentOrigin?: string,
  knownOrigins?: readonly string[],
): boolean {
  const candidates = [currentOrigin, ...(knownOrigins ?? [])].filter(
    (origin): origin is string => Boolean(origin),
  );
  for (const candidate of candidates) {
    try {
      const current = new URL(candidate);
      if (parsed.origin === current.origin) return true;
      if (
        parsed.protocol === current.protocol
        && parsed.port === current.port
        && isLoopbackHost(parsed.hostname)
        && isLoopbackHost(current.hostname)
      ) {
        return true;
      }
    } catch {
      // Ignore invalid origin candidate.
    }
  }
  return false;
}

function isLoopbackSiblingPort(parsed: URL, currentOrigin?: string): boolean {
  if (!currentOrigin) return false;
  try {
    const current = new URL(currentOrigin);
    return (
      parsed.protocol === current.protocol
      && isLoopbackHost(parsed.hostname)
      && isLoopbackHost(current.hostname)
    );
  } catch {
    return false;
  }
}

function isKnownWebArtifactOrigin(parsed: URL, artifacts: readonly SuperAgentArtifact[]): boolean {
  return artifacts.some(item => {
    if (item.kind !== 'web' || !item.url) return false;
    try {
      return isSameAppOrigin(parsed, new URL(item.url).origin);
    } catch {
      return false;
    }
  });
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

function parseExportJobPath(pathname: string): string | null {
  const match = pathname.match(/^\/(?:motion-api|api)\/exports\/([^/?#]+)\/file\/?$/i);
  if (!match) return null;
  const jobId = decodePathSegment(match[1]);
  return jobId || null;
}

function normalizeInternalPathForMatch(
  rawUrl: string,
  currentOrigin?: string,
  knownOrigins?: readonly string[],
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.split(/[?#]/)[0].replace(/^\/api\//i, '/motion-api/');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!isSameAppOrigin(parsed, currentOrigin, knownOrigins)) return null;
      return parsed.pathname.replace(/^\/api\//i, '/motion-api/');
    } catch {
      return null;
    }
  }
  return null;
}

function findMatchingLibraryArtifact(
  assetRef: { assetId: string; versionId?: string | null },
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
  knownOrigins?: readonly string[],
): SuperAgentArtifact | undefined {
  return (
    artifacts.find(
      item =>
        !item.animation
        && item.assetId === assetRef.assetId
        && (!assetRef.versionId || !item.versionId || item.versionId === assetRef.versionId),
    )
    ?? (assetRef.versionId ? artifacts.find(item => item.id === `asset:${assetRef.assetId}:${assetRef.versionId}`) : undefined)
    ?? artifacts.find(item => {
      if (!item.url) return false;
      const itemPath = normalizeInternalPathForMatch(item.url, currentOrigin, knownOrigins);
      const itemRef = itemPath ? parseLibraryAssetPath(itemPath) : null;
      return Boolean(
        itemRef
        && itemRef.assetId === assetRef.assetId
        && (!assetRef.versionId || itemRef.versionId === assetRef.versionId),
      );
    })
  );
}

function matchLibraryAssetRoute(
  assetRef: { assetId: string; versionId: string },
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
  knownOrigins?: readonly string[],
): InternalArtifactRoute {
  const existing = findMatchingLibraryArtifact(assetRef, artifacts, currentOrigin, knownOrigins);
  if (existing) return { kind: 'artifact', artifactId: existing.id };
  return {
    kind: 'library-asset',
    assetId: assetRef.assetId,
    versionId: assetRef.versionId,
    canonicalUrl: assetMediaUrl(assetRef.assetId, assetRef.versionId),
  };
}

function isKnownWorkspacePageParam(rawPage: string | null): boolean {
  if (!rawPage) return false;
  return (
    KNOWN_ROOT_PAGE_VALUES.has(rawPage)
    || Boolean(findMediaStudio(rawPage))
    || Boolean(findTechniqueStudio(rawPage))
  );
}

function hasRootOpenDesignParams(parsed: URL): boolean {
  const query = parsed.searchParams;
  if (parseProjectIdFromHash(parsed.hash)) return true;
  if (query.get('templates') === '1') return true;
  if (query.get('embed') === '1' || query.get('hostChrome') === '1' || query.get('superAgent') === '1') {
    return true;
  }
  if (query.has('project') && isValidProjectId(query.get('project') || '')) return true;
  if (query.has('session') && Boolean(query.get('session')?.trim())) return true;
  if (isKnownWorkspacePageParam(query.get('page'))) return true;
  const entryFrom = query.get('entry_from');
  if (entryFrom && PROVIDER_ENTRY_SET.has(entryFrom)) return true;
  return false;
}

/**
 * Returns true when a relative `/` link in Markdown refers to an OpenDesign API
 * or SPA route (such as `/settings/models` or `/editor/<id>`) rather than a
 * local filesystem path (such as `/workspace/project/file.mp4` or `/assets/hero.glb`).
 */
export function isRelativeInternalAppHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (trimmed.startsWith('/api/') || trimmed.startsWith('/motion-api/')) return true;
  if (trimmed.startsWith('/#project/')) return true;
  try {
    const parsed = new URL(trimmed, 'http://workspace.local');
    if (parsed.pathname === '/') {
      return hasRootOpenDesignParams(parsed);
    }
    if (detectGameAssetPreview(parsed.pathname) !== null) return false;
    return isSpaRoutePath(parsed.pathname);
  } catch {
    return false;
  }
}

function extractMotionEditorTarget(parsed: URL): { projectId: string; sessionId?: string } | null {
  const pathProject = editorProjectIdFromPath(parsed.pathname);
  const sessionId = parsed.searchParams.get('session')?.trim() || undefined;
  if (pathProject && isValidProjectId(pathProject)) {
    return { projectId: pathProject, ...(sessionId ? { sessionId } : {}) };
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '/editor') return null;

  const query = parsed.searchParams;
  const rawPage = query.get('page');
  if (rawPage && rawPage !== 'editor') return null;
  if (query.get('templates') === '1' || query.get('template')) return null;

  const projectId = query.get('project')?.trim() || parseProjectIdFromHash(parsed.hash) || '';
  if (!projectId || !isValidProjectId(projectId)) return null;
  return { projectId, ...(sessionId ? { sessionId } : {}) };
}

function hasCrossPortOpenDesignSpaSignature(
  parsed: URL,
  artifacts: readonly SuperAgentArtifact[],
): boolean {
  const pathname = parsed.pathname;
  const query = parsed.searchParams;

  // Explicit OpenDesign query params on any allowlisted SPA route.
  if (
    query.get('embed') === '1'
    || query.get('hostChrome') === '1'
    || query.get('superAgent') === '1'
    || query.get('openArtifact') === '1'
    || query.get('templates') === '1'
  ) {
    return isSpaRoutePath(pathname);
  }
  const entryFrom = query.get('entry_from');
  if (entryFrom && PROVIDER_ENTRY_SET.has(entryFrom) && isSpaRoutePath(pathname)) {
    return true;
  }

  // Motion editor links from another loopback port (e.g., persisted history from an earlier port).
  const motionTarget = extractMotionEditorTarget(parsed);
  if (motionTarget) {
    const matchesArtifact = artifacts.some(
      item =>
        item.kind === 'motion-project'
        && (item.projectId === motionTarget.projectId || item.id === `motion:${motionTarget.projectId}`),
    );
    if (
      matchesArtifact
      || Boolean(parseProjectIdFromHash(parsed.hash))
      || Boolean(motionTarget.sessionId)
      || UUID_RE.test(motionTarget.projectId)
    ) {
      return true;
    }
  }

  // Legacy root query routes: `/?page=settings&section=models`, `/?page=design&designProject=...`, etc.
  if (pathname === '/') {
    return isKnownWorkspacePageParam(query.get('page'));
  }

  if (!isSpaRoutePath(pathname)) return false;

  const parts = pathname.replace(/\/+$/, '').slice(1).split('/').map(decodePathSegment);
  const [head, second, third] = parts;

  switch (head) {
    case 'design':
      if (second === 'projects' && third) return true;
      return !second || second === 'projects';
    case 'settings':
      return !second || SETTINGS_SECTION_SET.has(second);
    case 'mcp-setup':
    case 'brand-kit':
    case 'templates':
    case 'motion':
      return true;
    case 'explore':
      return !second || exploreCommunities.some(item => item.id === second);
    case 'cinema':
    case 'sound':
    case 'audio':
    case 'skills':
      return true;
    case 'model-hub':
      return Boolean(second);
    case 'models':
      return Boolean(second);
    case 'studios':
      return Boolean(second && (findTechniqueStudio(second) || findMediaStudio(second)));
    case 'scenarios':
      return !second || Boolean(findScenario(second));
    case 'create':
      return Boolean(second && findLandingScene(second));
    case 'agent':
      if (second && UUID_RE.test(second)) return true;
      if (query.has('mode') || query.has('chat')) return true;
      return false;
    case 'assets':
      return !second || UUID_RE.test(second) || Boolean(findMatchingLibraryArtifact({ assetId: second }, artifacts));
    case 'game':
      return Boolean(query.get('game')) || !second;
    default:
      return false;
  }
}

function buildCleanWorkspacePageHref(parsed: URL): {
  href: string;
  page: WorkspacePage;
  entryFrom?: ProviderSetupEntry;
} {
  const clean = new URL(parsed.pathname + parsed.search + parsed.hash, 'http://workspace.local');
  for (const key of EMBED_STRIP_PARAMS) {
    clean.searchParams.delete(key);
  }
  const rawEntryFrom = clean.searchParams.get('entry_from');
  const entryFrom = rawEntryFrom && PROVIDER_ENTRY_SET.has(rawEntryFrom)
    ? resolveProviderSetupEntry(rawEntryFrom)
    : undefined;

  const page = readWorkspacePage(clean.search, clean.hash, clean.pathname);
  // Strip retained background `#project/...` hashes when navigating to non-editor pages.
  const effectiveSearch = clean.pathname !== '/' ? spaPathnameToSearch(clean.pathname, clean.search) : clean.search;
  const pageName = workspacePageName(new URLSearchParams(effectiveSearch), clean.hash);
  if (pageName && pageName !== 'editor') {
    clean.hash = '';
  }

  const canonical = workspacePageHref(
    clean.href,
    {
      ...page,
      ...(entryFrom ? { entryFrom } : {}),
    },
  );
  return {
    href: canonical,
    page,
    ...(entryFrom ? { entryFrom } : {}),
  };
}

function resolveSpaRoute(
  parsed: URL,
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
  knownOrigins?: readonly string[],
): InternalArtifactRoute | null {
  // 1. Explicit Motion project editor URL -> open clean right-pane Motion editor.
  const motionTarget = extractMotionEditorTarget(parsed);
  if (motionTarget) {
    const existing = artifacts.find(
      item =>
        item.kind === 'motion-project'
        && (item.projectId === motionTarget.projectId || item.id === `motion:${motionTarget.projectId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    return {
      kind: 'motion-editor',
      projectId: motionTarget.projectId,
      ...(motionTarget.sessionId ? { sessionId: motionTarget.sessionId } : {}),
    };
  }

  if (detectGameAssetPreview(parsed.pathname) !== null || !isSpaRoutePath(parsed.pathname)) return null;

  const { href, page, entryFrom } = buildCleanWorkspacePageHref(parsed);

  // 2. Concrete Design project URL -> open clean right-pane embedded Design editor.
  if (page.designProject) {
    const existing = artifacts.find(
      item =>
        item.kind === 'design-project'
        && (item.projectId === page.designProject || item.id === `design:${page.designProject}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    return { kind: 'design-editor', projectId: page.designProject };
  }

  // 3. Concrete Game project URL -> open clean right-pane Game preview/editor.
  if (page.specialty?.id === 'game' && page.gameId) {
    const existing = artifacts.find(
      item =>
        item.kind === 'game-project'
        && (item.projectId === page.gameId || item.id === `game:${page.gameId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    return {
      kind: 'game-editor',
      projectId: page.gameId,
      url: `/motion-api/games/${encodeURIComponent(page.gameId)}/play/index.html`,
    };
  }

  // 4. Concrete Brand Kit artifact URL -> open clean right-pane Brand Kit preview.
  if (page.settings === 'brand-kit' && page.brandKit) {
    const existing = artifacts.find(
      item =>
        item.kind === 'brand-kit'
        && (item.kitId === page.brandKit || item.id === `brand:${page.brandKit}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    return { kind: 'brand-kit-preview', kitId: page.brandKit };
  }

  // 5. Concrete Library asset URL -> open Lightbox/Viewer if matched or versioned, else open Asset page.
  if (page.assets && page.assetId) {
    const existing = findMatchingLibraryArtifact(
      { assetId: page.assetId, versionId: page.assetVersion },
      artifacts,
      currentOrigin,
      knownOrigins,
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    if (page.assetVersion) {
      return {
        kind: 'library-asset',
        assetId: page.assetId,
        versionId: page.assetVersion,
        canonicalUrl: assetMediaUrl(page.assetId, page.assetVersion),
      };
    }
  }

  // 6. Product navigation / settings / entry pages -> navigate main application directly.
  return {
    kind: 'workspace-page',
    href,
    page,
    ...(entryFrom ? { entryFrom } : {}),
  };
}

/**
 * Normalizes internal OpenDesign URLs on stale/backend loopback ports to the
 * current origin so modified clicks (Cmd/Ctrl+Click) and copied links work cleanly.
 */
export function rewriteInternalPreviewHref(
  rawHref: string,
  currentOrigin?: string,
  knownOrigins: readonly string[] = getDefaultKnownAppOrigins(),
): string {
  const trimmed = rawHref.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed) || !currentOrigin) return rawHref;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return rawHref;
  }
  const sameOrigin = isSameAppOrigin(parsed, currentOrigin, knownOrigins);
  const loopbackSibling = !sameOrigin && isLoopbackSiblingPort(parsed, currentOrigin);
  if (!sameOrigin && !loopbackSibling) return rawHref;
  if (loopbackSibling && !hasCrossPortOpenDesignSpaSignature(parsed, [])) return rawHref;

  const routed = resolveSpaRoute(parsed, [], currentOrigin, knownOrigins);
  if (!routed) return rawHref;
  if (routed.kind === 'workspace-page') {
    return `${currentOrigin}${routed.href}`;
  }
  if (routed.kind === 'motion-editor') {
    const next = new URL(parsed.pathname + parsed.search + parsed.hash, currentOrigin);
    for (const key of EMBED_STRIP_PARAMS) next.searchParams.delete(key);
    return next.href;
  }
  return `${currentOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function resolveInternalArtifactRoute(
  rawTarget: string,
  artifacts: readonly SuperAgentArtifact[],
  currentOrigin?: string,
  knownOrigins: readonly string[] = getDefaultKnownAppOrigins(),
): InternalArtifactRoute | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;

  // Resolve local disk paths under `<dataDir>/asset-library/files/<assetId>/<versionId>/<file>`
  // (e.g. from tool-output filePath links in assistant Markdown) into native library assets.
  const directLibraryRef = parseLibraryAssetRef(trimmed, currentOrigin);
  if (directLibraryRef) {
    return matchLibraryAssetRoute(directLibraryRef, artifacts, currentOrigin, knownOrigins);
  }

  let parsed: URL;
  let isRelative = false;
  if (trimmed.startsWith('/')) {
    isRelative = true;
    try {
      parsed = new URL(trimmed, currentOrigin || 'http://localhost');
    } catch {
      return null;
    }
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const sameOrigin = isRelative || isSameAppOrigin(parsed, currentOrigin, knownOrigins);
  const loopbackSibling = !sameOrigin && isLoopbackSiblingPort(parsed, currentOrigin);
  if (!sameOrigin && !loopbackSibling) return null;

  const pathname = parsed.pathname;

  // API & media artifact routes.
  const assetRef = parseLibraryAssetPath(pathname);
  if (assetRef) {
    if (sameOrigin) {
      return matchLibraryAssetRoute(assetRef, artifacts, currentOrigin, knownOrigins);
    }
    const existing = findMatchingLibraryArtifact(assetRef, artifacts, currentOrigin, knownOrigins);
    return existing ? { kind: 'artifact', artifactId: existing.id } : null;
  }

  const exportJobId = parseExportJobPath(pathname);
  if (exportJobId) {
    const existing = artifacts.find(
      item =>
        item.kind === 'motion-export'
        && (item.jobId === exportJobId || item.id === `export:${exportJobId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    if (sameOrigin) {
      return {
        kind: 'motion-export',
        jobId: exportJobId,
        downloadUrl: `/motion-api/exports/${encodeURIComponent(exportJobId)}/file`,
      };
    }
    return null;
  }

  if (sameOrigin) {
    const fileContentMatch = pathname.match(/^\/(?:motion-api|api)\/super-agent\/file-content\/?$/i);
    if (fileContentMatch) {
      const filePath = parsed.searchParams.get('path')?.trim();
      if (filePath) {
        const nestedLibraryRef = parseLibraryAssetRef(filePath, currentOrigin);
        if (nestedLibraryRef) {
          return matchLibraryAssetRoute(nestedLibraryRef, artifacts, currentOrigin, knownOrigins);
        }
        const rootKey = parsed.searchParams.get('rootKey')?.trim() || undefined;
        return { kind: 'workspace-file', path: filePath, rootKey };
      }
    }
  }

  const gamePlayMatch = pathname.match(/^\/(?:motion-api|api)\/games\/([^/?#]+)\/play(?:\/(.+))?$/i);
  if (gamePlayMatch) {
    const gameId = decodePathSegment(gamePlayMatch[1]);
    const rawSubpath = gamePlayMatch[2]
      ? gamePlayMatch[2].split('/').map(decodePathSegment).join('/').replace(/^\/+/, '')
      : '';
    if (sameOrigin && rawSubpath && detectGameAssetPreview(rawSubpath) !== null) {
      return { kind: 'workspace-file', path: rawSubpath, rootKey: `game:${gameId}` };
    }
    const existing = artifacts.find(
      item => item.kind === 'game-project' && (item.projectId === gameId || item.id === `game:${gameId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    if (sameOrigin) {
      return {
        kind: 'game-editor',
        projectId: gameId,
        url: `/motion-api/games/${encodeURIComponent(gameId)}/play/index.html`,
      };
    }
    return null;
  }

  const gameMatch = pathname.match(/^\/(?:motion-api|api)\/games\/([^/?#]+)\//i);
  if (gameMatch) {
    const gameId = decodePathSegment(gameMatch[1]);
    const existing = artifacts.find(
      item => item.kind === 'game-project' && (item.projectId === gameId || item.id === `game:${gameId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    if (sameOrigin) {
      return {
        kind: 'game-editor',
        projectId: gameId,
        url: `/motion-api/games/${encodeURIComponent(gameId)}/play/index.html`,
      };
    }
    return null;
  }

  const designMatch = pathname.match(/^\/(?:motion-api|api)\/design\/raw\/([^/?#]+)\//i);
  if (designMatch) {
    const designId = decodePathSegment(designMatch[1]);
    const existing = artifacts.find(
      item => item.kind === 'design-project' && (item.projectId === designId || item.id === `design:${designId}`),
    );
    if (existing) return { kind: 'artifact', artifactId: existing.id };
    if (sameOrigin) {
      return { kind: 'design-editor', projectId: designId };
    }
    return null;
  }

  if (sameOrigin) {
    const normalizedTargetPath = pathname.replace(/^\/api\//i, '/motion-api/');
    const directMatch = artifacts.find(item => {
      if (!item.url) return false;
      const itemPath = normalizeInternalPathForMatch(item.url, currentOrigin, knownOrigins);
      return Boolean(itemPath && itemPath === normalizedTargetPath);
    });
    if (directMatch) return { kind: 'artifact', artifactId: directMatch.id };
  }

  // SPA product / editor routes.
  if (loopbackSibling) {
    if (isKnownWebArtifactOrigin(parsed, artifacts)) return null;
    if (!hasCrossPortOpenDesignSpaSignature(parsed, artifacts)) return null;
  }

  return resolveSpaRoute(parsed, artifacts, currentOrigin, knownOrigins);
}
