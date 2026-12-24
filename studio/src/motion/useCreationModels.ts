import { hasFreeWalletMediaAccess } from '../../../shared/gateway';
import { usesHostedStudioAccount } from '../utils/cloudFeatures';
import { activeSignupGrant, defaultSignupGrantImageModel } from '../../../shared/signup-grant';
import type { useAccountSummary } from './AccountSettings';
import type { AssetDraft } from './AssetComposer';
import { creationModels } from './creationModels';
import { guestMediaCatalog, withGuestSignupGrantModels } from './guestMediaCatalog';
import { hasIncludedMediaAccess, isUnifiedCloudGateway } from './imageMenuModels';
import { useSignupGrantOffer } from './useSignupGrantOffer';

// Keep the scene guide, attachment limits and generation controls on the same model.
export function useCreationModels(
  catalog: Parameters<typeof creationModels>[0],
  draft: AssetDraft,
  destination: Parameters<typeof creationModels>[3],
  account: ReturnType<typeof useAccountSummary>['account'],
  cloudWeb: boolean,
  hostedGuest: boolean,
) {
  const modelId = destination?.model ?? draft.model;
  const grantScene = cloudWeb && destination?.scene.id === 'text-to-image' && destination.studio.id === 'design'
    && draft.modality === 'image' && !draft.target && draft.references.length === 0;
  const grant = grantScene && account?.state === 'signed-in' && !account.billingUnavailable ? account.signupGrantUsage : undefined;
  // Included media uses ordinary authorization even when an earlier signup grant is still active.
  const activeGrant = hasIncludedMediaAccess(catalog?.status.providers) ? undefined : activeSignupGrant(grant);
  const guestOffer = useSignupGrantOffer(Boolean(grantScene && hostedGuest));
  const guestGrantSignup = Boolean(defaultSignupGrantImageModel(guestOffer));
  const showPlusLocks = grant?.enabled && account?.state === 'signed-in' && !account.billingUnavailable
    && account.plan?.toLowerCase() === 'plus';
  // The status request already supplies the workspace plan. Supplement only the
  // picker, without another billing read or writes to the executable catalog.
  const provider = catalog?.status.providers[0];
  const previewCatalog = usesHostedStudioAccount(cloudWeb) && !hostedGuest
    && catalog?.mode === 'opendesign' && isUnifiedCloudGateway(catalog.status.providers)
    && provider?.mediaEntitlement === 'not-included' && !hasFreeWalletMediaAccess(provider)
    && (provider.plan === 'free' || provider.plan === 'go')
    && ((destination?.studio.id === 'design' && draft.modality === 'image')
      || (destination?.studio.id === 'cinema' && draft.modality === 'video'));
  let gateway = catalog;
  if (catalog && guestGrantSignup) {
    gateway = { ...catalog, models: withGuestSignupGrantModels(catalog.models, guestOffer) };
  } else if (catalog && (previewCatalog || activeGrant || showPlusLocks)) {
    const liveIds = new Set(catalog.models.map(model => model.id));
    const modality = previewCatalog ? draft.modality : 'image';
    const previews = guestMediaCatalog.models.filter(model => model.modality === modality && !liveIds.has(model.id));
    if (previews.length) gateway = { ...catalog, models: [...catalog.models, ...previews] };
  }
  const resolvedModels = creationModels(
    gateway, draft.modality, modelId, destination, draft.references.length, draft.preferredModel, activeGrant, guestOffer,
  );
  return { gateway, resolvedModels, grant, activeGrant, guestOffer, guestGrantSignup, previewCatalog };
}
