import { useCallback, useMemo, useState } from 'react';
import { supportsDramaFrame } from '../../../shared/drama-ad-video';
import type { Model } from '../../../shared/gateway';
import { usesInputImageRatio } from '../../../shared/generation-options';
import { activeSignupGrant } from '../../../shared/signup-grant';
import {
  DRAMA_AD_MODEL_PRESETS,
  findDramaAdModelPreset,
  type DramaAdModelPreset,
  type WorkflowAppRunRecord,
} from '../../../shared/workflow-apps';
import type { SelectOption } from '../components/ui/Select';
import { useI18n } from '../i18n/I18n';
import type { CloudAccountSummary } from '../motion/AccountSettings';
import { newCampaignEntryId } from '../motion/campaignAttribution';
import { guestMediaCatalog } from '../motion/guestMediaCatalog';
import {
  generationAccountPrompt,
  hasIncludedMediaAccess,
  isUnifiedCloudGateway,
  openDesignImageModelTier,
} from '../motion/imageMenuModels';
import { openBalanceGate } from '../motion/monetization/monetizationGateBus';
import { useMediaCatalog } from '../motion/useMediaCatalog';
import {
  buildPricingComparisonRows,
  fmtUsd,
  pickPreferredCatalogModel,
  PREFERRED_IMAGE_MODEL_IDS,
  PREFERRED_VIDEO_MODEL_IDS,
  presetIdForVideoModel,
} from './dramaAdHelpers';

