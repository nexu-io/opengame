import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentPilotFailure } from '../../../shared/super-agent';
import { normalizeHookId } from '../../../tracking/v2/contract.ts';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary, type CloudAccountSummary } from '../motion/AccountSettings';
import { newCampaignEntryId } from '../motion/campaignAttribution';
import { openBalanceGate, resolveWorkspaceBillingNotice } from '../motion/monetization/monetizationGateBus';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../motion/pageTracking';
import { trackV2ElementClicked, trackV2ElementViewed } from '../motion/trackingV2';
import { useOptionalWorkspaceChrome } from '../motion/WorkspaceChromeContext';
import { useV2RouteContext } from '../router/V2RouteContext';
import { RiErrorWarningLine, RiFlashlightLine, RiInformationLine } from 'open-design-ui/icons';

export function PilotFailureCard({
  failure,
  message,
  studioId,
  onChooseModel,
  fallbackModelLabel,
  onSwitchToFallbackModel,
  disabled,
}: {
  failure: SuperAgentPilotFailure;
  message?: string;
  studioId?: 'game' | 'motion' | 'design' | 'super_agent';
  onChooseModel?: () => void;
  fallbackModelLabel?: string;
  onSwitchToFallbackModel?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const chrome = useOptionalWorkspaceChrome();
  const routeCtx = useV2RouteContext({ page: 'chat' });
  const resolvedStudio = studioId ?? (routeCtx.studio !== 'none' ? routeCtx.studio : 'super_agent');
  const topUp = failure.guidance === 'top_up';
  const chooseOnly = failure.guidance === 'choose_model';
  const { account } = useAccountSummary({ eager: false });
  const billingNotice = resolveWorkspaceBillingNotice(account as CloudAccountSummary | null);
  const isTeamMemberTopUp = topUp && billingNotice.isTeamNonOwner;
  const hookId = topUp ? 'failure_card_topup' : 'failure_card_tier_upgrade';
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  const reportedRef = useRef(false);

  useEffect(() => {
    if (chooseOnly || reportedRef.current || routeCtx.suppressed) return;
    reportedRef.current = true;
    reportEntitlementGateView('creative_studio', hookId, {
      studio_id: resolvedStudio,
      entry_id: entryId,
    });
    trackV2ElementViewed(
      {
        page: 'chat',
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: normalizeHookId(hookId),
        entry_id: entryId,
      },
      { studio: resolvedStudio },
    );
  }, [chooseOnly, hookId, entryId, resolvedStudio, routeCtx.suppressed]);

  const title = isTeamMemberTopUp
    ? t('Workspace credits depleted')
    : topUp
      ? t('Top up OpenDesign balance')
      : chooseOnly
        ? t('Selected model unavailable')
        : t('Upgrade plan for this model');
  const hasQuickSwitch = !topUp && Boolean(fallbackModelLabel && onSwitchToFallbackModel);
  const handleQuickSwitch = () => {
    if (!onSwitchToFallbackModel) return;
    trackV2ElementClicked(
      {
        page: 'chat',
        area: 'chat_action_card',
        element: 'retry_task',
      },
      { studio: resolvedStudio },
    );
    onSwitchToFallbackModel();
  };
  const primaryAction = topUp
    ? () => {
        const clickedId = entryId;
        reportEntitlementGateClick('creative_studio', 'open_pricing', 'failure_card_topup', {
          studio_id: resolvedStudio,
          entry_id: clickedId,
        });
        trackV2ElementClicked(
          {
            page: 'chat',
            area: 'entitlement_gate',
            element: 'recharge',
            hook_id: normalizeHookId('failure_card_topup'),
            entry_id: clickedId,
          },
          { studio: resolvedStudio },
        );
        openBalanceGate({
          reason: 'insufficient_balance',
          pageName: 'creative_studio',
          studioId: resolvedStudio,
          entryId: clickedId,
          hookId: 'failure_card_topup',
        });
        setEntryId(newCampaignEntryId());
      }
    : hasQuickSwitch
      ? handleQuickSwitch
      : onChooseModel;
  return (
    <div
      className="om-sa-action-card om-sa-action-card-structured"
      data-kind={topUp ? 'top_up' : chooseOnly ? 'choose_model' : 'upgrade_tier'}
      data-role-notice={isTeamMemberTopUp ? 'team-member' : undefined}
      role="group"
      aria-label={title}
    >
      <div className="om-sa-action-card-head">
        <div className="om-sa-action-card-title">
          <span className="om-sa-action-card-icon" aria-hidden="true">
            {topUp || chooseOnly ? <RiErrorWarningLine size={15} /> : <RiFlashlightLine size={15} />}
          </span>
          <strong>{title}</strong>
        </div>
      </div>
      {(message || isTeamMemberTopUp) && (
        <div className="om-sa-action-card-body om-sa-action-card-copy">
          {message && <p>{t(message)}</p>}
          {isTeamMemberTopUp && (
            <div className="om-mg-status" data-tone="warn" role="status" data-testid="pilot-failure-contact-owner">
              <RiInformationLine size={14} />
              <span>
                {billingNotice.workspaceName
                  ? t('Only the owner of "{workspace}" can top up credits or update billing.', { workspace: billingNotice.workspaceName })
                  : t('Only the workspace owner can top up credits or update billing.')}
              </span>
            </div>
          )}
        </div>
      )}
      <div className="om-sa-action-card-foot">
        <div className="om-sa-action-card-actions">
          {!isTeamMemberTopUp && !chooseOnly && chrome?.openSubscriptionSettings && (
            <Button variant="plain" type="button" className="om-sa-action-card-ghost om-sa-action-card-btn" onClick={chrome.openSubscriptionSettings}>
              {topUp ? t('Subscription & usage') : t('Upgrade plan')}
            </Button>
          )}
          {hasQuickSwitch && onChooseModel && (
            <Button variant="plain" type="button" className="om-sa-action-card-ghost om-sa-action-card-btn" disabled={disabled} onClick={onChooseModel}>
              {t('Choose model')}
            </Button>
          )}
          {isTeamMemberTopUp ? (
            <Button
              variant="plain"
              type="button"
              className="om-sa-action-card-ghost om-sa-action-card-btn"
              data-testid="pilot-failure-check-balance"
              onClick={primaryAction}
            >
              {t('Check balance')}
            </Button>
          ) : primaryAction && (
            <Button
              variant="plain"
              type="button"
              className="om-sa-deliverable-btn om-sa-action-card-btn"
              data-primary
              disabled={!topUp && disabled}
              onClick={primaryAction}
            >
              {topUp
                ? t('Top up credits')
                : hasQuickSwitch
                  ? t('Switch to {model} & retry', { model: fallbackModelLabel! })
                  : t('Choose model')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
