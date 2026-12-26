import sample from './drama-ad-example.json' with { type: 'json' };
import {
  dramaSpeakerName, isDramaTimingHeader, isDramaVoiceOnly, planDramaScript, type DramaScriptPlan,
} from './drama-ad-timeline.ts';

// commerce-dialogue v1, director.py example(). A second cue continues the same
// source turn in the following scene. Keep it joined for exact script matching.
export const commerceSampleScript = sample.turns
  .map(({ speaker, cues }) => speaker + '：' + cues.map(cue => cue.text).join('')).join('\n');
const lineBreak = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u;

export function isTemplateExample(script: string, adaptationNote?: string): boolean {
  return !adaptationNote?.trim() && script.split(lineBreak).map(s => s.trim()).filter(Boolean).join('\n') === commerceSampleScript;
}

function sampleTimeline(): DramaScriptPlan {
  const lines = sample.turns.flatMap(({ speaker: role, cues }) => {
    const actor = { speaker: dramaSpeakerName(role), ...(isDramaVoiceOnly(role) ? { offscreen: true as const } : {}) };
    return cues.map(cue => ({ ...actor, ...cue }));
  });
  const roles = Array.from(new Set(lines.filter(line => !line.offscreen).map(line => line.speaker)));
  return {
    timingMode: 'smart', canUseOriginal: false, roles, turns: sample.turns.length, warnings: [],
    shots: sample.scenes.map(({ durationSec, lineCount }) => ({ durationSec, lines: lines.splice(0, lineCount) })),
  };
}

type Turn = { speaker: string; text: string; offscreen?: true };
type Unit = { turn: number; text: string; weight: number };
type Cut = { start: number; end: number; size: number };

function hasChineseDialogue(dialogue: string): boolean {
  const han = dialogue.match(/[\u4e00-\u9fff]/gu)?.length ?? 0;
  const kanaOrHangul = dialogue.match(/[\u3040-\u30ff\uac00-\ud7af]/gu)?.length ?? 0;
  return han >= 4 && !(kanaOrHangul >= 4 && kanaOrHangul >= han * 0.25);
}

function sourceRows(script: string): Turn[] | undefined {
  let text = script.trim();
  if (text.startsWith('“') && text.endsWith('”') && !text.slice(1, -1).includes('”')) text = text.slice(1, -1);
  const rows: Turn[] = [];
  for (const raw of text.split(lineBreak)) {
    const line = raw.trim().replace(/\\$/u, '').trimEnd();
    if (!line) continue;
    if (isDramaTimingHeader(line)) return undefined;
    if (/^[（(【[].+[）)】\]]$/u.test(line)) {
      const note = line.slice(1, -1).trim();
      if (isDramaTimingHeader(note) || /^\d+(?:\.\d+)?\s*(?:秒|s|sec)$/iu.test(note)) return undefined;
      continue;
    }
    const split = line.search(/[：:]/u);
    if (split <= 0) return undefined;
    const cue = line.slice(0, split).trim();
    const words = line.slice(split + 1).trim();
    const speaker = dramaSpeakerName(cue);
    if (!speaker || !words || Array.from(cue).length > 60) return undefined;
    rows.push({ speaker, text: words, ...(isDramaVoiceOnly(cue) ? { offscreen: true } : {}) });
  }
  return hasChineseDialogue(rows.map(r => r.text).join('')) ? rows : undefined;
}

// Python round() uses the even neighbor at an exact tie. For hundredths
// only odd multiples of 1/8 are exact binary ties. Keep near ties unscaled.
function round(value: number, digits: 0 | 2): number {
  if ((value * (digits ? 8 : 2)) % 2 !== 1) return Number(value.toFixed(digits));
  const scale = digits ? 100 : 1;
  const floor = Math.floor(value * scale);
  return (floor + floor % 2) / scale;
}

