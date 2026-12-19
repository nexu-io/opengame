import { planMediaEntitlement } from '../../../../shared/account-plan';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type { Translate } from '../../i18n/I18n';
import { quotaShare } from '../BalanceEntry';
import { evaluateEntitlementRefresh, readAccountPlan } from '../entitlementAttribution';
import type { MonetizationGateKind, MonetizationGateRequest } from './monetizationGateBus';

export function parseBalanceNumber(balance: string | null | undefined): number | null {
  if (typeof balance !== 'string' || balance.trim() === '') return null;
  const num = Number(balance);
  return Number.isFinite(num) ? num : null;
}

export function hasEntitlementImproved(
  gateKind: MonetizationGateKind,
  prevPlan: string | undefined,
  prevBalance: number | null,
  prevQuota: number | null,
  updated: AccountSummary | null | undefined,
  options?: { reason?: MonetizationGateRequest['reason']; requiredPlan?: MonetizationGateRequest['requiredPlan'] },
): boolean {
  if (!updated || updated.state !== 'signed-in' || updated.billingUnavailable) return false;
  const { planChanged } = evaluateEntitlementRefresh(prevPlan, updated);
  const nextPlan = readAccountPlan(updated);
  const effectiveKind: MonetizationGateKind =
    gateKind === 'balance' && options?.reason === 'plan_not_included' ? 'plan' : gateKind;
  switch (effectiveKind) {
    case 'plan':
      if (options?.requiredPlan === 'max') {
        return planChanged && !['free', 'go', 'plus', 'pro'].includes(nextPlan ?? '');
      }
      if (options?.requiredPlan === 'pro') {
        return planChanged && !['free', 'go', 'plus'].includes(nextPlan ?? '');
      }
      return planChanged && planMediaEntitlement(nextPlan) !== 'not-included';
    case 'resolution':
      if (options?.requiredPlan === 'max') {
        return planChanged && !['free', 'go', 'plus', 'pro'].includes(nextPlan ?? '');
      }
      return planChanged && !['free', 'go', 'plus'].includes(nextPlan ?? '');
    case 'concurrency':
      return planChanged;
    case 'balance': {
      if (planChanged) return true;
      const nextBalance = parseBalanceNumber(updated.balance);
      if (prevBalance !== null && nextBalance !== null && nextBalance > prevBalance) return true;
      const nextQuota = quotaShare(updated.quota);
      return prevQuota !== null && nextQuota !== null && nextQuota > prevQuota;
    }
  }
}

export type GatePresentation = {
  tone: 'accent' | 'warning' | 'danger';
  icon: 'sparkling-line' | 'lock-line' | 'flashlight-line' | 'image-line' | 'stack-line';
  badge: string;
  title: string;
  description: string;
  perksTitle: string;
  ctaLabel: string;
};

export function describeGatePresentation(
  gate: MonetizationGateRequest,
  t: Translate,
  creditsBadgeLabel: string,
): GatePresentation {
  switch (gate.kind) {
    case 'plan':
      if (gate.requiredPlan === 'max') {
        return {
          tone: 'accent',
          icon: 'sparkling-line',
          badge: t('Max or above'),
          title: t('Upgrade to Max'),
          description: t('Upgrade to Max to unlock 4K high-resolution image generation and higher plan limits.'),
          perksTitle: t('Included with OpenDesign Max & above'),
          ctaLabel: t('Upgrade plan'),
        };
      }
      if (gate.requiredPlan === 'pro') {
        return {
          tone: 'accent',
          icon: 'sparkling-line',
          badge: t('Pro or above'),
          title: t('Upgrade to Pro'),
          description: t('Upgrade to Pro to unlock flagship image models like Seedream 5.5, higher resolutions, and larger quotas. Max and Ultra include them too.'),
          perksTitle: t('Included with OpenDesign Pro & above'),
          ctaLabel: t('Upgrade plan'),
        };
      }
      return {
        tone: 'accent',
        icon: 'sparkling-line',
        badge: t('Plus and above'),
        title: t('Upgrade to Plus'),
        description: t('Upgrade to Plus to generate 3D assets, game art, SFX, music, and video. Pro and Max include them too.'),
        perksTitle: t('Included with OpenDesign Plus & above'),
        ctaLabel: t('Upgrade plan'),
      };
    case 'balance': {
      const isPastDue = gate.reason === 'billing_past_due';
      return {
        tone: isPastDue ? 'danger' : 'warning',
        icon: isPastDue ? 'lock-line' : 'flashlight-line',
        badge: creditsBadgeLabel,
        title: isPastDue ? t('Billing needs attention') : t('Credits required to continue'),
        description: isPastDue
          ? t('Your OpenDesign billing needs attention before generating new 3D assets, SFX, or game builds.')
          : t('Your available credits or weekly quota are depleted. Add credits or upgrade to keep generating 3D models, game art, SFX, and builds.'),
        perksTitle: t('Included with OpenDesign Plus & above'),
        ctaLabel: t('Top up or upgrade'),
      };
    }
    case 'resolution': {
      const resLabel = gate.resolutionLabel?.toUpperCase() || '2K / 4K';
      const needsMax = gate.requiredPlan === 'max';
      return {
        tone: 'accent',
        icon: 'image-line',
        badge: t('High Resolution'),
        title: t('Upgrade to unlock {resolution} output', { resolution: resLabel }),
        description: needsMax
          ? t('{resolution} high-resolution image generation requires OpenDesign Max or above. Your current resolution stays selected until you upgrade.', { resolution: resLabel })
          : t('{resolution} high-resolution image and video generation requires OpenDesign Pro or above. Your current resolution stays selected until you upgrade.', { resolution: resLabel }),
        perksTitle: needsMax ? t('Included with OpenDesign Max & above') : t('Included with OpenDesign Pro & above'),
        ctaLabel: t('Upgrade plan'),
      };
    }
    case 'concurrency':
      return {
        tone: 'warning',
        icon: 'stack-line',
        badge: t('Parallel Builds'),
        title: t('Concurrency limit reached'),
        description: gate.activeCount != null && gate.limitCount != null
          ? t('You have {active} of {limit} concurrent tasks running. Wait for a task to finish or upgrade for higher concurrency.', {
              active: gate.activeCount,
              limit: gate.limitCount,
            })
          : t('Your current plan reached its concurrent task limit. Wait a moment or upgrade for more parallel builds.'),
        perksTitle: t('Included with OpenDesign Plus & above'),
        ctaLabel: t('Upgrade plan'),
      };
  }
}

