import type { AssetReference, LibraryAsset } from '../../../shared/asset-library';
import { assetRequest } from './assetClient';
import { gatewayRequest } from './gatewayClient';

/** A live 3D mesh model the signed-in OpenDesign account exposes for `3d-asset`. */
export type ThreeDModel = { id: string; modelId: string; label: string; provider: string };

export type ThreeDQuality = 'prop-low' | 'hero-balanced' | 'hero-high';
export type ThreeDMotion = 'none' | 'mixamo-locomotion' | 'mixamo-combat';

/** Up to 4 images: 0 = text to 3D, 1 = image to 3D, 2–4 = multiview (no rig on multiview). */
export const MAX_3D_REFERENCES = 4;

export type ThreeDRunRequest = {
  requestId: string;
  prompt: string;
  references: AssetReference[];
  model?: string;
  quality: ThreeDQuality;
  motion: ThreeDMotion;
};

export type ThreeDRunResult = {
  asset: LibraryAsset;
  version: { id: string; filename?: string };
  mediaUrl: string;
  result?: { triangles?: number; bytes?: number; animationNames?: string[]; operation?: string };
};

type DiscoverResponse = { setupRequired?: boolean; catalogs?: { provider: string; models?: Array<Partial<ThreeDModel> & { capabilityId?: string }> }[] };

/** Only `3d-asset` mesh models; World Labs scene models use another capability. */
export async function loadThreeDModels(): Promise<{ models: ThreeDModel[]; setupRequired: boolean }> {
  const response = await gatewayRequest<DiscoverResponse>('phase1/call', 'POST', {
    name: 'openmotion_capability_discover', arguments: { action: 'models', modality: '3d' }, channel: 'gui',
  });
  const models = (response.catalogs ?? []).flatMap(catalog => (catalog.models ?? [])
    .filter(model => model.capabilityId === '3d-asset' && model.id && model.modelId)
    .map(model => ({ id: model.id!, modelId: model.modelId!, label: model.label || model.modelId!, provider: model.provider || catalog.provider })));
  return { models, setupRequired: Boolean(response.setupRequired) || models.length === 0 };
}

/**
 * Runs Tripo through the capability center. The call stays open until the GLB is saved;
 * calling again with the same requestId waits on or resumes that run instead of paying twice.
 */
export function runThreeDGeneration(request: ThreeDRunRequest) {
  return gatewayRequest<ThreeDRunResult>('capabilities/run', 'POST', {
    capabilityId: '3d-asset',
    requestId: request.requestId,
    prompt: request.prompt,
    references: request.references,
    ...(request.model ? { model: request.model } : {}),
    options: { operation: 'auto', quality: request.quality, rigPreset: request.motion },
  });
}

/** Newest 3D assets in the library, for the generation history. */
export async function listThreeDAssets(limit = 24) {
  const response = await assetRequest<{ assets?: LibraryAsset[] }>({ action: 'list', modality: '3d', sort: 'newest', limit });
  return (response.assets ?? []).filter(asset => asset.modality === '3d' && !asset.trashedAt);
}

/** Motion presets (rig + retarget) and face budgets are Tripo-only on the server. */
export const isTripoModel = (model: Pick<ThreeDModel, 'modelId'>) => /tripo/i.test(model.modelId);

/** Rigging only works on a single concept image, so motions are off for multiview input. */
export const motionAllowed = (referenceCount: number) => referenceCount <= 1;

/** Each paid Tripo task the request will chain: mesh, then rig and retarget when a motion pack is chosen. */
export const paidSteps = (motion: ThreeDMotion) => (motion === 'none' ? 1 : 3);
