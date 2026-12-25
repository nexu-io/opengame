import type { Model } from '../../../../shared/gateway';
import { imageResolutionCapForPlan, type ResolutionTier } from '../../../../shared/image-resolution-cap';
import type { MonetizationModality } from '../../../../shared/product-identity';
import { normalizeStudio } from '../../../../tracking/v2/contract.ts';
import type { V2Page, V2PageScene } from '../../../../tracking/v2/enums.ts';
import {
  exceedsResolutionCap,
  imageResolutionCap,
  parseResolutionScore,
  type CloudAccountSummary,
} from '../AccountSettings';
import { currentReturnToPath } from '../authRecoveryStore';
import { newCampaignEntryId } from '../campaignAttribution';
import { openEntitlementModal } from '../entitlementModalBus';
import type { CreativePage } from '../exploreTracking';
import { openDesignImageModelTier } from '../imageMenuModels';
import { trackV2ElementClicked } from '../trackingV2';
import { saveUpgradeIntent } from '../upgradeIntent';
import { normalizePlanTier } from '../yearEndFlagships';
import { openBalanceGate, openResolutionGate } from './monetizationGateBus';

export type ResolutionLockInfo = {
  locked: true;
  requiredPlan: 'pro' | 'max';
  tierLabel: 'Pro' | 'Max';
  resolutionBucket: '2k' | '4k';
};

