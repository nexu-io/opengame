import { readFileSync } from 'node:fs';

export type PersonalAgentLang =
  | 'en'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'de'
  | 'fr'
  | 'ru'
  | 'es'
  | 'pt'
  | 'it'
  | 'tr';

type BriefLocaleTemplate = {
  approvalTitle: string;
  approvalBodyWithPreview: string;
  approvalBodyDefault: string;
  approvalBadge: string;
  approvalTimestamp: string;
  approvalAction: string;
  publishTitle: string;
  publishBodyWithPreview: string;
  publishBodyDefault: string;
  publishBadge: string;
  publishTimestamp: string;
  publishAction: string;
  draftTitle: string;
  draftBodyDefault: string;
  draftBadge: string;
  draftTimestamp: string;
  draftAction: string;
  defaultPrompt: string;
  focusPrompt: string;
  defaultTitle: string;
  focusTitle: string;
  defaultBody: string;
  focusBody: string;
  sparkBadge: string;
  sparkTimestamp: string;
  sparkAction: string;
  scheduleTitle: string;
  scheduleBody: string;
  scheduleBadge: string;
  scheduleTimestamp: string;
  scheduleAction: string;
};

type DigestLocaleTemplate = {
  empty: string;
  preferencesOne: string;
  preferencesMany: string;
  prefSeparator: string;
  focus: string;
  focusSeparator: string;
  sessions: string;
  quoteOpen: string;
  quoteClose: string;
  sessionSeparator: string;
  joiner: string;
};

type PersonalAgentRuntimeMessages = {
  stepDispatchTitled: string;
  stepDispatchDefault: string;
  stepSessions: string;
  stepMemory: string;
  stepPublish: string;
  stepSchedule: string;
  stepRecallUnified: string;
  stepHistory: string;
  stepCompact: string;
  memoryJoiner: string;
  chatRemembered: string;
  chatThanks: string;
  chatBrainstorm: string;
  chatParallel: string;
  chatDefaultDisplayName: string;
  chatCapabilities: string;
  chatGreeting: string;
  helpTitle: string;
  helpBody: string;
  helpCloudLabel: string;
  helpGithubLabel: string;
  compactTitle: string;
  compactNothing: string;
  compactModeLlm: string;
  compactModeFallback: string;
  compactPromotedSuffix: string;
  compactDone: string;
  recallDefaultScope: string;
  recallTitle: string;
  recallEmpty: string;
  recallSectionMemories: string;
  recallSectionSessions: string;
  recallSectionChapters: string;
  recallSectionMessages: string;
  scheduleManualHint: string;
  scheduleCreated: string;
  personaUpdated: string;
  clarifyTask: string;
  continueInBackground: string;
  startedInBackground: string;
  dryRunReply: string;
  scheduleBriefPending: string;
  scheduleBriefRunning: string;
  scheduleBriefReady: string;
  scheduleBriefCalm: string;
  scheduleBriefEmpty: string;
  scheduleBriefFocus: string;
  scheduleBriefDelivered: string;
  scheduleBriefProactiveDelivered: string;
  scheduleDispatchedBackground: string;
  scheduleDispatchedState: string;
  scheduleStartedText: string;
  scheduleFinishedState: string;
  scheduleListJoiner: string;
  schedulePresetTitles?: Record<string, string>;
  schedulePresetDescriptions?: Record<string, string>;
};

type PersonalAgentCatalog = {
  labels: {
    linkGameStudio: string;
    linkMotionStudio: string;
  };
  brainPrompt: {
    introLine: string;
    chineseNicknameLine: string;
    studiosWorkLine: string;
    clarificationRuleLine: string;
    greetingRuleLine: string;
  };
  briefs: Record<PersonalAgentLang, BriefLocaleTemplate>;
  digest: Record<PersonalAgentLang, DigestLocaleTemplate>;
  runtime: {
    zh: PersonalAgentRuntimeMessages;
    en: PersonalAgentRuntimeMessages;
  };
};

const CATALOG = JSON.parse(
  readFileSync(new URL('./messages.json', import.meta.url), 'utf8'),
) as PersonalAgentCatalog;

export const PA_LABELS = CATALOG.labels;
export const PA_BRAIN_PROMPT = CATALOG.brainPrompt;

export function paBriefMessages(lang: PersonalAgentLang): BriefLocaleTemplate {
  return CATALOG.briefs[lang];
}

export function paDigestMessages(lang: PersonalAgentLang): DigestLocaleTemplate {
  return CATALOG.digest[lang];
}

export function paRuntimeMessages(useZh: boolean): PersonalAgentRuntimeMessages {
  return useZh ? CATALOG.runtime.zh : CATALOG.runtime.en;
}

export function formatPaTemplate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : full,
  );
}
