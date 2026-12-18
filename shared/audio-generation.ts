import {
  isAudioGenerationReferenceRole,
  isVideoReferenceRole,
  type AssetReferenceRole,
  type AudioGenerationReferenceRole,
} from './asset-library.ts';
import type { Model } from './gateway.ts';

/**
 * OpenDesign `audio_generations` (Seed Audio 1.5) contract helpers.
 *
 * The `/api/v1/media/audio/generations` body is flat (`additionalProperties: false`) and has no
 * `parameters` wrapper for its named inputs. Mode rules below come from the Seed Audio 1.5 section
 * of the OpenDesign media documentation (documented, not live-verified); they run as a free local
 * preflight before any reference upload or paid submit.
 */

export const AUDIO_GENERATION_SUBTITLE_FILES = [
  'subtitles.srt',
  'subtitles.jsonl',
  'subtitles_source.srt',
  'subtitles_source.jsonl',
] as const;
export type AudioGenerationSubtitleFile = typeof AUDIO_GENERATION_SUBTITLE_FILES[number];

export const AUDIO_GENERATION_INCLUDE_VALUES = ['video_url', ...AUDIO_GENERATION_SUBTITLE_FILES] as const;
export const AUDIO_GENERATION_OUTPUT_FORMATS = ['wav', 'mp3', 'ogg_opus'] as const;
export const AUDIO_GENERATION_SAMPLE_RATES = [8000, 16000, 24000, 32000, 44100, 48000] as const;
export const AUDIO_GENERATION_TARGET_LANGUAGES = [
  'zh', 'en', 'ja', 'ko', 'de', 'fr', 'pt-BR', 'th', 'id', 'vi', 'ms', 'fil', 'it', 'ru', 'nl', 'pl',
  'tr', 'sv', 'es-ES', 'es-MX', 'ar', 'pt-PT', 'fi', 'da', 'no', 'cs', 'hu', 'el', 'ro', 'hi',
] as const;
export const AUDIO_GENERATION_DIALOGUE_ENHANCEMENT = ['off', 'low', 'medium', 'high'] as const;

const AUDIO_CONFIG_KEYS = ['speech_rate', 'loudness_rate', 'pitch_rate', 'sample_rate'] as const;
const RATE_KEYS = ['speech_rate', 'loudness_rate', 'pitch_rate'] as const;
const GENERATION_PARAMETER_KEYS = ['output_format', 'audio_config', 'dubbing_config', 'include', 'reference_speakers', 'parameters'] as const;
const FLAT_ASSET_PARAMETER_KEYS = [
  'reference_image_asset_id',
  'reference_audio_asset_ids',
  'reference_video_asset_id',
  'dubbing_video_asset_id',
  'separate_audio_asset_id',
] as const;

const MAX_PROMPT_CHARS = 12_000;
const DEFAULT_MAX_VOICE_REFERENCES = 6;

export type AudioGenerationReference = {
  role?: AssetReferenceRole;
  mimeType?: string;
  modality?: string;
  assetId?: string;
};

export type AudioGenerationModel = Pick<Model, 'modelId' | 'nativeOptions'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function maxVoiceReferences(model: AudioGenerationModel): number {
  const raw = model.nativeOptions?.max_voice_references;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_MAX_VOICE_REFERENCES;
}

/** Maximum simultaneous local references (one reference video plus up to six audio/speaker inputs). */
export function audioGenerationReferenceLimit(model: AudioGenerationModel): number {
  return maxVoiceReferences(model) + 1;
}

function referenceModality(reference: AudioGenerationReference): 'image' | 'video' | 'audio' | undefined {
  if (reference.modality !== undefined) {
    if (reference.modality === 'image' || reference.modality === 'video' || reference.modality === 'audio') return reference.modality;
    throw new Error(`Audio generation references cannot use ${String(reference.modality)} media.`);
  }
  const mime = typeof reference.mimeType === 'string' ? reference.mimeType.toLowerCase() : '';
  if (!mime) return undefined;
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  throw new Error(`Audio generation references cannot use ${mime} media.`);
}

function resolveReferenceRole(reference: AudioGenerationReference, allowUnresolved: boolean): AudioGenerationReferenceRole | undefined {
  const modality = referenceModality(reference);
  const role = reference.role;
  if (role !== undefined && isVideoReferenceRole(role)) {
    throw new Error(
      `Audio generation does not accept the "${role}" reference role; use reference_image, reference_audio, reference_video, dubbing_video, or separate_audio.`,
    );
  }
  if (role !== undefined && !isAudioGenerationReferenceRole(role)) {
    throw new Error(`Unsupported audio generation reference role: ${String(role)}.`);
  }
  if (role !== undefined) {
    const expected = role === 'reference_image'
      ? 'image'
      : role === 'reference_audio' || role === 'separate_audio'
        ? 'audio'
        : 'video';
    if (modality && modality !== expected) {
      throw new Error(`Audio generation reference role ${role} requires ${expected} media (got ${modality}).`);
    }
    return role as AudioGenerationReferenceRole;
  }
  if (modality === 'image') return 'reference_image';
  if (modality === 'audio') return 'reference_audio';
  if (modality === 'video') {
    throw new Error('Audio generation video references require an explicit role: reference_video or dubbing_video.');
  }
  if (allowUnresolved) return undefined;
  throw new Error('Audio generation references require an explicit role or a known media type.');
}

