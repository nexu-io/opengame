import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type { CreativePage } from '../exploreTracking';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { mapCreativePageToV2Page } from '../../router/routeRegistry';
import { useV2RouteContext } from '../../router/V2RouteContext';
import { safeLocalStorage } from '../../utils/safeStorage';
import { useAccountSummary } from '../AccountSettings';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from '../swrCache';
import { newCampaignEntryId, useBlackFridayActive } from '../campaignAttribution';
import { templateTrackingIds } from '../entitlementAttribution';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../pageTracking';
import { isTrackingV2Protocol, trackV2ElementClicked, trackV2ElementViewedWithEntryId } from '../trackingV2';
import { resolveTieredUpsellAudience, type UpgradeTargetTier } from './InlineUpgradeStrip';
import { openBalanceGate } from './monetizationGateBus';
import { resolveMonthlyToAnnualPlan } from './highArpuUpsell';
import './wave2Upsell.css';

const DISMISSED_KEY_PREFIX = 'opengame.first-export-upsell.dismissed.v1:';
const LAST_SHOWN_AT_KEY_PREFIX = 'opendesign.first-export-upsell.last-shown-at.v1:';
export const FIRST_EXPORT_UPSELL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

const dismissedAccountsInMemory = new Set<string>();
const lastShownAtInMemory = new Map<string, number>();
const dismissalListeners = new Set<() => void>();
subscribePrivateStorageInvalidation(() => {
  dismissedAccountsInMemory.clear();
  lastShownAtInMemory.clear();
  for (const listener of dismissalListeners) listener();
});

function accountDismissalKey(account?: AccountSummary | null): string {
  if (!account || account.state !== 'signed-in') return 'anonymous';
  const appUserId = (account as AccountSummary & { appUserId?: string | null }).appUserId?.trim();
  const raw = appUserId || account.user?.email?.trim().toLowerCase() || account.user?.name?.trim().toLowerCase();
  return raw || 'signed-in';
}

function readDismissed(accountKey: string): boolean {
  if (dismissedAccountsInMemory.has(accountKey)) return true;
  try {
    return safeLocalStorage()?.getItem(`${DISMISSED_KEY_PREFIX}${accountKey}`) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(accountKey: string): void {
  dismissedAccountsInMemory.add(accountKey);
  try {
    safeLocalStorage()?.setItem(`${DISMISSED_KEY_PREFIX}${accountKey}`, '1');
  } catch {
    // Keep in-memory dismissal when storage is unavailable.
  }
  for (const listener of dismissalListeners) listener();
}

function readLastShownAt(accountKey: string): number | null {
  const inMemory = lastShownAtInMemory.get(accountKey);
  if (inMemory !== undefined) return inMemory;
  try {
    const raw = safeLocalStorage()?.getItem(`${LAST_SHOWN_AT_KEY_PREFIX}${accountKey}`);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    // fail-open: localStorage reads may fail in restricted environments.
    return null;
  }
}

function writeLastShownAt(accountKey: string, now = Date.now()): void {
  lastShownAtInMemory.set(accountKey, now);
  try {
    safeLocalStorage()?.setItem(`${LAST_SHOWN_AT_KEY_PREFIX}${accountKey}`, String(now));
  } catch {
    // fail-open: keep in-memory exposure timestamp when storage is unavailable.
  }
}

export function isFirstExportUpsellInCooldown(accountKey: string, now = Date.now()): boolean {
  const lastShownAt = readLastShownAt(accountKey);
  return lastShownAt !== null && now - lastShownAt < FIRST_EXPORT_UPSELL_COOLDOWN_MS;
}

/** Test hook: reset all per-account dismissal and 7-day exposure cooldown state. */
export function resetFirstExportUpsellDismissal(): void {
  dismissedAccountsInMemory.clear();
  lastShownAtInMemory.clear();
  try {
    const storage = safeLocalStorage();
    if (storage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && (key.startsWith(DISMISSED_KEY_PREFIX) || key.startsWith(LAST_SHOWN_AT_KEY_PREFIX))) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) storage.removeItem(key);
    }
  } catch {
    // Ignore storage failures in restricted environments.
  }
  for (const listener of dismissalListeners) listener();
}

const PLUS_COPY_BY_STUDIO: Record<'motion' | 'game' | 'design', string> = {
  game: 'Upgrade to Plus to unlock AI game art, SFX & music',
  design: 'Upgrade to Plus for cloud AI image, video & audio',
  motion: 'Upgrade to Plus for cloud AI image, video & audio',
};

const HIGHER_TIER_SINGLE_LINE_COPY: Record<Exclude<UpgradeTargetTier, 'plus'>, { title: string; cta: string }> = {
  pro: {
    title: 'Upgrade to Pro for 2K HD images, flagship models & priority queue',
    cta: 'Upgrade Pro',
  },
  max: {
    title: 'Upgrade to Max for 4K ultra-HD images & larger quota',
    cta: 'Upgrade Max',
  },
};

export function deliverableUpsellStudioId(kind: string): 'motion' | 'game' | 'design' | null {
  if (kind === 'game-project') return 'game';
  if (kind === 'design-project' || kind === 'brand-kit' || kind === 'asset-image') return 'design';
  if (kind === 'motion-project' || kind === 'motion-export' || kind === 'asset-video' || kind === 'asset-audio') return 'motion';
  return null;
}

export interface FirstExportUpsellBarProps {
  studioId: 'motion' | 'game' | 'design';
  pageName?: CreativePage;
  placementId?: string;
  className?: string;
}

/**
 * Lightweight single-line bar shown at most once per 7 days per account after an export or deliverable,
 * permanently silent after dismissal, hidden for Max/Ultra/Team, and never blocking download/play actions.
 */
