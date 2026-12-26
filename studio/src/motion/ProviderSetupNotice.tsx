import * as tracking from './pageTracking';
import type { MouseEvent, ReactNode } from 'react';
import { buildModelSubscriptionUrl } from './accountOffer';
import { markExternalCheckoutPending, useCloudWebMode } from './entitlementModalBus';
import type { GatewayStatus, Model } from '../../../shared/gateway';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui-studio/button';
import { useI18n } from '../i18n/I18n';
import { RiExternalLinkLine, RiInformationLine, RiSparklingLine } from 'open-design-ui-studio/icons';

export { isUnifiedCloudGateway } from './imageMenuModels';

/** Setup notice for model/provider recovery. Omit the action row entirely when a caller
 * gates every action (for example Cloud Phase 1 hiding provider settings) so no empty row renders. */
export function ProviderSetupNotice({ message, children }: {
  message: string; children?: ReactNode;
}) {
  return <div className="om-asset-setup om-provider-setup" role="status">
    <RiInformationLine size={18} />
    <p className="text-(--od-muted)">{message}</p>
    {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
  </div>;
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
      className={buttonClasses('primary', buttonSizes.md)}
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
      <RiSparklingLine size={15} />
      {t('Upgrade to Plus')}
      <RiExternalLinkLine size={14} />
    </a>
    <Button type="button" variant="outline" onClick={onOpenSubscription}>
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
    <div className="om-asset-setup" role="status" data-empty-models="true">
      <RiInformationLine size={18} />
      <p className="text-(--od-muted)">{message}</p>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}
