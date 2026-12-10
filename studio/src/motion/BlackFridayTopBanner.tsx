import { useCloudWebMode } from './entitlementModalBus';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Button } from 'open-design-ui/button';
import { isDesktopApp, openBillingAndRefreshOnFocus } from '../utils/platformHost';
import { useI18n } from '../i18n/I18n';
import styles from './BlackFridayTopBanner.module.css';
import { useAccountSummary } from './AccountSettings';
import { BLACK_FRIDAY_CAMPAIGN, COUNTDOWN_CYCLE_SECONDS, blackFridayActive, campaignPricingUrl, newCampaignEntryId, pricingLinkTargetProps, productCampaignSource, readBlackFridayCountdown } from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import type { CreativePage } from './exploreTracking';
import { trackMotion } from './tracking';
import { trackV2ElementClicked, trackV2ElementViewed } from './trackingV2';
import { mapCreativePageToV2Page } from '../router/routeRegistry';
import { routeUpgradeClick, type UpgradeDestination } from './upgradeRouting';
import { isUltraPlanTier } from './yearEndFlagships';

export { COUNTDOWN_CYCLE_SECONDS, readBlackFridayCountdown };

/** Legacy Happywan rollout timestamp export preserved for compatibility. */
export const HAPPYWAN_BANNER_STARTS_AT = Date.parse('2026-12-08T00:10:00+08:00');
export const happywanBannerActive = (now = Date.now()) => now >= HAPPYWAN_BANNER_STARTS_AT;

// One impression per page load: the banner remounts when the workspace frame does, which is not a new view.
let impressionReported = false;
/** Stage-level CSS variable carrying the visible campaign banner's height (unset when no banner is shown). */
export const CAMPAIGN_BANNER_HEIGHT_VAR = '--om-campaign-banner-height';

/** Test hook: start a fresh page load. */
export function resetBlackFridayImpression() { impressionReported = false; }

