import { readFileSync } from 'node:fs';
import {
  extractDramaScriptSpeakers,
  type WorkflowAppDramaPlan,
  type WorkflowAppPlanLine,
  type WorkflowAppShotState,
} from '../../shared/workflow-apps.ts';
import type { Model } from '../../shared/gateway.ts';
import { generationOptions, usesInputImageRatio } from '../../shared/generation-options.ts';
import { MAX_GENERATION_PROMPT_LENGTH } from '../../shared/asset-limits.ts';

export type DramaScriptLanguage = 'zh' | 'en' | 'other';

export interface DramaSoftRoleHint {
  readonly name: string;
  readonly voiceOnly: boolean;
}

interface ZhVideoMeta {
  readonly dialogueLabel: string;
  readonly secondUnit: string;
  readonly openQuote: string;
  readonly closeQuote: string;
  readonly colon: string;
  readonly refinementLabel: string;
  readonly offscreenTokens: readonly string[];
  readonly digits: readonly string[];
  readonly units: readonly string[];
  readonly point: string;
  readonly currencyUnits: readonly string[];
}

interface EnVideoMeta {
  readonly dialogueLabel: string;
  readonly secondUnit: string;
  readonly openQuote: string;
  readonly closeQuote: string;
  readonly colon: string;
  readonly refinementLabel: string;
}

export interface DramaDirectorSkillBundle {
  readonly directorSkill: string;
  readonly videoGuideZh: string;
  readonly videoGuideZhSilent: string;
  readonly videoGuideEn: string;
  readonly videoGuideEnSilent: string;
  readonly videoGuideOther: string;
  readonly meta: {
    readonly zh: ZhVideoMeta;
    readonly en: EnVideoMeta;
  };
}

let cachedSkillBundle: DramaDirectorSkillBundle | null = null;

function extractSection(markdown: string, name: string): string {
  const marker = new RegExp(`<!--\\s*section:\\s*${name}\\s*-->([\\s\\S]*?)<!--\\s*endsection\\s*-->`);
  const match = marker.exec(markdown);
  if (!match?.[1]) {
    throw new Error(`Missing required section "${name}" in workflow-app-drama-director.md`);
  }
  return match[1].trim();
}

export function loadDramaAdDirectorSkill(): DramaDirectorSkillBundle {
  if (cachedSkillBundle) return cachedSkillBundle;
  const raw = readFileSync(new URL('./workflow-app-drama-director.md', import.meta.url), 'utf8');
  cachedSkillBundle = {
    directorSkill: extractSection(raw, 'director_skill'),
    videoGuideZh: extractSection(raw, 'video_guide_zh'),
    videoGuideZhSilent: extractSection(raw, 'video_guide_zh_silent'),
    videoGuideEn: extractSection(raw, 'video_guide_en'),
    videoGuideEnSilent: extractSection(raw, 'video_guide_en_silent'),
    videoGuideOther: extractSection(raw, 'video_guide_other'),
    meta: JSON.parse(extractSection(raw, 'video_meta_json')) as DramaDirectorSkillBundle['meta'],
  };
  return cachedSkillBundle;
}

/**
 * Detects dominant script language (`zh` for CJK-heavy scripts, `en` for Latin scripts,
 * `other` for Japanese Kana / Korean Hangul / Cyrillic / Arabic / etc.).
 */