export function useDramaAdModels(
  account: CloudAccountSummary | null,
  bootstrapPresets: readonly DramaAdModelPreset[] | undefined,
  clips: readonly { readonly durationSec: number }[],
) {
  const { t } = useI18n();
  const { catalog } = useMediaCatalog(true, true);
  const [modelPresetId, setModelPresetId] = useState<string>(DRAMA_AD_MODEL_PRESETS[0].id);
  const [selectedImageModelId, setSelectedImageModelId] = useState<string | null>(null);
  const [selectedVideoModelId, setSelectedVideoModelId] = useState<string | null>(null);

  const catalogProviders = useMemo(() => catalog?.status.providers ?? [], [catalog]);
  const unifiedCloudOnly = useMemo(() => isUnifiedCloudGateway(catalogProviders), [catalogProviders]);
  const accountPrompt = useMemo(() => generationAccountPrompt(catalogProviders), [catalogProviders]);
  const activeGrant = useMemo(() => {
    const grant = account?.state === 'signed-in' && !account.billingUnavailable ? account.signupGrantUsage : undefined;
    return hasIncludedMediaAccess(catalogProviders) ? undefined : activeSignupGrant(grant);
  }, [account, catalogProviders]);

  const previewCatalogNeeded = useMemo(() => {
    const primaryProvider = catalogProviders[0];
    return Boolean(
      catalog?.mode === 'opendesign' &&
        unifiedCloudOnly &&
        primaryProvider?.mediaEntitlement === 'not-included' &&
        !primaryProvider.hasBalance &&
        (primaryProvider.plan === 'free' || primaryProvider.plan === 'go'),
    );
  }, [catalog?.mode, catalogProviders, unifiedCloudOnly]);

  const liveImageModels = useMemo(
    () => (catalog?.models ?? []).filter((m) => m.modality === 'image'),
    [catalog?.models],
  );
  const liveVideoModels = useMemo(
    () => (catalog?.models ?? []).filter((m) => m.modality === 'video'),
    [catalog?.models],
  );
  const pickerImageModels = useMemo(() => {
    if (!previewCatalogNeeded) return liveImageModels;
    const liveIds = new Set(liveImageModels.map((m) => m.id));
    const previews = guestMediaCatalog.models.filter((m) => m.modality === 'image' && !liveIds.has(m.id));
    return [...liveImageModels, ...previews];
  }, [liveImageModels, previewCatalogNeeded]);
  const catalogVideoModels = useMemo(() => {
    if (!previewCatalogNeeded) return liveVideoModels;
    const liveIds = new Set(liveVideoModels.map((m) => m.id));
    const previews = guestMediaCatalog.models.filter((m) => m.modality === 'video' && !liveIds.has(m.id));
    return [...liveVideoModels, ...previews];
  }, [liveVideoModels, previewCatalogNeeded]);
  const pickerVideoModels = useMemo(() => {
    const compatible = catalogVideoModels.filter(model => supportsDramaFrame(model));
    // An empty picker falls back to static presets. Keep an incompatible-only
    // catalogue visible so the existing model warning blocks paid generation.
    return compatible.length ? compatible : catalogVideoModels;
  }, [catalogVideoModels]);

  const selectedImageModel = useMemo(
    () => pickPreferredCatalogModel(pickerImageModels, catalogProviders, PREFERRED_IMAGE_MODEL_IDS, selectedImageModelId),
    [pickerImageModels, catalogProviders, selectedImageModelId],
  );
  const selectedVideoModel = useMemo(
    () => pickPreferredCatalogModel(pickerVideoModels, catalogProviders, PREFERRED_VIDEO_MODEL_IDS, selectedVideoModelId, clips),
    [pickerVideoModels, catalogProviders, selectedVideoModelId, clips],
  );
  const effectivePresetId = selectedVideoModel
    ? presetIdForVideoModel(selectedVideoModel.modelId)
    : modelPresetId;

  const openLockedModelGate = useCallback((lockedModel: Model, modality: 'image' | 'video') => {
    openBalanceGate({
      reason: 'plan_not_included',
      requiredPlan: openDesignImageModelTier(lockedModel) === 'pro' ? 'pro' : 'plus',
      pageName: 'creative_studio',
      studioId: 'motion',
      modality,
      entryId: newCampaignEntryId(),
      hookId: 'model_picker_upgrade',
    });
  }, []);

  const pickerPresets = useMemo(() => {
    const presets = bootstrapPresets?.length ? bootstrapPresets : DRAMA_AD_MODEL_PRESETS;
    if (pickerVideoModels.length) return presets;
    return presets.filter(({ modelId }) => !usesInputImageRatio(
      { provider: 'opendesign', modality: 'video', modelId }, [{ role: 'reference' }],
    ));
  }, [bootstrapPresets, pickerVideoModels]);

  const modelSelectOptions = useMemo<SelectOption[]>(
    () =>
      pickerPresets.map((preset) => ({
        value: preset.id,
        label: `${t(preset.label)} (${t('Est. per clip: {usd}', { usd: fmtUsd(preset.shotUsd) })})`,
        description: `${t(preset.discountBadge)} · ${t(preset.useCase)}`,
      })),
    [pickerPresets, t],
  );

  const pricingRows = useMemo(
    () =>
      buildPricingComparisonRows(
        pickerVideoModels,
        pickerPresets,
        selectedVideoModel?.modelId,
        effectivePresetId,
      ),
    [pickerVideoModels, pickerPresets, selectedVideoModel?.modelId, effectivePresetId],
  );

  const runVideoModelLabel = useCallback(
    (run: WorkflowAppRunRecord): string => {
      const explicitModelId = run.input.videoModel;
      if (explicitModelId) {
        const matched = catalogVideoModels.find((m) => m.modelId === explicitModelId || m.id === explicitModelId);
        if (matched) return matched.label;
        return explicitModelId;
      }
      return findDramaAdModelPreset(run.input.modelPresetId).label;
    },
    [catalogVideoModels],
  );

  return {
    modelPresetId,
    setModelPresetId,
    setSelectedImageModelId,
    setSelectedVideoModelId,
    catalogProviders,
    unifiedCloudOnly,
    accountPrompt,
    activeGrant,
    previewCatalogNeeded,
    liveImageModels,
    liveVideoModels,
    pickerImageModels,
    pickerVideoModels,
    selectedImageModel,
    selectedVideoModel,
    effectivePresetId,
    modelSelectOptions,
    pricingRows,
    openLockedModelGate,
    runVideoModelLabel,
  };
}
