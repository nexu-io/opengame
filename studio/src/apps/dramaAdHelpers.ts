import { commerceSchedule } from '../../../shared/drama-ad-template';
import { planDramaScript } from '../../../shared/drama-ad-timeline';
import { incompatibleDramaClip, supportsDramaProductReference } from '../../../shared/drama-ad-video';
import {
  isModelRunnableOnProvider,
  type Model,
  type ProviderState,
} from '../../../shared/gateway';
import {
  DRAMA_AD_MODEL_PRESETS,
  estimateDramaVideoUsd,
  findDramaAdModelPreset,
  type DramaAdModelPreset,
  type WorkflowAppRunInput,
  type WorkflowAppRunRecord,
  type WorkflowAppRunMode,
  type WorkflowAppShotState,
} from '../../../shared/workflow-apps';
import { formatGenerationJobError } from '../motion/jobErrors';
import type { Translate } from '../i18n/manifest';

export type DraftProductPhoto =
  | { readonly status: 'uploading'; readonly controller: AbortController }
  | { readonly status: 'invalid' }
  | { readonly status: 'failed'; readonly name?: string; readonly unconfirmed?: boolean }
  | {
      readonly status: 'ready';
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly reference: NonNullable<WorkflowAppRunInput['productReference']>;
    };

export interface DraftScriptItem {
  readonly id: string;
  readonly title: string;
  readonly script: string;
  readonly selected: boolean;
  readonly timingMode?: WorkflowAppRunInput['timingMode'];
  readonly productPhoto?: DraftProductPhoto;
}

export type DramaAdQueueFilter = 'all' | 'review' | 'running' | 'done' | 'error';
export type DramaAdStageTab = 'delivery' | 'cast' | 'shots';
export type DramaAdDeliverMode = 'final' | 'clean' | 'rough_cut' | 'turnaround';

export interface PricingComparisonRow {
  readonly key: string;
  readonly modelId: string;
  readonly label: string;
  readonly translateLabel: boolean;
  readonly preset?: DramaAdModelPreset;
  readonly description?: string;
  readonly isSelected: boolean;
}

export const DEFAULT_SLUG = 'drama-ad';

export const CLONE_SCENE_POOL = [
  'Late-night convenience store',
  'Office pantry',
  'Bustling street market',
  'Warm cozy living room',
  'Subway night food street',
] as const;

export const CLONE_PERSONA_POOL = [
  'Savvy homemaker · crisp voice',
  'Picky foodie · witty tone',
  'Friendly stall boss · warm accent',
] as const;

export const CAST_QUICK_CHIPS = [
  'Switch lead to relatable 38yo everyday shopper',
  'Make hero product packaging larger and sharper',
  'Warm neighborhood market lighting',
] as const;

export const PREFERRED_IMAGE_MODEL_IDS = [
  'seedream-5.0-flash',
  'nano-banana-3',
  'nano-banana-2',
  'nano-banana-2-lite',
  'gpt-image-2.6-sunburst',
  'gpt-image-2.6-flare',
] as const;

export const PREFERRED_VIDEO_MODEL_IDS = [
  'magi-2',
  'doubao-seedance-2-6-261215',
  'doubao-seedance-2-5-260628',
  'happywan',
  'wan-2.7',
  'wan3.0-video',
  'doubao-seedance-2-5-flash-261115',
] as const;

export function fmtUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

type TimedClip = { readonly durationSec: number };

export function dramaVideoWarning(model: Model | undefined, clips: readonly TimedClip[], t: Translate): string | undefined {
  if (!model) return undefined;
  const sec = incompatibleDramaClip(model, clips);
  if (sec === undefined) return undefined;
  return sec === 0
    ? t('{model} cannot use a turnaround for portrait video. Choose a different video model.', { model: model.label })
    : t('{model} cannot render {sec}s clips. Choose a different video model.', { model: model.label, sec });
}

