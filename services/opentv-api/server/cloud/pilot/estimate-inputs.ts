import type { TvCanvasGraphDocument, TvCanvasGraphNode } from '../../../../../packages/opentv-contracts/index.ts';
import type { PoolClient } from 'pg';
import { matchQuotedReferences, mediaReferences } from '../workers/gen/references.ts';
import { type Step, InvalidGraph, planSteps, quoteReferences, videoPlanDigest, videoPlanKey } from '../workers/gen/plan.ts';
import { priceNodesWithDedup } from './quote-pricing.ts';
import { prepareMediaEstimateSpec, normalizeCloudMediaModel, type CloudCatalogModelEntry } from './media.ts';
import { resolveKnownLegacyTemplateModelSlug } from './template-models.ts';
import { hasMediaModels } from '../auth/sessionCoalesce.ts';
import { findCatalogModel } from './model-capabilities.ts';
import { Denied } from './access.ts';

export function catalogForNode(node: TvCanvasGraphNode, catalog?: readonly CloudCatalogModelEntry[]) {
  if (typeof node.data.model !== 'string' || !catalog?.length) return undefined;
  const kind = node.type ?? node.data.nodeType;
  const modality = kind === 'image' || kind === 'video' || kind === 'audio' ? kind : undefined;
  return findCatalogModel(catalog, normalizeCloudMediaModel(node.data.model), modality);
}

// Never trust quote hints on a saved node. Include outputs that the batch has yet to generate.
export async function estimateInputs(
  node: TvCanvasGraphNode,
  graph: TvCanvasGraphDocument,
  planned = new Set<string>(),
  catalog: readonly CloudCatalogModelEntry[] = [],
  bindings?: Map<string, string>,
  confirmed?: Record<string, string>,
) {
  const nodeType = String(node.type ?? node.data.nodeType ?? '').trim().toLowerCase();
  const data: Record<string, unknown> = { ...node.data, nodeType, inputImages: 0, inputVideoSeconds: 0, hasVideoInput: false };
  if (nodeType !== 'video' && nodeType !== 'image') return data;
  const [step] = planSteps(graph as Parameters<typeof planSteps>[0], node.id, catalog, confirmed, true);
  const body = JSON.parse(step.body);
  if (nodeType === 'video') {
    data.resolution = body.resolution;
    data.durationSec = body.duration;
    data.aspectRatio = body.ratio;
    data.generateAudio = body.generate_audio;
  } else {
    data.resolution = body.output.resolution;
    data.aspectRatio = body.output.aspect_ratio;
  }
  const nodes = new Map(graph.nodes.map(n => [n.id, n.data]));
  const { assets, missing } = quoteReferences(step, nodes, planned, catalog);
  if (missing) {
    throw new Denied(400, 'MISSING_UPSTREAM_ASSET', `Generate the upstream ${missing.role === 'video_ref' ? 'video' : 'image'} "${missing.sourceNodeId}" first or include it in this run.`);
  }
  if (nodeType === 'video' && bindings) {
    const key = videoPlanKey(node.id);
    const value = videoPlanDigest(step, assets);
    if (confirmed?.[key] && confirmed[key] !== value) throw new Denied(409, 'QUOTE_CHANGED');
    bindings.set(key, value);
  }
  const videos = assets.filter(asset => asset.role === 'video_ref');
  data.inputImages = assets.length - videos.length;
  data.hasVideoInput = nodeType === 'video' && (videos.length > 0 || ['video-to-video', 'video-extend'].includes(String(node.data.mode)));
  if (!data.hasVideoInput) return data;

  let total = 0;
  for (const video of videos) {
    const seconds = video.durationSec;
    // A partial duration would misprice a multi-clip input.
    if (!seconds || seconds <= 0 || !Number.isFinite(seconds)) {
      total = 0;
      break;
    }
    total += seconds;
  }
  if (total > 0 && total <= 3600) data.inputVideoSeconds = Math.ceil(total);
  else console.warn('OpenTV reference duration unavailable, quoting without input_video_seconds', { nodeId: node.id });
  return data;
}

