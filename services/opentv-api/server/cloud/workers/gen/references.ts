import { resolveNodeOutputAssetId } from './media.ts';
import type { Step, StepStaticAsset } from './plan.ts';

// Resolve and deduplicate by role exactly once for both pricing and upload.
// A planned output has no asset ID until its parent finishes.
export function mediaReferences(
  step: Step,
  nodes: ReadonlyMap<string, Record<string, unknown>>,
  planned?: ReadonlySet<string>,
) {
  const refs = new Map<string, StepStaticAsset & { slot: string }>();
  const add = (asset: StepStaticAsset, slot: string) => {
    const key = `${asset.role}:${asset.assetId}`;
    if (!refs.has(key)) refs.set(key, { ...asset, slot });
  };
  for (const [idx, input] of (step.mediaInputs ?? []).entries()) {
    const { role, sourceNodeId } = input;
    const source = nodes.get(sourceNodeId);
    const scheduled = planned?.has(sourceNodeId);
    const resolved = scheduled ? null : resolveNodeOutputAssetId(source);
    if (!resolved && !scheduled) return { missing: input } as const;
    add({
      role,
      ...(scheduled ? { plannedSource: sourceNodeId } : {}),
      assetId: resolved?.assetId ?? `planned:${sourceNodeId}`,
      durationSec: scheduled && typeof source?.durationSec === 'number' ? source.durationSec : resolved?.durationSec,
    }, `edge-${idx}-${role}`);
  }
  for (const [idx, item] of (step.staticAssets ?? []).entries()) {
    add(item, `static-${idx}-${item.role}`);
  }
  const assets = [...refs.values()];
  return { assets: step.modality === 'image' && step.maxInputImages !== undefined
    ? assets.slice(0, Math.max(0, step.maxInputImages))
    : assets } as const;
}

// writeTake uses the successful job ID as the stored asset ID. Never trust a
// canvas-supplied lastJobId or accept an unrelated take of the same duration.
export async function matchQuotedReferences(
  db: Pick<import('pg').Pool, 'query'>,
  workspaceId: string,
  runId: string,
  quoted: StepStaticAsset[],
  actual: StepStaticAsset[],
) {
  if (quoted.length !== actual.length) return false;
  const sources = quoted.flatMap(ref => ref.plannedSource ? [ref.plannedSource] : []);
  const jobs = sources.length ? (await db.query<{ job_id: string; node_id: string }>(
    `SELECT job_id, node_id FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2
     AND status='succeeded' AND node_id=ANY($3::text[])`,
    [workspaceId, runId, sources],
  )).rows : [];
  return quoted.every((ref, i) => {
    const asset = actual[i];
    return ref.role === asset.role && (ref.role !== 'video_ref' || ref.durationSec === asset.durationSec)
      && (ref.plannedSource
        ? jobs.some(job => job.node_id === ref.plannedSource && job.job_id === asset.assetId)
        : ref.assetId === asset.assetId);
  });
}
