import { useState, type MouseEvent, type ReactNode } from 'react';
import type { AccountSummary } from '../../../shared/provider-directory';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useAccountSummary } from './AccountSettings';
import { campaignPlansAttribution, campaignPricingUrl, newCampaignEntryId, pricingLinkTargetProps, useBlackFridayActive, type CampaignEntrySource } from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import { gatewayRequest } from './gatewayClient';
import { send } from './reporting';
import { signInPerkText } from './signInPerks';
import { routeUpgradeClick } from './upgradeRouting';
import { notifyProvidersChanged } from './useProviderDirectory';
import { openExternalUrl } from '../utils/platformHost';
import { normalizePlanTier, resolveBillingInterval } from './yearEndFlagships';
import { interactionMethod, useYearEndExposure, yearEndExposureKey, yearEndFields, type YearEndFields, type YearEndTargetTier } from './yearEndTracking';
import styles from './HappyWanOffer.module.css';

/**
 * HappyWan touchpoints (hw_02 on Model Hub, hw_07 in the parameter popovers). hw_02's guest sign-in chip also runs on
 * the Nano Banana 3 hub, with that hub's perk and the generic `model_hub_signin` hook.
 * Each one tells the viewer what HappyWan can do on a paid plan and, where the
 * viewer can act on it, opens the console plans dialog the same way the Year-End touchpoints do (`routeUpgradeClick`:
 * a guest signs in first; public Pricing is the fallback). Tracking follows the Year-End three steps: `surface_view`
 * (exposure), `ui_click` (click with its landing) and the checkout return (`entitlement_refresh_result`), joined by
 * `entry_id`.
 *
 * Every number shown comes from the live catalogue (`account:happywan`: 480p–1080p, 2–30 s or automatic, seven aspect
 * ratios, up to five reference images) or from copy the Year-End touchpoints already show. Free and Go do not include
 * media generation (`planMediaEntitlement`), so the plan named is always "Plus and above".
 */

export { isHappyWanModel } from './happyWanModel';

/** HappyWan Lite's whole range (catalogue `account:happywan-lite`): anything beyond it is a full-HappyWan option. */
const LITE = { resolutions: ['480p'], durations: [5], ratios: ['16:9', '9:16', '1:1'], references: 1 } as const;

/** Whether one parameter value is beyond what HappyWan Lite makes (hw_07 marks such options in the parameter popovers). */
export function happyWanBeyondLite(key: string, value: unknown): boolean {
  if (key === 'resolution') return typeof value === 'string' && !(LITE.resolutions as readonly string[]).includes(value.trim().toLowerCase());
  if (key === 'aspect_ratio' || key === 'ratio') return typeof value === 'string' && value !== 'adaptive' && !(LITE.ratios as readonly string[]).includes(value.trim());
  if (key === 'duration') {
    const seconds = Number(value);
    return value !== undefined && value !== null && value !== '' && (!Number.isFinite(seconds) || seconds <= 0 || !(LITE.durations as readonly number[]).includes(Math.round(seconds)));
  }
  return false;
}

/** The parameter popovers hw_07 speaks in. */
export const HAPPYWAN_PARAMETER_KEYS: readonly string[] = ['resolution', 'duration', 'aspect_ratio', 'ratio'];

export type HappyWanAudience = 'unknown' | 'guest' | 'needs_plus' | 'plus' | 'paid' | 'ultra';

/** Who is looking: guest, an account whose plan has no video (Free / Go), Plus, Pro / Max, or Ultra; and whether it is annual. */
export function happyWanAudience(account: Pick<AccountSummary, 'state' | 'plan' | 'billingInterval' | 'billingUnavailable'> | null | undefined, fallbackPlan?: string) {
  if (!account) {
    const tier = normalizePlanTier(fallbackPlan);
    if (!tier) return { audience: 'unknown' as HappyWanAudience, annual: false, interval: undefined };
    return { audience: audienceForTier(tier), annual: false, interval: undefined };
  }
  if (account.state !== 'signed-in') return { audience: 'guest' as HappyWanAudience, annual: false, interval: undefined };
  if (account.billingUnavailable) return { audience: 'unknown' as HappyWanAudience, annual: false, interval: undefined };
  const tier = normalizePlanTier(account.plan);
  return { audience: tier ? audienceForTier(tier) : 'unknown' as HappyWanAudience, annual: resolveBillingInterval(account) === 'year', interval: resolveBillingInterval(account) };
}

