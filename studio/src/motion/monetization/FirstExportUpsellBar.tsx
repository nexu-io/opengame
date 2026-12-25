import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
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
import { toV2MonetizationStudio, type MonetizationStudioId } from '../../../../shared/monetization-studio';
import { resolveTieredUpsellAudience, type UpgradeTargetTier } from './InlineUpgradeStrip';
import { openBalanceGate } from './monetizationGateBus';
import { resolveAccountStorageKey, resolveMonthlyToAnnualPlan } from './highArpuUpsell';
import './monetizationGate.css';
import './wave2Upsell.css';

const DISMISSED_KEY_PREFIX = 'opengame.first-export-upsell.dismissed.v1:';
const LAST_SHOWN_AT_KEY_PREFIX = 'opendesign.first-export-upsell.last-shown-at.v1:';
export const FIRST_EXPORT_UPSELL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

const dismissedAccountsInMemory = new Set<string>();
const lastShownAtInMemory = new Map<string, number>();
const activeUpsellSlotByAccount = new Map<string, { slotId: string; claimedAt: number }>();
const dismissalListeners = new Set<() => void>();
let nextUpsellSlotSeq = 0;
subscribePrivateStorageInvalidation(() => {
  dismissedAccountsInMemory.clear();
  lastShownAtInMemory.clear();
  activeUpsellSlotByAccount.clear();
  for (const listener of dismissalListeners) listener();
});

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
  activeUpsellSlotByAccount.delete(accountKey);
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

function isFirstExportUpsellBlockedForSlot(accountKey: string, slotId: string, now = Date.now()): boolean {
  if (readDismissed(accountKey)) return true;
  const active = activeUpsellSlotByAccount.get(accountKey);
  if (active) {
    if (active.slotId === slotId) return false;
    if (now - active.claimedAt < FIRST_EXPORT_UPSELL_COOLDOWN_MS) return true;
  }
  return isFirstExportUpsellInCooldown(accountKey, now);
}

function claimFirstExportUpsellSlot(accountKey: string, slotId: string, persist: boolean, now = Date.now()): boolean {
  if (readDismissed(accountKey)) {
    if (activeUpsellSlotByAccount.get(accountKey)?.slotId === slotId) {
      activeUpsellSlotByAccount.delete(accountKey);
    }
    return false;
  }
  const active = activeUpsellSlotByAccount.get(accountKey);
  if (active) {
    if (active.slotId === slotId) return true;
    if (now - active.claimedAt < FIRST_EXPORT_UPSELL_COOLDOWN_MS) return false;
    activeUpsellSlotByAccount.delete(accountKey);
  }
  if (isFirstExportUpsellInCooldown(accountKey, now)) return false;
  activeUpsellSlotByAccount.set(accountKey, { slotId, claimedAt: now });
  if (persist) writeLastShownAt(accountKey, now);
  for (const listener of dismissalListeners) listener();
  return true;
}

/** Test hook: reset all per-account dismissal and 7-day exposure cooldown state. */
export function resetFirstExportUpsellDismissal(): void {
  dismissedAccountsInMemory.clear();
  lastShownAtInMemory.clear();
  activeUpsellSlotByAccount.clear();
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

const PLUS_COPY_BY_STUDIO: Record<MonetizationStudioId, string> = {
  game: 'Upgrade to Plus to unlock AI game art, SFX & music',
  design: 'Upgrade to Plus for cloud AI image, video & audio',
  motion: 'Upgrade to Plus for cloud AI image, video & audio',
  ads: 'Upgrade to Plus to unlock hosted image, video & audio generation',
  super_agent: 'Upgrade to Plus to unlock flagship models & hosted generation',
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
  if (kind === 'game-project' || kind === 'asset-3d') return 'game';
  if (kind === 'design-project' || kind === 'brand-kit' || kind === 'asset-image') return 'design';
  if (kind === 'motion-project' || kind === 'motion-export' || kind === 'asset-video' || kind === 'asset-audio') return 'motion';
  return null;
}

export interface FirstExportUpsellBarProps {
  studioId: MonetizationStudioId;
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
  const accountKey = resolveAccountStorageKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const [slotId] = useState(() => `e15-slot-${++nextUpsellSlotSeq}`);
  const [slotState, setSlotState] = useState<{ accountKey: string; allowed: boolean }>(() => ({
    accountKey,
    allowed: false,
  }));
  const [dismissedAccountKey, setDismissedAccountKey] = useState<string | null>(null);
  const [entryId, setEntryId] = useState<string>(newCampaignEntryId);
  const entryIdRef = useRef(entryId);
  entryIdRef.current = entryId;
  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(pageName) });
  const v2Studio = toV2MonetizationStudio(studioId);
  const viewedAccountRef = useRef<string | null>(null);

  const tierOffer = resolveMonthlyToAnnualPlan(account) === null
    ? resolveTieredUpsellAudience(account, { allowGuest: false })
    : null;
  const hasTierOffer = Boolean(tierOffer);

  useEffect(() => {
    if (!hasTierOffer || routeCtx.suppressed) {
      setSlotState({ accountKey, allowed: false });
      return;
    }
    const syncAllowed = () => {
      if (isFirstExportUpsellBlockedForSlot(accountKey, slotId)) {
        setSlotState({ accountKey, allowed: false });
        return;
      }
      setSlotState({
        accountKey,
        allowed: claimFirstExportUpsellSlot(accountKey, slotId, isCurrentPrivateStorageEpoch(storageEpoch)),
      });
    };
    syncAllowed();
    const onStateChange = () => {
      setSlotState({
        accountKey,
        allowed: !readDismissed(accountKey) && activeUpsellSlotByAccount.get(accountKey)?.slotId === slotId,
      });
    };
    dismissalListeners.add(onStateChange);
    return () => {
      dismissalListeners.delete(onStateChange);
    };
  }, [hasTierOffer, routeCtx.suppressed, accountKey, slotId, storageEpoch]);

  const slotAllowed = slotState.accountKey === accountKey && slotState.allowed;
  const eligible = hasTierOffer && !routeCtx.suppressed && slotAllowed && dismissedAccountKey !== accountKey;
  const targetTier: UpgradeTargetTier = tierOffer?.targetTier ?? 'plus';

  useEffect(() => {
    if (!eligible || routeCtx.suppressed || viewedAccountRef.current === accountKey) return;
    viewedAccountRef.current = accountKey;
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
      { studio: v2Studio, viewKey: `first_export_upsell_bar:${studioId}` },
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
  }, [eligible, routeCtx.suppressed, routeCtx.page, routeCtx.scene, accountKey, pageName, studioId, v2Studio]);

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
      { studio: v2Studio },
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
      { studio: v2Studio },
    );
    setDismissedAccountKey(accountKey);
    setSlotState({ accountKey, allowed: false });
    if (isCurrentPrivateStorageEpoch(storageEpoch)) writeDismissed(accountKey);
  }

  const resolvedPlacementId = placementId ?? `cloud_web__artifact_ready__${studioId}__all__export_done_upsell`;

  return (
    <div
      className={['om-first-export-upsell-bar', className].filter(Boolean).join(' ')}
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
            <span className="om-wave2-upsell-discount" aria-hidden="true">
              {t('-60%')}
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
