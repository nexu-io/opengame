import { reconcileCloudVideoMediaInputs, type CloudVideoImageRole } from '../../pilot/model-capabilities.ts';
import type { Step, StepMediaRole } from './plan.ts';

/** Apply the same asset identity, role precedence and caps before pricing and uploading. */
export function retainedReferences<T extends { assetId: string; role: StepMediaRole }>(step: Step, refs: T[]) {
  const seen = new Set<string>();
  const unique = refs.filter(ref => {
    const key = ref.role + ':' + ref.assetId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (step.modality === 'image') return unique.slice(0, step.maxInputImages);
  if (step.modality !== 'video') return unique;
  const { images, videos } = reconcileCloudVideoMediaInputs(
    unique.filter(r => r.role !== 'video_ref').map(ref => ({ ref, key: ref.assetId, role: ref.role as CloudVideoImageRole })),
    unique.filter(r => r.role === 'video_ref'), step,
  );
  return [...images.map(({ ref, role }) => ({ ...ref, role })), ...videos];
}
