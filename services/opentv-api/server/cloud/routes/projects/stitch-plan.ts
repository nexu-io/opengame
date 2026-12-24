import type {
  StitchAudioReverb,
  StitchAudioRole,
  StitchFilterPreset,
  StitchPackagingOptions,
  StitchTransitionKind,
} from '../../workers/media/ffmpeg.ts';
import type { Cue, SubtitleStylePreset } from '../../workers/media/captions.ts';
import { normalizeGeneratedAssetId } from '../assets/media.ts';

export interface StitchPlanNodeLike {
  id: string;
  type?: string;
  position?: { x?: number; y?: number };
  data?: Record<string, unknown>;
}

export interface StitchPlanEdgeLike {
  source?: string;
  target?: string;
}

export interface StitchPlanClipConfig {
  assetId: string;
  trimStartSec?: number;
  trimEndSec?: number;
  durationSec?: number;
  speed?: number;
  transitionIn?: StitchTransitionKind;
  transitionDurationSec?: number;
  keepAudio?: boolean;
  filterPreset?: StitchFilterPreset;
}

export interface StitchPlanAudioTrack {
  assetId: string;
  startSec?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  durationSec?: number;
  volume?: number;
  role?: StitchAudioRole;
  fadeInSec?: number;
  fadeOutSec?: number;
  reverb?: StitchAudioReverb;
}

export interface ResolvedStitchPlan {
  clips: string[];
  clipConfigs: StitchPlanClipConfig[];
  audio: string[];
  audioTracks: StitchPlanAudioTrack[];
  subtitles: Cue[];
  packaging: StitchPackagingOptions;
}

const VALID_TRANSITIONS = new Set<StitchTransitionKind>([
  'none', 'cut', 'fade', 'dissolve', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft',
]);

const VALID_FILTERS = new Set<StitchFilterPreset>(['none', 'cinema', 'noir', 'warm', 'cool', 'vivid']);
const VALID_SUBTITLE_PRESETS = new Set<SubtitleStylePreset>(['default', 'guofeng', 'cinematic', 'bold']);
const VALID_REVERBS = new Set<StitchAudioReverb>(['none', 'underwater', 'cave']);

export function extractStitchAssetIdFromRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  // Preserve template placeholder paths like `remote/v-xxx.mp4` stored verbatim in tv_project_assets.asset_id.
  const stripped = withoutQuery.replace(/^\/+/, '').replace(/^assets\//, '');
  if (stripped.startsWith('remote/') && !stripped.includes('..')) {
    return stripped;
  }
  const leaf = withoutQuery.split('/').pop() ?? withoutQuery;
  const normalized = normalizeGeneratedAssetId(leaf);
  return normalized || null;
}

export function resolveStitchNodeAssetIds(node: StitchPlanNodeLike | undefined): string[] {
  if (!node) return [];
  const data = node.data && typeof node.data === 'object' ? node.data : {};
  const list = Array.isArray(data.outputAssets) && data.outputAssets.length > 0
    ? data.outputAssets
    : Array.isArray(data.inputAssets)
      ? data.inputAssets
      : [];
  const ids: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const candidate =
      (typeof rec.relativePath === 'string' && rec.relativePath)
      || (typeof rec.id === 'string' && rec.id)
      || '';
    const extracted = extractStitchAssetIdFromRef(candidate);
    if (extracted) ids.push(extracted);
  }
  return ids;
}

export function inferAudioRoleFromTrack(track: string): StitchAudioRole {
  const lower = track.trim().toLowerCase();
  if (lower === 'audio-vo' || lower === 'voiceover' || lower === 'vo' || lower === 'tts' || lower === 'dialogue') return 'vo';
  if (lower === 'audio-bgm' || lower === 'bgm' || lower === 'music') return 'bgm';
  if (lower === 'audio-sfx' || lower === 'sfx') return 'sfx';
  return 'audio';
}

export function inferAudioRoleFromNode(node: StitchPlanNodeLike | undefined): StitchAudioRole {
  const data = node?.data && typeof node.data === 'object' ? node.data : {};
  const mode = String(data.mode ?? '').trim().toLowerCase();
  const model = String(data.model ?? '').trim().toLowerCase();
  const label = String(data.label ?? '').trim().toLowerCase();
  if (mode === 'text-to-sfx' || mode === 'sfx' || /sfx|sound[-_]?effect/i.test(model)) return 'sfx';
  if (mode === 'text-to-music' || /music|suno|(?:^|[-_/])udio(?:[-_/]|$)/i.test(model) || /\bbgm\b|配乐|背景音乐/.test(label)) {
    return 'bgm';
  }
  return 'vo';
}