/** Resolve every reference to one flat `/audio/generations` asset slot and enforce role/count rules. */
export function resolveAudioGenerationReferenceRoles(
  model: AudioGenerationModel,
  references: readonly AudioGenerationReference[],
  allowUnresolved = false,
): AudioGenerationReferenceRole[] {
  const resolved = references.map(reference => resolveReferenceRole(reference, allowUnresolved));
  const roles = resolved.filter((role): role is AudioGenerationReferenceRole => role !== undefined);
  const count = (role: AudioGenerationReferenceRole) => roles.filter(item => item === role).length;
  for (const role of ['reference_image', 'reference_video', 'dubbing_video', 'separate_audio'] as const) {
    if (count(role) > 1) throw new Error(`Audio generation accepts at most one ${role} reference.`);
  }
  const maxVoice = maxVoiceReferences(model);
  if (count('reference_audio') > maxVoice) {
    throw new Error(`Audio generation accepts at most ${maxVoice} reference_audio inputs.`);
  }
  return roles;
}

function validateInclude(parameters: Record<string, unknown>): AudioGenerationSubtitleFile[] {
  const include = parameters.include;
  if (include === undefined) return [];
  if (!Array.isArray(include) || !include.every(item => typeof item === 'string')) {
    throw new Error('parameters.include must be an array of include values.');
  }
  if (include.length > 8) throw new Error('parameters.include accepts at most 8 items.');
  for (const item of include) {
    if (!(AUDIO_GENERATION_INCLUDE_VALUES as readonly string[]).includes(item)) {
      throw new Error(`Unsupported parameters.include value "${item}" (allowed: ${AUDIO_GENERATION_INCLUDE_VALUES.join(', ')}).`);
    }
  }
  return [...new Set(include.filter((item): item is AudioGenerationSubtitleFile =>
    (AUDIO_GENERATION_SUBTITLE_FILES as readonly string[]).includes(item)))];
}

/** Subtitle files requested through `parameters.include`; other include values are not task files. */
export function audioGenerationSubtitleFiles(parameters: Record<string, unknown>): AudioGenerationSubtitleFile[] {
  return validateInclude(parameters);
}

function validateAudioConfig(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('parameters.audio_config must be an object.');
  for (const key of Object.keys(raw)) {
    if (!(AUDIO_CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new Error(`Unsupported parameters.audio_config.${key}.`);
    }
  }
  for (const key of ['speech_rate', 'loudness_rate'] as const) {
    const value = raw[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < -50 || value > 100)) {
      throw new Error(`parameters.audio_config.${key} must be an integer between -50 and 100.`);
    }
  }
  const pitch = raw.pitch_rate;
  if (pitch !== undefined && (typeof pitch !== 'number' || !Number.isInteger(pitch) || pitch < -12 || pitch > 12)) {
    throw new Error('parameters.audio_config.pitch_rate must be an integer between -12 and 12.');
  }
  const sampleRate = raw.sample_rate;
  if (sampleRate !== undefined && !(AUDIO_GENERATION_SAMPLE_RATES as readonly number[]).includes(sampleRate as number)) {
    throw new Error(`parameters.audio_config.sample_rate must be one of ${AUDIO_GENERATION_SAMPLE_RATES.join(', ')}.`);
  }
  return raw;
}

