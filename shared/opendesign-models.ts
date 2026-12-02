import type { Modality } from './gateway.ts';

/**
 * Models served by an OpenDesign API key, in menu order. Source: the "OpenDesign API multimodal model list"
 * (2026-11-17). The live Cloud catalogue still decides capabilities once a key is configured.
 */
export const openDesignModels: readonly { modelId: string; label: string; modality: Modality; mode: string; placeholder?: boolean }[] = [
  { modelId: 'seedream-5.0-flash', label: 'Seedream 5.0 Flash', modality: 'image', mode: 'text-to-image' },
  { modelId: 'seedream-5.5', label: 'Seedream 5.5', modality: 'image', mode: 'text-to-image' },
  { modelId: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare', modality: 'image', mode: 'text-to-image' },
  { modelId: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst', modality: 'image', mode: 'text-to-image' },
  { modelId: 'doubao-seedance-2-5-flash-261115', label: 'Seedance 2.5 Flash', modality: 'video', mode: 'text-to-video' },
  { modelId: 'magi-2', label: 'Magi-2', modality: 'video', mode: 'text-to-video', placeholder: false },
  { modelId: 'doubao-seedance-2-5-260628', label: 'Seedance 2.5', modality: 'video', mode: 'text-to-video' },
  { modelId: 'wan-2.7', label: 'Wan 2.7', modality: 'video', mode: 'text-to-video' },
  { modelId: 'elevenlabs-v3', label: 'Eleven v3', modality: 'audio', mode: 'text-to-speech' },
  { modelId: 'byteplus-tts-2', label: 'BytePlus TTS 2.0', modality: 'audio', mode: 'text-to-speech' },
  // The Cloud catalogue does not list its music model yet, so discovery would otherwise show no music.
  { modelId: 'elevenlabs-music-v2', label: 'Eleven Music v2', modality: 'audio', mode: 'text-to-audio' },
  { modelId: 'elevenlabs-sound-v3', label: 'ElevenLabs Sound v3', modality: 'audio', mode: 'text-to-audio' },
  { modelId: 'elevenlabs-sound-effects-v3', label: 'ElevenLabs Sound Effects v3', modality: 'audio', mode: 'text-to-audio' },
];

export const openDesignModelLabel = (modelId: string) => openDesignModels.find(model => model.modelId === modelId)?.label;

/**
 * Fallback default ranking (Plan A: speed + production stability + cost) used when the user has not
 * pinned a default route in Settings and no capability-specific preset overrides model selection.
 *
 * Unknown / newly published models receive rank 500 so they sort ahead of legacy models (1000+),
 * ensuring zero-release additions never lose to legacy IDs like `gpt-image-2` due to lexicographical sort.
 */
const DEFAULT_TEXT_TO_IMAGE_ORDER: readonly string[] = [
  'seedream-5.0-flash',
  'seedream-5.5',
  'seedream-5.0',
  'gpt-image-2.6-flare',
  'nano-banana-2-lite',
  'gpt-image-2.6-sunburst',
  'nano-banana-2',
  'seedream-5.0-pro',
];

const DEFAULT_IMAGE_EDIT_ORDER: readonly string[] = [
  'seedream-5.0-flash',
  'gpt-image-2.6-flare',
  'seedream-5.0',
  'gpt-image-2.6-sunburst',
  'seedream-5.5',
  'nano-banana-2-lite',
  'nano-banana-2',
  'seedream-5.0-pro',
];

const DEFAULT_VIDEO_ORDER: readonly string[] = [
  'doubao-seedance-2-5-flash-261115',
  'magi-2',
  'doubao-seedance-2-5-260628',
  'wan-2.7',
];

const DEFAULT_SPEECH_ORDER: readonly string[] = [
  'elevenlabs-v3',
  'byteplus-tts-2',
];

const DEFAULT_AUDIO_ORDER: readonly string[] = [
  'elevenlabs-music-v2',
  'elevenlabs-sound-v3',
  'elevenlabs-sound-effects-v3',
];

const LEGACY_DEPRIORITIZED_MODELS: readonly string[] = [
  'gpt-image-2',
  'gpt-image-1.5',
  'gpt-image-1',
  'gpt-image-1-mini',
  'doubao-seedance-2-0',
  'seedance-2.0',
];

const UNKNOWN_MODEL_RANK = 500;
const LEGACY_MODEL_BASE_RANK = 1000;

export function defaultGatewayProviderRank(providerId: string): number {
  if (providerId === 'account') return 0;
  if (providerId === 'opendesign') return 1;
  return 2;
}

export function defaultModelPriorityRank(
  model: { modelId: string; modality: Modality | string; mode?: string },
  capabilityId?: string,
): number {
  const id = model.modelId;
  let order: readonly string[] | undefined;
  if (model.modality === 'image') {
    order = capabilityId === 'image-edit' ? DEFAULT_IMAGE_EDIT_ORDER : DEFAULT_TEXT_TO_IMAGE_ORDER;
  } else if (model.modality === 'video') {
    order = DEFAULT_VIDEO_ORDER;
  } else if (model.modality === 'audio') {
    order = model.mode === 'text-to-speech' || capabilityId === 'speech' ? DEFAULT_SPEECH_ORDER : DEFAULT_AUDIO_ORDER;
  }
  if (order) {
    const idx = order.indexOf(id);
    if (idx !== -1) return idx;
  }
  const legacyIdx = LEGACY_DEPRIORITIZED_MODELS.findIndex(prefix => id === prefix || id.startsWith(`${prefix}-`));
  if (legacyIdx !== -1) return LEGACY_MODEL_BASE_RANK + legacyIdx;
  return UNKNOWN_MODEL_RANK;
}

export function compareModelsByDefaultPriority<T extends { id: string; provider: string; modelId: string; modality: Modality | string; mode?: string }>(
  a: T,
  b: T,
  options: {
    capabilityId?: string;
    recommendedModelId?: string;
    preferredModelIds?: readonly string[];
    providerRank?: (providerId: string) => number;
  } = {},
): number {
  if (options.recommendedModelId) {
    const aRec = a.modelId === options.recommendedModelId ? 0 : 1;
    const bRec = b.modelId === options.recommendedModelId ? 0 : 1;
    if (aRec !== bRec) return aRec - bRec;
  }
  if (options.preferredModelIds?.length) {
    const aIdx = options.preferredModelIds.indexOf(a.modelId);
    const bIdx = options.preferredModelIds.indexOf(b.modelId);
    const aRank = aIdx === -1 ? Number.MAX_SAFE_INTEGER : aIdx;
    const bRank = bIdx === -1 ? Number.MAX_SAFE_INTEGER : bIdx;
    if (aRank !== bRank) return aRank - bRank;
  }
  const rankProvider = options.providerRank ?? defaultGatewayProviderRank;
  const pDiff = rankProvider(a.provider) - rankProvider(b.provider);
  if (pDiff !== 0) return pDiff;
  const mDiff = defaultModelPriorityRank(a, options.capabilityId) - defaultModelPriorityRank(b, options.capabilityId);
  if (mDiff !== 0) return mDiff;
  return a.id.localeCompare(b.id);
}

/** TODO(OPEND-5839): interim fallback until every image model publishes max_input_images in expand=schema.
 * Most reference images each OpenDesign image model accepts on /images/edits, measured 2026-11-20
 * ("OpenDesign API image model capabilities, tested"). Seedream 5.5 rejects two or more with HTTP 400. */
const openDesignImageReferenceCaps: Record<string, number> = {
  'gpt-image-2.6-sunburst': 16, 'gpt-image-2.6-flare': 16, 'seedream-5.0-flash': 10, 'seedream-5.5': 1,
};
export const openDesignImageReferenceCap = (modelId: string) => Object.hasOwn(openDesignImageReferenceCaps, modelId) ? openDesignImageReferenceCaps[modelId] : undefined;
