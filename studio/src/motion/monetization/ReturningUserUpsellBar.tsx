import { useEffect, useState } from 'react';
import type { AccountSummary } from '../../../../shared/provider-directory';
import { normalizeStudio } from '../../../../tracking/v2/contract.ts';
import { useI18n } from '../../i18n/I18n';
import { safeLocalStorage } from '../../utils/safeStorage';
import { useAccountSummary } from '../AccountSettings';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from '../swrCache';
import { InlineUpgradeStrip, resolveUpsellAudience } from './InlineUpgradeStrip';

const DISMISSED_AT_KEY_PREFIX = 'opendesign.e22-returning-upsell.dismissed-at.v1:';
export const RETURNING_UPSELL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

const dismissedAtMemory = new Map<string, number>();
const listeners = new Set<() => void>();
subscribePrivateStorageInvalidation(() => {
  dismissedAtMemory.clear();
  for (const listener of listeners) listener();
});

function returningAccountKey(account: AccountSummary | null | undefined): string {
  if (!account || account.state !== 'signed-in') return 'anonymous';
  const appUserId = (account as AccountSummary & { appUserId?: string | null }).appUserId?.trim();
  const raw = appUserId || account.user?.email?.trim().toLowerCase() || account.user?.name?.trim().toLowerCase();
  return raw || 'signed-in';
}

function readDismissedAt(accountKey: string): number | null {
  const inMemory = dismissedAtMemory.get(accountKey);
  if (inMemory !== undefined) return inMemory;
  try {
    const raw = safeLocalStorage()?.getItem(`${DISMISSED_AT_KEY_PREFIX}${accountKey}`);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    // fail-open: localStorage reads may fail in private browsing contexts.
    return null;
  }
}

function writeDismissedAt(accountKey: string, now = Date.now()): void {
  dismissedAtMemory.set(accountKey, now);
  try {
    safeLocalStorage()?.setItem(`${DISMISSED_AT_KEY_PREFIX}${accountKey}`, String(now));
  } catch {
    // fail-open: keep in-memory cooldown when storage is unavailable.
  }
  for (const listener of listeners) listener();
}

export function isReturningUpsellInCooldown(accountKey: string, now = Date.now()): boolean {
  const dismissedAt = readDismissedAt(accountKey);
  return dismissedAt !== null && now - dismissedAt < RETURNING_UPSELL_COOLDOWN_MS;
}

/** Test hook: reset all 7-day returning-user dismissal records. */
export function resetReturningUpsellCooldown(): void {
  dismissedAtMemory.clear();
  try {
    const storage = safeLocalStorage();
    if (storage) {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(DISMISSED_AT_KEY_PREFIX)) toRemove.push(key);
      }
      for (const key of toRemove) storage.removeItem(key);
    }
  } catch {
    // fail-open: ignore storage cleanup errors in restricted environments.
  }
  for (const listener of listeners) listener();
}

/**
 * E22 · Non-blocking returning-user soft upsell shown on CreationHome for signed-in Free/Go users
 * with >= 2 historical projects/sessions (7-day dismissal cooldown; never blocks creating a new project).
 */
export function ReturningUserUpsellBar({
  historyCount = 0,
  studioId = 'super_agent',
}: {
  historyCount?: number;
  studioId?: string;
}) {
  const { t } = useI18n();
  const { account } = useAccountSummary({ eager: false });
  const accountKey = returningAccountKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const [inCooldown, setInCooldown] = useState(() => isReturningUpsellInCooldown(accountKey));

  useEffect(() => {
    const sync = () => setInCooldown(isReturningUpsellInCooldown(accountKey));
    sync();
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, [accountKey]);

  const audience = resolveUpsellAudience(account, { allowGuest: false });
  if (audience !== 'free' || historyCount < 2 || inCooldown) return null;

  const cleanStudio = studioId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'super_agent';
  const placementId = `cloud_web__returning__${cleanStudio}__all__e22_soft_upsell`;

  return (
    <InlineUpgradeStrip
      testId="e22-returning-upsell-bar"
      surface="returning"
      compact
      dismissible
      onDismiss={() => {
        if (isCurrentPrivateStorageEpoch(storageEpoch)) {
          writeDismissedAt(accountKey);
        }
      }}
      audience="free"
      title={t('Welcome back — unlock cloud AI image, video & audio with Plus')}
      ctaLabel={t('Upgrade Plus')}
      pageName="home"
      v2Page="home"
      v2Area="entitlement_gate"
      studioId={cleanStudio}
      v2Studio={normalizeStudio(cleanStudio)}
      modality="all"
      v2HookId="workspace_upgrade"
      entitlementHookId="studio_free_gate"
      placementId={placementId}
      viewKey={`e22_returning_soft_upsell:${cleanStudio}`}
    />
  );
}
