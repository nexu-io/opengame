import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/I18n';
import { mapCreativePageToV2Page } from '../../router/routeRegistry';
import { useAccountSummary } from '../AccountSettings';
import type { CreativePage } from '../exploreTracking';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch } from '../swrCache';
import { HighArpuInlineBar } from './HighArpuInlineBar';
import {
  annualNudgePlacementId,
  claimAnnualNudgeSlot,
  deliverableAnnualStudioId,
  dismissAnnualNudge,
  isAnnualNudgeBlocked,
  resolveAccountStorageKey,
  resolveMonthlyToAnnualPlan,
  subscribeAnnualNudgeChange,
} from './highArpuUpsell';

export interface MonthlyToAnnualNudgeBarProps {
  artifactId: string;
  artifactKind: string;
  pageName?: CreativePage;
}

/**
 * E25: Lightweight, non-blocking "Switch to Annual" inline nudge mounted at the bottom of
 * Super Agent deliverable cards exclusively for signed-in monthly paid subscribers (Go/Plus/Pro/Max/Ultra).
 * Strictly mutually exclusive with Free/Go first-export upsells, capped at once per 7 days per account,
 * and silenced for 7 days on dismiss via `safeLocalStorage()`.
 */
export function MonthlyToAnnualNudgeBar({
  artifactId,
  artifactKind,
  pageName = 'creative_studio',
}: MonthlyToAnnualNudgeBarProps) {
  const { t } = useI18n();
  const { account } = useAccountSummary({ eager: false });
  const currentPlan = resolveMonthlyToAnnualPlan(account);
  const accountKey = resolveAccountStorageKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const studio = deliverableAnnualStudioId(artifactKind);
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    if (!currentPlan) {
      setAllowed(false);
      return;
    }
    const syncAllowed = () => {
      if (isAnnualNudgeBlocked(accountKey, artifactId)) {
        setAllowed(false);
        return;
      }
      setAllowed(claimAnnualNudgeSlot(accountKey, artifactId));
    };
    syncAllowed();
    return subscribeAnnualNudgeChange(() => {
      setAllowed(!isAnnualNudgeBlocked(accountKey, artifactId));
    });
  }, [currentPlan, accountKey, artifactId]);

  if (!currentPlan || !allowed) return null;

  return (
    <HighArpuInlineBar
      testId="e25-monthly-to-annual-bar"
      surface="deliverable"
      ariaLabel={t('Switch to annual billing offer')}
      copy={t('Switch to Annual · Up to 60% off, prorated credit for remaining time')}
      ctaLabel={t('Switch to Annual')}
      account={account}
      accountKey={accountKey}
      pageName={pageName}
      v2Page={mapCreativePageToV2Page(pageName)}
      v2Area="entitlement_gate"
      v2ViewElement="gate"
      v2HookId="artifact_upgrade"
      v2Studio={studio}
      studioId={studio}
      v1HookId="export_done_upsell"
      v1IncludeStudio
      viewKey={`e25_monthly_to_annual:${studio}:${currentPlan}`}
      placementId={annualNudgePlacementId(studio)}
      recommendedPlan={currentPlan}
      billingInterval="yearly"
      dataAttributes={{ 'data-plan': currentPlan }}
      onDismiss={() => {
        if (isCurrentPrivateStorageEpoch(storageEpoch)) {
          dismissAnnualNudge(accountKey);
        } else {
          setAllowed(false);
        }
      }}
    />
  );
}