function validateDubbingConfig(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('parameters.dubbing_config must be an object.');
  const target = raw.target_language;
  if (target === undefined) throw new Error('parameters.dubbing_config.target_language is required.');
  if (typeof target !== 'string' || !(AUDIO_GENERATION_TARGET_LANGUAGES as readonly string[]).includes(target)) {
    throw new Error(`parameters.dubbing_config.target_language must be one of ${AUDIO_GENERATION_TARGET_LANGUAGES.join(', ')}.`);
  }
  const enhancement = raw.dialogue_enhancement;
  if (enhancement !== undefined && (typeof enhancement !== 'string' || !(AUDIO_GENERATION_DIALOGUE_ENHANCEMENT as readonly string[]).includes(enhancement))) {
    throw new Error(`parameters.dubbing_config.dialogue_enhancement must be one of ${AUDIO_GENERATION_DIALOGUE_ENHANCEMENT.join(', ')}.`);
  }
  if (raw.glossaries !== undefined) {
    if (!Array.isArray(raw.glossaries) || raw.glossaries.length > 20) {
      throw new Error('parameters.dubbing_config.glossaries must be an array of at most 20 entries.');
    }
    for (const entry of raw.glossaries) {
      if (!isRecord(entry) || typeof entry.source !== 'string' || !entry.source.trim()
        || (entry.target !== undefined && typeof entry.target !== 'string')) {
        throw new Error('Each parameters.dubbing_config.glossaries entry must be { source, target? } with a non-empty source.');
      }
    }
  }
  if (raw.custom_subtitle !== undefined) {
    const custom = raw.custom_subtitle;
    if (!isRecord(custom) || custom.format !== 'srt' || typeof custom.url !== 'string' || !custom.url.trim()) {
      throw new Error('parameters.dubbing_config.custom_subtitle must be { format: "srt", url }.');
    }
  }
  if (raw.glossaries !== undefined && raw.custom_subtitle !== undefined) {
    throw new Error('parameters.dubbing_config.glossaries and custom_subtitle are mutually exclusive.');
  }
  const speakerNum = raw.speaker_num;
  if (speakerNum !== undefined && (typeof speakerNum !== 'number' || !Number.isInteger(speakerNum) || speakerNum <= 0)) {
    throw new Error('parameters.dubbing_config.speaker_num must be a positive integer.');
  }
  if (raw.trim_silence !== undefined && typeof raw.trim_silence !== 'boolean') {
    throw new Error('parameters.dubbing_config.trim_silence must be a boolean.');
  }
  return raw;
}

/**
 * Free preflight for `audio_generations` requests: published schema values plus the documented
 * Seed Audio mode exclusions. Returns the resolved reference roles so callers can reuse them.
 */
