import { consumePendingAttribution, peekPendingAttribution } from './entitlementAttribution';
import { useRef } from 'react';
import { settingsEntryFrom } from './pageTracking';
import { modelFields, newTrackingId, send, slugField, type Fields } from './reporting';
import { useCardImpressions } from './useTemplateImpressions';
import { trackV2ElementClicked, trackV2ElementViewed } from './trackingV2';
import { normalizeHookId } from '../../../tracking/v2/contract.ts';

export type OfferKind = NonNullable<Fields<'ui_click'>['offer_kind']>;
type OfferSource = { studio: string; scene: string } | { settingsSection: 'account' | 'subscription' };

export function createOfferVisit(source: OfferSource) {
  const location = 'settingsSection' in source
    ? { page_name: 'settings', area: 'account', settings_section: source.settingsSection } as const
    : { page_name: 'creative_studio', area: 'asset_create', ...slugField('studio_id', source.studio), ...slugField('scene_id', source.scene) } as const;
  return { fields: { ...location, offer_visit_id: newTrackingId() }, seen: new Set<OfferKind>(), pendingEntryIds: new Map<OfferKind, string>() };
}
export type OfferVisit = ReturnType<typeof createOfferVisit>;

export function useOfferImpression(visit: OfferVisit | undefined, kind: OfferKind) {
  const card = useRef<HTMLElement>(null);
  useCardImpressions(card, kind, Boolean(visit && !visit.seen.has(kind)), visit?.fields.offer_visit_id ?? '', () => {
    if (visit && !visit.seen.has(kind)) {
      visit.seen.add(kind);
      const settings = visit.fields.page_name === 'settings';
      const studioId = 'studio_id' in visit.fields ? visit.fields.studio_id : undefined;
      const pendingKind = kind === 'sign_in' ? 'sign_in' : 'subscription';
      const entryId = (settings ? peekPendingAttribution(pendingKind)?.entryId : undefined)
        ?? visit.pendingEntryIds.get(kind)
        ?? newTrackingId();
      visit.pendingEntryIds.set(kind, entryId);
      trackV2ElementViewed(
        {
          page: settings ? 'account' : 'studio',
          area: 'offer_card',
          element: 'card',
          hook_id: kind === 'sign_in'
            ? (settings ? 'settings_signin' : 'onboarding_signin')
            : (settings ? 'workspace_upgrade' : 'free_limit_gate'),
          entry_id: entryId,
        },
        {
          studio: studioId,
          viewKey: `${visit.fields.offer_visit_id}_${kind}`,
        },
      );
      send('surface_view', { ...visit.fields, element: 'card', offer_kind: kind });
    }
    return true;
  }, 'data-generation-offer');
  return card;
}

export function reportOfferClick(
  visit: OfferVisit,
  kind: OfferKind,
  model?: string | null,
  element: 'sign_in' | 'view_plans' | 'manage_subscription' = kind === 'sign_in' ? 'sign_in' : 'view_plans',
) {
  const settings = visit.fields.page_name === 'settings';
  const signingIn = kind === 'sign_in';
  const impressionEntryId = visit.pendingEntryIds.get(kind);
  visit.pendingEntryIds.delete(kind);
  const attribution = settings
    ? consumePendingAttribution(signingIn ? 'sign_in' : 'subscription', signingIn ? 'settings_signin' : 'settings_subscription', impressionEntryId)
    : { hookId: signingIn ? 'studio_generate' as const : 'studio_free_gate' as const, entryId: impressionEntryId ?? newTrackingId() };
  const entryFrom = visit.fields.page_name === 'settings' ? settingsEntryFrom() : undefined;
  // Upgrade clicks are emitted in v2 by useSubscriptionOpener({ trackCardClicks: true }) with full template attribution;
  // sign-in clicks bypass useAccountSignIn's trackAction when cardAttribution is passed, so reportOfferClick owns their v2 click.
  if (signingIn) {
    const studioId = 'studio_id' in visit.fields ? visit.fields.studio_id : undefined;
    trackV2ElementClicked(
      {
        page: settings ? 'account' : 'studio',
        area: 'offer_card',
        element: 'sign_in',
        hook_id: normalizeHookId(attribution.hookId),
        entry_id: attribution.entryId,
      },
      { studio: studioId },
    );
  }
  send('ui_click', { ...visit.fields, element, offer_kind: kind,
    entry_id: attribution.entryId, hook_id: attribution.hookId, ...modelFields(model), ...(entryFrom ? { entry_from: entryFrom } : {}) });
  return attribution;
}
