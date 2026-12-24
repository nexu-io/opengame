import { CloudError, isCloudError } from '../contracts/errors.ts';
import type { AuthContext } from '../contracts/auth.ts';
import { amrIdentityCacheKey, type AmrIdentityClient, type AmrIdentityLookupResponse } from './amr-identity.ts';
import { syncAmrPilotSessionWorkspaceCache } from './amr-pilot-auth.ts';
import { sessionCacheKey, type ResolvedBrowserSession } from './session.ts';
import type { AuthKeyValueCache, AuthStore } from './store.ts';

// Only an unscoped browser bootstrap may repair a stale browser selection.
// Recheck AMR before persisting anything. Never change the account default.
export async function resolveDesignSession(
  deps: { store: AuthStore; cache?: AuthKeyValueCache },
  amr: AmrIdentityClient,
  session: ResolvedBrowserSession,
  options: {
    allowRecovery: boolean;
    missingTeam?: string;
    onRevoked?: (error: CloudError) => CloudError;
  },
): Promise<{ auth: AuthContext; identity: AmrIdentityLookupResponse; recoveredFromTeam?: true }> {
  const { allowRecovery, missingTeam } = options;
  const local = session.auth;
  const denied = () => new CloudError('WORKSPACE_FORBIDDEN', 'Workspace membership unavailable.', { status: 403 });
  let workspaceMismatch = false;
  const verify = async (workspaceId: string | null | undefined, recovering: boolean) => {
    let directory: AmrIdentityLookupResponse | undefined;
    workspaceMismatch = false;
    const auth = await amr.verifyAndEnrichAuthContext(deps.store, local, {
      requestedExternalWorkspaceId: workspaceId,
      // A cached role can outlive membership even before the next account refresh.
      bypassCache: true,
      validateIdentity(identity) {
        const ws = identity.workspace;
        if (
          !ws ||
          identity.status !== 'active' ||
          identity.authUserId !== local.authUserId ||
          (local.appUserId && identity.appUserId !== local.appUserId)
        ) {
          throw denied();
        }
        if (workspaceId && ws.workspaceId !== workspaceId) {
          workspaceMismatch = true;
          throw denied();
        }
        if (
          recovering &&
          (!local.appUserId ||
            ws.workspaceType !== 'personal' ||
            ws.lifecycleState !== 'active' ||
            (!missingTeam && identity.workspaces?.some(row => row.workspaceId === local.externalWorkspaceId)))
        ) {
          throw denied();
        }
        directory = identity;
      },
    });
    if (!directory) throw denied();
    return { auth, identity: directory };
  };
  let personal = local.externalWorkspaceId;
  if (!missingTeam) {
    try {
      return await verify(local.externalWorkspaceId, false);
    } catch (error) {
      const revokedTeam =
        isCloudError(error) &&
        (error.code === 'PROJECT_NOT_FOUND' || (error.code === 'WORKSPACE_FORBIDDEN' && workspaceMismatch));
      if (!revokedTeam || local.workspaceType !== 'team' || !local.externalWorkspaceId) throw error;
      if (local.authUserId) {
        await deps.cache?.del(amrIdentityCacheKey(local.authUserId, local.externalWorkspaceId));
      }
      if (!allowRecovery) throw options.onRevoked?.(error) ?? error;
      personal = (await deps.store.listUserWorkspaces(local.userId)).find(
        row => row.workspaceType === 'personal' && row.externalWorkspaceId,
      )?.externalWorkspaceId;
      if (!personal && local.authUserId) {
        const fallback = await amr.lookupIdentity(local.authUserId, { bypassCache: true });
        if (fallback.kind === 'ok' && fallback.data.workspace?.workspaceType === 'personal') {
          personal = fallback.data.workspace.workspaceId;
        }
      }
      if (!personal) throw error;
    }
  }
  if (!personal || !local.sessionId) throw denied();
  const verified = await verify(personal, true);
  const changed = await deps.store.updateSessionWorkspace(
    local.sessionId,
    verified.auth.workspaceId,
    missingTeam ?? local.workspaceId,
  );
  await deps.cache?.del(sessionCacheKey(session.tokenHash));
  if (!changed) {
    // Another tab may already have repaired this exact session. Do not accept a switch or sign-out.
    const latest = await deps.store.findActiveSessionByTokenHash(session.tokenHash);
    if (
      !latest ||
      latest.id !== local.sessionId ||
      latest.userId !== local.userId ||
      latest.workspaceId !== verified.auth.workspaceId
    ) {
      throw denied();
    }
  }
  await syncAmrPilotSessionWorkspaceCache(deps.cache, session.tokenHash, verified.auth.externalWorkspaceId);
  return { ...verified, recoveredFromTeam: true };
}
