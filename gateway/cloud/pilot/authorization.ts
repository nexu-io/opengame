import type { PilotClient } from '@powerformer-internal/pilot-sdk';
import {
  AmrPilotAuthError,
  type AmrPilotAuthClient,
  type AmrPilotIdentity,
  type AmrPilotSession,
} from '../../../src/auth/amr-pilot-auth.ts';
import { createPilotClient, pilotAddresses } from './client.ts';
import { CloudTurnError } from './models.ts';

export const PILOT_GRANT_RENEW_FRACTION = 0.5;
export const PILOT_GRANT_MIN_RENEW_INTERVAL_MS = 30_000;
export const PILOT_GRANT_RETRY_INTERVAL_MS = 15_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface PilotAuthorizationTimerHandle {
  unref?: () => unknown;
}

export interface PilotAuthorizationTimers {
  setTimeout(callback: () => void, ms: number): PilotAuthorizationTimerHandle;
  clearTimeout(handle: PilotAuthorizationTimerHandle): void;
}

export interface PilotAuthorizationOptions {
  /** Fraction of remaining grant lifetime to wait before renewing (0 < fraction < 1). */
  renewFraction?: number;
  /** Minimum delay between scheduled renewals to prevent tight loops under clock skew. */
  minRenewIntervalMs?: number;
  /** Delay between retries after a transient renewal failure until the known expiry passes. */
  retryIntervalMs?: number;
  /** Clock returning epoch milliseconds; defaults to Date.now. */
  now?: () => number;
  /** Timer implementation; defaults to global setTimeout/clearTimeout. */
  timers?: PilotAuthorizationTimers;
}

export interface PilotGrantLease {
  client: PilotClient;
  revoke(): Promise<void>;
}

export interface PilotAccess {
  sessionKey?: string;
  open(): Promise<PilotGrantLease>;
}

const defaultTimers: PilotAuthorizationTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function sameIdentity(
  actual: AmrPilotIdentity | null,
  expected: Pick<AmrPilotIdentity, 'actor' | 'workspace'>,
): boolean {
  return actual !== null && actual.actor === expected.actor && actual.workspace === expected.workspace;
}

