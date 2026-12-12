import type { GalleryTemplate } from '../../../shared/catalog';
import { apiUrl } from '../../../shared/api-paths';
import {
  GITHUB_STARS_API_ROUTE,
  OPENGAME_GITHUB_REPOSITORY,
  OPENGAME_REPOSITORY_SLUG,
  OPENGAME_STARS_SNAPSHOT,
} from '../../../shared/github-stars';
import {
  getCachedCloudDisklessMode,
  isCloudDisklessModeProbePending,
  resolvePendingCloudDisklessMode,
} from '../utils/cloudRuntime';

export { OPENGAME_GITHUB_REPOSITORY, OPENGAME_STARS_SNAPSHOT };
export const GITHUB_REPOSITORY = 'https://github.com/nexu-io/openmotion';
export const repositorySupportLinks = [
  { label: "What's new", href: `${GITHUB_REPOSITORY}/releases`, icon: 'history-line' },
  { label: 'Feedback', href: `${GITHUB_REPOSITORY}/issues/new/choose`, icon: 'chat-1-line' },
] as const;
const STARS_API = `https://api.github.com/repos/${OPENGAME_REPOSITORY_SLUG}`;
const CACHE_KEY = 'opengame.github-stars';
const CACHE_TTL = 5 * 60 * 1000;
type StarsCache = { count: number; at: number };

export function templateRepositoryUrl(template: GalleryTemplate): string {
  if (['product-promo', 'nyt-graph', 'decision-tree'].includes(template.id)) return `${GITHUB_REPOSITORY}/tree/main/template-library/${template.id}`;
  if (/^motion-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(template.id)) return `${GITHUB_REPOSITORY}/tree/main/library/templates/catalog/${template.id}`;
  return `${GITHUB_REPOSITORY}/tree/main/library/templates`;
}

/** One public request shared by both headers; persisted successes survive reloads. */
export function createRepositoryStarsReader(): () => Promise<number> {
  let cached: StarsCache | undefined;
  let pending: Promise<number> | undefined;
  let retryAt = 0;
  return function readStars(): Promise<number> {
    if (!cached) {
      try {
        const value = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as StarsCache | null;
        if (value && Number.isSafeInteger(value.count) && value.count >= 0 && Number.isFinite(value.at) && value.at <= Date.now()) cached = value;
      } catch { /* Unavailable or invalid storage must not affect navigation. */ }
    }
    // A stale count beats none: GitHub failures fall back to the last count seen here, then to the verified snapshot.
    const fallback = () => cached?.count ?? OPENGAME_STARS_SNAPSHOT.count;
    if (Date.now() < retryAt) return Promise.resolve(fallback());
    if (cached && Date.now() - cached.at < CACHE_TTL) return Promise.resolve(cached.count);
    if (pending) return pending;
    pending = (async () => {
      try {
        const cloud = getCachedCloudDisklessMode()
          || (isCloudDisklessModeProbePending() && await resolvePendingCloudDisklessMode());
        // In cloud mode, read from the server-cached same-origin endpoint so browsers never hit
        // api.github.com directly and trigger anonymous 60 req/h IP 403 errors.
        const response = cloud
          ? await fetch(apiUrl(GITHUB_STARS_API_ROUTE), { credentials: 'omit', signal: AbortSignal.timeout(5000) })
          : await fetch(STARS_API, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('GitHub unavailable');
        const payload = (await response.json()) as { stargazers_count?: unknown; count?: unknown; source?: unknown };
        const count = payload.stargazers_count ?? payload.count;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new Error('Invalid star count');
        if (payload.source === 'snapshot') {
          retryAt = Date.now() + 60_000;
          return cached?.count ?? count;
        }
        cached = { count, at: Date.now() };
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(cached)); } catch { /* Memory cache remains available. */ }
        return count;
      } catch {
        retryAt = Date.now() + 60_000;
        return fallback();
      } finally { pending = undefined; }
    })();
    return pending;
  };
}

export const readRepositoryStars = createRepositoryStarsReader();
