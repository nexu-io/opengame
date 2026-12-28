import { digest } from '../auth/amr.ts';
import { resolveNodeOutputAssetId } from '../workers/gen/media.ts';
import type { Step } from '../workers/gen/plan.ts';
import { retainedReferences } from '../workers/gen/references.ts';
import { Denied } from './access.ts';
import { DEFAULT_TTS_ESTIMATE_CHARACTERS, type CloudCatalogModelEntry, type PreparedMediaEstimateSpec } from './media.ts';
import { findCatalogModel, matchesCloudResolution } from './model-capabilities.ts';

export function requireCatalogModels(steps: readonly Step[], catalog: readonly CloudCatalogModelEntry[]) {
  if (!catalog.length) throw new Denied(503, 'CATALOG_UNAVAILABLE');
  for (const step of steps) {
    if (step.modality && step.modality !== 'editor' && step.modality !== 'text' &&
        !findCatalogModel(catalog, JSON.parse(step.body).model, step.modality)) {
      throw new Denied(403, 'MODEL_UNAVAILABLE', { detail: 'Select an available workspace model.' });
    }
  }
}

export function plannedEstimate(
  step: Step, steps: ReadonlyMap<string, Step>, nodes: ReadonlyMap<string, Record<string, unknown> | undefined>,
  requested: Record<string, unknown>,
) {
  const body = JSON.parse(step.body);
  const output = body.output ?? body;
  const refs = retainedReferences(step, [
    ...(step.mediaInputs ?? []).map(({ sourceNodeId, role }) => {
      const parent = steps.get(sourceNodeId);
      if (parent) return { assetId: '\0planned:' + sourceNodeId, role, durationSec: JSON.parse(parent.body).duration };
      const asset = resolveNodeOutputAssetId(nodes.get(sourceNodeId));
      if (!asset) throw new Denied(400, 'MISSING_UPSTREAM_ASSET', {
        missingNodeIds: [sourceNodeId], detail: `Generate "${sourceNodeId}" first or include it in this batch.`,
      });
      return { assetId: asset.assetId, role, durationSec: asset.durationSec };
    }),
    ...(step.staticAssets ?? []),
  ]);
  const videos = refs.filter(r => r.role === 'video_ref');
  const images = refs.length - videos.length;
  const seconds = Math.ceil(videos.reduce((sum, ref) => sum + (ref.durationSec ?? NaN), 0));
  const known = seconds > 0 && seconds <= 3600;
  if (videos.length && !known) console.warn('OpenTV quote omits unknown reference video duration', { nodeId: step.nodeId });
  const resolution = output.resolution;
  if (resolution && !matchesCloudResolution(requested.resolution, resolution, body.model, step.modality)) {
    throw new Denied(422, 'INVALID_RESOLUTION', { detail: 'Select a published resolution for this model and aspect ratio.' });
  }
  const ratio = output.aspect_ratio ?? body.ratio;
  const duration = body.duration ?? body.parameters?.duration_seconds ?? (step.modality === 'audio' && !body.voice ? 5 : undefined);
  const estimated = body.voice && step.promptSources?.sources.some(src => step.parents.includes(src.sourceNodeId));
  const prompt = body.parameters?.text ?? body.parameters?.prompt ?? body.prompt;
  const payload = { model: body.model, nodeType: step.modality, prompt, resolution, aspectRatio: ratio,
    durationSec: duration, generateAudio: body.generate_audio, inputImages: images,
    inputVideoSeconds: known ? seconds : undefined, batchCount: requested.batchCount };
  const amrBody = step.modality === 'text' ? null : {
    mode: 'exact', model: body.model,
    ...(resolution && { resolution }), ...(ratio && { ratio }), ...(duration && { duration }),
    ...(step.modality === 'image' && { operation: images ? 'edits' : 'generations', size: resolution }),
    ...(typeof body.generate_audio === 'boolean' && { audio: body.generate_audio ? 'on' : 'off' }),
    ...(images > 0 && { input_images: images }),
    ...(videos.length > 0 && { has_video_input: true }),
    ...(known && { input_video_seconds: seconds }),
    ...(body.voice && { input_characters: Array.from(String(prompt)).length || DEFAULT_TTS_ESTIMATE_CHARACTERS }),
  };
  const spec: PreparedMediaEstimateSpec = {
    bareModel: body.model, modality: step.modality === 'editor' ? 'text' : step.modality ?? 'video',
    batchCount: step.batchCount ?? 1, amrBody, cacheKey: JSON.stringify(amrBody),
    ...(estimated && { estimated: true }),
    planDigest: digest(JSON.stringify([step.body, refs, amrBody, ...(estimated ? ['estimated'] : [])])),
  };
  return { payload, spec };
}

export function speechEstimateFields(specs?: ReadonlyMap<string, PreparedMediaEstimateSpec>) {
  const estimatedNodeIds = Array.from(specs ?? []).filter(([, spec]) => spec.estimated).map(([id]) => id);
  return estimatedNodeIds.length ? { estimatedNodeIds } : {};
}
