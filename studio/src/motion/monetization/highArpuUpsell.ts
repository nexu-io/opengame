import type { AccountSummary } from '../../../../shared/provider-directory';
import type { V2Studio } from '../../../../tracking/v2/enums.ts';
import { safeLocalStorage } from '../../utils/safeStorage';
import { subscribePrivateStorageInvalidation } from '../swrCache';
import { normalizePlanTier, resolveBillingInterval } from '../yearEndFlagships';

export type MonthlyPaidPlan = 'go' | 'plus' | 'pro' | 'max' | 'ultra';
export type TierUpgradeTarget = 'pro' | 'max' | 'ultra';
export type AnnualNudgeStudio = Exclude<V2Studio, 'none'>;

export interface TierUpgradeOffer {
  readonly currentPlan: 'plus' | 'pro' | 'max';
  readonly targetPlan: TierUpgradeTarget;
  readonly targetLabel: 'Pro' | 'Max' | 'Ultra';
  readonly accountTitleKey: string;
  readonly accountCtaKey: string;
  readonly lowQuotaTitleKey: string;
  readonly lowQuotaSubtitleKey: string;
}

export const ANNUAL_NUDGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const LOW_QUOTA_THRESHOLD = 0.25;

const ANNUAL_NUDGE_STORAGE_PREFIX = 'opendesign.e25-annual-nudge.v1:';
const ACCOUNT_UPGRADE_DISMISSED_PREFIX = 'opendesign.e26-account-tier-upgrade.dismissed.v1:';

const MONTHLY_PAID_PLANS = new Set<string>(['go', 'plus', 'pro', 'max', 'ultra']);

const TIER_UPGRADE_OFFERS: Record<'plus' | 'pro' | 'max', TierUpgradeOffer> = {
  plus: {
    currentPlan: 'plus',
    targetPlan: 'pro',
    targetLabel: 'Pro',
    accountTitleKey: 'Upgrade to Pro for 2K HD images, flagship models & priority queue',
    accountCtaKey: 'Upgrade to Pro',
    lowQuotaTitleKey: 'Quota running low · Upgrade to Pro',
    lowQuotaSubtitleKey: 'Unlock 2K HD images, flagship models & priority queue',
  },
  pro: {
    currentPlan: 'pro',
    targetPlan: 'max',
    targetLabel: 'Max',
    accountTitleKey: 'Upgrade to Max for 4K ultra-HD images & larger quota',
    accountCtaKey: 'Upgrade to Max',
    lowQuotaTitleKey: 'Quota running low · Upgrade to Max',
    lowQuotaSubtitleKey: 'Unlock 4K ultra-HD images & larger quota',
  },
  max: {
    currentPlan: 'max',
    targetPlan: 'ultra',
    targetLabel: 'Ultra',
    accountTitleKey: 'Upgrade to Ultra for higher concurrency & heavy-duty quota',
    accountCtaKey: 'Upgrade to Ultra',
    lowQuotaTitleKey: 'Quota running low · Upgrade to Ultra',
    lowQuotaSubtitleKey: 'Unlock higher concurrency & heavy-duty quota',
  },
};

type AccountLike = Pick<AccountSummary, 'state' | 'plan' | 'billingInterval' | 'billingUnavailable' | 'user'> & {
  appUserId?: string | null;
  userId?: string | null;
};

/**
 * Resolves the signed-in user's current paid tier ONLY when they are on a monthly billing cadence.
 * Reuses the exact `resolveBillingInterval` + `normalizePlanTier` logic from `SidebarUpgradeCard`.
 * Annual subscribers, Free/Guest accounts, unknown billing intervals, and billingUnavailable states return `null`.
 */
export function resolveMonthlyToAnnualPlan(account: AccountLike | null | undefined): MonthlyPaidPlan | null {
  if (!account || account.state !== 'signed-in' || account.billingUnavailable) return null;
  if (resolveBillingInterval(account) !== 'month') return null;
  const tier = normalizePlanTier(account.plan);
  if (!tier || !MONTHLY_PAID_PLANS.has(tier)) return null;
  return tier as MonthlyPaidPlan;
}

/**
 * Resolves the E26 tier-upgrade recommendation for signed-in Plus / Pro / Max subscribers.
 * Ultra, Free, Go, Guest, and billingUnavailable states return `null` so existing flows stay untouched.
 */
export function resolveTierUpgradeOffer(account: AccountLike | null | undefined): TierUpgradeOffer | null {
  if (!account || account.state !== 'signed-in' || account.billingUnavailable) return null;
  const tier = normalizePlanTier(account.plan);
  if (tier === 'plus' || tier === 'pro' || tier === 'max') {
    return TIER_UPGRADE_OFFERS[tier];
  }
  return null;
}

