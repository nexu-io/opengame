import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  INTERNAL_SERVICE_TOKEN_HEADER,
  OPENTV_APP_PREFIX,
  type TvCanvasGraphDocument,
  type TvInternalAuthorResponse,
  type TvInternalCanvasRecord,
  type TvInternalInteractiveStoryGraph,
  type TvInternalJobRecord,
  type TvInternalProduceResponse,
  type TvInternalProjectListItem,
  type TvInternalQuoteCard,
  type TvSuperAgentCanvasSummary,
} from '../../../../../packages/opentv-contracts/index.ts';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import { createBlankStory } from '../../../../../packages/opentv-shared/interactive-templates.ts';
import {
  INTERACTIVE_SCHEMA_VERSION,
  type InteractiveStoryDocument,
  type StoryAspectRatio,
  type StoryNode,
} from '../../../../../packages/opentv-shared/interactive-types.ts';
import { digest } from '../auth/amr.ts';
import { Denied } from '../pilot/access.ts';
import { fingerprint, selectQuotedNodes, signQuoteCard } from '../pilot/quotes.ts';
import { orderKey } from '../workers/gen/plan.ts';
import { channel, transport, type Transport } from '../workers/gen/queue.ts';
import {
  draftSchema as adaptDraftSchema,
  session as adaptSession,
  sessions as adaptSessions,
  validDraft as validAdaptDraft,
} from './adapt/store.ts';
import { build as buildAdaptWorkflow } from './adapt/workflow.ts';
import {
  importCanvas as importCanvasToInteractiveStory,
  link as linkInteractiveStoryNode,
} from './interactive/canvas.ts';
import {
  canvasLinkSchema,
  importSchema,
  storyIdSchema,
  storySchema,
} from './interactive/schema.ts';
import {
  create as createInteractiveStory,
  save as saveInteractiveStory,
} from './interactive/stories.ts';
import { canvasFields } from './projects/canvases.ts';
import { transaction } from './projects/common.ts';
import { createProject } from './projects/templates.ts';

function invalidInputBody(error: z.ZodError) {
  const issues = error.issues.slice(0, 8).map(issue => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  const detail = issues.map(i => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
  return {
    error: 'invalid_input' as const,
    message: detail ? `invalid_input: ${detail}` : 'invalid_input',
    issues,
  };
}

const FLAT_NODE_DATA_FIELDS = [
  'label',
  'title',
  'name',
  'prompt',
  'text',
  'content',
  'script',
  'description',
  'mode',
  'imageMode',
  'videoMode',
  'model',
  'modelId',
  'aspectRatio',
  'duration',
  'durationSec',
  'scriptShots',
  'characterName',
  'voiceId',
] as const;

const CANONICAL_NODE_TYPES = new Set([
  'text',
  'script',
  'image',
  'video',
  'director',
  'editor',
  'audio',
  'stage3d',
]);

const NODE_TYPE_ALIASES: Record<string, string> = {
  shot: 'text',
  storyboard: 'text',
  beat: 'text',
  scene: 'text',
  outline: 'text',
  dialogue: 'text',
  prompt: 'text',
  note: 'text',
  narration: 'text',
  caption: 'text',
  character: 'image',
  turnaround: 'image',
  keyframe: 'image',
  frame: 'image',
  poster: 'image',
  still: 'image',
  img: 'image',
  photo: 'image',
  illustration: 'image',
  ref: 'image',
  reference: 'image',
  visual: 'image',
  clip: 'video',
  motion: 'video',
  vid: 'video',
  videoshot: 'video',
  video_shot: 'video',
  animation: 'video',
  movie: 'video',
  cut: 'video',
  film: 'video',
  voice: 'audio',
  voiceover: 'audio',
  tts: 'audio',
  bgm: 'audio',
  sfx: 'audio',
  music: 'audio',
  sound: 'audio',
  narration_audio: 'audio',
  stitch: 'editor',
  timeline: 'editor',
  compose: 'editor',
  montage: 'editor',
  final: 'editor',
  export: 'editor',
  '3d': 'stage3d',
  sculta: 'stage3d',
  stage: 'stage3d',
  blocking: 'stage3d',
};

function normalizeCanonicalNodeType(rawType: unknown, data: Record<string, unknown>): string | undefined {
  const candidate =
    typeof rawType === 'string' && rawType.trim()
      ? rawType.trim().toLowerCase()
      : typeof data.nodeType === 'string' && data.nodeType.trim()
        ? data.nodeType.trim().toLowerCase()
        : '';
  if (!candidate) return undefined;
  if (CANONICAL_NODE_TYPES.has(candidate)) return candidate;
  const mapped = NODE_TYPE_ALIASES[candidate];
  if (mapped === 'text' && Array.isArray(data.scriptShots) && data.scriptShots.length > 0) {
    return 'script';
  }
  return mapped ?? 'text';
}

function normalizeNodeDataFields(rawData: Record<string, unknown>, nodeId: string, nodeType?: string): Record<string, unknown> {
  const data: Record<string, unknown> = { ...rawData };
  if (typeof data.label !== 'string' || !data.label.trim()) {
    const alias = [data.title, data.name].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    if (alias) {
      data.label = alias.trim();
    } else {
      const kind = typeof nodeType === 'string' && nodeType.trim() ? nodeType.trim() : 'node';
      data.label = `${kind} (${nodeId})`;
    }
  }
  if (typeof data.prompt !== 'string' || !data.prompt.trim()) {
    const textAlias = [data.text, data.content, data.script, data.description].find(
      v => typeof v === 'string' && v.trim(),
    ) as string | undefined;
    if (textAlias) {
      data.prompt = textAlias;
    }
  }
  if ((typeof data.model !== 'string' || !data.model.trim()) && typeof data.modelId === 'string' && data.modelId.trim()) {
    data.model = data.modelId.trim();
  }
  if (
    typeof data.durationSec !== 'number'
    && typeof data.duration === 'number'
    && Number.isFinite(data.duration)
    && data.duration > 0
  ) {
    data.durationSec = Math.max(1, Math.round(data.duration));
  }
  return data;
}

function ensureNodeLabel<T extends { id: string; type?: string; position?: { x: number; y: number }; data?: Record<string, unknown> }>(node: T): T {
  const raw = node as Record<string, unknown>;
  const data: Record<string, unknown> =
    node.data && typeof node.data === 'object' && !Array.isArray(node.data) ? { ...node.data } : {};
  for (const key of FLAT_NODE_DATA_FIELDS) {
    if (raw[key] !== undefined && data[key] === undefined) {
      data[key] = raw[key];
    }
  }
  const canonicalType = normalizeCanonicalNodeType(node.type, data);
  const normalizedData = normalizeNodeDataFields(data, node.id, canonicalType ?? node.type);
  const cleaned: Record<string, unknown> = {
    ...raw,
    ...(canonicalType ? { type: canonicalType } : {}),
    data: normalizedData,
  };
  for (const key of FLAT_NODE_DATA_FIELDS) {
    delete cleaned[key];
  }
  return cleaned as T;
}

function preprocessAuthorNode(rawNode: unknown): unknown {
  if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) return rawNode;
  const rec = rawNode as Record<string, unknown>;
  const id =
    typeof rec.id === 'string' && rec.id.trim()
      ? rec.id
      : typeof rec.nodeId === 'string' && rec.nodeId.trim()
        ? rec.nodeId
        : typeof rec.id === 'number' && Number.isFinite(rec.id)
          ? String(rec.id)
          : undefined;
  const next: Record<string, unknown> = { ...rec };
  if (id !== undefined) next.id = id;
  if (next.type !== undefined && typeof next.type !== 'string') {
    delete next.type;
  }
  return next;
}

function preprocessAuthorEdge(rawEdge: unknown): unknown {
  if (!rawEdge || typeof rawEdge !== 'object' || Array.isArray(rawEdge)) return rawEdge;
  const rec = rawEdge as Record<string, unknown>;
  const source = [rec.source, rec.from, rec.fromNodeId, rec.fromId, rec.sourceNodeId].find(
    v => typeof v === 'string' && v.trim().length > 0,
  ) as string | undefined;
  const target = [rec.target, rec.to, rec.toNodeId, rec.toId, rec.targetNodeId].find(
    v => typeof v === 'string' && v.trim().length > 0,
  ) as string | undefined;
  const sourceHandle =
    typeof rec.sourceHandle === 'string'
      ? rec.sourceHandle
      : typeof rec.fromHandle === 'string'
        ? rec.fromHandle
        : undefined;
  const targetHandle =
    typeof rec.targetHandle === 'string'
      ? rec.targetHandle
      : typeof rec.toHandle === 'string'
        ? rec.toHandle
        : undefined;
  return {
    ...rec,
    ...(source ? { source } : {}),
    ...(target ? { target } : {}),
    ...(sourceHandle !== undefined ? { sourceHandle } : {}),
    ...(targetHandle !== undefined ? { targetHandle } : {}),
  };
}

function preprocessAuthorGraph(rawGraph: unknown): unknown {
  if (!rawGraph || typeof rawGraph !== 'object' || Array.isArray(rawGraph)) return rawGraph;
  const rec = rawGraph as Record<string, unknown>;
  return {
    ...rec,
    ...(Array.isArray(rec.nodes) ? { nodes: rec.nodes.map(preprocessAuthorNode) } : {}),
    ...(Array.isArray(rec.edges) ? { edges: rec.edges.map(preprocessAuthorEdge) } : {}),
  };
}

const AUTHOR_OP_ALIASES: Record<string, string> = {
  patch_node: 'update_node',
  edit_node: 'update_node',
  modify_node: 'update_node',
  set_node: 'update_node',
  update: 'update_node',
  create_node: 'add_node',
  insert_node: 'add_node',
  remove_node: 'delete_node',
  add_edge: 'connect_nodes',
  create_edge: 'connect_nodes',
  link_nodes: 'connect_nodes',
  connect: 'connect_nodes',
  remove_edge: 'disconnect_nodes',
  delete_edge: 'disconnect_nodes',
  unlink_nodes: 'disconnect_nodes',
  disconnect: 'disconnect_nodes',
};

function preprocessAuthorOperation(rawOp: unknown): unknown {
  if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) return rawOp;
  const rawRec = rawOp as Record<string, unknown>;
  const rawOpName = typeof rawRec.op === 'string'
    ? rawRec.op.trim().toLowerCase()
    : typeof rawRec.action === 'string'
      ? rawRec.action.trim().toLowerCase()
      : '';
  const mappedOp = AUTHOR_OP_ALIASES[rawOpName] ?? rawRec.op;
  const rec: Record<string, unknown> = mappedOp !== rawRec.op ? { ...rawRec, op: mappedOp } : rawRec;
  const op = rec.op;
  if (op === 'replace_graph' && rec.graph) {
    return { ...rec, graph: preprocessAuthorGraph(rec.graph) };
  }
  if (op === 'add_node') {
    if (rec.node) {
      return { ...rec, node: preprocessAuthorNode(rec.node) };
    }
    if (typeof rec.id === 'string' || typeof rec.nodeId === 'string') {
      const { op: _op, ...rest } = rec;
      return { op: 'add_node', node: preprocessAuthorNode(rest) };
    }
  }
  if (op === 'update_node') {
    const nodeObj = rec.node && typeof rec.node === 'object' && !Array.isArray(rec.node)
      ? (rec.node as Record<string, unknown>)
      : undefined;
    const nodeId = typeof rec.nodeId === 'string'
      ? rec.nodeId
      : typeof rec.id === 'string'
        ? rec.id
        : typeof rec.node_id === 'string'
          ? rec.node_id
          : typeof nodeObj?.id === 'string'
            ? nodeObj.id
            : undefined;
    const patchCandidate = [rec.patch, rec.updates, rec.fields].find(
      v => v && typeof v === 'object' && !Array.isArray(v),
    ) as Record<string, unknown> | undefined;
    const unwrappedPatch =
      patchCandidate?.data && typeof patchCandidate.data === 'object' && !Array.isArray(patchCandidate.data)
        ? (patchCandidate.data as Record<string, unknown>)
        : patchCandidate;
    const rawData = rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
      ? (rec.data as Record<string, unknown>)
      : unwrappedPatch
        ? unwrappedPatch
        : nodeObj?.data && typeof nodeObj.data === 'object' && !Array.isArray(nodeObj.data)
          ? (nodeObj.data as Record<string, unknown>)
          : undefined;
    const patch: Record<string, unknown> = rawData ? { ...rawData } : {};
    for (const key of FLAT_NODE_DATA_FIELDS) {
      if (rec[key] !== undefined && patch[key] === undefined) patch[key] = rec[key];
      if (nodeObj?.[key] !== undefined && patch[key] === undefined) patch[key] = nodeObj[key];
    }
    if (nodeId && Object.keys(patch).length > 0) {
      return {
        op: 'update_node',
        nodeId,
        data: patch,
        ...(nodeObj?.position ? { node: { id: nodeId, position: nodeObj.position, data: {} } } : {}),
      };
    }
  }
  if (op === 'delete_node' && !rec.nodeId && typeof rec.id === 'string') {
    return { op: 'delete_node', nodeId: rec.id };
  }
  if (op === 'connect_nodes') {
    if (rec.edge) {
      return { ...rec, edge: preprocessAuthorEdge(rec.edge) };
    }
    const source = [rec.source, rec.from, rec.fromNodeId].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    const target = [rec.target, rec.to, rec.toNodeId].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    if (source && target) {
      const edge: Record<string, unknown> = {
        source,
        target,
        ...(typeof rec.id === 'string' ? { id: rec.id } : {}),
        ...(typeof rec.edgeId === 'string' ? { id: rec.edgeId } : {}),
        ...(typeof rec.sourceHandle === 'string' ? { sourceHandle: rec.sourceHandle } : typeof rec.fromHandle === 'string' ? { sourceHandle: rec.fromHandle } : {}),
        ...(typeof rec.targetHandle === 'string' ? { targetHandle: rec.targetHandle } : typeof rec.toHandle === 'string' ? { targetHandle: rec.toHandle } : {}),
        ...(typeof rec.label === 'string' ? { label: rec.label } : {}),
      };
      return { op: 'connect_nodes', edge };
    }
  }
  return rawOp;
}

