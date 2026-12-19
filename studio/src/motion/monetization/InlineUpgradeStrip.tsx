import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { planMediaEntitlement } from '../../../../shared/account-plan';
import type { MonetizationModality } from '../../../../shared/product-identity';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type { EntitlementHookId } from '../../../../shared/entitlement-hooks';
import type { V2Area, V2HookId, V2Page, V2PageScene, V2Studio } from '../../../../tracking/v2/enums.ts';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useV2RouteContext } from '../../router/V2RouteContext';
import { isKnownCloudGuest } from '../../utils/cloudRuntime';
import { currentReturnToPath } from '../authRecoveryStore';
import { newCampaignEntryId, useBlackFridayActive } from '../campaignAttribution';
import { templateTrackingIds } from '../entitlementAttribution';
import { hasEntitlementModalListeners, openEntitlementModal } from '../entitlementModalBus';
import type { CreativePage } from '../exploreTracking';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../pageTracking';
import { isTrackingV2Protocol, trackV2ElementClicked, trackV2ElementViewedWithEntryId } from '../trackingV2';
import { saveUpgradeIntent } from '../upgradeIntent';
import { openPlanGate } from './monetizationGateBus';
import './wave2Upsell.css';

export type UpsellAudience = 'guest' | 'free' | null;
export type UpgradeTargetTier = 'plus' | 'pro' | 'max';
export type TieredUpsellAudience = { audience: 'guest' | 'free'; targetTier: UpgradeTargetTier } | null;

/**
 * Resolves whether a user should see a Free/Go/Guest upgrade prompt.
 * Paid Plus/Pro/Max/Ultra accounts and billingUnavailable states always return null.
 */
export function resolveUpsellAudience(
  account: AccountSummary | null | undefined,
  options?: { allowGuest?: boolean },
): UpsellAudience {
  const allowGuest = options?.allowGuest ?? true;
  if (account?.state === 'signed-in') {
    if (account.billingUnavailable) return null;
    return planMediaEntitlement(account.plan) === 'not-included' ? 'free' : null;
  }
  if (!allowGuest) return null;
  if (account?.state === 'signed-out' || isKnownCloudGuest()) return 'guest';
  return null;
}

/**
 * Resolves the real tier-by-tier upgrade ladder for E15 & E21:
 * Guest/Free/Go -> Plus, Plus -> Pro, Pro -> Max, Max/Ultra/Team/Enterprise -> hidden.
 */
export function resolveTieredUpsellAudience(
  account: AccountSummary | null | undefined,
  options?: { allowGuest?: boolean },
): TieredUpsellAudience {
  const allowGuest = options?.allowGuest ?? true;
  if (account?.state === 'signed-in') {
    if (account.billingUnavailable) return null;
    const normalized = account.plan?.trim().toLowerCase();
    if (!normalized || planMediaEntitlement(normalized) === 'not-included') {
      return { audience: 'free', targetTier: 'plus' };
    }
    if (normalized === 'plus' || normalized === 'go plus' || normalized === 'go_plus') {
      return { audience: 'free', targetTier: 'pro' };
    }
    if (normalized === 'pro' || normalized === 'go pro' || normalized === 'go_pro') {
      return { audience: 'free', targetTier: 'max' };
    }
    return null;
  }
  if (!allowGuest) return null;
  if (account?.state === 'signed-out' || isKnownCloudGuest()) {
    return { audience: 'guest', targetTier: 'plus' };
  }
  return null;
}

export interface InlineUpgradeStripProps {
  testId: string;
  surface: 'wait' | 'returning';
  title: string;
  subtitle?: string;
  ctaLabel: string;
  audience: Exclude<UpsellAudience, null>;
  compact?: boolean;
  dismissible?: boolean;
  onDismiss?: () => void;
  pageName: CreativePage;
  v2Page: V2Page;
  v2Scene?: V2PageScene;
  v2Area: V2Area;
  studioId: string;
  v2Studio: V2Studio;
  modality?: MonetizationModality;
  v2HookId: V2HookId;
  entitlementHookId: EntitlementHookId;
  placementId: string;
  viewKey: string;
  requiredPlan?: 'plus' | 'pro' | 'max';
  className?: string;
  onGuestAction?: (entryId: string) => void;
}

