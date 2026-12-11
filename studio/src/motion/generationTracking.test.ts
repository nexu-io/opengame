import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import { mediaGenerationErrorCodes } from '../../../tracking/tool-field-enums.ts';
import type { GenerationJob, Model } from '../../../shared/gateway';

const sent: { event: string; properties: Record<string, unknown> }[] = [];
vi.mock('./tracking', () => ({ trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => { sent.push({ event, properties }); return 'queued'; }) }));
const tracking = await import('./generationTracking');
beforeAll(async () => { await (await import('./reporting')).loadReportingTransport(); });
beforeEach(() => { sent.length = 0; });
const context = { studio: 'design', scene: 'text-to-image', model: 'account:nano-banana-3' };
const expectAdmitted = () => { for (const row of sent) expect(validProperties(studioEvents, row.event, row.properties), `${row.event} ${JSON.stringify(row.properties)}`).toBe(true); };
const model: Model = { id: 'account:nano-banana-3-lite', provider: 'account', modelId: 'nano-banana-3-lite', label: 'Nano Banana 3 Lite', modality: 'image', source: 'live', mode: 'text-to-image' };
const job = (changes: Partial<GenerationJob>): GenerationJob => ({ id: '5a1f0d1e-8a7b-4c2d-9e3f-1a2b3c4d5e6f', modality: 'image', prompt: 'PRIVATE', state: 'failed', model,
  parameters: { aspect_ratio: '9:16', resolution: '4K' }, capabilityId: 'text-to-image', requestHash: 'h', phase: 'failed', assets: [], createdAt: 1_000, updatedAt: 13_500, ...changes });

it('maps every gateway error code to who the failure is on', () => {
  const table = Object.fromEntries(mediaGenerationErrorCodes.map(code => [code, tracking.jobErrorCategory(code)]));
  expect(table).toEqual({
    AUTH_REJECTED: 'internal', PLAN_NOT_ENTITLED: 'quota_insufficient', BALANCE_LOW: 'quota_insufficient', RATE_LIMITED: 'provider_rate_limit', INVALID_REQUEST: 'provider_unsupported_param',
    CONTENT_BLOCKED: 'provider_content_policy', UPSTREAM_5XX: 'provider_other', NETWORK_ERROR: 'network', UPLOAD_FAILED: 'network', EMPTY_OUTPUT: 'provider_other',
    PROVIDER_UNAVAILABLE: 'provider_other', CONFIG_CHANGED: 'internal', NATIVE_RUNTIME_MISSING: 'internal', TIMEOUT: 'provider_timeout', WORKER_INTERRUPTED: 'internal',
    DOWNLOAD_FAILED: 'network', INVALID_MEDIA: 'provider_other', SAVE_FAILED: 'internal', SAVE_UNAVAILABLE: 'internal', REMOTE_FAILED: 'provider_other',
    CANCELLED: 'provider_other', PROVIDER_ERROR: 'provider_other',
  });
  expect(tracking.jobErrorCategory('GENERATION_TIMED_OUT')).toBe('provider_timeout');
  expect(tracking.jobErrorCategory(undefined)).toBe('provider_other');
  expect(tracking.jobErrorCategory('SOMETHING_NEW')).toBe('provider_other');
});

it('reports a finished job once with its duration, parameters and error category, never the prompt', () => {
  tracking.reportGenerationJobResult({ studio: 'design', scene: 'text-to-image' }, job({ errorCode: 'CONTENT_BLOCKED' }));
  tracking.reportGenerationJobResult({ studio: 'design', scene: 'text-to-image' }, job({ state: 'failed', errorCode: 'GENERATION_TIMED_OUT' }));
  tracking.reportGenerationJobResult({ studio: 'design', scene: 'text-to-image' }, job({ state: 'completed', errorCode: undefined }));
  tracking.reportGenerationJobResult({ studio: 'design', scene: 'text-to-image' }, job({ state: 'running' }));
  expect(sent.map(row => row.properties.outcome)).toEqual(['failed', 'failed', 'completed']);
  expect(sent[0].properties).toEqual({ page_name: 'creative_studio', studio_id: 'design', scene_id: 'text-to-image', model_provider: 'account', model_id: 'nano-banana-3-lite', hub_id: 'nano-banana-3',
    modality: 'image', job_id: '5a1f0d1e-8a7b-4c2d-9e3f-1a2b3c4d5e6f', outcome: 'failed', duration_ms: 12_500, capability_id: 'text-to-image', aspect: '9:16', resolution: '4k',
    error_category: 'provider_content_policy', error_code: 'CONTENT_BLOCKED' });
  expect(sent[1].properties).toMatchObject({ error_category: 'provider_timeout', error_code: 'TIMEOUT' });
  expect(sent[2].properties.error_category).toBeUndefined();
  expectAdmitted();
  expect(JSON.stringify(sent)).not.toMatch(/PRIVATE|Nano Banana/);
});

