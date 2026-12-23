import { fromPublic } from './public-base.ts';
import type { SuperAgentArtifact } from './super-agent.ts';

const TV_CANVAS_PATH_RE = /^\/opentv-app\/projects\/([^/?#]+)\/canvas\/([^/?#]+)/;
const TV_STUDIO_CANVAS_SUBPATH_RE = /^\/projects\/([^/?#]+)\/(?:canvas|storyboard)(?:\/([^/?#]+))?(?:\/)?(?:[?#].*)?$/;
export type TvStudioHostLocale =
  | 'zh-CN'
  | 'en'
  | 'de'
  | 'es'
  | 'fr'
  | 'it'
  | 'ja'
  | 'ko'
  | 'pt-BR'
  | 'ru'
  | 'tr';

const TV_LOCALE_BY_BASE: Record<string, TvStudioHostLocale> = {
  zh: 'zh-CN',
  en: 'en',
  de: 'de',
  es: 'es',
  fr: 'fr',
  it: 'it',
  ja: 'ja',
  ko: 'ko',
  pt: 'pt-BR',
  ru: 'ru',
  tr: 'tr',
};

export function toTvLocale(locale: string): TvStudioHostLocale {
  const base = locale.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return TV_LOCALE_BY_BASE[base] ?? 'en';
}

export function readTvHostTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'dark';
  const attr = document.documentElement.getAttribute('data-theme');
  return attr === 'light' || attr === 'paper' ? 'light' : 'dark';
}

const TV_WORKSPACE_ID_RE = /^[\w-]+$/;

export function readValidTvWorkspaceId(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return TV_WORKSPACE_ID_RE.test(trimmed) ? trimmed : undefined;
}

export interface TvHostAgentModelOption {
  id: string;
  label: string;
  provider?: string;
}

export interface TvHostAgentModelsSync {
  models: readonly TvHostAgentModelOption[];
  defaultModelId?: string;
}

export function bindTvHostSync(
  getFrame: () => HTMLIFrameElement | null,
  locale: string,
  workspaceId?: string | null,
  effectiveWriteAccess?: 'writable' | 'read_only' | 'unknown' | null,
  agentModels?: TvHostAgentModelsSync | null,
): () => void {
  const validWorkspaceId = readValidTvWorkspaceId(workspaceId);
  const pushSync = () => {
    const target = getFrame()?.contentWindow;
    if (!target || typeof window === 'undefined') return;
    target.postMessage(
      {
        type: 'opentv:host-sync',
        theme: readTvHostTheme(),
        locale: toTvLocale(locale),
        ...(validWorkspaceId ? { workspaceId: validWorkspaceId } : {}),
        ...(effectiveWriteAccess ? { effectiveWriteAccess } : {}),
        ...(agentModels?.models.length
          ? {
              agentModels: agentModels.models.map((m) => ({
                id: m.id,
                label: m.label,
                ...(m.provider ? { provider: m.provider } : {}),
              })),
              ...(agentModels.defaultModelId ? { defaultAgentModelId: agentModels.defaultModelId } : {}),
            }
          : {}),
      },
      window.location.origin,
    );
  };
  pushSync();
  const handleReady = (event: MessageEvent) => {
    if (typeof window === 'undefined' || event.origin !== window.location.origin) return;
    if (event.source !== getFrame()?.contentWindow) return;
    const payload = event.data as { type?: unknown } | null;
    if (payload?.type === 'opentv:host-ready') {
      pushSync();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('message', handleReady);
  }
  const frame = getFrame();
  if (frame && typeof frame.addEventListener === 'function') {
    frame.addEventListener('load', pushSync);
  }
  const detachLoad = () => {
    if (frame && typeof frame.removeEventListener === 'function') {
      frame.removeEventListener('load', pushSync);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('message', handleReady);
    }
  };
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return detachLoad;
  }
  const observer = new MutationObserver(pushSync);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => {
    detachLoad();
    observer.disconnect();
  };
}

export interface TvCanvasFocusNodesMessage {
  type: 'opentv:focus-nodes';
  projectId?: string;
  canvasId?: string;
  nodeIds: string[];
  force?: boolean;
}

/** Sends a same-origin `opentv:focus-nodes` command to an embedded TV Studio canvas iframe. */
export function postTvCanvasFocusNodes(
  frame: HTMLIFrameElement | null,
  payload: Omit<TvCanvasFocusNodesMessage, 'type'>,
): boolean {
  const target = frame?.contentWindow;
  if (!target || typeof window === 'undefined') return false;
  const cleanIds = payload.nodeIds
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map(id => id.trim());
  if (cleanIds.length === 0) return false;
  target.postMessage(
    {
      type: 'opentv:focus-nodes',
      ...(payload.projectId ? { projectId: payload.projectId } : {}),
      ...(payload.canvasId ? { canvasId: payload.canvasId } : {}),
      nodeIds: cleanIds,
      force: payload.force ?? true,
    } satisfies TvCanvasFocusNodesMessage,
    window.location.origin,
  );
  return true;
}

export function buildTvCanvasArtifactUrl(
  projectId: string,
  canvasId: string,
  workspaceId?: string | null,
): string {
  const validWorkspaceId = readValidTvWorkspaceId(workspaceId);
  const wsQuery = validWorkspaceId ? `&workspaceId=${encodeURIComponent(validWorkspaceId)}` : '';
  const path = `/opentv-app/projects/${encodeURIComponent(projectId)}/canvas/${encodeURIComponent(canvasId)}?cloud=1&embed=studio${wsQuery}`;
  if (typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

export function tvCanvasEmbedPath(url?: string | null): string | null {
  if (!url) return null;
  const candidate = url.startsWith('/') ? fromPublic(url) : url;
  if (TV_CANVAS_PATH_RE.test(candidate)) return candidate;
  try {
    const parsed = new URL(candidate);
    const pathname = fromPublic(parsed.pathname);
    if (TV_CANVAS_PATH_RE.test(pathname)) {
      return `${pathname}${parsed.search}`;
    }
  } catch {
    // fail-open: non-URL strings simply do not match a TV canvas path
  }
  return null;
}

export function parseTvCanvasArtifactUrl(
  url?: string | null,
): { projectId: string; canvasId: string } | null {
  const embedPath = tvCanvasEmbedPath(url);
  if (!embedPath) return null;
  const match = TV_CANVAS_PATH_RE.exec(embedPath);
  if (!match?.[1] || !match?.[2]) return null;
  try {
    return {
      projectId: decodeURIComponent(match[1]),
      canvasId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export function parseTvStudioCanvasSubPath(
  subPath?: string | null,
): { projectId: string; canvasId?: string } | null {
  if (typeof subPath !== 'string') return null;
  const trimmed = subPath.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const match = TV_STUDIO_CANVAS_SUBPATH_RE.exec(normalized);
  if (!match?.[1]) return null;
  try {
    const projectId = decodeURIComponent(match[1]).trim();
    const canvasId = match[2] ? decodeURIComponent(match[2]).trim() : undefined;
    if (!projectId) return null;
    return canvasId ? { projectId, canvasId } : { projectId };
  } catch {
    // fail-open: malformed percent-encoding simply does not match a TV canvas subpath
    return null;
  }
}

export function isTvCanvasArtifact(
  artifact?: Partial<Pick<SuperAgentArtifact, 'kind' | 'url'>> | null,
): boolean {
  return Boolean(artifact?.kind === 'web' && tvCanvasEmbedPath(artifact.url));
}

export function isRemoteWebArtifact(
  artifact?: Partial<Pick<SuperAgentArtifact, 'kind' | 'url'>> | null,
): boolean {
  return Boolean(artifact?.kind === 'web' && !isTvCanvasArtifact(artifact));
}

export interface TvHandoffLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly uploadTimeoutMs: number;
}

export const DEFAULT_TV_HANDOFF_LIMITS: TvHandoffLimits = {
  maxFiles: 30,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  uploadTimeoutMs: 55_000,
};

export const TV_HANDOFF_MAX_FILES = DEFAULT_TV_HANDOFF_LIMITS.maxFiles;
export const TV_HANDOFF_MAX_FILE_BYTES = DEFAULT_TV_HANDOFF_LIMITS.maxFileBytes;
export const TV_HANDOFF_MAX_TOTAL_BYTES = DEFAULT_TV_HANDOFF_LIMITS.maxTotalBytes;
export const TV_HANDOFF_UPLOAD_TIMEOUT_MS = DEFAULT_TV_HANDOFF_LIMITS.uploadTimeoutMs;

export function resolveTvHandoffLimits(overrides?: Partial<TvHandoffLimits>): TvHandoffLimits {
  const positiveInt = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : fallback;
  return {
    maxFiles: positiveInt(overrides?.maxFiles, DEFAULT_TV_HANDOFF_LIMITS.maxFiles),
    maxFileBytes: positiveInt(overrides?.maxFileBytes, DEFAULT_TV_HANDOFF_LIMITS.maxFileBytes),
    maxTotalBytes: positiveInt(overrides?.maxTotalBytes, DEFAULT_TV_HANDOFF_LIMITS.maxTotalBytes),
    uploadTimeoutMs: positiveInt(overrides?.uploadTimeoutMs, DEFAULT_TV_HANDOFF_LIMITS.uploadTimeoutMs),
  };
}

const TV_HANDOFF_BLOCKED_EXTENSIONS = new Set([
  'svg', 'svgz', 'xml', 'xhtml', 'htm', 'html', 'mhtml',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'exe', 'dll', 'bat', 'cmd', 'msi', 'com', 'scr', 'ps1', 'vbs', 'wsf',
  'app', 'dmg', 'pkg', 'deb', 'rpm', 'sh', 'bash', 'zsh', 'bin', 'run',
  'apk', 'ipa', 'so', 'dylib', 'jar', 'class', 'elf', 'sys', 'drv',
]);

const TV_HANDOFF_ALLOWED_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp',
  'mp4', 'mov', 'webm', 'm4v', 'mkv', 'avi',
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac',
  'txt', 'md', 'markdown', 'csv', 'fountain', 'srt', 'vtt', 'lrc', 'ass', 'ssa',
  'pdf', 'doc', 'docx', 'rtf', 'json', 'yaml', 'yml',
  'glb', 'gltf', 'obj', 'stl', '3mf',
]);

const TV_HANDOFF_BLOCKED_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'text/xml',
  'application/xml',
  'application/xhtml+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'text/ecmascript',
  'application/ecmascript',
  'application/x-sh',
  'application/x-shellscript',
  'text/x-shellscript',
]);

function isBlockedTvHandoffMime(mime: string): boolean {
  if (!mime) return false;
  if (TV_HANDOFF_BLOCKED_MIMES.has(mime)) return true;
  if (mime.endsWith('+xml')) return true;
  if (mime.includes('svg') || mime.includes('html') || mime.includes('javascript') || mime.includes('ecmascript')) {
    return true;
  }
  return /(?:^|[/-])x-?(?:sh|bash|zsh|shell|shellscript)$/.test(mime);
}

const TV_HANDOFF_SAFE_EXTENSIONLESS_TEXT_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/vtt',
  'text/srt',
]);

const TV_HANDOFF_SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
]);

function extractHandoffFileExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function isAllowedTvHandoffFile(
  file: { name: string; size?: number; type?: string },
  limits?: Partial<TvHandoffLimits>,
): {
  ok: true;
} | {
  ok: false;
  reason: 'empty' | 'too_large' | 'unsupported_type';
} {
  const maxFileBytes = resolveTvHandoffLimits(limits).maxFileBytes;
  if (typeof file.size === 'number') {
    if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, reason: 'empty' };
    if (file.size > maxFileBytes) return { ok: false, reason: 'too_large' };
  }
  const mime = (file.type || '').split(';')[0].trim().toLowerCase();
  if (isBlockedTvHandoffMime(mime)) {
    return { ok: false, reason: 'unsupported_type' };
  }
  const ext = extractHandoffFileExtension(file.name || '');
  if (ext) {
    if (TV_HANDOFF_BLOCKED_EXTENSIONS.has(ext) || !TV_HANDOFF_ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, reason: 'unsupported_type' };
    }
    return { ok: true };
  }
  if (!mime) return { ok: false, reason: 'unsupported_type' };
  if (
    TV_HANDOFF_SAFE_IMAGE_MIMES.has(mime)
    || mime.startsWith('video/')
    || mime.startsWith('audio/')
    || mime === 'application/pdf'
    || mime === 'application/json'
    || TV_HANDOFF_SAFE_EXTENSIONLESS_TEXT_MIMES.has(mime)
  ) {
    return { ok: true };
  }
  return { ok: false, reason: 'unsupported_type' };
}

