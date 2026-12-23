import { z } from 'zod';
import { AMR_WORKSPACE_ROLES, type AuthContext } from '../contracts/auth.ts';
import { amrIdentityCacheKey, type AmrIdentityClient } from './amr-identity.ts';
import type { AuthKeyValueCache, AuthStore, UserWorkspaceSummary } from './store.ts';

const id = z.string().min(1).max(256).refine(value => value === value.trim());
const selection = z.object({
  userId: id, appUserId: id, workspaceId: id, activeWorkspaceId: id,
  workspaceMemberId: id, workspaceType: z.enum(['personal', 'team']),
  memberStatus: z.literal('active'), lifecycleState: z.literal('active'),
  role: z.enum(AMR_WORKSPACE_ROLES), previousWorkspaceId: z.uuid(),
}).strict();

/** The browser supplies only a candidate. The existing identity client independently
 * resolves the signed-in subject's selection without a workspace selector or cache. */
export async function verifyWorkspaceSelection(
  body: unknown, auth: AuthContext, store: AuthStore, client: AmrIdentityClient, cache?: AuthKeyValueCache,
) {
  const parsed = selection.safeParse(body);
  if (!parsed.success || auth.authMode !== 'oidc' || auth.authMethod !== 'session_cookie') return null;
  const input = parsed.data;
  if (input.previousWorkspaceId !== auth.workspaceId || input.workspaceId !== input.activeWorkspaceId ||
      input.userId !== auth.authUserId || input.appUserId !== auth.appUserId) return null;
  const matches = (await store.listUserWorkspaces(auth.userId))
    .filter(ws => ws.externalWorkspaceId === input.workspaceId);
  if (matches.length !== 1 || matches[0].workspaceType !== input.workspaceType) return null;
  const member = await store.findMembership(matches[0].id, auth.userId);
  if (!member || member.user.id !== auth.userId || member.user.oidcSub !== input.userId ||
      member.user.appUserId !== input.appUserId || member.workspace.externalWorkspaceId !== input.workspaceId ||
      member.workspace.workspaceType !== input.workspaceType) return null;

  // The current identity response has no selection version. Confirm it again
  // before writing, in case a delayed first response predates a reversal.
  const matchesCurrent = async () => {
    const lookup = await client.lookupIdentity(member.user.oidcSub, { currentSelection: true });
    if (lookup.kind !== 'ok') return null;
    const { active, status, authUserId, appUserId, workspace, accessRevokedAt } = lookup.data;
    if (active !== true || status !== 'active' || accessRevokedAt != null || authUserId !== input.userId ||
        appUserId !== input.appUserId || workspace?.workspaceId !== input.workspaceId ||
        workspace.workspaceMemberId !== input.workspaceMemberId || workspace.workspaceType !== input.workspaceType ||
        workspace.role !== input.role || workspace.lifecycleState !== input.lifecycleState ||
        workspace.effectiveWriteAccess !== 'writable') return null;
    return true;
  };
  if (!await matchesCurrent() || !await matchesCurrent()) return null;
  await cache?.del(amrIdentityCacheKey(input.userId, input.workspaceId));
  return member;
}

export function browserSessionSummary(auth: AuthContext, workspaces: UserWorkspaceSummary[]) {
  return {
    authenticated: true,
    authMode: auth.authMode,
    authMethod: auth.authMethod,
    user: {
      id: auth.userId,
      appUserId: auth.appUserId ?? null,
      email: auth.email ?? null,
      displayName: auth.displayName ?? 'User',
    },
    // Only a verified browser membership can be compared with Cloud's current selection.
    ...(auth.authMode === 'oidc' && auth.authMethod === 'session_cookie' && auth.amrWorkspaceMemberId
      ? { authUserId: auth.authUserId, workspaceMemberId: auth.amrWorkspaceMemberId }
      : {}),
    activeWorkspaceId: auth.workspaceId,
    role: auth.role,
    scopes: [...auth.scopes],
    workspaces,
  };
}
