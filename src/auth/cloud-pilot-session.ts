import type { CloudDataOwner } from '../contracts/cloud-data-owner.ts';
import type { AmrIdentityClient } from './amr-identity.ts';
import { amrPilotIdentitySchema, type AmrPilotSession } from './amr-pilot-auth.ts';
import { hasMinRole } from './rbac.ts';
import { amrPilotSessionCacheKey } from './session.ts';
import type { AuthKeyValueCache, AuthStore } from './store.ts';
import type { AuthContext } from './types.ts';

/**
 * The AMR identity of a signed-in browser session, by the hash of its session token. Null once the person signed
 * out or the session expired; `unknown` when the session is active but the auth cache lost its AMR identity, so a
 * cache flush is not taken for a sign-out. Built per request, and by the cloud bridge for turns it picks up
 * (OPEND-6259).
 */
export function amrPilotSession(
  sessionKey: string,
  authCache: Pick<AuthKeyValueCache, 'get'>,
  authStore: Pick<AuthStore, 'findActiveSessionByTokenHash'> & Partial<Pick<AuthStore, 'findMembership'>>,
  options?: { externalWorkspaceId?: string | null },
): AmrPilotSession {
  return {
    key: sessionKey,
    async readIdentity() {
      const raw = await authCache.get(amrPilotSessionCacheKey(sessionKey));
      const activeSession = await authStore.findActiveSessionByTokenHash(sessionKey);
      if (!activeSession) return null;
      if (!raw) return 'unknown';
      const parsed = amrPilotIdentitySchema.parse(JSON.parse(raw));
      let targetExternalWorkspaceId = options?.externalWorkspaceId ?? undefined;
      if (targetExternalWorkspaceId === undefined && authStore.findMembership) {
        const membership = await authStore.findMembership(activeSession.workspaceId, activeSession.userId);
        targetExternalWorkspaceId = membership?.workspace.externalWorkspaceId ?? undefined;
      }
      return targetExternalWorkspaceId
        ? { ...parsed, workspace: targetExternalWorkspaceId }
        : parsed;
    },
  };
}

/**
 * Resolves whether a cloud Pilot turn may mount Shelf projects read-write (`rw`).
 * Requires an active local editor+ membership AND, in OIDC mode when AMR identity lookup is available,
 * live AMR confirmation that `effectiveWriteAccess === 'writable'` and the live AMR workspace role is editor+.
 * Fails closed to read-only whenever AMR reports `read_only`, `unknown`, or lookup failure.
 */
export async function resolveCloudPilotWriteAccess(
  authStore: Pick<AuthStore, 'findMembership'>,
  owner: CloudDataOwner,
  options?: {
    authMode?: AuthContext['authMode'];
    amrIdentity?: Pick<AmrIdentityClient, 'lookupIdentity'>;
  },
): Promise<boolean> {
  const membership = await authStore.findMembership(owner.workspaceId, owner.userId);
  if (!membership || !hasMinRole(membership, 'editor')) return false;
  if (options?.authMode === 'oidc' && options.amrIdentity) {
    if (!membership.user.oidcSub) return false;
    try {
      const lookup = await options.amrIdentity.lookupIdentity(membership.user.oidcSub, {
        externalWorkspaceId: membership.workspace.externalWorkspaceId ?? undefined,
      });
      if (lookup.kind !== 'ok' || !lookup.data.workspace) return false;
      if (lookup.data.workspace.effectiveWriteAccess !== 'writable') return false;
      if (!hasMinRole({ role: lookup.data.workspace.role === 'member' ? 'editor' : lookup.data.workspace.role }, 'editor')) {
        return false;
      }
    } catch {
      // fail-open: AMR lookup failure intentionally fails closed to read-only project mount
      return false;
    }
  }
  return true;
}