export function createPilotAuthorization(
  auth: AmrPilotAuthClient,
  env: NodeJS.ProcessEnv,
  options: PilotAuthorizationOptions = {},
) {
  const active = new Map<string, Set<() => Promise<void>>>();
  const sessionRequired = () => new CloudTurnError(401, 'AMR_SESSION_REQUIRED', 'Sign in again to use cloud models.');
  const renewFraction = options.renewFraction !== undefined && options.renewFraction > 0 && options.renewFraction < 1
    ? options.renewFraction
    : PILOT_GRANT_RENEW_FRACTION;
  const minRenewIntervalMs = Math.max(1, Math.floor(options.minRenewIntervalMs ?? PILOT_GRANT_MIN_RENEW_INTERVAL_MS));
  const retryIntervalMs = Math.max(1, Math.floor(options.retryIntervalMs ?? PILOT_GRANT_RETRY_INTERVAL_MS));
  const now = options.now ?? (() => Date.now());
  const timers = options.timers ?? defaultTimers;

  async function open(session: AmrPilotSession | undefined): Promise<PilotGrantLease> {
    if (!session) throw sessionRequired();
    const readIdentity = () => session.readIdentity().catch(() => {
      throw new CloudTurnError(503, 'PILOT_AUTH_UNAVAILABLE', 'Unable to verify your cloud session.');
    });
    const identity = await readIdentity();
    if (!identity) throw sessionRequired();
    const addresses = pilotAddresses(env);
    if (!addresses.length) {
      throw new CloudTurnError(503, 'PILOT_UNAVAILABLE', 'The cloud Agent is unavailable.');
    }
    const grant = await auth.issuePilotGrant(identity).catch(error => {
      if (error instanceof AmrPilotAuthError && error.status === 403) {
        throw new CloudTurnError(403, 'PILOT_AUTH_FORBIDDEN', 'Your AMR account cannot use this cloud workspace.');
      }
      throw new CloudTurnError(503, 'PILOT_AUTH_UNAVAILABLE', 'Unable to authorize the cloud Agent.');
    });

    let leases = active.get(session.key);
    if (!leases) {
      leases = new Set();
      active.set(session.key, leases);
    }
    const tracked = leases;
    let revocation: Promise<void> | undefined;
    let renewalStopped = false;
    let renewalTimer: PilotAuthorizationTimerHandle | undefined;
    const renewalAbort = new AbortController();
    let expiresAt = Date.parse(grant.expires);

    const stopRenewal = () => {
      renewalStopped = true;
      renewalAbort.abort();
      if (renewalTimer !== undefined) {
        timers.clearTimeout(renewalTimer);
        renewalTimer = undefined;
      }
    };

    const revoke = () => {
      stopRenewal();
      return revocation ??= auth.revokePilotGrant(grant)
        .catch(() => console.warn('[pilot-auth] Could not revoke a Pilot grant'))
        .finally(() => {
          tracked.delete(revoke);
          if (!tracked.size) active.delete(session.key);
        });
    };
    tracked.add(revoke);

    const scheduleTimer = (delayMs: number, task: () => void) => {
      if (renewalStopped || revocation) return;
      if (renewalTimer !== undefined) {
        timers.clearTimeout(renewalTimer);
        renewalTimer = undefined;
      }
      const safeDelay = Math.max(0, Math.floor(delayMs));
      if (safeDelay > MAX_TIMEOUT_MS) {
        // Chunk delays above the 32-bit timer cap so Node.js does not overflow to 1 ms.
        const targetAt = now() + safeDelay;
        const handle = timers.setTimeout(() => {
          renewalTimer = undefined;
          if (renewalStopped || revocation) return;
          scheduleTimer(targetAt - now(), task);
        }, MAX_TIMEOUT_MS);
        handle?.unref?.();
        renewalTimer = handle;
        return;
      }
      const handle = timers.setTimeout(() => {
        renewalTimer = undefined;
        task();
      }, safeDelay);
      handle?.unref?.();
      renewalTimer = handle;
    };

    const scheduleRetry = () => {
      if (renewalStopped || revocation) return;
      const remainingMs = expiresAt - now();
      if (!Number.isFinite(remainingMs) || remainingMs <= retryIntervalMs) {
        stopRenewal();
        return;
      }
      scheduleTimer(retryIntervalMs, () => {
        if (renewalStopped || revocation) return;
        if (now() >= expiresAt) {
          stopRenewal();
          return;
        }
        void renewOnce();
      });
    };

    const scheduleNextRenewal = () => {
      if (renewalStopped || revocation || !Number.isFinite(expiresAt)) return;
      const remainingMs = expiresAt - now();
      const delayMs = Math.max(minRenewIntervalMs, Math.floor(remainingMs * renewFraction));
      scheduleTimer(delayMs, () => {
        void renewOnce();
      });
    };

    const renewOnce = async () => {
      if (renewalStopped || revocation) return;
      let current: AmrPilotIdentity | null;
      try {
        current = await session.readIdentity();
      } catch {
        if (renewalStopped || revocation) return;
        scheduleRetry();
        return;
      }
      if (renewalStopped || revocation) return;
      if (!sameIdentity(current, grant)) {
        void revoke();
        return;
      }
      try {
        const renewed = await auth.renewPilotGrant(grant, { signal: renewalAbort.signal });
        if (renewalStopped || revocation) return;
        const nextExpiresAt = Date.parse(renewed.expires);
        if (!Number.isFinite(nextExpiresAt) || nextExpiresAt <= now()) {
          scheduleRetry();
          return;
        }
        expiresAt = nextExpiresAt;
        scheduleNextRenewal();
      } catch (error) {
        if (renewalStopped || revocation) return;
        if (error instanceof AmrPilotAuthError && error.rejected) {
          stopRenewal();
          console.warn(`[pilot-auth] Stopped renewing a Pilot grant (HTTP ${error.status})`);
          return;
        }
        scheduleRetry();
      }
    };

    try {
      // Logout can race issuance or the session recheck. Revoke the late grant in both cases.
      if (!sameIdentity(await readIdentity(), grant) || revocation) throw sessionRequired();
      const client = createPilotClient(env, {
        getTicket: async () => {
          if (revocation) throw new Error('The Pilot grant has been revoked.');
          return grant.token;
        },
      }, addresses)!;
      scheduleNextRenewal();
      return { client, revoke };
    } catch (error) {
      await revoke();
      throw error;
    }
  }

  return {
    access(session: AmrPilotSession | undefined): PilotAccess {
      return { sessionKey: session?.key, open: () => open(session) };
    },
    async revokeSession(sessionKey: string): Promise<void> {
      await Promise.all([...active.get(sessionKey) ?? []].map(revoke => revoke()));
    },
  };
}

export async function withPilotGrant<T>(
  access: PilotAccess,
  run: (client: PilotClient) => Promise<T>,
): Promise<T> {
  const grant = await access.open();
  try {
    return await run(grant.client);
  } finally {
    await grant.revoke();
  }
}