export function deliverableAnnualStudioId(artifactKind: string): AnnualNudgeStudio {
  if (artifactKind === 'game-project' || artifactKind === 'asset-3d') return 'game';
  if (artifactKind === 'design-project' || artifactKind === 'brand-kit' || artifactKind === 'asset-image') return 'design';
  if (
    artifactKind === 'motion-project'
    || artifactKind === 'motion-export'
    || artifactKind === 'asset-video'
    || artifactKind === 'asset-audio'
  ) {
    return 'motion';
  }
  return 'super_agent';
}

export function annualNudgePlacementId(studio: AnnualNudgeStudio): string {
  return `cloud_web__annual_nudge__${studio}__all__e25_monthly_to_annual`;
}

export function accountTierUpgradePlacementId(targetPlan: TierUpgradeTarget): string {
  return `cloud_web__account__all__all__e26_tier_upgrade_${targetPlan}`;
}

export function accountMenuLowQuotaPlacementId(targetPlan: TierUpgradeTarget): string {
  return `cloud_web__account_menu__all__all__e26_low_quota_${targetPlan}`;
}

export function resolveAccountStorageKey(account: AccountLike | null | undefined): string {
  if (!account || account.state !== 'signed-in') return 'anonymous';
  const raw =
    account.appUserId?.trim()
    || account.userId?.trim()
    || account.user?.email?.trim().toLowerCase()
    || account.user?.name?.trim().toLowerCase();
  return raw || 'signed-in';
}

type AnnualNudgeRecord = {
  shownAt?: number;
  dismissedUntil?: number;
};

const annualNudgeRecordsInMemory = new Map<string, AnnualNudgeRecord>();
const activeAnnualNudgeSlotByAccount = new Map<string, { slotId: string; claimedAt: number }>();
const annualNudgeListeners = new Set<() => void>();
let nextAnnualNudgeMountSeq = 0;

export function createAnnualNudgeMountToken(artifactId: string): string {
  return `${artifactId}#${++nextAnnualNudgeMountSeq}`;
}

const accountUpgradeDismissedInMemory = new Set<string>();
const accountUpgradeListeners = new Set<() => void>();

subscribePrivateStorageInvalidation(() => {
  annualNudgeRecordsInMemory.clear();
  activeAnnualNudgeSlotByAccount.clear();
  accountUpgradeDismissedInMemory.clear();
  for (const listener of annualNudgeListeners) listener();
  for (const listener of accountUpgradeListeners) listener();
});

function readAnnualNudgeRecord(accountKey: string): AnnualNudgeRecord {
  const inMemory = annualNudgeRecordsInMemory.get(accountKey);
  try {
    const raw = safeLocalStorage()?.getItem(`${ANNUAL_NUDGE_STORAGE_PREFIX}${accountKey}`);
    if (raw) {
      const parsed = JSON.parse(raw) as AnnualNudgeRecord;
      if (parsed && typeof parsed === 'object') {
        const merged: AnnualNudgeRecord = {
          shownAt: typeof parsed.shownAt === 'number' && Number.isFinite(parsed.shownAt)
            ? parsed.shownAt
            : inMemory?.shownAt,
          dismissedUntil: typeof parsed.dismissedUntil === 'number' && Number.isFinite(parsed.dismissedUntil)
            ? parsed.dismissedUntil
            : inMemory?.dismissedUntil,
        };
        if (inMemory?.shownAt && (!merged.shownAt || inMemory.shownAt > merged.shownAt)) {
          merged.shownAt = inMemory.shownAt;
        }
        if (inMemory?.dismissedUntil && (!merged.dismissedUntil || inMemory.dismissedUntil > merged.dismissedUntil)) {
          merged.dismissedUntil = inMemory.dismissedUntil;
        }
        return merged;
      }
    }
  } catch {
    // fail-open: fall back to in-memory record if storage is unavailable or corrupted.
  }
  return inMemory ? { ...inMemory } : {};
}

function writeAnnualNudgeRecord(accountKey: string, record: AnnualNudgeRecord): void {
  annualNudgeRecordsInMemory.set(accountKey, record);
  try {
    safeLocalStorage()?.setItem(`${ANNUAL_NUDGE_STORAGE_PREFIX}${accountKey}`, JSON.stringify(record));
  } catch {
    // fail-open: keep in-memory state when storage is unavailable.
  }
}

export function isAnnualNudgeBlocked(accountKey: string, slotId: string, now = Date.now()): boolean {
  const record = readAnnualNudgeRecord(accountKey);
  if (record.dismissedUntil !== undefined && now < record.dismissedUntil) return true;
  const activeSlot = activeAnnualNudgeSlotByAccount.get(accountKey);
  if (activeSlot) {
    if (activeSlot.slotId === slotId) return false;
    if (now - activeSlot.claimedAt < ANNUAL_NUDGE_COOLDOWN_MS) return true;
  }
  if (record.shownAt !== undefined && now - record.shownAt < ANNUAL_NUDGE_COOLDOWN_MS) return true;
  return false;
}

export function isAnnualNudgeSlotOwner(accountKey: string, slotId: string, now = Date.now()): boolean {
  const record = readAnnualNudgeRecord(accountKey);
  if (record.dismissedUntil !== undefined && now < record.dismissedUntil) return false;
  return activeAnnualNudgeSlotByAccount.get(accountKey)?.slotId === slotId;
}

