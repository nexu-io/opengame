import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { getGameHost } from '../binding.ts';
import { planMediaEntitlement } from '../../../../../shared/account-plan.ts';
import { gameAccount } from '../account/index.ts';
import { useAccountSummary } from '../account/runtime.ts';
import { getV2ActivePageContext, trackV2ElementClicked, trackV2ElementViewed } from '../tracking/trackingV2.ts';
import { newCampaignEntryId } from './campaignAttribution.ts';
import { openBalanceGate } from './gates.ts';
import { RiCloseLine, RiSparklingLine } from 'open-design-ui/icons';

// Dismissal survives panel remounts without retaining a user identifier or writing browser storage.
const dismissed = new WeakSet<AbortSignal>();

export function isFirstExportUpsellVisible(
  account?: { state?: string; billingUnavailable?: boolean; plan?: string } | null,
): boolean {
  if (!account || account.state !== 'signed-in' || account.billingUnavailable) return false;
  if (planMediaEntitlement(account.plan) !== 'not-included') return false;
  return !dismissed.has(gameAccount().lifetime());
}

export function FirstExportUpsellBar({
  studioId,
  className,
}: {
  studioId: 'motion' | 'game' | 'design' | 'super_agent' | 'ads' | 'tv';
  pageName?: string;
  className?: string;
  suppressCollabInvite?: boolean;
}) {
  const { t } = getGameHost().i18n.useI18n();
  const { account } = useAccountSummary();
  const store = gameAccount();
  const [entryId] = useState(newCampaignEntryId);
  const lifetime = store.lifetime();
  const [hidden, setHidden] = useState<AbortSignal>();
  const viewedRef = useRef(false);

  const eligible = !(
    hidden === lifetime
    || dismissed.has(lifetime)
    || account?.state !== 'signed-in'
    || account.billingUnavailable
    || planMediaEntitlement(account.plan) !== 'not-included'
  );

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

  function dismiss() {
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
    dismissed.add(lifetime);
    setHidden(lifetime);
  }

  if (!eligible) return null;

  return (
    <div className={['om-control-row', className].filter(Boolean).join(' ')} role="status" data-testid="first-export-upsell-bar">
      <div className="om-label">
        <strong>{t('Upgrade to Plus to unlock AI game art, SFX & music')}</strong>
        <span className="om-muted">{t('Includes 20 concurrent tasks and hosted multimodal models.')}</span>
      </div>
      <div className="om-control-row">
        <Button type="button" size="xs" variant="primary" onClick={() => {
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
            reason: 'plan_not_included', hookId: 'export_done_upsell', studioId, entryId,
          });
        }}>
          <RiSparklingLine size={13} />
          {t('Upgrade to Plus')}
        </Button>
        <Button type="button" size="sm" variant="plain" aria-label={t('Dismiss')}
          onClick={dismiss}><RiCloseLine size={14} /></Button>
      </div>
    </div>
  );
}
