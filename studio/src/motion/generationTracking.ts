// Reports for the image/video generation page (/create/<scene>): the gallery of generations, the composer's
// capability, model and parameter controls, the Generate click and each submitted job's final result.
// Follows the page_name + area + element convention; every click carries the Studio, scene and current model as catalogue ids.
// Prompts, search words and model display names never leave the browser — only ids, counts and fixed enums.
import { mediaGenerationAspectRatios, mediaGenerationErrorCodes, mediaGenerationResolutions } from '../../../tracking/tool-field-enums.ts';
import type { GenerationJob, Model } from '../../../shared/gateway';
import { MEDIA_SHOWCASE_HUB_TARGETS } from './mediaHubTargets';
import { modelFields, send, slugField, type Fields } from './reporting';

type Click = Fields<'ui_click'>;
type Modality = Fields<'asset_generation_job_result'>['modality'];
/** A media type from the composer or a job; anything unexpected is left out. (pageTracking reuses parameterFields, so this module stays independent of it.) */
const modalityField = (value: unknown): { modality?: Modality } => value === 'image' || value === 'video' || value === 'audio' ? { modality: value } : {};
type Aspect = NonNullable<Click['aspect']>;
type Resolution = NonNullable<Click['resolution']>;
export type GenerationJobErrorCategory = NonNullable<Fields<'asset_generation_job_result'>['error_category']>;
export type GenerationSubmitFailure = NonNullable<Fields<'asset_generation_submit_result'>['failure_reason']>;
type ErrorCode = NonNullable<Fields<'asset_generation_job_result'>['error_code']>;

/**
 * Where the page is: the Studio and scene, the model the composer currently has selected (`provider:modelId`), and the
 * entry_id of this (scene, model) view. As on the Year-End touchpoints (#815), the composer exposure, every click and the
 * submit / job results carry the same entry_id, so one funnel joins exposure → click → result.
 */
