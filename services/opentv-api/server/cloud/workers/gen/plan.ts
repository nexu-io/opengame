import type { Pool, PoolClient } from 'pg';
import type { CanvasNode, CanvasEdge } from '../../../../../../packages/opentv-shared/types.ts';
import { TV_MAX_BATCH_COUNT } from '../../../../../../packages/opentv-contracts/quote-scope.ts';
import { digest, type AmrMediaModality } from '../../auth/amr.ts';
import { normalizeCloudMediaModel, type CloudCatalogModelEntry } from '../../pilot/media.ts';
import {
  findCatalogModel,
  reconcileCloudVideoMediaInputs,
  resolveCloudImageOutput,
  resolveCloudVideoAudioParam,
  resolveCloudVideoDuration,
  resolveCloudVideoResolution,
  type CloudModelCapabilities,
} from '../../pilot/model-capabilities.ts';
import { resolveKnownLegacyTemplateModelSlug } from '../../pilot/template-models.ts';

export type StepModality = AmrMediaModality | 'editor';
export type StepMediaRole = 'first_frame' | 'last_frame' | 'reference' | 'video_ref';

export interface StepMediaInput {
  sourceNodeId: string;
  role: StepMediaRole;
  targetHandle?: string;
}

export interface StepStaticAsset {
  assetId: string;
  role: StepMediaRole;
}

export interface StepSubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface StepEditorInputs {
  videoNodeIds: string[];
  audioNodeIds: string[];
  subtitles?: StepSubtitleCue[];
}

export interface StepPromptSourceRef {
  sourceNodeId: string;
  fallbackText: string;
}

export interface StepPromptSources {
  sources: StepPromptSourceRef[];
  ownPrompt: string;
  targetField: 'prompt' | 'audio_text' | 'audio_prompt' | 'chat_user';
}

export interface Step {
  nodeId: string;
  parents: string[];
  body: string;
  modality?: StepModality;
  mode?: string;
  maxInputImages?: number;
  batchCount?: number;
  mediaInputs?: StepMediaInput[];
  staticAssets?: StepStaticAsset[];
  promptSources?: StepPromptSources;
  editorInputs?: StepEditorInputs;
}

export interface Plan {
  sessionHash: string;
  steps: Step[];
}

export class InvalidGraph extends Error {}

export async function transaction<T>(db: Pool, work: (cx: PoolClient) => Promise<T>) {
  const cx = await db.connect();
  try {
    await cx.query('BEGIN');
    const result = await work(cx);
    await cx.query('COMMIT');
    return result;
  } catch (error) {
    await cx.query('ROLLBACK');
    throw error;
  } finally {
    cx.release();
  }
}

export function orderKey(workspace: string, job: string, seq: string) {
  return digest(JSON.stringify([workspace, job, seq]));
}

const IMAGE_SOURCE_KINDS = new Set(['image', 'character', 'scene', 'prop', 'media']);
const VIDEO_SOURCE_KINDS = new Set(['video']);
const AUDIO_SOURCE_KINDS = new Set(['audio']);

/**
 * In AMR `/v1/media/videos/tasks`, frame-anchored video generation (`first_frame` / `last_frame`)
 * follows the input frame's geometry; sending an explicit `ratio` causes HTTP 400 `invalid_request`
 * on multiple families (Kling, Seedance, Wan, etc.). Omitting `ratio` whenever frame inputs are
 * attached works uniformly across current and future dynamic AMR models without a hardcoded list.
 */
export function followsFirstFrameRatio(_bareModel?: string): boolean {
  return true;
}

