import * as tracking from './pageTracking';
import type { MouseEvent } from 'react';
import { buildModelSubscriptionUrl } from './accountOffer';
import { markExternalCheckoutPending, useCloudWebMode } from './entitlementModalBus';
import type { GatewayStatus, Model } from '../../../shared/gateway';
import { Button } from 'open-design-ui/button';
import { useToast } from '../hooks/useToast';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { AccountStatus, useAccountSignIn } from './AccountSettings';
import { useRef, type ReactNode } from 'react';
import { MultimodalOfferCard, MultimodalUpgradeCard } from './MultimodalOfferCard';
import { useI18n } from '../i18n/I18n';
import type { StudioDestination } from './creativeStudios';
import { captureCurrentPlan, refreshEntitlementAfterCheckout } from './entitlementAttribution';
import { destinationTarget, reportCreativeClick } from './exploreTracking';
import { reportOfferClick, type OfferKind, type OfferVisit } from './offerTracking';
import { useSubscriptionOpener } from './useSubscriptionOpener';
import { RemixIcon } from '../icons/RemixIcons';
import styles from './GenerationOffer.module.css';

export { isUnifiedCloudGateway } from './imageMenuModels';

/** Setup notice for model/provider recovery. Omit the action row entirely when a caller
 * gates every action (for example Cloud Phase 1 hiding provider settings) so no empty row renders. */
export function ProviderSetupNotice({ message, children }: {
  message: string; children?: ReactNode;
}) {
  return <div className="om-creation-setup om-provider-setup" role="status">
    <RemixIcon name="information-line" size={18} />
    <p className="om-muted">{message}</p>
    {children ? <div className="om-control-row">{children}</div> : null}
  </div>;
}

function generationOfferCopy({ scene }: StudioDestination, kind: OfferKind) {
  if (scene.modality === 'image') return {
    title: '10 flagships unlimited up to 365 days',
    details: kind === 'upgrade' ? 'Year-End · Up to 60% off · Go from $7/mo' : 'Nano3, Seedream 5.5, Seedream 5.0 & more',
  };
  return {
    title: 'Year-End: up to 60% off annual plans',
    details: '10 flagships up to 365 days unlimited · Go from $7/mo',
  };
}

export function GenerationUpgradeNotice({ destination, onError, onUpgrade, visit }: { visit?: OfferVisit; destination: StudioDestination; onError: (message: string) => void; onUpgrade: () => void }) {
  const { t } = useI18n();
  const prevPlanRef = useRef<Promise<string | undefined> | undefined>(undefined);
  const subscription = useSubscriptionOpener(
    (element, attribution, cardAttributed) => {
      reportCreativeClick('creative_studio', 'asset_create', element, destinationTarget(destination), attribution, { v2Only: cardAttributed });
    },
    onError,
    checkout => {
      void refreshEntitlementAfterCheckout('creative_studio', checkout.hookId, checkout.entryId, prevPlanRef.current, onError, checkout);
    },
    { trackCardClicks: true },
  );
  const trackedSubscription = {
    ...subscription,
    openSubscription: (...args: Parameters<typeof subscription.openSubscription>) => {
      prevPlanRef.current = captureCurrentPlan();
      return subscription.openSubscription(...args);
    },
  };
  const { title, details } = generationOfferCopy(destination, 'upgrade');
  return <MultimodalUpgradeCard
    subscription={trackedSubscription}
    visit={visit}
    model={destination.model ?? undefined}
    onUpgrade={onUpgrade}
    title={t(title)}
    details={t(details)}
    buttonLabel={t('Upgrade', undefined, 'generation offer')}
    manage
  />;
}

export function GenerationSignInNotice({ destination, onSignIn, visit }: { visit?: OfferVisit; destination: StudioDestination; onSignIn: () => void }) {
  const { t } = useI18n(), toast = useToast();
  const { state, busy, action, trackBrowserSignIn } = useAccountSignIn(destination, toast.showToast);
  const retry = !state.account && state.error;
  const { title, details } = generationOfferCopy(destination, 'sign_in');
  const signInCard = (onClick: () => void) => <MultimodalOfferCard kind="sign_in" visit={state.account ? visit : undefined} title={t(title)} details={t(details)}>
    <Button variant="plain" className={styles.signInButton} disabled={state.account ? busy : !state.error} onClick={onClick}>
      {t(retry ? 'Retry' : 'Sign in now')}
      <RemixIcon name={retry ? 'refresh-line' : 'arrow-right-up-line'} size={12} />
    </Button>
  </MultimodalOfferCard>;
  return <>
    {state.account ? <AccountStatus account={state.account} busy={busy} showToast={toast.showToast} onOpenBrowserSignIn={trackBrowserSignIn} renderSignIn={() => signInCard(() => {
        onSignIn();
        void action('login', visit && reportOfferClick(visit, 'sign_in', destination.model));
      })}
      action={name => { if (name === 'login') onSignIn(); return action(name); }} />
      : signInCard(() => void state.refresh())}
    <StudioToastViewport {...toast} />
  </>;
}

export function isCloudEmptyCatalog(
  gateway: { status: GatewayStatus; models: Model[]; mode?: 'opendesign' | 'mock' } | undefined,
  compatibleCount: number,
): boolean {
  if (!gateway || compatibleCount > 0) return false;
  const providers = gateway.status.providers;
  if (!providers.some(provider => provider.id === 'opendesign')) return false;
  return providers.every(provider => !provider.available);
}

export function CloudEmptyModelsNotice({
  consoleUrl,
  boxed = false,
  onOpenSubscription,
}: {
  consoleUrl?: string;
  boxed?: boolean;
  onOpenSubscription: () => void;
}) {
  const { t } = useI18n();
  const cloudWeb = useCloudWebMode();
  const message = t('Your OpenDesign workspace currently has no available image, video or audio models. Upgrade to Plus to unlock multimodal generation, then sync models.');
  const openUpgrade = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.detail === 0 && event.button === 0) {
      event.currentTarget.href = buildModelSubscriptionUrl(consoleUrl, cloudWeb, true);
    }
    markExternalCheckoutPending('studio_free_gate');
    tracking.reportSettingsClick('provider_detail', 'view_plans');
  };
  const actions = <>
    <a
      className="om-button"
      data-primary
      href={buildModelSubscriptionUrl(consoleUrl, cloudWeb)}
      target="_blank"
      rel="noreferrer"
      onPointerDown={event => {
        event.currentTarget.href = buildModelSubscriptionUrl(consoleUrl, cloudWeb, true);
      }}
      onClick={openUpgrade}
      onAuxClick={event => { if (event.button === 1) openUpgrade(event); }}
    >
      <RemixIcon name="sparkling-line" size={15} />
      {t('Upgrade to Plus')}
      <RemixIcon name="external-link-line" size={14} />
    </a>
    <Button type="button" variant="ghost" className="om-button h-auto" onClick={onOpenSubscription}>
      {t('Check account & plan')}
    </Button>
  </>;
  if (boxed) {
    return (
      <div data-empty-models="true">
        <ProviderSetupNotice message={message}>{actions}</ProviderSetupNotice>
      </div>
    );
  }
  return (
    <div className="om-creation-setup" role="status" data-empty-models="true">
      <RemixIcon name="information-line" size={18} />
      <p className="om-muted">{message}</p>
      <div className="om-control-row">{actions}</div>
    </div>
  );
}
