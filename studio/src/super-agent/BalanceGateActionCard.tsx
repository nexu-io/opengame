import type { MouseEvent } from 'react';
import { Button } from 'open-design-ui/button';
import { isEntitlementHookId } from '../../../shared/entitlement-hooks';
import type { AccountSummary } from '../../../shared/provider-directory';
import { classifyBalanceGateAudience, nextHigherPlanForSubscriber } from '../../../shared/plan-audience';
import { normalizeHookId } from '../../../tracking/v2/contract.ts';
import type { EntitlementHookId } from '../../../tracking/events.ts';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { formatBalance, quotaShare } from '../motion/BalanceEntry';
import { campaignPricingUrl, campaignRechargeUrl, useBlackFridayActive } from '../motion/campaignAttribution';
import { markExternalCheckoutPending, useCloudWebMode } from '../motion/entitlementModalBus';
import { openBalanceGate } from '../motion/monetization/monetizationGateBus';
import { reportEntitlementGateClick } from '../motion/pageTracking';
import { trackV2ElementClicked } from '../motion/trackingV2';
import { isUltraPlanTier } from '../motion/yearEndFlagships';
import { yearEndFields } from '../motion/yearEndTracking';
import './balanceGateActionCard.css';

export type ResolvedGateStudio = 'game' | 'motion' | 'design' | 'super_agent';

export interface BalanceGateActionCardProps {
  descriptionId: string;
  hookId: EntitlementHookId;
  entryId: string;
  resolvedStudio: ResolvedGateStudio;
  account: AccountSummary | null | undefined;
  onRotateEntryId: () => void;
  onRecovered?: () => void | Promise<unknown>;
}

/**
 * Unified SuperAgent balance/quota gate card (E07), matched 1:1 to Atlas Section 12:
 * bank-card-line icon, "Credits required to continue", standard single-sentence copy,
 * Current balance KV row, Year-End promo strip, and [More plans] + [Top up credits] CTAs
 * with real studio attribution and button-level `od_placement_id`s.
 */
