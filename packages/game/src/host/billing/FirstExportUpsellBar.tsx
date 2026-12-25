import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../../../../../studio/src/icons/RemixIcons';
import { getGameHost } from '../binding.ts';
import { gameAccount } from '../account/index.ts';
import { useAccountSummary } from '../account/runtime.ts';
import { getV2ActivePageContext, trackV2ElementClicked, trackV2ElementViewed } from '../tracking/trackingV2.ts';
import { newCampaignEntryId, useBlackFridayActive } from './campaignAttribution.ts';
import {
  claimGameExportUpsellSlot,
  createGameExportUpsellSlotId,
  dismissGameExportUpsell,
  isGameExportUpsellSlotOwner,
  resolveGameExportUpsellTarget,
  subscribeGameExportUpsell,
  type GameExportUpsellTargetTier,
} from './firstExportUpsellPolicy.ts';
import { openBalanceGate } from './gates.ts';

export function deliverableUpsellStudioId(kind: string): 'game' | null {
  return kind === 'game-project' || kind === 'asset-3d' ? 'game' : null;
}

function upsellCopyForTier(targetTier: GameExportUpsellTargetTier): { title: string; cta: string } {
  if (targetTier === 'pro') {
    return {
      title: 'Upgrade to Pro for 2K HD images, flagship models & priority queue',
      cta: 'Upgrade Pro',
    };
  }
  if (targetTier === 'max') {
    return {
      title: 'Upgrade to Max for 4K ultra-HD images & larger quota',
      cta: 'Upgrade Max',
    };
  }
  return {
    title: 'Upgrade to Plus to unlock AI game art, SFX & music',
    cta: 'Upgrade Plus',
  };
}

export function FirstExportUpsellBar({
  studioId,
  placementId,
  className,
}: {
  studioId: 'motion' | 'game' | 'design' | 'super_agent' | 'ads';
  pageName?: string;
  placementId?: string;
  className?: string;
}) {
  const { t } = getGameHost().i18n.useI18n();
  const campaign = useBlackFridayActive();
  const { account } = useAccountSummary();
  const store = gameAccount();
  const lifetime = store.lifetime();
  const [entryId] = useState(newCampaignEntryId);
  const [slotId] = useState(createGameExportUpsellSlotId);
  const [slotAllowed, setSlotAllowed] = useState(false);
  const viewedRef = useRef(false);

  const targetTier = studioId === 'game' ? resolveGameExportUpsellTarget(account) : null;
  const hasTierOffer = Boolean(targetTier);

  useEffect(() => {
    if (!hasTierOffer) {
      setSlotAllowed(false);
      return;
    }
    setSlotAllowed(claimGameExportUpsellSlot(lifetime, slotId));
    return subscribeGameExportUpsell(lifetime, () => {
      setSlotAllowed(isGameExportUpsellSlotOwner(lifetime, slotId));
    });
  }, [hasTierOffer, lifetime, slotId]);

  const eligible = Boolean(targetTier && slotAllowed);

  useEffect(() => {
    if (!eligible || viewedRef.current) return;
    viewedRef.current = true;
    const page = getV2ActivePageContext();
    trackV2ElementViewed(
      {
        page: page?.page ?? 'studio',
        ...(page?.scene ? { scene: page.scene } : {}),
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'artifact_upgrade',
        entry_id: entryId,
      },
      { studio: studioId, viewKey: `first_export_upsell_bar:${studioId}` },
    );
  }, [eligible, entryId, studioId]);

  if (!targetTier || !slotAllowed) return null;

  const copy = upsellCopyForTier(targetTier);
  const resolvedPlacementId = placementId ?? `cloud_web__artifact_ready__${studioId}__all__export_done_upsell`;

  function handleDismiss() {
    const page = getV2ActivePageContext();
    trackV2ElementClicked(
      {
        page: page?.page ?? 'studio',
        ...(page?.scene ? { scene: page.scene } : {}),
        area: 'entitlement_gate',
        element: 'dismiss',
        hook_id: 'artifact_upgrade',
        entry_id: entryId,
      },
      { studio: studioId },
    );
    dismissGameExportUpsell(lifetime);
  }

  return (
    <div
      className={['om-control-row', className].filter(Boolean).join(' ')}
      role="status"
      data-testid="first-export-upsell-bar"
      data-target-plan={targetTier}
      data-campaign={campaign ? 'year-end' : 'standard'}
      data-placement-id={resolvedPlacementId}
    >
      <div className="om-label">
        <strong>{t(copy.title)}</strong>
        {campaign && <span aria-hidden="true">{t('-60%')}</span>}
      </div>
      <div className="om-control-row">
        <Button
          type="button"
          size="sm"
          variant="primary"
          onClick={() => {
            const page = getV2ActivePageContext();
            trackV2ElementClicked(
              {
                page: page?.page ?? 'studio',
                ...(page?.scene ? { scene: page.scene } : {}),
                area: 'entitlement_gate',
                element: 'upgrade',
                nav_target: 'pricing',
                hook_id: 'artifact_upgrade',
                entry_id: entryId,
              },
              { studio: studioId },
            );
            openBalanceGate({
              reason: 'plan_not_included',
              requiredPlan: targetTier,
              hookId: 'export_done_upsell',
              studioId,
              entryId,
              placementId: resolvedPlacementId,
            });
          }}
        >
          <RemixIcon name={campaign ? 'flashlight-fill' : 'flashlight-line'} size={13} />
          {t(copy.cta)}
        </Button>
        <IconButton
          type="button"
          size="sm"
          variant="plain"
          aria-label={t('Dismiss')}
          icon={<RemixIcon name="close-line" size={14} />}
          onClick={handleDismiss}
        />
      </div>
    </div>
  );
}