export function detectDramaScriptLanguage(text: string): DramaScriptLanguage {
  const cjkHanCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const kanaOrHangulCount = (text.match(/[\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  if (kanaOrHangulCount >= 4 && kanaOrHangulCount >= cjkHanCount * 0.25) {
    return 'other';
  }
  if (cjkHanCount >= 4) {
    return 'zh';
  }
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;
  const nonAsciiLetterCount = (text.match(/[^\x00-\x7f]/g) ?? []).length;
  if (nonAsciiLetterCount >= 6 && nonAsciiLetterCount > latinCount) {
    return 'other';
  }
  return 'en';
}

/**
 * Soft, zero-rejection advisory role roster extracted from optional `Speaker: dialogue` lines.
 * Never throws on free-form scripts, short lines, or unconventional formatting.
 */
export function extractSoftRoleRoster(script: string): DramaSoftRoleHint[] {
  const { offscreenTokens } = loadDramaAdDirectorSkill().meta.zh;
  const enOffscreenRe = /^(?:narrator|voiceover|vo|v\.o\.|subtitle|announcer|off-?camera)$/i;
  const offscreenCueRe = new RegExp(
    `(?:[\\(\\uff08][^\\)\\uff09]*(?:${offscreenTokens.join('|')}|vo|v\\.o\\.|off-?camera)[^\\)\\uff09]*[\\)\\uff09]|^(?:${offscreenTokens.join('|')})$)`,
    'i',
  );
  const stripParensRe = /[(\uff08][^)\uff09]{1,18}[)\uff09]/g;

  const roster = new Map<string, { voiceOnly: boolean }>();
  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[(\uff08[].+[)\uff09\]]$/.test(line)) continue;
    const match = /^([^:\uff1a]{1,36})[:\uff1a]\s*(.+)$/.exec(line);
    if (!match) continue;
    const rawPrefix = match[1].trim();
    const isOffscreen = offscreenCueRe.test(rawPrefix) || enOffscreenRe.test(rawPrefix);
    const cleanedPrefix = rawPrefix.replace(stripParensRe, '').trim();
    const speakers = extractDramaScriptSpeakers(cleanedPrefix || rawPrefix);
    for (const speaker of speakers) {
      if (!speaker) continue;
      const pureVoiceName = enOffscreenRe.test(speaker) || offscreenTokens.includes(speaker);
      const existing = roster.get(speaker);
      if (!existing) {
        roster.set(speaker, { voiceOnly: isOffscreen || pureVoiceName });
      } else if (!isOffscreen && !pureVoiceName) {
        existing.voiceOnly = false;
      }
    }
  }
  return [...roster.entries()].slice(0, 10).map(([name, info]) => ({ name, voiceOnly: info.voiceOnly }));
}

function integerToChineseSpoken(num: number, digits: readonly string[], units: readonly string[]): string {
  if (!Number.isInteger(num) || num < 0 || num > 99_999) return String(num);
  if (num === 0) return digits[0];
  if (num < 10) return digits[num];
  if (num < 20) return `${units[1]}${num % 10 === 0 ? '' : digits[num % 10]}`;

  const chars = String(num).split('').map((d) => Number(d));
  let out = '';
  let zeroPending = false;
  for (let i = 0; i < chars.length; i += 1) {
    const d = chars[i];
    const unitPos = chars.length - 1 - i;
    if (d === 0) {
      zeroPending = out.length > 0;
    } else {
      if (zeroPending) {
        out += digits[0];
        zeroPending = false;
      }
      out += digits[d] + (units[unitPos] ?? '');
    }
  }
  return out;
}

/**
 * Expands Chinese shorthand prices/quantities (e.g. "39块9", "9.9元", "380克") into natural
 * spoken Chinese inside the video audio prompt ONLY so native-audio video models pronounce
 * numbers accurately without altering verbatim subtitles.
 */
export function expandChineseSpokenNumbers(text: string): string {
  const { digits, units, point, currencyUnits } = loadDramaAdDirectorSkill().meta.zh;
  const unitGroup = currencyUnits.join('|');
  // 1. Price pattern like "39块9" or "9块99"
  const priceUnit = currencyUnits[0];
  let out = text.replace(
    new RegExp(`(\\d{1,5})${priceUnit}(\\d{1,2})`, 'g'),
    (_m, whole: string, frac: string) =>
      `${integerToChineseSpoken(Number(whole), digits, units)}${priceUnit}${frac
        .split('')
        .map((c) => digits[Number(c)] ?? c)
        .join('')}`,
  );
  // 2. Decimal + unit like "9.9元" or "3.5折"
  out = out.replace(
    new RegExp(`(\\d{1,5})\\.(\\d{1,2})(${unitGroup})`, 'g'),
    (_m, whole: string, frac: string, unit: string) =>
      `${integerToChineseSpoken(Number(whole), digits, units)}${point}${frac
        .split('')
        .map((c) => digits[Number(c)] ?? c)
        .join('')}${unit}`,
  );
  // 3. Integer + unit like "380克", "4袋", "1元"
  out = out.replace(
    new RegExp(`(\\d{1,5})(${unitGroup})`, 'g'),
    (_m, whole: string, unit: string) => `${integerToChineseSpoken(Number(whole), digits, units)}${unit}`,
  );
  return out;
}