export type GenerationContext = { studio?: string; scene?: string; model?: string | null; entryId?: string; modality?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const entryField = (entryId: string | undefined) => (entryId && UUID.test(entryId) ? { entry_id: entryId } : {});
/**
 * The model hub a catalogue model belongs to (`happywan` for HappyWan and HappyWan Lite), from the hub's primary model
 * pattern, so generation events join the hub's own page view and clicks by `hub_id`. Other models carry no hub.
 */
export function hubField(modelKey: string | null | undefined): { hub_id?: string } {
  const { model_id } = modelFields(modelKey);
  if (!model_id) return {};
  const hub = MEDIA_SHOWCASE_HUB_TARGETS.find(target => target.primaryModelPattern.test(model_id));
  return hub ? slugField('hub_id', hub.id) : {};
}
const contextFields = (context: GenerationContext) => ({
  page_name: 'creative_studio' as const, ...slugField('studio_id', context.studio), ...slugField('scene_id', context.scene), ...modelFields(context.model),
  ...hubField(context.model), ...entryField(context.entryId), ...modalityField(context.modality),
});
/** A fresh entry_id for a new (scene, model) view. */
export const newEntryId = () => crypto.randomUUID();

/** An aspect ratio as reported: one of the fixed ratios, `auto`, or `other`. */
export function aspectField(value: unknown): { aspect?: Aspect } {
  if (typeof value !== 'string' || !value.trim()) return {};
  const normalized = value.trim().toLowerCase();
  // Video models such as HappyWan call their follow-the-input ratio `adaptive`: the same choice as `auto`.
  if (normalized === 'adaptive') return { aspect: 'auto' };
  return { aspect: (mediaGenerationAspectRatios as readonly string[]).includes(normalized) ? normalized as Aspect : 'other' };
}
/** A resolution as reported: one of the fixed tiers, `auto`, or `other`. */
export function resolutionField(value: unknown): { resolution?: Resolution } {
  if (typeof value !== 'string' || !value.trim()) return {};
  const normalized = value.trim().toLowerCase();
  return { resolution: (mediaGenerationResolutions as readonly string[]).includes(normalized) ? normalized as Resolution : 'other' };
}
/**
 * A video's requested length. A positive number of seconds is `duration_sec`; the model's automatic length is
 * `duration_auto: true` without seconds. HappyWan publishes `-1` among its durations for "automatic", so `-1` (and any
 * other value ≤ 0, or the string `auto`) is reported as automatic instead of being sent as a negative length or dropped.
 */
export function durationFields(value: unknown): Pick<Click, 'duration_sec' | 'duration_auto'> {
  const seconds = typeof value === 'string' && value.trim() ? (value.trim().toLowerCase() === 'auto' ? -1 : Number(value)) : value;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return {};
  if (seconds <= 0) return { duration_auto: true };
  return { duration_sec: Math.min(3600, Math.round(seconds)) };
}
/** The aspect, resolution and (video) duration a request or job carries, wherever the model keeps them. */
export function parameterFields(parameters: Record<string, unknown> | undefined) {
  if (!parameters || typeof parameters !== 'object') return {};
  const output = parameters.output && typeof parameters.output === 'object' && !Array.isArray(parameters.output) ? parameters.output as Record<string, unknown> : undefined;
  return { ...aspectField(parameters.aspect_ratio ?? parameters.ratio ?? output?.aspect_ratio), ...resolutionField(parameters.resolution ?? output?.resolution ?? parameters.size),
    ...durationFields(parameters.duration ?? output?.duration) };
}
const shapeKeys = ['aspect_ratio', 'ratio', 'resolution', 'size', 'duration'] as const;
/**
 * Request parameters with the model's own aspect/resolution defaults beneath them, so an untouched control is still reported.
 * The model's saved defaults win; then `options`, the active option set when it differs from the base one (e.g. the edit options
 * once a reference is attached).
 */
export function withShapeDefaults(model: Pick<Model, 'defaults' | 'generationOptions'> | null | undefined, parameters: Record<string, unknown> | undefined,
  options: Model['generationOptions'] = model?.generationOptions): Record<string, unknown> | undefined {
  if (!model) return parameters;
  // A shape the request sets inside `output` wins over the model's top-level default, which parameterFields would read first.
  const output = parameters?.output && typeof parameters.output === 'object' && !Array.isArray(parameters.output) ? parameters.output as Record<string, unknown> : undefined;
  const setInOutput = (key: typeof shapeKeys[number]) => key === 'aspect_ratio' || key === 'ratio' ? output?.aspect_ratio !== undefined : output?.[key === 'size' ? 'resolution' : key] !== undefined;
  const defaults: Record<string, unknown> = {};
  for (const key of shapeKeys) {
    if (setInOutput(key)) continue;
    const value = model.defaults?.[key] ?? options?.fields.find(field => field.key === key)?.default ?? model.generationOptions?.fields.find(field => field.key === key)?.default;
    if (value !== undefined) defaults[key] = value;
  }
  return { ...defaults, ...parameters };
}
/** Prompt length as a bucket; the text itself is never reported. */
export function promptLengthBucket(prompt: string): NonNullable<Click['prompt_length_bucket']> {
  const length = prompt.trim().length;
  return length === 0 ? '0' : length <= 20 ? '1-20' : length <= 100 ? '21-100' : length <= 500 ? '101-500' : '501+';
}
const capabilityField = (key: 'capability_id' | 'from_capability_id', value: string | undefined) => slugField(key, value);
const fromModelField = (key: string | null | undefined) => {
  const { model_id } = modelFields(key);
  return model_id ? { from_model_id: model_id } : {};
};

// ---------- Gallery (area asset_gallery) ----------
type GalleryElement = Extract<Click['element'], 'gallery_tab' | 'search_open' | 'search_submit' | 'filter_open' | 'filter_select' | 'filter_reset' | 'sort_change' | 'density_change'
  | 'open_preview' | 'download_asset' | 'zoom_preview' | 'preview_previous' | 'preview_next' | 'switch_version' | 'reuse_prompt' | 'use_as_reference' | 'use_first_frame' | 'continue_last_frame'>;
export type GalleryFields = Pick<Click, 'gallery_tab' | 'has_query' | 'result_count' | 'filter_type' | 'filter_value' | 'filter_model_id' | 'gallery_sort' | 'density' | 'position' | 'aspect' | 'expanded'>
  & { modality?: unknown };

export function reportGalleryClick(context: GenerationContext, element: GalleryElement, fields: GalleryFields = {}) {
  const { modality, ...rest } = fields;
  send('ui_click', { ...contextFields(context), area: 'asset_gallery', element, ...rest, ...modalityField(modality) });
}
/** A gallery model filter option, reported as the catalogue model id (never its display name); `all` clears it. */
/** `null` clears the model filter; `undefined` is a model the catalogue no longer lists, reported without an id rather than as `all`. */
export function galleryModelFilterFields(modelKey: string | null | undefined): Pick<Click, 'filter_type' | 'filter_value' | 'filter_model_id'> {
  if (modelKey === null) return { filter_type: 'model', filter_value: 'all' };
  if (!modelKey) return { filter_type: 'model' };
  const { model_id } = modelFields(modelKey);
  return { filter_type: 'model', ...(model_id ? { filter_model_id: model_id } : {}) };
}

// ---------- Composer (area asset_create; model dropdown model_picker; parameter controls generation_params) ----------
/** The composer's exposure: once per (scene, model) view, opening the entry_id its clicks and results carry. */
export function reportComposerView(context: GenerationContext, details: { capability?: string; modality?: unknown }) {
  send('surface_view', { ...contextFields(context), area: 'asset_create', element: 'composer', ...capabilityField('capability_id', details.capability), ...modalityField(details.modality) });
}
export function reportCapabilitySwitch(context: GenerationContext, from: string | undefined, to: string) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'capability_switch', ...capabilityField('from_capability_id', from), ...capabilityField('capability_id', to) });
}
/** The capability tab's hover guide (surface_view, element `guide`); callers report it once per capability per composer view. */
export function reportCapabilityGuideView(context: GenerationContext, capability: string) {
  send('surface_view', { ...contextFields(context), area: 'asset_create', element: 'guide', ...capabilityField('capability_id', capability) });
}
/**
 * Image page guidance clicks. `guide_fill_example` fills the hovered capability's example (`capability_id` is that capability),
 * `try_prompt` a "Try:" chip, `idea_select` / `use_example` the curated idea deck. `position` is the example's 1-based index.
 */