function preprocessAuthorRequestBody(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const rec = raw as Record<string, unknown>;
  return {
    ...rec,
    ...(rec.graph !== undefined ? { graph: preprocessAuthorGraph(rec.graph) } : {}),
    ...(Array.isArray(rec.operations) ? { operations: rec.operations.map(preprocessAuthorOperation) } : {}),
  };
}

const FIRST_LAST_FRAME_MODES = new Set([
  'first-last-frame',
  'first_last_frame',
  'flf',
  'first-last-frame-to-video',
  'first_last_frame_to_video',
]);

/**
 * Single-layer deterministic normalization applied immediately before persisting
 * authored graphs:
 * - Normalizes legacy image mode `image-edit` -> canonical `image-to-image` on image nodes.
 * - Normalizes legacy edge target handle `end_frame` -> canonical `last_frame` on `first-last-frame` video nodes.
 */
function assignDefaultDagPositions<
  N extends { id: string; position?: { x: number; y: number } },
  E extends { source: string; target: string },
>(nodes: N[], edges: E[]): N[] {
  if (!nodes.some(n => !n.position)) return nodes;
  const idSet = new Set(nodes.map(n => n.id));
  const parents = new Map<string, string[]>();
  for (const n of nodes) parents.set(n.id, []);
  for (const e of edges) {
    if (idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target) {
      parents.get(e.target)!.push(e.source);
    }
  }
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const cached = depthMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxParent = -1;
    for (const p of parents.get(id) ?? []) {
      maxParent = Math.max(maxParent, depthOf(p));
    }
    visiting.delete(id);
    const d = maxParent + 1;
    depthMemo.set(id, d);
    return d;
  };
  const colRows = new Map<number, number>();
  return nodes.map(n => {
    if (n.position) return n;
    const col = depthOf(n.id);
    const row = colRows.get(col) ?? 0;
    colRows.set(col, row + 1);
    return {
      ...n,
      position: {
        x: 120 + col * 440,
        y: 120 + row * 380,
      },
    };
  });
}

function normalizeAuthorGraph(graph: TvCanvasGraphDocument): TvCanvasGraphDocument {
  const firstLastFrameVideoIds = new Set<string>();
  const nodes = graph.nodes.map(node => {
    const labeled = ensureNodeLabel(node);
    const data = { ...labeled.data };
    const type = String(labeled.type ?? data.nodeType ?? '').trim().toLowerCase();
    if (type === 'image') {
      if (typeof data.mode === 'string' && data.mode.trim().toLowerCase() === 'image-edit') {
        data.mode = 'image-to-image';
      }
      if (typeof data.imageMode === 'string' && data.imageMode.trim().toLowerCase() === 'image-edit') {
        data.imageMode = 'image-to-image';
      }
    } else if (type === 'video') {
      const mode = String(data.mode ?? data.videoMode ?? '').trim().toLowerCase();
      if (FIRST_LAST_FRAME_MODES.has(mode)) {
        firstLastFrameVideoIds.add(labeled.id);
      }
    }
    return { ...labeled, data };
  });

  const edges = graph.edges.map((edge, idx) => {
    const withId =
      typeof edge.id === 'string' && edge.id.trim()
        ? edge
        : { ...edge, id: `e-${edge.source}-${edge.target}-${idx}` };
    if (
      firstLastFrameVideoIds.has(withId.target)
      && typeof withId.targetHandle === 'string'
      && withId.targetHandle.trim().toLowerCase() === 'end_frame'
    ) {
      return { ...withId, targetHandle: 'last_frame' };
    }
    return withId;
  });

  return { ...graph, nodes, edges };
}

const idStr = z.string().trim().min(1).max(128);
const workspaceIdStr = z.string().trim().regex(/^[\w-]+$/);
const revisionStr = z.string().regex(/^[0-9]{1,19}$/);

const createCanvasSchema = z.strictObject({
  requestId: idStr,
  workspaceId: workspaceIdStr,
  memberId: idStr.optional(),
  name: z.string().trim().min(1).max(120),
  initialPrompt: z.string().max(16_000).optional(),
  aspectRatio: z.string().trim().max(16).optional(),
  scenario: z.enum(['short-drama', 'comic-drama', 'commercial-film', 'music-mv', 'interactive-drama']).optional(),
  referenceUrl: z.string().trim().max(2000).optional(),
});

const renameProjectSchema = z.strictObject({
  workspaceId: workspaceIdStr,
  title: z.string().trim().min(1).max(120).optional(),
  requestId: idStr.optional(),
});

const canvasNodeSchema = z.looseObject({
  id: idStr,
  type: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});

const canvasEdgeSchema = z.looseObject({
  id: z.string().optional(),
  source: idStr,
  target: idStr,
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
  label: z.string().optional(),
});

const canvasGraphSchema = z.looseObject({
  nodes: z.array(canvasNodeSchema).default([]),
  edges: z.array(canvasEdgeSchema).default([]),
  aspectRatio: z.string().optional(),
  targetDurationSec: z.number().optional(),
  maxDurationSec: z.number().optional(),
  consistencyLock: z.record(z.string(), z.unknown()).optional(),
});

const authorOpSchema = z.strictObject({
  op: z.enum(['replace_graph', 'add_node', 'update_node', 'delete_node', 'connect_nodes', 'disconnect_nodes']),
  graph: canvasGraphSchema.optional(),
  node: canvasNodeSchema.optional(),
  nodeId: idStr.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  edge: canvasEdgeSchema.optional(),
  edgeId: idStr.optional(),
  source: idStr.optional(),
  target: idStr.optional(),
});

const authorRequestSchema = z.strictObject({
  requestId: idStr,
  workspaceId: workspaceIdStr,
  memberId: idStr.optional(),
  projectId: idStr,
  canvasId: idStr.optional(),
  expectedRevision: revisionStr,
  graph: canvasGraphSchema.optional(),
  operations: z.array(authorOpSchema).min(1).max(200).optional(),
});

const quotePreviewSchema = z.strictObject({
  workspaceId: workspaceIdStr,
  memberId: idStr,
  projectId: idStr,
  canvasId: idStr,
  expectedRevision: revisionStr,
  batchId: idStr,
  stage: z.enum(['casting', 'keyframes', 'production', 'stitch', 'retake']).optional(),
  nodeId: idStr.optional(),
  nodeIds: z.array(idStr).max(100).optional(),
});

const produceRequestSchema = z.strictObject({
  requestId: idStr,
  workspaceId: workspaceIdStr,
  memberId: idStr,
  role: z.string().max(64).optional(),
  projectId: idStr,
  canvasId: idStr,
  expectedRevision: revisionStr,
  batchId: idStr,
  quoteId: z.string().trim().min(1).max(256),
  stage: z.enum(['casting', 'keyframes', 'production', 'stitch', 'retake']).optional(),
  nodeId: idStr.optional(),
  targetNodeId: idStr.optional(),
});

const FORBIDDEN_OUTPUT_KEYS = new Set([
  'outputAssets',
  'outputAsset',
  'outputAssetId',
  'outputUrl',
  'outputMedia',
  'outputs',
  'outputText',
  'takeHistory',
  'activeTakeIndex',
  'activeTakeId',
  'lastJobId',
  'lastCostUsd',
  'generatedUrl',
  'generatedMediaUrl',
  'generatedAssets',
  'generatedAssetId',
  'generatedAt',
  'generationRunId',
  'resultUrl',
  'resultMedia',
  'resultAssets',
  'renderedUrl',
  'renderUrl',
  'artifactUrl',
  'mediaUrl',
  'videoUrl',
  'imageUrl',
  'audioUrl',
  'finalVideoUrl',
  'previewOutputUrl',
  'stitchedVideoUrl',
]);

const FORBIDDEN_STATUS_VALUES = new Set(['completed', 'succeeded', 'done', 'generated']);
const ALLOWED_USER_REFERENCE_SUBTREE_KEYS = new Set(['referenceAssets', 'uploadedAssets', 'consistencyLock']);
const MAX_OUTPUT_SCAN_DEPTH = 8;

const BLOCKED_SOCIAL_HOST_SUFFIXES = [
  'douyin.com',
  'iesdouyin.com',
  'douyinvod.com',
  'xiaohongshu.com',
  'xhslink.com',
  'xhscdn.com',
  'bilibili.com',
  'b23.tv',
  'bilivideo.com',
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'tiktok.com',
  'tiktokv.com',
];

function isSocialBlockedUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    return BLOCKED_SOCIAL_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

