import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { IconButton } from 'open-design-ui/icon-button';
import type { EntitlementHookId } from '../../../../tracking/events.ts';
import type { V2Area, V2Element, V2HookId, V2Page, V2Studio } from '../../../../tracking/v2/enums.ts';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useV2RouteContext } from '../../router/V2RouteContext';
import type { HostedSubscriptionAccount } from '../accountOffer';
import {
  campaignPricingUrl,
  newCampaignEntryId,
  pricingLinkTargetProps,
  productCampaignSource,
  useBlackFridayActive,
  type CampaignBillingIntervalInput,
  type CampaignPricingPlan,
} from '../campaignAttribution';
import { templateTrackingIds, useCheckoutReturnRefresh } from '../entitlementAttribution';
import { markExternalCheckoutPending, useCloudWebMode } from '../entitlementModalBus';
import type { CreativePage } from '../exploreTracking';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../pageTracking';
import {
  isTrackingV2Active,
  isTrackingV2Protocol,
  onTrackingV2Activated,
  trackV2ElementClicked,
  trackV2ElementViewedWithEntryId,
} from '../trackingV2';
import { routeUpgradeClick } from '../upgradeRouting';
import styles from './HighArpuUpsellBar.module.css';

export interface HighArpuInlineBarProps {
  testId: string;
  surface: 'deliverable' | 'account';
  ariaLabel: string;
  copy: string;
  ctaLabel: string;
  showCampaignDiscountBadge?: boolean;
  account: HostedSubscriptionAccount | null;
  accountKey: string;
  pageName: CreativePage;
  v2Page: V2Page;
  v2Area: V2Area;
  v2ViewElement: V2Element;
  v2HookId: V2HookId;
  v2Studio: V2Studio;
  studioId: string;
  v1HookId: EntitlementHookId;
  v1IncludeStudio?: boolean;
  viewKey: string;
  placementId: string;
  recommendedPlan: CampaignPricingPlan;
  billingInterval: CampaignBillingIntervalInput;
  dataAttributes?: Record<string, string | undefined>;
  onDismiss: () => void;
}

/**
 * Shared Atlas Item #10 inline monetization bar powering both E25 (deliverable annual nudge)
 * and E26 Placement A (/account tier upgrade). Centralizes V2 deduplicated view + click entry_id
 * correlation, hosted upgrade-handoff URL construction, and campaign/standard surface tokens.
 */
