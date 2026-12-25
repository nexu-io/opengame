import type { CloudAccountSummary } from './cloudAccountTypes';
import { normalizePlanTier } from './yearEndFlagships';

/** Use the live summary for both the offer and its checkout binding. */
export function upgradeReadiness(account: CloudAccountSummary | null, hosted: boolean) {
  if (account?.state === 'signed-out') return 'ready';
  if (account?.state !== 'signed-in') return 'pending';
  if (hosted && account.authMode !== 'dev' && (!account.appUserId || !account.activeWorkspace?.externalWorkspaceId)) {
    return 'pending';
  }
  const tier = normalizePlanTier(account.plan);
  return account.billingUnavailable || !tier || tier === 'other' ? 'generic' : 'ready';
}
