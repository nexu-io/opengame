import type { Pool, PoolClient } from 'pg';
import type { CanvasNode, CanvasEdge } from '../../../../../../packages/opentv-shared/types.ts';
import { digest, type AmrMediaModality } from '../../auth/amr.ts';
import { normalizeCloudMediaModel } from '../../pilot/media.ts';

export type StepModality = AmrMediaModality | 'editor';
export type StepInputRole = 'reference' | 'first_frame' | 'last_frame';

export interface StepInputRef {
  sourceNodeId: string;
  role: StepInputRole;
}

export interface EditorSubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface EditorStepInputs {
  videoNodeIds: string[];
  audioNodeIds: string[];
  bgmNodeIds?: string[];
  subtitles?: EditorSubtitleCue[];
}

export interface Step {
  nodeId: string;
  parents: string[];
  body: string;
  modality?: StepModality;
  imageRefs?: StepInputRef[];
  directInputAssetIds?: string[];
  editorInputs?: EditorStepInputs;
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

function edgeSignalText(edge: CanvasEdge): string {
  const edgeRec = edge as unknown as Record<string, unknown>;
  const edgeData = (edgeRec.data && typeof edgeRec.data === 'object' ? edgeRec.data : {}) as Record<string, unknown>;
  return [
    edgeRec.targetHandle,
    edgeRec.sourceHandle,
    edgeData.kind,
    edgeData.role,
    edgeData.port,
    edgeRec.label,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();
}

function classifyImageEdgeRole(
  edge: CanvasEdge,
  sourceNode: CanvasNode,
  targetKind: string,
  targetData: Record<string, unknown>,
  alreadyHasFirstFrame: boolean,
): StepInputRole {
  if (targetKind === 'image') return 'reference';
  const sig = edgeSignalText(edge);
  if (/\b(end_?frame|last_?frame|tail_?frame|endframe|lastframe)\b/.test(sig)) {
    return 'last_frame';
  }
  if (/\b(first_?frame|start_?frame|firstframe|startframe|keyframe|in_?frame|in_?image)\b/.test(sig)) {
    return 'first_frame';
  }
  if (/\b(ref_?image|reference|in_?ref|char|character|scene|prop|style|subject|turnaround)\b/.test(sig)) {
    return 'reference';
  }
  const srcData = (sourceNode.data ?? {}) as Record<string, unknown>;
  const srcRole = typeof srcData.role === 'string' ? srcData.role.trim().toLowerCase() : '';
  if (['character', 'scene', 'prop', 'style', 'reference', 'turnaround'].includes(srcRole)) {
    return 'reference';
  }
  if (!alreadyHasFirstFrame) return 'first_frame';
  const targetMode = String(targetData.mode ?? '').trim().toLowerCase();
  if (targetMode.includes('last') || targetMode.includes('flf') || targetMode.includes('first-last')) {
    return 'last_frame';
  }
  return 'reference';
}

function extractDirectImageAssetIds(data: Record<string, unknown>): string[] {
  const raw = data.inputAssets;
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const kind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : '';
    if (kind && kind !== 'image') continue;
    const candidate =
      (typeof rec.relativePath === 'string' && rec.relativePath.trim())
      || (typeof rec.id === 'string' && rec.id.trim())
      || (typeof rec.assetId === 'string' && rec.assetId.trim())
      || '';
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      ids.push(candidate);
    }
  }
  return ids;
}

function isBgmOrMusicAudioNode(node: CanvasNode): boolean {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const mode = String(data.mode ?? '').trim().toLowerCase();
  const trackKind = String(data.audioTrackKind ?? data.role ?? '').trim().toLowerCase();
  const model = String(data.model ?? '').trim().toLowerCase();
  const label = String(data.label ?? '').trim().toLowerCase();
  return (
    mode === 'text-to-music'
    || trackKind === 'bgm'
    || trackKind === 'music'
    || /music/i.test(model)
    || /\bbgm\b|配乐|背景音乐/.test(label)
  );
}

