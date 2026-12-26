import type { AmrIdentityLookupResponse, AmrIdentityLookupResult } from './amr-identity.ts';
import type { IdentityCache, Revision } from './key-value-cache.ts';

export const MAX_AMR_IDENTITY_CACHE_TTL_SEC = 60;

export function amrIdentityCacheKey(authUserId: string, externalWorkspaceId?: string | null): string {
  // Older replicas do not check revisions and must not populate this namespace.
  const workspace = externalWorkspaceId || null;
  if (authUserId.includes(':') || workspace === 'default' || workspace?.includes(':')) {
    return `om:amr:v2:tuple:${JSON.stringify([authUserId, workspace])}`;
  }
  return `om:amr:v2:id:${authUserId}:${workspace ?? 'default'}`;
}

export interface LookupOptions {
  externalWorkspaceId?: string | null;
  bypassCache?: boolean;
  strictGame?: boolean;
  signal?: AbortSignal;
}

// A caller owns its wait, never the shared request or its upstream deadline.
async function waitForIdentity(
  lookup: Promise<AmrIdentityLookupResult>,
  signal?: AbortSignal,
): Promise<AmrIdentityLookupResult> {
  if (!signal) return lookup;
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([lookup, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

type FetchIdentity = (
  authUserId: string,
  options: Pick<LookupOptions, 'externalWorkspaceId' | 'strictGame'>,
  signal: AbortSignal,
) => Promise<AmrIdentityLookupResult>;

interface IdentityLookupOptions {
  cache?: IdentityCache;
  cacheTtlSec?: number;
  timeoutMs: number;
  timeoutError: () => Error;
  fetchIdentity: FetchIdentity;
}

interface PendingIdentity {
  revision?: Revision;
  result: Promise<AmrIdentityLookupResult>;
}

export class IdentityLookups {
  private readonly options: IdentityLookupOptions;
  // The client fixes the upstream origin and service credential. No end-user credentials go to AMR.
  private readonly pending = new Map<string, PendingIdentity>();
  private readonly cacheTtlSec: number;

  constructor(options: IdentityLookupOptions) {
    this.options = options;
    this.cacheTtlSec = Math.min(
      MAX_AMR_IDENTITY_CACHE_TTL_SEC,
      Math.max(1, Math.floor(options.cacheTtlSec ?? MAX_AMR_IDENTITY_CACHE_TTL_SEC)),
    );
  }

  async lookupIdentity(
    authUserId: string,
    { externalWorkspaceId, bypassCache = false, strictGame = false, signal }: LookupOptions = {},
  ): Promise<AmrIdentityLookupResult> {
    signal?.throwIfAborted();
    return waitForIdentity(this.runLookup(authUserId, { externalWorkspaceId, bypassCache, strictGame }), signal);
  }

  private async runLookup(
    authUserId: string,
    options: Omit<LookupOptions, 'signal'>,
  ): Promise<AmrIdentityLookupResult> {
    const controller = new AbortController();
    const { signal } = controller;
    const deadlineMs = Date.now() + this.options.timeoutMs;
    const timer = setTimeout(() => controller.abort(this.options.timeoutError()), this.options.timeoutMs);
    try {
      const result = await waitForIdentity(this.readIdentity(authUserId, options, signal, deadlineMs), signal);
      if (Date.now() >= deadlineMs) throw this.options.timeoutError();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async readIdentity(
    authUserId: string,
    options: Omit<LookupOptions, 'signal'>,
    signal: AbortSignal,
    deadlineMs: number,
  ): Promise<AmrIdentityLookupResult> {
    const key = JSON.stringify([authUserId, options.externalWorkspaceId || null, options.strictGame]);
    const cacheKey = amrIdentityCacheKey(authUserId, options.externalWorkspaceId);
    const cache = options.strictGame ? undefined : this.options.cache;
    if (options.bypassCache) this.pending.delete(key);

    // Each caller observes the applied revision before joining, even when a different
    // replica performed the refresh. Revalidation uses the original deadline.
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const entry = cache && await cache.beginIdentityLookup(cacheKey, deadlineMs, !!options.bypassCache || attempt > 0);
      signal.throwIfAborted();
      if (entry?.value && cache) {
        const data = parseIdentity(entry.value, authUserId, options.externalWorkspaceId);
        if (data) {
          if (await cache.isIdentityCurrent(cacheKey, entry.revision, true)) return { kind: 'ok', data };
          continue;
        }
      }

      const revision = entry?.revision;
      let flight = this.pending.get(key);
      if (options.bypassCache || !flight || flight.revision?.generation !== revision?.generation ||
          flight.revision?.applied !== revision?.applied) {
        const result = waitForIdentity(
          this.fetchAndCache(authUserId, options, signal, deadlineMs, cacheKey, cache, revision), signal,
        );
        flight = { revision, result };
        if (!options.bypassCache) {
          this.pending.set(key, flight);
          const clear = () => {
            if (this.pending.get(key) === flight) this.pending.delete(key);
          };
          void result.then(clear, clear);
        }
      }
      const result = await flight.result;
      signal.throwIfAborted();
      // A forced denial is private to its caller. Replaying it could erase a newer grant.
      if (options.bypassCache && result.kind !== 'ok') return result;
      if (!cache || !flight.revision || await cache.isIdentityCurrent(cacheKey, flight.revision, false)) return result;
    }
    throw this.options.timeoutError();
  }

  private async fetchAndCache(
    authUserId: string,
    options: Omit<LookupOptions, 'signal'>,
    signal: AbortSignal,
    deadlineMs: number,
    cacheKey: string,
    cache?: IdentityCache,
    revision?: Revision,
  ): Promise<AmrIdentityLookupResult> {
    const result = await this.options.fetchIdentity(authUserId, options, signal);
    signal.throwIfAborted();
    if (cache && revision) {
      if (result.kind === 'ok') {
        await cache.set(cacheKey, JSON.stringify(result.data), this.cacheTtlSec, deadlineMs, revision);
      } else {
        await cache.del(cacheKey, deadlineMs, revision);
      }
    }
    return result;
  }
}

function parseIdentity(value: string, authUserId: string, workspace?: string | null) {
  try {
    const parsed = JSON.parse(value) as AmrIdentityLookupResponse;
    if (parsed?.active === true && parsed.authUserId === authUserId && parsed.workspace &&
        (!workspace || parsed.workspace.workspaceId === workspace)) return parsed;
  } catch {
    // fail-open: ignore malformed cache data and require a fresh AMR result before any mutation.
  }
  return null;
}