function finiteNum(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function parseSrtTimestamp(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

export function parseSrtToCues(srt: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = srt.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const tsIdx = lines.findIndex(l => l.includes('-->'));
    if (tsIdx < 0) continue;
    const [rawStart, rawEnd] = lines[tsIdx].split('-->').map(s => s.trim().split(/\s+/)[0] ?? '');
    const startSec = parseSrtTimestamp(rawStart);
    const endSec = parseSrtTimestamp(rawEnd);
    const text = lines.slice(tsIdx + 1).join('\n').trim();
    if (startSec !== null && endSec !== null && endSec > startSec && text) {
      cues.push({ start: Math.max(0, Math.round(startSec * 1000)), end: Math.round(endSec * 1000), text });
    }
  }
  return cues;
}

export function normalizeSubtitleCues(raw: unknown): Cue[] {
  if (!Array.isArray(raw)) return [];
  const out: Cue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!text) continue;
    const hasSec = typeof rec.startSec === 'number' || typeof rec.endSec === 'number';
    const startMs = hasSec ? Math.round(Number(rec.startSec) * 1000) : Math.round(Number(rec.start ?? rec.startMs));
    const endMs = hasSec ? Math.round(Number(rec.endSec) * 1000) : Math.round(Number(rec.end ?? rec.endMs));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    const rawStyle = typeof rec.style === 'string' ? rec.style.trim().toLowerCase() : '';
    out.push({
      start: Math.max(0, startMs),
      end: endMs,
      text: text.slice(0, 4096),
      ...(typeof rec.speaker === 'string' && rec.speaker.trim() ? { speaker: rec.speaker.trim().slice(0, 64) } : {}),
      ...(typeof rec.color === 'string' && rec.color.trim() ? { color: rec.color.trim().slice(0, 16) } : {}),
      ...(typeof rec.tag === 'string' && rec.tag.trim() ? { tag: rec.tag.trim().slice(0, 64) } : {}),
      ...(VALID_SUBTITLE_PRESETS.has(rawStyle as SubtitleStylePreset) ? { style: rawStyle as SubtitleStylePreset } : {}),
    });
  }
  return out;
}