export function buildCloudVideoBody(
  bareModel: string,
  prompt: string,
  data: Record<string, unknown>,
  hasFrameInput: boolean,
  capabilities?: CloudModelCapabilities,
): Record<string, unknown> {
  const rawDuration =
    typeof data.durationSec === 'number' && Number.isFinite(data.durationSec)
      ? data.durationSec
      : typeof data.duration === 'number' && Number.isFinite(data.duration)
        ? data.duration
        : undefined;
  const duration = resolveCloudVideoDuration(rawDuration, capabilities);
  const rawRatio =
    typeof data.aspectRatio === 'string' && data.aspectRatio.trim()
      ? data.aspectRatio.trim()
      : typeof data.ratio === 'string' && data.ratio.trim()
        ? data.ratio.trim()
        : undefined;
  const ratio = hasFrameInput || rawRatio === 'auto' || rawRatio === 'adaptive' ? undefined : rawRatio;
  const rawResolution = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : undefined;
  const resolution = rawResolution !== undefined
    ? resolveCloudVideoResolution(rawResolution, capabilities)
    : undefined;
  const requestedAudio = typeof data.generateAudio === 'boolean' ? data.generateAudio : undefined;
  const dynamicAudio = resolveCloudVideoAudioParam(requestedAudio, capabilities, bareModel);
  const generateAudio = dynamicAudio.value;
  return {
    model: bareModel,
    prompt,
    ...(duration !== undefined ? { duration } : {}),
    ...(ratio !== undefined ? { ratio } : {}),
    ...(resolution !== undefined ? { resolution } : {}),
    ...(generateAudio !== undefined ? { generate_audio: generateAudio } : {}),
  };
}

function normalizeHandle(handle: unknown): string {
  return typeof handle === 'string' ? handle.trim().toLowerCase() : '';
}

function classifyMediaRole(
  targetKind: string,
  targetMode: string,
  sourceKind: string,
  rawHandle: unknown,
  assignedFirstFrame: boolean,
  imageEdgeCount: number,
): StepMediaRole | null {
  const handle = normalizeHandle(rawHandle);
  if (VIDEO_SOURCE_KINDS.has(sourceKind)) {
    return targetKind === 'video' ? 'video_ref' : null;
  }
  if (!IMAGE_SOURCE_KINDS.has(sourceKind)) return null;
  if (targetKind === 'image') return 'reference';
  if (targetKind !== 'video') return null;

  if (handle === 'first_frame' || handle === 'start_frame' || handle === 'firstframe' || handle === 'startframe' || handle === 'image') {
    return 'first_frame';
  }
  if (handle === 'last_frame' || handle === 'end_frame' || handle === 'lastframe' || handle === 'endframe') {
    return 'last_frame';
  }
  if (
    handle === 'ref_image'
    || handle === 'reference'
    || handle === 'reference_image'
    || handle === 'character'
    || handle === 'scene'
    || handle === 'prop'
    || handle === 'style'
  ) {
    return 'reference';
  }

  // Fallback for generic/unlabelled image -> video edges
  if (targetMode === 'reference-to-video' || targetMode === 'omni-reference') {
    return 'reference';
  }
  if (!assignedFirstFrame) return 'first_frame';
  if (targetMode === 'first-last-frame' && imageEdgeCount === 2) return 'last_frame';
  return 'reference';
}

function extractStaticAssetId(entry: unknown): string | null {
  if (typeof entry === 'string') {
    const trimmed = entry.trim().replace(/\\/g, '/');
    if (!trimmed || /^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) return null;
    if (trimmed.startsWith('/') || trimmed.includes('..') || trimmed.length > 256) return null;
    // Preserve relative paths (e.g. "assets/hero.png") stored in tv_project_assets, while
    // keeping bare generated UUIDs normalized when no directory prefix is present.
    if (trimmed.includes('/')) {
      return /^[A-Za-z0-9_./-]+$/.test(trimmed) ? trimmed : null;
    }
    const stripped = trimmed.replace(/\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a|aac|ogg)$/i, '');
    return /^[A-Za-z0-9_-]{4,128}$/.test(stripped) ? stripped : null;
  }
  if (entry && typeof entry === 'object') {
    const rec = entry as Record<string, unknown>;
    const candidate = rec.relativePath ?? rec.assetId ?? rec.id ?? rec.path;
    return extractStaticAssetId(candidate);
  }
  return null;
}

