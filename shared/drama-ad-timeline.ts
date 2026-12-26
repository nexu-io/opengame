/** Deterministic dialogue timing shared by the Studio preview and AMR planner. */
type Line = { speaker: string; text: string; startSec: number; offscreen?: true };
type Shot = { durationSec: number; lines: Line[]; sectionIndex?: number };
export type DramaTimingMode = 'smart' | 'original';
export type DramaTimelineMode = DramaTimingMode | 'smart-v1' | 'legacy';

export type DramaScriptPlan = {
  timingMode: DramaTimingMode;
  canUseOriginal: boolean;
  roles: string[];
  turns: number;
  requestedSec?: number;
  requestedSections?: number[];
  warnings: ('dense' | 'timing' | 'overflow')[];
  shots: Shot[];
};

const VOICE_OVER = /^(?:旁白|画外音?|解说员?|narrator|announcer|off-?camera|voice[- ]?over|v\.?o\.?)$/iu;
const OFFSCREEN_CUE = /[（(][^（）()]*(?:旁白|画外|解说|off-?camera|voice[- ]?over|\bv\.?o\b)[^（）()]*[）)]/iu;
const OFFSCREEN_PREFIX = /^(?:画外音|画外(?!音)|旁白|voice[- ]?over\s+|off-?camera\s+|v\.?o\.?\s+)\s*(?:[-—]\s*)?(?=\p{L})/iu;
const SECTION = /^(?:[（(]\s*\d+\s*[)）]|第\s*\d+\s*段)\s*(\d+(?:\.\d+)?)\s*(?:秒|s|sec)$/iu;
// Accept an explicit total when there are no numbered sections. Only whole
// header lines qualify, so a price or duration mentioned in speech is untouched.
const TOTAL = /^(?:(?:预估|预计|建议)?(?:总|视频|成片|脚本)?时长|(?:total\s+)?duration)\s*[:：]?\s*约?\s*(\d+(?:\.\d+)?)\s*(?:秒|s|sec(?:onds?)?)$/iu;
const META = /^(?:画面(?:描述)?|场景|镜头|动作|音效|字幕|背景音乐|标题|脚本|时间|scene|camera|sfx|music|title|action)\s*\d*$/iu;
const SPEECH_CUE = /(?:大声|轻声|笑着|哭着|生气地|急忙|激动地)?(?:大?喊道?|问道|说道|说到|答道|回答道?|说|问|道)$/u;
const ACTION = /(?<=.)(?:身穿|穿着|西装|手持|拿着|看向|望向|面向|转向|跑向|走向|走进|从侧面|[红黄蓝绿白黑紫灰橙棕粉]色|[，,])/u;

function matchSectionHeader(line: string) {
  return SECTION.exec(line.replace(/([)）]|段)\s*[:：]\s*/u, '$1'));
}

export function isDramaTimingHeader(line: string): boolean {
  return TOTAL.test(line) || Boolean(matchSectionHeader(line));
}

export function isDramaVoiceOnly(prefix: string): boolean {
  return OFFSCREEN_CUE.test(prefix) || OFFSCREEN_PREFIX.test(prefix.trim()) || VOICE_OVER.test(dramaSpeakerName(prefix));
}

/** Extract the subject of a speech cue, never the person being addressed. */
export function dramaSpeakerName(prefix: string): string {
  const cue = prefix.trim();
  const subject = speakerSubject(cue);
  // A narrator with a direction or a speech verb is still the entire subject.
  if (VOICE_OVER.test(subject) || !OFFSCREEN_PREFIX.test(cue)) return subject;
  return speakerSubject(cue.replace(OFFSCREEN_PREFIX, ''));
}

function speakerSubject(prefix: string): string {
  const label = prefix.trim().replace(/^[【[]|[】\]]$/gu, '').replace(/[（(][^（）()]*[）)]/gu, '').trim();
  if (VOICE_OVER.test(label)) return label;
  if (META.test(label) || /^(?:https?|[0-9]+)$/iu.test(label)) return '';
  const subject = label.replace(SPEECH_CUE, '').replace(/\s+(?:says?|said|asks?|asked)(?:\s+to\s+.+)?$/iu, '');
  let name = subject.split(ACTION, 1)[0];
  if (subject !== label) name = name.replace(/(?<=.)(?:对着?|跟|向着?|冲着).+$/u, '');
  name = name.trim().replace(/^([男女]生)路人$/u, '$1');
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’_-]{0,23}$/u.test(name) ? name : '';
}

