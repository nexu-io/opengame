import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import {
  BLACK_FRIDAY_CAMPAIGN,
  campaignPricingUrl,
  newCampaignEntryId,
  pricingLinkTargetProps,
  useBlackFridayActive,
} from '../campaignAttribution';
import { markExternalCheckoutPending, type EntitlementAttributionContext } from '../entitlementModalBus';
import { routeUpgradeClick, type UpgradeDestination } from '../upgradeRouting';
import { useCheckoutReturnRefresh } from '../entitlementAttribution';
import * as tracking from '../pageTracking';
import { send } from '../reporting';
import { trackV2ElementClicked, trackV2ElementViewed } from '../trackingV2';
import { mapCreativePageToV2Page } from '../../router/routeRegistry';
import styles from './StudioFreeGateCard.module.css';

const gameIdPattern = /^[A-Za-z0-9_.-]{1,128}$/;

export interface StudioFreeGateCardProps {
  pageName: 'creative_studio' | 'assets' | 'studio';
  studioId?: string;
  modality?: tracking.AttributionModality;
  gameId?: string;
  testId?: string;
  iconSize?: number;
  cloudCheckout?: Pick<EntitlementAttributionContext, 'modality' | 'userPlan'>;
  /** Suppresses `element_viewed` when wrapped by an outer host that already tracks exposure. */
  suppressViewTracking?: boolean;
  entryId?: string;
  /** Kept optional for caller compatibility; pre-work inline bar surfaces a single direct upgrade action. */
  onManageSubscription?: () => void;
}

/**
 * Proactive pre-generation inline upgrade bar rendered inside editors when a Free account enters a studio.
 * Follows Layer B campaign violet-gradient styling during promotions and falls back to borderless dark + brand-green CTA outside campaigns.
 */
export function StudioFreeGateCard({
  pageName,
  studioId,
  modality,
  gameId,
  testId = 'studio-free-gate',
  cloudCheckout,
  suppressViewTracking = false,
  entryId: externalEntryId,
}: StudioFreeGateCardProps) {
  const { locale, t } = useI18n();
  const campaign = useBlackFridayActive();
  const [entryId, setEntryId] = useState(() => externalEntryId ?? newCampaignEntryId());
  const effectiveStudioId = studioId ?? (pageName === 'assets' ? 'assets' : 'unknown');
  const validGameId = gameId && gameIdPattern.test(gameId) ? gameId : undefined;
  const markCheckoutReturn = useCheckoutReturnRefresh(pageName, 'studio_free_gate', {
    studioId: effectiveStudioId,
    ...(modality ? { modality } : {}),
    ...(validGameId ? { gameId: validGameId } : {}),
  }, { enabled: !cloudCheckout });
  const reportedRef = useRef(false);

  useEffect(() => {
    if (reportedRef.current) return;
    reportedRef.current = true;
    tracking.reportEntitlementGateView(pageName, 'studio_free_gate', {
      studio_id: effectiveStudioId,
      ...(modality ? { modality } : {}),
      ...(validGameId ? { game_id: validGameId } : {}),
      entry_id: entryId,
      ...(campaign ? { campaign_id: BLACK_FRIDAY_CAMPAIGN } : {}),
    });
    if (!suppressViewTracking) {
      trackV2ElementViewed(
        {
          page: mapCreativePageToV2Page(pageName),
          area: 'entitlement_gate',
          element: 'gate',
          hook_id: 'free_limit_gate',
          entry_id: entryId,
          ...(validGameId ? { work_id: validGameId } : {}),
        },
        { studio: effectiveStudioId },
      );
    }
  }, [pageName, effectiveStudioId, modality, validGameId, entryId, campaign, suppressViewTracking]);

  const upgrade = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    trackV2ElementClicked(
      {
        page: mapCreativePageToV2Page(pageName),
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'free_limit_gate',
        entry_id: clickedId,
        ...(validGameId ? { work_id: validGameId } : {}),
      },
      { studio: effectiveStudioId },
    );
    const report = (destination: UpgradeDestination) => send('ui_click', {
      page_name: pageName,
      area: 'asset_create',
      element: 'open_pricing',
      hook_id: 'studio_free_gate',
      entry_id: clickedId,
      destination,
      ...(campaign ? { campaign_id: BLACK_FRIDAY_CAMPAIGN } : {}),
      studio_id: effectiveStudioId,
      ...(modality ? { modality } : {}),
      ...(validGameId ? { game_id: validGameId } : {}),
    });
    if (cloudCheckout) {
      event.currentTarget.href = campaignPricingUrl(locale, 'opengame_studio_free_gate', clickedId, {
        studioId: effectiveStudioId,
        modality: modality ?? 'all',
        recommendedPlan: 'plus',
        ...(validGameId ? { gameId: validGameId } : {}),
        persistAuthContext: true,
      });
      markExternalCheckoutPending('studio_free_gate', clickedId, { ...cloudCheckout, studioId: effectiveStudioId });
      report('landing_pricing');
    } else {
      markCheckoutReturn(clickedId);
      routeUpgradeClick(event, 'opengame_studio_free_gate', clickedId, {
        context: { studioId: effectiveStudioId, modality: modality ?? 'all', ...(validGameId ? { gameId: validGameId } : {}) },
        report,
      });
    }
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };

  return (
    <div
      className={styles.bar}
      data-campaign={campaign ? 'year-end' : 'standard'}
      role="status"
      data-testid={testId}
    >
      <div className={styles.lead}>
        <span className={styles.icon} aria-hidden="true">
          <RemixIcon name={campaign ? 'flashlight-fill' : 'flashlight-line'} size={13} />
        </span>
        <p className={styles.copy}>
          {campaign
            ? t('Unlock AI creation with Plus · 10 flagships unlimited up to 365 days')
            : t('Unlock AI image, audio & 3D generation with Plus')}
        </p>
        {campaign && (
          <span className={styles.discount} aria-hidden="true" lang="en">
            -60%
          </span>
        )}
      </div>
      <div className={styles.actions}>
        <a
          className={styles.cta}
          href={campaignPricingUrl(locale, 'opengame_studio_free_gate', entryId, {
            studioId: effectiveStudioId,
            modality: modality ?? 'all',
            recommendedPlan: 'plus',
            ...(validGameId ? { gameId: validGameId } : {}),
          })}
          {...(cloudCheckout ? { target: '_blank', rel: 'noopener noreferrer' } : pricingLinkTargetProps())}
          onAuxClick={event => { if (event.button === 1) upgrade(event); }}
          onClick={upgrade}
        >
          {campaign ? t('Upgrade now') : t('Upgrade to Plus')}
        </a>
      </div>
    </div>
  );
}
