/**
 * Deterministic, read-only TV Studio verifiers (`canvas_audit` & `interactive_audit`).
 *
 * Pure analysis with zero side effects, zero network I/O, and zero paid calls.
 * Respects `tests/opentv-architecture-boundary.test.ts` (imports pure types from
 * `packages/opentv-contracts` only).
 */
import type {
  TvCanvasGraphDocument,
  TvCanvasGraphEdge,
  TvCanvasGraphNode,
  TvInternalInteractiveScene,
  TvInternalInteractiveStoryGraph,
} from '../../packages/opentv-contracts/index.ts';

export type TvAuditSeverity = 'error' | 'warning';

export interface TvAuditIssue {
  readonly code: string;
  readonly severity: TvAuditSeverity;
  readonly message: string;
  readonly fixHint: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
  readonly choiceId?: string;
}

export interface TvModelCapabilityHint {
  readonly id: string;
  readonly modality?: 'image' | 'video' | 'audio' | '3d';
  readonly supportedModes?: readonly string[];
  readonly supportsImageReference?: boolean;
  readonly supportsFirstLastFrame?: boolean;
  readonly supportsMultiRefWithFrames?: boolean;
}

export interface TvCanvasAuditOptions {
  readonly targetAspectRatio?: string;
  readonly maxDurationSec?: number;
  readonly maxShotDurationSec?: number;
  readonly knownModels?: readonly TvModelCapabilityHint[];
}

export interface TvCanvasAuditReport {
  readonly studio: 'tv';
  readonly verifier: 'canvas_audit';
  readonly passed: boolean;
  readonly summary: string;
  readonly stats: {
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly visualNodeCount: number;
    readonly videoShotCount: number;
    readonly totalVideoDurationSec: number;
    readonly targetAspectRatio?: string;
    readonly maxDurationSec?: number;
    readonly errorCount: number;
    readonly warningCount: number;
  };
  readonly issues: readonly TvAuditIssue[];
}

export interface TvInteractiveAuditReport {
  readonly studio: 'tv';
  readonly verifier: 'interactive_audit';
  readonly passed: boolean;
  readonly summary: string;
  readonly stats: {
    readonly totalScenes: number;
    readonly endingCount: number;
    readonly reachableSceneCount: number;
    readonly unreachableSceneCount: number;
    readonly reachableEndingCount: number;
    readonly deadEndCount: number;
    readonly errorCount: number;
    readonly warningCount: number;
  };
  readonly reachableSceneIds: readonly string[];
  readonly unreachableSceneIds: readonly string[];
  readonly reachableEndingIds: readonly string[];
  readonly deadEndSceneIds: readonly string[];
  readonly issues: readonly TvAuditIssue[];
}

const DEFAULT_MAX_SHOT_DURATION_SEC = 60;

const IMAGE_MODEL_RE = /(?:nano[-_ ]?banana|gpt[-_ ]?image|seedream|imagen|ideogram|midjourney|recraft|flux[-_ ]?(?:pro|dev|schnell|kontext|2)|sdxl|dall[-_ ]?e|qwen[-_ ]?image)/i;
const VIDEO_MODEL_RE = /(?:happywan|wan[-_ ]?2|kling|runway|gen[-_ ]?[34]|sora|veo|hailuo|magi[-_ ]?2|seedance|vidu|luma|pika|minimax[-_ ]?(?:video|h3)|flux[-_ ]?3[-_ ]?(?:flf|first|video)|pixverse)/i;
const AUDIO_MODEL_RE = /(?:suno|udio|elevenlabs|minimax[-_ ]?(?:speech|audio|music)|tts|whisper|fish[-_ ]?audio|cosyvoice|f5[-_ ]?tts)/i;
const LIPSYNC_MODEL_RE = /(?:lipsync|lip[-_ ]?sync|sync[-_ ]?labs|latentsync|musetalk|hedra|heygen|omnihuman|kling[-_ ]?lip|wav2lip)/i;
const TEXT_ONLY_IMAGE_MODEL_RE = /(?:text[-_ ]?only|t2i[-_ ]?only|imagen[-_ ]?3[-_ ]?fast)/i;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function nodeTypeOf(node: TvCanvasGraphNode): string {
  return (str(node.type) || str(node.data?.nodeType) || 'unknown').toLowerCase();
}

function normalizedModeOf(node: TvCanvasGraphNode): string {
  return (
    str(node.data?.mode)
    || str(node.data?.videoMode)
    || str(node.data?.imageMode)
    || str(node.data?.audioMode)
    || ''
  ).toLowerCase();
}

function inferModelModality(modelId: string, hints: ReadonlyMap<string, TvModelCapabilityHint>): 'image' | 'video' | 'audio' | undefined {
  const hint = hints.get(modelId.toLowerCase());
  if (hint?.modality && hint.modality !== '3d') return hint.modality;
  if (AUDIO_MODEL_RE.test(modelId)) return 'audio';
  if (VIDEO_MODEL_RE.test(modelId)) return 'video';
  if (IMAGE_MODEL_RE.test(modelId)) return 'image';
  return undefined;
}

