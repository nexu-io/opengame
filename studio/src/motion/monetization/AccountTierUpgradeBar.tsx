import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/I18n';
import type { CloudAccountSummary } from '../cloudAccountTypes';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch } from '../swrCache';
import { HighArpuInlineBar } from './HighArpuInlineBar';
import {
  accountTierUpgradePlacementId,
  dismissAccountTierUpgrade,
  isAccountTierUpgradeDismissed,
  resolveAccountStorageKey,
  resolveTierUpgradeOffer,
  subscribeAccountTierUpgradeChange,
} from './highArpuUpsell';

export interface AccountTierUpgradeBarProps {
  account: CloudAccountSummary | null;
}

/**
 * E26 (Placement A): Restrained, dismissible tier-upgrade inline bar placed beneath the plan & balance
 * cards on `/settings/subscription` (`/account` balance view) for signed-in Plus / Pro / Max subscribers.
 * Recommends the exact next tier (Plus -> Pro, Pro -> Max, Max -> Ultra) without obstructing Manage subscription
 * or balance values. Free / Go / Ultra and signed-out accounts stay untouched.
 */
export function AccountTierUpgradeBar({ account }: AccountTierUpgradeBarProps) {
  const { t } = useI18n();
  const offer = resolveTierUpgradeOffer(account);
  const accountKey = resolveAccountStorageKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const targetPlan = offer?.targetPlan;

  const [dismissed, setDismissed] = useState(() => (
    targetPlan ? isAccountTierUpgradeDismissed(accountKey, targetPlan) : false
  ));

  useEffect(() => {
    if (!targetPlan) {
      setDismissed(false);
      return;
    }
    const sync = () => setDismissed(isAccountTierUpgradeDismissed(accountKey, targetPlan));
    sync();
    return subscribeAccountTierUpgradeChange(sync);
  }, [accountKey, targetPlan]);

  if (!offer || dismissed) return null;

  return (
    <HighArpuInlineBar
      testId="e26-account-tier-upgrade-bar"
      surface="account"
      ariaLabel={t('Recommended plan upgrade')}
      copy={t(offer.accountTitleKey)}
      ctaLabel={t(offer.accountCtaKey)}
      showCampaignDiscountBadge
      account={account}
      accountKey={accountKey}
      pageName="settings"
      v2Page="account"
      v2Area="account"
      v2ViewElement="upgrade"
      v2HookId="workspace_upgrade"
      v2Studio="none"
      studioId="account"
      v1HookId="settings_subscription"
      viewKey={`e26_account_tier_upgrade:${offer.targetPlan}`}
      placementId={accountTierUpgradePlacementId(offer.targetPlan)}
      recommendedPlan={offer.targetPlan}
      billingInterval="yearly"
      dataAttributes={{
        'data-current-plan': offer.currentPlan,
        'data-target-plan': offer.targetPlan,
      }}
      onDismiss={() => {
        if (isCurrentPrivateStorageEpoch(storageEpoch)) {
          dismissAccountTierUpgrade(accountKey, offer.targetPlan);
        } else {
          setDismissed(true);
        }
      }}
    />
  );
}