function extractStaticAssets(targetKind: string, data: Record<string, unknown>): StepStaticAsset[] {
  if (targetKind !== 'image' && targetKind !== 'video') return [];
  const out: StepStaticAsset[] = [];
  const seen = new Set<string>();
  const push = (assetId: string | null, role: StepMediaRole) => {
    if (!assetId) return;
    const key = `${role}:${assetId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ assetId, role });
  };
  if (Array.isArray(data.inputAssets)) {
    for (const item of data.inputAssets) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const kind = String(rec.kind ?? '').toLowerCase();
      const assetId = extractStaticAssetId(rec);
      if (!assetId) continue;
      if (kind === 'video' && targetKind === 'video') {
        push(assetId, 'video_ref');
        continue;
      }
      if (kind && kind !== 'image') continue;
      const rawRole = String(rec.role ?? '').trim().toLowerCase();
      const role: StepMediaRole = targetKind === 'image'
        ? 'reference'
        : rawRole === 'end_frame' || rawRole === 'last_frame'
          ? 'last_frame'
          : rawRole === 'reference'
            ? 'reference'
            : 'first_frame';
      push(assetId, role);
    }
  }
  if (Array.isArray(data.referenceImages)) {
    for (const item of data.referenceImages) {
      push(extractStaticAssetId(item), 'reference');
    }
  }
  return out;
}

function extractEditorSubtitles(data: Record<string, unknown>): StepSubtitleCue[] | undefined {
  const timeline = data.editorTimeline && typeof data.editorTimeline === 'object'
    ? (data.editorTimeline as Record<string, unknown>)
    : undefined;
  if (timeline && timeline.burnSubtitles === false) {
    return undefined;
  }
  const raw = Array.isArray(timeline?.subtitles)
    ? timeline.subtitles
    : Array.isArray(data.subtitles)
      ? data.subtitles
      : Array.isArray(data.cues)
        ? data.cues
        : [];
  const cues: StepSubtitleCue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const hasSeconds = typeof rec.startSec === 'number' || typeof rec.endSec === 'number';
    const start = hasSeconds
      ? Math.round(Number(rec.startSec) * 1000)
      : Math.round(Number(rec.start ?? rec.startMs));
    const end = hasSeconds
      ? Math.round(Number(rec.endSec) * 1000)
      : Math.round(Number(rec.end ?? rec.endMs));
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (Number.isInteger(start) && start >= 0 && Number.isInteger(end) && end > start && text) {
      cues.push({ start, end, text: text.slice(0, 4096) });
    }
  }
  return cues.length > 0 ? cues : undefined;
}

function sortEditorSources(sources: string[], nodes: Map<string, CanvasNode>): string[] {
  return [...sources].sort((a, b) => {
    const na = nodes.get(a);
    const nb = nodes.get(b);
    const da = (na?.data ?? {}) as Record<string, unknown>;
    const db = (nb?.data ?? {}) as Record<string, unknown>;
    const oa = Number(da.shotIndex ?? da.order ?? da.index ?? Number.NaN);
    const ob = Number(db.shotIndex ?? db.order ?? db.index ?? Number.NaN);
    if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) return oa - ob;
    const xa = Number(na?.position?.x ?? Number.NaN);
    const xb = Number(nb?.position?.x ?? Number.NaN);
    if (Number.isFinite(xa) && Number.isFinite(xb) && xa !== xb) return xa - xb;
    return 0;
  });
}

export function isRenderableEditorNode(
  graph: { nodes: CanvasNode[]; edges?: CanvasEdge[] },
  node: CanvasNode,
): boolean {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const rawKind = String(node.type ?? data.nodeType ?? '').trim().toLowerCase();
  if (rawKind !== 'editor') return false;
  const nodeMap = new Map(graph.nodes.map(n => [n.id, n]));
  for (const edge of graph.edges ?? []) {
    if (edge?.target !== node.id) continue;
    const src = nodeMap.get(edge.source);
    if (!src) continue;
    const srcKind = String(src.type ?? (src.data as Record<string, unknown>)?.nodeType ?? '').trim().toLowerCase();
    if (VIDEO_SOURCE_KINDS.has(srcKind)) return true;
  }
  return false;
}

function audioKind(mode: string, model: string) {
  if (mode === 'text-to-sfx' || mode === 'sfx' || /sfx|sound[-_]?effect/i.test(model)) return 'sfx';
  if (mode === 'text-to-music' || /music|suno|(?:^|[-_/])udio(?:[-_/]|$)/i.test(model)) return 'music';
  return 'tts';
}

export function isSpeechNode(node: CanvasNode): boolean {
  if (!node?.data) return false;
  const data = node.data as Record<string, unknown>;
  return String(node.type ?? data.nodeType).trim().toLowerCase() === 'audio'
    && audioKind(String(data.mode ?? '').trim().toLowerCase(), normalizeCloudMediaModel(String(data.model))) === 'tts';
}

function speechVoice(model: string, voiceId: unknown, catalog: readonly CloudCatalogModelEntry[]): string {
  const requested = typeof voiceId === 'string' ? voiceId.trim() : '';
  const entry = catalog.find(item => item.modality === 'audio' && item.id.replace(/^opendesign:/, '') === model);
  const voices = entry?.voices;
  const declaredDefault = entry?.defaultVoice?.trim() || undefined;
  if (voices?.length) return voices.includes(requested) ? requested : (declaredDefault ?? voices[0]);
  if (declaredDefault && (!requested || (/^elevenlabs[-/]/i.test(model) && /_bigtts$/i.test(requested)))) {
    return declaredDefault;
  }

  if (/^elevenlabs[-/]/i.test(model)) {
    // Rachel is the standard ElevenLabs fallback when AMR has no resolved voice list.
    return requested && !/_bigtts$/i.test(requested) ? requested : '21m00Tcm4TlvDq8ikWAM';
  }
  if (requested) return requested;
  if (/^(?:byteplus|doubao)[-/]/i.test(model)) return 'zh_female_vv_uranus_bigtts';
  throw new InvalidGraph('A supported speech voice is required for this model.');
}

// Freeze only provider inputs and dependency IDs. Never enqueue a cookie or arbitrary node metadata.
export function planSteps(
  graph: { nodes: CanvasNode[]; edges?: CanvasEdge[] },
  target?: string,
  catalog: readonly CloudCatalogModelEntry[] = [],
): Step[] {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges ?? [])) throw new InvalidGraph();
  const nodes = new Map<string, CanvasNode>();
  const incomingEdges = new Map<string, CanvasEdge[]>();
  for (const node of graph.nodes) {
    if (typeof node?.id !== 'string' || !node.id || nodes.has(node.id) || !node.data) throw new InvalidGraph();
    nodes.set(node.id, node);
    incomingEdges.set(node.id, []);
  }
  for (const edge of graph.edges ?? []) {
    if (!nodes.has(edge?.source) || !nodes.has(edge.target)) throw new InvalidGraph();
    incomingEdges.get(edge.target)!.push(edge);
  }

  const steps: Step[] = [];
  const visited = new Set<string>();
  const pending = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    const node = nodes.get(id);
    if (!node || pending.has(id)) throw new InvalidGraph();
    pending.add(id);
    const edges = incomingEdges.get(id)!;
    const uniqueSources = [...new Set(edges.map(e => e.source))];
    if (!target) uniqueSources.forEach(visit);
    pending.delete(id);
    visited.add(id);
    const data = node.data as Record<string, unknown>;
    const rawKind = String(node.type ?? data.nodeType ?? '').trim().toLowerCase();
    const isTextLike = rawKind === 'text' || rawKind === 'script';
    const hasModel = typeof data.model === 'string' && data.model.trim().length > 0;

    // First-class cloud editor stitch step (0-credit FFmpeg stitch via tv-worker-media, OPEND-8355).
    if (rawKind === 'editor') {
      const videoSources: string[] = [];
      const audioSources: string[] = [];
      const parents: string[] = [];
      for (const source of uniqueSources) {
        const input = nodes.get(source)!;
        const srcKind = String(input.type ?? (input.data as Record<string, unknown>)?.nodeType ?? '').trim().toLowerCase();
        if (VIDEO_SOURCE_KINDS.has(srcKind)) {
          videoSources.push(source);
        } else if (AUDIO_SOURCE_KINDS.has(srcKind)) {
          audioSources.push(source);
        }
        if (!target && steps.some(s => s.nodeId === source)) {
          parents.push(source);
        }
      }
      const orderedVideos = sortEditorSources(videoSources, nodes);
      const orderedAudio = sortEditorSources(audioSources, nodes);
      if (orderedVideos.length === 0) {
        // Disconnected editor placeholder in whole-canvas runs is skipped; explicit target requires video clips.
        if (target) throw new InvalidGraph();
        return;
      }
      const subtitles = extractEditorSubtitles(data);
      const editorInputs: StepEditorInputs = {
        videoNodeIds: orderedVideos,
        audioNodeIds: orderedAudio,
        ...(subtitles ? { subtitles } : {}),
      };
      const body = JSON.stringify({
        kind: 'editor-stitch',
        videoNodeIds: orderedVideos,
        audioNodeIds: orderedAudio,
        ...(subtitles ? { subtitles } : {}),
      });
      steps.push({ nodeId: id, parents, body, modality: 'editor', editorInputs });
      return;
    }

    // Unpriced text/script/director/stage3d nodes in a whole-canvas batch act as prompt/structure sources only.
    if (!target && !hasModel && (isTextLike || rawKind === 'director' || rawKind === 'stage3d')) {
      return;
    }
    if (isTextLike && !target && !uniqueSources.length && !hasModel) return;
    if (!['video', 'image', 'audio', 'text', 'script'].includes(rawKind)) {
      throw new InvalidGraph();
    }
    if (!isTextLike && !hasModel) throw new InvalidGraph();

    const parents: string[] = [];
    const prompts: string[] = [];
    const ownPrompt =
      rawKind === 'audio' && typeof data.dialogueText === 'string' && data.dialogueText.trim().length > 0
        ? data.dialogueText
        : typeof data.prompt === 'string' && data.prompt.trim().length > 0
          ? data.prompt
          : rawKind === 'audio' && typeof data.text === 'string' && data.text.trim().length > 0
            ? data.text
            : typeof data.prompt === 'string'
              ? data.prompt
              : '';
    const hasOwnPrompt = ownPrompt.trim().length > 0;
    const mode = String(data.mode ?? '').trim().toLowerCase();

    const imageSourceEdges = edges.filter(e => {
      const src = nodes.get(e.source)!;
      const srcKind = String(src.type ?? (src.data as Record<string, unknown>)?.nodeType ?? '').trim().toLowerCase();
      return IMAGE_SOURCE_KINDS.has(srcKind);
    });

    const mediaInputs: StepMediaInput[] = [];
    const seenMediaKeys = new Set<string>();
    const seenPromptSources = new Set<string>();
    const promptSourceRefs: StepPromptSourceRef[] = [];
    let hasExecutableTextSource = false;
    let assignedFirstFrame = false;

    for (const edge of edges) {
      const source = edge.source;
      const input = nodes.get(source)!;
      const srcData = input.data as Record<string, unknown>;
      const srcKind = String(input.type ?? srcData.nodeType ?? '').trim().toLowerCase();
      const handle = normalizeHandle(edge.targetHandle);

      if (srcKind === 'text' || srcKind === 'script') {
        if (!seenPromptSources.has(source)) {
          seenPromptSources.add(source);
          // Prevent full-script text from polluting audio TTS dialogue/BGM cues when the audio node
          // already specifies its own prompt (OPEND-8354), unless explicitly wired to a prompt/text handle.
          const skipFullScriptForAudio =
            rawKind === 'audio'
            && srcKind === 'script'
            && hasOwnPrompt
            && handle !== 'prompt'
            && handle !== 'text';
          if (!skipFullScriptForAudio) {
            const fallbackText = String(srcData.outputText ?? srcData.prompt ?? '');
            prompts.push(fallbackText);
            promptSourceRefs.push({ sourceNodeId: source, fallbackText });
            if (typeof srcData.model === 'string' && srcData.model.trim().length > 0) {
              hasExecutableTextSource = true;
            }
          }
        }
        if (!target && steps.some(s => s.nodeId === source) && !parents.includes(source)) {
          parents.push(source);
        }
        continue;
      }

      const role = classifyMediaRole(rawKind, mode, srcKind, edge.targetHandle, assignedFirstFrame, imageSourceEdges.length);
      if (role) {
        if (role === 'first_frame') assignedFirstFrame = true;
        const dedupeKey = `${source}:${role}`;
        if (!seenMediaKeys.has(dedupeKey)) {
          seenMediaKeys.add(dedupeKey);
          mediaInputs.push({
            sourceNodeId: source,
            role,
            ...(handle ? { targetHandle: handle } : {}),
          });
        }
      }
      if (!target && steps.some(s => s.nodeId === source) && !parents.includes(source)) {
        parents.push(source);
      }
    }

    prompts.push(ownPrompt);
    if (
      prompts.some(value => typeof value !== 'string')
      || (data.durationSec !== undefined && (typeof data.durationSec !== 'number' || !Number.isFinite(data.durationSec)))
      || (data.duration !== undefined && (typeof data.duration !== 'number' || !Number.isFinite(data.duration)))
      || (data.aspectRatio !== undefined && typeof data.aspectRatio !== 'string')
      || (data.resolution !== undefined && typeof data.resolution !== 'string')
      || (data.generateAudio !== undefined && typeof data.generateAudio !== 'boolean')
      || (data.batchCount !== undefined && (typeof data.batchCount !== 'number' || !Number.isInteger(data.batchCount) || data.batchCount < 1 || data.batchCount > TV_MAX_BATCH_COUNT))
    ) {
      throw new InvalidGraph();
    }
    const batchCount = typeof data.batchCount === 'number' && data.batchCount > 1 ? data.batchCount : undefined;
    const batchMeta = batchCount ? { batchCount } : {};

    const joinedPrompt = prompts.filter(Boolean).join('\n');
    const legacyMapped = hasModel ? resolveKnownLegacyTemplateModelSlug(String(data.model), catalog) : undefined;
    const bareModel = hasModel
      ? (legacyMapped ?? normalizeCloudMediaModel(String(data.model)))
      : 'gemini-3.8-flash';
    const staticAssets = extractStaticAssets(rawKind, data);
    const mediaMeta = {
      ...(mediaInputs.length > 0 ? { mediaInputs } : {}),
      ...(staticAssets.length > 0 ? { staticAssets } : {}),
    };

    const promptSourcesFor = (targetField: StepPromptSources['targetField']): { promptSources?: StepPromptSources } =>
      hasExecutableTextSource && promptSourceRefs.length > 0
        ? { promptSources: { sources: promptSourceRefs, ownPrompt, targetField } }
        : {};

    if (rawKind === 'image') {
      const requestedAspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio.trim() ? data.aspectRatio.trim() : undefined;
      const requestedResolution = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : undefined;
      const catalogEntry = findCatalogModel(catalog, bareModel, 'image');
      const hasInputImage = mediaInputs.length > 0 || staticAssets.length > 0;
      const output = resolveCloudImageOutput(requestedAspectRatio, requestedResolution, catalogEntry?.capabilities, hasInputImage);
      const body = JSON.stringify({
        model: bareModel,
        prompt: joinedPrompt,
        output,
      });
      steps.push({ nodeId: id, parents, body, modality: 'image', ...batchMeta, ...mediaMeta, ...promptSourcesFor('prompt') });
      return;
    }

    if (rawKind === 'audio') {
      const kind = audioKind(mode, bareModel);
      const body = kind === 'sfx'
        ? JSON.stringify({
            model: bareModel,
            parameters: {
              text: joinedPrompt,
              ...(typeof data.durationSec === 'number' && data.durationSec > 0
                ? { duration_seconds: data.durationSec }
                : {}),
            },
          })
        : kind === 'music'
          ? JSON.stringify({ model: bareModel, parameters: { prompt: joinedPrompt } })
          : JSON.stringify({
              model: bareModel,
              voice: speechVoice(bareModel, data.voiceId ?? data.voice, catalog),
              parameters: { text: joinedPrompt },
            });
      steps.push({
        nodeId: id,
        parents,
        body,
        modality: 'audio',
        ...batchMeta,
        ...promptSourcesFor(kind === 'music' ? 'audio_prompt' : 'audio_text'),
      });
      return;
    }

    if (isTextLike) {
      const body = JSON.stringify({
        model: bareModel,
        messages: [{ role: 'user', content: joinedPrompt }],
      });
      steps.push({ nodeId: id, parents, body, modality: 'text', ...promptSourcesFor('chat_user') });
      return;
    }

    const videoCatalogEntry = findCatalogModel(catalog, bareModel, 'video');
    const maxInputImages = videoCatalogEntry?.capabilities?.maxInputImages;
    const rawImageRefs = [
      ...mediaInputs
        .filter(item => item.role !== 'video_ref')
        .map(item => ({ kind: 'dynamic' as const, item, role: item.role as 'first_frame' | 'last_frame' | 'reference', key: `node:${item.sourceNodeId}` })),
      ...staticAssets
        .filter(item => item.role !== 'video_ref')
        .map(item => ({ kind: 'static' as const, item, role: item.role as 'first_frame' | 'last_frame' | 'reference', key: `asset:${item.assetId}` })),
    ];
    const rawVideoRefs = [
      ...mediaInputs.filter(item => item.role === 'video_ref').map(item => ({ kind: 'dynamic' as const, item })),
      ...staticAssets.filter(item => item.role === 'video_ref').map(item => ({ kind: 'static' as const, item })),
    ];
    const reconciled = reconcileCloudVideoMediaInputs(rawImageRefs, rawVideoRefs, {
      mode,
      maxInputImages,
    });
    const finalMediaInputs: StepMediaInput[] = [
      ...reconciled.images
        .filter(r => r.kind === 'dynamic')
        .map(r => ({ ...r.item, role: r.role })),
      ...reconciled.videos
        .filter(r => r.kind === 'dynamic')
        .map(r => r.item),
    ];
    const finalStaticAssets: StepStaticAsset[] = [
      ...reconciled.images
        .filter(r => r.kind === 'static')
        .map(r => ({ ...r.item, role: r.role })),
      ...reconciled.videos
        .filter(r => r.kind === 'static')
        .map(r => r.item),
    ];
    const finalMediaMeta = {
      ...(finalMediaInputs.length > 0 ? { mediaInputs: finalMediaInputs } : {}),
      ...(finalStaticAssets.length > 0 ? { staticAssets: finalStaticAssets } : {}),
    };
    const body = JSON.stringify(
      buildCloudVideoBody(bareModel, joinedPrompt, data, reconciled.hasFrameInput, videoCatalogEntry?.capabilities),
    );
    steps.push({
      nodeId: id,
      parents,
      body,
      modality: 'video',
      ...(mode ? { mode } : {}),
      ...(maxInputImages !== undefined ? { maxInputImages } : {}),
      ...batchMeta,
      ...finalMediaMeta,
      ...promptSourcesFor('prompt'),
    });
  }
  if (target) visit(target);
  else for (const id of nodes.keys()) visit(id);
  if (!steps.length) throw new InvalidGraph();
  return steps;
}