/**
 * Whether "switch to annual" applies: a paid plan not billed yearly. Ultra needs a known monthly interval, matching
 * the sidebar card (ye_04), which hides Ultra when the interval is unknown.
 */
export function canSwitchToAnnual({ audience, annual, interval }: ReturnType<typeof happyWanAudience>) {
  if (annual) return false;
  if (audience === 'ultra') return interval === 'month';
  return audience === 'plus' || audience === 'paid';
}

function audienceForTier(tier: NonNullable<ReturnType<typeof normalizePlanTier>>): HappyWanAudience {
  if (tier === 'free' || tier === 'go') return 'needs_plus';
  if (tier === 'plus') return 'plus';
  if (tier === 'ultra') return 'ultra';
  if (tier === 'pro' || tier === 'max') return 'paid';
  return 'unknown';
}

export type HappyWanTouchpoint = 'hw_02' | 'hw_07';
export type HappyWanVariant = 'sign_in_first' | 'needs_plus' | 'go_annual';

const SOURCE: Record<HappyWanTouchpoint, CampaignEntrySource> = {
  hw_02: 'opengame_happywan_hub',
  hw_07: 'opengame_happywan_params',
};
const HOOK = { hw_02: 'happywan_hub', hw_07: 'happywan_params' } as const;
const TARGET: Record<HappyWanVariant, { tier?: YearEndTargetTier; interval?: 'month' | 'year' }> = {
  sign_in_first: {},
  needs_plus: { tier: 'plus' },
  go_annual: { interval: 'year' },
};

type OfferPage = 'explore' | 'model_hub' | 'creative_studio';

export function happyWanOfferFields(touchpoint: HappyWanTouchpoint, variant: HappyWanVariant, account: AccountSummary | null | undefined, campaign: boolean): YearEndFields {
  const target = TARGET[variant];
  return {
    ...yearEndFields(touchpoint, { account, campaign, ...(target.tier ? { targetTier: target.tier } : {}), ...(target.interval ? { targetInterval: target.interval } : {}) }),
    offer_variant: variant,
  };
}

/**
 * A guest's click on a HappyWan touchpoint: start the OpenDesign sign-in (the browser sign-in the header uses) with the
 * touchpoint's attribution. Guests are offered the sign-in perk only, so nothing opens after the sign-in.
 */