export function validateAudioGenerationRequest(
  model: AudioGenerationModel,
  parameters: Record<string, unknown>,
  prompt: string | undefined,
  references: readonly AudioGenerationReference[] = [],
  options: { allowUnresolved?: boolean } = {},
): AudioGenerationReferenceRole[] {
  if (!isRecord(parameters)) throw new Error('parameters must be an object.');
  for (const key of Object.keys(parameters)) {
    if ((FLAT_ASSET_PARAMETER_KEYS as readonly string[]).includes(key)) {
      throw new Error(`Use pinned references with roles instead of parameters.${key}.`);
    }
    if (key === 'model' || key === 'prompt') throw new Error(`parameters.${key} is not supported; use the named ${key} input.`);
    if (!(GENERATION_PARAMETER_KEYS as readonly string[]).includes(key)) {
      throw new Error(`Unsupported audio generation parameter: ${key}.`);
    }
  }
  const unresolved = Boolean(options.allowUnresolved)
    && references.some(reference => !reference.role && referenceModality(reference) === undefined);
  const roles = resolveAudioGenerationReferenceRoles(model, references, Boolean(options.allowUnresolved));
  const has = (role: AudioGenerationReferenceRole) => roles.includes(role);

  const outputFormat = parameters.output_format;
  if (outputFormat !== undefined) {
    if (typeof outputFormat !== 'string' || !(AUDIO_GENERATION_OUTPUT_FORMATS as readonly string[]).includes(outputFormat)) {
      if (outputFormat === 'pcm') {
        throw new Error('parameters.output_format "pcm" is not supported; use "wav", "mp3" or "ogg_opus".');
      }
      throw new Error(`parameters.output_format must be one of ${AUDIO_GENERATION_OUTPUT_FORMATS.join(', ')}.`);
    }
  }
  const audioConfig = validateAudioConfig(parameters.audio_config);
  const dubbingConfig = validateDubbingConfig(parameters.dubbing_config);
  const subtitleFiles = validateInclude(parameters);

  let speakers: string[] = [];
  if (parameters.reference_speakers !== undefined) {
    const raw = parameters.reference_speakers;
    if (!Array.isArray(raw) || raw.length === 0 || !raw.every(item => typeof item === 'string' && item.trim())) {
      throw new Error('parameters.reference_speakers must be a non-empty array of speaker IDs.');
    }
    speakers = raw as string[];
    const maxVoice = maxVoiceReferences(model);
    if (speakers.length > maxVoice) {
      throw new Error(`parameters.reference_speakers accepts at most ${maxVoice} speaker IDs.`);
    }
  }
  const audioReferenceCount = roles.filter(role => role === 'reference_audio').length;
  const maxVoice = maxVoiceReferences(model);
  if (audioReferenceCount + speakers.length > maxVoice) {
    throw new Error(`reference_audio plus reference_speakers exceed the model's ${maxVoice} voice references.`);
  }
  if (parameters.parameters !== undefined && !isRecord(parameters.parameters)) {
    throw new Error('parameters.parameters must be an object.');
  }

  const promptText = typeof prompt === 'string' ? prompt.trim() : '';
  const rates = RATE_KEYS.filter(key => audioConfig[key] !== undefined);
  const dubbing = has('dubbing_video');
  if (dubbing) {
    const conflicts = [
      ...(has('reference_image') ? ['reference_image'] : []),
      ...(audioReferenceCount > 0 ? ['reference_audio'] : []),
      ...(speakers.length > 0 ? ['reference_speakers'] : []),
      ...(has('reference_video') ? ['reference_video'] : []),
      ...(has('separate_audio') ? ['separate_audio'] : []),
    ];
    if (conflicts.length) throw new Error(`Video dubbing cannot be combined with ${conflicts.join(', ')}.`);
    if (promptText) throw new Error('Video dubbing does not accept a prompt; omit prompt for dubbing.');
    if (typeof dubbingConfig.target_language !== 'string') {
      throw new Error('Video dubbing requires parameters.dubbing_config.target_language.');
    }
    if (rates.length) throw new Error(`Video dubbing does not accept ${rates.map(key => `audio_config.${key}`).join(', ')}.`);
  } else {
    if (!promptText && !unresolved) throw new Error('Audio generation requires a non-empty prompt unless dubbing video is set.');
    if (promptText.length > MAX_PROMPT_CHARS) {
      throw new Error(`Audio generation prompt must be at most ${MAX_PROMPT_CHARS} characters.`);
    }
    if (has('separate_audio')) {
      const conflicts = [
        ...(has('reference_image') ? ['reference_image'] : []),
        ...(audioReferenceCount > 0 ? ['reference_audio'] : []),
        ...(speakers.length > 0 ? ['reference_speakers'] : []),
        ...(has('reference_video') ? ['reference_video'] : []),
      ];
      if (conflicts.length) throw new Error(`Audio separation cannot be combined with ${conflicts.join(', ')}.`);
      if (rates.length) throw new Error(`Audio separation does not accept ${rates.map(key => `audio_config.${key}`).join(', ')}.`);
    }
    if (has('reference_image')) {
      const conflicts = [
        ...(audioReferenceCount > 0 ? ['reference_audio'] : []),
        ...(speakers.length > 0 ? ['reference_speakers'] : []),
        ...(has('reference_video') ? ['reference_video'] : []),
      ];
      if (conflicts.length) throw new Error(`Reference image cannot be combined with ${conflicts.join(', ')}.`);
    }
  }
  if (outputFormat === 'ogg_opus' && audioConfig.sample_rate !== undefined && audioConfig.sample_rate !== 48000) {
    throw new Error('parameters.output_format "ogg_opus" requires parameters.audio_config.sample_rate 48000.');
  }
  void subtitleFiles;
  return roles;
}

function copyPublishedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => (isRecord(item) ? { ...item } : item));
  if (isRecord(value)) return { ...value };
  return value;
}

/**
 * Build the flat `/api/v1/media/audio/generations` body from validated parameters and uploaded
 * references. Omitted prompt (video dubbing) is not sent; speakers are passed verbatim, never uploaded.
 */
export function buildAudioGenerationBody(
  model: AudioGenerationModel,
  prompt: string | undefined,
  parameters: Record<string, unknown>,
  uploaded: readonly AudioGenerationReference[],
): Record<string, unknown> {
  validateAudioGenerationRequest(model, parameters, prompt, uploaded);
  const roles = resolveAudioGenerationReferenceRoles(model, uploaded);
  const body: Record<string, unknown> = { model: model.modelId };
  const promptText = typeof prompt === 'string' ? prompt.trim() : '';
  if (promptText) body.prompt = promptText;
  for (const key of GENERATION_PARAMETER_KEYS) {
    if (parameters[key] !== undefined) body[key] = copyPublishedValue(parameters[key]);
  }
  uploaded.forEach((reference, index) => {
    const role = roles[index];
    const assetId = reference.assetId;
    if (typeof assetId !== 'string' || !assetId) throw new Error('Audio generation reference is missing its uploaded asset ID.');
    if (role === 'reference_image') body.reference_image_asset_id = assetId;
    else if (role === 'reference_video') body.reference_video_asset_id = assetId;
    else if (role === 'dubbing_video') body.dubbing_video_asset_id = assetId;
    else if (role === 'separate_audio') body.separate_audio_asset_id = assetId;
    else if (role === 'reference_audio') {
      const current = body.reference_audio_asset_ids;
      body.reference_audio_asset_ids = Array.isArray(current) ? [...(current as string[]), assetId] : [assetId];
    }
  });
  return body;
}