export function productPhotoWarning(
  selectedDrafts: readonly PlannedDraft[],
  imageModel: Model | undefined,
  videoModel: Model | undefined,
  t: Translate,
): string | undefined {
  for (const { productPhoto, templateId } of selectedDrafts) {
    if (!productPhoto) continue;
    if (productPhoto.status === 'uploading') return t('Uploading reference...');
    if (productPhoto.status !== 'ready') return t('Replace or remove the flagged product photo.');
    if (!supportsDramaProductReference(imageModel, productPhoto)) return t('Choose a turnaround model that supports product photos.');
    // Template videos consume the finished cast sheet, which already contains the product.
    if (!templateId && !supportsDramaProductReference(videoModel, productPhoto)) {
      return t('Choose a video model that accepts both the cast and product photos.');
    }
  }
  return undefined;
}

export function dramaJobError(error: string | null | undefined, t: Translate): string | undefined {
  if (!error) return undefined;
  const prefix = error.match(/^Clip \d+:\s*/u)?.[0] ?? '';
  const details = formatGenerationJobError(error.slice(prefix.length), t);
  return details ? prefix + details : error;
}

export function totalSeconds(clips: readonly TimedClip[]): number {
  return Number(clips.reduce((sum, clip) => sum + clip.durationSec, 0).toFixed(2));
}

export function clipSummary(clips: readonly TimedClip[], t: Translate): string {
  return clips.length ? t('Clips: {count} · {sec}s', { count: clips.length, sec: totalSeconds(clips) }) : '';
}

export function analyzeDraft(draft: DraftScriptItem, maxShots?: number, adaptationNote?: string) {
  // Keep an explicit opt-out. Otherwise revalidate the script's timing after every edit.
  const mode = draft.timingMode === 'smart' ? 'smart' : undefined;
  const schedule = commerceSchedule(draft.script, maxShots, mode, adaptationNote);
  const plan = schedule?.timeline ?? planDramaScript(draft.script, maxShots, mode);
  const { timingMode, canUseOriginal } = plan;
  const sections = new Map<number, number>();
  for (const { sectionIndex, durationSec } of plan.shots) {
    if (sectionIndex !== undefined) sections.set(sectionIndex, (sections.get(sectionIndex) ?? 0) + durationSec);
  }
  return { ...draft, templateId: schedule?.templateId, timingMode, canUseOriginal, plan, sec: totalSeconds(plan.shots), sections: [...sections.values()] };
}

export type PlannedDraft = ReturnType<typeof analyzeDraft>;

export function runPricingPreset(
  run: WorkflowAppRunRecord | null,
  presets: readonly DramaAdModelPreset[] = DRAMA_AD_MODEL_PRESETS,
): DramaAdModelPreset | undefined {
  if (!run) return undefined;
  const { videoModel, modelPresetId } = run.input;
  // Never borrow a price from a routing fallback or from the current draft's model.
  if (videoModel) return presets.find((preset) => preset.modelId === videoModel);
  const id = modelPresetId === 'seedance25' || modelPresetId === 'minimax_h3' || !modelPresetId
    ? findDramaAdModelPreset(modelPresetId).id
    : modelPresetId;
  return presets.find((preset) => preset.id === id);
}

export function estimateDraftBatch(
  preset: DramaAdModelPreset,
  shotCounts: readonly number[],
  mode: WorkflowAppRunMode,
) {
  // A free-form script has no local plan. Only that script uses the per-ad estimate.
  const video = shotCounts.reduce((sum, count) => sum + estimateDramaVideoUsd(preset, count), 0);
  const cast = shotCounts.length * preset.castUsd;
  const review = mode === 'confirm_turnaround';
  return {
    stageNowUsd: review ? cast : cast + video,
    remainingAfterApprovalUsd: review ? video : 0,
    totalUsd: cast + video,
    unitShotUsd: preset.shotUsd,
  };
}

