import { modelReferenceLimit, type Model } from './gateway.ts';
import { generationOptions } from './generation-options.ts';
import type { WorkflowAppRunRecord } from './workflow-apps.ts';

export function supportsDramaReference(model: Model): boolean {
  const roles = model.nativeOptions?.image_roles;
  if (Array.isArray(roles) && roles.length) {
    return roles.some(role => role === 'reference' || role === 'reference_image');
  }
  if (model.maxInputImages === undefined && model.nativeOptions?.max_input_images === undefined) return true;
  return modelReferenceLimit(model) > 1;
}

/** The sheet is guided by the photo. The film requires both as independent references. */
export function supportsDramaProductReference(
  model: Model | undefined,
  photo?: { readonly mimeType: string; readonly sizeBytes: number },
): boolean {
  if (!model) return false;
  if (photo) {
    const limits = model.limits;
    const bytes = limits?.by_modality?.image?.max_file_bytes ?? limits?.max_file_bytes;
    const types = limits?.by_modality?.image?.allowed_mime_types ?? limits?.allowed_mime_types;
    if (bytes && photo.sizeBytes > bytes) return false;
    if (types?.length && !types.includes(photo.mimeType)) return false;
  }
  if (model.modality === 'image') return modelReferenceLimit(model) >= 1;
  return model.modality === 'video' && modelReferenceLimit(model) >= 2 && supportsDramaReference(model);
}

export type DramaRetrySplit = { index: number; firstSec: number };

/** Only offer a paid split if every failed clip can keep its exact duration with the selected model. */
export function retryDramaSplits(run: WorkflowAppRunRecord, model: Model | undefined): DramaRetrySplit[] | undefined {
  const shots = run.state.shots ?? [];
  if (!model || model.modality !== 'video' || run.status !== 'failed' || run.currentStep !== 'shots' ||
      !run.state.plan?.sourceTimeline || incompatibleDramaClip(model, []) !== undefined ||
      (run.input.productReference && !supportsDramaProductReference(model))) return undefined;

  const supports = (durationSec: number) => snapVideoDurationToModel(durationSec, model, true).effectiveSec === durationSec;
  const splits: DramaRetrySplit[] = [];
  for (const shot of shots) {
    if (shot.status === 'succeeded') continue;
    if (shot.status !== 'failed') return undefined;
    if (supports(shot.durationSec)) continue;
    if (shot.retryPart || !Number.isInteger(shot.durationSec) || shot.durationSec < 8 || shot.durationSec > 10) return undefined;
    const firstSec = Math.floor(shot.durationSec / 2);
    if (!supports(firstSec) || !supports(shot.durationSec - firstSec)) return undefined;
    splits.push({ index: shot.index, firstSec });
  }
  return splits.length > 0 && shots.length + splits.length <= 12 ? splits : undefined;
}

/** Returns the first unsupported duration, 0 for an incompatible reference/ratio, or undefined if compatible. */
export function incompatibleDramaClip(
  model: Model | undefined,
  shots: readonly { readonly durationSec: number }[],
  aspectRatio = '9:16',
): number | undefined {
  if (!model) return undefined;
  const fields = generationOptions(model, true)?.fields;
  const ratios = fields?.find(field => field.key === 'ratio')?.choices;
  if (!supportsDramaReference(model) || (ratios?.length && !ratios.some(r => r.value === aspectRatio))) return 0;
  for (const sec of new Set(shots.map(shot => shot.durationSec))) {
    if (snapVideoDurationToModel(sec, model, true).effectiveSec !== sec) return sec;
  }
  return undefined;
}

/**
 * Snaps a desired shot duration onto the selected video model's actually supported `duration`
 * range or discrete choices so every video submission is both well-paced and 400-safe.
 */
export function snapVideoDurationToModel(
  targetSec: number,
  model: Model | undefined,
  hasInputs: boolean,
): { readonly paramDuration?: number; readonly effectiveSec: number } {
  const clampedTarget = Math.max(4, Math.min(15, Math.round(targetSec || 5)));
  if (!model) {
    return { effectiveSec: clampedTarget };
  }
  const opts = generationOptions(model, hasInputs);
  const durationField = opts?.fields.find((f) => f.key === 'duration');
  if (!durationField) {
    return { effectiveSec: clampedTarget };
  }
  if (durationField.kind === 'number') {
    const min = typeof durationField.min === 'number' ? durationField.min : 4;
    const max = typeof durationField.max === 'number' ? durationField.max : 10;
    const step = typeof durationField.step === 'number' && durationField.step > 0 ? durationField.step : 1;
    const clamped = Math.max(min, Math.min(max, clampedTarget));
    const snapped = Math.round((clamped - min) / step) * step + min;
    const finalSec = Math.max(min, Math.min(max, snapped));
    return { paramDuration: finalSec, effectiveSec: finalSec };
  }
  const numericChoices = (durationField.choices ?? [])
    .map((c) => Number(c.value))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (numericChoices.length === 0) {
    const fallback = typeof durationField.default === 'number' && durationField.default > 0 ? durationField.default : 5;
    return { effectiveSec: Math.round(fallback) };
  }
  const chosen = numericChoices.find((v) => v >= clampedTarget) ?? numericChoices[numericChoices.length - 1];
  return { paramDuration: chosen, effectiveSec: chosen };
}