/** `onClose` is the visitor's dismissal; `onExpire` hides the banner when the campaign window ends while the page is open. */
export function BlackFridayTopBanner({ onClose, onExpire, trackingPage }: { onClose: () => void; onExpire?: () => void; trackingPage: CreativePage }) {
  const cloudWeb = useCloudWebMode();
  const { locale, t } = useI18n();
  const { account } = useAccountSummary();
  const isUltra = account?.state === 'signed-in' && !account.billingUnavailable && isUltraPlanTier(account.plan);
  const [time, setTime] = useState(() => readBlackFridayCountdown());
  const bannerRef = useRef<HTMLElement>(null);

  // Publish the banner's rendered height on its host container so first-screen layouts below it
  // can subtract it instead of overflowing the viewport. Removed again when the banner unmounts.
  useEffect(() => {
    if (isUltra) return;
    const banner = bannerRef.current;
    const stage = banner?.parentElement;
    if (!banner || !stage) return;
    const publish = () => stage.style.setProperty(CAMPAIGN_BANNER_HEIGHT_VAR, `${banner.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(publish);
    observer?.observe(banner);
    return () => {
      observer?.disconnect();
      stage.style.removeProperty(CAMPAIGN_BANNER_HEIGHT_VAR);
    };
  }, [isUltra]);

  // The link's entry id is reported with the click and replaced afterwards, so each click is its own Pricing entry.
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  const markCheckoutReturn = useCheckoutReturnRefresh(trackingPage, 'bf_banner');
  useEffect(() => {
    if (isUltra || impressionReported) return;
    impressionReported = true;
    void trackMotion('surface_view', { page_name: trackingPage, area: 'campaign_banner', element: 'banner', campaign_id: BLACK_FRIDAY_CAMPAIGN, hook_id: 'bf_banner' });
    trackV2ElementViewed({
      page: mapCreativePageToV2Page(trackingPage),
      area: 'campaign_banner',
      element: 'banner',
      hook_id: 'campaign_cta',
      entry_id: entryId,
    });
  }, [isUltra, trackingPage, entryId]);

  useEffect(() => {
    if (isUltra) return;
    let timer: number | undefined;
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const tick = () => {
      if (document.hidden) {
        stopTimer();
        return;
      }
      if (!blackFridayActive()) {
        stopTimer();
        onExpire?.();
        return;
      }
      setTime(readBlackFridayCountdown());
      if (timer === undefined) {
        timer = window.setInterval(tick, 1000);
      }
    };
    if (!document.hidden) {
      timer = window.setInterval(tick, 1000);
    }
    document.addEventListener('visibilitychange', tick);
    return () => {
      stopTimer();
      document.removeEventListener('visibilitychange', tick);
    };
  }, [isUltra, onExpire]);

  if (isUltra) return null;

  const pricingHref = campaignPricingUrl(locale, productCampaignSource('bf_banner'), entryId, { studioId: 'header', modality: 'all' });
  const method = (event: MouseEvent) => event.detail === 0 ? 'keyboard' as const : 'pointer' as const;
  function claimOffer(event: MouseEvent<HTMLAnchorElement>) {
    const clickedEntryId = entryId;
    markCheckoutReturn(clickedEntryId);
    const interactionMethod = method(event);
    trackV2ElementClicked({
      page: mapCreativePageToV2Page(trackingPage),
      area: 'campaign_banner',
      element: 'cta_primary',
      hook_id: 'campaign_cta',
      entry_id: clickedEntryId,
    });
    // Stamp the click time on the address the browser is about to open, then replace the id for the next click.
    event.currentTarget.href = campaignPricingUrl(locale, productCampaignSource('bf_banner'), clickedEntryId, {
      studioId: 'header',
      modality: 'all',
      persistAuthContext: true,
    });
    const report = (destination: UpgradeDestination) => void trackMotion('ui_click', { page_name: trackingPage, area: 'campaign_banner', element: 'claim_offer', campaign_id: BLACK_FRIDAY_CAMPAIGN, hook_id: 'bf_banner', entry_id: clickedEntryId, destination, interaction_method: interactionMethod });
    if (cloudWeb) report('landing_pricing');
    else routeUpgradeClick(event, productCampaignSource('bf_banner'), clickedEntryId, { context: { studioId: 'header', modality: 'all' }, report });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
    if (!event.defaultPrevented && isDesktopApp() && (event.button === 0 || event.button === 1)) {
      event.preventDefault();
      void openBillingAndRefreshOnFocus(event.currentTarget.href);
    }
  }
  function close(event: MouseEvent) {
    void trackMotion('ui_click', { page_name: trackingPage, area: 'campaign_banner', element: 'close_banner', campaign_id: BLACK_FRIDAY_CAMPAIGN, hook_id: 'bf_banner', interaction_method: method(event) });
    trackV2ElementClicked({
      page: mapCreativePageToV2Page(trackingPage),
      area: 'campaign_banner',
      element: 'dismiss',
      option_value: 'close_button',
      hook_id: 'campaign_cta',
      entry_id: entryId,
    });
    onClose();
  }

  const copy = {
    aria: t('Year-End campaign banner'),
    timerLabel: t('Ends in'),
    offerBefore: t('Year-End Sale up to 60% off! '),
    offerHighlight: t('10 flagships incl. Nano3, Magi-2 & HappyWan — up to 365d unlimited'),
    offerAfter: '',
    bfCta: t('Claim now'),
    closeLabel: t('Close campaign banner'),
  };

  return (
    <aside ref={bannerRef} className={styles.banner} data-bf-top-banner="true" aria-label={copy.aria}>
      <div className={styles.content}>
        <div className={styles.countdown} role="timer" aria-live="off">
          <span className={styles.timerLabel}>{copy.timerLabel}</span>
          <time className={styles.timer} dateTime={time.datetime}>
            <span className={styles.timerSeg}>{time.hours}</span>
            <span className={styles.timerSep} aria-hidden="true">:</span>
            <span className={styles.timerSeg}>{time.minutes}</span>
            <span className={styles.timerSep} aria-hidden="true">:</span>
            <span className={styles.timerSeg}>{time.seconds}</span>
          </time>
        </div>
        <p className={styles.offer}>
          {copy.offerBefore}
          <b>{copy.offerHighlight}</b>
          {copy.offerAfter}
        </p>
        <a className={styles.cta} href={pricingHref} {...pricingLinkTargetProps()} onClick={claimOffer} onAuxClick={event => { if (event.button === 1) claimOffer(event); }}>
          {copy.bfCta}
        </a>
      </div>

      <Button variant="plain" className={styles.close} type="button" aria-label={copy.closeLabel} onClick={close}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </Button>
    </aside>
  );
}