type Unit = Omit<Line, 'startSec'> & { turn: number; seconds: number; adSeconds: number };
type Section = { seconds: number; units: Unit[]; visual?: boolean };
const SYLLABLE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PRICE = /[$€£¥￥]?\p{N}+(?:[.,]\p{N}+)*(?:元|块|折|%)?/u;
const WORD = '(?:(?!' + SYLLABLE.source + ')[\\p{L}\\p{M}\\p{N}])+';
const SPEECH_UNIT = new RegExp('(' + SYLLABLE.source + ')|(' + PRICE.source + ')|' + WORD, 'gu');

// Keep quantities and their spoken units together across clip boundaries.
// The original PRICE pattern remains in use for persisted legacy plans.
const QUANTITY = /[$€£¥￥]?\p{N}+(?:[.,]\p{N}+)*(?:块\d{1,2}(?!\d)|块钱|元购|[块元克斤两折倍个袋盒瓶口件箱份岁天年秒分%％])?/u;
const NATURAL_UNIT = new RegExp('(' + SYLLABLE.source + ')|(' + QUANTITY.source +
  ')|' + WORD + "(?:['’]" + WORD + ')*', 'gu');

function numberSeconds(token: string, cjk: boolean): number {
  const [price, cents] = token.split(/块/u);
  const [whole, decimal] = price.replace(/[^\d.]/gu, '').split('.');
  if (!whole) return token.length / 4.2;
  if (!cjk) {
    const quantity = whole.length < 3 ? 1 : Math.min(whole.length, 6);
    const currency = /[$€£¥￥%]/u.test(token) ? 1 : 0;
    return (quantity + currency + (decimal ? 1 + decimal.length : 0)) / 2.4;
  }
  // Chinese integers add spoken place values (tens, hundreds, ...). Count a
  // run of interior zeroes once and keep the original spelling for captions.
  const integer = whole.length > 5 || whole.startsWith('0') ? whole.length
    : whole.replace(/0+$/u, '').replace(/0+/gu, '0').length +
      whole.slice(0, -1).replace(/0/gu, '').length - (/^1\d$/u.test(whole) ? 1 : 0);
  const unit = /[%％]$/u.test(token) ? 3
    : token.match(/\p{Script=Han}/gu)?.length ?? Number(/[¥￥$€£]/u.test(token));
  const fraction = cents && /^\d+$/u.test(cents) ? cents.length : 0;
  return (integer + unit + (decimal ? decimal.length + 1 : 0) + fraction) / 4.2;
}

