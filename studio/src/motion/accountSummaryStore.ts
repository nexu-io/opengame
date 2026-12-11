import { useEffect, useState } from 'react';
import type { AccountSummary } from '../../../shared/provider-directory';

/**
 * The account summary most recently read by any `useAccountSummary` (the header chrome reads it on load). Kept in its
 * own light module so shell chrome such as the sidebar can follow the account without importing account settings.
 */
let lastAccountSummary: AccountSummary | null = null;
const accountSummaryListeners = new Set<(value: AccountSummary) => void>();

export function publishAccountSummary(value: AccountSummary) {
  lastAccountSummary = value;
  for (const listener of accountSummaryListeners) listener(value);
}

/** The latest published account summary. Never sends a request itself, so passive surfaces add no reads. */
export function useLastAccountSummary() {
  const [account, setAccount] = useState<AccountSummary | null>(lastAccountSummary);
  useEffect(() => {
    setAccount(lastAccountSummary);
    accountSummaryListeners.add(setAccount);
    return () => { accountSummaryListeners.delete(setAccount); };
  }, []);
  return account;
}