export function normalizePackaging(raw: unknown, fallback: Record<string, unknown> = {}): StitchPackagingOptions {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: StitchPackagingOptions = {};
  const fps = finiteNum(src.fps ?? fallback.fps);
  if (fps !== undefined && fps >= 1 && fps <= 120) out.fps = fps;
  const keepClipAudio = typeof src.keepClipAudio === 'boolean'
    ? src.keepClipAudio
    : typeof fallback.keepClipAudio === 'boolean'
      ? fallback.keepClipAudio
      : undefined;
  if (keepClipAudio !== undefined) out.keepClipAudio = keepClipAudio;
  if (typeof src.duckBgm === 'boolean') out.duckBgm = src.duckBgm;
  const targetLufs = finiteNum(src.targetLufs);
  if (targetLufs !== undefined && targetLufs >= -24 && targetLufs <= -8) out.targetLufs = targetLufs;
  if (typeof src.vignette === 'boolean') out.vignette = src.vignette;

  const rawSubPreset = String(src.subtitlePreset ?? fallback.defaultSubtitleStyle ?? '').trim().toLowerCase();
  if (VALID_SUBTITLE_PRESETS.has(rawSubPreset as SubtitleStylePreset)) {
    out.subtitlePreset = rawSubPreset as SubtitleStylePreset;
  }

  if (src.speakerStyles && typeof src.speakerStyles === 'object' && !Array.isArray(src.speakerStyles)) {
    const styles: Record<string, { color?: string; tag?: string }> = {};
    for (const [k, v] of Object.entries(src.speakerStyles as Record<string, unknown>)) {
      if (!k.trim() || !v || typeof v !== 'object') continue;
      const entry = v as Record<string, unknown>;
      styles[k.trim().slice(0, 64)] = {
        ...(typeof entry.color === 'string' && entry.color.trim() ? { color: entry.color.trim().slice(0, 16) } : {}),
        ...(typeof entry.tag === 'string' && entry.tag.trim() ? { tag: entry.tag.trim().slice(0, 64) } : {}),
      };
    }
    if (Object.keys(styles).length > 0) out.speakerStyles = styles;
  }

  if (src.titleCard && typeof src.titleCard === 'object' && !Array.isArray(src.titleCard)) {
    const tc = src.titleCard as Record<string, unknown>;
    if (typeof tc.title === 'string' && tc.title.trim()) {
      out.titleCard = {
        title: tc.title.trim().slice(0, 240),
        ...(typeof tc.subtitle === 'string' && tc.subtitle.trim() ? { subtitle: tc.subtitle.trim().slice(0, 240) } : {}),
        ...(typeof tc.episode === 'string' && tc.episode.trim() ? { episode: tc.episode.trim().slice(0, 80) } : {}),
        ...(finiteNum(tc.startSec) !== undefined && finiteNum(tc.startSec)! >= 0 ? { startSec: finiteNum(tc.startSec) } : {}),
        ...(finiteNum(tc.durationSec) !== undefined && finiteNum(tc.durationSec)! > 0 ? { durationSec: finiteNum(tc.durationSec) } : {}),
        style: tc.style === 'guofeng' ? 'guofeng' : 'modern',
      };
    }
  }

  if (src.endingCard && typeof src.endingCard === 'object' && !Array.isArray(src.endingCard)) {
    const ec = src.endingCard as Record<string, unknown>;
    const text = typeof ec.text === 'string' && ec.text.trim()
      ? ec.text.trim()
      : typeof ec.title === 'string' && ec.title.trim()
        ? ec.title.trim()
        : '';
    if (text) {
      out.endingCard = {
        text: text.slice(0, 240),
        ...(typeof ec.subtitle === 'string' && ec.subtitle.trim() ? { subtitle: ec.subtitle.trim().slice(0, 240) } : {}),
        ...(finiteNum(ec.durationSec) !== undefined && finiteNum(ec.durationSec)! > 0 ? { durationSec: finiteNum(ec.durationSec) } : {}),
        style: ec.style === 'guofeng' ? 'guofeng' : 'modern',
      };
    }
  }

  return out;
}

/**
 * Shared SSOT builder converting an editor timeline / manual paths / upstream canvas DAG
 * into a structured `MediaJob` stitch plan (`clipConfigs`, `audioTracks`, `subtitles`, `packaging`).
 */
