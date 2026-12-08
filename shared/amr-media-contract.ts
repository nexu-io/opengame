import type { MediaModelLimits, Modality } from './gateway.ts';

/**
 * TRANSITIONAL AMR MEDIA CONTRACT REGISTRY (PRE-SDK CONSOLIDATION LAYER)
 *
 * Verified against `core/amr` `origin/main` (`399146791`, 2026-12-08) and live OpenDesign catalog.
 *
 * Architectural boundary — **ADR 0005 native catalog only (OPEND-5839 `expand=schema` retired)**:
 *   - Image and video capabilities (`edits`, `max_input_images`, `profiles`, `sizes`, `quality`,
 *     `parameters`, `durations`, `resolutions`, `ratios`, `audio`, `supported_output_formats`,
 *     `supports_watermark`, `supports_return_last_frame`) come directly from `GET /api/v1/media/models`
 *     (ADR 0005), which is backed by the exact same AMR catalog table enforced by
 *     `services/api/src/media/generation.ts` and `video.ts`.
 *   - Audio, 3D, and World models return `capabilities: {}` under ADR 0005, and a small number of
 *     legacy video/image/music constraints are not exposed in older ADR 0005 `capabilities`.
 *   - ALL transitional per-model rules live in this single frozen registry so nothing leaks across
 *     the codebase and retiring this layer when the official multimodal SDK lands is a clean swap:
 *       1. Verified speech voices (`byteplus-tts-2` `*_uranus_bigtts`, `elevenlabs-v3` premade).
 *       2. Measured OpenDesign `/images/edits` reference caps.
 *       3. Video missing-field fallbacks (always-on / toggleable native audio, first-frame ratio).
 *       4. Spatial (3D / World) contracts: display labels, executable operations, prompt limits,
 *          browser-safe mesh face-count bounds (`hy-3d-3.6`), discoverable parameters, and
 *          declarative post-processing preflight requirements.
 *       5. Fixed-shape image fallbacks (`gpt-image-2.6-*`, `seedream-5.x`) and music duration
 *          bounds (`elevenlabs-music*`), always yielding (`server-wins`) when AMR publishes
 *          `profiles` or `capabilities.parameters`.
 *       6. Client-safe parser & fail-fast validator for AMR's native ADR 0005 `capabilities.parameters`
 *          (image) and extended video capability flags (intersecting formats with what OpenGame's
 *          local media decoder supports and gating unimplemented `asset`-upload parameters).
 *
 * Transition onboarding playbook (zero AMR edits required):
 *   - New standard image/video model or newly opened scalar parameter in ADR 0005 `capabilities`:
 *     0 code changes needed here (`server-wins` + `parseAmrNativeParameters` handles discovery/validation).
 *   - New TTS voice / Audio / 3D / World model: add one frozen entry to this file, add a case in
 *     `tests/amr-media-contract.cases.ts`, and if persisted catalog fields change, bump
 *     `ACCOUNT_MEDIA_CATALOG_SCHEMA_VERSION` (`gateway/account.ts`) and `CLOUD_CATALOG_SCHEMA_VERSION`
 *     (`gateway/service.ts`).
 *   - Once R&D delivers the official multimodal SDK, retire this file alongside the legacy AMR
 *     transport in `gateway/opendesign*.ts` and `gateway/account.ts`.
 */

export type AmrSpeechVoice = {
  readonly value: string;
  readonly label: string;
  readonly previewUrl?: string;
};

export type AmrVideoAudioFallback = 'always_on' | 'toggle_on';

export type AmrSpatialParameter = {
  readonly key: string;
  readonly type?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly default?: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly required?: boolean;
  readonly description?: string;
};

export type AmrSpatialMeshFaceParam = {
  readonly key: 'face_count' | 'face_limit';
  readonly min: number;
  readonly max: number;
  readonly defaultValue?: number;
};

export type AmrSpatialOperationRequirement = {
  /** Keys inside `parameters` unconditionally required for this operation. */
  readonly requiredParams?: readonly string[];
  /** Groups of keys inside `parameters` where at least one group must be completely present. */
  readonly anyOfParams?: readonly (readonly string[])[];
  /** Per-operation prompt character limit when tighter than `limits.max_prompt_length`. */
  readonly maxPromptLength?: number;
};

export type AmrSpatialFallback = {
  readonly kind: '3d_generations' | 'world_generations';
  readonly displayName: string;
  readonly operations: readonly string[];
  readonly limits?: Readonly<Pick<MediaModelLimits, 'max_prompt_length' | 'motion_max_prompt_length'>>;
  readonly meshFaceParam?: AmrSpatialMeshFaceParam;
  readonly parameters?: readonly AmrSpatialParameter[];
  readonly operationRequirements?: Readonly<Record<string, AmrSpatialOperationRequirement>>;
};

// ── 1. Verified Speech Voices (ADR 0005 returns `{}` for audio_speech) ───────