export function reportGuidanceClick(context: GenerationContext, element: 'guide_fill_example' | 'try_prompt' | 'idea_select' | 'use_example',
  details: { capability?: string; position?: number } = {}) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element, ...capabilityField('capability_id', details.capability ?? context.scene),
    ...(details.position !== undefined && Number.isInteger(details.position) && details.position > 0 ? { position: details.position } : {}) });
}
/** The image dock's collapse handle beside the capability tabs (`expanded: false`) and the collapsed pill that reopens it (`expanded: true`). */
export function reportComposerToggle(context: GenerationContext, expanded: boolean) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'composer_toggle', expanded });
}
export function reportModelPickerOpen(context: GenerationContext) {
  send('ui_click', { ...contextFields(context), area: 'model_picker', element: 'model_picker_open' });
}
/** `model_id` is the newly chosen model; `from_model_id` the one it replaced. */
export function reportModelSelect(context: GenerationContext, from: string | null | undefined, to: string) {
  send('ui_click', { ...contextFields({ ...context, model: to }), area: 'model_picker', element: 'model_select', ...fromModelField(from) });
}
export function reportAspectSelect(context: GenerationContext, value: unknown) {
  const field = aspectField(value);
  if (!field.aspect) return;
  send('ui_click', { ...contextFields(context), area: 'generation_params', element: 'aspect_select', ...field });
}
/** `blocked` is a locked tier the plan does not include: the click opened the resolution gate instead of changing it. */
export function reportResolutionSelect(context: GenerationContext, value: unknown, blocked: boolean) {
  const field = resolutionField(value);
  if (!field.resolution) return;
  send('ui_click', { ...contextFields(context), area: 'generation_params', element: 'resolution_select', ...field, blocked });
}
/** A video's length in the parameter strip; `-1` (HappyWan's automatic length) is reported as `duration_auto`. */
export function reportDurationSelect(context: GenerationContext, value: unknown) {
  const field = durationFields(value);
  if (!Object.keys(field).length) return;
  send('ui_click', { ...contextFields(context), area: 'generation_params', element: 'duration_select', ...field });
}
type ReferenceRole = NonNullable<Click['reference_role']>;
/** The video sidebar's Reference / Frames tabs: whether people drive a video with free references or first / end frames. */
export function reportReferenceModeSwitch(context: GenerationContext, mode: 'reference' | 'frames') {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'reference_mode_switch', reference_mode: mode });
}
/**
 * An add-media slot in the video sidebar: a free reference, the first frame or the end frame. `reference_count` is how many
 * the draft already holds, so a click on a full slot (the plan's or model's limit) can be told apart.
 */
export function reportReferenceAdd(context: GenerationContext, role: ReferenceRole, referenceCount: number) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'reference_add', reference_role: role, reference_count: referenceCount });
}
export function reportReferenceClear(context: GenerationContext, referenceCount: number) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'reference_clear', reference_count: referenceCount });
}
/** `pointer` or `keyboard`, from the click's detail (0 when Enter or Space activated the control), as on the Year-End touchpoints. */
export const interactionMethod = (event: { detail: number }) => (event.detail === 0 ? 'keyboard' as const : 'pointer' as const);
/** Every Generate click, before any sign-in, plan, resolution or validation gate, so it can be compared with submit results. */
export function reportGenerateClick(context: GenerationContext, details: { capability?: string; parameters?: Record<string, unknown>; referenceCount: number; prompt: string; batchCount?: number; modality?: unknown; method?: 'pointer' | 'keyboard' }) {
  send('ui_click', { ...contextFields(context), area: 'asset_create', element: 'generate_click', ...capabilityField('capability_id', details.capability),
    ...(details.method ? { interaction_method: details.method } : {}),
    ...parameterFields(details.parameters), reference_count: details.referenceCount, prompt_length_bucket: promptLengthBucket(details.prompt),
    ...(details.batchCount ? { batch_count: details.batchCount } : {}), ...modalityField(details.modality) });
}

