import type { CanvasNodeData, EditorSubtitleItem } from '../../../../../packages/opentv-shared/types.ts';

const SRT_TIME_RE =
  /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

function parseSrtTimestampSec(h: string, m: string, s: string, ms: string): number {
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}

function parseSrtToEditorCues(srt: string): EditorSubtitleItem[] {
  const blocks = srt.replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  const cues: EditorSubtitleItem[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]!.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => SRT_TIME_RE.test(l));
    if (timeIdx < 0) continue;
    const match = SRT_TIME_RE.exec(lines[timeIdx]!);
    if (!match) continue;
    const startSec = parseSrtTimestampSec(match[1]!, match[2]!, match[3]!, match[4]!);
    const endSec = parseSrtTimestampSec(match[5]!, match[6]!, match[7]!, match[8]!);
    const text = lines.slice(timeIdx + 1).join('\n').trim();
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && text) {
      cues.push({
        id: `sub-srt-${i + 1}`,
        startSec: Math.max(0, Number(startSec.toFixed(3))),
        endSec: Number(endSec.toFixed(3)),
        text,
      });
    }
  }
  return cues;
}

function normalizeSubtitleArray(raw: unknown): EditorSubtitleItem[] {
  if (!Array.isArray(raw)) return [];
  const cues: EditorSubtitleItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!text) continue;
    const hasSeconds = typeof rec.startSec === 'number' || typeof rec.endSec === 'number';
    const startSec = hasSeconds ? Number(rec.startSec) : Number(rec.start ?? rec.startMs) / 1000;
    const endSec = hasSeconds ? Number(rec.endSec) : Number(rec.end ?? rec.endMs) / 1000;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
    cues.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `sub-node-${i + 1}`,
      startSec: Math.max(0, Number(startSec.toFixed(3))),
      endSec: Number(endSec.toFixed(3)),
      text,
    });
  }
  return cues;
}

/**
 * Extracts subtitle cues from an `editor` node regardless of whether they live in
 * `data.editorTimeline.subtitles`, top-level `data.subtitles` / `data.cues` (authored by
 * SuperAgent `canvas_author`), or raw `data.subtitlesSrt` (OPEND-8699).
 */
export function extractNodeSubtitleCues(nodeData: Partial<CanvasNodeData> | Record<string, unknown> | undefined): EditorSubtitleItem[] {
  if (!nodeData || typeof nodeData !== 'object') return [];
  const rec = nodeData as Record<string, unknown>;
  const timeline = rec.editorTimeline && typeof rec.editorTimeline === 'object'
    ? (rec.editorTimeline as Record<string, unknown>)
    : undefined;
  const fromTimeline = normalizeSubtitleArray(timeline?.subtitles);
  if (fromTimeline.length > 0) return fromTimeline;
  const fromSubtitles = normalizeSubtitleArray(rec.subtitles);
  if (fromSubtitles.length > 0) return fromSubtitles;
  const fromCues = normalizeSubtitleArray(rec.cues);
  if (fromCues.length > 0) return fromCues;
  if (typeof rec.subtitlesSrt === 'string' && rec.subtitlesSrt.trim()) {
    return parseSrtToEditorCues(rec.subtitlesSrt);
  }
  return [];
}

export function countEditorSubtitles(nodeData: Partial<CanvasNodeData> | Record<string, unknown> | undefined): number {
  return extractNodeSubtitleCues(nodeData).length;
}