/**
 * Claims the per-account 7-day display slot for an E25 annual nudge bar.
 * Returns `true` if this mounted deliverable card token is allowed to render the nudge.
 */
export function claimAnnualNudgeSlot(accountKey: string, slotId: string, now = Date.now()): boolean {
  const record = readAnnualNudgeRecord(accountKey);
  if (record.dismissedUntil !== undefined && now < record.dismissedUntil) {
    if (activeAnnualNudgeSlotByAccount.get(accountKey)?.slotId === slotId) {
      activeAnnualNudgeSlotByAccount.delete(accountKey);
    }
    return false;
  }
  const activeSlot = activeAnnualNudgeSlotByAccount.get(accountKey);
  if (activeSlot) {
    if (activeSlot.slotId === slotId) {
      return true;
    }
    if (now - activeSlot.claimedAt < ANNUAL_NUDGE_COOLDOWN_MS) {
      return false;
    }
    activeAnnualNudgeSlotByAccount.delete(accountKey);
  }
  if (record.shownAt !== undefined && now - record.shownAt < ANNUAL_NUDGE_COOLDOWN_MS) {
    return false;
  }
  activeAnnualNudgeSlotByAccount.set(accountKey, { slotId, claimedAt: now });
  writeAnnualNudgeRecord(accountKey, { ...record, shownAt: now });
  for (const listener of annualNudgeListeners) listener();
  return true;
}

/** Dismisses the E25 annual nudge for this account and silences it for 7 days via safeLocalStorage(). */
export function dismissAnnualNudge(accountKey: string, now = Date.now()): void {
  const existing = readAnnualNudgeRecord(accountKey);
  activeAnnualNudgeSlotByAccount.delete(accountKey);
  writeAnnualNudgeRecord(accountKey, {
    shownAt: existing.shownAt ?? now,
    dismissedUntil: now + ANNUAL_NUDGE_COOLDOWN_MS,
  });
  for (const listener of annualNudgeListeners) listener();
}

export function subscribeAnnualNudgeChange(listener: () => void): () => void {
  annualNudgeListeners.add(listener);
  return () => {
    annualNudgeListeners.delete(listener);
  };
}

/** Test helper: simulates a page reload by clearing only in-memory active slots while preserving safeLocalStorage(). */
export function resetAnnualNudgeSessionForTest(): void {
  activeAnnualNudgeSlotByAccount.clear();
  for (const listener of annualNudgeListeners) listener();
}

/** Test helper: clears all persisted and in-memory E25 annual nudge state. */
export function resetAnnualNudgeStateForTest(): void {
  annualNudgeRecordsInMemory.clear();
  activeAnnualNudgeSlotByAccount.clear();
  try {
    const storage = safeLocalStorage();
    if (storage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(ANNUAL_NUDGE_STORAGE_PREFIX)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) storage.removeItem(key);
    }
  } catch {
    // fail-open: ignore restricted storage in test environments.
  }
  for (const listener of annualNudgeListeners) listener();
}

function accountUpgradeStorageKey(accountKey: string, targetPlan: TierUpgradeTarget): string {
  return `${ACCOUNT_UPGRADE_DISMISSED_PREFIX}${accountKey}:${targetPlan}`;
}

export function isAccountTierUpgradeDismissed(accountKey: string, targetPlan: TierUpgradeTarget): boolean {
  const key = accountUpgradeStorageKey(accountKey, targetPlan);
  if (accountUpgradeDismissedInMemory.has(key)) return true;
  try {
    return safeLocalStorage()?.getItem(key) === '1';
  } catch {
    // fail-open: treat inaccessible storage as not dismissed so the upgrade bar remains usable.
    return false;
  }
}

export function dismissAccountTierUpgrade(accountKey: string, targetPlan: TierUpgradeTarget): void {
  const key = accountUpgradeStorageKey(accountKey, targetPlan);
  accountUpgradeDismissedInMemory.add(key);
  try {
    safeLocalStorage()?.setItem(key, '1');
  } catch {
    // fail-open: keep in-memory dismissal when storage is unavailable.
  }
  for (const listener of accountUpgradeListeners) listener();
}

export function subscribeAccountTierUpgradeChange(listener: () => void): () => void {
  accountUpgradeListeners.add(listener);
  return () => {
    accountUpgradeListeners.delete(listener);
  };
}

/** Test helper: clears all persisted and in-memory E26 /account tier-upgrade dismissal state. */
export function resetAccountTierUpgradeStateForTest(): void {
  accountUpgradeDismissedInMemory.clear();
  try {
    const storage = safeLocalStorage();
    if (storage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(ACCOUNT_UPGRADE_DISMISSED_PREFIX)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) storage.removeItem(key);
    }
  } catch {
    // fail-open: ignore restricted storage in test environments.
  }
  for (const listener of accountUpgradeListeners) listener();
}
