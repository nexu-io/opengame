import { randomUUID } from 'node:crypto';
import { CloudError } from '../contracts/errors.ts';
import type { Logger } from '../infra/logger.ts';
import type { AmrIdentityLookupResponse, AmrIdentityLookupResult } from './amr-identity.ts';
import type { AuthKeyValueCache } from './store.ts';

type LookupFailureReason = 'timeout' | 'transport' | 'upstream_http' | 'invalid_response' | 'missing_workspace';

const MAX_PENDING_IDENTITY_LOOKUPS = 1024;

export class LookupFailure extends Error {
  readonly reason: LookupFailureReason;
  readonly upstreamStatus?: number;

  constructor(reason: LookupFailureReason, message: string, context: { upstreamStatus?: number; cause?: unknown }) {
    super(message, { cause: context.cause });
    this.reason = reason;
    this.upstreamStatus = context.upstreamStatus;
  }

  // Each caller needs its own correlation ID, even when the upstream failure was shared.
  forRequest(logger: Pick<Logger, 'warn'>): CloudError {
    const diagnosticId = randomUUID();
    logger.warn('AMR identity lookup unavailable', {
      diagnosticId,
      reason: this.reason,
      upstreamStatus: this.upstreamStatus,
    });
    return new CloudError('AUTH_UNAVAILABLE', this.message, { status: 503, details: { diagnosticId }, cause: this.cause });
  }
}

interface Lookup {
  cacheKey: string;
  authUserId: string;
  externalWorkspaceId?: string | null;
  bypassCache?: boolean;
  cache: AuthKeyValueCache;
  cacheTtlSec: number;
  timeoutMs: number;
  fetch: (signal: AbortSignal) => Promise<AmrIdentityLookupResult>;
}

export class IdentityRequests {
  private readonly pending = new Map<string, {
    authUserId: string;
    externalWorkspaceId?: string | null;
    result: Promise<AmrIdentityLookupResult>;
  }>();

  async lookup(options: Lookup): Promise<AmrIdentityLookupResult> {
    const { authUserId, cacheKey, cache, cacheTtlSec, timeoutMs } = options;
    if (!options.bypassCache) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        try {
          const parsed = JSON.parse(cached) as AmrIdentityLookupResponse;
          if (parsed && parsed.active === true && parsed.workspace) {
            return { kind: 'ok', data: parsed };
          }
        } catch {
          await cache.del(cacheKey);
        }
      }
    }

    const current = this.pending.get(cacheKey);
    if (!options.bypassCache && current?.authUserId === authUserId &&
        current.externalWorkspaceId === options.externalWorkspaceId) {
      return structuredClone(await current.result);
    }

    // A live refresh supersedes ordinary misses, including any still running when it completes.
    if (options.bypassCache) this.pending.delete(cacheKey);
    const signal = AbortSignal.timeout(timeoutMs);
    const deadline = Promise.withResolvers<never>();
    const onTimeout = () => deadline.reject(new LookupFailure(
      'timeout', 'Temporarily unable to verify login state with OpenDesign account service.', { cause: signal.reason },
    ));
    // Also release waiters if the transport or body reader ignores cancellation.
    signal.addEventListener('abort', onTimeout, { once: true });
    const upstream = Promise.race([options.fetch(signal), deadline.promise]);
    const result: Promise<AmrIdentityLookupResult> = upstream.then(async (lookup) => {
      if (signal.aborted || (!options.bypassCache && this.pending.get(cacheKey)?.result !== result)) {
        return lookup;
      }
      if (options.bypassCache) this.pending.delete(cacheKey);
      if (lookup.kind === 'ok') {
        await cache.set(cacheKey, JSON.stringify(lookup.data), cacheTtlSec);
      } else if (options.bypassCache) {
        await cache.del(cacheKey);
      }
      return lookup;
    });
    if (!options.bypassCache && this.pending.size < MAX_PENDING_IDENTITY_LOOKUPS) {
      this.pending.set(cacheKey, { authUserId, externalWorkspaceId: options.externalWorkspaceId, result });
    }
    try {
      return await result;
    } finally {
      signal.removeEventListener('abort', onTimeout);
      if (this.pending.get(cacheKey)?.result === result) this.pending.delete(cacheKey);
    }
  }
}