it('classifies submit refusals from the gate and HTTP status only', () => {
  expect(tracking.submitFailureReason(new Error('x'), 'plan')).toBe('plan_gate');
  expect(tracking.submitFailureReason(new Error('x'), 'balance')).toBe('balance_gate');
  expect(tracking.submitFailureReason(new Error('x'), 'concurrency')).toBe('concurrency_gate');
  expect(tracking.submitFailureReason(Object.assign(new Error('x'), { status: 401 }))).toBe('signed_out');
  expect(tracking.submitFailureReason(Object.assign(new Error('x'), { status: 429 }))).toBe('rate_limited');
  expect(tracking.submitFailureReason(Object.assign(new Error('x'), { status: 422 }))).toBe('invalid_request');
  expect(tracking.submitFailureReason(Object.assign(new Error('x'), { status: 503 }))).toBe('server_error');
  expect(tracking.submitFailureReason(new TypeError('Failed to fetch'))).toBe('network');
  expect(tracking.submitFailureReason('odd')).toBe('other');
});

it('reports composer and gallery clicks with closed values only', () => {
  tracking.reportCapabilitySwitch(context, 'text-to-image', 'image-edit');
  tracking.reportModelPickerOpen(context);
  tracking.reportComposerToggle(context, false);
  tracking.reportModelSelect(context, 'account:nano-banana-3', 'account:nano-banana-3-lite');
  tracking.reportAspectSelect(context, '16:9');
  tracking.reportAspectSelect(context, '7:3');
  tracking.reportResolutionSelect(context, '4K', true);
  tracking.reportGenerateClick(context, { capability: 'text-to-image', parameters: { output: { aspect_ratio: '1:1', resolution: '1k' } }, referenceCount: 2, prompt: 'x'.repeat(600), batchCount: 4, modality: 'image' });
  tracking.reportGalleryClick(context, 'filter_select', tracking.galleryModelFilterFields('account:nano-banana-3-lite'));
  tracking.reportGalleryClick(context, 'search_submit', { has_query: true, result_count: 3 });
  const clicks = sent.map(row => row.properties);
  expect(clicks[0]).toMatchObject({ area: 'asset_create', element: 'capability_switch', from_capability_id: 'text-to-image', capability_id: 'image-edit' });
  expect(clicks[2]).toMatchObject({ element: 'composer_toggle', expanded: false });
  expect(clicks[3]).toMatchObject({ element: 'model_select', from_model_id: 'nano-banana-3', model_id: 'nano-banana-3-lite' });
  expect(clicks[5]).toMatchObject({ element: 'aspect_select', aspect: 'other' });
  expect(clicks[6]).toMatchObject({ element: 'resolution_select', resolution: '4k', blocked: true });
  expect(clicks[7]).toMatchObject({ element: 'generate_click', aspect: '1:1', resolution: '1k', reference_count: 2, prompt_length_bucket: '501+', batch_count: 4 });
  expect(clicks[8]).toMatchObject({ area: 'asset_gallery', filter_type: 'model', filter_model_id: 'nano-banana-3-lite' });
  expect(clicks[9]).toMatchObject({ element: 'search_submit', has_query: true, result_count: 3 });
  expect(tracking.promptLengthBucket('  ')).toBe('0');
  expectAdmitted();
});

it('fills untouched aspect and resolution controls from the model defaults', () => {
  const model = { defaults: { aspect_ratio: '1:1' }, generationOptions: { fields: [{ key: 'resolution', label: 'Resolution', kind: 'choice', default: '2K' }] } } as unknown as Model;
  expect(tracking.parameterFields(tracking.withShapeDefaults(model, {}))).toEqual({ aspect: '1:1', resolution: '2k' });
  expect(tracking.parameterFields(tracking.withShapeDefaults(model, { aspect_ratio: '16:9' }))).toEqual({ aspect: '16:9', resolution: '2k' });
  expect(tracking.withShapeDefaults(undefined, { size: '4K' })).toEqual({ size: '4K' });
  // With a reference attached the edit option set decides the default, ahead of the model's base defaults.
  const edit = { fields: [{ key: 'resolution', label: 'Resolution', kind: 'choice', default: '4K' }] } as unknown as Model['generationOptions'];
  expect(tracking.parameterFields(tracking.withShapeDefaults(model, {}, edit))).toEqual({ aspect: '1:1', resolution: '4k' });
  expect(tracking.parameterFields(tracking.withShapeDefaults({ ...model, defaults: { resolution: '1K' } }, {}, edit))).toMatchObject({ resolution: '1k' });
  // A model filter the catalogue no longer lists is not reported as clearing the filter.
  expect(tracking.galleryModelFilterFields(undefined)).toEqual({ filter_type: 'model' });
  expect(tracking.galleryModelFilterFields(null)).toEqual({ filter_type: 'model', filter_value: 'all' });
});