export function buildGatePerks(
  options: {
    showPerks: boolean;
    isResolution: boolean;
    isBalance: boolean;
    isMax: boolean;
    isPro: boolean;
    isGoOrPlus: boolean;
    campaign: boolean;
  },
  t: Translate,
): { perks: string[]; perksTitle: string } {
  const { showPerks, isResolution, isBalance, isMax, isPro, isGoOrPlus, campaign } = options;
  const perks = !showPerks
    ? []
    : isResolution
      ? campaign
        ? [
            t('Nano Banana 3 up to 4K / 8K & Magi-2 1080p unlimited'),
            t('10 flagships unlimited up to 365 days across studios'),
            t('Annual Pro, Max & Ultra up to 60% off'),
          ]
        : [
            t('Unlock 4K / 8K game art, 3D models & 1080p trailers'),
            t('Higher weekly quota and parallel builds with zero API key setup'),
          ]
      : isMax
        ? [
            t('8K output & up to 100 parallel builds on priority queue'),
            t('Up to $8,000/mo quota pool & 365-day unlimited game assets'),
            campaign
              ? t('Go Ultra 60% off · from $200/mo')
              : t('Highest priority cloud builds with zero API key setup'),
          ]
        : isPro
          ? [
              t('8K output, higher monthly quota pool & more parallel builds'),
              t('10 flagships unlimited up to 365 days across studios'),
              campaign
                ? t('Annual Max & Ultra up to 60% off')
                : t('Priority cloud queue with zero API key setup'),
            ]
          : isGoOrPlus
            ? [
                isBalance
                  ? t('10 flagships 0-credit unlimited up to 365 days')
                  : t('Higher parallel builds & priority queue (up to 100 on Ultra)'),
                t('Unlock 4K / 8K game art, 3D models & 1080p trailers'),
                campaign
                  ? t('Annual Pro, Max & Ultra up to 60% off')
                  : t('Higher weekly quota and parallel builds with zero API key setup'),
              ]
            : campaign
              ? isBalance
                ? [
                    t('10 flagships 0-credit unlimited up to 365 days'),
                    t('3D models, game art, trailers & SFX in one plan'),
                    t('Go from $7/mo · Pro, Max & Ultra up to 60% off'),
                  ]
                : [
                    t('Higher parallel builds & priority queue (up to 100 on Ultra)'),
                    t('10 flagships unlimited up to 365 days across studios'),
                    t('Annual Pro, Max & Ultra up to 60% off'),
                  ]
              : [
                  t('3D models, game sprites, SFX, and music bundled in one plan'),
                  t('Higher weekly quota and parallel builds with zero API key setup'),
                  t('Unlisted game links and faster cloud publishing'),
                ];

  const perksTitle = isResolution
    ? campaign
      ? t('Year-End · Unlock with Pro, Max or Ultra')
      : t('Included with OpenDesign Pro & above')
    : isMax
      ? campaign
        ? t('Year-End · Upgrade to Ultra')
        : t('Included with OpenDesign Ultra')
      : isPro
        ? campaign
          ? t('Year-End · Upgrade to Max or Ultra')
          : t('Included with OpenDesign Max & above')
        : isGoOrPlus
          ? campaign
            ? t('Year-End · Upgrade to Pro, Max or Ultra')
            : t('Included with OpenDesign Pro & above')
          : campaign
            ? t('Year-End · Included with Go & above')
            : t('Included with OpenDesign Plus & above');

  return { perks, perksTitle };
}