function sanitizePlacementSegment(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

export function buildStudioPlacementId(
  studioId: string | undefined,
  modality: MonetizationModality,
  slot: string,
): string {
  return [
    'cloud_web',
    'studio',
    sanitizePlacementSegment(studioId, 'unknown'),
    sanitizePlacementSegment(modality, 'all'),
    sanitizePlacementSegment(slot, 'upgrade'),
  ].join('__');
}

/**
 * Evaluates real OpenDesign image resolution locks from `shared/image-resolution-cap.ts`:
 * - Free/Go/Guest: 2K -> Pro, 4K -> Max
 * - Plus: 1K cap (2K for gpt-image-2); 2K -> Pro (when capped at 1K), 4K -> Max
 * - Pro: 2K cap; 4K -> Max
 * - Max/Ultra & non-OpenDesign BYOK models: unlocked
 */
export function getImageResolutionLock({
  model,
  value,
  account,
  providerPlan,
  isGuest = false,
  accountNotIncluded = false,
}: {
  model?: Pick<Model, 'provider' | 'modality' | 'modelId'>;
  value: string;
  account?: CloudAccountSummary | null;
  providerPlan?: string | null;
  isGuest?: boolean;
  accountNotIncluded?: boolean;
}): ResolutionLockInfo | null {
  if (!model || model.modality !== 'image') return null;
  if (model.provider !== 'account' && model.provider !== 'opendesign') return null;

  const score = parseResolutionScore(value);
  if (score === undefined || score <= 1) return null;

  let cap: ResolutionTier | undefined;
  if (isGuest) {
    cap = '1K';
  } else if (account?.state === 'signed-in') {
    if (account.billingUnavailable) return null;
    const accountTier = normalizePlanTier(account.plan);
    const providerTier = normalizePlanTier(providerPlan);
    const tier = accountTier ?? providerTier;
    if (accountNotIncluded || tier === 'free' || tier === 'go') {
      cap = '1K';
    } else if (accountTier) {
      cap = imageResolutionCap({ ...account, plan: accountTier }, model.modelId);
    } else {
      cap = imageResolutionCapForPlan(providerTier ?? providerPlan, model.modelId);
    }
  } else {
    const providerTier = normalizePlanTier(providerPlan);
    if (accountNotIncluded || providerTier === 'free' || providerTier === 'go') {
      cap = '1K';
    } else {
      cap = imageResolutionCapForPlan(providerTier ?? providerPlan, model.modelId);
    }
  }

  if (!exceedsResolutionCap(value, cap)) return null;
  if (score > 2) {
    return { locked: true, requiredPlan: 'max', tierLabel: 'Max', resolutionBucket: '4k' };
  }
  return { locked: true, requiredPlan: 'pro', tierLabel: 'Pro', resolutionBucket: '2k' };
}

export function handleLockedModelGateClick({
  lockedModel,
  entryId,
  isGuest,
  studioId,
  modality,
  pageName,
  v2Page,
  v2Scene,
  draftPreserved = false,
  onSaveDraft,
}: {
  lockedModel: Model;
  entryId?: string;
  isGuest: boolean;
  studioId: string;
  modality: 'image' | 'video' | 'audio';
  pageName: CreativePage;
  v2Page: V2Page;
  v2Scene?: V2PageScene;
  draftPreserved?: boolean;
  onSaveDraft?: () => void;
}): void {
  const resolvedEntryId = entryId ?? newCampaignEntryId();
  const placementId = buildStudioPlacementId(studioId, modality, 'model_picker_upgrade');
  trackV2ElementClicked(
    {
      page: v2Page,
      ...(v2Scene ? { scene: v2Scene } : {}),
      area: 'entitlement_gate',
      element: isGuest ? 'sign_in' : 'upgrade',
      hook_id: 'model_switcher_gate',
      entry_id: resolvedEntryId,
    },
    { studio: normalizeStudio(studioId) },
  );

  if (isGuest) {
    onSaveDraft?.();
    saveUpgradeIntent(
      { hookId: 'model_picker_upgrade', entryId: resolvedEntryId, studioId, modality, placementId },
      'upgrade_sign_in_retry',
    );
    openEntitlementModal({
      mode: 'guest',
      hookId: 'model_picker_upgrade',
      entryId: resolvedEntryId,
      preferPopup: true,
      draftPreserved,
      returnTo: currentReturnToPath(),
      attribution: { studioId, modality },
    }, { signInClickReported: true });
    return;
  }

  openBalanceGate({
    reason: 'plan_not_included',
    requiredPlan: openDesignImageModelTier(lockedModel) === 'pro' ? 'pro' : 'plus',
    pageName,
    studioId,
    modality,
    entryId: resolvedEntryId,
    hookId: 'model_picker_upgrade',
    placementId,
  });
}

export function handleLockedResolutionGateClick({
  lock,
  labelText,
  entryId,
  isGuest,
  studioId,
  modality,
  pageName,
  v2Page,
  v2Scene,
  draftPreserved = false,
  onSaveDraft,
}: {
  lock: ResolutionLockInfo;
  labelText: string;
  entryId?: string;
  isGuest: boolean;
  studioId: string;
  modality: 'image' | 'video' | 'audio';
  pageName: CreativePage;
  v2Page: V2Page;
  v2Scene?: V2PageScene;
  draftPreserved?: boolean;
  onSaveDraft?: () => void;
}): void {
  const resolvedEntryId = entryId ?? newCampaignEntryId();
  const placementId = buildStudioPlacementId(studioId, 'image', `res_lock_${lock.resolutionBucket}`);
  trackV2ElementClicked(
    {
      page: v2Page,
      ...(v2Scene ? { scene: v2Scene } : {}),
      area: 'entitlement_gate',
      element: isGuest ? 'sign_in' : 'upgrade',
      hook_id: 'plan_tier_gate',
      entry_id: resolvedEntryId,
      option_value: lock.resolutionBucket,
    },
    { studio: normalizeStudio(studioId) },
  );

  if (isGuest) {
    onSaveDraft?.();
    saveUpgradeIntent(
      { hookId: 'studio_res_gate', entryId: resolvedEntryId, studioId, modality: 'image', placementId },
      'upgrade_sign_in_retry',
    );
    openEntitlementModal({
      mode: 'guest',
      hookId: 'studio_res_gate',
      entryId: resolvedEntryId,
      preferPopup: true,
      draftPreserved,
      returnTo: currentReturnToPath(),
      attribution: { studioId, modality: 'image', gateReason: 'resolution_locked' },
    }, { signInClickReported: true });
    return;
  }

  openResolutionGate({
    resolutionLabel: labelText,
    requiredPlan: lock.requiredPlan,
    pageName,
    studioId,
    modality,
    entryId: resolvedEntryId,
    hookId: 'studio_res_gate',
    placementId,
  });
}