function balancedCuts(units: Unit[], total: number, count: number): Cut[] | undefined {
  type Path = { score: number; cuts: Cut[] };
  let previous = new Map<number, Path>([[0, { score: 0, cuts: [] }]]);
  for (let k = 1; k <= count; k++) {
    const current = new Map<number, Path>();
    for (let end = k; end <= units.length; end++) {
      let size = 0;
      // Keep the same accumulation order and first minimum as director.timeline().
      for (let start = end - 1; start >= k - 1; start--) {
        size += units[start].weight;
        if (size > 66) break;
        const path = previous.get(start);
        if (!path) continue;
        const penalty = start && units[start - 1].turn === units[start].turn ? 12 : 0;
        const delta = size - total / count;
        const score = path.score + (delta * delta + penalty);
        if (score < (current.get(end)?.score ?? Infinity)) {
          current.set(end, { score, cuts: [...path.cuts, { start, end, size }] });
        }
      }
    }
    previous = current;
  }
  return previous.get(units.length)?.cuts;
}

/** Offline quote mirror of commerce-dialogue/director.py. Leave timed or
 * unsupported scripts to the workbench's existing timing path. */
export function templateTimeline(script: string, adaptationNote?: string): DramaScriptPlan | undefined {
  if (isTemplateExample(script, adaptationNote)) return sampleTimeline();
  const rows = sourceRows(script);
  if (!rows) return undefined;
  const units: Unit[] = [];
  let total = 0;
  for (const [turn, row] of rows.entries()) {
    for (const [part] of row.text.matchAll(/[^。！？，、；!?]+[。！？，、；!?]*|[。！？，、；!?]+/gu)) {
      const chars = Array.from(part);
      for (let i = 0; i < chars.length; i += 24) {
        const text = chars.slice(i, i + 24).join('');
        const weight = Math.max(1, text.match(/[\p{L}\p{N}_]/gu)?.length ?? 0) + 0.55;
        total += weight;
        if (total > 340) return undefined;
        units.push({ turn, text, weight });
      }
    }
  }
  const length = Math.min(60, Math.max(45, round(total / 4.55, 0)));
  const count = Math.max(5, Math.ceil(length / 10));
  if (total < 65 || units.length < count) return undefined;
  const cuts = balancedCuts(units, total, count);
  if (!cuts) return undefined;
  const durations = cuts.map(() => 5);
  for (let extra = length - 5 * count; extra > 0; extra--) {
    let best = -1;
    for (let i = 0; i < count; i++) {
      if (durations[i] < 10 && (best < 0 || cuts[i].size / durations[i] > cuts[best].size / durations[best])) best = i;
    }
    durations[best]++;
  }
  const shots = cuts.map(({ start, end, size }, index) => {
    const durationSec = durations[index];
    const lines: DramaScriptPlan['shots'][number]['lines'] = [];
    let weight = 0;
    for (let i = start; i < end; i++) {
      const { turn, text } = units[i];
      if (i === start || units[i - 1].turn !== turn) {
        lines.push({ ...rows[turn], text: '', startSec: round(0.08 + (durationSec - 0.16) * weight / size, 2) });
      }
      lines[lines.length - 1].text += text;
      weight += units[i].weight;
    }
    return { durationSec, lines };
  });
  const roles = Array.from(new Set(rows.filter(row => !row.offscreen).map(row => row.speaker)));
  return { timingMode: 'smart', canUseOriginal: false, roles, turns: rows.length, warnings: [], shots };
}

type CommerceSchedule = {
  templateId: 'commerce-dialogue/yam-v1' | 'commerce-dialogue' | 'commerce-dialogue/locked';
  timeline: DramaScriptPlan;
};

/** Pick the same cue sheet for the estimate, model checks and the paid run. */
export function commerceSchedule(
  script: string,
  maxShots?: number,
  timingMode?: 'smart' | 'original',
  adaptationNote?: string,
): CommerceSchedule | undefined {
  const preview = templateTimeline(script, adaptationNote);
  if (preview) {
    const templateId = isTemplateExample(script, adaptationNote) ? 'commerce-dialogue/yam-v1' : 'commerce-dialogue';
    return { templateId, timeline: preview };
  }
  const timeline = planDramaScript(script, maxShots, timingMode);
  const dialogue = timeline.shots.flatMap(shot => shot.lines.map(line => line.text)).join('');
  if (!timeline.shots.length || !hasChineseDialogue(dialogue)) return undefined;
  return { templateId: 'commerce-dialogue/locked', timeline };
}