function extractEditorSubtitles(data: Record<string, unknown>): EditorSubtitleCue[] | undefined {
  const raw = data.subtitles ?? data.captions;
  if (!Array.isArray(raw)) return undefined;
  const cues: EditorSubtitleCue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const start = Number(rec.start ?? rec.startMs);
    const end = Number(rec.end ?? rec.endMs);
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && text) {
      cues.push({ start: Math.round(start), end: Math.round(end), text: text.slice(0, 4096) });
    }
  }
  return cues.length ? cues : undefined;
}

function sortEditorSources(ids: string[], nodes: Map<string, CanvasNode>, indexMap: Map<string, number>): string[] {
  return [...ids].sort((a, b) => {
    const na = nodes.get(a);
    const nb = nodes.get(b);
    const da = (na?.data ?? {}) as Record<string, unknown>;
    const db = (nb?.data ?? {}) as Record<string, unknown>;
    const oa = Number(da.shotIndex ?? da.order ?? da.clipIndex);
    const ob = Number(db.shotIndex ?? db.order ?? db.clipIndex);
    if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) return oa - ob;
    const ya = na?.position?.y;
    const yb = nb?.position?.y;
    if (typeof ya === 'number' && typeof yb === 'number' && Math.abs(ya - yb) > 20) return ya - yb;
    const xa = na?.position?.x;
    const xb = nb?.position?.x;
    if (typeof xa === 'number' && typeof xb === 'number' && xa !== xb) return xa - xb;
    return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
  });
}