function scanValueForForbiddenOutputWrites(value: unknown, depth: number): string | null {
  if (depth > MAX_OUTPUT_SCAN_DEPTH || value === null || value === undefined || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const bad = scanValueForForbiddenOutputWrites(item, depth + 1);
      if (bad) return bad;
    }
    return null;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined) continue;
    if (FORBIDDEN_OUTPUT_KEYS.has(key)) return key;
    if (
      depth === 0
      && key === 'status'
      && typeof entry === 'string'
      && FORBIDDEN_STATUS_VALUES.has(entry.trim().toLowerCase())
    ) {
      return `status=${entry}`;
    }
    if (entry && typeof entry === 'object' && !ALLOWED_USER_REFERENCE_SUBTREE_KEYS.has(key)) {
      const nested = scanValueForForbiddenOutputWrites(entry, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function hasForbiddenOutputWrites(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  return scanValueForForbiddenOutputWrites(data, 0);
}

function canonicalReplacer(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function canonicalGraphJson(graph: TvCanvasGraphDocument): string {
  return JSON.stringify(graph ?? { nodes: [], edges: [] }, canonicalReplacer);
}

function computeInternalFingerprint(input: {
  projectId: string;
  canvasId: string;
  expectedRevision: string;
  batchId: string;
  nodeId?: string;
  graph: TvCanvasGraphDocument;
  graphText?: string | null;
}): string {
  const serialized = typeof input.graphText === 'string'
    ? input.graphText
    : canonicalGraphJson(input.graph);
  return fingerprint(
    input.projectId,
    {
      canvasId: input.canvasId,
      expectedRevision: input.expectedRevision,
      batchId: input.batchId,
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    },
    serialized,
  );
}

function embedPathFor(projectId: string, canvasId: string): string {
  return `${OPENTV_APP_PREFIX}/projects/${encodeURIComponent(projectId)}/canvas/${encodeURIComponent(canvasId)}?cloud=1&embed=studio`;
}

function verifyInternalToken(actual: string | undefined, expected: string): boolean {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface InternalSuperAgentRoutesOptions {
  /** Secret used to sign quote preview IDs (defaults to serviceToken when omitted). */
  readonly quoteSecret?: string;
  /** Optional Redis/BullMQ transport for real-time SSE & media job dispatch. */
  readonly bus?: Transport;
  /** Optional node cost estimator returning exact positive integer credits per priced node. */
  readonly estimateNodeCredits?: (
    node: { id: string; type?: string; data: Record<string, unknown> },
    actor: { workspaceId: string; memberId: string; role: string },
  ) => Promise<bigint>;
}

export async function defaultEstimateNodeCredits(node: { type?: string; data: Record<string, unknown> }): Promise<bigint> {
  const explicit = node.data?.estimatedCredits;
  if (typeof explicit === 'number' && Number.isSafeInteger(explicit) && explicit > 0) return BigInt(explicit);
  const type = String(node.type ?? node.data?.nodeType ?? '').toLowerCase();
  if (type === 'video') {
    const dur = typeof node.data?.durationSec === 'number' && node.data.durationSec > 0 ? Math.ceil(node.data.durationSec) : 5;
    return BigInt(dur * 20);
  }
  if (type === 'image') return 15n;
  if (type === 'audio') return 10n;
  return 0n;
}

/**
 * Contract ② (`opengame-api` SuperAgent -> `opentv-api`):
 * Coarse-grained atomic internal HTTP endpoints protected by `OPENTV_SUPERAGENT_SERVICE_TOKEN`.
 * Backed directly by OpenTV PostgreSQL tables (`tv_projects`, `tv_canvases`,
 * `tv_quote_confirmations`, `tv_dag_runs`, `tv_jobs`, `tv_interactive_stories`).
 */
export function internalSuperAgentRoutes(
  db: Pool,
  serviceToken: string,
  options: InternalSuperAgentRoutesOptions = {},
) {
  const app = new Hono();
  const quoteSecret = options.quoteSecret || serviceToken;
  const estimateCredits: NonNullable<InternalSuperAgentRoutesOptions['estimateNodeCredits']> =
    options.estimateNodeCredits
    ?? (async () => {
      throw new Denied(503, 'PRICING_UNAVAILABLE');
    });
  let sharedBus: Transport | undefined = options.bus;
  const getBus = (): Transport | null => {
    if (sharedBus) return sharedBus;
    if (!process.env.REDIS_URL) return null;
    try {
      sharedBus = transport(process.env);
      const opened = sharedBus;
      process.once('SIGTERM', () => {
        void opened.close();
      });
      return sharedBus;
    } catch {
      // fail-open: Redis transport unavailable; authoring still succeeds in Postgres
      return null;
    }
  };

  app.use('*', async (c, next) => {
    if (!verifyInternalToken(c.req.header(INTERNAL_SERVICE_TOKEN_HEADER), serviceToken)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  });

  app.get('/health', c => c.json({ ok: true, service: 'opentv-api' }));

  // 1. List TV projects + primary canvas metadata
  app.get('/projects', async c => {
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const rawLimit = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
    const { rows } = await db.query<{
      project_id: string;
      title: string;
      created_at: Date;
      canvas_id: string | null;
      graph: TvCanvasGraphDocument | null;
      revision: string | null;
    }>(
      `SELECT p.project_id, p.title, p.created_at, c.canvas_id, c.graph, c.revision::text
       FROM tv_projects p
       LEFT JOIN LATERAL (
         SELECT canvas_id, graph, revision FROM tv_canvases
         WHERE workspace_id = p.workspace_id AND project_id = p.project_id
         ORDER BY CASE WHEN jsonb_typeof(graph->'nodes') = 'array' THEN jsonb_array_length(graph->'nodes') ELSE 0 END DESC, revision DESC, canvas_id ASC
         LIMIT 1
       ) c ON true
       WHERE p.workspace_id = $1 AND p.project_id <> 'adapt-studio'
       ORDER BY p.created_at DESC, p.project_id
       LIMIT $2`,
      [workspaceId, limit],
    );
    const projects: TvInternalProjectListItem[] = rows.map(row => {
      const canvasId = row.canvas_id ?? 'default';
      const nodes = Array.isArray(row.graph?.nodes) ? row.graph.nodes : [];
      const edges = Array.isArray(row.graph?.edges) ? row.graph.edges : [];
      return {
        projectId: row.project_id,
        canvasId,
        name: row.title,
        revision: row.revision ?? '1',
        ...(typeof row.graph?.aspectRatio === 'string' ? { aspectRatio: row.graph.aspectRatio } : {}),
        nodeCount: nodes.length,
        edgeCount: edges.length,
        updatedAt: row.created_at instanceof Date ? row.created_at.toISOString() : undefined,
        embedPath: embedPathFor(row.project_id, canvasId),
      };
    });
    return c.json({ projects, nextCursor: null });
  });

  // 2. Create project + initial canvas in a single initial DB write
  app.post('/canvases', async c => {
    const parsed = createCanvasSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalidInputBody(parsed.error), 400);
    const { requestId, workspaceId, memberId, name, aspectRatio, initialPrompt, scenario, referenceUrl } = parsed.data;
    const trimmedPrompt = initialPrompt?.trim();
    const trimmedRefUrl = referenceUrl?.trim();

    if (trimmedRefUrl && isSocialBlockedUrl(trimmedRefUrl)) {
      return c.json(
        {
          code: 'SOCIAL_VIDEO_URL_UNSUPPORTED',
          error: 'Social video links cannot be scraped in cloud; upload a local MP4 file instead.',
          actionRequired: 'upload_local_mp4',
        },
        422,
      );
    }

    const result = await transaction(db, async client => {
      // Serialize concurrent retries for the same (workspaceId, requestId).
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [workspaceId, requestId]);
      const existing = await client.query<{ project_id: string; canvas_id: string; title: string }>(
        `SELECT project_id, canvas_id, title FROM tv_internal_canvas_requests
         WHERE workspace_id = $1 AND request_id = $2`,
        [workspaceId, requestId],
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        const revRow = await client.query<{ revision: string }>(
          `SELECT revision::text FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
          [workspaceId, row.project_id, row.canvas_id],
        );
        return {
          replayed: true,
          projectId: row.project_id,
          canvasId: row.canvas_id,
          title: row.title,
          revision: String(revRow.rows[0]?.revision ?? '1'),
        };
      }

      const createdProject = await createProject(client, workspaceId, memberId ?? 'super-agent', name);
      const initialNodes: Array<Record<string, unknown>> = [];
      const nodePositions: Record<string, { x: number; y: number }> = {};
      if (trimmedPrompt || trimmedRefUrl) {
        const nodeId = 'node-initial-prompt';
        initialNodes.push({
          id: nodeId,
          type: 'text',
          position: { x: 160, y: 160 },
          data: {
            label: 'Initial Brief',
            ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
            ...(trimmedRefUrl ? { referenceUrl: trimmedRefUrl } : {}),
          },
        });
        nodePositions[nodeId] = { x: 160, y: 160 };
      }

      const initialGraph = {
        name: 'Canvas 1',
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(scenario ? { scenario } : {}),
        ...(trimmedRefUrl ? { referenceUrl: trimmedRefUrl } : {}),
        nodes: initialNodes,
        edges: [],
      };
      const canvasId = randomUUID();
      const { rows: [createdCanvas] } = await client.query<{ id: string; revision: string }>(
        `INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
         RETURNING ${canvasFields}`,
        [workspaceId, createdProject.id, canvasId, JSON.stringify(initialGraph), JSON.stringify(nodePositions)],
      );

      await client.query(
        `INSERT INTO tv_internal_canvas_requests (workspace_id, request_id, project_id, canvas_id, title)
         VALUES ($1, $2, $3, $4, $5)`,
        [workspaceId, requestId, createdProject.id, createdCanvas.id, createdProject.title],
      );

      return {
        replayed: false,
        projectId: createdProject.id,
        canvasId: createdCanvas.id,
        title: createdProject.title,
        revision: String(createdCanvas.revision ?? '1'),
      };
    });

    const summary: TvSuperAgentCanvasSummary = {
      projectId: result.projectId,
      canvasId: result.canvasId,
      name: result.title,
      revision: result.revision,
      embedPath: embedPathFor(result.projectId, result.canvasId),
    };
    return c.json(summary, result.replayed ? 200 : 201);
  });

  // 3. Rename project metadata
  app.patch('/projects/:projectId', async c => {
    const projectId = c.req.param('projectId');
    const parsed = renameProjectSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !parsed.data.title) return c.json({ error: 'invalid_input' }, 400);
    const { rows } = await db.query<{ project_id: string; title: string }>(
      `UPDATE tv_projects SET title = $3 WHERE workspace_id = $1 AND project_id = $2 RETURNING project_id, title`,
      [parsed.data.workspaceId, projectId, parsed.data.title],
    );
    if (!rows.length) return c.json({ error: 'PROJECT_NOT_FOUND' }, 404);
    return c.json({ projectId: rows[0].project_id, name: rows[0].title });
  });

  // 4. Read project canvas (supports optional canvasId; returns graph + active job / quote hints)
  app.get('/projects/:projectId/canvas', async c => {
    const projectId = c.req.param('projectId');
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const requestedCanvasId = c.req.query('canvasId');

    const proj = await db.query<{ title: string }>(
      `SELECT title FROM tv_projects WHERE workspace_id = $1 AND project_id = $2`,
      [workspaceId, projectId],
    );
    if (!proj.rowCount) return c.json({ error: 'PROJECT_NOT_FOUND' }, 404);

    let canvasId = requestedCanvasId ?? '';
    let graph: TvCanvasGraphDocument | undefined;
    let rawGraphText: string | undefined;
    let revision = '1';

    if (canvasId) {
      const { rows } = await db.query<{
        canvas_id?: string;
        graph: TvCanvasGraphDocument;
        graph_text?: string;
        revision: string;
      }>(
        `SELECT canvas_id, graph, graph::text AS graph_text, revision::text FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
        [workspaceId, projectId, canvasId],
      );
      if (!rows.length) return c.json({ error: 'CANVAS_NOT_FOUND' }, 404);
      graph = (rows[0].graph ?? { nodes: [], edges: [] }) as TvCanvasGraphDocument;
      rawGraphText = typeof rows[0].graph_text === 'string' ? rows[0].graph_text : undefined;
      revision = String(rows[0].revision);
    } else {
      const { rows } = await db.query<{
        canvas_id: string;
        graph: TvCanvasGraphDocument;
        graph_text?: string;
        revision: string;
      }>(
        `SELECT canvas_id, graph, graph::text AS graph_text, revision::text FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2
         ORDER BY CASE WHEN jsonb_typeof(graph->'nodes') = 'array' THEN jsonb_array_length(graph->'nodes') ELSE 0 END DESC, revision DESC, canvas_id ASC
         LIMIT 1`,
        [workspaceId, projectId],
      );
      if (!rows.length) return c.json({ error: 'CANVAS_NOT_FOUND' }, 404);
      canvasId = rows[0].canvas_id;
      graph = rows[0].graph ?? { nodes: [], edges: [] };
      rawGraphText = typeof rows[0].graph_text === 'string' ? rows[0].graph_text : undefined;
      revision = rows[0].revision;
    }

    const [activeJobsRes, quoteRes] = await Promise.all([
      db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id)
         WHERE r.workspace_id = $1 AND r.project_id = $2 AND r.canvas_id = $3
           AND j.status IN ('queued', 'running', 'submitting', 'cancelling')`,
        [workspaceId, projectId, canvasId],
      ),
      db.query<{ quote_id: string }>(
        `SELECT quote_id FROM tv_quote_confirmations
         WHERE workspace_id = $1 AND project_id = $2 AND revoked_at IS NULL AND expires_at > clock_timestamp()
         ORDER BY confirmed_at DESC LIMIT 1`,
        [workspaceId, projectId],
      ),
    ]);

    const record: TvInternalCanvasRecord = {
      projectId,
      canvasId,
      name: proj.rows[0].title,
      revision,
      ...(typeof graph.aspectRatio === 'string' ? { aspectRatio: graph.aspectRatio } : {}),
      graph: {
        nodes: Array.isArray(graph.nodes) ? graph.nodes : [],
        edges: Array.isArray(graph.edges) ? graph.edges : [],
        ...(graph.aspectRatio ? { aspectRatio: graph.aspectRatio } : {}),
        ...(graph.targetDurationSec !== undefined ? { targetDurationSec: graph.targetDurationSec } : {}),
        ...(graph.maxDurationSec !== undefined ? { maxDurationSec: graph.maxDurationSec } : {}),
        ...(graph.consistencyLock ? { consistencyLock: graph.consistencyLock } : {}),
      },
      ...(rawGraphText !== undefined ? { rawGraphText } : {}),
      ...(quoteRes.rows[0]?.quote_id ? { pendingQuoteId: quoteRes.rows[0].quote_id } : {}),
      activeJobs: Number(activeJobsRes.rows[0]?.cnt ?? '0'),
      embedPath: embedPathFor(projectId, canvasId),
    };
    return c.json(record);
  });

  // 5. Batch DAG graph authoring with CAS revision lock and AI output-slot write protection
  app.post('/projects/:projectId/canvas/author', async c => {
    const rawBody = await c.req.json().catch(() => null);
    // Check raw payload before any normalization so flat forbidden keys cannot bypass validation.
    const rawBadKey =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? hasForbiddenOutputWrites(rawBody as Record<string, unknown>)
        : null;
    if (rawBadKey) return c.json({ error: 'TV_OUTPUT_SLOT_WRITE_FORBIDDEN', field: rawBadKey }, 400);

    const parsed = authorRequestSchema.safeParse(preprocessAuthorRequestBody(rawBody));
    if (!parsed.success) return c.json(invalidInputBody(parsed.error), 400);
    const input = parsed.data;

    // Defense-in-depth: forbid AI media output slot writes at the OpenTV service layer too.
    if (input.graph) {
      for (const node of input.graph.nodes) {
        const badKey = hasForbiddenOutputWrites(node);
        if (badKey) return c.json({ error: 'TV_OUTPUT_SLOT_WRITE_FORBIDDEN', field: badKey }, 400);
      }
    }
    for (const op of input.operations ?? []) {
      const badKey = hasForbiddenOutputWrites(op.node) ?? hasForbiddenOutputWrites(op.data);
      if (badKey) return c.json({ error: 'TV_OUTPUT_SLOT_WRITE_FORBIDDEN', field: badKey }, 400);
      if (op.graph) {
        for (const node of op.graph.nodes) {
          const nestedBad = hasForbiddenOutputWrites(node);
          if (nestedBad) return c.json({ error: 'TV_OUTPUT_SLOT_WRITE_FORBIDDEN', field: nestedBad }, 400);
        }
      }
    }

    const authored = await transaction(db, async client => {
      const { rows } = await client.query<{
        canvas_id: string;
        graph: TvCanvasGraphDocument;
        node_positions?: Record<string, { x: number; y: number }>;
        revision: string;
      }>(
        `SELECT canvas_id, graph, node_positions, revision::text FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2 AND ($3::text IS NULL OR canvas_id = $3)
         ORDER BY canvas_id LIMIT 1 FOR UPDATE`,
        [input.workspaceId, input.projectId, input.canvasId ?? null],
      );
      if (!rows.length) return { status: 404 as const, body: { error: 'CANVAS_NOT_FOUND' } };
      const current = rows[0];
      if (current.revision !== input.expectedRevision) {
        return {
          status: 409 as const,
          body: { error: 'REVISION_CONFLICT', currentRevision: current.revision },
        };
      }

      const nextPositions: Record<string, { x: number; y: number }> =
        current.node_positions && typeof current.node_positions === 'object'
          ? { ...current.node_positions }
          : {};

      const preservedCanvasName =
        typeof current.graph?.name === 'string' && current.graph.name.trim()
          ? current.graph.name.trim()
          : 'Canvas 1';

      let nextGraph: TvCanvasGraphDocument = input.graph
        ? {
            name: preservedCanvasName,
            ...(current.graph?.aspectRatio && !input.graph.aspectRatio ? { aspectRatio: current.graph.aspectRatio } : {}),
            ...input.graph,
            nodes: assignDefaultDagPositions(
              input.graph.nodes.map(n => ensureNodeLabel(n)),
              input.graph.edges,
            ),
            edges: [...input.graph.edges],
          }
        : {
            ...(current.graph ?? {}),
            nodes: Array.isArray(current.graph?.nodes) ? [...current.graph.nodes] : [],
            edges: Array.isArray(current.graph?.edges) ? [...current.graph.edges] : [],
          };

      if (input.graph) {
        for (const k of Object.keys(nextPositions)) delete nextPositions[k];
        for (const n of nextGraph.nodes) {
          if (n.position) nextPositions[n.id] = { x: n.position.x, y: n.position.y };
        }
      }

      for (const op of input.operations ?? []) {
        switch (op.op) {
          case 'replace_graph': {
            if (!op.graph) return { status: 400 as const, body: { error: 'INVALID_GRAPH' } };
            const prevName =
              typeof nextGraph.name === 'string' && nextGraph.name.trim()
                ? nextGraph.name.trim()
                : preservedCanvasName;
            nextGraph = {
              name: prevName,
              ...(nextGraph.aspectRatio && !op.graph.aspectRatio ? { aspectRatio: nextGraph.aspectRatio } : {}),
              ...op.graph,
              nodes: assignDefaultDagPositions(
                op.graph.nodes.map(n => ensureNodeLabel(n)),
                op.graph.edges,
              ),
              edges: [...op.graph.edges],
            };
            for (const k of Object.keys(nextPositions)) delete nextPositions[k];
            for (const n of nextGraph.nodes) {
              if (n.position) nextPositions[n.id] = { x: n.position.x, y: n.position.y };
            }
            break;
          }
          case 'add_node': {
            if (!op.node) {
              return {
                status: 400 as const,
                body: {
                  error: 'INVALID_NODE',
                  message: 'INVALID_NODE: add_node requires node: { id, type, data: { label, prompt } }.',
                },
              };
            }
            if (nextGraph.nodes.some(n => n.id === op.node!.id)) {
              return { status: 409 as const, body: { error: 'DUPLICATE_NODE', nodeId: op.node.id } };
            }
            const normalized = ensureNodeLabel(op.node);
            if (!normalized.position) {
              const idx = nextGraph.nodes.length;
              normalized.position = {
                x: 120 + (idx % 4) * 420,
                y: 120 + Math.floor(idx / 4) * 320,
              };
            }
            nextGraph.nodes.push(normalized);
            nextPositions[normalized.id] = { x: normalized.position.x, y: normalized.position.y };
            break;
          }
          case 'update_node': {
            if (!op.nodeId || !op.data) {
              return {
                status: 400 as const,
                body: {
                  error: 'INVALID_UPDATE',
                  message: 'INVALID_UPDATE: update_node requires nodeId and data: { label?, prompt?, ... }.',
                },
              };
            }
            const target = nextGraph.nodes.find(n => n.id === op.nodeId);
            if (!target) return { status: 404 as const, body: { error: 'NODE_NOT_FOUND', nodeId: op.nodeId } };
            target.data = normalizeNodeDataFields({ ...target.data, ...op.data }, target.id, target.type);
            if (op.node?.position) {
              target.position = op.node.position;
              nextPositions[target.id] = { x: op.node.position.x, y: op.node.position.y };
            }
            break;
          }
          case 'delete_node': {
            if (!op.nodeId) return { status: 400 as const, body: { error: 'INVALID_DELETE' } };
            if (!nextGraph.nodes.some(n => n.id === op.nodeId)) {
              return { status: 404 as const, body: { error: 'NODE_NOT_FOUND', nodeId: op.nodeId } };
            }
            nextGraph.nodes = nextGraph.nodes.filter(n => n.id !== op.nodeId);
            nextGraph.edges = nextGraph.edges.filter(e => e.source !== op.nodeId && e.target !== op.nodeId);
            delete nextPositions[op.nodeId];
            break;
          }
          case 'connect_nodes': {
            if (!op.edge) return { status: 400 as const, body: { error: 'INVALID_EDGE' } };
            if (!nextGraph.nodes.some(n => n.id === op.edge!.source) || !nextGraph.nodes.some(n => n.id === op.edge!.target)) {
              return { status: 404 as const, body: { error: 'NODE_NOT_FOUND' } };
            }
            nextGraph.edges.push(op.edge);
            break;
          }
          case 'disconnect_nodes': {
            nextGraph.edges = nextGraph.edges.filter(e => {
              if (op.edgeId && e.id === op.edgeId) return false;
              if (op.source && op.target && e.source === op.source && e.target === op.target) return false;
              return true;
            });
            break;
          }
        }
      }

      nextGraph = normalizeAuthorGraph(nextGraph);

      const ids = new Set(nextGraph.nodes.map(n => n.id));
      if (ids.size !== nextGraph.nodes.length || nextGraph.edges.some(e => !ids.has(e.source) || !ids.has(e.target))) {
        return { status: 400 as const, body: { error: 'INVALID_GRAPH' } };
      }

      const updated = await client.query<{ revision: string }>(
        `UPDATE tv_canvases SET graph = $5::jsonb, node_positions = $6::jsonb
         WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 AND revision = $4::bigint
         RETURNING revision::text`,
        [
          input.workspaceId,
          input.projectId,
          current.canvas_id,
          input.expectedRevision,
          JSON.stringify(nextGraph),
          JSON.stringify(nextPositions),
        ],
      );
      if (!updated.rowCount) {
        return { status: 409 as const, body: { error: 'REVISION_CONFLICT' } };
      }

      const response: TvInternalAuthorResponse = {
        requestId: input.requestId,
        projectId: input.projectId,
        canvasId: current.canvas_id,
        revision: updated.rows[0].revision,
        nodeCount: nextGraph.nodes.length,
        edgeCount: nextGraph.edges.length,
        embedPath: embedPathFor(input.projectId, current.canvas_id),
        graph: nextGraph,
      };
      return { status: 200 as const, body: response };
    });

    if (authored.status === 200) {
      const bus = getBus();
      if (bus) {
        await bus.client
          .publish(
            channel(input.workspaceId) + 'proj:' + input.projectId,
            JSON.stringify({
              type: 'canvas:updated',
              projectId: input.projectId,
              canvasId: authored.body.canvasId,
              payload: { revision: authored.body.revision },
              timestamp: new Date().toISOString(),
            }),
          )
          .catch(() => {
            // fail-open: SSE notification failure must not roll back an already-committed canvas write
          });
      }
    }

    return c.json(authored.body, authored.status);
  });

  function mapRouteError(error: unknown): { status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 423 | 503; body: Record<string, unknown> } | null {
    if (error instanceof z.ZodError) {
      return { status: 400, body: invalidInputBody(error) };
    }
    if (error instanceof Denied) {
      const status = error.status;
      return { status, body: { error: error.message, code: error.message } };
    }
    if (error && typeof error === 'object') {
      const detail = error as { status?: number; statusCode?: number; code?: string; message?: string };
      const status = detail.status ?? detail.statusCode;
      if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409 || status === 413 || status === 422 || status === 423 || status === 503) {
        const code = typeof detail.code === 'string' && detail.code ? detail.code : detail.message || 'ERROR';
        return { status, body: { error: code, code } };
      }
    }
    return null;
  }

  // 6. Read-only staged quote preview (NEVER creates tv_quote_confirmations or queues jobs)
  app.post('/projects/:projectId/quotes/preview', async c => {
    const parsed = quotePreviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalidInputBody(parsed.error), 400);
    const input = parsed.data;
    const role = c.req.header('x-od-member-role') || 'editor';

    const { rows: canvasRows } = await db.query<{
      graph: TvCanvasGraphDocument;
      graph_text?: string;
      revision: string;
    }>(
      `SELECT graph, graph::text AS graph_text, revision::text FROM tv_canvases
       WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
      [input.workspaceId, input.projectId, input.canvasId],
    );
    const canvas = canvasRows[0];
    if (!canvas) return c.json({ error: 'CANVAS_NOT_FOUND' }, 404);
    if (String(canvas.revision) !== input.expectedRevision) {
      return c.json({ error: 'REVISION_CONFLICT', currentRevision: String(canvas.revision) }, 409);
    }

    const graph = (canvas.graph ?? { nodes: [], edges: [] }) as TvCanvasGraphDocument;
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];

    // Align selection strictly with pilot/quotes.ts (`input.nodeId ? n.id === input.nodeId : Boolean(n.data.model)`).
    let effectiveNodeId = input.nodeId;
    if (input.nodeIds?.length) {
      const uniqueIds = [...new Set(input.nodeIds)];
      if (effectiveNodeId && (uniqueIds.length !== 1 || uniqueIds[0] !== effectiveNodeId)) {
        return c.json({ error: 'INVALID_BATCH' }, 400);
      }
      if (uniqueIds.length === 1) {
        effectiveNodeId = uniqueIds[0];
      } else {
        const fullBatchIds = new Set(nodes.filter(n => Boolean(n.data?.model)).map(n => n.id));
        const matchesFullBatch =
          uniqueIds.length === fullBatchIds.size && uniqueIds.every(id => fullBatchIds.has(id));
        if (!matchesFullBatch) {
          return c.json(
            {
              error: 'SUBSET_QUOTE_UNSUPPORTED',
              code: 'SUBSET_QUOTE_UNSUPPORTED',
              message:
                'Quote preview supports a single nodeId or the full model-configured canvas batch so preview quoteId matches human confirmation.',
            },
            400,
          );
        }
      }
    }

    let selected: typeof nodes;
    try {
      selected = selectQuotedNodes(nodes, effectiveNodeId);
    } catch (error) {
      if (error instanceof Denied && error.message === 'INVALID_BATCH') {
        const availableIds = nodes.map(n => `${n.id}(${n.type ?? 'node'}${n.data?.model ? `:${String(n.data.model)}` : ':no-model'})`);
        const reason = effectiveNodeId
          ? `INVALID_BATCH: nodeId "${effectiveNodeId}" was not found on canvas "${input.canvasId}". Available nodes: ${availableIds.slice(0, 12).join(', ') || 'none'}.`
          : nodes.length === 0
            ? `INVALID_BATCH: Canvas "${input.canvasId}" has no nodes. Author priced image/video/audio nodes with data.model first using canvas_author.`
            : `INVALID_BATCH: No priced model nodes found on canvas "${input.canvasId}" (none of the ${nodes.length} nodes have data.model configured). Set data.model (e.g. "nano-banana-3" on image nodes or "happywan" on video nodes) via canvas_author, then retry stage_produce(dryRun=true). Current nodes: ${availableIds.slice(0, 12).join(', ')}.`;
        return c.json({ error: 'INVALID_BATCH', code: 'INVALID_BATCH', message: reason }, 400);
      }
      const mapped = mapRouteError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }

    const costs = new Map<string, bigint>();
    let baseline = 0n;
    const QUOTE_CONCURRENCY = 6;
    const orderedResults: Array<
      | { ok: true; nodeId: string; cost: bigint }
      | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 423 | 503; body: Record<string, unknown> }
    > = new Array(selected.length);
    try {
      for (let start = 0; start < selected.length; start += QUOTE_CONCURRENCY) {
        const chunk = selected.slice(start, start + QUOTE_CONCURRENCY);
        await Promise.all(
          chunk.map(async (node, offset) => {
            const idx = start + offset;
            const modelStr = String(node.data?.model ?? '');
            const nodeTypeStr = node.type ?? 'unknown';
            try {
              const cost = await estimateCredits(node, {
                workspaceId: input.workspaceId,
                memberId: input.memberId,
                role,
              });
              if (cost < 0n) {
                orderedResults[idx] = {
                  ok: false,
                  status: 409,
                  body: {
                    error: 'EXACT_PRICE_REQUIRED',
                    code: 'EXACT_PRICE_REQUIRED',
                    nodeId: node.id,
                    model: modelStr,
                    message: `EXACT_PRICE_REQUIRED: Node "${node.id}" returned negative exact price. Configure a supported priced data.model via canvas_author.`,
                  },
                };
                return;
              }
              orderedResults[idx] = { ok: true, nodeId: node.id, cost };
            } catch (nodeErr) {
              if (nodeErr instanceof Denied && nodeErr.message === 'EXACT_PRICE_REQUIRED') {
                orderedResults[idx] = {
                  ok: false,
                  status: 409,
                  body: {
                    error: 'EXACT_PRICE_REQUIRED',
                    code: 'EXACT_PRICE_REQUIRED',
                    nodeId: node.id,
                    model: modelStr,
                    message: `EXACT_PRICE_REQUIRED: Node "${node.id}" (type="${nodeTypeStr}", model="${modelStr}") could not be priced. Configure a supported priced model ID on data.model (e.g. "nano-banana-3" for image or "happywan" for video).`,
                  },
                };
                return;
              }
              if (nodeErr instanceof Denied) {
                const detailSuffix = nodeErr.detail ? ` (${nodeErr.detail})` : '';
                orderedResults[idx] = {
                  ok: false,
                  status: nodeErr.status,
                  body: {
                    error: nodeErr.message,
                    code: nodeErr.message,
                    nodeId: node.id,
                    model: modelStr,
                    message: `${nodeErr.message}: Failed to price node "${node.id}" (type="${nodeTypeStr}", model="${modelStr}")${detailSuffix}.`,
                  },
                };
                return;
              }
              throw nodeErr;
            }
          }),
        );
      }
      for (const entry of orderedResults) {
        if (!entry.ok) {
          return c.json(entry.body, entry.status);
        }
        costs.set(entry.nodeId, entry.cost);
        baseline += entry.cost;
      }
    } catch (error) {
      const mapped = mapRouteError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }

    const inputFingerprint = computeInternalFingerprint({
      projectId: input.projectId,
      canvasId: input.canvasId,
      expectedRevision: input.expectedRevision,
      batchId: input.batchId,
      nodeId: effectiveNodeId,
      graph,
      graphText: canvas.graph_text,
    });
    const signature = signQuoteCard(
      quoteSecret,
      { workspaceId: input.workspaceId, memberId: input.memberId },
      inputFingerprint,
      costs,
    );

    const card: TvInternalQuoteCard = {
      quoteId: inputFingerprint + signature,
      inputFingerprint,
      baselineCost: String(baseline),
      retakeCap: String(baseline / 5n),
      reservedCost: '0',
      confirmed: false,
      canvasId: input.canvasId,
      expectedRevision: input.expectedRevision,
      batchId: input.batchId,
      ...(effectiveNodeId ? { nodeId: effectiveNodeId } : {}),
      pricedNodeIds: [...costs.keys()],
    };
    return c.json(card);
  });

  // 7. Read-only quote confirmation status lookup against `tv_quote_confirmations`
  app.get('/projects/:projectId/quotes/:quoteId', async c => {
    const projectId = c.req.param('projectId');
    const quoteId = c.req.param('quoteId');
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    const memberId = c.req.query('memberId') || c.req.header('x-od-member-id') || null;
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);

    const normalizedQuoteId = /^[0-9a-f]{128}$/.test(quoteId) ? quoteId.slice(0, 64) : quoteId;
    const { rows } = await db.query<{
      quote_id: string;
      batch_id: string;
      node_id: string | null;
      input_fingerprint: string;
      baseline_cost: string;
      reserved_cost: string;
      revoked_at: Date | null;
      expires_at: Date;
      canvas_id: string | null;
      revision: string | null;
    }>(
      `SELECT q.quote_id, q.batch_id, q.node_id, q.input_fingerprint, q.baseline_cost::text, q.reserved_cost::text,
              q.revoked_at, q.expires_at, r.canvas_id, r.revision::text
       FROM tv_quote_confirmations q
       LEFT JOIN tv_dag_runs r
         ON r.workspace_id = q.workspace_id AND r.project_id = q.project_id AND r.run_id = q.execution_id
       WHERE q.workspace_id = $1 AND q.project_id = $2 AND (q.quote_id = $3 OR q.quote_id = $5)
         AND ($4::text IS NULL OR q.member_id = $4)`,
      [workspaceId, projectId, quoteId, memberId, normalizedQuoteId],
    );
    if (!rows.length) return c.json({ error: 'QUOTE_NOT_FOUND' }, 404);
    const row = rows[0];
    const baseline = BigInt(row.baseline_cost);
    const card: TvInternalQuoteCard = {
      quoteId: row.quote_id,
      inputFingerprint: row.input_fingerprint,
      baselineCost: row.baseline_cost,
      retakeCap: String(baseline / 5n),
      reservedCost: row.reserved_cost,
      confirmed: true,
      revoked: row.revoked_at !== null,
      expired: row.expires_at.getTime() <= Date.now(),
      canvasId: row.canvas_id ?? '',
      expectedRevision: row.revision ?? '',
      batchId: row.batch_id,
      ...(row.node_id ? { nodeId: row.node_id } : {}),
      expiresAt: row.expires_at.toISOString(),
    };
    return c.json(card);
  });

  // 8. Paid stage production execution — strictly requires human-confirmed `tv_quote_confirmations` + <=20% retake cap
  app.post('/projects/:projectId/produce', async c => {
    const parsed = produceRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(invalidInputBody(parsed.error), 400);
    const input = parsed.data;
    const isRetake = input.stage === 'retake';
    if (isRetake && !input.targetNodeId) {
      return c.json({ error: 'INVALID_RETAKE', code: 'INVALID_RETAKE' }, 400);
    }

    // Compute server-side retake cost OUTSIDE PostgreSQL row locks so pricing network calls never hold locks.
    let preSnapshotGraphText: string | undefined;
    let serverRetakeCost: bigint | undefined;
    if (isRetake) {
      const { rows: [preCanvas] } = await db.query<{
        graph: TvCanvasGraphDocument;
        graph_text?: string;
        revision: string;
      }>(
        `SELECT graph, graph::text AS graph_text, revision::text FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
        [input.workspaceId, input.projectId, input.canvasId],
      );
      if (!preCanvas) return c.json({ error: 'CANVAS_NOT_FOUND' }, 404);
      if (String(preCanvas.revision) !== input.expectedRevision) {
        return c.json({ error: 'REVISION_CONFLICT', currentRevision: String(preCanvas.revision) }, 409);
      }
      preSnapshotGraphText = preCanvas.graph_text;
      const preNodes = Array.isArray(preCanvas.graph?.nodes) ? preCanvas.graph.nodes : [];
      const targetNode = preNodes.find(n => n.id === input.targetNodeId && Boolean(n.data?.model));
      if (!targetNode) {
        return c.json({ error: 'INVALID_RETAKE', code: 'INVALID_RETAKE' }, 400);
      }
      try {
        serverRetakeCost = await estimateCredits(targetNode, {
          workspaceId: input.workspaceId,
          memberId: input.memberId,
          role: input.role ?? 'editor',
        });
        if (serverRetakeCost < 0n) {
          throw new Denied(409, 'EXACT_PRICE_REQUIRED');
        }
      } catch (error) {
        const mapped = mapRouteError(error);
        if (mapped) return c.json(mapped.body, mapped.status);
        throw error;
      }
    }

    type DispatchPlan = {
      runId: string;
      sessionHash: string;
      steps: Array<{ nodeId: string; parents: string[]; body: string }>;
      enqueueJobs: Array<{ id: string; nodeId: string }>;
    };
    const dispatchRef: { current: DispatchPlan | null } = { current: null };

    const outcome = await transaction(db, async client => {
      const { rows: [canvas] } = await client.query<{
        graph: TvCanvasGraphDocument;
        graph_text?: string;
        revision: string;
      }>(
        `SELECT graph, graph::text AS graph_text, revision::text FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 FOR SHARE`,
        [input.workspaceId, input.projectId, input.canvasId],
      );
      if (!canvas) return { status: 404 as const, body: { error: 'CANVAS_NOT_FOUND' } };
      if (
        canvas.revision !== input.expectedRevision
        || (preSnapshotGraphText !== undefined && canvas.graph_text !== undefined && canvas.graph_text !== preSnapshotGraphText)
      ) {
        return { status: 409 as const, body: { error: 'REVISION_CONFLICT', currentRevision: canvas.revision } };
      }

      const normalizedQuoteId = /^[0-9a-f]{128}$/.test(input.quoteId) ? input.quoteId.slice(0, 64) : input.quoteId;
      const quoteRes = await client.query<{
        quote_id: string;
        node_id?: string | null;
        input_fingerprint: string;
        baseline_cost: string;
        reserved_cost: string;
        execution_id: string;
      }>(
        `SELECT quote_id, node_id, input_fingerprint, baseline_cost::text, reserved_cost::text, execution_id
         FROM tv_quote_confirmations
         WHERE workspace_id = $1 AND project_id = $2 AND (quote_id = $3 OR quote_id = $5) AND member_id = $4
           AND revoked_at IS NULL AND expires_at > clock_timestamp()
         FOR UPDATE`,
        [input.workspaceId, input.projectId, input.quoteId, input.memberId, normalizedQuoteId],
      );
      if (!quoteRes.rowCount) {
        return { status: 409 as const, body: { error: 'QUOTE_CONFIRMATION_REQUIRED' } };
      }
      const quoteRow = quoteRes.rows[0];
      const dbQuoteId = quoteRow.quote_id ?? normalizedQuoteId;
      const confirmedNodeId = quoteRow.node_id ?? undefined;
      const fingerprintNodeId = isRetake ? confirmedNodeId : (input.nodeId ?? confirmedNodeId);

      const expectedFingerprint = computeInternalFingerprint({
        projectId: input.projectId,
        canvasId: input.canvasId,
        expectedRevision: input.expectedRevision,
        batchId: input.batchId,
        nodeId: fingerprintNodeId,
        graph: canvas.graph ?? { nodes: [], edges: [] },
        graphText: canvas.graph_text,
      });

      if (quoteRow.input_fingerprint !== expectedFingerprint) {
        return { status: 409 as const, body: { error: 'QUOTE_FINGERPRINT_MISMATCH' } };
      }

      const graphNodes = Array.isArray(canvas.graph?.nodes) ? canvas.graph.nodes : [];
      const graphEdges = Array.isArray(canvas.graph?.edges) ? canvas.graph.edges : [];
      const buildNodeBody = (node: { id: string; type?: string; data?: Record<string, unknown> }) =>
        JSON.stringify({
          model: String(node.data?.model ?? ''),
          prompt: String(node.data?.prompt ?? ''),
          ...(typeof node.data?.aspectRatio === 'string' ? { aspectRatio: node.data.aspectRatio } : {}),
          ...(typeof node.data?.resolution === 'string' ? { resolution: node.data.resolution } : {}),
          ...(typeof node.data?.durationSec === 'number' ? { durationSec: node.data.durationSec } : {}),
        });

      if (isRetake) {
        const targetNodeId = input.targetNodeId!;
        // Strictly verify targetNodeId belongs to the confirmed quote scope (single-node vs batch).
        if (confirmedNodeId) {
          if (confirmedNodeId !== targetNodeId) {
            return { status: 400 as const, body: { error: 'INVALID_RETAKE', code: 'INVALID_RETAKE' } };
          }
        } else {
          const quotedNodes = selectQuotedNodes(graphNodes);
          if (!quotedNodes.some(n => n.id === targetNodeId)) {
            return { status: 400 as const, body: { error: 'INVALID_RETAKE', code: 'INVALID_RETAKE' } };
          }
        }

        const latestSeqRow = await client.query<{ seq: string }>(
          `SELECT COALESCE(max(o.order_seq), 0)::text AS seq FROM tv_video_orders o
           JOIN tv_jobs j USING (workspace_id, job_id) JOIN tv_dag_runs r USING (workspace_id, run_id)
           WHERE r.workspace_id = $1 AND r.project_id = $2 AND r.canvas_id = $3`,
          [input.workspaceId, input.projectId, input.canvasId],
        );
        let seq = BigInt(latestSeqRow.rows[0]?.seq ?? '0');

        const retakeCost = serverRetakeCost!;
        const runId = createHash('sha256')
          .update(JSON.stringify(['retake', input.quoteId, input.requestId]))
          .digest('hex');
        const created = await client.query(
          `INSERT INTO tv_dag_runs (workspace_id, project_id, canvas_id, run_id, revision)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [input.workspaceId, input.projectId, input.canvasId, runId, input.expectedRevision],
        );
        const jobIds: string[] = [];
        if (created.rowCount) {
          const reserved = await client.query(
            `UPDATE tv_quote_confirmations SET reserved_cost = reserved_cost + $5
             WHERE workspace_id = $1 AND project_id = $2 AND quote_id = $3 AND member_id = $4
               AND revoked_at IS NULL AND expires_at > clock_timestamp()
               AND $5::bigint >= 0 AND ($5::bigint = 0 OR $5 <= baseline_cost / 5 - reserved_cost)`,
            [input.workspaceId, input.projectId, dbQuoteId, input.memberId, String(retakeCost)],
          );
          if (!reserved.rowCount) {
            throw new Denied(409, 'RETAKE_BUDGET_EXCEEDED');
          }
          const jobId = randomUUID();
          const targetNode = graphNodes.find(n => n.id === targetNodeId)!;
          const stepBody = buildNodeBody(targetNode);
          const orderSeq = String(++seq);
          await client.query(
            `INSERT INTO tv_jobs (workspace_id, job_id, run_id, node_id, amr_workspace_member_id, amr_workspace_role)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [input.workspaceId, jobId, runId, targetNodeId, input.memberId, input.role ?? 'editor'],
          );
          await client.query(
            `INSERT INTO tv_video_orders (workspace_id, job_id, project_id, canvas_id, node_id, order_seq, idempotency_key, request_body_sha256, quote_id, execution_id, retry_reason, status, inspect_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'user_confirmed_regenerate', 'queued', now())
             ON CONFLICT DO NOTHING`,
            [
              input.workspaceId,
              jobId,
              input.projectId,
              input.canvasId,
              targetNodeId,
              orderSeq,
              orderKey(input.workspaceId, jobId, orderSeq),
              digest(stepBody),
              input.quoteId,
              runId,
            ],
          );
          jobIds.push(jobId);
          dispatchRef.current = {
            runId,
            sessionHash: digest(dbQuoteId),
            steps: [{ nodeId: targetNodeId, parents: [], body: stepBody }],
            enqueueJobs: [{ id: jobId, nodeId: targetNodeId }],
          };
        } else {
          const prior = await client.query<{ job_id: string }>(
            `SELECT job_id FROM tv_jobs WHERE workspace_id = $1 AND run_id = $2 AND node_id = $3`,
            [input.workspaceId, runId, targetNodeId],
          );
          if (!prior.rowCount) {
            throw new Denied(409, 'REQUEST_ID_CONFLICT');
          }
          for (const row of prior.rows) jobIds.push(row.job_id);
        }
        const response: TvInternalProduceResponse = {
          executedRunId: runId,
          quoteId: input.quoteId,
          projectId: input.projectId,
          canvasId: input.canvasId,
          revision: input.expectedRevision,
          stage: 'retake',
          jobIds,
          retake: true,
        };
        return { status: 202 as const, body: response };
      }

      const latestSeqRow = await client.query<{ seq: string }>(
        `SELECT COALESCE(max(o.order_seq), 0)::text AS seq FROM tv_video_orders o
         JOIN tv_jobs j USING (workspace_id, job_id) JOIN tv_dag_runs r USING (workspace_id, run_id)
         WHERE r.workspace_id = $1 AND r.project_id = $2 AND r.canvas_id = $3`,
        [input.workspaceId, input.projectId, input.canvasId],
      );
      let seq = BigInt(latestSeqRow.rows[0]?.seq ?? '0');

      const existingJobs = await client.query<{
        job_id: string;
        node_id?: string | null;
        has_order?: boolean | null;
      }>(
        `SELECT j.job_id, j.node_id, (o.job_id IS NOT NULL) AS has_order
         FROM tv_jobs j
         LEFT JOIN tv_video_orders o ON o.workspace_id = j.workspace_id AND o.job_id = j.job_id
         WHERE j.workspace_id = $1 AND j.run_id = $2
         ORDER BY j.job_id`,
        [input.workspaceId, quoteRow.execution_id],
      );
      const jobIds = existingJobs.rows.map(r => r.job_id);
      if (jobIds.length === 0) {
        const selectedNodes = selectQuotedNodes(graphNodes, confirmedNodeId ?? input.nodeId);
        if (selectedNodes.length > 0) {
          await client.query(
            `INSERT INTO tv_dag_runs (workspace_id, project_id, canvas_id, run_id, revision)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
            [input.workspaceId, input.projectId, input.canvasId, quoteRow.execution_id, input.expectedRevision],
          );
          const selectedSet = new Set(selectedNodes.map(n => n.id));
          const steps: Array<{ nodeId: string; parents: string[]; body: string }> = [];
          const enqueueJobs: Array<{ id: string; nodeId: string }> = [];
          for (const node of selectedNodes) {
            const jobId = randomUUID();
            const orderSeq = String(++seq);
            const stepBody = buildNodeBody(node);
            const parents = graphEdges
              .filter(e => e.target === node.id && selectedSet.has(e.source))
              .map(e => e.source);
            await client.query(
              `INSERT INTO tv_jobs (workspace_id, job_id, run_id, node_id, amr_workspace_member_id, amr_workspace_role)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [input.workspaceId, jobId, quoteRow.execution_id, node.id, input.memberId, input.role ?? 'editor'],
            );
            await client.query(
              `INSERT INTO tv_video_orders (workspace_id, job_id, project_id, canvas_id, node_id, order_seq, idempotency_key, request_body_sha256, quote_id, execution_id, status, inspect_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued', now())
               ON CONFLICT DO NOTHING`,
              [
                input.workspaceId,
                jobId,
                input.projectId,
                input.canvasId,
                node.id,
                orderSeq,
                orderKey(input.workspaceId, jobId, orderSeq),
                digest(stepBody),
                input.quoteId,
                quoteRow.execution_id,
              ],
            );
            jobIds.push(jobId);
            steps.push({ nodeId: node.id, parents, body: stepBody });
            if (parents.length === 0) enqueueJobs.push({ id: jobId, nodeId: node.id });
          }
          dispatchRef.current = {
            runId: quoteRow.execution_id,
            sessionHash: digest(dbQuoteId),
            steps,
            enqueueJobs,
          };
        }
      } else {
        // Dispatch jobs pre-staged by pilot quote-confirmations that do not yet have video orders / BullMQ dispatch.
        const undispatched = existingJobs.rows.filter(
          (r): r is { job_id: string; node_id: string; has_order: boolean } =>
            typeof r.node_id === 'string' && r.node_id.length > 0 && r.has_order === false,
        );
        if (undispatched.length > 0) {
          const nodeById = new Map(graphNodes.map(n => [n.id, n]));
          const selectedSet = new Set(undispatched.map(r => r.node_id));
          const steps: Array<{ nodeId: string; parents: string[]; body: string }> = [];
          const enqueueJobs: Array<{ id: string; nodeId: string }> = [];
          for (const row of undispatched) {
            const node = nodeById.get(row.node_id) ?? { id: row.node_id, data: {} };
            const orderSeq = String(++seq);
            const stepBody = buildNodeBody(node);
            const parents = graphEdges
              .filter(e => e.target === row.node_id && selectedSet.has(e.source))
              .map(e => e.source);
            await client.query(
              `INSERT INTO tv_video_orders (workspace_id, job_id, project_id, canvas_id, node_id, order_seq, idempotency_key, request_body_sha256, quote_id, execution_id, status, inspect_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued', now())
               ON CONFLICT DO NOTHING`,
              [
                input.workspaceId,
                row.job_id,
                input.projectId,
                input.canvasId,
                row.node_id,
                orderSeq,
                orderKey(input.workspaceId, row.job_id, orderSeq),
                digest(stepBody),
                input.quoteId,
                quoteRow.execution_id,
              ],
            );
            steps.push({ nodeId: row.node_id, parents, body: stepBody });
            if (parents.length === 0) enqueueJobs.push({ id: row.job_id, nodeId: row.node_id });
          }
          dispatchRef.current = {
            runId: quoteRow.execution_id,
            sessionHash: digest(dbQuoteId),
            steps,
            enqueueJobs,
          };
        }
      }

      const response: TvInternalProduceResponse = {
        executedRunId: quoteRow.execution_id,
        quoteId: input.quoteId,
        projectId: input.projectId,
        canvasId: input.canvasId,
        revision: input.expectedRevision,
        ...(input.stage ? { stage: input.stage } : {}),
        jobIds,
      };
      return { status: 202 as const, body: response };
    }).catch(error => {
      const mapped = mapRouteError(error);
      if (mapped) return mapped;
      throw error;
    });

    const dispatchPlan = dispatchRef.current;
    if (outcome.status === 202 && dispatchPlan) {
      const bus = getBus();
      if (bus) {
        await bus.save(input.workspaceId, dispatchPlan.runId, {
          sessionHash: dispatchPlan.sessionHash,
          steps: dispatchPlan.steps,
        });
        for (const job of dispatchPlan.enqueueJobs) {
          await bus.enqueue(input.workspaceId, job.id);
          await bus.client
            .publish(
              channel(input.workspaceId) + 'proj:' + input.projectId,
              JSON.stringify({
                type: 'job:progress',
                projectId: input.projectId,
                canvasId: input.canvasId,
                nodeId: job.nodeId,
                jobId: job.id,
                payload: {
                  job: {
                    id: job.id,
                    runId: dispatchPlan.runId,
                    projectId: input.projectId,
                    canvasId: input.canvasId,
                    nodeId: job.nodeId,
                    status: 'queued',
                  },
                },
                timestamp: new Date().toISOString(),
              }),
            )
            .catch(() => {
              // fail-open: SSE notification failure must not undo queued BullMQ job
            });
        }
      }
    }

    return c.json(outcome.body, outcome.status);
  });

  // 9. Adapt drama (real adapt/store.ts & adapt/workflow.ts + honest 501 for cookie-gated async workers)
  async function handleInternalAdapt(c: Context) {
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return c.json({ error: 'invalid_input' }, 400);
    const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : c.req.header('x-od-workspace-id') ?? '';
    const memberId = typeof raw.memberId === 'string' ? raw.memberId : c.req.header('x-od-member-id') ?? '';
    const role = typeof raw.role === 'string' ? raw.role : c.req.header('x-od-member-role') || 'editor';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    if (!idStr.safeParse(memberId).success) return c.json({ error: 'invalid_member' }, 400);

    const subAction = typeof raw.subAction === 'string' ? raw.subAction.trim().toLowerCase() : '';
    const params = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>;

    if (subAction === 'list') {
      const listed = await adaptSessions(db, workspaceId);
      return c.json({ sessions: listed });
    }

    if (subAction === 'get') {
      const analysisId = typeof params.analysisId === 'string' ? params.analysisId.trim() : '';
      if (!analysisId) return c.json({ error: 'ANALYSIS_ID_REQUIRED' }, 400);
      const runId = typeof params.runId === 'string' && params.runId.trim() ? params.runId.trim() : undefined;
      const state = await adaptSession(db, workspaceId, analysisId, runId);
      if (!state) return c.json({ error: 'ADAPT_SESSION_NOT_FOUND' }, 404);
      return c.json(state.detail);
    }

    if (subAction === 'build_workflow') {
      const analysisId = typeof params.analysisId === 'string' ? params.analysisId.trim() : '';
      if (!analysisId) return c.json({ error: 'ANALYSIS_ID_REQUIRED' }, 400);
      const runId = typeof params.runId === 'string' && params.runId.trim() ? params.runId.trim() : undefined;
      const videoModel = typeof params.videoModel === 'string' && params.videoModel.trim() ? params.videoModel.trim() : undefined;
      const parsedDraft = params.draft !== undefined ? adaptDraftSchema.safeParse(params.draft) : undefined;
      if (parsedDraft && !parsedDraft.success) {
        return c.json(invalidInputBody(parsedDraft.error), 400);
      }

      const actor: WorkspaceActor = {
        workspaceId,
        memberId,
        role,
        appUserId: memberId,
        writable: true,
      };
      const built = await transaction(db, async tx => {
        const state = await adaptSession(tx, workspaceId, analysisId, runId, true);
        if (!state) return { status: 404 as const, body: { error: 'ADAPT_SESSION_NOT_FOUND' } };
        const draft = parsedDraft?.data ?? state.detail.draft;
        if (!draft?.shots?.length) {
          return {
            status: 422 as const,
            body: {
              error: 'ADAPT_DRAFT_REQUIRED',
              message: 'An adaptation script draft with at least one shot is required before building a workflow.',
            },
          };
        }
        if (!(await validAdaptDraft(tx, workspaceId, state.doc, state.detail.activeRunId, draft))) {
          return { status: 422 as const, body: { error: 'INVALID_ADAPT_DRAFT' } };
        }
        if (state.detail.workflow) {
          return { status: 200 as const, body: { workflow: state.detail.workflow } };
        }
        const workflow = await buildAdaptWorkflow(tx, actor, state.doc, state.detail.activeRunId, draft, videoModel);
        return { status: 201 as const, body: { workflow } };
      });
      return c.json(built.body, built.status);
    }

    if (subAction === 'analyze' || subAction === 'draft_script') {
      const urlCandidate =
        typeof params.videoUrl === 'string'
          ? params.videoUrl
          : typeof params.referenceUrl === 'string'
            ? params.referenceUrl
            : '';
      if (urlCandidate && isSocialBlockedUrl(urlCandidate)) {
        return c.json(
          {
            code: 'SOCIAL_VIDEO_URL_UNSUPPORTED',
            error: 'Social video links cannot be scraped in cloud; upload a local MP4 file instead.',
            actionRequired: 'upload_local_mp4',
          },
          422,
        );
      }
      return c.json(
        {
          code: 'ADAPT_ASYNC_SESSION_REQUIRED',
          error: 'ADAPT_ASYNC_SESSION_REQUIRED',
          message:
            'Async adaptation analysis and script drafting require a browser OpenTV session; S2S calls support list, get, and build_workflow for existing sessions.',
          subAction,
        },
        501,
      );
    }

    return c.json(
      {
        error: 'invalid_sub_action',
        allowed: ['list', 'get', 'build_workflow', 'analyze', 'draft_script'],
      },
      400,
    );
  }

  app.post('/adapt', handleInternalAdapt);
  app.post('/projects/:projectId/adapt', handleInternalAdapt);

  // 10. Sculta 3D zero-GPU spatial blocking (honest offline health & 501 unavailable)
  app.get('/sculta/health', async c => {
    await db.query('SELECT 1');
    return c.json({ ok: true, mode: 'worker-media-offline', ready: false });
  });

  app.post('/projects/:projectId/sculta', async c => {
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return c.json({ error: 'invalid_input' }, 400);
    const subAction = typeof raw.subAction === 'string' ? raw.subAction.trim().toLowerCase() : '';
    if (subAction === 'health') {
      await db.query('SELECT 1');
      return c.json({ ok: true, mode: 'worker-media-offline', ready: false });
    }
    if (subAction === 'create_scene' || subAction === 'update_scene' || subAction === 'render_views') {
      return c.json(
        {
          code: 'SCULTA_CLOUD_UNAVAILABLE',
          error: 'SCULTA_CLOUD_UNAVAILABLE',
          message: 'Sculta 3D spatial blocking is currently unavailable in cloud (worker-media-offline).',
          mode: 'worker-media-offline',
          ready: false,
          subAction,
        },
        501,
      );
    }
    return c.json(
      {
        error: 'invalid_sub_action',
        allowed: ['health', 'create_scene', 'update_scene', 'render_views'],
      },
      400,
    );
  });

  // 11. Canonical Interactive Story read & author (validated via OpenTV interactive/schema.ts)
  function parseInteractiveAspectRatio(raw: unknown): StoryAspectRatio | undefined {
    if (raw === undefined) return undefined;
    if (raw === '9:16' || raw === '16:9') return raw;
    throw new Denied(400, 'INVALID_ASPECT_RATIO');
  }

  function normalizeInteractiveNode(raw: unknown, index: number): StoryNode {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Denied(400, 'INVALID_STORY_NODE');
    }
    const n = raw as Record<string, unknown>;
    const rawRole =
      typeof n.role === 'string' && n.role.trim()
        ? n.role.trim().toLowerCase()
        : typeof n.type === 'string' && n.type.trim()
          ? n.type.trim().toLowerCase()
          : 'main';
    const role: StoryNode['role'] =
      rawRole === 'branch' || rawRole === 'choice' || rawRole === 'decision'
        ? 'branch'
        : rawRole === 'converge' || rawRole === 'merge'
          ? 'converge'
          : rawRole === 'ending' || rawRole === 'end'
            ? 'ending'
            : rawRole === 'main' || rawRole === 'start' || rawRole === 'opening' || rawRole === 'intro' || rawRole === 'scene'
              ? 'main'
              : (rawRole as StoryNode['role']);
    const nodeId = typeof n.id === 'string' && n.id.trim() ? n.id.trim() : `scene-${index + 1}`;
    const nodeTitle =
      typeof n.title === 'string' && n.title.trim()
        ? n.title.trim()
        : typeof n.label === 'string' && n.label.trim()
          ? n.label.trim()
          : nodeId;
    const rawPos = n.position && typeof n.position === 'object' && !Array.isArray(n.position)
      ? (n.position as Record<string, unknown>)
      : undefined;
    const position =
      typeof rawPos?.x === 'number' && typeof rawPos?.y === 'number'
        ? { x: rawPos.x, y: rawPos.y }
        : { x: 64 + index * 320, y: 64 };
    const rawMedia = n.media && typeof n.media === 'object' && !Array.isArray(n.media)
      ? (n.media as Record<string, unknown>)
      : undefined;
    const media = rawMedia
      ? {
          kind: (typeof rawMedia.kind === 'string' ? rawMedia.kind : 'placeholder') as StoryNode['media']['kind'],
          durationMs: typeof rawMedia.durationMs === 'number' && rawMedia.durationMs > 0 ? rawMedia.durationMs : 8000,
          ...rawMedia,
        }
      : { kind: 'placeholder' as const, durationMs: 8000 };
    const choices = Array.isArray(n.choices)
      ? n.choices.map((choice, cIdx) => {
          if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return choice;
          const ch = choice as Record<string, unknown>;
          const label =
            typeof ch.label === 'string' && ch.label.trim()
              ? ch.label
              : typeof ch.text === 'string' && ch.text.trim()
                ? ch.text
                : typeof ch.title === 'string' && ch.title.trim()
                  ? ch.title
                  : `Choice ${cIdx + 1}`;
          const targetCandidate = [ch.targetNodeId, ch.target, ch.next, ch.to, ch.nextNodeId].find(
            v => typeof v === 'string' && v.trim().length > 0,
          ) as string | undefined;
          return {
            ...ch,
            id: typeof ch.id === 'string' && ch.id.trim() ? ch.id.trim() : `${nodeId}-choice-${cIdx + 1}`,
            label,
            targetNodeId: targetCandidate ?? null,
          };
        })
      : [];
    const events = Array.isArray(n.events) ? n.events : [];
    const ending =
      n.ending && typeof n.ending === 'object' && !Array.isArray(n.ending)
        ? {
            id: typeof (n.ending as Record<string, unknown>).id === 'string'
              ? String((n.ending as Record<string, unknown>).id)
              : `${nodeId}-ending`,
            title: typeof (n.ending as Record<string, unknown>).title === 'string'
              ? String((n.ending as Record<string, unknown>).title)
              : nodeTitle,
            kind: (typeof (n.ending as Record<string, unknown>).kind === 'string'
              ? (n.ending as Record<string, unknown>).kind
              : 'neutral') as NonNullable<StoryNode['ending']>['kind'],
            ...(typeof (n.ending as Record<string, unknown>).summary === 'string'
              ? { summary: String((n.ending as Record<string, unknown>).summary) }
              : {}),
          }
        : role === 'ending'
          ? { id: `${nodeId}-ending`, title: nodeTitle, kind: 'neutral' as const }
          : undefined;
    const summary =
      typeof n.summary === 'string'
        ? n.summary
        : typeof n.description === 'string'
          ? n.description
          : typeof n.text === 'string'
            ? n.text
            : undefined;
    const visualPrompt =
      typeof n.visualPrompt === 'string'
        ? n.visualPrompt
        : typeof n.prompt === 'string'
          ? n.prompt
          : undefined;

    return {
      ...n,
      id: nodeId,
      code: typeof n.code === 'string' && n.code.trim() ? n.code.trim() : String(index + 1).padStart(2, '0'),
      title: nodeTitle,
      role,
      ...(summary !== undefined ? { summary } : {}),
      ...(visualPrompt !== undefined ? { visualPrompt } : {}),
      position,
      media,
      choices,
      events,
      ...(ending ? { ending } : {}),
    } as StoryNode;
  }

  function hydrateExistingStoryRow(row: { project_id: string; story_id: string; draft: Record<string, unknown> }): InteractiveStoryDocument {
    if (!row.draft || !Object.keys(row.draft).length) {
      const blank = createBlankStory({ projectId: row.project_id, storyId: row.story_id });
      blank.nodes[0].role = 'ending';
      blank.nodes[0].media.placeholderConfirmed = true;
      return blank;
    }
    return storySchema.parse({ ...row.draft, projectId: row.project_id, id: row.story_id });
  }

  function buildCanonicalInteractiveStory(input: {
    projectId: string;
    storyId: string;
    title?: string;
    aspectRatio?: StoryAspectRatio;
    canvasId?: string;
    storyInput?: Record<string, unknown>;
    previous?: InteractiveStoryDocument;
  }): InteractiveStoryDocument {
    const rawStory = input.storyInput;
    const rawStoryAspect = rawStory ? parseInteractiveAspectRatio(rawStory.aspectRatio) : undefined;
    const aspectRatio = input.aspectRatio ?? rawStoryAspect ?? input.previous?.aspectRatio ?? '16:9';
    const base = createBlankStory({
      projectId: input.projectId,
      storyId: input.storyId,
      title: input.title ?? (typeof rawStory?.title === 'string' && rawStory.title.trim() ? rawStory.title.trim() : undefined),
      aspectRatio,
      sourceCanvasId: input.canvasId ?? (typeof rawStory?.sourceCanvasId === 'string' ? rawStory.sourceCanvasId : undefined),
    });

    if (!rawStory) {
      return storySchema.parse({
        ...base,
        ...(input.previous ? { revision: input.previous.revision, createdAt: input.previous.createdAt, storyVersion: input.previous.storyVersion } : {}),
      });
    }

    const nodes = Array.isArray(rawStory.nodes)
      ? rawStory.nodes.map((node, idx) => normalizeInteractiveNode(node, idx))
      : base.nodes;
    const startNodeId =
      typeof rawStory.startNodeId === 'string' && rawStory.startNodeId.trim()
        ? rawStory.startNodeId.trim()
        : typeof rawStory.start === 'string' && rawStory.start.trim()
          ? rawStory.start.trim()
          : nodes[0]?.id ?? base.startNodeId;
    const title =
      input.title
      ?? (typeof rawStory.title === 'string' && rawStory.title.trim() ? rawStory.title.trim() : base.title);

    return storySchema.parse({
      ...base,
      ...rawStory,
      schemaVersion: INTERACTIVE_SCHEMA_VERSION,
      storyVersion: input.previous ? input.previous.storyVersion : (typeof rawStory.storyVersion === 'number' ? rawStory.storyVersion : 1),
      id: input.storyId,
      projectId: input.projectId,
      title,
      aspectRatio,
      startNodeId,
      variables: Array.isArray(rawStory.variables) ? rawStory.variables : [],
      nodes,
      ...(input.canvasId ? { sourceCanvasId: input.canvasId } : {}),
      ...(input.previous ? { revision: input.previous.revision, createdAt: input.previous.createdAt } : {}),
    });
  }

  async function lockInteractiveStoryRow(tx: PoolClient, workspaceId: string, storyId: string) {
    const { rows } = await tx.query<{ project_id: string; story_id: string; draft: Record<string, unknown> }>(
      `SELECT project_id, story_id, draft FROM tv_interactive_stories
       WHERE workspace_id = $1 AND story_id = $2 FOR UPDATE`,
      [workspaceId, storyId],
    );
    return rows[0];
  }

  function toStoryGraph(row: { story_id: string; project_id: string; draft: Record<string, unknown> }): TvInternalInteractiveStoryGraph {
    return {
      id: row.story_id,
      projectId: row.project_id,
      title: typeof row.draft?.title === 'string' ? row.draft.title : undefined,
      startNodeId: typeof row.draft?.startNodeId === 'string' ? row.draft.startNodeId : '',
      nodes: Array.isArray(row.draft?.nodes) ? (row.draft.nodes as TvInternalInteractiveStoryGraph['nodes']) : [],
    };
  }

  app.get('/projects/:projectId/interactive', async c => {
    const projectId = c.req.param('projectId');
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    const storyId = c.req.query('storyId') ?? null;
    const isList = c.req.query('list') === '1';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    if (isList) {
      const { rows } = await db.query<{ story_id: string; project_id: string; draft: Record<string, unknown> }>(
        `SELECT story_id, project_id, draft FROM tv_interactive_stories
         WHERE workspace_id = $1 AND project_id = $2
         ORDER BY story_id`,
        [workspaceId, projectId],
      );
      return c.json({ stories: rows.map(toStoryGraph) });
    }
    const { rows } = await db.query<{ story_id: string; project_id: string; draft: Record<string, unknown> }>(
      `SELECT story_id, project_id, draft FROM tv_interactive_stories
       WHERE workspace_id = $1 AND project_id = $2 AND ($3::text IS NULL OR story_id = $3)
       ORDER BY story_id LIMIT 1`,
      [workspaceId, projectId, storyId],
    );
    if (!rows.length) return c.json({ error: 'STORY_NOT_FOUND' }, 404);
    return c.json(toStoryGraph(rows[0]));
  });

  app.post('/projects/:projectId/interactive', async c => {
    const projectId = c.req.param('projectId');
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return c.json({ error: 'invalid_input' }, 400);
    const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : c.req.header('x-od-workspace-id') ?? '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const subAction = typeof raw.subAction === 'string' ? raw.subAction.trim().toLowerCase() : '';
    const params = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>;

    // Defense-in-depth: read-only subActions never mutate tv_interactive_stories.
    if (subAction === 'list') {
      const { rows } = await db.query<{ story_id: string; project_id: string; draft: Record<string, unknown> }>(
        `SELECT story_id, project_id, draft FROM tv_interactive_stories
         WHERE workspace_id = $1 AND project_id = $2
         ORDER BY story_id`,
        [workspaceId, projectId],
      );
      return c.json({ stories: rows.map(toStoryGraph) });
    }
    if (subAction === 'get') {
      const requestedStoryId = typeof params.storyId === 'string' && params.storyId.trim() ? params.storyId.trim() : null;
      const { rows } = await db.query<{ story_id: string; project_id: string; draft: Record<string, unknown> }>(
        `SELECT story_id, project_id, draft FROM tv_interactive_stories
         WHERE workspace_id = $1 AND project_id = $2 AND ($3::text IS NULL OR story_id = $3)
         ORDER BY story_id LIMIT 1`,
        [workspaceId, projectId, requestedStoryId],
      );
      if (!rows.length) return c.json({ error: 'STORY_NOT_FOUND' }, 404);
      return c.json(toStoryGraph(rows[0]));
    }

    if (!['create', 'replace', 'update', 'link_node', 'import_canvas'].includes(subAction)) {
      return c.json(
        {
          error: 'invalid_sub_action',
          allowed: ['get', 'list', 'create', 'replace', 'update', 'link_node', 'import_canvas'],
        },
        400,
      );
    }

    try {
      const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim() : undefined;
      const aspectRatio = parseInteractiveAspectRatio(params.aspectRatio);
      const canvasId = typeof params.canvasId === 'string' && params.canvasId.trim() ? params.canvasId.trim() : undefined;
      const rawStoryObj =
        params.story && typeof params.story === 'object' && !Array.isArray(params.story)
          ? (params.story as Record<string, unknown>)
          : Array.isArray(params.nodes)
            ? {
                ...(title ? { title } : {}),
                ...(aspectRatio ? { aspectRatio } : {}),
                ...(typeof params.startNodeId === 'string'
                  ? { startNodeId: params.startNodeId }
                  : typeof params.start === 'string'
                    ? { startNodeId: params.start }
                    : {}),
                ...(Array.isArray(params.variables) ? { variables: params.variables } : {}),
                nodes: params.nodes,
              }
            : undefined;

      if (subAction === 'create' || subAction === 'replace') {
        const requestedStoryId =
          typeof params.storyId === 'string' && params.storyId.trim()
            ? params.storyId.trim()
            : typeof rawStoryObj?.id === 'string' && rawStoryObj.id.trim()
              ? rawStoryObj.id.trim()
              : `story-${randomUUID()}`;
        const storyId = storyIdSchema.parse(requestedStoryId);

        const saved = await transaction(db, async tx => {
          const existingRow = await lockInteractiveStoryRow(tx, workspaceId, storyId);
          if (existingRow && existingRow.project_id !== projectId) {
            throw new Denied(409, 'STORY_PROJECT_CONFLICT');
          }
          if (subAction === 'create' && existingRow) {
            throw new Denied(409, 'STORY_ALREADY_EXISTS');
          }
          const previous = existingRow ? hydrateExistingStoryRow(existingRow) : undefined;
          let candidate: InteractiveStoryDocument;
          if (!rawStoryObj && !previous && (params.mode === 'template' || params.mode === 'script' || params.mode === 'blank')) {
            const generated = createInteractiveStory(projectId, {
              mode: params.mode,
              ...(typeof params.templateId === 'string' ? { templateId: params.templateId } : {}),
              ...(typeof params.scriptText === 'string' ? { scriptText: params.scriptText } : {}),
              ...(title ? { title } : {}),
              ...(aspectRatio ? { aspectRatio } : {}),
              ...(canvasId ? { sourceCanvasId: canvasId } : {}),
            });
            candidate = storySchema.parse({ ...generated, id: storyId, projectId });
          } else {
            candidate = buildCanonicalInteractiveStory({
              projectId,
              storyId,
              title,
              aspectRatio,
              canvasId,
              storyInput: rawStoryObj,
              previous,
            });
          }
          return saveInteractiveStory(tx, workspaceId, candidate, previous);
        });
        return c.json({ projectId, storyId: saved.id, saved: true, story: saved }, subAction === 'create' ? 201 : 200);
      }

      const resolveRequestedStoryId = async (explicitStoryId: string): Promise<
        | { ok: true; storyId: string }
        | { ok: false; status: 400 | 404; body: Record<string, unknown> }
      > => {
        if (explicitStoryId) return { ok: true, storyId: explicitStoryId };
        const { rows } = await db.query<{ story_id: string }>(
          `SELECT story_id FROM tv_interactive_stories
           WHERE workspace_id = $1 AND project_id = $2
           ORDER BY story_id LIMIT 10`,
          [workspaceId, projectId],
        );
        if (rows.length === 1) return { ok: true, storyId: rows[0].story_id };
        if (rows.length === 0) return { ok: false, status: 404, body: { error: 'STORY_NOT_FOUND' } };
        const ids = rows.map(r => r.story_id);
        return {
          ok: false,
          status: 400,
          body: {
            error: 'STORY_ID_REQUIRED',
            availableStoryIds: ids,
            message: `STORY_ID_REQUIRED: Multiple interactive stories exist on project "${projectId}". Specify params.storyId (available: ${ids.join(', ')}).`,
          },
        };
      };

      if (subAction === 'update') {
        const explicitStoryId =
          typeof params.storyId === 'string' && params.storyId.trim()
            ? params.storyId.trim()
            : typeof rawStoryObj?.id === 'string' && rawStoryObj.id.trim()
              ? rawStoryObj.id.trim()
              : '';
        const resolved = await resolveRequestedStoryId(explicitStoryId);
        if (!resolved.ok) {
          return c.json(resolved.body, resolved.status);
        }
        const storyId = storyIdSchema.parse(resolved.storyId);

        const saved = await transaction(db, async tx => {
          const existingRow = await lockInteractiveStoryRow(tx, workspaceId, storyId);
          if (!existingRow) throw new Denied(404, 'STORY_NOT_FOUND');
          if (existingRow.project_id !== projectId) throw new Denied(409, 'STORY_PROJECT_CONFLICT');
          const previous = hydrateExistingStoryRow(existingRow);

          const patchAspect = aspectRatio ?? (rawStoryObj ? parseInteractiveAspectRatio(rawStoryObj.aspectRatio) : undefined);
          let nextNodes = previous.nodes;
          if (rawStoryObj && Array.isArray(rawStoryObj.nodes)) {
            nextNodes = rawStoryObj.nodes.map((node, idx) => normalizeInteractiveNode(node, idx));
          } else if (typeof params.nodeId === 'string' && params.nodeId.trim()) {
            const targetNodeId = params.nodeId.trim();
            const nodePatch =
              params.node && typeof params.node === 'object' && !Array.isArray(params.node)
                ? (params.node as Record<string, unknown>)
                : params.patch && typeof params.patch === 'object' && !Array.isArray(params.patch)
                  ? (params.patch as Record<string, unknown>)
                  : undefined;
            const nodeIndex = previous.nodes.findIndex(n => n.id === targetNodeId);
            if (nodeIndex < 0) throw new Denied(404, 'NODE_NOT_FOUND');
            if (nodePatch) {
              nextNodes = previous.nodes.map((existingNode, idx) =>
                idx === nodeIndex
                  ? normalizeInteractiveNode({ ...existingNode, ...nodePatch, id: existingNode.id }, idx)
                  : existingNode,
              );
            }
          }

          const merged = storySchema.parse({
            ...previous,
            ...(rawStoryObj ? { ...rawStoryObj } : {}),
            schemaVersion: INTERACTIVE_SCHEMA_VERSION,
            id: previous.id,
            projectId: previous.projectId,
            revision: previous.revision,
            createdAt: previous.createdAt,
            storyVersion: previous.storyVersion,
            title: title ?? (typeof rawStoryObj?.title === 'string' && rawStoryObj.title.trim() ? rawStoryObj.title.trim() : previous.title),
            aspectRatio: patchAspect ?? previous.aspectRatio,
            ...(canvasId ? { sourceCanvasId: canvasId } : {}),
            startNodeId:
              typeof rawStoryObj?.startNodeId === 'string' && rawStoryObj.startNodeId.trim()
                ? rawStoryObj.startNodeId.trim()
                : previous.startNodeId,
            variables: rawStoryObj && Array.isArray(rawStoryObj.variables) ? rawStoryObj.variables : previous.variables,
            nodes: nextNodes,
          });
          return saveInteractiveStory(tx, workspaceId, merged, previous);
        });
        return c.json({ projectId, storyId: saved.id, saved: true, story: saved });
      }

      if (subAction === 'link_node') {
        const explicitStoryId = typeof params.storyId === 'string' && params.storyId.trim() ? params.storyId.trim() : '';
        const resolved = await resolveRequestedStoryId(explicitStoryId);
        if (!resolved.ok) return c.json(resolved.body, resolved.status);
        const storyId = storyIdSchema.parse(resolved.storyId);
        const linkOptions = canvasLinkSchema.parse({
          nodeId: params.nodeId,
          ...(canvasId ? { canvasId } : {}),
          ...(typeof params.nodeType === 'string' ? { nodeType: params.nodeType } : {}),
        });

        const linked = await transaction(db, async tx => {
          const existingRow = await lockInteractiveStoryRow(tx, workspaceId, storyId);
          if (!existingRow) throw new Denied(404, 'STORY_NOT_FOUND');
          if (existingRow.project_id !== projectId) throw new Denied(409, 'STORY_PROJECT_CONFLICT');
          const previous = hydrateExistingStoryRow(existingRow);
          const workingCopy = structuredClone(previous);
          const change = await linkInteractiveStoryNode(tx, workspaceId, workingCopy, linkOptions);
          const saved = await saveInteractiveStory(tx, workspaceId, change.story, previous);
          return { ...change, story: saved };
        });
        return c.json({
          projectId,
          storyId: linked.story.id,
          nodeId: linked.nodeId,
          canvasId: linked.canvasId,
          canvasNodeId: linked.canvasNodeId,
          created: linked.created,
          saved: true,
          story: linked.story,
        });
      }

      // subAction === 'import_canvas'
      const importOptions = importSchema.parse({
        ...(canvasId ? { canvasId } : {}),
        ...(title ? { title } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
      });
      const explicitStoryId =
        typeof params.storyId === 'string' && params.storyId.trim()
          ? storyIdSchema.parse(params.storyId.trim())
          : undefined;

      const saved = await transaction(db, async tx => {
        if (explicitStoryId) {
          const existingRow = await lockInteractiveStoryRow(tx, workspaceId, explicitStoryId);
          if (existingRow && existingRow.project_id !== projectId) {
            throw new Denied(409, 'STORY_PROJECT_CONFLICT');
          }
          if (existingRow) {
            throw new Denied(409, 'STORY_ALREADY_EXISTS');
          }
        }
        const imported = await importCanvasToInteractiveStory(tx, workspaceId, projectId, importOptions);
        const candidate = storySchema.parse({
          ...imported,
          ...(explicitStoryId ? { id: explicitStoryId } : {}),
        });
        return saveInteractiveStory(tx, workspaceId, candidate);
      });
      return c.json(
        {
          projectId,
          storyId: saved.id,
          importedNodes: saved.nodes.length,
          saved: true,
          story: saved,
        },
        201,
      );
    } catch (error) {
      const mapped = mapRouteError(error);
      if (mapped) return c.json(mapped.body, mapped.status);
      throw error;
    }
  });

  // 12. Jobs list, inspect, cancel
  app.get('/jobs', async c => {
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const projectId = c.req.query('projectId') ?? null;
    const runId = c.req.query('runId') ?? null;
    const rawLimit = Number(c.req.query('limit') ?? '100');
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 100;
    const { rows } = await db.query<{
      job_id: string;
      run_id: string;
      project_id: string;
      canvas_id: string;
      node_id: string;
      status: string;
    }>(
      `SELECT j.job_id, j.run_id, r.project_id, r.canvas_id, j.node_id, j.status
       FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id)
       WHERE r.workspace_id = $1 AND ($2::text IS NULL OR r.project_id = $2) AND ($3::text IS NULL OR j.run_id = $3)
       ORDER BY r.created_at DESC, j.job_id LIMIT $4`,
      [workspaceId, projectId, runId, limit],
    );
    const jobs: TvInternalJobRecord[] = rows.map(row => ({
      jobId: row.job_id,
      runId: row.run_id,
      projectId: row.project_id,
      canvasId: row.canvas_id,
      nodeId: row.node_id,
      status: row.status,
    }));
    return c.json({ jobs });
  });

  app.get('/jobs/:jobId', async c => {
    const jobId = c.req.param('jobId');
    const workspaceId = c.req.query('workspaceId') || c.req.header('x-od-workspace-id') || '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const { rows } = await db.query<{
      job_id: string;
      run_id: string;
      project_id: string;
      canvas_id: string;
      node_id: string;
      status: string;
    }>(
      `SELECT j.job_id, j.run_id, r.project_id, r.canvas_id, j.node_id, j.status
       FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id)
       WHERE r.workspace_id = $1 AND j.job_id = $2`,
      [workspaceId, jobId],
    );
    if (!rows.length) return c.json({ error: 'JOB_NOT_FOUND' }, 404);
    const row = rows[0];
    return c.json({
      jobId: row.job_id,
      runId: row.run_id,
      projectId: row.project_id,
      canvasId: row.canvas_id,
      nodeId: row.node_id,
      status: row.status,
    } satisfies TvInternalJobRecord);
  });

  app.post('/jobs/:jobId/cancel', async c => {
    const jobId = c.req.param('jobId');
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const workspaceId = (typeof raw?.workspaceId === 'string' ? raw.workspaceId : c.req.header('x-od-workspace-id')) ?? '';
    if (!workspaceIdStr.safeParse(workspaceId).success) return c.json({ error: 'invalid_workspace' }, 400);
    const { rows } = await db.query<{
      job_id: string;
      run_id: string;
      project_id: string;
      canvas_id: string;
      node_id: string;
      status: string;
    }>(
      `UPDATE tv_jobs j SET status = 'cancelled' FROM tv_dag_runs r
       WHERE j.workspace_id = r.workspace_id AND j.run_id = r.run_id
         AND r.workspace_id = $1 AND j.job_id = $2 AND j.status = 'queued'
       RETURNING j.job_id, j.run_id, r.project_id, r.canvas_id, j.node_id, j.status`,
      [workspaceId, jobId],
    );
    if (!rows.length) return c.json({ error: 'JOB_NOT_QUEUED' }, 409);
    const row = rows[0];
    return c.json({
      jobId: row.job_id,
      runId: row.run_id,
      projectId: row.project_id,
      canvasId: row.canvas_id,
      nodeId: row.node_id,
      status: row.status,
    } satisfies TvInternalJobRecord);
  });

  return app;
}