export function clampPercent(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function shotsAggregatePercent(shots: NonNullable<WorkflowAppRunRecord['state']['shots']>): number {
  if (shots.length === 0) return 0;
  const total = shots.reduce((sum, shot) => {
    if (shot.status === 'succeeded') return sum + 100;
    if (shot.status === 'running') {
      if (shot.stage === 'awaiting_confirmation') return sum;
      const p = clampPercent(shot.progress);
      return sum + (p !== null && p > 0 ? Math.min(99, p) : 10);
    }
    return sum;
  }, 0);
  return Math.round(total / shots.length);
}

export function runProgressPercent(run: WorkflowAppRunRecord): number {
  if (run.status === 'succeeded') return 100;
  if (run.status === 'queued') return 6;
  if (run.status === 'awaiting_confirmation') return 42;
  if (run.currentStep === 'turnaround') {
    const p = clampPercent(run.state.turnaround?.progress);
    return p !== null && p > 0 ? 14 + Math.round((p / 100) * 28) : 24;
  }
  if (run.currentStep === 'shots') {
    const shots = run.state.shots ?? [];
    if (shots.length === 0) return 48;
    const agg = shotsAggregatePercent(shots);
    return 45 + Math.round((agg / 100) * 45);
  }
  if (run.currentStep === 'stitch') return 94;
  return 18;
}

export function mediaStageLabel(
  stage: string | undefined,
  modality: 'image' | 'video',
  t: Translate,
): string {
  switch (stage) {
    case 'awaiting_confirmation':
      return t('Checking the original job without resubmitting');
    case 'queued':
    case 'queued_busy':
      return t('Queued in cloud...');
    case 'uploading':
      return t('Uploading reference...');
    case 'submitting':
      return t('Submitting task...');
    case 'submitted':
      return t('Waiting for cloud GPU...');
    case 'reconnecting':
      return t('Reconnecting to cloud task...');
    case 'generating':
      return modality === 'image' ? t('Generating turnaround...') : t('Rendering video...');
    case 'downloading':
      return t('Downloading output...');
    case 'saving':
      return t('Saving to asset library...');
    default:
      return t('Rendering in cloud...');
  }
}

export function statusTagClass(status: WorkflowAppRunRecord['status']): string {
  if (status === 'succeeded') return 'od-wa-tag od-wa-tag-done';
  if (status === 'awaiting_confirmation') return 'od-wa-tag od-wa-tag-review';
  if (status === 'failed' || status === 'cancelled') return 'od-wa-tag od-wa-tag-err';
  if (status === 'queued') return 'od-wa-tag od-wa-tag-queue';
  return 'od-wa-tag od-wa-tag-run';
}

export function getRunStatusLabel(status: WorkflowAppRunRecord['status'], t: Translate): string {
  switch (status) {
    case 'queued':
      return t('Queued');
    case 'running':
      return t('Running');
    case 'awaiting_confirmation':
      return t('Review cast');
    case 'succeeded':
      return t('Completed');
    case 'failed':
      return t('Failed');
    case 'cancelled':
      return t('Cancelled');
  }
}

export function isUnconfirmed(shot: WorkflowAppShotState) {
  // Older runs only stored the gateway message. New runs carry a structured stage.
  return shot.stage === 'request_state_unknown' ||
    shot.error?.startsWith('OpenDesign could not confirm whether this request ran') === true;
}

export function dramaRunLabel(run: WorkflowAppRunRecord, t: Translate): string {
  if (run.status === 'running' && run.currentStep === 'shots' &&
      run.state.shots?.some(s => s.status === 'running' && s.stage === 'awaiting_confirmation')) {
    return t('Awaiting confirmation');
  }
  if (run.status === 'failed' && run.currentStep === 'shots') {
    const failed = run.state.shots?.filter(s => s.status === 'failed');
    if (failed?.length && failed.every(isUnconfirmed)) return t('Awaiting confirmation');
  }
  return getRunStatusLabel(run.status, t);
}

export function getRunStepLabel(step: string, t: Translate): string {
  switch (step) {
    case 'queued':
      return t('Step: Queued');
    case 'plan':
      return t('Step: Plan');
    case 'turnaround':
      return t('Step: Turnaround');
    case 'confirm_turnaround':
      return t('Step: Review Cast');
    case 'shots':
      return t('Step: Video Shots');
    case 'stitch':
      return t('Step: Stitch');
    case 'completed':
      return t('Step: Completed');
    default:
      return step;
  }
}

export function pickPreferredCatalogModel(
  models: readonly Model[],
  providers: readonly ProviderState[],
  preferredOrder: readonly string[],
  selectedId: string | null,
  clips?: readonly TimedClip[],
): Model | undefined {
  if (models.length === 0) return undefined;
  if (selectedId) {
    const exact = models.find((m) => m.id === selectedId || m.modelId === selectedId);
    if (exact) return exact;
  }
  const runnable = models.filter((m) => isModelRunnableOnProvider(m, providers));
  const available = runnable.length > 0 ? runnable : models;
  const compatible = clips && available.filter((m) => incompatibleDramaClip(m, clips) === undefined);
  const pool = compatible?.length ? compatible : available;
  for (const modelId of preferredOrder) {
    const hit = pool.find((m) => m.modelId === modelId);
    if (hit) return hit;
  }
  return pool[0];
}

export function presetIdForVideoModel(modelId?: string): string {
  if (!modelId) return DRAMA_AD_MODEL_PRESETS[0].id;
  if (modelId === 'magi-2') return 'magi2';
  if (modelId.includes('flash')) return 'seedance25_flash';
  return 'seedance26';
}

export function buildPricingComparisonRows(
  liveVideoModels: readonly Model[],
  bootstrapPresets: readonly DramaAdModelPreset[] | undefined,
  selectedVideoModelId: string | undefined,
  selectedPresetId: string,
): PricingComparisonRow[] {
  const presets = bootstrapPresets && bootstrapPresets.length > 0 ? bootstrapPresets : DRAMA_AD_MODEL_PRESETS;
  if (liveVideoModels.length > 0) {
    const seen = new Set<string>();
    const rows: PricingComparisonRow[] = [];
    for (const model of liveVideoModels) {
      if (seen.has(model.modelId)) continue;
      seen.add(model.modelId);
      // Fallback IDs describe routing, not a quote for that model.
      const preset = presets.find(item => item.modelId === model.modelId);
      rows.push({
        key: model.id,
        modelId: model.modelId,
        label: model.label,
        translateLabel: false,
        preset,
        description: model.description?.trim(),
        isSelected: Boolean(selectedVideoModelId && model.modelId === selectedVideoModelId),
      });
    }
    return rows;
  }

  return presets.map((preset) => ({
    key: preset.id,
    modelId: preset.modelId,
    label: preset.label,
    translateLabel: true,
    preset,
    isSelected: preset.id === selectedPresetId,
  }));
}

export function buildExportTreePreview(
  selectedRun: WorkflowAppRunRecord | null,
  exportIncludes: readonly string[],
): string {
  if (!selectedRun) return '';
  const folder = `${selectedRun.title.replace(/[\s/]+/g, '_')}/`;
  const lines = [folder];
  if (exportIncludes.includes('clean')) lines.push('  |-- clean.mp4     (Subtitle-free clean cut for editors)');
  if (exportIncludes.includes('film')) lines.push('  |-- film.mp4      (Subtitled final reference)');
  if (exportIncludes.includes('subs')) lines.push('  |-- subs.srt      (Timecoded subtitles)');
  if (exportIncludes.includes('cast')) lines.push('  |-- cast.png      (3:2 character & product turnaround)');
  if (exportIncludes.includes('plan')) lines.push('  |-- plan.json     (Director storyboard & prompts)');
  if (exportIncludes.includes('raw_clips')) {
    const n = selectedRun.state.shots?.length;
    const range = n && n > 1 ? `01.mp4 .. ${String(n).padStart(2, '0')}.mp4` : n === 1 ? '01.mp4' : '*.mp4';
    lines.push(`  +-- raw_clips/    (${range})`);
  }
  return lines.join('\n');
}
