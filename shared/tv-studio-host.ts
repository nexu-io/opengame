import type { SuperAgentArtifact } from './super-agent.ts';

const TV_CANVAS_PATH_RE = /^\/opentv-app\/projects\/([^/?#]+)\/canvas\/([^/?#]+)/;
const TV_LOCALE_MAP: Record<string, 'zh-CN' | 'en'> = {
  'zh-CN': 'zh-CN',
};

export function toTvLocale(locale: string): 'zh-CN' | 'en' {
  return TV_LOCALE_MAP[locale] ?? 'en';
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

export function bindTvHostSync(
  getFrame: () => HTMLIFrameElement | null,
  locale: string,
  workspaceId?: string | null,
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
      },
      window.location.origin,
    );
  };
  pushSync();
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {};
  }
  const observer = new MutationObserver(pushSync);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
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
  if (TV_CANVAS_PATH_RE.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (TV_CANVAS_PATH_RE.test(parsed.pathname)) {
      return `${parsed.pathname}${parsed.search}`;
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

export function isTvCanvasArtifact(
  artifact?: Pick<SuperAgentArtifact, 'kind' | 'url'> | null,
): boolean {
  return Boolean(artifact?.kind === 'web' && tvCanvasEmbedPath(artifact.url));
}

export function isRemoteWebArtifact(
  artifact?: Pick<SuperAgentArtifact, 'kind' | 'url'> | null,
): boolean {
  return Boolean(artifact?.kind === 'web' && !isTvCanvasArtifact(artifact));
}