it('joins the composer exposure, clicks and the job result by one entry_id', () => {
  const entryId = '0bc7e589-64df-4d32-8775-75908ade84d4';
  const image = { studio: 'design', scene: 'text-to-image', model: 'account:nano-banana-3', entryId, modality: 'image' };
  tracking.reportComposerView(image, { capability: 'text-to-image', modality: 'image' });
  tracking.reportModelPickerOpen(image);
  tracking.reportAspectSelect(image, '16:9');
  tracking.reportResolutionSelect(image, '4K', true);
  tracking.reportGenerateClick(image, { capability: 'text-to-image', parameters: { aspect_ratio: '16:9', resolution: '2K' }, referenceCount: 1, prompt: 'PRIVATE', modality: 'image', method: 'keyboard' });
  tracking.reportGenerationJobResult({ studio: 'design', scene: 'text-to-image', entryId }, job({ errorCode: 'INVALID_REQUEST' }));
  expect(sent.map(row => [row.event, row.properties.area, row.properties.element])).toEqual([
    ['surface_view', 'asset_create', 'composer'], ['ui_click', 'model_picker', 'model_picker_open'], ['ui_click', 'generation_params', 'aspect_select'],
    ['ui_click', 'generation_params', 'resolution_select'], ['ui_click', 'asset_create', 'generate_click'], ['asset_generation_job_result', undefined, undefined],
  ]);
  expect(sent.every(row => row.properties.entry_id === entryId && row.properties.modality === 'image')).toBe(true);
  expect(sent[3].properties).toMatchObject({ resolution: '4k', blocked: true });
  expect(sent[4].properties).toMatchObject({ aspect: '16:9', resolution: '2k', interaction_method: 'keyboard' });
  expect(sent[5].properties).toMatchObject({ error_category: 'provider_unsupported_param', error_code: 'INVALID_REQUEST' });
  expect(JSON.stringify(sent)).not.toContain('PRIVATE');
  tracking.reportComposerView({ ...image, entryId: 'not-a-uuid' }, {});
  expect(sent.at(-1)?.properties).not.toHaveProperty('entry_id');
  expectAdmitted();
});

it('keeps a shape the request sets inside output over the model default', async () => {
  const { withShapeDefaults, parameterFields } = await import('./generationTracking');
  const model = { defaults: { aspect_ratio: '1:1', resolution: '1K' } } as never;
  expect(parameterFields(withShapeDefaults(model, { output: { aspect_ratio: '16:9', resolution: '4K' } }))).toEqual({ aspect: '16:9', resolution: '4k' });
  expect(parameterFields(withShapeDefaults(model, {}))).toEqual({ aspect: '1:1', resolution: '1k' });
});

it('reports a video length in whole seconds, and HappyWan\'s -1 or "auto" as an automatic length', () => {
  expect(tracking.durationFields(5)).toEqual({ duration_sec: 5 });
  expect(tracking.durationFields('10')).toEqual({ duration_sec: 10 });
  expect(tracking.durationFields(7.6)).toEqual({ duration_sec: 8 });
  expect(tracking.durationFields(99_999)).toEqual({ duration_sec: 3600 });
  expect(tracking.durationFields(-1)).toEqual({ duration_auto: true });
  expect(tracking.durationFields('-1')).toEqual({ duration_auto: true });
  expect(tracking.durationFields('Auto')).toEqual({ duration_auto: true });
  expect(tracking.durationFields(undefined)).toEqual({});
  expect(tracking.durationFields('long')).toEqual({});
  // HappyWan's "adaptive" ratio follows the input, the same as an automatic aspect.
  expect(tracking.aspectField('adaptive')).toEqual({ aspect: 'auto' });
  expect(tracking.parameterFields({ ratio: '21:9', resolution: '1080p', duration: -1 })).toEqual({ aspect: '21:9', resolution: '1080p', duration_auto: true });
});