/**
 * Estimates a natural clip duration (4–10s) from spoken dialogue density without imposing
 * any rigid validation or rejection on user scripts.
 */
export function estimateNaturalShotDurationSec(
  input: {
    readonly lines?: readonly WorkflowAppPlanLine[];
    readonly dialogue?: string;
    readonly requestedDurationSec?: number;
  },
  lang: DramaScriptLanguage,
): number {
  const spokenText =
    input.lines && input.lines.length > 0
      ? input.lines.map((l) => l.text).join(' ')
      : (input.dialogue ?? '');
  const trimmed = spokenText.trim();
  const baseRequested =
    typeof input.requestedDurationSec === 'number' && Number.isFinite(input.requestedDurationSec) && input.requestedDurationSec > 0
      ? Math.round(input.requestedDurationSec)
      : 5;
  if (!trimmed) {
    return Math.max(4, Math.min(10, baseRequested));
  }
  const cjkCount = (trimmed.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const estimated =
    lang === 'zh' || cjkCount >= 4
      ? Math.ceil(cjkCount / 4.2 + 1.4)
      : Math.ceil(wordCount / 2.4 + 1.4);
  const blended = Math.max(baseRequested, estimated);
  return Math.max(4, Math.min(10, blended));
}

/**
 * Snaps a desired shot duration onto the selected video model's actually supported `duration`
 * range or discrete choices so every video submission is both well-paced and 400-safe.
 */
export function snapVideoDurationToModel(
  targetSec: number,
  model: Model | undefined,
  hasInputs: boolean,
): { readonly paramDuration?: number; readonly effectiveSec: number } {
  const clampedTarget = Math.max(4, Math.min(15, Math.round(targetSec || 5)));
  if (!model) {
    return { effectiveSec: clampedTarget };
  }
  const opts = generationOptions(model, hasInputs);
  const durationField = opts?.fields.find((f) => f.key === 'duration');
  if (!durationField) {
    return { effectiveSec: clampedTarget };
  }
  if (durationField.kind === 'number') {
    const min = typeof durationField.min === 'number' ? durationField.min : 4;
    const max = typeof durationField.max === 'number' ? durationField.max : 10;
    const step = typeof durationField.step === 'number' && durationField.step > 0 ? durationField.step : 1;
    const clamped = Math.max(min, Math.min(max, clampedTarget));
    const snapped = Math.round((clamped - min) / step) * step + min;
    const finalSec = Math.max(min, Math.min(max, snapped));
    return { paramDuration: finalSec, effectiveSec: finalSec };
  }
  const numericChoices = (durationField.choices ?? [])
    .map((c) => Number(c.value))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (numericChoices.length === 0) {
    const fallback = typeof durationField.default === 'number' && durationField.default > 0 ? durationField.default : 5;
    return { effectiveSec: Math.round(fallback) };
  }
  const chosen = numericChoices.find((v) => v >= clampedTarget) ?? numericChoices[numericChoices.length - 1];
  return { paramDuration: chosen, effectiveSec: chosen };
}

/**
 * Returns `true` when the selected video model exposes an explicit `generate_audio` toggle
 * (e.g., Seedance 2.5 / 2.6). Models with permanently locked-on audio (`magi-2`, `wan-2.7`)
 * omit the toggle field and generate native audio automatically.
 */
export function shouldSendGenerateAudioTrue(model: Model | undefined, hasInputs: boolean): boolean {
  if (!model) return false;
  const opts = generationOptions(model, hasInputs);
  return Boolean(opts?.fields.some((f) => f.key === 'generate_audio' && f.kind === 'boolean'));
}

function buildFallbackLinesFromDialogue(dialogue: string, durationSec: number): WorkflowAppPlanLine[] {
  const trimmed = dialogue.trim();
  if (!trimmed) return [];
  const rawSegments = trimmed
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const count = Math.max(1, rawSegments.length);
  const span = Math.max(1, durationSec - 0.3);
  return rawSegments.map((seg, idx) => {
    const match = /^([^:\uff1a]{1,24})[:\uff1a]\s*(.+)$/.exec(seg);
    const speaker = match ? (extractDramaScriptSpeakers(match[1])[0] ?? match[1].trim()) : '';
    const text = match ? match[2].trim() : seg;
    const startSec = Number((0.1 + (span * idx) / count).toFixed(2));
    return { speaker, text, startSec };
  });
}

function formatStartSec(startSec: number): string {
  const clamped = Math.max(0, Number.isFinite(startSec) ? startSec : 0.1);
  return Number(clamped.toFixed(2)).toString();
}

/**
 * Compiles a director-grade per-shot video prompt combining:
 * 1. Language-matched video guide (lip-sync, spoken language, anti-reference-sheet-leak, SFX, no BGM/subtitles),
 * 2. Shared `plan.continuityNote` (scene, blocking, lighting, per-character fixed voice profile),
 * 3. Per-shot timed camera/action choreography, and
 * 4. Exact timed spoken dialogue schedule so native-audio video models speak the right language verbatim.
 */
export function compileDramaAdVideoPrompt(input: {
  readonly plan: WorkflowAppDramaPlan;
  readonly shot: Pick<WorkflowAppShotState, 'camera' | 'dialogue' | 'visualPrompt' | 'durationSec' | 'lines'>;
  readonly script?: string;
  readonly feedback?: string;
}): string {
  const skill = loadDramaAdDirectorSkill();
  const sampleText = [
    input.script ?? '',
    input.shot.dialogue ?? '',
    ...(input.shot.lines ?? []).map((l) => l.text),
    input.plan.continuityNote ?? '',
    input.shot.visualPrompt ?? '',
  ].join('\n');
  const lang = detectDramaScriptLanguage(sampleText);

  const rawLines: readonly WorkflowAppPlanLine[] =
    input.shot.lines && input.shot.lines.length > 0
      ? input.shot.lines.filter((l) => l.text.trim().length > 0)
      : buildFallbackLinesFromDialogue(input.shot.dialogue ?? '', input.shot.durationSec || 5);
  const hasDialogue = rawLines.length > 0;

  const guide =
    lang === 'zh'
      ? hasDialogue
        ? skill.videoGuideZh
        : skill.videoGuideZhSilent
      : lang === 'en'
        ? hasDialogue
          ? skill.videoGuideEn
          : skill.videoGuideEnSilent
        : hasDialogue
          ? skill.videoGuideOther
          : skill.videoGuideEnSilent;

  const parts: string[] = [guide];
  const continuity = input.plan.continuityNote?.trim();
  if (continuity) {
    parts.push(continuity);
  }

  const camera = input.shot.camera?.trim();
  const visual = input.shot.visualPrompt?.trim();
  if (visual) {
    if (camera && !visual.includes(camera)) {
      parts.push(`${camera} ${visual}`);
    } else {
      parts.push(visual);
    }
  } else if (camera) {
    parts.push(camera);
  }

  const feedback = input.feedback?.trim();
  if (feedback) {
    const label = lang === 'zh' ? skill.meta.zh.refinementLabel : skill.meta.en.refinementLabel;
    parts.push(`${label}${feedback}`);
  }

  if (hasDialogue) {
    const m = lang === 'zh' ? skill.meta.zh : skill.meta.en;
    const formattedLines = rawLines.map((line) => {
      const spoken = lang === 'zh' ? expandChineseSpokenNumbers(line.text.trim()) : line.text.trim();
      const who = line.speaker.trim();
      const speakerPrefix = who ? `${who}${m.colon}` : '';
      return `${formatStartSec(line.startSec)}${m.secondUnit} ${speakerPrefix}${m.openQuote}${spoken}${m.closeQuote}`;
    });
    parts.push(`${m.dialogueLabel}${formattedLines.join(' ')}`);
  }

  return parts.join('\n').slice(0, MAX_GENERATION_PROMPT_LENGTH);
}

/**
 * Normalizes optional `lines[]` from LLM JSON into sorted, bounded `WorkflowAppPlanLine[]`.
 */
export function normalizeBeatLines(
  rawLines: unknown,
  durationSec: number,
  fallbackDialogue: string,
): WorkflowAppPlanLine[] {
  if (Array.isArray(rawLines) && rawLines.length > 0) {
    const parsed: WorkflowAppPlanLine[] = [];
    for (let i = 0; i < rawLines.length && i < 12; i += 1) {
      const item = rawLines[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const text = typeof rec.text === 'string' ? rec.text.trim().slice(0, 400) : '';
      if (!text) continue;
      const speaker = typeof rec.speaker === 'string' ? rec.speaker.trim().slice(0, 60) : '';
      const rawStart =
        typeof rec.startSec === 'number'
          ? rec.startSec
          : typeof rec.start === 'number'
            ? rec.start
            : 0.1 + i * Math.max(0.5, (durationSec - 0.3) / rawLines.length);
      const startSec = Number(
        Math.max(0, Math.min(Math.max(0.1, durationSec - 0.1), Number.isFinite(rawStart) ? rawStart : 0.1)).toFixed(2),
      );
      parsed.push({ speaker, text, startSec });
    }
    if (parsed.length > 0) return parsed;
  }
  return buildFallbackLinesFromDialogue(fallbackDialogue, durationSec);
}

/**
 * Formats dialogue string from structured `lines[]` when a beat omitted the flat `dialogue` field.
 */
export function dialogueFromBeatLines(lines: readonly WorkflowAppPlanLine[]): string {
  return lines
    .map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text))
    .join('\n')
    .trim();
}