export function InlineUpgradeStrip({
  testId,
  surface,
  title,
  subtitle,
  ctaLabel,
  audience,
  compact = false,
  dismissible = false,
  onDismiss,
  pageName,
  v2Page,
  v2Scene,
  v2Area,
  studioId,
  v2Studio,
  modality = 'all',
  v2HookId,
  entitlementHookId,
  placementId,
  viewKey,
  requiredPlan = 'plus',
  className,
  onGuestAction,
}: InlineUpgradeStripProps) {
  const { t } = useI18n();
  const campaign = useBlackFridayActive();
  const routeCtx = useV2RouteContext({ page: v2Page, ...(v2Scene ? { scene: v2Scene } : {}) });
  const [entryId, setEntryId] = useState<string>(newCampaignEntryId);
  const entryIdRef = useRef(entryId);
  entryIdRef.current = entryId;
  const viewedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const dedupKey = `${viewKey}:${audience}`;
    if (routeCtx.suppressed || viewedKeyRef.current === dedupKey) return;
    viewedKeyRef.current = dedupKey;
    const v2Result = trackV2ElementViewedWithEntryId(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: v2Area,
        element: 'gate',
        hook_id: v2HookId,
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: v2Studio, viewKey },
    );
    const effectiveEntryId =
      v2Result?.status === 'duplicate' && v2Result.entryId ? v2Result.entryId : entryIdRef.current;
    if (effectiveEntryId !== entryIdRef.current) {
      entryIdRef.current = effectiveEntryId;
      setEntryId(effectiveEntryId);
    }
    reportEntitlementGateView(pageName, entitlementHookId, {
      ...(studioId !== 'none' ? { studio_id: studioId } : {}),
      ...(modality !== 'all' ? { modality } : {}),
      entry_id: effectiveEntryId,
    });
  }, [audience, entitlementHookId, modality, pageName, routeCtx.page, routeCtx.scene, routeCtx.suppressed, studioId, v2Area, v2HookId, v2Studio, viewKey]);

  const handleAction = () => {
    const clickedId = entryIdRef.current;
    reportEntitlementGateClick(pageName, audience === 'guest' ? 'start_sign_in' : 'open_pricing', entitlementHookId, {
      ...(studioId !== 'none' ? { studio_id: studioId } : {}),
      ...(modality !== 'all' ? { modality } : {}),
      entry_id: clickedId,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: v2Area,
        element: audience === 'guest' ? 'sign_in' : 'upgrade',
        hook_id: v2HookId,
        entry_id: clickedId,
        ...templateTrackingIds(),
      },
      { studio: v2Studio },
    );

    if (audience === 'guest') {
      saveUpgradeIntent(
        {
          hookId: entitlementHookId,
          entryId: clickedId,
          studioId,
          modality,
          placementId,
        },
        'upgrade_sign_in_retry',
      );
      if (onGuestAction) {
        onGuestAction(clickedId);
      } else if (hasEntitlementModalListeners()) {
        openEntitlementModal({
          mode: 'guest',
          hookId: entitlementHookId,
          entryId: clickedId,
          preferPopup: true,
          returnTo: currentReturnToPath(),
          attribution: {
            ...(studioId !== 'none' ? { studioId } : {}),
            ...(modality !== 'all' ? { modality } : {}),
            gateReason: 'guest_signin',
          },
        });
      } else {
        openPlanGate({
          pageName,
          studioId,
          modality,
          entryId: clickedId,
          hookId: entitlementHookId,
          requiredPlan,
          placementId,
        });
      }
    } else {
      openPlanGate({
        pageName,
        studioId,
        modality,
        entryId: clickedId,
        hookId: entitlementHookId,
        requiredPlan,
        placementId,
      });
    }

    if (typeof isTrackingV2Protocol !== 'function' || !isTrackingV2Protocol()) {
      setEntryId(newCampaignEntryId());
    }
  };

  const handleDismiss = () => {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: v2Area,
        element: 'dismiss',
        hook_id: v2HookId,
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: v2Studio },
    );
    onDismiss?.();
  };

  return (
    <div
      className={className ? `om-wave2-upsell-strip ${className}` : 'om-wave2-upsell-strip'}
      role="status"
      data-testid={testId}
      data-surface={surface}
      data-target-plan={requiredPlan}
      data-campaign={campaign ? 'year-end' : 'standard'}
      data-compact={compact ? 'true' : undefined}
      data-placement-id={placementId}
    >
      <div className="om-wave2-upsell-lead">
        <span className="om-wave2-upsell-icon" aria-hidden="true">
          <RemixIcon name={campaign ? 'flashlight-fill' : 'flashlight-line'} size={compact ? 13 : 14} />
        </span>
        <div className="om-wave2-upsell-copy">
          <div className="om-wave2-upsell-title-row">
            <strong className="om-wave2-upsell-title">{title}</strong>
            {campaign && (
              <span className="om-wave2-upsell-discount" aria-hidden="true" lang="en">
                -60%
              </span>
            )}
          </div>
          {subtitle && <span className="om-wave2-upsell-subtitle">{subtitle}</span>}
        </div>
      </div>
      <div className="om-wave2-upsell-actions">
        <Button size="sm" variant="plain" type="button" className="om-wave2-upsell-cta" onClick={handleAction}>
          {ctaLabel}
        </Button>
        {dismissible && onDismiss && (
          <IconButton
            size="sm"
            variant="plain"
            type="button"
            className="om-wave2-upsell-dismiss"
            aria-label={t('Dismiss')}
            onClick={handleDismiss}
            icon={<RemixIcon name="close-line" size={14} />}
          />
        )}
      </div>
    </div>
  );
}