function pauseSeconds(text: string): number {
  if (/[。！？.!?…][”’")）]*\s*$/u.test(text)) return 0.12;
  return /[、，；,:;：][”’")）]*\s*$/u.test(text) ? 0.06 : 0;
}

// Keep whitespace and punctuation attached to the preceding word so joining the
// fragments of a split turn reproduces the exact original text.
function speechUnits(turn: number, speaker: string, text: string, smart: boolean): Unit[] {
  const words = [...text.matchAll(smart ? NATURAL_UNIT : SPEECH_UNIT)];
  const cjk = SYLLABLE.test(text);
  return words.map((word, i) => {
    const part = text.slice(i === 0 ? 0 : word.index, words[i + 1]?.index);
    const spoken = word[2]
      ? smart ? numberSeconds(word[2], cjk) : word[2].length / 4.2
      : word[1] ? 1 / 4.2 : 1 / 2.4;
    // Keep the existing weights for fixed and saved timelines. At 5.6 spoken
    // syllables/s, brief punctuation and speaker changes average about 5.2/s.
    const pause = smart ? pauseSeconds(part) : 0;
    const scale = word[1] || (word[2] && cjk) ? 4.2 / 5.6 : 2.4 / 2.8;
    return { turn, speaker, text: part, seconds: spoken + pause, adSeconds: spoken * scale + pause };
  });
}

/** Use the same price, punctuation and turn costs for Pilot-authored freeform beats. */
export function estimateDramaSpeechSeconds(lines: readonly string[]): number {
  return lines.reduce((sum, text, i) => sum + (i ? 0.1 : 0) +
    speechUnits(i, '', text, true).reduce((total, unit) => total + unit.adSeconds, 0), 0);
}

function speechSeconds(units: Unit[]): number {
  return units.reduce((sum, unit) => sum + unit.seconds, 0);
}

// Prefer a change of speaker, then a clause boundary near the target time.
function cutIndex(units: Unit[], remaining: number, target: number, smart: boolean): number {
  let best = 1;
  let bestCost = Infinity;
  let elapsed = 0;
  for (let i = 1; i <= units.length - remaining; i++) {
    const unit = units[i - 1];
    elapsed += unit.seconds;
    // Allow about two seconds of imbalance to finish a clause before cutting.
    const penalty = unit.turn !== units[i].turn ? 0 : /[。！？、，；,.!?;…]/u.test(unit.text) ? 0.4 : 2.5;
    // Avoid saving a clause at the cost of overloading a later clip.
    const ceiling = Math.max(10, target);
    const excess = Math.max(0, elapsed - ceiling, target * (remaining + 1) - elapsed - remaining * ceiling);
    const cost = Math.abs(target - elapsed) + penalty + (smart ? 3 * excess : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = i;
    }
  }
  return best;
}

function timedLines(units: Unit[], durationSec: number): Line[] {
  const lines: Line[] = [];
  const total = speechSeconds(units);
  let elapsed = 0;
  for (const [i, unit] of units.entries()) {
    if (unit.turn !== units[i - 1]?.turn) {
      const startSec = Number((0.1 + (durationSec - 0.2) * elapsed / total).toFixed(3));
      lines.push({ speaker: unit.speaker, text: unit.text, startSec, ...(unit.offscreen && { offscreen: true }) });
    } else {
      lines[lines.length - 1].text += unit.text;
    }
    elapsed += unit.seconds;
  }
  return lines;
}

/** Re-time an existing shot for two provider clips without changing the saved plan. */
export function splitDramaDialogue(lines: readonly Line[], totalSec: number, firstSec: number): [Line[], Line[]] {
  if (!Number.isFinite(totalSec) || !(firstSec > 0 && firstSec < totalSec)) {
    throw new RangeError('Both dialogue clips must have a positive duration.');
  }
  const secondSec = totalSec - firstSec;
  const words = new Intl.Segmenter('zh', { granularity: 'word' });
  const units: Unit[] = [];
  for (const [turn, { speaker, text, offscreen }] of lines.entries()) {
    if (!text.trim()) continue;
    const previous = units.at(-1);
    if (previous && previous.speaker !== speaker) previous.seconds += 0.1;
    const parts = speechUnits(turn, speaker, text, true);
    if (!parts.length) parts.push({ turn, speaker, text, seconds: 0.1, adSeconds: 0.1 });
    // A speech unit can be a single syllable. Only cut at boundaries shared
    // by the word segmenter and the quantity-aware speech tokenizer.
    const boundaries = new Set(Array.from(words.segment(text), word => word.index));
    let offset = 0;
    for (const part of parts) {
      const last = units.at(-1);
      if (last?.turn === turn && (!boundaries.has(offset) || /[\p{L}\p{N}][-‐‑]$/u.test(last.text))) {
        last.text += part.text;
        last.seconds += part.adSeconds;
      } else {
        units.push({ ...part, seconds: part.adSeconds, ...(offscreen && { offscreen: true }) });
      }
      offset += part.text.length;
    }
  }
  if (!units.length) return [[], []];
  if (units.every(unit => lines[unit.turn].startSec >= firstSec)) return [[], timedLines(units, secondSec)];

  // Compare candidate boundaries in seconds on the requested timeline, so
  // a 4+5 split gives the second clip more speech than the first.
  const total = speechSeconds(units);
  let elapsed = 0;
  let cut = units.length;
  let best = Infinity;
  for (let i = 1; i < units.length; i++) {
    const unit = units[i - 1];
    elapsed += unit.seconds;
    const penalty = unit.turn !== units[i].turn ? 0 : pauseSeconds(unit.text) ? 0.4 : 1.8;
    const cost = Math.abs(totalSec * elapsed / total - firstSec) + penalty;
    if (cost < best) {
      best = cost;
      cut = i;
    }
  }
  return [timedLines(units.slice(0, cut), firstSec), timedLines(units.slice(cut), secondSec)];
}

function schedule(section: Section, sectionIndex?: number, smart = false): Shot[] {
  const shots: Shot[] = [];
  let { seconds, units } = section;
  for (let count = Math.ceil(seconds / 10); count > 0; count--) {
    const total = speechSeconds(units);
    const cut = count === 1 ? units.length : cutIndex(units, count - 1, total / count, smart);
    const spoken = units.slice(0, cut);
    const ideal = units.length >= count ? Math.round(seconds * speechSeconds(spoken) / total) : Math.round(seconds / count);
    const durationSec = Math.max(4, seconds - 10 * (count - 1), Math.min(10, seconds - 4 * (count - 1), ideal));
    shots.push({ durationSec, lines: timedLines(spoken, durationSec), ...(sectionIndex && { sectionIndex }) });
    units = units.slice(cut);
    seconds -= durationSec;
  }
  return shots;
}

// The script suggests pacing. Leave room for staging and a final reaction,
// retaining modest extra time for a gesture but never padding an entire ad.
function suggestedSeconds(section: Section, final: boolean, brisk: boolean): number {
  if (!section.units.length) return Math.min(10, Math.max(4, Math.round(section.seconds)));
  const staging = (section.visual ? 0.5 : 0.25) + (final ? (brisk ? 0.25 : 0.5) : 0);
  const minimum = Math.max(4, Math.ceil(speechSeconds(section.units) + staging - 1e-6));
  if (brisk) return minimum;
  const suggested = Math.round(section.seconds);
  return suggested >= minimum && suggested <= minimum + 2 && suggested <= Math.ceil(minimum / 10) * 10
    ? suggested : minimum;
}

function planNaturalShots(plan: DramaScriptPlan, units: Unit[], sections: Section[], limit: number, brisk: boolean): Shot[] {
  const structured = sections.find(section => section.units.length)?.units[0] === units[0] &&
    sections.every(section => section.units.length || section.visual);
  if (structured) {
    const parts = sections.map((section, i) => ({
      units: section.units, seconds: suggestedSeconds(section, i === sections.length - 1, brisk),
    }));
    const count = parts.reduce((sum, part) => sum + Math.ceil(part.seconds / 10), 0);
    if (count <= limit) return parts.flatMap((part, i) => schedule(part, i + 1, true));
    plan.warnings.push('overflow');
  } else if (sections.length && !plan.warnings.includes('timing')) {
    plan.warnings.push('timing');
  }
  const seconds = suggestedSeconds({ seconds: 0, units }, true, brisk);
  if (seconds > limit * 10) {
    if (!plan.warnings.includes('overflow')) plan.warnings.push('overflow');
    plan.warnings.push('dense');
  }
  return schedule({ seconds: Math.min(seconds, limit * 10), units }, undefined, true);
}

export function planDramaScript(
  script: string,
  maxShots = 6,
  mode?: DramaTimelineMode,
): DramaScriptPlan {
  const smart = mode !== 'legacy';
  const current = smart && mode !== 'smart-v1';
  const plan: DramaScriptPlan = {
    timingMode: 'smart', canUseOriginal: false, roles: [], turns: 0, warnings: [], shots: [],
  };
  const limit = Number.isFinite(maxShots) ? Math.max(1, Math.floor(maxShots)) : 6;
  const sections: Section[] = [];
  const units: Unit[] = [];
  let unparsed = false;
  let totalHint: number | undefined;
  for (const raw of script.split(/\r\n?|\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    const total = current && TOTAL.exec(line);
    if (total) {
      if (totalHint !== undefined || !Number.isFinite(Number(total[1]))) {
        if (!plan.warnings.includes('timing')) plan.warnings.push('timing');
      } else totalHint = Number(total[1]);
      continue;
    }
    const marker = current ? matchSectionHeader(line) : SECTION.exec(line);
    if (marker) {
      const seconds = Number(marker[1]);
      const total = (plan.requestedSec ?? 0) + seconds;
      if (smart && !Number.isFinite(total)) {
        if (!plan.warnings.includes('timing')) plan.warnings.push('timing');
        continue;
      }
      sections.push({ seconds, units: [] });
      plan.requestedSec = total;
      continue;
    }
    const section = sections.at(-1);
    if (/^[（(][^（）()]*[）)]$/u.test(line)) {
      if (section) section.visual = true;
      continue;
    }
    const match = /^([^：:]{1,64})[:：]\s*(.+)$/u.exec(line);
    if (match && META.test(match[1].trim())) {
      if (section) section.visual = true;
      continue;
    }
    const speaker = match && (smart ? dramaSpeakerName(match[1]) : speakerSubject(match[1]));
    if (!match || !speaker) {
      unparsed = true;
      continue;
    }
    const words = speechUnits(plan.turns, speaker, match[2], smart);
    if (!words.length) unparsed = true;
    plan.turns++;
    const offscreen = smart ? isDramaVoiceOnly(match[1]) : OFFSCREEN_CUE.test(match[1]) || VOICE_OVER.test(speaker);
    if (!offscreen && !plan.roles.includes(speaker)) {
      plan.roles.push(speaker);
    }
    const previous = (section?.units ?? units).at(-1);
    if (smart && previous && previous.speaker !== speaker) {
      previous.seconds += 0.1;
      previous.adSeconds += 0.1;
    }
    for (const word of words) {
      // The same actor can alternate between visible speech and voice-over.
      // Tag the whole turn so a cut inside a sentence retains its delivery.
      if (current && offscreen) word.offscreen = true;
      units.push(word);
      section?.units.push(word);
    }
  }

  if (!sections.length && totalHint !== undefined) {
    sections.push({ seconds: totalHint, units });
    plan.requestedSec = totalHint;
  }
  if (smart && sections.length) {
    plan.requestedSections = sections.map(section => section.seconds);
    plan.requestedSec = Number(plan.requestedSec?.toFixed(2));
  }
  plan.canUseOriginal = current && !unparsed && !plan.warnings.length && units.length > 0 &&
    sections.find(s => s.units.length)?.units[0] === units[0] &&
    sections.every(s => (s.units.length || s.visual) && Number.isInteger(s.seconds) && s.seconds >= 4) &&
    sections.reduce((count, s) => count + Math.ceil(s.seconds / 10), 0) <= limit;
  if (mode === 'original' && !plan.canUseOriginal) {
    throw new Error('Original timing requires complete timed sections of at least 4 whole seconds within the clip limit.');
  }
  if (plan.canUseOriginal && mode !== 'smart') {
    plan.timingMode = 'original';
    if (sections.some(s => s.units.reduce((sum, unit) => sum + unit.adSeconds, 0) > s.seconds + 1e-6)) {
      plan.warnings.push('dense');
    }
    plan.shots = sections.flatMap((section, i) => schedule(section, i + 1, true));
    return plan;
  }
  if (unparsed || !units.length) {
    if (sections.length && !plan.warnings.includes('timing')) plan.warnings.push('timing');
    return plan;
  }
  if (smart) {
    if (current) {
      if (sections.length && !plan.canUseOriginal && !plan.warnings.length) plan.warnings.push('timing');
      // Sections reference these same units. Preserve their boundaries when possible.
      for (const unit of units) unit.seconds = unit.adSeconds;
    }
    plan.shots = planNaturalShots(plan, units, sections, limit, current);
    return plan;
  }
  // Retain the original scheduling and token weights for persisted plans.
  if (sections.length) {
    const valid = sections[0].units[0] === units[0] && sections.every(s =>
      s.units.length && Number.isInteger(s.seconds) && s.seconds >= 4);
    const count = sections.reduce((sum, s) => sum + Math.ceil(s.seconds / 10), 0);
    if (!valid) plan.warnings.push('timing');
    if (count > limit) plan.warnings.push('overflow');
    if (!plan.warnings.length) {
      if (sections.some(s => speechSeconds(s.units) > s.seconds + 1e-6)) plan.warnings.push('dense');
      plan.shots = sections.flatMap((section, i) => schedule(section, i + 1));
      return plan;
    }
  }
  const natural = speechSeconds(units);
  const seconds = Math.max(4, Math.ceil(natural - 1e-6));
  if (seconds > limit * 10) {
    if (!plan.warnings.includes('overflow')) plan.warnings.push('overflow');
    plan.warnings.push('dense');
  }
  plan.shots = schedule({ seconds: Math.min(seconds, limit * 10), units });
  return plan;
}