export function resolveDramaAdVideoTarget(input: {
  readonly liveModels: readonly Model[];
  readonly preferredModelId: string;
  readonly fallbackModelIds?: readonly string[];
  readonly aspectRatio: string;
  readonly turnaroundAssetId?: string;
  readonly turnaroundVersionId?: string;
}): {
  readonly matchedVideoModel?: Model;
  readonly resolvedVideoModelId: string;
  readonly turnaroundRef: Array<{ assetId: string; versionId: string; role: 'reference' | 'first_frame' }>;
  readonly resolvedRatio?: string;
  readonly enableAudioToggle: boolean;
} {
  const videoCandidates = [input.preferredModelId, ...(input.fallbackModelIds ?? [])];
  const liveVideoModels = input.liveModels.filter((m) => m.modality === 'video');
  const matchedVideoModel =
    videoCandidates
      .map((candidate) => liveVideoModels.find((m) => m.modelId === candidate))
      .find((m): m is Model => Boolean(m)) ?? liveVideoModels[0];
  const resolvedVideoModelId = matchedVideoModel?.modelId ?? input.preferredModelId;
  const prefersReferenceRole =
    matchedVideoModel === undefined ||
    matchedVideoModel.maxInputImages === undefined ||
    matchedVideoModel.maxInputImages > 1;
  const turnaroundRefRole = prefersReferenceRole ? ('reference' as const) : ('first_frame' as const);
  const turnaroundRef =
    input.turnaroundAssetId && input.turnaroundVersionId
      ? [{ assetId: input.turnaroundAssetId, versionId: input.turnaroundVersionId, role: turnaroundRefRole }]
      : [];
  const hasInputs = turnaroundRef.length > 0;
  const videoGenOpts = matchedVideoModel ? generationOptions(matchedVideoModel, hasInputs) : undefined;
  const ratioField = videoGenOpts?.fields.find((f) => f.key === 'ratio');
  const enableAudioToggle = shouldSendGenerateAudioTrue(matchedVideoModel, hasInputs);
  const omitVideoRatio =
    (hasInputs && turnaroundRefRole === 'first_frame') ||
    (matchedVideoModel ? usesInputImageRatio(matchedVideoModel, turnaroundRef, {}) : false);

  let resolvedRatio: string | undefined;
  if (!omitVideoRatio) {
    if (!matchedVideoModel) {
      resolvedRatio = input.aspectRatio;
    } else if (ratioField) {
      const choices = (ratioField.choices ?? []).map((c) => String(c.value));
      if (choices.length === 0 || choices.includes(input.aspectRatio)) {
        resolvedRatio = input.aspectRatio;
      } else if (typeof ratioField.default === 'string' && choices.includes(ratioField.default)) {
        resolvedRatio = ratioField.default;
      }
    }
  }
  return { matchedVideoModel, resolvedVideoModelId, turnaroundRef, resolvedRatio, enableAudioToggle };
}
