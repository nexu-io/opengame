import { createChatOwners } from '../../../shared/chat-submission';
import { getCachedCloudDisklessMode, hasDocumentCloudAuthMeta, isKnownCloudGuest } from '../utils/cloudRuntime';
import { isDesktopApp } from '../utils/platformHost';
import type { CloudAccountSummary } from './cloudAccountTypes';

const owners = createChatOwners(async observed => {
  const { readHostedAccountSummary } = await import('./AccountSettings');
  let account: CloudAccountSummary;
  try {
    account = await readHostedAccountSummary(false, true);
  } catch {
    // A retry can refresh the account cache, but cannot prove who clicked before the failure.
    const original = observed();
    await readHostedAccountSummary(false, true).catch(() => {
      console.warn('Could not refresh the account after a failed chat identity read');
    });
    return original;
  }
  if (account?.state === 'signed-in' && account.userId && account.activeWorkspace?.id) {
    return { user: account.userId, workspace: account.activeWorkspace.id };
  }
});

const accountBoundListeners = new Set<() => void>();

export function onceChatAccountBound(listener: () => void) {
  // Inspect the current binding without starting an account read. A mounted
  // composer already tried to restore if the account was available.
  if (!owners.capture(true).binding.owner) accountBoundListeners.add(listener);
  return () => { accountBoundListeners.delete(listener); };
}

export function bindChatAccount(account: CloudAccountSummary | null) {
  if (account?.state === 'signed-in') {
    if (!account.userId || !account.activeWorkspace?.id) return;
    owners.update(account.userId, account.activeWorkspace.id);
    // A cold reload can verify the persisted workspace without an account-change event.
    for (const listener of accountBoundListeners) {
      accountBoundListeners.delete(listener);
      listener();
    }
  } else if (!account || account.state === 'signed-out') owners.update();
}

export function captureChatSubmission(observeOnly = false) {
  if (isDesktopApp() || !(getCachedCloudDisklessMode() || hasDocumentCloudAuthMeta())) return;
  return owners.capture(observeOnly || isKnownCloudGuest());
}