it('names the model hub a model belongs to, and nothing for models without one', () => {
  expect(tracking.hubField('account:happywan')).toEqual({ hub_id: 'happywan' });
  expect(tracking.hubField('account:happywan-lite')).toEqual({ hub_id: 'happywan' });
  expect(tracking.hubField('opendesign:some-other-video-model')).toEqual({});
  expect(tracking.hubField(undefined)).toEqual({});
});

it('reports HappyWan video controls and the job result with the hub, length and entry, never the prompt', () => {
  const entryId = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
  const video = { studio: 'cinema', scene: 'text-to-video', model: 'account:happywan', entryId, modality: 'video' };
  const happywan = { id: 'account:happywan', provider: 'account', modelId: 'happywan', label: 'Happywan', modality: 'video', source: 'live', mode: 'text-to-video',
    generationOptions: { fields: [{ key: 'ratio', label: 'Ratio', kind: 'choice', default: 'adaptive' }, { key: 'resolution', label: 'Resolution', kind: 'choice', default: '480p' },
      { key: 'duration', label: 'Duration', kind: 'choice', default: 5 }] } } as unknown as Model;
  tracking.reportComposerView(video, { capability: 'text-to-video', modality: 'video' });
  tracking.reportDurationSelect(video, 14);
  tracking.reportDurationSelect(video, -1);
  tracking.reportReferenceModeSwitch(video, 'frames');
  tracking.reportReferenceAdd(video, 'first_frame', 0);
  tracking.reportReferenceAdd(video, 'last_frame', 1);
  tracking.reportReferenceClear(video, 2);
  tracking.reportGenerateClick(video, { capability: 'image-to-video', parameters: { ratio: '16:9', duration: 14 }, referenceCount: 2, prompt: 'PRIVATE', modality: 'video' });
  tracking.reportGenerationJobResult({ studio: 'cinema', scene: 'text-to-video', entryId },
    job({ modality: 'video', model: happywan, parameters: {}, capabilityId: 'text-to-video', state: 'completed', errorCode: undefined, createdAt: 0, updatedAt: 95_000 }));
  tracking.reportGenerationJobResult({ studio: 'cinema', scene: 'text-to-video', entryId },
    job({ modality: 'video', model: happywan, parameters: { duration: -1, resolution: '1080p' }, capabilityId: 'text-to-video', errorCode: 'BALANCE_LOW' }));
  expect(sent.map(row => [row.event, row.properties.area, row.properties.element])).toEqual([
    ['surface_view', 'asset_create', 'composer'], ['ui_click', 'generation_params', 'duration_select'], ['ui_click', 'generation_params', 'duration_select'],
    ['ui_click', 'asset_create', 'reference_mode_switch'], ['ui_click', 'asset_create', 'reference_add'], ['ui_click', 'asset_create', 'reference_add'],
    ['ui_click', 'asset_create', 'reference_clear'], ['ui_click', 'asset_create', 'generate_click'], ['asset_generation_job_result', undefined, undefined],
    ['asset_generation_job_result', undefined, undefined],
  ]);
  expect(sent.every(row => row.properties.entry_id === entryId && row.properties.hub_id === 'happywan' && row.properties.model_id === 'happywan'
    && row.properties.modality === 'video')).toBe(true);
  expect(sent[1].properties).toMatchObject({ duration_sec: 14 });
  expect(sent[2].properties).toMatchObject({ duration_auto: true });
  expect(sent[2].properties).not.toHaveProperty('duration_sec');
  expect(sent[3].properties).toMatchObject({ reference_mode: 'frames' });
  expect(sent[4].properties).toMatchObject({ reference_role: 'first_frame', reference_count: 0 });
  expect(sent[5].properties).toMatchObject({ reference_role: 'last_frame', reference_count: 1 });
  expect(sent[6].properties).toMatchObject({ reference_count: 2 });
  expect(sent[7].properties).toMatchObject({ capability_id: 'image-to-video', aspect: '16:9', duration_sec: 14, reference_count: 2 });
  // Untouched controls fall back to the model's own defaults: adaptive ratio, 480p, 5 seconds.
  expect(sent[8].properties).toMatchObject({ outcome: 'completed', duration_ms: 95_000, aspect: 'auto', resolution: '480p', duration_sec: 5 });
  expect(sent[9].properties).toMatchObject({ outcome: 'failed', resolution: '1080p', duration_auto: true, error_category: 'quota_insufficient', error_code: 'BALANCE_LOW' });
  expect(sent[9].properties).not.toHaveProperty('duration_sec');
  expect(JSON.stringify(sent)).not.toContain('PRIVATE');
  expectAdmitted();
});
