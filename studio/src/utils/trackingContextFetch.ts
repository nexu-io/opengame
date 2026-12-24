import { apiRelativePath } from '../../../shared/api-paths';
import { readPublicBase } from '../../../shared/public-base';
import { currentTrackingContext } from '../../../tracking/browser-attribution';

const revocationListeners = new Set<() => void>();

export function onWorkspaceRevoked(listener: () => void) {
  revocationListeners.add(listener);
  return () => { revocationListeners.delete(listener); };
}

export function notifyWorkspaceRevoked() {
  for (const listener of revocationListeners) listener();
}

// Keep signed-storage and cross-origin play redirects free of custom headers.
// A header on the same-origin first hop travels to the destination and can
// trigger a CORS preflight there. The storage families mirror the exclusions in
// packages/observability/browser.ts; game play may also redirect off-origin.
const redirectingAssetRoutes = [
  /^\/projects\/[^/]+\/(?:preview|sprite-sheet|image-thumbnail|thumbnail|renders\/file)(?:\/|$)/,
  /^\/assets\/[^/]+\/versions\/[^/]+\/(?:file|thumbnail)(?:\/|$)/,
  /^\/(?:render|exports)\/[^/]+\/(?:view|download)(?:\/|$)/,
  /^\/project-archives\/[^/]+\/file(?:\/|$)/,
  /^\/templates\/[^/]+\/(?:source|poster|preview)(?:\/|$)/,
  /^\/template-source(?:\/|$)/,
  /^\/games\/[^/]+\/play(?:\/|$)/,
];

/** Only same-origin Studio API requests that stay on the API origin receive the landing context. */
export function trackingContextForRequest(input: RequestInfo | URL): string | undefined {
  if (typeof window === 'undefined') return undefined;
  let url: URL;
  try {
    url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, window.location.href);
  } catch {
    return undefined;
  }
  const path = apiRelativePath(url.pathname);
  if (url.origin !== window.location.origin || !path || redirectingAssetRoutes.some(route => route.test(path))) return undefined;
  return currentTrackingContext();
}

export function trackingContextRequestInit(input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined {
  const context = trackingContextForRequest(input);
  if (!context) return init;
  // RequestInit.headers replaces Request.headers when supplied, just as native fetch does.
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (headers.get('X-Tracking-Context') === context) return init;
  headers.set('X-Tracking-Context', context);
  return { ...init, headers };
}

/**
 * Cover every application API fetch, including callers following server-returned
 * URLs rather than going through gatewayRequest/motionApi. Install before the
 * shell or lazy routes can start fetching. Other origins, asset redirects and paths are untouched.
 */
export function installTrackingContextFetch(host: Window = window): () => void {
  if (typeof host.fetch !== 'function') return () => {};
  const original = host.fetch;
  const wrapped: typeof fetch = async (input, init) => {
    const response = await original.call(host, input, trackingContextRequestInit(input, init));
    // Keep the original denial intact. Never replay a request in the fallback workspace.
    if ((response.status === 403 || response.status === 404) && response.headers.get('X-Workspace-Revoked') === '1' && response.url && !response.redirected) {
      const url = new URL(response.url);
      const prefix = readPublicBase()?.apiPrefix;
      const path = prefix && url.pathname.startsWith(prefix + '/') ? url.pathname.slice(prefix.length) : url.pathname;
      // Editor APIs also use /api/. Do not expand the set of routes receiving tracking headers.
      if (url.origin === host.location.origin && (apiRelativePath(path) || path.startsWith('/api/'))) {
        notifyWorkspaceRevoked();
      }
    }
    return response;
  };
  host.fetch = wrapped;
  return () => { if (host.fetch === wrapped) host.fetch = original; };
}
