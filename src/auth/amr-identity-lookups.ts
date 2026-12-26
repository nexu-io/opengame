import type { AmrIdentityLookupResponse, AmrIdentityLookupResult } from './amr-identity.ts';
import type { IdentityCache } from './key-value-cache.ts';

export const MAX_AMR_IDENTITY_CACHE_TTL_SEC = 60;

export function amrIdentityCacheKey(authUserId: string, externalWorkspaceId?: string | null): string {
  // Preserve ordinary keys while distinguishing a literal "default" workspace and embedded delimiters.
  const workspace = externalWorkspaceId || null;
  if (authUserId.includes(':') || workspace === 'default' || workspace?.includes(':')) {
    return `om:amr:tuple:${JSON.stringify([authUserId, workspace])}`;
  }
  return `om:amr:id:${authUserId}:${workspace ?? 'default'}`;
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

export class IdentityLookups {
  private readonly options: IdentityLookupOptions;
  // The client fixes the upstream origin and service credential. No end-user credentials go to AMR.
  private readonly pending = new Map<string, Promise<AmrIdentityLookupResult>>();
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
    const key = JSON.stringify([authUserId, externalWorkspaceId || null, strictGame]);
    const current = this.pending.get(key);
    if (current && !bypassCache) return waitForIdentity(current, signal);

    // Forced reads neither consume nor supply a shared result. Detach older work without cancelling its callers.
    if (bypassCache) this.pending.delete(key);
    const lookup = this.runLookup(authUserId, { externalWorkspaceId, bypassCache, strictGame });
    if (bypassCache) return waitForIdentity(lookup, signal);
    const shared = lookup.finally(() => {
      if (this.pending.get(key) === shared) this.pending.delete(key);
    });
    this.pending.set(key, shared);
    return waitForIdentity(shared, signal);
  }

  private async runLookup(
    authUserId: string,
    options: Omit<LookupOptions, 'signal'>,
  ): Promise<AmrIdentityLookupResult> {
    const cacheKey = amrIdentityCacheKey(authUserId, options.externalWorkspaceId);
    const controller = new AbortController();
    const { signal } = controller;
    const deadlineMs = Date.now() + this.options.timeoutMs;
    const timer = setTimeout(() => controller.abort(this.options.timeoutError()), this.options.timeoutMs);
    try {
      // Redis commands and injected fetchers may never settle, even after the signal fires.
      const lookup = this.readIdentity(authUserId, options, cacheKey, signal, deadlineMs);
      const result = await waitForIdentity(lookup, signal);
      // Timer callbacks can run after an already queued I/O completion.
      if (Date.now() >= deadlineMs) throw this.options.timeoutError();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async readIdentity(
    authUserId: string,
    options: Omit<LookupOptions, 'signal'>,
    cacheKey: string,
    signal: AbortSignal,
    deadlineMs: number,
  ): Promise<AmrIdentityLookupResult> {
    const { cache, fetchIdentity } = this.options;
    if (!cache || options.strictGame) return fetchIdentity(authUserId, options, signal);
    // Reserve before reading. Only an authoritative result advances the applied revision.
    const { value, revision } = await cache.beginIdentityLookup(cacheKey, deadlineMs, !!options.bypassCache);
    signal.throwIfAborted();
    if (value) {
      try {
        const parsed = JSON.parse(value) as AmrIdentityLookupResponse;
        if (parsed?.active === true && parsed.authUserId === authUserId && parsed.workspace &&
            (!options.externalWorkspaceId || parsed.workspace.workspaceId === options.externalWorkspaceId)) {
          return { kind: 'ok', data: parsed };
        }
      } catch {
        // fail-open: ignore malformed cache data and require a fresh AMR result before any mutation.
      }
    }

    const result = await fetchIdentity(authUserId, options, signal);
    signal.throwIfAborted();
    if (result.kind === 'ok') {
      await cache.set(cacheKey, JSON.stringify(result.data), this.cacheTtlSec, deadlineMs, revision);
    } else {
      await cache.del(cacheKey, deadlineMs, revision);
    }
    return result;
  }
}
