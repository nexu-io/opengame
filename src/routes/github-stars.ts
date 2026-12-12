import { Hono } from 'hono';
import {
  GITHUB_STARS_API_PATH,
  OPENGAME_REPOSITORY_SLUG,
  OPENGAME_STARS_SNAPSHOT,
} from '../../shared/github-stars.ts';

export { GITHUB_STARS_API_PATH };

const UPSTREAM_URL = `https://api.github.com/repos/${OPENGAME_REPOSITORY_SLUG}`;
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_ERROR_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_ERROR_COOLDOWN_MS = 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 4_000;
const PUBLIC_CACHE_CONTROL = 'public, max-age=300';
const SNAPSHOT_CACHE_CONTROL = 'no-store';

export type GithubStarsPayload = {
  repository: string;
  stargazers_count: number;
  count: number;
  source: 'live' | 'cache' | 'snapshot';
  verifiedAt: string;
};

export interface GithubStarsRoutesOptions {
  githubToken?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  cacheTtlMs?: number;
  errorCooldownMs?: number;
  timeoutMs?: number;
}

function parseBoundedCooldownMs(response: Response, nowMs: number, fallbackMs: number): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MAX_ERROR_COOLDOWN_MS, Math.max(fallbackMs, Math.round(seconds * 1000)));
    }
  }
  const rateLimitReset = response.headers.get('x-ratelimit-reset');
  if (rateLimitReset) {
    const resetEpochSec = Number(rateLimitReset);
    if (Number.isFinite(resetEpochSec) && resetEpochSec > 0) {
      const deltaMs = resetEpochSec * 1000 - nowMs;
      if (deltaMs > 0) {
        return Math.min(MAX_ERROR_COOLDOWN_MS, Math.max(fallbackMs, Math.round(deltaMs)));
      }
    }
  }
  return fallbackMs;
}

/**
 * Public read-only GitHub star proxy with in-memory TTL caching, single-flight deduplication,
 * and silent HTTP 200 fallback so shared NAT rate limits never leak 403 console errors to browsers.
 */
export function createGithubStarsRoutes(options: GithubStarsRoutesOptions = {}): Hono {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const errorCooldownMs = options.errorCooldownMs ?? DEFAULT_ERROR_COOLDOWN_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const githubToken = options.githubToken?.trim() || undefined;

  let cached: { count: number; fetchedAt: number; verifiedAt: string } | null = null;
  let retryAt = 0;
  let inflight: Promise<GithubStarsPayload> | null = null;

  const fallbackPayload = (): GithubStarsPayload => {
    if (cached) {
      return {
        repository: OPENGAME_REPOSITORY_SLUG,
        stargazers_count: cached.count,
        count: cached.count,
        source: 'cache',
        verifiedAt: cached.verifiedAt,
      };
    }
    return {
      repository: OPENGAME_REPOSITORY_SLUG,
      stargazers_count: OPENGAME_STARS_SNAPSHOT.count,
      count: OPENGAME_STARS_SNAPSHOT.count,
      source: 'snapshot',
      verifiedAt: OPENGAME_STARS_SNAPSHOT.verifiedAt,
    };
  };

  async function resolveStars(): Promise<GithubStarsPayload> {
    const current = now();
    if (cached && current - cached.fetchedAt < cacheTtlMs) {
      return {
        repository: OPENGAME_REPOSITORY_SLUG,
        stargazers_count: cached.count,
        count: cached.count,
        source: 'cache',
        verifiedAt: cached.verifiedAt,
      };
    }
    if (current < retryAt) {
      return fallbackPayload();
    }
    if (inflight) {
      return inflight;
    }

    inflight = (async () => {
      try {
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'opengame-cloud',
          'X-GitHub-Api-Version': '2022-11-28',
        };
        if (githubToken) {
          headers.Authorization = `Bearer ${githubToken}`;
        }
        const response = await fetchImpl(UPSTREAM_URL, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          const settledAt = now();
          retryAt = settledAt + parseBoundedCooldownMs(response, settledAt, errorCooldownMs);
          return fallbackPayload();
        }
        const body = (await response.json().catch(() => null)) as { stargazers_count?: unknown } | null;
        const count = body?.stargazers_count;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          retryAt = now() + errorCooldownMs;
          return fallbackPayload();
        }
        const fetchedAt = now();
        const verifiedAt = new Date(fetchedAt).toISOString();
        cached = { count, fetchedAt, verifiedAt };
        retryAt = 0;
        return {
          repository: OPENGAME_REPOSITORY_SLUG,
          stargazers_count: count,
          count,
          source: 'live',
          verifiedAt,
        };
      } catch {
        retryAt = now() + errorCooldownMs;
        return fallbackPayload();
      } finally {
        inflight = null;
      }
    })();

    return inflight;
  }

  const app = new Hono();
  app.get('/', async (c) => {
    const payload = await resolveStars();
    c.header('Cache-Control', payload.source === 'snapshot' ? SNAPSHOT_CACHE_CONTROL : PUBLIC_CACHE_CONTROL);
    return c.json(payload, 200);
  });
  return app;
}