// ---------- Submit failure and job results ----------
/**
 * Why a generation request was refused, from the monetization gate it opened (if any) and the gateway's HTTP status / code.
 * The error message is never inspected for reporting beyond what the gate classifier already does.
 */
export function submitFailureReason(error: unknown, gateKind?: 'plan' | 'balance' | 'concurrency' | 'resolution' | null): GenerationSubmitFailure {
  if (gateKind === 'plan') return 'plan_gate';
  if (gateKind === 'balance') return 'balance_gate';
  if (gateKind === 'concurrency') return 'concurrency_gate';
  const candidate = error && typeof error === 'object' ? error as { status?: unknown; code?: unknown; name?: unknown } : {};
  const status = typeof candidate.status === 'number' ? candidate.status : undefined;
  const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : '';
  if (code === 'account_signed_out' || status === 401) return 'signed_out';
  if (status === 429 || code.includes('rate_limit')) return 'rate_limited';
  if (status !== undefined && status >= 500) return 'server_error';
  if (status !== undefined && status >= 400) return 'invalid_request';
  if (status === undefined && error instanceof TypeError) return 'network';
  return 'other';
}

const ERROR_CATEGORY: Record<string, GenerationJobErrorCategory> = {
  // The model provider refused or could not serve the request (e.g. Nano Banana's own safety, parameter or capacity limits).
  CONTENT_BLOCKED: 'provider_content_policy',
  INVALID_REQUEST: 'provider_unsupported_param',
  TIMEOUT: 'provider_timeout', GENERATION_TIMED_OUT: 'provider_timeout',
  RATE_LIMITED: 'provider_rate_limit',
  UPSTREAM_5XX: 'provider_other', REMOTE_FAILED: 'provider_other', PROVIDER_ERROR: 'provider_other', PROVIDER_UNAVAILABLE: 'provider_other',
  EMPTY_OUTPUT: 'provider_other', INVALID_MEDIA: 'provider_other',
  // The account cannot pay for this generation.
  BALANCE_LOW: 'quota_insufficient', PLAN_NOT_ENTITLED: 'quota_insufficient',
  // Moving bytes between the user, our service and the provider.
  NETWORK_ERROR: 'network', UPLOAD_FAILED: 'network', DOWNLOAD_FAILED: 'network',
  // Our side: credentials, configuration, the local runtime, saving the result, or an interrupted worker.
  AUTH_REJECTED: 'internal', CONFIG_CHANGED: 'internal', NATIVE_RUNTIME_MISSING: 'internal', WORKER_INTERRUPTED: 'internal',
  SAVE_FAILED: 'internal', SAVE_UNAVAILABLE: 'internal',
};
/** Who a failed job is on. A missing or unknown code has no reliable signal and counts as provider_other. */
export function jobErrorCategory(code: string | undefined): GenerationJobErrorCategory {
  return (code && ERROR_CATEGORY[code]) || 'provider_other';
}
const errorCodeField = (code: string | undefined): { error_code?: ErrorCode } => {
  const normalized = code === 'GENERATION_TIMED_OUT' ? 'TIMEOUT' : code;
  return normalized && (mediaGenerationErrorCodes as readonly string[]).includes(normalized) ? { error_code: normalized as ErrorCode } : {};
};

export const terminalJob = (job: Pick<GenerationJob, 'state'>) => job.state === 'completed' || job.state === 'failed' || job.state === 'cancelled';

/** The final state of a job submitted from this page view. A failure carries the error category and the gateway's error code. */
export function reportGenerationJobResult(context: Omit<GenerationContext, 'model'>, job: GenerationJob) {
  if (!terminalJob(job)) return;
  const field = modalityField(job.modality);
  if (!field.modality) return;
  const code = job.errorCode ?? job.lastErrorCode;
  send('asset_generation_job_result', { ...contextFields({ ...context, model: job.model?.id }), modality: field.modality, ...(/^[0-9a-f-]{36}$/i.test(job.id) ? { job_id: job.id } : {}),
    outcome: job.state as 'completed' | 'failed' | 'cancelled', duration_ms: Math.max(0, Math.round((job.updatedAt ?? 0) - (job.createdAt ?? 0))),
    ...capabilityField('capability_id', job.capabilityId), ...parameterFields(withShapeDefaults(job.model, job.parameters)),
    ...(job.state === 'failed' ? { error_category: jobErrorCategory(code), ...errorCodeField(code) } : {}) });
}