// Freeze only provider inputs and dependency IDs. Never enqueue a cookie or arbitrary node metadata.
export function planSteps(graph: { nodes: CanvasNode[]; edges?: CanvasEdge[] }, target?: string): Step[] {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges ?? [])) throw new InvalidGraph();
  const nodes = new Map<string, CanvasNode>();
  const indexMap = new Map<string, number>();
  const inputs = new Map<string, Set<string>>();
  const incomingEdges = new Map<string, CanvasEdge[]>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i];
    if (typeof node?.id !== 'string' || !node.id || nodes.has(node.id) || !node.data) throw new InvalidGraph();
    nodes.set(node.id, node);
    indexMap.set(node.id, i);
    inputs.set(node.id, new Set());
    incomingEdges.set(node.id, []);
  }
  for (const edge of graph.edges ?? []) {
    if (!nodes.has(edge?.source) || !nodes.has(edge.target)) throw new InvalidGraph();
    inputs.get(edge.target)!.add(edge.source);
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
    const sources = [...inputs.get(id)!];
    if (!target) sources.forEach(visit);
    pending.delete(id);
    visited.add(id);
    const data = node.data as Record<string, unknown>;
    const rawKind = String(node.type ?? data.nodeType ?? '').trim().toLowerCase();
    const isTextLike = rawKind === 'text' || rawKind === 'script';
    const hasModel = typeof data.model === 'string' && data.model.trim().length > 0;

    // Cloud editor node: stitches upstream video & audio into a final playable MP4 via tv-worker-media.
    if (rawKind === 'editor') {
      const videoSourceIds: string[] = [];
      const audioSourceIds: string[] = [];
      const bgmSourceIds: string[] = [];
      const editorParents: string[] = [];
      for (const source of sources) {
        const input = nodes.get(source)!;
        const srcData = input.data as Record<string, unknown>;
        const srcKind = String(input.type ?? srcData.nodeType ?? '').trim().toLowerCase();
        if (srcKind === 'video') {
          videoSourceIds.push(source);
        } else if (srcKind === 'audio') {
          if (isBgmOrMusicAudioNode(input)) bgmSourceIds.push(source);
          else audioSourceIds.push(source);
        }
        if (!target && steps.some(s => s.nodeId === source)) {
          editorParents.push(source);
        }
      }
      const orderedVideos = sortEditorSources(videoSourceIds, nodes, indexMap);
      const orderedAudios = sortEditorSources(audioSourceIds, nodes, indexMap);
      const orderedBgms = sortEditorSources(bgmSourceIds, nodes, indexMap);
      // Skip unwired draft editor nodes in whole-canvas mode.
      if (!orderedVideos.length) {
        if (!target) return;
        throw new InvalidGraph();
      }
      const subtitles = extractEditorSubtitles(data);
      const aspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio.trim() ? data.aspectRatio.trim() : undefined;
      const resolution = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : undefined;
      const body = JSON.stringify({
        kind: 'editor_stitch',
        videoNodeIds: orderedVideos,
        audioNodeIds: orderedAudios,
        ...(orderedBgms.length ? { bgmNodeIds: orderedBgms } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
      });
      steps.push({
        nodeId: id,
        parents: editorParents,
        body,
        modality: 'editor',
        editorInputs: {
          videoNodeIds: orderedVideos,
          audioNodeIds: orderedAudios,
          ...(orderedBgms.length ? { bgmNodeIds: orderedBgms } : {}),
          ...(subtitles ? { subtitles } : {}),
        },
      });
      return;
    }

    // Unpriced text/script/director/stage3d nodes in a whole-canvas batch act as prompt/structure sources only.
    if (!target && !hasModel && (isTextLike || rawKind === 'director' || rawKind === 'stage3d')) {
      return;
    }
    if (isTextLike && !target && !sources.length && !hasModel) return;
    if (!['video', 'image', 'audio', 'text', 'script'].includes(rawKind)) {
      throw new InvalidGraph();
    }
    if (!isTextLike && !hasModel) throw new InvalidGraph();

    const parents: string[] = [];
    const upstreamTextPrompts: string[] = [];
    for (const source of sources) {
      const input = nodes.get(source)!;
      const srcData = input.data as Record<string, unknown>;
      const srcKind = String(input.type ?? srcData.nodeType ?? '').trim().toLowerCase();
      if (srcKind === 'text' || srcKind === 'script') {
        const textVal = String(srcData.outputText ?? srcData.prompt ?? '').trim();
        if (textVal) upstreamTextPrompts.push(textVal);
      } else if (!target && steps.some(s => s.nodeId === source)) {
        parents.push(source);
      }
    }

    // Collect upstream image references with semantic roles (first_frame / last_frame / reference).
    // Collected in BOTH whole-canvas and single-node rerun modes so single-node reruns keep upstream refs!
    const imageRefs: StepInputRef[] = [];
    if (rawKind === 'image' || rawKind === 'video') {
      const seenRefKeys = new Set<string>();
      let hasFirstFrame = false;
      for (const edge of incomingEdges.get(id) ?? []) {
        const input = nodes.get(edge.source);
        if (!input) continue;
        const srcData = input.data as Record<string, unknown>;
        const srcKind = String(input.type ?? srcData.nodeType ?? '').trim().toLowerCase();
        if (srcKind !== 'image') continue;
        const role = classifyImageEdgeRole(edge, input, rawKind, data, hasFirstFrame);
        if (role === 'first_frame') hasFirstFrame = true;
        const dedupKey = `${edge.source}:${role}`;
        if (!seenRefKeys.has(dedupKey)) {
          seenRefKeys.add(dedupKey);
          imageRefs.push({ sourceNodeId: edge.source, role });
        }
      }
      // Sort video refs deterministically: first_frame -> last_frame -> reference.
      if (rawKind === 'video' && imageRefs.length > 1) {
        const rank: Record<StepInputRole, number> = { first_frame: 0, last_frame: 1, reference: 2 };
        imageRefs.sort((a, b) => rank[a.role] - rank[b.role]);
      }
    }
    const directInputAssetIds = rawKind === 'image' || rawKind === 'video' ? extractDirectImageAssetIds(data) : [];

    // Audio nodes carry their own voiceover dialogueText / prompt / text.
    // Never prepend an upstream script/text synopsis into an audio node that already has its own script!
    const ownPrompt = rawKind === 'audio'
      ? (typeof data.dialogueText === 'string' && data.dialogueText.trim()
          ? data.dialogueText.trim()
          : typeof data.prompt === 'string' && data.prompt.trim()
            ? data.prompt.trim()
            : typeof data.text === 'string' && data.text.trim()
              ? data.text.trim()
              : '')
      : (typeof data.prompt === 'string' ? data.prompt : '');

    const prompts = rawKind === 'audio'
      ? (ownPrompt ? [ownPrompt] : upstreamTextPrompts)
      : [...upstreamTextPrompts, ownPrompt];

    if (
      prompts.some(value => typeof value !== 'string')
      || (data.durationSec !== undefined && (typeof data.durationSec !== 'number' || !Number.isFinite(data.durationSec)))
      || (data.aspectRatio !== undefined && typeof data.aspectRatio !== 'string')
      || (data.resolution !== undefined && typeof data.resolution !== 'string')
      || (data.generateAudio !== undefined && typeof data.generateAudio !== 'boolean')
    ) {
      throw new InvalidGraph();
    }

    const joinedPrompt = prompts.filter(Boolean).join('\n');
    const bareModel = hasModel ? normalizeCloudMediaModel(String(data.model)) : 'google/gemini-3.8-flash';

    if (rawKind === 'image') {
      const aspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio.trim() ? data.aspectRatio.trim() : '9:16';
      const resolution = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : '1K';
      const body = JSON.stringify({
        model: bareModel,
        prompt: joinedPrompt,
        output: { aspect_ratio: aspectRatio, resolution },
      });
      steps.push({
        nodeId: id,
        parents,
        body,
        modality: 'image',
        ...(imageRefs.length ? { imageRefs } : {}),
        ...(directInputAssetIds.length ? { directInputAssetIds } : {}),
      });
      return;
    }

    if (rawKind === 'audio') {
      const mode = String(data.mode ?? '').trim().toLowerCase();
      const isSfx = mode === 'text-to-sfx' || mode === 'sound-effects' || /sfx|sound[-_]?effects/i.test(bareModel);
      const isMusic = !isSfx && (mode === 'text-to-music' || /music/i.test(bareModel));
      const voice = typeof data.voiceId === 'string' && data.voiceId.trim() ? data.voiceId.trim() : 'zh_female_vv_uranus_bigtts';
      const body = isSfx
        ? JSON.stringify({
            model: bareModel,
            parameters: {
              text: joinedPrompt,
              ...(typeof data.durationSec === 'number' ? { duration_seconds: data.durationSec } : {}),
            },
          })
        : isMusic
          ? JSON.stringify({
              model: bareModel,
              parameters: {
                prompt: joinedPrompt,
                ...(typeof data.durationSec === 'number' ? { duration: data.durationSec } : {}),
              },
            })
          : JSON.stringify({ model: bareModel, voice, parameters: { text: joinedPrompt } });
      steps.push({ nodeId: id, parents, body, modality: 'audio' });
      return;
    }

    if (isTextLike) {
      const body = JSON.stringify({
        model: bareModel,
        messages: [{ role: 'user', content: joinedPrompt }],
      });
      steps.push({ nodeId: id, parents, body, modality: 'text' });
      return;
    }

    const rawRes = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : undefined;
    const resolution = bareModel === 'minimax-h3' && (!rawRes || rawRes.toLowerCase() === '720p')
      ? '768p'
      : rawRes;
    const body = JSON.stringify({
      model: bareModel,
      prompt: joinedPrompt,
      duration: data.durationSec,
      ratio: data.aspectRatio,
      resolution,
      generate_audio: data.generateAudio,
    });
    steps.push({
      nodeId: id,
      parents,
      body,
      modality: 'video',
      ...(imageRefs.length ? { imageRefs } : {}),
      ...(directInputAssetIds.length ? { directInputAssetIds } : {}),
    });
  }
  if (target) visit(target);
  else for (const id of nodes.keys()) visit(id);
  if (!steps.length) throw new InvalidGraph();
  return steps;
}