/**
 * Tighten-only permission mode merge for iframe handoffs:
 * an embedded studio payload may tighten `'auto'` -> `'on-request'`,
 * but MUST NEVER relax the host's `'on-request'` back to `'auto'`.
 */
export function tightenHandoffPermissionMode(
  hostMode: TvSuperAgentPermissionMode,
  handoffMode?: TvSuperAgentPermissionMode,
): TvSuperAgentPermissionMode {
  if (hostMode === 'on-request' || handoffMode === 'on-request') {
    return 'on-request';
  }
  return 'auto';
}

export type TvSuperAgentExecutionMode = 'auto' | 'plan' | 'canvas';
export type TvSuperAgentPermissionMode = 'on-request' | 'auto';

export type TvSuperAgentLaunchPayload = {
  handoffId?: string;
  prompt: string;
  title?: string;
  autoSend?: boolean;
  projectId?: string;
  canvasId?: string;
  files?: File[];
  aspectRatio?: string;
  executionMode?: TvSuperAgentExecutionMode;
  permissionMode?: TvSuperAgentPermissionMode;
  modelId?: string;
};

function isFileLike(value: unknown): value is File {
  if (!value || typeof value !== 'object') return false;
  if (typeof File !== 'undefined' && value instanceof File) return true;
  // Cross-realm structured-cloned File objects from a same-origin iframe may fail `instanceof File`.
  const candidate = value as Partial<File>;
  return (
    typeof candidate.name === 'string'
    && typeof candidate.size === 'number'
    && typeof candidate.type === 'string'
    && typeof candidate.arrayBuffer === 'function'
  );
}