export function buildResolvedStitchPlan(input: {
  nodes: readonly StitchPlanNodeLike[];
  edges: readonly StitchPlanEdgeLike[];
  nodePositions?: Record<string, { x?: number; y?: number }>;
  nodeId?: string;
  timeline?: Record<string, unknown>;
  clipPaths?: readonly string[];
  audioPaths?: readonly string[];
  subtitles?: unknown;
  subtitlesSrt?: string;
  burnSubtitles?: boolean;
  keepClipAudio?: boolean;
  fps?: number;
  packaging?: unknown;
}): ResolvedStitchPlan {
  const byId = new Map(input.nodes.map(n => [n.id, n]));
  const editorNode = input.nodeId ? byId.get(input.nodeId) : undefined;
  const editorData = (editorNode?.data && typeof editorNode.data === 'object' ? editorNode.data : {}) as Record<string, unknown>;
  const savedTimeline = editorData.editorTimeline && typeof editorData.editorTimeline === 'object'
    ? (editorData.editorTimeline as Record<string, unknown>)
    : undefined;
  const activeTimeline = input.timeline ?? savedTimeline;

  const clipConfigs: StitchPlanClipConfig[] = [];
  const audioTracks: StitchPlanAudioTrack[] = [];

  const timelineClips = Array.isArray(activeTimeline?.clips) ? activeTimeline.clips : [];
  if (timelineClips.length > 0) {
    const normalized = timelineClips
      .filter((cl): cl is Record<string, unknown> => Boolean(cl && typeof cl === 'object'))
      .sort((a, b) => (finiteNum(a.startSec) ?? 0) - (finiteNum(b.startSec) ?? 0));
    for (const cl of normalized) {
      if (cl.muted === true) continue;
      let assetId = extractStitchAssetIdFromRef(cl.assetPath ?? cl.assetId);
      if (!assetId && typeof cl.sourceNodeId === 'string') {
        const srcNode = byId.get(cl.sourceNodeId);
        assetId = resolveStitchNodeAssetIds(srcNode)[0] ?? null;
      }
      if (!assetId) continue;
      const track = String(cl.track ?? (cl.kind === 'audio' ? 'audio' : 'video')).trim().toLowerCase();
      if (track === 'video' || track === 'image') {
        const rawTrans = typeof cl.transitionIn === 'string' ? cl.transitionIn.trim().toLowerCase() : '';
        const rawFilter = typeof cl.filterPreset === 'string' ? cl.filterPreset.trim().toLowerCase() : '';
        clipConfigs.push({
          assetId,
          ...(finiteNum(cl.trimStartSec) !== undefined && finiteNum(cl.trimStartSec)! >= 0 ? { trimStartSec: finiteNum(cl.trimStartSec) } : {}),
          ...(finiteNum(cl.trimEndSec) !== undefined && finiteNum(cl.trimEndSec)! > 0 ? { trimEndSec: finiteNum(cl.trimEndSec) } : {}),
          ...(finiteNum(cl.durationSec) !== undefined && finiteNum(cl.durationSec)! > 0 ? { durationSec: finiteNum(cl.durationSec) } : {}),
          ...(finiteNum(cl.speed) !== undefined && finiteNum(cl.speed)! >= 0.25 && finiteNum(cl.speed)! <= 4 ? { speed: finiteNum(cl.speed) } : {}),
          ...(VALID_TRANSITIONS.has(rawTrans as StitchTransitionKind) ? { transitionIn: rawTrans as StitchTransitionKind } : {}),
          ...(finiteNum(cl.transitionDurationSec) !== undefined && finiteNum(cl.transitionDurationSec)! >= 0 ? { transitionDurationSec: finiteNum(cl.transitionDurationSec) } : {}),
          ...(typeof cl.keepAudio === 'boolean' ? { keepAudio: cl.keepAudio } : {}),
          ...(VALID_FILTERS.has(rawFilter as StitchFilterPreset) ? { filterPreset: rawFilter as StitchFilterPreset } : {}),
        });
      } else if (
        track === 'audio'
        || track.startsWith('audio-')
        || track === 'voiceover'
        || track === 'vo'
        || track === 'bgm'
        || track === 'music'
        || track === 'sfx'
      ) {
        const rawReverb = typeof cl.reverb === 'string' ? cl.reverb.trim().toLowerCase() : '';
        audioTracks.push({
          assetId,
          startSec: Math.max(0, finiteNum(cl.startSec) ?? 0),
          ...(finiteNum(cl.trimStartSec) !== undefined && finiteNum(cl.trimStartSec)! >= 0 ? { trimStartSec: finiteNum(cl.trimStartSec) } : {}),
          ...(finiteNum(cl.trimEndSec) !== undefined && finiteNum(cl.trimEndSec)! > 0 ? { trimEndSec: finiteNum(cl.trimEndSec) } : {}),
          ...(finiteNum(cl.durationSec) !== undefined && finiteNum(cl.durationSec)! > 0 ? { durationSec: finiteNum(cl.durationSec) } : {}),
          ...(finiteNum(cl.volume) !== undefined && finiteNum(cl.volume)! >= 0 ? { volume: finiteNum(cl.volume) } : {}),
          role: inferAudioRoleFromTrack(track),
          ...(finiteNum(cl.fadeInSec) !== undefined && finiteNum(cl.fadeInSec)! >= 0 ? { fadeInSec: finiteNum(cl.fadeInSec) } : {}),
          ...(finiteNum(cl.fadeOutSec) !== undefined && finiteNum(cl.fadeOutSec)! >= 0 ? { fadeOutSec: finiteNum(cl.fadeOutSec) } : {}),
          ...(VALID_REVERBS.has(rawReverb as StitchAudioReverb) ? { reverb: rawReverb as StitchAudioReverb } : {}),
        });
      }
    }
  } else if (input.clipPaths?.length) {
    for (const p of input.clipPaths) {
      const assetId = extractStitchAssetIdFromRef(p);
      if (assetId) clipConfigs.push({ assetId });
    }
    for (const p of input.audioPaths ?? []) {
      const assetId = extractStitchAssetIdFromRef(p);
      if (assetId) audioTracks.push({ assetId, startSec: 0, role: 'audio' });
    }
  } else {
    const posSort = (a: StitchPlanNodeLike, b: StitchPlanNodeLike) => {
      const da = a.data ?? {};
      const db = b.data ?? {};
      const oa = Number(da.shotIndex ?? da.order ?? da.index ?? Number.NaN);
      const ob = Number(db.shotIndex ?? db.order ?? db.index ?? Number.NaN);
      if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) return oa - ob;
      const pa = input.nodePositions?.[a.id] ?? a.position ?? {};
      const pb = input.nodePositions?.[b.id] ?? b.position ?? {};
      return (pa.x ?? 0) - (pb.x ?? 0) || (pa.y ?? 0) - (pb.y ?? 0) || a.id.localeCompare(b.id);
    };
    const upstreamNodes = input.nodeId
      ? input.edges
          .filter(e => e.target === input.nodeId && typeof e.source === 'string')
          .map(e => byId.get(e.source!))
          .filter((n): n is StitchPlanNodeLike => Boolean(n))
      : [...input.nodes];
    const ordered = [...upstreamNodes].sort(posSort);
    let voCursorSec = 0;
    for (const node of ordered) {
      const ids = resolveStitchNodeAssetIds(node);
      if (!ids.length) continue;
      if (node.type === 'video' || node.type === 'editor' || node.type === 'image') {
        clipConfigs.push({ assetId: ids[0] });
      } else if (node.type === 'audio') {
        const role = inferAudioRoleFromNode(node);
        const explicitStart = finiteNum(node.data?.startSec);
        const startSec = explicitStart !== undefined
          ? Math.max(0, explicitStart)
          : role === 'vo'
            ? voCursorSec
            : 0;
        const estDur = finiteNum(node.data?.durationSec) ?? 4;
        if (role === 'vo' && explicitStart === undefined) {
          voCursorSec += Math.max(1, estDur + 0.4);
        }
        audioTracks.push({
          assetId: ids[0],
          startSec,
          role,
        });
      }
    }
  }

  const boundedClips = clipConfigs.slice(0, 64);
  const boundedAudio = audioTracks.slice(0, 32);

  const burn =
    input.burnSubtitles !== false
    && activeTimeline?.burnSubtitles !== false
    && editorData.burnSubtitles !== false;

  const fallbackSubtitles =
    normalizeSubtitleCues(activeTimeline?.subtitles).length > 0
      ? normalizeSubtitleCues(activeTimeline?.subtitles)
      : normalizeSubtitleCues(editorData.subtitles).length > 0
        ? normalizeSubtitleCues(editorData.subtitles)
        : normalizeSubtitleCues(editorData.cues).length > 0
          ? normalizeSubtitleCues(editorData.cues)
          : typeof editorData.subtitlesSrt === 'string' && editorData.subtitlesSrt.trim()
            ? parseSrtToCues(editorData.subtitlesSrt)
            : [];

  const explicitSubtitles = input.subtitles !== undefined
    ? normalizeSubtitleCues(input.subtitles)
    : input.subtitlesSrt
      ? parseSrtToCues(input.subtitlesSrt)
      : undefined;

  const subtitles = burn ? (explicitSubtitles ?? fallbackSubtitles) : [];

  const mergedPackagingRaw = {
    ...(editorData.packaging && typeof editorData.packaging === 'object' ? (editorData.packaging as Record<string, unknown>) : {}),
    ...(activeTimeline?.packaging && typeof activeTimeline.packaging === 'object' ? (activeTimeline.packaging as Record<string, unknown>) : {}),
    ...(input.packaging && typeof input.packaging === 'object' ? (input.packaging as Record<string, unknown>) : {}),
  };

  const packaging = normalizePackaging(mergedPackagingRaw, {
    fps: input.fps ?? activeTimeline?.fps ?? editorData.fps,
    keepClipAudio: input.keepClipAudio ?? activeTimeline?.keepClipAudio ?? editorData.keepClipAudio,
    defaultSubtitleStyle: activeTimeline?.defaultSubtitleStyle ?? editorData.defaultSubtitleStyle,
  });

  return {
    clips: boundedClips.map(c => c.assetId),
    clipConfigs: boundedClips,
    audio: [...new Set(boundedAudio.map(a => a.assetId))],
    audioTracks: boundedAudio,
    subtitles,
    packaging,
  };
}