export function FirstExportUpsellBar({
  studioId,
  pageName = 'creative_studio',
  placementId,
  className,
}: FirstExportUpsellBarProps) {
  const { t } = useI18n();
  const campaign = useBlackFridayActive();
  const { account } = useAccountSummary({ eager: false });
  const accountKey = accountDismissalKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const [dismissed, setDismissed] = useState(() => readDismissed(accountKey));
  const [cooldownState, setCooldownState] = useState(() => ({
    accountKey,
    blocked: isFirstExportUpsellInCooldown(accountKey),
  }));
  const [entryId, setEntryId] = useState<string>(newCampaignEntryId);
  const entryIdRef = useRef(entryId);
  entryIdRef.current = entryId;
  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(pageName) });
  const viewedAccountRef = useRef<string | null>(null);

  const cooldownBlocked = cooldownState.accountKey === accountKey
    ? cooldownState.blocked
    : isFirstExportUpsellInCooldown(accountKey);

  useEffect(() => {
    const sync = () => setDismissed(readDismissed(accountKey));
    sync();
    if (cooldownState.accountKey !== accountKey) {
      setCooldownState({ accountKey, blocked: isFirstExportUpsellInCooldown(accountKey) });
    }
    dismissalListeners.add(sync);
    return () => {
      dismissalListeners.delete(sync);
    };
  }, [accountKey, cooldownState.accountKey]);

  const tierOffer =
    !dismissed && !cooldownBlocked && resolveMonthlyToAnnualPlan(account) === null
      ? resolveTieredUpsellAudience(account, { allowGuest: false })
      : null;
  const eligible = Boolean(tierOffer);
  const targetTier: UpgradeTargetTier = tierOffer?.targetTier ?? 'plus';

  useEffect(() => {
    if (!eligible || routeCtx.suppressed || viewedAccountRef.current === accountKey) return;
    viewedAccountRef.current = accountKey;
    if (isCurrentPrivateStorageEpoch(storageEpoch)) {
      writeLastShownAt(accountKey);
    }
    const v2Result = trackV2ElementViewedWithEntryId(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'artifact_upgrade',
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: studioId, viewKey: `first_export_upsell_bar:${studioId}` },
    );
    const effectiveEntryId =
      v2Result?.status === 'duplicate' && v2Result.entryId ? v2Result.entryId : entryIdRef.current;
    if (effectiveEntryId !== entryIdRef.current) {
      entryIdRef.current = effectiveEntryId;
      setEntryId(effectiveEntryId);
    }
    reportEntitlementGateView(pageName, 'export_done_upsell', {
      studio_id: studioId,
      entry_id: effectiveEntryId,
    });
  }, [eligible, routeCtx.suppressed, routeCtx.page, routeCtx.scene, accountKey, pageName, studioId, storageEpoch]);

  if (!eligible) return null;

  const copy = targetTier === 'plus'
    ? { title: PLUS_COPY_BY_STUDIO[studioId], cta: 'Upgrade Plus' }
    : HIGHER_TIER_SINGLE_LINE_COPY[targetTier];

  function handleUpgrade() {
    const clickedId = entryIdRef.current;
    reportEntitlementGateClick(pageName, 'open_pricing', 'export_done_upsell', {
      studio_id: studioId,
      entry_id: clickedId,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'artifact_upgrade',
        entry_id: clickedId,
        ...templateTrackingIds(),
      },
      { studio: studioId },
    );
    const resolvedPlacementId = placementId ?? `cloud_web__artifact_ready__${studioId}__all__export_done_upsell`;
    openBalanceGate({
      reason: 'plan_not_included',
      requiredPlan: targetTier,
      pageName,
      studioId,
      modality: 'all',
      entryId: clickedId,
      hookId: 'export_done_upsell',
      placementId: resolvedPlacementId,
    });
    if (typeof isTrackingV2Protocol !== 'function' || !isTrackingV2Protocol()) {
      setEntryId(newCampaignEntryId());
    }
  }

  function handleDismiss() {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'dismiss',
        hook_id: 'artifact_upgrade',
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: studioId },
    );
    if (isCurrentPrivateStorageEpoch(storageEpoch)) writeDismissed(accountKey);
  }

  const resolvedPlacementId = placementId ?? `cloud_web__artifact_ready__${studioId}__all__export_done_upsell`;

  return (
    <div
      className={className ? `om-first-export-upsell-bar ${className}` : 'om-first-export-upsell-bar'}
      role="status"
      data-testid="first-export-upsell-bar"
      data-target-plan={targetTier}
      data-campaign={campaign ? 'year-end' : 'standard'}
      data-placement-id={resolvedPlacementId}
    >
      <div className="om-first-export-upsell-lead">
        <span className="om-wave2-upsell-icon" aria-hidden="true">
          <RemixIcon name={campaign ? 'flashlight-fill' : 'flashlight-line'} size={14} />
        </span>
        <div className="om-wave2-upsell-title-row">
          <strong className="om-first-export-upsell-title">
            {t(copy.title)}
          </strong>
          {campaign && (
            <span className="om-wave2-upsell-discount" aria-hidden="true" lang="en">
              -60%
            </span>
          )}
        </div>
      </div>
      <div className="om-first-export-upsell-actions">
        <Button size="sm" variant="plain" type="button" className="om-wave2-upsell-cta" onClick={handleUpgrade}>
          {t(copy.cta)}
        </Button>
        <IconButton
          size="sm"
          variant="plain"
          type="button"
          className="om-wave2-upsell-dismiss"
          aria-label={t('Dismiss')}
          onClick={handleDismiss}
          icon={<RemixIcon name="close-line" size={14} />}
        />
      </div>
    </div>
  );
}
