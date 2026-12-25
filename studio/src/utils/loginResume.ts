import { readStorage, writeStorage } from '../gameHostBoundary/storage';
import { hostedPopupApi } from './hostedPopup';
import type { CloudAccountSummary } from '../motion/cloudAccountTypes';
import { STUDIO_LOGOUT_REVISION } from '../../../shared/draft-carry';
import { getPrivateStorageEpoch, getPrivateSwrIdentity, isCurrentPrivateStorageEpoch } from '../motion/swrCache';

export type DraftOwner = { user: string; workspace: string; revision: string | null };
export type SendOwner = DraftOwner & { epoch: number };
const receiptKey = 'om:studio-login-success';

export function logoutRevision() {
  return readStorage('local', STUDIO_LOGOUT_REVISION);
}

export function confirmedOwner(account: CloudAccountSummary): SendOwner | null {
  const user = account.userId;
  const workspace = account.activeWorkspace?.id;
  if (account.state !== 'signed-in' || !user || !workspace) return null;
  try {
    return { user, workspace, revision: logoutRevision(), epoch: getPrivateStorageEpoch() };
  } catch {
    // fail-open: Without a readable logout revision there is no verified owner to resume.
    return null;
  }
}

export function ownsDraft(owner: DraftOwner) {
  try {
    return Boolean(owner.user && owner.workspace && owner.revision === logoutRevision() &&
      getPrivateSwrIdentity() === owner.user + ':' + owner.workspace);
  } catch {
    // fail-open: Unavailable storage cannot prove ownership. Leave the draft untouched.
    return false;
  }
}

export function ownsSend(owner: SendOwner) {
  return Boolean(hostedPopupApi && ownsDraft(owner) && isCurrentPrivateStorageEpoch(owner.epoch));
}

// Assertions only. The authenticated server session selects the workspace.
export function draftOwnerHeaders(owner?: SendOwner): Record<string, string> {
  if (!owner) return {};
  if (!ownsSend(owner)) throw Object.assign(new Error('The active workspace changed.'), { code: 'DRAFT_OWNER_MISMATCH' });
  return {
    'x-studio-draft-state': 'owned',
    'x-studio-draft-user-id': owner.user,
    'x-studio-draft-workspace-id': owner.workspace,
  };
}

// Only the successful OIDC callback writes this tab-local receipt. A redirect URL alone
// conveys no authority. Read the receipt before adopting any guest text on cold start.
export function redirectReceipt(ticket: string): Pick<DraftOwner, 'user' | 'workspace'> | null {
  try {
    const receipt = JSON.parse(readStorage('session', receiptKey) ?? 'null');
    return receipt?.ticket === ticket && typeof receipt.user === 'string' && receipt.user &&
      typeof receipt.workspace === 'string' && receipt.workspace ? receipt : null;
  } catch {
    // fail-open: A missing, unreadable or malformed receipt never authorizes a redirect send.
    return null;
  }
}

export function redirectOwner(ticket: string, revision: string | null | undefined): SendOwner | null {
  const receipt = redirectReceipt(ticket);
  if (!receipt || revision === undefined) return null;
  const owner = { user: receipt.user, workspace: receipt.workspace, revision, epoch: getPrivateStorageEpoch() };
  return ownsDraft(owner) ? owner : null;
}

// The auth recovery hook can strip the flag before the composer mounts.
export function cancelledLoginReturn() {
  const navigation = performance.getEntriesByType('navigation')[0];
  return [window.location.href, navigation?.name].some(url =>
    url && new URL(url).searchParams.get('auth_cancelled') === '1');
}

export function takeReceipt(ticket: string) {
  const receipt = JSON.parse(readStorage('session', receiptKey) ?? 'null');
  if (receipt?.ticket !== ticket) return false;
  writeStorage('session', receiptKey, null);
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return Boolean(hostedPopupApi && navigation?.type === 'navigate' &&
    !new URL(navigation.name).searchParams.has('auth_cancelled'));
}

export function issueTicket(key: string) {
  const ticket = crypto.randomUUID();
  writeStorage('local', key, ticket);
  return ticket;
}

export function claimTicket(key: string, ticket: string) {
  if (readStorage('local', key) !== ticket) return false;
  writeStorage('local', key, null);
  return true;
}