export async function startHappyWanSignIn(attribution: { hookId: string; entryId: string; studioId?: string; modality?: string }) {
  const started = await gatewayRequest<AccountSummary>('settings/account/login', 'POST', attribution);
  notifyProvidersChanged();
  window.dispatchEvent(new Event('motion:account-changed'));
  const activationUrl = typeof started?.authorizationUrl === 'string' ? started.authorizationUrl.trim() : '';
  if (started?.state === 'authorizing' && started.browserOpened === false && activationUrl) {
    window.open(activationUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  // A sign-in the service refused (a backoff after a failed attempt, say) answers 200 without starting: let the caller
  // fall back.
  if (started?.state !== 'authorizing' && started?.state !== 'signed-in') throw new Error('OpenDesign sign-in did not start');
}

/** Pricing fallback after an async failure: a new window may be blocked by then, so a top-level browser navigates. */
export function openHappyWanFallback(url: string) {
  if (pricingLinkTargetProps().target) void openExternalUrl(url).catch(() => {});
  else window.location.assign(url);
}

/** The guest sign-in perk on a HappyWan touchpoint, from `signInPerks.ts`. */
export function useHappyWanSignInPerk() {
  const { t } = useI18n();
  return {
    videos: signInPerkText('video', t),
  };
}

/**
 * The checkout-return follower for a touchpoint whose line can disappear while checkout is open (the popover closes).
 * Call it in a component that stays mounted and pass the result as `checkoutReturn`.
 */
export function useHappyWanCheckoutReturn(touchpoint: 'hw_07', studioId: string) {
  return useCheckoutReturnRefresh('creative_studio', HOOK[touchpoint], { studioId, modality: 'video' });
}

/**
 * One HappyWan offer line: an icon, the copy and an upgrade link. Mount it only when it should show; it reports one
 * exposure per mount (or per changed offer) and rotates its `entry_id` after each click.
 */
/** Where an offer sits when it is not HappyWan's own (hw_02's sign-in chip on another model hub). */
export interface OfferHub { id: string; hookId: 'happywan_hub' | 'model_hub_signin'; source: CampaignEntrySource; modality: 'image' | 'video' }

export function HappyWanOffer({ touchpoint, variant, page, account, campaign, studioId, copy, cta, layout = 'line', testId, onUpgrade, checkoutReturn, hub }: {
  touchpoint: HappyWanTouchpoint;
  variant: HappyWanVariant;
  page: OfferPage;
  account: AccountSummary | null | undefined;
  campaign: boolean;
  studioId: string;
  copy: ReactNode;
  cta: string;
  /** `line`: inline beside other controls; `bar`: a full-width strip; `pill`: a small chip beside a title. */
  layout?: 'line' | 'bar' | 'pill';
  testId?: string;
  onUpgrade?: () => void;
  /** A follower from `useHappyWanCheckoutReturn` that outlives this line; without it the line follows its own checkout. */
  checkoutReturn?: (entryId: string) => void;
  /** Another hub's attribution (hub id, hook, Pricing source, modality); HappyWan's when omitted. */
  hub?: OfferHub;
}) {
  const { locale } = useI18n();
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  const hookId = hub?.hookId ?? HOOK[touchpoint];
  const source = hub?.source ?? SOURCE[touchpoint];
  const modality = hub?.modality ?? 'video';
  const context = { studioId, modality };
  const ownCheckoutReturn = useCheckoutReturnRefresh(page, hookId, context, { enabled: !checkoutReturn });
  const markCheckoutReturn = checkoutReturn ?? ownCheckoutReturn;
  const fields = happyWanOfferFields(touchpoint, variant, account, campaign);
  const common = { hook_id: hookId, studio_id: studioId, modality, hub_id: hub?.id ?? 'happywan' };
  useYearEndExposure(true, yearEndExposureKey(fields, `${variant}|${entryId}`), () =>
    send('surface_view', { page_name: page, area: 'model_offer', element: 'upgrade', ...fields, ...common, entry_id: entryId }));
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    const method = interactionMethod(event);
    event.currentTarget.href = campaignPricingUrl(locale, source, clickedId, context);
    const report = (element: 'open_upgrade' | 'sign_in', destination: 'amr_plans' | 'landing_pricing' | 'sign_in') => send('ui_click', {
      page_name: page, area: 'model_offer', element, ...fields, ...common, entry_id: clickedId, destination, interaction_method: method,
    });
    if (variant === 'sign_in_first') {
      // Guests are offered the sign-in perk: the click signs in, and Pricing stays the fallback when that cannot start.
      // Read the fallback now: React clears `currentTarget` once this handler returns.
      const fallback = event.currentTarget.href;
      event.preventDefault();
      // Report where the click landed once the sign-in settles: the sign-in, or Pricing when it could not start.
      void startHappyWanSignIn(campaignPlansAttribution(source, clickedId, context)).then(
        () => report('sign_in', 'sign_in'),
        () => { report('sign_in', 'landing_pricing'); openHappyWanFallback(fallback); },
      );
      onUpgrade?.();
      window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
      return;
    }
    markCheckoutReturn(clickedId);
    routeUpgradeClick(event, source, clickedId, {
      context,
      report: destination => report('open_upgrade', destination),
    });
    onUpgrade?.();
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  return <div className={styles.offer} data-layout={layout} data-variant={variant} data-campaign={campaign ? 'year-end' : undefined} role="note" data-testid={testId}>
    <span className={styles.icon} aria-hidden="true">
      <RemixIcon name={variant === 'sign_in_first' ? 'login-box-line' : variant === 'needs_plus' ? 'lock-line' : 'sparkling-line'} size={13} />
    </span>
    <span className={styles.copy}>{copy}</span>
    <a className={styles.cta} href={campaignPricingUrl(locale, source, entryId, context)} {...pricingLinkTargetProps()}
      onClick={open} onAuxClick={event => { if (event.button === 1) open(event); }}>
      {cta}<RemixIcon name="arrow-right-up-line" size={12} />
    </a>
  </div>;
}

/**
 * hw_07: under a HappyWan parameter popover, for guests and plans without video, what Plus unlocks. Options beyond Lite
 * carry a Plus mark beside it; nothing is blocked here (the composer's own card still gates generation).
 */
export function HappyWanParamsOffer({ studioId, checkoutReturn }: { studioId: string; checkoutReturn?: (entryId: string) => void }) {
  const { t } = useI18n();
  const perk = useHappyWanSignInPerk();
  const { account } = useAccountSummary();
  const campaign = useBlackFridayActive();
  const { audience } = happyWanAudience(account);
  if (audience !== 'guest' && audience !== 'needs_plus') return null;
  const variant = audience === 'guest' ? 'sign_in_first' as const : 'needs_plus' as const;
  return <HappyWanOffer touchpoint="hw_07" variant={variant} page="creative_studio" studioId={studioId} account={account} campaign={campaign}
    testId="happywan-params-offer" checkoutReturn={checkoutReturn}
    copy={audience === 'guest' ? perk.videos : t('Plus and above unlock HappyWan 1080p, 30s and 7 aspect ratios')}
    cta={audience === 'guest' ? t('Sign in now') : t('Upgrade')} />;
}

/** hw_02 · Model Hub: HappyWan's capabilities, then what this viewer's plan needs to use them. */
export function HappyWanHubOffer() {
  const { t } = useI18n();
  const { account } = useAccountSummary();
  const campaign = useBlackFridayActive();
  const viewer = happyWanAudience(account);
  const { audience } = viewer;
  // Guests get the sign-in perk as the title chip instead (`ModelHubSignInPill`).
  const offer = audience === 'needs_plus'
    ? { variant: 'needs_plus' as const, copy: campaign ? t('HappyWan needs Plus or above · Year-End annual up to 60% off') : t('HappyWan needs Plus or above'), cta: t('Upgrade') }
    : campaign && canSwitchToAnnual(viewer)
      ? { variant: 'go_annual' as const, copy: t('Switch to annual: HappyWan up to 365 days unlimited'), cta: t('Switch to annual') }
      : null;
  return <div className={styles.hub} data-testid="happywan-hub-offer">
    <ul className={styles.caps} aria-label={t('HappyWan capabilities')}>
      {[t('Up to 1080p'), t('Up to 30s per clip'), t('7 aspect ratios'), t('Up to 5 reference images')].map(label => <li key={label} className={styles.cap}>{label}</li>)}
    </ul>
    {offer && <HappyWanOffer touchpoint="hw_02" page="model_hub" studioId="model-hub" layout="bar" account={account} campaign={campaign} {...offer} />}
  </div>;
}

/** Model hubs whose title chip shows a guest the hub's own sign-in perk (hw_02) in place of the Year-End chip. */
const HUB_SIGN_IN: Record<string, OfferHub | undefined> = {
  happywan: { id: 'happywan', hookId: 'happywan_hub', source: 'opengame_happywan_hub', modality: 'video' },
  'nano-banana-3': { id: 'nano-banana-3', hookId: 'model_hub_signin', source: 'opengame_model_hub_signin', modality: 'image' },
};

/** Whether this hub shows a guest the sign-in chip beside its title (in place of the Year-End chip). */
export function showsHubSignInPill(hubId: string | undefined, account: AccountSummary | null | undefined) {
  return Boolean(hubId && HUB_SIGN_IN[hubId]) && happyWanAudience(account).audience === 'guest';
}

/** hw_02 for guests: the hub's sign-in perk as a small chip beside its title. HappyWan names videos, Nano names images. */
export function ModelHubSignInPill({ hubId, account }: {
  hubId: string;
  /** The account the hub already read: the chip mounts only once it is known, so its exposure reports the guest as such. */
  account: AccountSummary | null | undefined;
}) {
  const { t } = useI18n();
  const perk = useHappyWanSignInPerk();
  const campaign = useBlackFridayActive();
  const hub = HUB_SIGN_IN[hubId];
  if (!hub) return null;
  const copy = hub.modality === 'image' ? signInPerkText('image', t) : perk.videos;
  return <HappyWanOffer touchpoint="hw_02" page="model_hub" studioId="model-hub" layout="pill" testId="model-hub-signin" hub={hub}
    account={account} campaign={campaign} variant="sign_in_first" copy={copy} cta={t('Sign in now')} />;
}