function hasNonEmptyAssetRef(data: Record<string, unknown>, keys: readonly string[]): boolean {
  for (const key of keys) {
    const val = data[key];
    if (typeof val === 'string' && val.trim().length > 0) return true;
    if (Array.isArray(val) && val.length > 0) return true;
    if (val && typeof val === 'object' && !Array.isArray(val) && Object.keys(val as Record<string, unknown>).length > 0) {
      return true;
    }
  }
  return false;
}

function hasPromptOrText(data: Record<string, unknown>): boolean {
  return Boolean(
    str(data.prompt)
    || str(data.text)
    || str(data.dialogueText)
    || str(data.dialogue)
    || str(data.script)
    || str(data.visualPrompt)
    || str(data.motionPrompt),
  );
}

/**
 * Deterministic read-only TV canvas wiring audit (`canvas_audit`).
 * Inspects dangling edges, broken node references, missing reference media inputs,
 * model/mode compatibility, aspect ratio drift, and duration budgets.
 */
export function runTvCanvasAudit(
  canvas: TvCanvasGraphDocument,
  options: TvCanvasAuditOptions = {},
): TvCanvasAuditReport {
  const issues: TvAuditIssue[] = [];
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : [];
  const edges = Array.isArray(canvas?.edges) ? canvas.edges : [];

  const modelHints = new Map<string, TvModelCapabilityHint>();
  for (const hint of options.knownModels ?? []) {
    modelHints.set(hint.id.toLowerCase(), hint);
  }

  // 1. Index nodes and flag duplicate IDs.
  const nodeById = new Map<string, TvCanvasGraphNode>();
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id.trim()) {
      issues.push({
        code: 'invalid_node_id',
        severity: 'error',
        message: 'Canvas contains a node with a missing or empty id.',
        fixHint: 'Assign every node a unique non-empty string id.',
      });
      continue;
    }
    if (nodeById.has(node.id)) {
      issues.push({
        code: 'duplicate_node_id',
        severity: 'error',
        nodeId: node.id,
        message: `Duplicate node id "${node.id}" found in canvas graph.`,
        fixHint: `Ensure every node has a unique id and remove or rename duplicate "${node.id}".`,
      });
      continue;
    }
    nodeById.set(node.id, node);
  }

  // 2. Validate edges (dangling endpoints, self-loops, duplicates) and build incoming adjacency.
  const incomingByTarget = new Map<string, Array<{ edge: TvCanvasGraphEdge; sourceNode: TvCanvasGraphNode }>>();
  const seenEdges = new Set<string>();

  edges.forEach((edge, idx) => {
    const edgeId = str(edge?.id) || `edge-${idx}`;
    const sourceId = str(edge?.source);
    const targetId = str(edge?.target);
    const sourceNode = nodeById.get(sourceId);
    const targetNode = nodeById.get(targetId);

    if (!sourceNode) {
      issues.push({
        code: 'dangling_edge_source',
        severity: 'error',
        edgeId,
        message: `Edge "${edgeId}" references missing source node "${sourceId}".`,
        fixHint: `Remove edge "${edgeId}" or reconnect its source to an existing node.`,
      });
    }
    if (!targetNode) {
      issues.push({
        code: 'dangling_edge_target',
        severity: 'error',
        edgeId,
        message: `Edge "${edgeId}" references missing target node "${targetId}".`,
        fixHint: `Remove edge "${edgeId}" or reconnect its target to an existing node.`,
      });
    }
    if (sourceId && targetId && sourceId === targetId) {
      issues.push({
        code: 'self_loop_edge',
        severity: 'error',
        edgeId,
        nodeId: sourceId,
        message: `Edge "${edgeId}" creates a self-loop on node "${sourceId}".`,
        fixHint: `Remove the self-loop edge on "${sourceId}".`,
      });
      return;
    }
    if (!sourceNode || !targetNode) return;

    const dedupeKey = `${sourceId}=>${targetId}:${str(edge.sourceHandle)}:${str(edge.targetHandle)}`;
    if (seenEdges.has(dedupeKey)) {
      issues.push({
        code: 'duplicate_edge',
        severity: 'warning',
        edgeId,
        nodeId: targetId,
        message: `Duplicate edge from "${sourceId}" to "${targetId}".`,
        fixHint: `Remove redundant duplicate edge "${edgeId}".`,
      });
    } else {
      seenEdges.add(dedupeKey);
    }

    const list = incomingByTarget.get(targetId) ?? [];
    list.push({ edge, sourceNode });
    incomingByTarget.set(targetId, list);
  });

  // 3. Validate canvas-level consistencyLock node references.
  if (canvas?.consistencyLock && typeof canvas.consistencyLock === 'object') {
    const lock = canvas.consistencyLock as Record<string, unknown>;
    const singleRefKeys = ['characterSheetNodeId', 'turnaroundNodeId', 'styleRefNodeId'];
    for (const key of singleRefKeys) {
      const refId = str(lock[key]);
      if (refId && !nodeById.has(refId)) {
        issues.push({
          code: 'broken_node_ref',
          severity: 'error',
          message: `consistencyLock.${key} references missing node "${refId}".`,
          fixHint: `Update consistencyLock.${key} to an existing character or reference node id.`,
        });
      }
    }
    for (const arrKey of ['entityNodeIds', 'refNodeIds', 'characterNodeIds']) {
      for (const rawId of asArray(lock[arrKey])) {
        const refId = str(rawId);
        if (refId && !nodeById.has(refId)) {
          issues.push({
            code: 'broken_node_ref',
            severity: 'error',
            message: `consistencyLock.${arrKey} references missing node "${refId}".`,
            fixHint: `Remove missing node "${refId}" from consistencyLock.${arrKey}.`,
          });
        }
      }
    }
  }

  // 4. Determine canonical target aspect ratio for drift checking.
  const visualNodes = [...nodeById.values()].filter(n =>
    ['image', 'video', 'editor', 'stage3d'].includes(nodeTypeOf(n)),
  );
  const explicitTargetRatio = str(options.targetAspectRatio) || str(canvas?.aspectRatio);
  let targetAspectRatio = explicitTargetRatio;
  if (!targetAspectRatio) {
    const counts = new Map<string, number>();
    for (const n of visualNodes) {
      const ar = str(n.data?.aspectRatio);
      if (ar && ar.toLowerCase() !== 'auto') {
        counts.set(ar, (counts.get(ar) ?? 0) + 1);
      }
    }
    let bestRatio = '';
    let bestCount = 0;
    for (const [ar, count] of counts.entries()) {
      if (count > bestCount) {
        bestRatio = ar;
        bestCount = count;
      }
    }
    targetAspectRatio = bestRatio;
  }

  const maxShotDurationSec =
    typeof options.maxShotDurationSec === 'number' && options.maxShotDurationSec > 0
      ? options.maxShotDurationSec
      : DEFAULT_MAX_SHOT_DURATION_SEC;
  const maxDurationSec =
    typeof options.maxDurationSec === 'number' && options.maxDurationSec > 0
      ? options.maxDurationSec
      : typeof canvas?.maxDurationSec === 'number' && canvas.maxDurationSec > 0
        ? canvas.maxDurationSec
        : undefined;

  let videoShotCount = 0;
  let totalVideoDurationSec = 0;

  // 5. Inspect every node for broken refs, missing inputs, model/mode compatibility, aspect drift, and duration.
  for (const node of nodeById.values()) {
    const data = (node.data && typeof node.data === 'object' ? node.data : {}) as Record<string, unknown>;
    const type = nodeTypeOf(node);
    const mode = normalizedModeOf(node);
    const incoming = incomingByTarget.get(node.id) ?? [];

    // 5a. Broken node references inside node data.
    const singleRefKeys = ['sourceNodeId', 'firstFrameNodeId', 'lastFrameNodeId', 'audioNodeId', 'videoNodeId', 'characterSheetNodeId'];
    for (const key of singleRefKeys) {
      const refId = str(data[key]);
      if (refId && !nodeById.has(refId)) {
        issues.push({
          code: 'broken_node_ref',
          severity: 'error',
          nodeId: node.id,
          message: `Node "${node.id}" data.${key} references missing node "${refId}".`,
          fixHint: `Update data.${key} on "${node.id}" to point to an existing node.`,
        });
      }
    }
    for (const arrKey of ['referenceNodeIds', 'clipNodeIds', 'inputNodeIds']) {
      for (const rawId of asArray(data[arrKey])) {
        const refId = str(rawId);
        if (refId && !nodeById.has(refId)) {
          issues.push({
            code: 'broken_node_ref',
            severity: 'error',
            nodeId: node.id,
            message: `Node "${node.id}" data.${arrKey} references missing node "${refId}".`,
            fixHint: `Remove or fix missing reference "${refId}" in data.${arrKey}.`,
          });
        }
      }
    }
    if (Array.isArray(data.scriptShots)) {
      for (const shot of data.scriptShots) {
        if (!shot || typeof shot !== 'object') continue;
        const shotObj = shot as Record<string, unknown>;
        for (const shotRefKey of ['imageNodeId', 'videoNodeId', 'audioNodeId']) {
          const refId = str(shotObj[shotRefKey]);
          if (refId && !nodeById.has(refId)) {
            issues.push({
              code: 'broken_node_ref',
              severity: 'error',
              nodeId: node.id,
              message: `Director node "${node.id}" scriptShot.${shotRefKey} references missing node "${refId}".`,
              fixHint: `Re-bind or remove broken ${shotRefKey} "${refId}" in "${node.id}".`,
            });
          }
        }
      }
    }

    // Helper classifications for incoming edges.
    const incomingVisuals = incoming.filter(item => ['image', 'stage3d'].includes(nodeTypeOf(item.sourceNode)));
    const incomingVideos = incoming.filter(item => nodeTypeOf(item.sourceNode) === 'video');
    const incomingAudios = incoming.filter(item => nodeTypeOf(item.sourceNode) === 'audio');
    const incomingTexts = incoming.filter(item => ['text', 'script', 'director'].includes(nodeTypeOf(item.sourceNode)));

    const hasFirstFrameEdge = incomingVisuals.some(item => str(item.edge.targetHandle).toLowerCase() === 'first_frame');
    const hasLastFrameEdge = incomingVisuals.some(item => str(item.edge.targetHandle).toLowerCase() === 'last_frame');
    const legacyEndFrameEdges = incomingVisuals.filter(item => str(item.edge.targetHandle).toLowerCase() === 'end_frame');
    const legacyFallbackVisuals = incomingVisuals.filter(item => {
      const handle = str(item.edge.targetHandle).toLowerCase();
      return !handle || handle === 'in';
    });
    const hasExtraRefEdge = incomingVisuals.some(item => /ref|character|style/i.test(str(item.edge.targetHandle)));

    const hasUploadedImage = hasNonEmptyAssetRef(data, [
      'referenceAssets',
      'uploadedAssetIds',
      'sourceAssetId',
      'firstFrameAssetId',
      'imageAssetId',
      'inputAssetIds',
    ]);
    const hasUploadedLastFrame = hasNonEmptyAssetRef(data, ['lastFrameAssetId', 'endFrameAssetId']);
    const hasUploadedVideo = hasNonEmptyAssetRef(data, ['sourceVideoAssetId', 'videoAssetId']);
    const hasUploadedAudio = hasNonEmptyAssetRef(data, ['sourceAudioAssetId', 'audioAssetId']);
    const hasRefImageInput = incomingVisuals.length > 0 || hasUploadedImage;
    const hasPrompt = hasPromptOrText(data) || incomingTexts.length > 0;

    // 5b. Missing reference media / prompt inputs per node type & mode.
    if (type === 'image') {
      if (mode === 'image-edit') {
        issues.push({
          code: 'non_canonical_mode',
          severity: 'error',
          nodeId: node.id,
          message: `Image node "${node.id}" uses non-canonical mode "image-edit", which OpenTV runtime does not recognize as an edit mode.`,
          fixHint: `Change data.mode on "${node.id}" from "image-edit" to canonical "image-to-image".`,
        });
      }
      if (mode === 'image-to-image' || mode === 'image-edit' || mode === 'i2i' || mode === 'edit' || mode === 'upscale') {
        if (!hasRefImageInput) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Image node "${node.id}" (${mode}) is missing a source/reference image input.`,
            fixHint: mode === 'image-edit'
              ? `Connect an upstream image/stage3d node or attach a user-uploaded reference asset to "${node.id}", and use canonical mode "image-to-image".`
              : `Connect an upstream image/stage3d node or attach a user-uploaded reference asset to "${node.id}".`,
          });
        }
      } else if (!hasPrompt) {
        issues.push({
          code: 'missing_prompt_or_input',
          severity: 'error',
          nodeId: node.id,
          message: `Image node "${node.id}" (${mode || 'text-to-image'}) is missing a prompt or upstream text/script input.`,
          fixHint: `Provide data.prompt on "${node.id}" or connect an upstream script/text node.`,
        });
      }
    } else if (type === 'video') {
      videoShotCount += 1;
      if (mode === 'image-to-video' || mode === 'i2v') {
        if (!hasRefImageInput) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Video node "${node.id}" (image-to-video) is missing a first-frame image input.`,
            fixHint: `Connect an upstream keyframe image node or attach a first-frame uploaded asset to "${node.id}".`,
          });
        }
      } else if (mode === 'first-last-frame' || mode === 'flf') {
        for (const item of legacyEndFrameEdges) {
          issues.push({
            code: 'invalid_target_handle',
            severity: 'error',
            nodeId: node.id,
            ...(str(item.edge.id) ? { edgeId: str(item.edge.id) } : {}),
            message: `Video node "${node.id}" (first-last-frame) uses legacy targetHandle "end_frame", which OpenTV runtime ignores.`,
            fixHint: `Replace targetHandle "end_frame" with canonical "last_frame" on the edge into "${node.id}".`,
          });
        }
        const hasFirst =
          hasFirstFrameEdge
          || legacyFallbackVisuals.length >= 1
          || hasNonEmptyAssetRef(data, ['firstFrameAssetId', 'sourceAssetId']);
        const hasLast =
          hasLastFrameEdge
          || legacyFallbackVisuals.length >= 2
          || (hasFirstFrameEdge && legacyFallbackVisuals.length >= 1)
          || hasUploadedLastFrame;
        if (!hasFirst || (!hasLast && legacyEndFrameEdges.length === 0)) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Video node "${node.id}" (first-last-frame) requires both first-frame and last-frame image inputs.`,
            fixHint: `Connect start ("first_frame") and end ("last_frame") keyframe image nodes (or attach firstFrameAssetId and lastFrameAssetId) to "${node.id}".`,
          });
        }
      } else if (mode === 'reference-to-video' || mode === 'ref2v' || mode === 'r2v') {
        if (!hasRefImageInput) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Video node "${node.id}" (reference-to-video) is missing a reference image input.`,
            fixHint: `Connect an upstream character/keyframe image node or attach referenceAssets to "${node.id}".`,
          });
        }
      } else if (mode === 'video-extend' || mode === 'extend' || mode === 'video-to-video' || mode === 'v2v' || mode === 'upscale') {
        if (incomingVideos.length === 0 && !hasUploadedVideo) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Video node "${node.id}" (${mode}) is missing an upstream or uploaded source video.`,
            fixHint: `Connect an upstream video node or attach sourceVideoAssetId to "${node.id}".`,
          });
        }
      } else if (mode === 'lipsync') {
        const hasVid = incomingVideos.length > 0 || hasUploadedVideo;
        const hasAud = incomingAudios.length > 0 || hasUploadedAudio;
        if (!hasVid || !hasAud) {
          issues.push({
            code: 'missing_reference_media',
            severity: 'error',
            nodeId: node.id,
            message: `Video node "${node.id}" (lipsync) requires both a source video and an audio track.`,
            fixHint: `Connect both an upstream video node and an audio/TTS node to "${node.id}".`,
          });
        }
      } else if (!hasPrompt && !hasRefImageInput) {
        issues.push({
          code: 'missing_prompt_or_input',
          severity: 'error',
          nodeId: node.id,
          message: `Video node "${node.id}" (${mode || 'text-to-video'}) is missing a prompt or upstream input.`,
          fixHint: `Provide data.prompt on "${node.id}" or connect an upstream script/image node.`,
        });
      }
    } else if (type === 'audio') {
      if (!hasPrompt) {
        issues.push({
          code: 'missing_prompt_or_input',
          severity: 'error',
          nodeId: node.id,
          message: `Audio node "${node.id}" is missing text/dialogue/prompt input.`,
          fixHint: `Set data.dialogueText or data.prompt on "${node.id}", or connect an upstream script node.`,
        });
      }
    } else if (type === 'editor' || type === 'stitch') {
      const clipRefs = asArray(data.clipNodeIds).filter(id => typeof id === 'string' && nodeById.has(id));
      if (incomingVideos.length === 0 && incomingVisuals.length === 0 && clipRefs.length === 0) {
        issues.push({
          code: 'missing_reference_media',
          severity: 'error',
          nodeId: node.id,
          message: `Editor/stitch node "${node.id}" has no connected video or image clips.`,
          fixHint: `Connect at least one upstream video or image node into "${node.id}".`,
        });
      }
    }

    // 5c. Model / mode compatibility checks.
    const modelId = str(data.model);
    if (modelId && (type === 'image' || type === 'video' || type === 'audio')) {
      const hint = modelHints.get(modelId.toLowerCase());
      const inferredModality = inferModelModality(modelId, modelHints);
      if (inferredModality && inferredModality !== type) {
        issues.push({
          code: 'model_mode_incompatible',
          severity: 'error',
          nodeId: node.id,
          message: `Node "${node.id}" (${type}) is configured with ${inferredModality} model "${modelId}".`,
          fixHint: `Select a ${type}-capable model from live capability discovery for "${node.id}".`,
        });
      }
      if (hint?.supportedModes?.length && mode && !hint.supportedModes.map(m => m.toLowerCase()).includes(mode)) {
        issues.push({
          code: 'model_mode_incompatible',
          severity: 'error',
          nodeId: node.id,
          message: `Model "${modelId}" on node "${node.id}" does not support mode "${mode}".`,
          fixHint: `Switch "${node.id}" to a supported mode (${hint.supportedModes.join(', ')}) or pick a compatible model.`,
        });
      }
      if (type === 'image' && hasRefImageInput && (hint?.supportsImageReference === false || TEXT_ONLY_IMAGE_MODEL_RE.test(modelId))) {
        issues.push({
          code: 'model_mode_incompatible',
          severity: 'error',
          nodeId: node.id,
          message: `Text-only image model "${modelId}" on node "${node.id}" cannot accept reference images.`,
          fixHint: `Choose an image-editing/reference-capable model or remove the reference image from "${node.id}".`,
        });
      }
      if (type === 'video' && mode === 'lipsync' && !LIPSYNC_MODEL_RE.test(modelId) && !(hint?.supportedModes?.includes('lipsync'))) {
        issues.push({
          code: 'model_mode_incompatible',
          severity: 'error',
          nodeId: node.id,
          message: `Model "${modelId}" on node "${node.id}" is not a lipsync-compatible model.`,
          fixHint: `Select a lipsync-capable model for "${node.id}" or change its mode.`,
        });
      }
      if (type === 'video' && (mode === 'first-last-frame' || mode === 'flf') && hint?.supportsFirstLastFrame === false) {
        issues.push({
          code: 'model_mode_incompatible',
          severity: 'error',
          nodeId: node.id,
          message: `Model "${modelId}" on node "${node.id}" does not support first-last-frame mode.`,
          fixHint: `Switch to a first-last-frame capable video model or use image-to-video mode.`,
        });
      }
      if (
        type === 'video'
        && (mode === 'image-to-video' || mode === 'i2v' || mode === 'first-last-frame' || mode === 'flf')
        && (hasFirstFrameEdge || hasLastFrameEdge || legacyEndFrameEdges.length > 0)
        && hasExtraRefEdge
        && hint?.supportsMultiRefWithFrames !== true
      ) {
        issues.push({
          code: 'frame_reference_conflict',
          severity: 'error',
          nodeId: node.id,
          message: `Video node "${node.id}" mixes first/last frame handles with extra reference image handles in "${mode}" mode.`,
          fixHint: `Use reference-to-video mode for multi-reference inputs, or keep only first/last frame edges on "${node.id}".`,
        });
      }
    }

    // 5d. Aspect ratio drift check.
    if (['image', 'video', 'editor', 'stage3d'].includes(type)) {
      const nodeAspect = str(data.aspectRatio);
      if (targetAspectRatio && nodeAspect && nodeAspect.toLowerCase() !== 'auto' && nodeAspect !== targetAspectRatio) {
        issues.push({
          code: 'aspect_ratio_drift',
          severity: 'error',
          nodeId: node.id,
          message: `Node "${node.id}" aspectRatio "${nodeAspect}" drifts from canvas target "${targetAspectRatio}".`,
          fixHint: `Align "${node.id}" data.aspectRatio to "${targetAspectRatio}" before spending credits.`,
        });
      }
    }

    // 5e. Duration budget checks.
    if (data.durationSec !== undefined) {
      const dur = data.durationSec;
      if (typeof dur !== 'number' || !Number.isFinite(dur) || dur <= 0) {
        issues.push({
          code: 'invalid_duration',
          severity: 'error',
          nodeId: node.id,
          message: `Node "${node.id}" has invalid durationSec (${String(dur)}).`,
          fixHint: `Set a positive finite durationSec on "${node.id}".`,
        });
      } else {
        if (type === 'video' && dur > maxShotDurationSec) {
          issues.push({
            code: 'shot_duration_exceeded',
            severity: 'error',
            nodeId: node.id,
            message: `Video shot "${node.id}" duration (${dur}s) exceeds per-shot limit (${maxShotDurationSec}s).`,
            fixHint: `Split "${node.id}" into shorter shots (<= ${maxShotDurationSec}s) or use video-extend.`,
          });
        }
        if (type === 'video') {
          totalVideoDurationSec += dur;
        }
      }
    }
  }

  // 6. Total duration budget check.
  if (maxDurationSec !== undefined && totalVideoDurationSec > maxDurationSec) {
    issues.push({
      code: 'duration_budget_exceeded',
      severity: 'error',
      message: `Total video shot duration (${Number(totalVideoDurationSec.toFixed(2))}s) exceeds canvas duration budget (${maxDurationSec}s).`,
      fixHint: `Trim shot durations or remove redundant clips so total runtime stays <= ${maxDurationSec}s.`,
    });
  }

  const errorCount = issues.filter(i => i.severity === 'error').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;
  const passed = errorCount === 0;

  return {
    studio: 'tv',
    verifier: 'canvas_audit',
    passed,
    summary: passed
      ? `Canvas audit passed (${nodeById.size} nodes, ${edges.length} edges, ${warningCount} warning(s)).`
      : `Canvas audit failed with ${errorCount} error(s) and ${warningCount} warning(s).`,
    stats: {
      nodeCount: nodeById.size,
      edgeCount: edges.length,
      visualNodeCount: visualNodes.length,
      videoShotCount,
      totalVideoDurationSec: Number(totalVideoDurationSec.toFixed(2)),
      ...(targetAspectRatio ? { targetAspectRatio } : {}),
      ...(maxDurationSec !== undefined ? { maxDurationSec } : {}),
      errorCount,
      warningCount,
    },
    issues,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Read-Only Interactive Story Verifier (`interactive_audit`)
// ---------------------------------------------------------------------------

interface OutgoingTransition {
  readonly targetId: string;
  readonly kind: 'choice' | 'next' | 'event' | 'timeout';
  readonly choiceId?: string;
}

function isEndingScene(scene: TvInternalInteractiveScene): boolean {
  return scene.role === 'ending' || Boolean(scene.ending);
}

function collectSceneTransitions(scene: TvInternalInteractiveScene): OutgoingTransition[] {
  const out: OutgoingTransition[] = [];
  if (Array.isArray(scene.choices)) {
    for (const choice of scene.choices) {
      if (choice && typeof choice.targetNodeId === 'string' && choice.targetNodeId.trim()) {
        out.push({ targetId: choice.targetNodeId.trim(), kind: 'choice', choiceId: choice.id });
      } else if (choice) {
        out.push({ targetId: '', kind: 'choice', choiceId: choice.id });
      }
    }
  }
  if (typeof scene.nextNodeId === 'string' && scene.nextNodeId.trim()) {
    out.push({ targetId: scene.nextNodeId.trim(), kind: 'next' });
  }
  const directTimeoutTarget = typeof scene.timeoutTargetNodeId === 'string' ? scene.timeoutTargetNodeId.trim() : '';
  if (directTimeoutTarget) {
    out.push({ targetId: directTimeoutTarget, kind: 'timeout' });
  }
  const triggerTimeoutTarget = typeof scene.choiceTrigger?.timeoutTargetNodeId === 'string'
    ? scene.choiceTrigger.timeoutTargetNodeId.trim()
    : '';
  if (triggerTimeoutTarget && triggerTimeoutTarget !== directTimeoutTarget) {
    out.push({ targetId: triggerTimeoutTarget, kind: 'timeout', choiceId: scene.choiceTrigger?.timeoutChoiceId });
  }
  if (Array.isArray(scene.events)) {
    for (const ev of scene.events) {
      if (!ev || typeof ev !== 'object') continue;
      for (const targetKey of ['targetNodeId', 'successTargetNodeId', 'failTargetNodeId'] as const) {
        const target = ev[targetKey];
        if (typeof target === 'string' && target.trim()) {
          out.push({ targetId: target.trim(), kind: 'event', choiceId: ev.id });
        }
      }
      if (typeof ev.hotspot?.targetNodeId === 'string' && ev.hotspot.targetNodeId.trim()) {
        out.push({ targetId: ev.hotspot.targetNodeId.trim(), kind: 'event', choiceId: ev.id });
      }
      if (typeof ev.qte?.successTargetNodeId === 'string' && ev.qte.successTargetNodeId.trim()) {
        out.push({ targetId: ev.qte.successTargetNodeId.trim(), kind: 'event', choiceId: ev.id });
      }
      if (typeof ev.qte?.failTargetNodeId === 'string' && ev.qte.failTargetNodeId.trim()) {
        out.push({ targetId: ev.qte.failTargetNodeId.trim(), kind: 'event', choiceId: ev.id });
      }
      if (Array.isArray(ev.branches)) {
        for (const branch of ev.branches) {
          if (branch && typeof branch.targetNodeId === 'string' && branch.targetNodeId.trim()) {
            out.push({ targetId: branch.targetNodeId.trim(), kind: 'event', choiceId: branch.id ?? ev.id });
          }
        }
      }
    }
  }
  return out;
}

/**
 * Deterministic read-only interactive drama graph audit (`interactive_audit`).
 * Verifies start-scene reachability, dead-end branches, orphan scenes,
 * broken choice target IDs, missing endings, and inescapable cycles.
 */
export function runTvInteractiveAudit(story: TvInternalInteractiveStoryGraph): TvInteractiveAuditReport {
  const issues: TvAuditIssue[] = [];
  const scenes = Array.isArray(story?.nodes) ? story.nodes : [];
  const sceneById = new Map<string, TvInternalInteractiveScene>();

  // 1. Index scenes and flag duplicates.
  for (const scene of scenes) {
    if (!scene || typeof scene.id !== 'string' || !scene.id.trim()) {
      issues.push({
        code: 'invalid_scene_id',
        severity: 'error',
        message: 'Interactive story contains a scene with a missing or empty id.',
        fixHint: 'Assign every scene a unique non-empty id.',
      });
      continue;
    }
    if (sceneById.has(scene.id)) {
      issues.push({
        code: 'duplicate_scene_id',
        severity: 'error',
        nodeId: scene.id,
        message: `Duplicate scene id "${scene.id}" found in interactive story.`,
        fixHint: `Ensure every scene has a unique id and remove duplicate "${scene.id}".`,
      });
      continue;
    }
    sceneById.set(scene.id, scene);
  }

  // 2. Check start scene.
  const startId = str(story?.startNodeId);
  const hasValidStart = Boolean(startId && sceneById.has(startId));
  if (!hasValidStart) {
    issues.push({
      code: 'missing_start_scene',
      severity: 'error',
      message: startId
        ? `Start scene "${startId}" does not exist in story nodes.`
        : 'Interactive story is missing startNodeId.',
      fixHint: 'Set startNodeId to the id of the opening scene.',
    });
  }

  // 3. Collect outgoing transitions, validate choice targets, and build adjacency maps.
  const validOutgoing = new Map<string, string[]>();
  const reverseAdj = new Map<string, string[]>();
  const endingIds: string[] = [];

  for (const scene of sceneById.values()) {
    if (isEndingScene(scene)) {
      endingIds.push(scene.id);
    }
    const transitions = collectSceneTransitions(scene);
    const targets: string[] = [];
    for (const tr of transitions) {
      if (!tr.targetId || !sceneById.has(tr.targetId)) {
        issues.push({
          code: 'broken_choice_target',
          severity: 'error',
          nodeId: scene.id,
          ...(tr.choiceId ? { choiceId: tr.choiceId } : {}),
          message: `Scene "${scene.id}" has a ${tr.kind} transition pointing to missing target "${tr.targetId || '<empty>'}".`,
          fixHint: `Update the targetNodeId on scene "${scene.id}" to reference an existing scene id.`,
        });
        continue;
      }
      targets.push(tr.targetId);
      const rev = reverseAdj.get(tr.targetId) ?? [];
      rev.push(scene.id);
      reverseAdj.set(tr.targetId, rev);
    }
    validOutgoing.set(scene.id, targets);
  }

  // 4. Missing endings check.
  if (endingIds.length === 0) {
    issues.push({
      code: 'missing_endings',
      severity: 'error',
      message: 'Interactive story has no ending scenes (role="ending").',
      fixHint: 'Mark at least one terminal scene with role="ending" so players can complete the story.',
    });
  }

  // 5. BFS reachability from start scene.
  const reachable = new Set<string>();
  if (hasValidStart) {
    const queue: string[] = [startId];
    reachable.add(startId);
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      for (const nextId of validOutgoing.get(current) ?? []) {
        if (!reachable.has(nextId)) {
          reachable.add(nextId);
          queue.push(nextId);
        }
      }
    }
  }

  // 6. Reverse BFS from all endings to detect inescapable cycles.
  const canReachEnding = new Set<string>(endingIds);
  {
    const queue: string[] = [...endingIds];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      for (const prevId of reverseAdj.get(current) ?? []) {
        if (!canReachEnding.has(prevId)) {
          canReachEnding.add(prevId);
          queue.push(prevId);
        }
      }
    }
  }

  const unreachableSceneIds: string[] = [];
  const deadEndSceneIds: string[] = [];

  for (const scene of sceneById.values()) {
    const ending = isEndingScene(scene);
    const outgoing = validOutgoing.get(scene.id) ?? [];

    if (hasValidStart && !reachable.has(scene.id)) {
      unreachableSceneIds.push(scene.id);
      issues.push({
        code: ending ? 'unreachable_ending' : 'orphan_scene',
        severity: 'error',
        nodeId: scene.id,
        message: ending
          ? `Ending scene "${scene.id}" is unreachable from start scene "${startId}".`
          : `Orphan scene "${scene.id}" is unreachable from start scene "${startId}".`,
        fixHint: `Connect an incoming choice or transition leading to "${scene.id}", or remove the unused scene.`,
      });
    }

    if (!ending && outgoing.length === 0) {
      deadEndSceneIds.push(scene.id);
      issues.push({
        code: 'dead_end_branch',
        severity: 'error',
        nodeId: scene.id,
        message: `Non-ending scene "${scene.id}" is a dead-end branch with zero valid outgoing choices or transitions.`,
        fixHint: `Add outgoing choices/nextNodeId on "${scene.id}", or mark "${scene.id}" as role="ending".`,
      });
    } else if (hasValidStart && reachable.has(scene.id) && !ending && endingIds.length > 0 && !canReachEnding.has(scene.id)) {
      issues.push({
        code: 'inescapable_cycle',
        severity: 'error',
        nodeId: scene.id,
        message: `Reachable scene "${scene.id}" cannot reach any ending scene (trapped in a loop or dead branch).`,
        fixHint: `Add a choice or path from "${scene.id}" (or its branch) that leads to an ending scene.`,
      });
    }
  }

  const reachableEndingIds = endingIds.filter(id => reachable.has(id));
  if (hasValidStart && endingIds.length > 0 && reachableEndingIds.length === 0) {
    issues.push({
      code: 'no_reachable_ending',
      severity: 'error',
      message: `Start scene "${startId}" cannot reach any of the ${endingIds.length} ending scene(s).`,
      fixHint: 'Ensure at least one valid choice path connects the opening scene to an ending.',
    });
  }

  const errorCount = issues.filter(i => i.severity === 'error').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;
  const passed = errorCount === 0;

  return {
    studio: 'tv',
    verifier: 'interactive_audit',
    passed,
    summary: passed
      ? `Interactive story audit passed (${sceneById.size} scenes, ${reachableEndingIds.length}/${endingIds.length} reachable endings).`
      : `Interactive story audit failed with ${errorCount} error(s) and ${warningCount} warning(s).`,
    stats: {
      totalScenes: sceneById.size,
      endingCount: endingIds.length,
      reachableSceneCount: reachable.size,
      unreachableSceneCount: unreachableSceneIds.length,
      reachableEndingCount: reachableEndingIds.length,
      deadEndCount: deadEndSceneIds.length,
      errorCount,
      warningCount,
    },
    reachableSceneIds: [...reachable],
    unreachableSceneIds,
    reachableEndingIds,
    deadEndSceneIds,
    issues,
  };
}
