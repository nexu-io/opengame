import type { CloudSummaryApiResponse } from './cloudAccountTypes';

const CLOUD_ACCOUNT_SUMMARY_FRESH_MS = 5_000;
const CLOUD_BILLING_SUMMARY_FRESH_MS = 10_000;
let recentCloudAccountSummary: { value: CloudSummaryApiResponse; at: number } | null = null;
let recentCloudBillingSummary: { value: CloudSummaryApiResponse; at: number } | null = null;
export function recordFreshCloudSummary(raw: CloudSummaryApiResponse, billing: boolean, includeAccount = true): void {
  if (raw.authenticated !== true) return;
  // The recovery signal describes one server transition, never a later cache hit.
  if (raw.recoveredFromTeam) raw = { ...raw, recoveredFromTeam: undefined };
  const at = Date.now();
  if (includeAccount) recentCloudAccountSummary = { value: raw, at };
  if (billing) {
    recentCloudBillingSummary = { value: raw, at };
  }
}
export function readFreshCloudSummary(billing: boolean): { value: CloudSummaryApiResponse; isBilling: boolean } | null {
  const now = Date.now();
  const billingFresh = recentCloudBillingSummary && now - recentCloudBillingSummary.at < CLOUD_BILLING_SUMMARY_FRESH_MS
    ? recentCloudBillingSummary
    : null;
  if (billing) {
    return billingFresh ? { value: billingFresh.value, isBilling: true } : null;
  }
  const accountFresh = recentCloudAccountSummary && now - recentCloudAccountSummary.at < CLOUD_ACCOUNT_SUMMARY_FRESH_MS
    ? recentCloudAccountSummary
    : null;
  if (billingFresh && (!accountFresh || billingFresh.at >= accountFresh.at)) {
    return { value: billingFresh.value, isBilling: true };
  }
  if (accountFresh) {
    return { value: accountFresh.value, isBilling: false };
  }
  return null;
}

export function clearFreshSummaries(scope?: 'account' | 'billing') {
  if (scope !== 'billing') recentCloudAccountSummary = null;
  if (scope !== 'account') recentCloudBillingSummary = null;
}
