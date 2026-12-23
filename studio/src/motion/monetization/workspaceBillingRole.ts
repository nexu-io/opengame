import { getHostedSubscriptionAccount, type HostedSubscriptionAccount } from '../accountOffer';
import type { CloudAccountSummary, CloudWorkspaceSummary } from '../cloudAccountTypes';

export interface WorkspaceBillingNotice {
  /** True when the active workspace is a team workspace and the signed-in user is not its owner. */
  isTeamNonOwner: boolean;
  workspaceName: string | null;
  role: CloudWorkspaceSummary['role'] | null;
}

/**
 * Resolves whether the current signed-in user can manage billing / top up directly or must
 * contact the team workspace owner when credits are depleted or billing is past due (ODC-116).
 */
export function resolveWorkspaceBillingNotice(
  account?: CloudAccountSummary | HostedSubscriptionAccount | null,
): WorkspaceBillingNotice {
  const stored = getHostedSubscriptionAccount();
  const ws = account?.activeWorkspace ?? stored?.activeWorkspace ?? null;
  if (!ws || ws.workspaceType !== 'team') {
    return {
      isTeamNonOwner: false,
      workspaceName: ws?.name?.trim() || null,
      role: ws?.role ?? null,
    };
  }
  const role = ws.role ?? null;
  return {
    isTeamNonOwner: role !== null && role !== 'owner',
    workspaceName: ws.name?.trim() || null,
    role,
  };
}