export function validateQuoteGraph(graph: {
  nodes: { id: string; data: unknown }[];
  edges?: { source: string; target: string }[];
}) {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges ?? [])) {
    throw new InvalidGraph();
  }
  const nodeIds = new Set<string>();
  const incoming = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (typeof node?.id !== 'string' || !node.id || nodeIds.has(node.id) || !node.data) {
      throw new InvalidGraph();
    }
    nodeIds.add(node.id);
    incoming.set(node.id, []);
  }
  for (const edge of graph.edges ?? []) {
    if (!nodeIds.has(edge?.source) || !nodeIds.has(edge?.target)) {
      throw new InvalidGraph();
    }
    incoming.get(edge.target)!.push(edge.source);
  }

  // Verify the full graph is acyclic before computing transitive dependencies.
  const perm = new Set<string>();
  const temp = new Set<string>();
  const checkAcyclic = (curr: string) => {
    if (perm.has(curr)) return;
    if (temp.has(curr)) throw new InvalidGraph();
    temp.add(curr);
    for (const prev of incoming.get(curr) ?? []) checkAcyclic(prev);
    temp.delete(curr);
    perm.add(curr);
  };
  for (const curr of nodeIds) checkAcyclic(curr);
}

type CatalogLoader = () => Promise<readonly CloudCatalogModelEntry[] | undefined> | undefined;

export async function requirePaidCatalog(load: CatalogLoader) {
  const models = await Promise.resolve().then(load).catch(() => undefined);
  if (!models || !hasMediaModels(models)) {
    throw new Denied(503, 'MEDIA_UNAVAILABLE', 'Model catalog is unavailable. Please retry.');
  }
  return models;
}

export function needsMediaCatalog(node: TvCanvasGraphNode) {
  return ['video', 'image', 'audio'].includes(String(node.type ?? node.data.nodeType).trim().toLowerCase());
}

// Resolve every node before grouping prices so identical specs share a lookup but retain their own tier.
export async function quoteInputs(
  selected: TvCanvasGraphNode[],
  graph: TvCanvasGraphDocument,
  resolutions: Map<string, string>,
  loadCatalog: CatalogLoader,
  confirmed?: Record<string, string>,
) {
  validateQuoteGraph(graph);
  // A retake prices only its target, but its signed video plan still refers to the original batch.
  const planned = new Set(confirmed ? Object.keys(confirmed) : selected.map(node => node.id));
  const needsCatalog = selected.some(needsMediaCatalog);
  const catalog = needsCatalog ? await requirePaidCatalog(loadCatalog) : undefined;
  const items = await Promise.all(selected.map(async node => {
    const data: Record<string, unknown> = await estimateInputs(node, graph, planned, catalog, resolutions, confirmed);
    if (typeof data.model === 'string') {
      const mapped = resolveKnownLegacyTemplateModelSlug(data.model, catalog);
      if (mapped) data.model = `opendesign:${mapped}`;
      if ((data.nodeType === 'video' || data.nodeType === 'image') && typeof data.resolution === 'string') {
        resolutions.set(node.id, data.resolution);
      }
    }
    return { ...node, data };
  }));
  return { items, catalog };
}

// Retakes do not regenerate their parents. Bind the verified outputs before
// reserving credits so a later canvas edit cannot substitute a different take.
export async function bindRetakeReferences(
  client: PoolClient, ws: string, run: string, step: Step, graph: TvCanvasGraphDocument,
) {
  if (!step.quotedReferences?.some(ref => ref.plannedSource)) return;
  const nodes = new Map(graph.nodes.map(node => [node.id, node.data]));
  const { assets, missing } = mediaReferences(step, nodes);
  if (missing) throw new Denied(400, 'MISSING_UPSTREAM_ASSET');
  if (!await matchQuotedReferences(client, ws, run, step.quotedReferences, assets)) {
    throw new Denied(409, 'QUOTE_CHANGED');
  }
  step.quotedReferences = assets;
}

// Only compare unit estimates. The signed batch total and retake budget keep
// their existing semantics, including batchCount and exact zero-credit prices.
export async function checkDeferredPrices(
  graph: TvCanvasGraphDocument,
  ids: ReadonlySet<string>,
  confirmed: Record<string, string> | undefined,
  catalog: readonly CloudCatalogModelEntry[],
  estimate: (node: TvCanvasGraphNode, entry: ReturnType<typeof catalogForNode>) => Promise<bigint>,
) {
  if (!confirmed) return;
  const selected = graph.nodes.filter(node => ids.has(node.id) && Object.hasOwn(confirmed, 'unit:' + node.id));
  if (!selected.length) return;
  const { items } = await quoteInputs(selected, graph, new Map(), async () => catalog, confirmed);
  const { costs } = await priceNodesWithDedup(items, {
    getCacheKey(node) {
      const spec = prepareMediaEstimateSpec(node.data, process.env, catalogForNode(node, catalog));
      return { key: spec.cacheKey, batchCount: 1 };
    },
    estimateUnit: node => estimate({ ...node, data: { ...node.data, batchCount: 1 } }, catalogForNode(node, catalog)),
  });
  for (const [id, cost] of costs) {
    if (String(cost) !== confirmed['unit:' + id]) throw new Denied(409, 'QUOTE_CHANGED');
  }
}
