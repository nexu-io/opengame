import { useState, type MouseEvent } from 'react';
import { MenuItem } from '../components/ui/Menu';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { CreativePage } from './exploreTracking';
import type { AccountSummary } from '../../../shared/provider-directory';
import { useAccountSummary } from './AccountSettings';
import { useCloudWebMode } from './entitlementModalBus';
import { isDesktopApp } from '../utils/platformHost';
import { BLACK_FRIDAY_CAMPAIGN, campaignPricingHref, campaignPricingUrl, newCampaignEntryId, pricingLinkTargetProps, productCampaignSource, useBlackFridayActive } from './campaignAttribution';
import { templateTrackingIds } from './entitlementAttribution';
import { trackMotion } from './tracking';
import { trackV2ElementClicked } from './trackingV2';
import { mapCreativePageToV2Page } from '../router/routeRegistry';
import { routeUpgradeClick, type UpgradeDestination } from './upgradeRouting';
import { isUltraPlanTier } from './yearEndFlagships';
import styles from './BalanceEntry.module.css';
import { formatBalance } from './balanceFormat';

export { formatBalance };

/** The plan's display name: `free` becomes the Free plan; other tiers are capitalised, as the account service names them. */
export function planLabel(plan: string, t: (message: string, values?: Record<string, string | number>) => string) {
  const name = plan.trim();
  if (!name || name.toLowerCase() === 'free') return t('Free plan');
  return t('{plan} plan', { plan: name.charAt(0).toUpperCase() + name.slice(1) });
}

/** Share of the Design Plan quota left, 0–1, from the account's tightest quota window; null when there is none. */
export function quotaShare(quota?: AccountSummary['quota']) {
  if (!quota || !Number.isFinite(quota.remainingPercent)) return null;
  return Math.min(1, Math.max(0, quota.remainingPercent / 100));
}

/** A circle round the 30px avatar, clockwise from the top. */
const OUTLINE = 'M15 1.5 A13.5 13.5 0 1 1 14.99 1.5';

/** Remaining plan credits as a ring round the avatar; laid over it, the ring adds no size of its own. */
export function BalanceRing({ share }: { share: number }) {
  const percent = Math.round(share * 100);
  const low = share <= 0.25;
  return <svg className={styles.ring} viewBox="0 0 30 30" aria-hidden="true" data-share={percent} data-low={low || undefined}>
    <path className={styles.ringTrack} d={OUTLINE} pathLength={100} />
    {percent > 0 && <path className={styles.ringFill} data-low={low || undefined} d={OUTLINE} pathLength={100} strokeDasharray={`${percent} 100`} />}
  </svg>;
}

/** Signed-in header avatar: a round initial inside the remaining-credits ring. */
export function AccountAvatar({ initial, share }: { initial?: string; share: number | null }) {
  return <>
    {share !== null && <BalanceRing share={share} />}
    <span className={styles.face}>{initial}</span>
  </>;
}

/**
 * Account menu row: with a Design Plan quota, how much of it is left as a percentage and a bar, the wallet balance
 * below; without one, the wallet balance left. Opens Subscription & usage.
 */
export function BalanceMenuItem({ balance, quota, trackingPage, openUsage }: { balance: string | null; quota?: AccountSummary['quota']; trackingPage?: CreativePage; openUsage: () => void }) {
  const { t } = useI18n();
  const share = quotaShare(quota), wallet = balance === null ? null : formatBalance(balance);
  if (share === null && wallet === null) return null;
  const lowQuota = share !== null && share <= 0.25;
  const percent = share === null ? null : `${Math.round(share * 100)}%`;
  const label = percent ? t('Plan quota') : t('Available balance'), left = percent ?? wallet!;
  function open(event: MouseEvent) {
    if (trackingPage) {
      void trackMotion('ui_click', { page_name: trackingPage, area: 'header', element: 'open_balance', interaction_method: event.detail === 0 ? 'keyboard' : 'pointer' });
      trackV2ElementClicked({
        page: mapCreativePageToV2Page(trackingPage),
        area: 'header',
        element: 'manage_subscription',
        nav_target: 'account',
        ...templateTrackingIds(),
      });
    }
    openUsage();
  }
  return <MenuItem className={styles.item} onClick={open} aria-label={`${label} · ${t('Remaining')} ${left}${percent && wallet ? ` · ${t('Available balance')} ${wallet}` : ''}`}>
    <span className={styles.row}>
      <span>{label}</span>
      <span className={styles.left} data-low={lowQuota || undefined}>{t('Remaining')} {left}<RemixIcon name="arrow-right-s-line" size={14} /></span>
    </span>
    {share !== null && <span className={styles.meter} aria-hidden="true"><span className={styles.fill} data-low={lowQuota || undefined} style={{ width: `${Math.round(share * 100)}%` }} /></span>}
    {percent && wallet && <span className={styles.wallet}>{t('Available balance')} {wallet}</span>}
  </MenuItem>;
}

