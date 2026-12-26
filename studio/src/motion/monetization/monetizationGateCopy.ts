import type { MonetizationGateRequest } from './monetizationGateBus';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function isMarketingStudioGate(studioId?: string): boolean {
  return studioId === 'ads';
}

export function adsPlanDescription(t: Translate): string {
  return t('Upgrade to Plus to generate full-channel marketing posters, landing pages, and promo videos. Pro and Max include them too.');
}

export function adsBalanceDescription(t: Translate, options: { isPastDue?: boolean; topUpOnly?: boolean } = {}): string {
  if (options.isPastDue) {
    return t('Your OpenDesign billing needs attention before generating new marketing posters, landing pages, or promo videos.');
  }
  if (options.topUpOnly) {
    return t('Your available credits or weekly quota are depleted. Add credits to keep generating marketing posters, landing pages, and promo videos.');
  }
  return t('Your available credits or weekly quota are depleted. Add credits or upgrade to keep generating marketing posters, landing pages, and promo videos.');
}

export function gateHighResPerk(gate: Pick<MonetizationGateRequest, 'studioId'>, t: Translate): string {
  return isMarketingStudioGate(gate.studioId)
    ? t('Unlock 4K / 8K product posters & 1080p promo videos')
    : t('Unlock 4K / 8K game art, 3D models & 1080p trailers');
}

export function gateBundlePerk(gate: Pick<MonetizationGateRequest, 'studioId'>, campaign: boolean, t: Translate): string {
  if (isMarketingStudioGate(gate.studioId)) {
    return t('Marketing posters, landing pages & promo videos in one plan');
  }
  return campaign
    ? t('3D models, game art, trailers & SFX in one plan')
    : t('3D models, game sprites, SFX, and music bundled in one plan');
}

export function gateYearEndPromoCopy(gate: Pick<MonetizationGateRequest, 'studioId'>, isMax: boolean, t: Translate): string {
  if (isMax) return t('Year-End 60% off · Ultra from $200/mo');
  return isMarketingStudioGate(gate.studioId)
    ? t('Year-End 60% off · Unlimited marketing assets up to 365 days')
    : t('Year-End 60% off · Unlimited game assets up to 365 days');
}

export function teamNonOwnerGateNoticeCopy(workspaceName: string | null, isPastDue: boolean, t: Translate): string {
  if (workspaceName) {
    return isPastDue
      ? t('Only the owner of {workspace} can update workspace billing. Please contact your workspace owner to resolve this.', { workspace: workspaceName })
      : t('Only the owner of {workspace} can manage credits or upgrade the workspace plan. Please contact your workspace owner to continue.', { workspace: workspaceName });
  }
  return isPastDue
    ? t('Only your team workspace owner can update workspace billing. Please contact your workspace owner to resolve this.')
    : t('Only your team workspace owner can manage credits or upgrade the workspace plan. Please contact your workspace owner to continue.');
}