export function HighArpuInlineBar({
  testId,
  surface,
  ariaLabel,
  copy,
  ctaLabel,
  showCampaignDiscountBadge = false,
  account,
  accountKey,
  pageName,
  v2Page,
  v2Area,
  v2ViewElement,
  v2HookId,
  v2Studio,
  studioId,
  v1HookId,
  v1IncludeStudio = false,
  viewKey,
  placementId,
  recommendedPlan,
  billingInterval,
  dataAttributes,
  onDismiss,
}: HighArpuInlineBarProps) {
  const { locale, t } = useI18n();
  const campaign = useBlackFridayActive();
  const cloudWeb = useCloudWebMode();

  const [entryId, setEntryId] = useState<string>(newCampaignEntryId);
  const entryIdRef = useRef(entryId);
  entryIdRef.current = entryId;

  const routeCtx = useV2RouteContext({ page: v2Page });
  const routeCtxRef = useRef(routeCtx);
  routeCtxRef.current = routeCtx;
  const v1ViewedKeyRef = useRef<string | null>(null);
  const v2ViewedKeyRef = useRef<string | null>(null);

  const markCheckoutReturn = useCheckoutReturnRefresh(
    pageName,
    'header_pricing',
    { studioId, modality: 'all' },
    { enabled: !cloudWeb },
  );

  useEffect(() => {
    if (routeCtx.suppressed) return;
    const dedupKey = `${accountKey}:${viewKey}`;

    const emitV2View = () => {
      const currentRoute = routeCtxRef.current;
      if (currentRoute.suppressed || v2ViewedKeyRef.current === dedupKey) return;
      const v2Result = trackV2ElementViewedWithEntryId(
        {
          page: currentRoute.page,
          ...(currentRoute.scene ? { scene: currentRoute.scene } : {}),
          area: v2Area,
          element: v2ViewElement,
          hook_id: v2HookId,
          entry_id: entryIdRef.current,
          ...templateTrackingIds(),
        },
        { studio: v2Studio, viewKey },
      );
      if (v2Result.status === 'queued' || v2Result.status === 'duplicate') {
        v2ViewedKeyRef.current = dedupKey;
        if (v2Result.status === 'duplicate' && v2Result.entryId && v2Result.entryId !== entryIdRef.current) {
          entryIdRef.current = v2Result.entryId;
          setEntryId(v2Result.entryId);
        }
      }
    };

    let unsubscribeV2: (() => void) | undefined;
    if (isTrackingV2Active()) {
      emitV2View();
    } else {
      unsubscribeV2 = onTrackingV2Activated(emitV2View);
    }

    if (v1ViewedKeyRef.current !== dedupKey) {
      v1ViewedKeyRef.current = dedupKey;
      reportEntitlementGateView(pageName, v1HookId, {
        ...(v1IncludeStudio ? { studio_id: studioId } : {}),
        entry_id: entryIdRef.current,
      });
    }

    return () => {
      unsubscribeV2?.();
    };
  }, [
    accountKey,
    pageName,
    routeCtx.page,
    routeCtx.scene,
    routeCtx.suppressed,
    studioId,
    v1HookId,
    v1IncludeStudio,
    v2Area,
    v2HookId,
    v2Studio,
    v2ViewElement,
    viewKey,
  ]);

  const source = productCampaignSource('header_pricing');
  const buildHref = (id: string, persistAuthContext = false) =>
    campaignPricingUrl(locale, source, id, {
      studioId,
      modality: 'all',
      placementId,
      recommendedPlan,
      billingInterval,
      account,
      ...(persistAuthContext ? { persistAuthContext: true } : {}),
    });

  const href = buildHref(entryId);

  const handleUpgrade = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryIdRef.current;
    reportEntitlementGateClick(pageName, 'open_pricing', v1HookId, {
      ...(v1IncludeStudio ? { studio_id: studioId } : {}),
      entry_id: clickedId,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: v2Area,
        element: 'upgrade',
        hook_id: v2HookId,
        nav_target: 'pricing',
        entry_id: clickedId,
        ...templateTrackingIds(),
      },
      { studio: v2Studio },
    );
    event.currentTarget.href = buildHref(clickedId, cloudWeb);
    if (cloudWeb) {
      markExternalCheckoutPending('header_pricing', clickedId, { studioId });
    } else {
      markCheckoutReturn(clickedId);
      routeUpgradeClick(event, source, clickedId, {
        context: { studioId, modality: 'all', placementId },
        signedIn: true,
      });
    }
    if (!isTrackingV2Protocol()) {
      window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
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
    onDismiss();
  };

  return (
    <div
      className={styles.bar}
      role="status"
      aria-label={ariaLabel}
      data-testid={testId}
      data-surface={surface}
      data-campaign={campaign ? 'year-end' : 'standard'}
      data-placement-id={placementId}
      {...dataAttributes}
    >
      <div className={styles.lead}>
        <span className={styles.icon} aria-hidden="true">
          <RemixIcon name={campaign ? 'flashlight-fill' : 'flashlight-line'} size={13} />
        </span>
        <div className={styles.copyGroup}>
          <p className={styles.copy}>{copy}</p>
          {showCampaignDiscountBadge && campaign && (
            <span className={styles.discount}>{t('Up to 60% off')}</span>
          )}
        </div>
      </div>
      <div className={styles.actions}>
        <a
          className={styles.cta}
          href={href}
          {...(cloudWeb ? { target: '_blank', rel: 'noopener noreferrer' } : pricingLinkTargetProps())}
          onClick={handleUpgrade}
          onAuxClick={event => {
            if (event.button === 1) handleUpgrade(event);
          }}
        >
          {ctaLabel}
        </a>
        <IconButton
          size="sm"
          variant="plain"
          type="button"
          className={styles.dismiss}
          aria-label={t('Dismiss')}
          onClick={handleDismiss}
          icon={<RemixIcon name="close-line" size={14} />}
        />
      </div>
    </div>
  );
}