export const AMR_VERIFIED_SPEECH_VOICES: Readonly<Record<string, readonly AmrSpeechVoice[]>> = Object.freeze({
  'byteplus-tts-2': Object.freeze([
    Object.freeze({ value: 'zh_female_vv_uranus_bigtts', label: 'Vivi · Chinese female' }),
    Object.freeze({ value: 'zh_male_m191_uranus_bigtts', label: 'Kian · Chinese male' }),
    Object.freeze({ value: 'zh_female_xiaohe_uranus_bigtts', label: 'Mindy · Chinese female' }),
    Object.freeze({ value: 'zh_female_xiaoxue_uranus_bigtts', label: 'Lyla · Chinese female' }),
    Object.freeze({ value: 'zh_female_liuchangnv_uranus_bigtts', label: 'Pearl · Chinese female' }),
    Object.freeze({ value: 'zh_female_tianmeitaozi_uranus_bigtts', label: 'Freya · Chinese female' }),
    Object.freeze({ value: 'zh_female_yuanqi_uranus_bigtts', label: 'Daisy · Chinese female' }),
    Object.freeze({ value: 'en_female_stokie_uranus_bigtts', label: 'Stokie · English female' }),
    Object.freeze({ value: 'en_male_tim_uranus_bigtts', label: 'Tim · English male' }),
    Object.freeze({ value: 'en_female_jenny_uranus_bigtts', label: 'Jenny · English female' }),
  ]),
  'elevenlabs-v3': Object.freeze([
    Object.freeze({ value: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel · Female', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/21m00Tcm4TlvDq8ikWAM/df6788f9-5c96-470d-8312-aab3b3d8f50a.mp3' }),
    Object.freeze({ value: 'JBFqnCBsd6RMkjVDRZzb', label: 'George · Male', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/JBFqnCBsd6RMkjVDRZzb/e6206d1a-0721-4787-aafb-06a6e705cac5.mp3' }),
    Object.freeze({ value: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah · Female', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/EXAVITQu4vr4xnSDxMaL/01a3e33c-6e99-4ee7-8543-ff2216a32186.mp3' }),
    Object.freeze({ value: 'pNInz6obpgDQGcFmaJgB', label: 'Adam · Male', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/pNInz6obpgDQGcFmaJgB/d6905d7a-dd26-4187-bfff-1bd3a5ea7cac.mp3' }),
    Object.freeze({ value: 'nPczCjzI2devNBz1zQrb', label: 'Brian · Male', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/nPczCjzI2devNBz1zQrb/2dd3e72c-4fd3-42f1-93ea-abc5d4e5aa1d.mp3' }),
    Object.freeze({ value: 'pFZP5JQG7iQjIQuC4Bku', label: 'Lily · Female', previewUrl: 'https://storage.googleapis.com/eleven-public-prod/premade/voices/pFZP5JQG7iQjIQuC4Bku/89b68b35-b3dd-4348-a84a-a3c13a3c2b30.mp3' }),
  ]),
});

/** Return a mutable copy of verified speech voices for a known AMR speech model, if registered. */
export function getAmrVerifiedSpeechVoices(modelId: unknown): { value: string; label: string; previewUrl?: string }[] | undefined {
  if (typeof modelId !== 'string' || !Object.hasOwn(AMR_VERIFIED_SPEECH_VOICES, modelId)) return undefined;
  return AMR_VERIFIED_SPEECH_VOICES[modelId].map(v => ({ ...v }));
}

// ── 2. Measured Image Edit Reference Caps ────────────────────────────────────

/**
 * Fallback OpenDesign `/images/edits` reference image caps used ONLY when the live catalogue omits
 * `max_input_images`. Explicit server-published `max_input_images` (including `0`) always wins.
 */
const AMR_IMAGE_REFERENCE_CAPS: Readonly<Record<string, number>> = Object.freeze({
  'gpt-image-2.6-sunburst': 16,
  'gpt-image-2.6-flare': 16,
  'seedream-5.0-flash': 10,
  'seedream-5.5': 10,
});

export function getAmrImageReferenceCap(modelId: unknown): number | undefined {
  if (typeof modelId !== 'string') return undefined;
  return Object.hasOwn(AMR_IMAGE_REFERENCE_CAPS, modelId) ? AMR_IMAGE_REFERENCE_CAPS[modelId] : undefined;
}

// ── 3. Video Missing-Field Fallbacks ─────────────────────────────────────────

/**
 * Fallback audio behavior when a video model omits `capabilities.audio`.
 * - `wan-2.7`: AMR's first-release video adapter rejects `generate_audio=false` (locked on).
 * - `magi-2`: Sand.ai native audio rejects `generate_audio=false` (locked on).
 * - `doubao-seedance-2-5-*`: toggleable native audio defaulting to on.
 */
const AMR_VIDEO_AUDIO_FALLBACKS: Readonly<Record<string, AmrVideoAudioFallback>> = Object.freeze({
  'wan-2.7': 'always_on',
  'magi-2': 'always_on',
  'doubao-seedance-2-5-260628': 'toggle_on',
  'doubao-seedance-2-5-flash-261115': 'toggle_on',
});

export function getAmrVideoAudioFallback(modelId: unknown): AmrVideoAudioFallback | undefined {
  if (typeof modelId !== 'string') return undefined;
  return Object.hasOwn(AMR_VIDEO_AUDIO_FALLBACKS, modelId) ? AMR_VIDEO_AUDIO_FALLBACKS[modelId] : undefined;
}

/**
 * Video models whose first-frame mode derives output ratio from the input image (`adaptive`).
 */
const AMR_FIRST_FRAME_RATIO_MODELS = new Set<string>([
  'wan-2.7',
  'doubao-seedance-2-5-260628',
  'doubao-seedance-2-5-flash-261115',
]);

export function isAmrFirstFrameRatioModel(modelId: unknown): boolean {
  return typeof modelId === 'string' && AMR_FIRST_FRAME_RATIO_MODELS.has(modelId);
}

// ── 4. Spatial (3D & World) Contracts (ADR 0005 returns `{}`) ────────────────

/** Formats accepted and advertised by OpenGame `3d-asset` (Three.js binary `.glb` import only). */
export const AMR_SPATIAL_GLB_FORMATS: readonly string[] = Object.freeze(['GLB']);

/**
 * Transitional contracts for known AMR 3D/World models (aligned with `gateway/opendesign-3d.ts`).
 * Operations and prompt limits are applied ONLY when the live server row omits them — explicit
 * server values (including empty `operations: []`) always win.
 */
export const AMR_SPATIAL_FALLBACKS: Readonly<Record<string, AmrSpatialFallback>> = Object.freeze({
  'tripo-3.0': Object.freeze({
    kind: '3d_generations',
    displayName: 'Tripo 3D v3 (GLB + PBR + optional rig/retarget)',
    operations: Object.freeze([
      'text_to_model',
      'image_to_model',
      'multiview_to_model',
      'rig',
      'retarget',
      'rig_retarget',
      'decimate',
      'texture',
      'convert',
      'segment',
      'smartsegment',
      'complete',
      'uv',
      'edit',
    ]),
  }),
  'hy-3d-3.6': Object.freeze({
    kind: '3d_generations',
    displayName: 'Hunyuan 3D 3.6 (GLB/OBJ/FBX + PBR + Retopo/Rig)',
    operations: Object.freeze([
      'text_to_model',
      'image_to_model',
      'multiview_to_model',
      'retopology',
      'component',
      'texture',
      'uv',
      'rig',
      'motion',
      'format',
    ]),
    limits: Object.freeze({ max_prompt_length: 1024, motion_max_prompt_length: 128 }),
    meshFaceParam: Object.freeze({
      key: 'face_count',
      min: 1000,
      max: 2_000_000,
      defaultValue: 2_000_000,
    }),
    parameters: Object.freeze([
      Object.freeze({
        key: 'face_count',
        type: 'integer',
        min: 1000,
        max: 2_000_000,
        default: 2_000_000,
        description: 'Target polygon count (base generation ops text_to_model / image_to_model / multiview_to_model only; 3d-asset clamps to browser-safe <=30,000)',
      }),
      Object.freeze({
        key: 'face_level',
        type: 'string',
        enum: Object.freeze(['low', 'medium', 'high']),
        description: 'Target mesh density level for retopology (hy-3d-retopology)',
      }),
      Object.freeze({ key: 'enable_pbr', type: 'boolean', default: false, description: 'Generate PBR maps' }),
      Object.freeze({ key: 'tex_res', type: 'string', enum: Object.freeze(['2k', '4k', '8k']), default: '4k' }),
      Object.freeze({
        key: 'result_format',
        type: 'string',
        enum: AMR_SPATIAL_GLB_FORMATS,
        default: 'GLB',
        description: 'Output mesh format (3d-asset imports binary GLB only)',
      }),
      Object.freeze({
        key: 'format',
        type: 'string',
        enum: AMR_SPATIAL_GLB_FORMATS,
        description: 'Target format for format conversion (3d-asset imports binary GLB only)',
      }),
      Object.freeze({ key: 'original_model_task_id', type: 'string', description: 'Upstream task ID for post-processing chaining' }),
    ]),
    operationRequirements: Object.freeze({
      retopology: Object.freeze({ anyOfParams: Object.freeze([Object.freeze(['file_3d']), Object.freeze(['original_model_task_id'])]) }),
      component: Object.freeze({ anyOfParams: Object.freeze([Object.freeze(['file']), Object.freeze(['original_model_task_id'])]) }),
      texture: Object.freeze({ anyOfParams: Object.freeze([Object.freeze(['file_3d']), Object.freeze(['original_model_task_id'])]) }),
      uv: Object.freeze({ anyOfParams: Object.freeze([Object.freeze(['file']), Object.freeze(['original_model_task_id'])]) }),
      format: Object.freeze({
        requiredParams: Object.freeze(['format']),
        anyOfParams: Object.freeze([Object.freeze(['file']), Object.freeze(['original_model_task_id'])]),
      }),
      motion: Object.freeze({ maxPromptLength: 128 }),
    }),
  }),
  'worldlabs-atlas': Object.freeze({
    kind: 'world_generations',
    displayName: 'World Labs Atlas v2 (Scene frames, RGB-D, Splats & Mesh)',
    operations: Object.freeze([
      'atlasTextToImage',
      'images2PosedRGBD',
      'atlasGenerate',
      'atlasChisel',
      'posedImages2Splats',
      'splats2Mesh',
    ]),
  }),
});

export function getAmrSpatialFallbackLabel(modelId: unknown): string | undefined {
  if (typeof modelId !== 'string' || !Object.hasOwn(AMR_SPATIAL_FALLBACKS, modelId)) return undefined;
  return AMR_SPATIAL_FALLBACKS[modelId].displayName;
}

export function getAmrSpatialMeshFaceParam(modelId: unknown): AmrSpatialMeshFaceParam | undefined {
  if (typeof modelId !== 'string' || !Object.hasOwn(AMR_SPATIAL_FALLBACKS, modelId)) return undefined;
  return AMR_SPATIAL_FALLBACKS[modelId].meshFaceParam;
}

export function getAmrSpatialParameters(modelId: unknown): AmrSpatialParameter[] | undefined {
  if (typeof modelId !== 'string' || !Object.hasOwn(AMR_SPATIAL_FALLBACKS, modelId)) return undefined;
  const params = AMR_SPATIAL_FALLBACKS[modelId].parameters;
  if (!params?.length) return undefined;
  return params.map(param => ({
    ...param,
    ...(param.enum ? { enum: [...param.enum] } : {}),
  }));
}

export function getAmrSpatialOperationRequirement(
  modelId: unknown,
  operation: unknown,
): AmrSpatialOperationRequirement | undefined {
  if (typeof modelId !== 'string' || typeof operation !== 'string') return undefined;
  if (!Object.hasOwn(AMR_SPATIAL_FALLBACKS, modelId)) return undefined;
  const reqs = AMR_SPATIAL_FALLBACKS[modelId].operationRequirements;
  if (!reqs || !Object.hasOwn(reqs, operation)) return undefined;
  return reqs[operation];
}

// ── 5. Pure Missing-Field Patch Helper (Server Always Wins When Present) ─────

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneValue) as unknown as T;
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneValue(v);
    return out as T;
  }
  return value;
}

function serverDeclaredSpatialOperations(row: Record<string, unknown>): boolean {
  // Explicit arrays (even empty `[]`) are authoritative server declarations.
  if (Array.isArray(row.operations)) return true;
  if (isRecord(row.capabilities) && Array.isArray(row.capabilities.operations)) return true;
  return false;
}

/**
 * Fill missing spatial fallback fields (`operations`, `limits.max_prompt_length`,
 * `limits.motion_max_prompt_length`) for known AMR 3D/World models without ever overriding
 * well-formed or explicit server values.
 */
export function applyAmrSpatialRowPatch(rawRow: unknown): unknown {
  if (!isRecord(rawRow) || typeof rawRow.model !== 'string') return rawRow;
  if (!Object.hasOwn(AMR_SPATIAL_FALLBACKS, rawRow.model)) return rawRow;
  const fallback = AMR_SPATIAL_FALLBACKS[rawRow.model];
  if (rawRow.kind !== fallback.kind) return rawRow;

  const hasOps = serverDeclaredSpatialOperations(rawRow);
  const serverLimits = isRecord(rawRow.limits) ? rawRow.limits : undefined;
  const serverHasPromptLimit = typeof serverLimits?.max_prompt_length === 'number' && serverLimits.max_prompt_length > 0;
  const serverHasMotionPromptLimit = typeof serverLimits?.motion_max_prompt_length === 'number' && serverLimits.motion_max_prompt_length > 0;
  const needsPromptFallback = fallback.limits?.max_prompt_length !== undefined && !serverHasPromptLimit;
  const needsMotionPromptFallback = fallback.limits?.motion_max_prompt_length !== undefined && !serverHasMotionPromptLimit;

  if (hasOps && !needsPromptFallback && !needsMotionPromptFallback) return rawRow;

  const nextLimits = (needsPromptFallback || needsMotionPromptFallback)
    ? {
        ...(serverLimits ? cloneValue(serverLimits) : {}),
        ...(needsPromptFallback ? { max_prompt_length: fallback.limits!.max_prompt_length } : {}),
        ...(needsMotionPromptFallback ? { motion_max_prompt_length: fallback.limits!.motion_max_prompt_length } : {}),
      }
    : undefined;

  return {
    ...rawRow,
    ...(!hasOps ? { operations: [...fallback.operations] } : {}),
    ...(nextLimits ? { limits: nextLimits } : {}),
  };
}

// ── 6. Transitional Fixed-Shape Image & Music Duration Fallbacks ─────────────
// Consolidated from `shared/generation-options.ts` so every AMR per-model rule
// stays in this single file and always yields (`server-wins`) to live ADR 0005
// `profiles` and `capabilities.parameters`.

export type AmrFixedImageFallback = {
  readonly kind: 'quality_only' | 'size_only';
  readonly fallbackSizes?: readonly string[];
  readonly defaultSize?: string;
  readonly fallbackBackgroundValues?: readonly string[];
  readonly unsupportedGeometryKeys: readonly string[];
};

const GPT_IMAGE_26_FALLBACK: AmrFixedImageFallback = Object.freeze({
  kind: 'quality_only',
  fallbackBackgroundValues: Object.freeze(['transparent']),
  unsupportedGeometryKeys: Object.freeze(['output', 'aspect_ratio', 'resolution', 'size', 'image_size', 'ratio']),
});

export const AMR_FIXED_IMAGE_FALLBACKS: Readonly<Record<string, AmrFixedImageFallback>> = Object.freeze({
  'seedream-5.0-flash': Object.freeze({
    kind: 'size_only',
    fallbackSizes: Object.freeze(['1K', '1.5K', '2K']),
    defaultSize: '1K',
    unsupportedGeometryKeys: Object.freeze(['output', 'aspect_ratio', 'resolution', 'background', 'image_size', 'ratio']),
  }),
  'seedream-5.5': Object.freeze({
    kind: 'size_only',
    fallbackSizes: Object.freeze(['1K', '2K']),
    defaultSize: '1K',
    unsupportedGeometryKeys: Object.freeze(['output', 'aspect_ratio', 'resolution', 'background', 'image_size', 'ratio']),
  }),
});

export function getAmrFixedImageFallback(modelId: unknown): AmrFixedImageFallback | undefined {
  if (typeof modelId !== 'string') return undefined;
  if (/^gpt-image-2\.6-/.test(modelId)) return GPT_IMAGE_26_FALLBACK;
  if (Object.hasOwn(AMR_FIXED_IMAGE_FALLBACKS, modelId)) return AMR_FIXED_IMAGE_FALLBACKS[modelId];
  return undefined;
}

export type AmrAudioMusicDurationBounds = {
  readonly minSeconds: number;
  readonly maxSeconds: number;
  readonly minMs: number;
  readonly maxMs: number;
};

const ELEVENLABS_MUSIC_DURATION_BOUNDS: AmrAudioMusicDurationBounds = Object.freeze({
  minSeconds: 3,
  maxSeconds: 300,
  minMs: 3_000,
  maxMs: 300_000,
});

export function getAmrAudioMusicDurationBounds(modelId: unknown): AmrAudioMusicDurationBounds | undefined {
  if (typeof modelId !== 'string') return undefined;
  if (/^elevenlabs-music/i.test(modelId)) return ELEVENLABS_MUSIC_DURATION_BOUNDS;
  return undefined;
}

// ── 7. ADR 0005 Native Parameter Parser & Client-Safe Fail-Fast Validator ────
// Mirrors AMR `origin/main` `ImageParameterSpec` (`capabilities.parameters`) and
// video extended capability flags (`supported_output_formats`, `supports_watermark`,
// `supports_return_last_frame`) while enforcing local decoder/upload guardrails.

/** Image output formats supported by `gateway/network.ts` `mediaType()` magic-byte decoder (`svg` excluded). */
export const AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS = Object.freeze(['png', 'jpeg', 'webp', 'gif'] as const);

/** Video output formats universally playable in Electron/Chromium Studio preview (`mov` excluded). */
export const AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS = Object.freeze(['mp4'] as const);

export type AmrImageOperation = 'image_generations' | 'image_edits';

export type AmrNativeParameter = {
  readonly key: string;
  readonly type: 'enum' | 'integer' | 'number' | 'boolean' | 'string';
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly default?: string | number | boolean;
  readonly operations?: readonly AmrImageOperation[];
  readonly requiresFormat?: readonly string[];
  readonly disallowedFormatsWhen?: Readonly<Record<string, readonly string[]>>;
};

const RESERVED_IMAGE_PARAMETER_KEYS = new Set([
  'model',
  'prompt',
  'images',
  'size',
  'output',
  'aspect_ratio',
  'resolution',
  'quality',
]);

const SAFE_NATIVE_PARAM_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

type RawImageParameterSpec = {
  type: 'enum' | 'integer' | 'number' | 'boolean' | 'asset' | 'string';
  values?: string[];
  min?: number;
  max?: number;
  default?: string | number | boolean;
  operations?: AmrImageOperation[];
  requiresFormat?: string[];
  disallowedFormatsWhen?: Record<string, string[]>;
};

function parseRawImageParameterSpec(raw: unknown): RawImageParameterSpec | undefined {
  if (!isRecord(raw)) return undefined;
  const type = raw.type;
  if (
    type !== 'enum'
    && type !== 'integer'
    && type !== 'number'
    && type !== 'boolean'
    && type !== 'asset'
    && type !== 'string'
  ) {
    return undefined;
  }
  const values = Array.isArray(raw.values)
    ? [...new Set(raw.values.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim()))]
    : undefined;
  const min = typeof raw.min === 'number' && Number.isFinite(raw.min) ? raw.min : undefined;
  const max = typeof raw.max === 'number' && Number.isFinite(raw.max) ? raw.max : undefined;
  const defaultValue = typeof raw.default === 'string' || typeof raw.default === 'number' || typeof raw.default === 'boolean'
    ? raw.default
    : undefined;
  const operations = Array.isArray(raw.operations)
    ? [...new Set(raw.operations.filter((op): op is AmrImageOperation => op === 'image_generations' || op === 'image_edits'))]
    : undefined;
  const requiresFormat = Array.isArray(raw.requires_format)
    ? [...new Set(raw.requires_format.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim().toLowerCase()))]
    : undefined;
  let disallowedFormatsWhen: Record<string, string[]> | undefined;
  if (isRecord(raw.disallowed_formats_when)) {
    const parsed: Record<string, string[]> = {};
    for (const [valKey, list] of Object.entries(raw.disallowed_formats_when)) {
      if (!Array.isArray(list)) continue;
      const formats = [...new Set(list.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim().toLowerCase()))];
      if (formats.length) parsed[valKey] = formats;
    }
    if (Object.keys(parsed).length > 0) disallowedFormatsWhen = parsed;
  }
  return {
    type,
    ...(values?.length ? { values } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    ...(operations?.length ? { operations } : {}),
    ...(requiresFormat?.length ? { requiresFormat } : {}),
    ...(disallowedFormatsWhen ? { disallowedFormatsWhen } : {}),
  };
}

function getRawImageParameterMap(nativeOptions: Record<string, unknown> | undefined): Record<string, RawImageParameterSpec> | undefined {
  if (!isRecord(nativeOptions) || !isRecord(nativeOptions.parameters)) return undefined;
  const out: Record<string, RawImageParameterSpec> = {};
  for (const [key, rawSpec] of Object.entries(nativeOptions.parameters)) {
    if (!SAFE_NATIVE_PARAM_KEY_PATTERN.test(key) || RESERVED_IMAGE_PARAMETER_KEYS.has(key)) continue;
    const spec = parseRawImageParameterSpec(rawSpec);
    if (spec) out[key] = spec;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function imageOperationFor(isEdit: boolean): AmrImageOperation {
  return isEdit ? 'image_edits' : 'image_generations';
}

function supportedImageFormatsForSpec(spec: RawImageParameterSpec | undefined): string[] | undefined {
  if (!spec?.values?.length) return undefined;
  const supportedSet = new Set<string>(AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS);
  return spec.values.filter(value => supportedSet.has(value.toLowerCase()));
}

/** True when AMR explicitly declared `key` in `capabilities.parameters` for the active image operation. */
export function hasDeclaredAmrNativeParameter(
  nativeOptions: Record<string, unknown> | undefined,
  key: string,
  isEdit = false,
): boolean {
  const map = getRawImageParameterMap(nativeOptions);
  if (!map || !Object.hasOwn(map, key)) return false;
  const spec = map[key];
  if (spec.type === 'asset') return false;
  const op = imageOperationFor(isEdit);
  return !spec.operations || spec.operations.includes(op);
}

/** Server-published `background` choices from AMR `capabilities.parameters.background`, when present for the active operation. */
export function getAmrPublishedBackgroundValues(
  nativeOptions: Record<string, unknown> | undefined,
  isEdit = false,
): string[] | undefined {
  const map = getRawImageParameterMap(nativeOptions);
  const spec = map && Object.hasOwn(map, 'background') ? map.background : undefined;
  if (!spec || spec.type !== 'enum' || !spec.values?.length) return undefined;
  const op = imageOperationFor(isEdit);
  if (spec.operations && !spec.operations.includes(op)) return undefined;
  return [...spec.values];
}

/**
 * Extract client-executable native parameters published directly by AMR ADR 0005 `GET /api/v1/media/models`:
 *   - Image: `capabilities.parameters` (filtering out `asset`-upload params and unsupported output formats such as `svg`).
 *   - Video: extended capability flags (`supported_output_formats` intersected with `mp4`, `supports_watermark`, `supports_return_last_frame`).
 */
export function parseAmrNativeParameters(
  modality: Modality,
  nativeOptions: Record<string, unknown> | undefined,
  options?: { isEdit?: boolean },
): AmrNativeParameter[] {
  if (!isRecord(nativeOptions)) return [];

  if (modality === 'image') {
    const map = getRawImageParameterMap(nativeOptions);
    if (!map) return [];
    const filterOp = options?.isEdit !== undefined ? imageOperationFor(options.isEdit) : undefined;
    const supportedImageSet = new Set<string>(AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS);
    const modelSupportedFormats = supportedImageFormatsForSpec(map.output_format);
    const allowedFormatSet = modelSupportedFormats
      ? new Set(modelSupportedFormats.map(f => f.toLowerCase()))
      : supportedImageSet;

    const params: AmrNativeParameter[] = [];
    for (const [key, spec] of Object.entries(map)) {
      if (spec.type === 'asset') continue;
      if (filterOp && spec.operations && !spec.operations.includes(filterOp)) continue;

      let values = spec.values;
      let defaultValue = spec.default;
      if (key === 'output_format' && spec.type === 'enum' && values) {
        values = values.filter(v => supportedImageSet.has(v.toLowerCase()));
        if (!values.length) continue;
        if (typeof defaultValue === 'string' && !values.includes(defaultValue)) defaultValue = undefined;
      }
      if (spec.type === 'enum' && !values?.length) continue;

      let requiresFormat = spec.requiresFormat;
      if (requiresFormat?.length) {
        requiresFormat = requiresFormat.filter(fmt => allowedFormatSet.has(fmt));
        if (!requiresFormat.length) continue;
      }

      let disallowedFormatsWhen: Record<string, string[]> | undefined;
      if (spec.disallowedFormatsWhen) {
        const filtered: Record<string, string[]> = {};
        for (const [valKey, formats] of Object.entries(spec.disallowedFormatsWhen)) {
          const kept = formats.filter(fmt => allowedFormatSet.has(fmt));
          if (kept.length) filtered[valKey] = kept;
        }
        if (Object.keys(filtered).length > 0) disallowedFormatsWhen = filtered;
      }

      params.push({
        key,
        type: spec.type,
        ...(values ? { values: [...values] } : {}),
        ...(spec.min !== undefined ? { min: spec.min } : {}),
        ...(spec.max !== undefined ? { max: spec.max } : {}),
        ...(defaultValue !== undefined ? { default: defaultValue } : {}),
        ...(spec.operations ? { operations: [...spec.operations] } : {}),
        ...(requiresFormat ? { requiresFormat: [...requiresFormat] } : {}),
        ...(disallowedFormatsWhen ? { disallowedFormatsWhen } : {}),
      });
    }
    return params;
  }

  if (modality === 'video') {
    const params: AmrNativeParameter[] = [];
    if (Array.isArray(nativeOptions.supported_output_formats)) {
      const supportedVideoSet = new Set<string>(AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS);
      const formats = [...new Set(
        nativeOptions.supported_output_formats
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map(v => v.trim().toLowerCase())
          .filter(v => supportedVideoSet.has(v)),
      )];
      if (formats.length) {
        params.push({ key: 'output_format', type: 'enum', values: formats });
      }
    }
    if (nativeOptions.supports_watermark === true) {
      params.push({ key: 'watermark', type: 'boolean' });
    }
    if (nativeOptions.supports_return_last_frame === true) {
      params.push({ key: 'return_last_frame', type: 'boolean' });
    }
    return params;
  }

  return [];
}

/**
 * Fail-fast local validation for caller-supplied AMR native parameters declared in ADR 0005 `capabilities`.
 * Unknown parameters not declared in `capabilities` are passed through untouched for forward compatibility.
 */
export function validateAmrNativeParameters(
  modelId: string,
  modality: Modality,
  nativeOptions: Record<string, unknown> | undefined,
  parameters: Record<string, unknown>,
  isEdit = false,
): void {
  if (!isRecord(nativeOptions)) return;

  if (modality === 'image') {
    const map = getRawImageParameterMap(nativeOptions);
    if (!map) return;
    const op = imageOperationFor(isEdit);
    const supportedImageSet = new Set<string>(AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS);
    const effectiveFormatRaw = typeof parameters.output_format === 'string'
      ? parameters.output_format.trim().toLowerCase()
      : typeof map.output_format?.default === 'string'
        ? map.output_format.default.trim().toLowerCase()
        : undefined;

    for (const [key, spec] of Object.entries(map)) {
      const value = parameters[key];
      if (value === undefined) continue;

      if (spec.type === 'asset') {
        throw new Error(`Model ${modelId} parameter "${key}" requires an AMR asset upload that is not yet supported by this client.`);
      }
      if (spec.operations && !spec.operations.includes(op)) {
        throw new Error(`Parameter "${key}" is only supported for ${spec.operations.join(', ')} on ${modelId}.`);
      }

      if (key === 'output_format') {
        if (typeof value !== 'string' || !value.trim()) {
          throw new Error(`Invalid output_format for ${modelId}: expected a non-empty string.`);
        }
        const normalized = value.trim().toLowerCase();
        const allowedForClient = supportedImageFormatsForSpec(spec) ?? [...AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS];
        if (!supportedImageSet.has(normalized)) {
          throw new Error(`Unsupported image output_format "${value}" for ${modelId}: this client supports ${allowedForClient.join(', ')} only.`);
        }
        if (spec.values && !spec.values.some(v => v.toLowerCase() === normalized)) {
          throw new Error(`Invalid output_format "${value}" for ${modelId} (allowed: ${allowedForClient.join(', ')}).`);
        }
        continue;
      }

      if (spec.type === 'enum') {
        if (typeof value !== 'string' || (spec.values && !spec.values.includes(value))) {
          throw new Error(`Invalid ${key} for ${modelId}${spec.values ? ` (allowed: ${spec.values.join(', ')})` : ''}.`);
        }
      } else if (spec.type === 'boolean') {
        if (typeof value !== 'boolean') {
          throw new Error(`Invalid ${key} for ${modelId}: expected boolean.`);
        }
      } else if (spec.type === 'string') {
        if (typeof value !== 'string') {
          throw new Error(`Invalid ${key} for ${modelId}: expected string.`);
        }
      } else if (spec.type === 'integer' || spec.type === 'number') {
        const validType = typeof value === 'number' && Number.isFinite(value)
          && (spec.type !== 'integer' || Number.isInteger(value));
        const inBounds = validType
          && (spec.min === undefined || value >= spec.min)
          && (spec.max === undefined || value <= spec.max);
        if (!inBounds) {
          const range = spec.min !== undefined && spec.max !== undefined
            ? ` between ${spec.min} and ${spec.max}`
            : spec.min !== undefined
              ? ` >= ${spec.min}`
              : spec.max !== undefined
                ? ` <= ${spec.max}`
                : '';
          throw new Error(`Invalid ${key} for ${modelId}: expected ${spec.type}${range}.`);
        }
      }

      if (spec.requiresFormat?.length) {
        if (!effectiveFormatRaw || !spec.requiresFormat.includes(effectiveFormatRaw)) {
          throw new Error(`Parameter "${key}" on ${modelId} requires output_format=${spec.requiresFormat.join('|')}.`);
        }
      }

      if (spec.disallowedFormatsWhen && typeof value === 'string' && Object.hasOwn(spec.disallowedFormatsWhen, value)) {
        const disallowed = spec.disallowedFormatsWhen[value];
        if (effectiveFormatRaw && disallowed.includes(effectiveFormatRaw)) {
          throw new Error(`Parameter "${key}=${value}" is not compatible with output_format="${effectiveFormatRaw}" on ${modelId}.`);
        }
      }
    }
    return;
  }

  if (modality === 'video') {
    if (parameters.output_format !== undefined) {
      if (typeof parameters.output_format !== 'string' || !parameters.output_format.trim()) {
        throw new Error(`Invalid output_format for ${modelId}: expected a non-empty string.`);
      }
      const normalized = parameters.output_format.trim().toLowerCase();
      const supportedVideoSet = new Set<string>(AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS);
      if (Array.isArray(nativeOptions.supported_output_formats)) {
        const serverFormats = nativeOptions.supported_output_formats
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map(v => v.trim().toLowerCase());
        const clientAllowed = serverFormats.filter(v => supportedVideoSet.has(v));
        if (!supportedVideoSet.has(normalized)) {
          throw new Error(`Unsupported video output_format "${parameters.output_format}" for ${modelId}: this client supports ${(clientAllowed.length ? clientAllowed : [...AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS]).join(', ')} only.`);
        }
        if (serverFormats.length && !serverFormats.includes(normalized)) {
          throw new Error(`Invalid output_format "${parameters.output_format}" for ${modelId} (allowed: ${clientAllowed.join(', ')}).`);
        }
      }
    }
    if (parameters.watermark !== undefined) {
      if (nativeOptions.supports_watermark === false) {
        throw new Error(`Model ${modelId} does not support parameters.watermark.`);
      }
      if (typeof parameters.watermark !== 'boolean') {
        throw new Error(`Invalid watermark for ${modelId}: expected boolean.`);
      }
    }
    if (parameters.return_last_frame !== undefined) {
      if (nativeOptions.supports_return_last_frame === false) {
        throw new Error(`Model ${modelId} does not support parameters.return_last_frame.`);
      }
      if (typeof parameters.return_last_frame !== 'boolean') {
        throw new Error(`Invalid return_last_frame for ${modelId}: expected boolean.`);
      }
    }
  }
}