export function BalanceGateActionCard({
  descriptionId,
  hookId,
  entryId,
  resolvedStudio,
  account,
  onRotateEntryId,
  onRecovered,
}: BalanceGateActionCardProps) {
  const { locale, t } = useI18n();
  const cloud = useCloudWebMode();
  const campaign = useBlackFridayActive();

  const signedInPlan = account?.state === 'signed-in' && !account.billingUnavailable
    ? account.plan?.trim().toLowerCase()
    : undefined;
  const audience = classifyBalanceGateAudience(signedInPlan);
  const isPaid = audience === 'paid';
  const recommendedPlan: 'plus' | 'pro' | 'max' | undefined = isPaid ? nextHigherPlanForSubscriber(signedInPlan) : 'plus';
  const billingCycle = isPaid ? undefined : 'monthly' as const;
  const showCampaignPromo = campaign && !isUltraPlanTier(signedInPlan);

  const balanceText = account?.state === 'signed-in' && account.balance != null
    ? formatBalance(account.balance)
    : null;
  const quotaPercent = account?.state === 'signed-in'
    ? quotaShare(account.quota)
    : null;

  const title = t('Credits required to continue');
  const description = t(
    'Your available balance is too low to continue calling multimodal tools. It will resume automatically after top-up.',
  );

  const v2HookId = normalizeHookId(hookId) ?? 'insufficient_balance_gate';
  const checkoutPendingHookId = isEntitlementHookId(hookId) ? hookId : 'failure_card_topup';

  const morePlansPlacementId = `cloud_web__balance_gate__${resolvedStudio}__all__e07_more_plans`;
  const topUpPlacementId = `cloud_web__balance_gate__${resolvedStudio}__all__e07_topup`;

  const morePlansHref = campaignPricingUrl(locale, 'balance_gate', entryId, {
    hookId,
    studioId: resolvedStudio,
    modality: 'all',
    placementId: morePlansPlacementId,
    ...(recommendedPlan ? { recommendedPlan } : {}),
    ...(billingCycle ? { billingCycle } : {}),
  });
  const topUpHref = campaignRechargeUrl('balance_gate', entryId, {
    hookId,
    studioId: resolvedStudio,
    modality: 'all',
    placementId: topUpPlacementId,
  });

  function reportClick(
    element: 'upgrade' | 'recharge',
    optionValue: 'more_plans' | 'topup',
    clickedId: string,
    target?: { tier?: 'plus' | 'pro' | 'max' | 'ultra'; interval?: 'month' | 'year' },
  ) {
    const yeFields = yearEndFields('ye_12', {
      account: signedInPlan ? { state: 'signed-in', plan: signedInPlan } : undefined,
      campaign,
      ...(target?.tier ? { targetTier: target.tier } : {}),
      ...(target?.interval ? { targetInterval: target.interval } : {}),
    });
    reportEntitlementGateClick('creative_studio', 'open_pricing', hookId, {
      studio_id: resolvedStudio,
      entry_id: clickedId,
      ...yeFields,
    });
    trackV2ElementClicked(
      {
        page: 'chat',
        area: 'entitlement_gate',
        element,
        option_value: optionValue,
        hook_id: v2HookId,
        entry_id: clickedId,
      },
      { studio: resolvedStudio },
    );
  }

  const plansTarget = recommendedPlan
    ? { tier: recommendedPlan, ...(billingCycle ? { interval: 'month' as const } : {}) }
    : undefined;

  function handleMorePlansAnchor(event: MouseEvent<HTMLAnchorElement>) {
    const clickedId = entryId;
    event.currentTarget.href = campaignPricingUrl(locale, 'balance_gate', clickedId, {
      hookId,
      studioId: resolvedStudio,
      modality: 'all',
      placementId: morePlansPlacementId,
      ...(recommendedPlan ? { recommendedPlan } : {}),
      ...(billingCycle ? { billingCycle } : {}),
      persistAuthContext: true,
    });
    reportClick('upgrade', 'more_plans', clickedId, plansTarget);
    markExternalCheckoutPending(checkoutPendingHookId, clickedId, { studioId: resolvedStudio, userPlan: signedInPlan });
    onRotateEntryId();
  }

  function handleMorePlansButton() {
    const clickedId = entryId;
    reportClick('upgrade', 'more_plans', clickedId, plansTarget);
    openBalanceGate({
      reason: 'plan_not_included',
      ...(recommendedPlan ? { recommendedPlan } : {}),
      ...(billingCycle ? { billingCycle } : {}),
      pageName: 'creative_studio',
      studioId: resolvedStudio,
      entryId: clickedId,
      hookId,
      ...(onRecovered ? { onRecovered } : {}),
    });
    onRotateEntryId();
  }

  function handleTopUpAnchor(event: MouseEvent<HTMLAnchorElement>) {
    const clickedId = entryId;
    event.currentTarget.href = campaignRechargeUrl('balance_gate', clickedId, {
      hookId,
      studioId: resolvedStudio,
      modality: 'all',
      placementId: topUpPlacementId,
      persistAuthContext: true,
    });
    reportClick('recharge', 'topup', clickedId);
    markExternalCheckoutPending(checkoutPendingHookId, clickedId, { studioId: resolvedStudio, userPlan: signedInPlan });
    onRotateEntryId();
  }

  function handleTopUpButton() {
    const clickedId = entryId;
    reportClick('recharge', 'topup', clickedId);
    openBalanceGate({
      reason: 'insufficient_balance',
      mediaFailure: true,
      pageName: 'creative_studio',
      studioId: resolvedStudio,
      entryId: clickedId,
      hookId,
      ...(onRecovered ? { onRecovered } : {}),
    });
    onRotateEntryId();
  }

  const hasMetrics = Boolean(balanceText || quotaPercent !== null);

  return (
    <div
      className="om-sa-action-card om-sa-action-card-structured"
      data-kind="top_up"
      data-paid="true"
      data-audience={audience}
      data-studio={resolvedStudio}
      role="group"
      aria-label={title}
    >
      <div className="om-sa-action-card-head">
        <div className="om-sa-action-card-title">
          <span className="om-sa-action-card-icon" aria-hidden="true">
            <RemixIcon name="bank-card-line" size={15} />
          </span>
          <strong>{title}</strong>
        </div>
        <span className="om-sa-action-card-tag" data-tone="warn">
          {t('Credits required')}
        </span>
      </div>

      <div className="om-sa-action-card-body om-sa-action-card-copy">
        <p id={descriptionId}>{description}</p>
        {hasMetrics && (
          <div className="om-sa-action-card-kv-list">
            {balanceText && (
              <div className="om-sa-action-card-kv">
                <span>{t('Current balance')}</span>
                <strong data-tone="warn">{balanceText}</strong>
              </div>
            )}
            {quotaPercent !== null && (
              <div className="om-sa-action-card-kv">
                <span>{t('Weekly quota')}</span>
                <strong>{`${Math.round(quotaPercent * 100)}%`}</strong>
              </div>
            )}
          </div>
        )}
        {showCampaignPromo && (
          <div className="om-sa-action-card-promo">
            <span className="om-sa-action-card-promo-copy">
              <RemixIcon name="flashlight-fill" size={12} />
              <span>{t('Year-End 60% off · Unlimited game assets up to 365 days')}</span>
            </span>
            <span className="om-sa-action-card-promo-badge" lang="en">-60%</span>
          </div>
        )}
      </div>

      <div className="om-sa-action-card-foot">
        <div className="om-sa-action-card-actions">
          {cloud ? (
            <a
              className="om-sa-action-card-ghost om-sa-action-card-btn"
              href={morePlansHref}
              target="_blank"
              rel="noopener noreferrer"
              data-cta="more_plans"
              onClick={handleMorePlansAnchor}
              onAuxClick={event => { if (event.button === 1) handleMorePlansAnchor(event); }}
            >
              {t('More plans')}
            </a>
          ) : (
            <Button
              variant="plain"
              type="button"
              className="om-sa-action-card-ghost om-sa-action-card-btn"
              data-cta="more_plans"
              onClick={handleMorePlansButton}
            >
              {t('More plans')}
            </Button>
          )}
          {cloud ? (
            <a
              className="om-sa-deliverable-btn om-sa-action-card-btn"
              data-primary
              data-cta="top_up_credits"
              aria-describedby={descriptionId}
              href={topUpHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleTopUpAnchor}
              onAuxClick={event => { if (event.button === 1) handleTopUpAnchor(event); }}
            >
              <span>{t('Top up credits')}</span>
            </a>
          ) : (
            <Button
              variant="plain"
              type="button"
              className="om-sa-deliverable-btn om-sa-action-card-btn"
              data-primary
              data-cta="top_up_credits"
              aria-describedby={descriptionId}
              onClick={handleTopUpButton}
            >
              <span>{t('Top up credits')}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
