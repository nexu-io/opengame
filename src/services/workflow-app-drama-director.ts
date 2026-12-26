import { templateTimeline } from '../../shared/drama-ad-template.ts';
import { supportsDramaReference } from '../../shared/drama-ad-video.ts';
export { snapVideoDurationToModel } from '../../shared/drama-ad-video.ts';
import { splitDramaDialogue, estimateDramaSpeechSeconds, isDramaTimingHeader, isDramaVoiceOnly, planDramaScript, type DramaTimelineMode } from '../../shared/drama-ad-timeline.ts';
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
  readonly offscreenPrefix: string;
  readonly sheetProductReference: string;
  readonly retryParts: readonly [string, string];
  readonly productReference: string;
  readonly smartTiming: string;
  readonly originalTiming: string;
  readonly propContinuity: string;
  readonly deviceBlocking: string;
  readonly castLabel: string;
  readonly dialogueLabel: string;
  readonly secondUnit: string;
  readonly openQuote: string;
  readonly closeQuote: string;
  readonly colon: string;
  readonly refinementLabel: string;
  readonly digits: readonly string[];
  readonly units: readonly string[];
  readonly point: string;
  readonly currencyUnits: readonly string[];
}

interface EnVideoMeta {
  readonly retryParts: readonly [string, string];
  readonly productReference: string;
  readonly smartTiming: string;
  readonly originalTiming: string;
  readonly propContinuity: string;
  readonly deviceBlocking: string;
  readonly castLabel: string;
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
  const roster = new Map<string, { voiceOnly: boolean }>();
  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || isDramaTimingHeader(line) || /^[(\uff08[].+[)\uff09\]]$/.test(line)) continue;
    const match = /^([^:\uff1a]{1,64})[:\uff1a]\s*(.+)$/.exec(line);
    if (!match) continue;
    const rawPrefix = match[1].trim();
    const speakers = extractDramaScriptSpeakers(rawPrefix);
    for (const speaker of speakers) {
      const isOffscreen = isDramaVoiceOnly(rawPrefix) || isDramaVoiceOnly(speaker);
      const existing = roster.get(speaker);
      if (!existing) {
        roster.set(speaker, { voiceOnly: isOffscreen });
      } else if (!isOffscreen) {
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
  const priceUnit = currencyUnits[0];
  // Match a whole amount first. Converting just the final digits of a large
  // number or a malformed decimal could turn a price into a different claim.
  const amount = new RegExp(
    `(?<!\\d)(\\d+(?:[,.]\\d+)*)(?:${priceUnit}(\\d+)|(${unitGroup}))`, 'gu',
  );
  return text.replace(amount, (original: string, number: string, cents?: string, unit?: string) => {
    if (!/^(?:\d{1,5}|\d{1,2},\d{3})(?:\.\d{1,2})?$/u.test(number)) return original;
    const [whole, decimal] = number.replace(',', '').split('.');
    if (cents && (cents.length > 2 || decimal)) return original;
    const spoken = integerToChineseSpoken(Number(whole), digits, units);
    const fraction = Array.from(decimal ?? cents ?? '', (digit) => digits[Number(digit)]).join('');
    return cents ? `${spoken}${priceUnit}${fraction}` : `${spoken}${decimal ? point : ''}${fraction}${unit}`;
  });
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
  timingVersion: 1 | 2 = 2,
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
  if (timingVersion === 2) {
    const spoken = input.lines?.length ? input.lines.map(l => l.text) : [trimmed];
    const estimated = Math.ceil(estimateDramaSpeechSeconds(spoken) + 0.25);
    return Math.max(4, Math.min(10, Math.max(baseRequested, estimated)));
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
  readonly hasProductReference?: boolean;
}): string {
  // The template compiled the entire prompt including dialogue and blocking.
  if (input.plan.templateId) return input.shot.visualPrompt;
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

  const m = lang === 'zh' ? skill.meta.zh : skill.meta.en;
  // Apply staging rules to saved plans too. Only the current shot determines
  // device use. A shared inventory or a spoken mention must never add one.
  const blocking = [camera, visual, feedback].filter(Boolean).join(' ');
  if (input.hasProductReference) parts.push(m.productReference);
  if (input.hasProductReference || input.plan.productProp?.trim()) parts.push(m.propContinuity);
  if (/(?:手机|平板电脑|触屏|触控屏|电脑屏幕|显示屏|触摸屏|滑动屏幕|点击屏幕|屏幕操作|\b(?:smartphone|phone|tablet|touchscreen|laptop|device screen)\b)/iu.test(blocking)) {
    parts.push(m.deviceBlocking);
  }

  if (hasDialogue) {
    if (input.plan.timingMode === 'original') parts.push(m.originalTiming);
    else if (input.plan.timingVersion === 2) parts.push(m.smartTiming);
    const formattedLines = rawLines.map((line) => {
      const spoken = lang === 'zh' ? expandChineseSpokenNumbers(line.text.trim()) : line.text.trim();
      const who = line.speaker.trim();
      const name = line.offscreen && !isDramaVoiceOnly(who) ? (lang === 'zh' ? skill.meta.zh.offscreenPrefix + who : who + ' (V.O.)') : who;
      const speakerPrefix = name ? `${name}${m.colon}` : '';
      return `${formatStartSec(line.startSec)}${m.secondUnit} ${speakerPrefix}${m.openQuote}${spoken}${m.closeQuote}`;
    });
    parts.push(`${m.dialogueLabel}${formattedLines.join(' ')}`);
  }

  const prompt = parts.join('\n');
  if (prompt.length > MAX_GENERATION_PROMPT_LENGTH) {
    throw new Error('Shot prompt exceeds the model limit. Shorten the script or visual notes before generating.');
  }
  return prompt;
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
    matchedVideoModel === undefined || supportsDramaReference(matchedVideoModel);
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
    if (!matchedVideoModel || !ratioField) {
      resolvedRatio = input.aspectRatio;
    } else {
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

/** Check the persisted payload again before paying for media, including after a pause or a reroll. */
export function verifyDramaSourceTimeline(
  script: string,
  maxShots: number,
  shots: readonly Pick<WorkflowAppShotState, 'index' | 'dialogue' | 'lines' | 'durationSec' | 'retryPart'>[],
  mode?: DramaTimelineMode,
  templateId?: WorkflowAppDramaPlan['templateId'],
): void {
  const sources = templateId === 'commerce-dialogue/yam-v1'
    ? templateTimeline(script)?.shots ?? []
    : templateId === 'commerce-dialogue'
      ? templateTimeline(script, 'variant')?.shots ?? []
      : planDramaScript(script, maxShots, mode).shots;
  const expected: { durationSec: number; lines: readonly WorkflowAppPlanLine[] }[] = [];
  for (const [i, source] of sources.entries()) {
    const next = shots[expected.length]?.retryPart;
    if (!next || templateId) {
      expected.push(source);
      continue;
    }
    const second = shots[expected.length + 1]?.retryPart;
    const restSec = source.durationSec - next.firstSec;
    if (next.sourceIndex !== i + 1 || next.part !== 1 || second?.sourceIndex !== i + 1 ||
        second.part !== 2 || next.firstSec !== second.firstSec || ![4, 5].includes(next.firstSec) ||
        ![4, 5].includes(restSec)) {
      throw new Error('Invalid retry clip pair. Please recheck the storyboard.');
    }
    const [a, b] = splitDramaDialogue(source.lines, source.durationSec, next.firstSec);
    expected.push({ durationSec: next.firstSec, lines: a }, { durationSec: restSec, lines: b });
  }
  if (!expected.length || expected.length !== shots.length) {
    throw new Error('Storyboard no longer matches the script. Please replan before generating.');
  }
  for (const [i, shot] of shots.entries()) {
    const source = expected[i];
    const lines = shot.lines ?? [];
    if (shot.index !== i + 1 || shot.durationSec !== source.durationSec ||
        shot.dialogue !== dialogueFromBeatLines(source.lines) || lines.length !== source.lines.length ||
        lines.some((line, j) => line.speaker !== source.lines[j].speaker ||
          (templateId && line.offscreen !== source.lines[j].offscreen) ||
          line.text !== source.lines[j].text || line.startSec !== source.lines[j].startSec)) {
      throw new Error(`Dialogue or timing mismatch at shot ${i + 1}. Please replan before generating.`);
    }
  }
}