/**
 * Validates and normalizes an incoming `opentv:super-agent` postMessage payload.
 * Supports both 0->1 home launches (no projectId/canvasId, optional File[]) and
 * canvas/storyboard follow-up launches (projectId + canvasId).
 */
export function parseTvSuperAgentLaunchMessage(raw: unknown): TvSuperAgentLaunchPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  if (payload.type !== 'opentv:super-agent' || typeof payload.prompt !== 'string') return null;
  const prompt = payload.prompt.trim();

  const handoffId = typeof payload.handoffId === 'string' && payload.handoffId.trim()
    ? payload.handoffId.trim().slice(0, 128)
    : undefined;
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim().slice(0, 160)
    : undefined;
  const autoSend = typeof payload.autoSend === 'boolean' ? payload.autoSend : undefined;
  const projectId = typeof payload.projectId === 'string' && payload.projectId.trim()
    ? payload.projectId.trim()
    : undefined;
  const canvasId = typeof payload.canvasId === 'string' && payload.canvasId.trim()
    ? payload.canvasId.trim()
    : undefined;
  const aspectRatio = typeof payload.aspectRatio === 'string' && payload.aspectRatio.trim()
    ? payload.aspectRatio.trim()
    : undefined;
  const executionMode =
    payload.executionMode === 'auto' || payload.executionMode === 'plan' || payload.executionMode === 'canvas'
      ? payload.executionMode
      : undefined;
  const permissionMode =
    payload.permissionMode === 'on-request' || payload.permissionMode === 'auto'
      ? payload.permissionMode
      : undefined;
  const modelId = typeof payload.modelId === 'string' && payload.modelId.trim()
    ? payload.modelId.trim().slice(0, 128)
    : undefined;
  const files = Array.isArray(payload.files)
    ? payload.files.filter(isFileLike)
    : undefined;

  if (!prompt && !(projectId && canvasId) && !(files && files.length > 0)) {
    return null;
  }

  return {
    ...(handoffId ? { handoffId } : {}),
    prompt,
    ...(title ? { title } : {}),
    ...(autoSend !== undefined ? { autoSend } : {}),
    ...(projectId ? { projectId } : {}),
    ...(canvasId ? { canvasId } : {}),
    ...(files && files.length > 0 ? { files } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(executionMode ? { executionMode } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

export type TvCanvasNodeRef = {
  id: string;
  type: string;
  label: string;
  prompt?: string;
  model?: string;
  status?: string;
};

export type TvCanvasAttachPayload = {
  handoffId?: string;
  projectId?: string;
  canvasId?: string;
  nodes: TvCanvasNodeRef[];
};

const MAX_TV_ATTACH_NODES = 20;

/**
 * Validates and normalizes an incoming `opentv:attach-nodes` postMessage payload
 * sent from an embedded TV Canvas split-pane into the host SuperAgent composer.
 */
export function parseTvCanvasAttachMessage(raw: unknown): TvCanvasAttachPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  if (payload.type !== 'opentv:attach-nodes' || !Array.isArray(payload.nodes)) return null;

  const nodes: TvCanvasNodeRef[] = [];
  const seen = new Set<string>();
  for (const item of payload.nodes) {
    if (nodes.length >= MAX_TV_ATTACH_NODES) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 128) : '';
    const type = typeof rec.type === 'string' ? rec.type.trim().slice(0, 32) : '';
    if (!id || !type || seen.has(id)) continue;
    seen.add(id);
    const label = typeof rec.label === 'string' && rec.label.trim()
      ? rec.label.trim().slice(0, 120)
      : id;
    const prompt = typeof rec.prompt === 'string' && rec.prompt.trim()
      ? rec.prompt.trim().slice(0, 240)
      : undefined;
    const model = typeof rec.model === 'string' && rec.model.trim()
      ? rec.model.trim().slice(0, 120)
      : undefined;
    const status = typeof rec.status === 'string' && rec.status.trim()
      ? rec.status.trim().slice(0, 32)
      : undefined;
    nodes.push({
      id,
      type,
      label,
      ...(prompt ? { prompt } : {}),
      ...(model ? { model } : {}),
      ...(status ? { status } : {}),
    });
  }
  if (nodes.length === 0) return null;

  const handoffId = typeof payload.handoffId === 'string' && payload.handoffId.trim()
    ? payload.handoffId.trim().slice(0, 128)
    : undefined;
  const projectId = typeof payload.projectId === 'string' && payload.projectId.trim()
    ? payload.projectId.trim().slice(0, 128)
    : undefined;
  const canvasId = typeof payload.canvasId === 'string' && payload.canvasId.trim()
    ? payload.canvasId.trim().slice(0, 128)
    : undefined;

  return {
    ...(handoffId ? { handoffId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(canvasId ? { canvasId } : {}),
    nodes,
  };
}

export function formatTvCanvasNodesContext(
  nodes: readonly TvCanvasNodeRef[],
  labels?: {
    multiTitle?: string;
    header?: string;
    moreSuffix?: string;
  },
): { title: string; subtitle: string; comment: string } {
  const title = nodes.length === 1
    ? nodes[0].label
    : (labels?.multiTitle || `${nodes.length} Canvas Nodes`);
  const extraCount = nodes.length > 3 ? nodes.length - 3 : 0;
  const subtitle = nodes.slice(0, 3).map(n => n.label).join(', ')
    + (extraCount > 0 ? (labels?.moreSuffix || ` +${extraCount}`) : '');
  const lines = nodes.map(n => {
    const meta = [n.type, n.model, n.status].filter(Boolean).join(', ');
    const promptPart = n.prompt ? ` — "${n.prompt}"` : '';
    return `- [${n.id}] ${n.label}${meta ? ` (${meta})` : ''}${promptPart}`;
  });
  const header = labels?.header || 'Selected TV Canvas nodes:';
  return {
    title,
    subtitle,
    comment: `${header}\n${lines.join('\n')}`,
  };
}
