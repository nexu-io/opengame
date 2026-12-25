import { useState, useEffect } from 'react';
import type { Model } from '../../../shared/gateway';
import type { useCreationModels } from './useCreationModels';
import type { useAccountSummary } from './AccountSettings';
import type { useI18n } from '../i18n/I18n';
import { markExternalCheckoutPending } from './entitlementModalBus';
import { campaignPricingUrl, studioFreeGateSource } from './campaignAttribution';
import { openExternalUrl } from '../utils/platformHost';
import * as tracking from './pageTracking';
import { send } from './reporting';
import { signupUsageState, signupGrantImageModel, signupGrantSupportsImage, signupImageParameters, SIGNUP_GRANT_LOW_BALANCE_USD } from '../../../shared/signup-grant';

type ComposerGrantOptions = Pick<ReturnType<typeof useCreationModels>, 'grant' | 'activeGrant'> & {
  account: ReturnType<typeof useAccountSummary>['account'];
  model?: Model;
  referenceCount: number;
  available: readonly Model[];
  locale: ReturnType<typeof useI18n>['locale'];
  trackingPage: 'creative_studio' | 'assets';
  effectiveStudioId: string;
  onError: (message: string) => void;
};

export function useComposerGrant({
  grant, activeGrant, account, model, referenceCount, available, locale, trackingPage, effectiveStudioId, onError,
}: ComposerGrantOptions) {
  const eligibleGrantModel = (model?: Model) => model?.provider === 'opendesign' && model.source === 'live'
    ? signupGrantImageModel(activeGrant, model.modelId) : undefined;
  const currentGrantModel = eligibleGrantModel(model);
  const grantLimit = currentGrantModel?.imageToImage
    ? signupGrantSupportsImage(currentGrantModel, 1) ? 1 : 0
    : Infinity;
  const hasGrantModel = available.some(model => Boolean(eligibleGrantModel(model)));
  const imageGrantState = grant && signupUsageState(grant);
  // Ineligible workspaces have an empty grant catalog. Only a runnable model
  // can replace the upgrade action, even when the API wallet has funds.
  const exhaustedGrant = Boolean(grant?.enabled
    && (imageGrantState === 'exhausted' || imageGrantState === 'expired' || imageGrantState === 'none')
    && account?.plan?.trim().toLowerCase() === 'free' && available.length === 0);
  const [grantWarningEntryId] = useState(tracking.newTrackingId);
  const [grantExhaustedEntryId] = useState(tracking.newTrackingId);
  const openGrantPricing = (reason: 'insufficient_credits' | 'quota_exhausted' | 'plan_locked') => {
    const entryId = reason === 'insufficient_credits' ? grantWarningEntryId
      : reason === 'quota_exhausted' ? grantExhaustedEntryId : tracking.newTrackingId();
    const hookId = reason === 'insufficient_credits' ? 'signup_grant_low_warning'
      : reason === 'quota_exhausted' ? 'signup_grant_exhausted' : 'studio_free_gate';
    send('ui_click', {
      page_name: trackingPage, area: 'entitlement_gate', element: 'open_pricing',
      hook_id: hookId, entry_id: entryId, studio_id: effectiveStudioId,
      modality: 'image', destination: 'landing_pricing', gate_reason: reason,
    });
    const url = campaignPricingUrl(locale, studioFreeGateSource, entryId, { studioId: effectiveStudioId, modality: 'image' });
    markExternalCheckoutPending(hookId, entryId, {
      studioId: effectiveStudioId, modality: 'image', userPlan: account?.plan, gateReason: reason,
    });
    void openExternalUrl(url).catch(error => onError((error as Error).message));
  };
  const isLockedGrantParameter = (field: string, value: string) => Boolean(
    currentGrantModel && !signupImageParameters(currentGrantModel, { [field]: value }, false, referenceCount),
  );
  const showGrantWarning = Boolean(currentGrantModel && activeGrant && Number(activeGrant.balanceUsd) > 0 && Number(activeGrant.balanceUsd) < SIGNUP_GRANT_LOW_BALANCE_USD);
  useEffect(() => {
    if (!showGrantWarning && !exhaustedGrant) return;
    send('surface_view', {
      page_name: trackingPage, area: 'entitlement_gate', element: 'gate_card',
      hook_id: showGrantWarning ? 'signup_grant_low_warning' : 'signup_grant_exhausted',
      entry_id: showGrantWarning ? grantWarningEntryId : grantExhaustedEntryId,
      studio_id: effectiveStudioId, modality: 'image',
      gate_reason: showGrantWarning ? 'insufficient_credits' : 'quota_exhausted',
    });
  }, [showGrantWarning, exhaustedGrant, trackingPage, grantWarningEntryId, grantExhaustedEntryId, effectiveStudioId]);

  return {
    currentGrantModel, grantLimit, hasGrantModel, imageGrantState, exhaustedGrant, openGrantPricing, isLockedGrantParameter, showGrantWarning,
  };
}
