import type { CreativePage } from './exploreTracking';
import { gatewayRequest } from './gatewayClient';
import { notifyProvidersChanged } from './useProviderDirectory';
import type { EntryAttribution } from './entitlementAttribution';
import { YearEndExposure, interactionMethod, reportYearEndClick, reportYearEndView, yearEndExposureKey, type YearEndFields } from './yearEndTracking';

/**
 * Image page touchpoints (ig_03, ig_07, ye_08). Same funnel as the Year-End touchpoints (#815):
 *   exposure `surface_view` → click `ui_click` (same `entry_id`) → outcome, which is the sign-in request carrying that
 *   entry (hook `studio_generate` / `header_signin`) for the perks, or the console plans landing for upgrade nudges.
 *
 * Perks only name what `signInPerks` lists as live.
 */

type TouchpointPlace = {
  area: 'asset_create' | 'model_picker' | 'generation_params' | 'header';
  modality?: 'image' | 'video' | 'audio' | 'all';
  studioId?: string;
  page?: CreativePage;
};

/**
 * Starts the OpenDesign browser sign-in with the touchpoint's attribution, as the header's Get started does. Rejects
 * when sign-in could not start, so the caller can open Settings › Account.
 */
export async function startTouchpointSignIn(attribution: EntryAttribution) {
  try {
    const started = await gatewayRequest<{ state?: string; errorCode?: string; browserOpened?: boolean; authorizationUrl?: unknown }>('settings/account/login', 'POST', attribution);
    if (started?.errorCode && started.state !== 'authorizing' && started.state !== 'signed-in') throw new Error(started.errorCode);
    // The service could not open the browser: open the authorization page here, or let the caller fall back to Settings.
    if (started?.state === 'authorizing' && started.browserOpened === false) {
      const activationUrl = typeof started.authorizationUrl === 'string' ? started.authorizationUrl.trim() : '';
      if (!activationUrl) throw new Error('OpenDesign sign-in browser did not open');
      window.open(activationUrl, '_blank', 'noopener,noreferrer');
    }
  } finally {
    notifyProvidersChanged();
    window.dispatchEvent(new Event('motion:account-changed'));
  }
}

/**
 * Reports a sign-in perk click and starts sign-in under one `entry_id`. `onFailure` runs only when sign-in could not
 * start.
 */
export function signInFromTouchpoint(event: { detail: number }, place: TouchpointPlace, fields: YearEndFields, entryId: string, onFailure?: () => void) {
  const hookId = place.area === 'header' ? 'header_signin' as const : 'studio_generate' as const;
  reportYearEndClick(place.page ?? 'creative_studio', place.area, 'sign_in', {
    ...fields, hook_id: hookId, entry_id: entryId, destination: 'sign_in', interaction_method: interactionMethod(event),
    ...(place.modality ? { modality: place.modality } : {}),
    ...(place.studioId ? { studio_id: place.studioId } : {}),
  });
  const attribution: EntryAttribution = { hookId, entryId,
    ...(place.studioId ? { studioId: place.studioId } : {}),
    ...(place.modality ? { modality: place.modality } : {}) };
  void startTouchpointSignIn(attribution).catch(() => onFailure?.());
  return attribution;
}

export function TouchpointExposure({ fields, place, element, hookId, entryId, variant = '' }: {
  fields: YearEndFields; place: TouchpointPlace; element: 'upgrade' | 'tier_badge' | 'sign_in' | 'gate_card';
  hookId: 'studio_generate' | 'header_signin' | 'header_pricing' | 'studio_res_gate' | 'balance_gate_topup'; entryId: string; variant?: string;
}) {
  return <YearEndExposure exposureKey={yearEndExposureKey(fields, `${element}|${variant}|${entryId}`)} report={() =>
    reportYearEndView(place.page ?? 'creative_studio', place.area, element, {
      ...fields, hook_id: hookId, entry_id: entryId,
      ...(place.modality ? { modality: place.modality } : {}),
      ...(place.studioId ? { studio_id: place.studioId } : {}),
    })} />;
}