/** Account menu Year-End promo / low-quota nudge row (suppressed for Ultra subscribers and outside campaigns). */
export function YearEndAccountMenuItem({
  plan,
  share,
  trackingPage,
}: {
  plan?: string | null;
  share: number | null;
  trackingPage?: CreativePage;
}) {
  const { locale, t } = useI18n();
  const campaign = useBlackFridayActive();
  const cloudWeb = useCloudWebMode();
  const { account } = useAccountSummary();
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  if (!campaign || isUltraPlanTier(plan)) return null;
  const lowQuota = share !== null && share <= 0.25;
  const source = productCampaignSource('header_pricing');
  const handoff = cloudWeb && !isDesktopApp() && account?.authMode !== 'dev';
  const binding = account?.state === 'signed-in' ? { requireAuth: true, expectedAppUserId: account.appUserId } : undefined;
  const href = handoff
    ? campaignPricingHref(locale, source, entryId, true, binding)
    : campaignPricingUrl(locale, source, entryId, { studioId: 'account_menu', modality: 'all' });
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    if (trackingPage) {
      trackV2ElementClicked({
        page: mapCreativePageToV2Page(trackingPage),
        area: 'user_menu',
        element: 'upgrade',
        nav_target: 'pricing',
        hook_id: 'pricing_cta',
        entry_id: clickedId,
        ...templateTrackingIds(),
      });
    }
    event.currentTarget.href = handoff
      ? campaignPricingHref(locale, source, clickedId, true, { ...binding, persistAuthContext: true })
      : campaignPricingUrl(locale, source, clickedId, { studioId: 'account_menu', modality: 'all', persistAuthContext: true });
    const report = (destination: UpgradeDestination) => {
      if (trackingPage) {
        void trackMotion('ui_click', {
          page_name: trackingPage,
          area: 'header',
          element: 'open_pricing',
          campaign_id: BLACK_FRIDAY_CAMPAIGN,
          hook_id: 'header_pricing',
          entry_id: clickedId,
          destination,
          interaction_method: event.detail === 0 ? 'keyboard' : 'pointer',
        });
      }
    };
    if (cloudWeb) report('landing_pricing');
    else routeUpgradeClick(event, source, clickedId, { context: { studioId: 'account_menu', modality: 'all' }, report });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  return (
    <MenuItem
      className={styles.yearEndItem}
      data-low-quota={lowQuota || undefined}
      data-testid="account-yearend-offer"
      render={
        <a
          href={href}
          {...pricingLinkTargetProps()}
          onClick={open}
          onAuxClick={event => { if (event.button === 1) open(event); }}
        />
      }
    >
      <span className={styles.yearEndRow}>
        <span className={styles.yearEndMain}>
          <RemixIcon name="flashlight-fill" size={16} className={styles.yearEndIcon} />
          <span className={styles.yearEndCopy}>
            <strong>{lowQuota ? t('Quota running low · Up to 60% off') : t('Year-End · Up to 60% Off')}</strong>
            <span>{t('10 flagships up to 365 days unlimited')}</span>
          </span>
        </span>
        <span className={styles.yearEndBadge} lang="en">-60%</span>
      </span>
    </MenuItem>
  );
}
