/**
 * Builds the text of one Pilot turn input (OPEND-5966).
 *
 * The input is the user's message followed by the turn's attachment list, the turn context block naming the
 * conversation's projects (OPEND-6489) and, for a new Pilot session, the summary of the earlier conversation. Instructions written for the local Agent (hidden
 * instructions, the resource manifest, browser annotations) are not forwarded: they name local tools and
 * paths that do not exist in the Pilot sandbox.
 */
import type { PilotSessionGame, PilotTurn } from './sessions.ts';
import { CloudTurnError } from './models.ts';
import { gamePublishPath, taptapPublishInstructions } from '../../../shared/taptap-publish.ts';
import {
  complianceReasonGuidance,
  filterKnownComplianceReasons,
  isChinaStoreComplianceReason,
} from '../../../shared/game-audit-summary.ts';
import {
  isHostedPackageTarget,
  type HostedPackageTarget,
  type SuperAgentChat,
  type SuperAgentContextTag,
  type SuperAgentMessage,
  type SuperAgentResourceAttachment,
} from '../../../shared/super-agent.ts';
import { normalizeGameplayScreenshots, parseGameplayScreenshotPath, type GameCard } from '../../../shared/game-contract.ts';
import { projectMountPath, type EntryMode, type ProjectCategory, type ReferenceOwnership } from '../../../shared/agent-projects.ts';
import {
  composerTurnOptions,
  renderTurnContext,
  resolveTurnClarificationGuard,
  TURN_CONTEXT_MAX_REFERENCES,
  TURN_CONTEXT_MAX_SCREENSHOTS,
  type TurnContext,
  type TurnContextClarification,
  type TurnContextProject,
} from '../../../shared/agent-turn-context.ts';
import type { ChatProjectRecord } from '../../../src/contracts/agent-chat-projects.ts';
import {
  formatTvCanvasSummary,
  formatTvCanvasTurnContext,
  TV_CANVAS_CONTEXT_TAG,
  TV_CANVAS_SUMMARY_MAX_BYTES,
  type TvCanvasSummaryInput,
} from './tv-canvas-summary.ts';

export {
  formatTvCanvasSummary,
  formatTvCanvasTurnContext,
  TV_CANVAS_CONTEXT_TAG,
  TV_CANVAS_SUMMARY_MAX_BYTES,
  type TvCanvasSummaryInput,
};

export const HISTORY_TAG = 'opendesign_compacted_history';
export const PUBLISH_CONTEXT_TAG = 'opendesign_publish_context';

export type PilotGame = Pick<
  GameCard,
  'title' | 'description' | 'controls' | 'remixOf' | 'genre' | 'style' | 'setting' | 'orientation' | 'playableAd' | 'status' | 'updatedAt'
> & Partial<Pick<GameCard, 'cover' | 'playUrl' | 'source' | 'gameplayScreenshots' | 'selfTestVerification'>>;

/** Pilot rejects text that contains NUL characters. */
export function stripNul(text: string): string {
  return text.includes('\0') ? text.replaceAll('\0', '') : text;
}

function wrap(tag: string, body: string): string {
  return `<${tag}>\n${body}\n</${tag}>`;
}

type EntryModeContextTag = Pick<SuperAgentContextTag, 'kind'> & { designScenario?: string };
type EntryModeMessage = Pick<SuperAgentMessage, 'role'> & {
  mode?: SuperAgentMessage['mode'] | 'poster';
  contextTags?: readonly EntryModeContextTag[];
};

export type EntryModeChat = Pick<SuperAgentChat, 'projectKind'> & {
  intent?: SuperAgentChat['intent'] | 'document' | 'poster';
  messages?: readonly EntryModeMessage[];
};

const FINE_GRAINED_DESIGN_MODES = new Set<EntryMode>([
  'slides',
  'document',
  'poster',
  'website',
  'visualization',
  'research',
  'brand',
]);

function normalizeIntentToEntryMode(raw: string | undefined): EntryMode | undefined {
  switch (raw?.trim().toLowerCase()) {
    case 'game':
      return 'game';
    case 'video':
    case 'motion':
    case 'media':
      return 'motion';
    case 'design':
      return 'design';
    case 'slides':
    case 'slide':
    case 'slide-deck':
    case 'slidedeck':
    case 'deck':
    case 'ppt':
    case 'pptx':
    case 'presentation':
      return 'slides';
    case 'document':
    case 'doc':
    case 'docs':
      return 'document';
    case 'poster':
      return 'poster';
    case 'website':
    case 'web':
      return 'website';
    case 'visualization':
      return 'visualization';
    case 'coding':
      return 'coding';
    case 'research':
      return 'research';
    case 'image':
      return 'image';
    case 'audio':
      return 'audio';
    case 'brand':
      return 'brand';
    default:
      return undefined;
  }
}

function designScenarioToEntryMode(scenario: string | undefined): EntryMode | undefined {
  switch (scenario?.trim().toLowerCase()) {
    case 'deck':
    case 'slides':
    case 'slide':
    case 'slide-deck':
    case 'slidedeck':
    case 'ppt':
    case 'pptx':
    case 'presentation':
      return 'slides';
    case 'document':
    case 'doc':
    case 'docs':
      return 'document';
    case 'poster':
      return 'poster';
    case 'prototype':
    case 'web-clone':
    case 'website':
    case 'web':
      return 'website';
    case 'mobile-app':
    case 'live-artifact':
    case 'webgl':
      return 'design';
    default:
      return undefined;
  }
}

function userMessageEntryMode(message: EntryModeMessage | undefined): EntryMode | undefined {
  if (!message || message.role !== 'user') return undefined;
  const modeTag = message.contextTags?.find(tag => tag.kind === 'mode');
  const fromScenario = designScenarioToEntryMode(modeTag?.designScenario);
  if (fromScenario) return fromScenario;
  return normalizeIntentToEntryMode(message.mode);
}

function lastTaggedUserEntryMode(messages: readonly EntryModeMessage[] | undefined): EntryMode | undefined {
  if (!messages?.length) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const resolved = userMessageEntryMode(messages[i]);
    if (resolved) return resolved;
  }
  return undefined;
}

/**
 * How the user started the conversation (studio or fine-grained composer mode).
 * Preserves fine-grained modes (`slides`, `document`, `poster`, `website`, `visualization`, `coding`, `research`,
 * `image`, `audio`, `brand`) instead of flattening them to `super-agent` or coarse `design`.
 */
export function conversationEntryMode(chat: EntryModeChat): EntryMode {
  const kind = chat.projectKind;
  const intentMode = normalizeIntentToEntryMode(chat.intent);
  const lastUser = chat.messages ? [...chat.messages].reverse().find(item => item.role === 'user') : undefined;
  const latestTurnMode = userMessageEntryMode(lastUser);

  // A fine-grained mode selected explicitly on the current user turn takes precedence over coarse `design` or unset intent.
  if (latestTurnMode && latestTurnMode !== 'design') return latestTurnMode;

  if (kind === 'game' || kind === 'motion') return kind;
  if (kind === 'design') {
    if (intentMode && FINE_GRAINED_DESIGN_MODES.has(intentMode)) return intentMode;
    const priorTagged = lastTaggedUserEntryMode(chat.messages);
    if (priorTagged && FINE_GRAINED_DESIGN_MODES.has(priorTagged)) return priorTagged;
    return 'design';
  }

  if (intentMode === 'design') {
    const priorTagged = lastTaggedUserEntryMode(chat.messages);
    if (priorTagged && FINE_GRAINED_DESIGN_MODES.has(priorTagged)) return priorTagged;
    return 'design';
  }
  if (intentMode) return intentMode;

  if (latestTurnMode) return latestTurnMode;
  return lastTaggedUserEntryMode(chat.messages) ?? 'super-agent';
}

/** The composer options the user sent with this turn's message (genre, style, layout and the like). */
export function turnOptions(turn: PilotTurn): SuperAgentContextTag[] {
  const message = turn.chat.messages.find(item => item.role === 'user' && item.id === turn.turnUserMessageId);
  return composerTurnOptions(message);
}

/** One conversation project as the turn context lists it; `game` is its card, when it could be read. */
export type PilotContextProject = {
  record: ChatProjectRecord;
  game?: PilotGame;
  /** Optional display title for non-game projects (Design / Motion). */
  title?: string;
  /** Design scenario (`slides | document | poster | prototype` or Studio scenario ID like `deck` / `document` / `poster` / `image`). */
  scenario?: string;
  /** Explicit reference ownership for read-only (`access === 'ro'`) mounts. */
  ownership?: ReferenceOwnership;
  /** Optional lifecycle status for non-game projects. */
  status?: string;
  /** Optional description for non-game projects. */
  description?: string;
};

const GAME_PLAY_ASSET_URL_RE = /^\/(?:motion-api|cloud-api|api)\/games\/[^/]+\/play\/(?:\.publication\/[^/]+\/)?(assets\/[^?#]+)$/;

/** Map a Design Studio scenario or L4 category name to a Design `ProjectCategory` value. */
export function resolveDesignProjectCategory(
  scenario: string | undefined,
): Extract<ProjectCategory, 'slides' | 'document' | 'poster' | 'prototype'> {
  const normalized = scenario?.trim().toLowerCase();
  if (
    normalized === 'slides'
    || normalized === 'slide'
    || normalized === 'slide-deck'
    || normalized === 'slidedeck'
    || normalized === 'deck'
    || normalized === 'ppt'
    || normalized === 'pptx'
    || normalized === 'presentation'
  ) return 'slides';
  if (normalized === 'document' || normalized === 'doc' || normalized === 'docs') return 'document';
  if (normalized === 'poster' || normalized === 'image' || normalized === 'design-image') return 'poster';
  return 'prototype';
}

function projectCategory({ record, scenario }: PilotContextProject): ProjectCategory {
  if (record.studio === 'design') return resolveDesignProjectCategory(scenario ?? (record as { scenario?: string }).scenario);
  return record.studio;
}

function referenceOwnership({ record, game, ownership }: PilotContextProject): ReferenceOwnership {
  if (ownership === 'owned' || ownership === 'public_snapshot') return ownership;
  const recorded = (record as { ownership?: unknown }).ownership;
  if (recorded === 'owned' || recorded === 'public_snapshot') return recorded;
  if (game?.source && game.source !== 'mine') return 'public_snapshot';
  return 'owned';
}

/** Extract a safe project-relative `assets/...` path from either a raw relative cover or a Studio `/play/` cover URL. */
function relativeGameCoverPath(game: PilotGame | undefined): string | null {
  const raw = game?.cover;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const direct = parseGameplayScreenshotPath(raw);
  if (direct) return direct;
  if (typeof game?.playUrl === 'string' && game.playUrl.includes('/play/')) {
    const base = game.playUrl.replace(/index\.html(?:[?#].*)?$/, '');
    if (base && raw.startsWith(base)) {
      const stripped = parseGameplayScreenshotPath(raw.slice(base.length).replace(/[?#].*$/, ''));
      if (stripped) return stripped;
    }
  }
  const match = GAME_PLAY_ASSET_URL_RE.exec(raw.trim());
  return match ? parseGameplayScreenshotPath(match[1]) : null;
}

function projectScreenshots(game: PilotGame | undefined): string[] {
  if (!game) return [];
  const cover = relativeGameCoverPath(game);
  const candidates = [...(cover ? [cover] : []), ...(game.gameplayScreenshots ?? [])];
  if (!candidates.length) return [];
  return normalizeGameplayScreenshots(candidates).slice(0, TURN_CONTEXT_MAX_SCREENSHOTS);
}

function contextProject(item: PilotContextProject): TurnContextProject {
  const { record, game } = item;
  const screenshots = projectScreenshots(game);
  const status = game?.status ?? item.status;
  const description = game?.description ?? item.description;
  return {
    studio: record.studio,
    category: projectCategory(item),
    id: record.projectId,
    title: game?.title || item.title || record.projectId,
    ...(record.shelfProjectId
      ? {
          mount: {
            path: projectMountPath(record.projectId, record.access),
            writable: record.access === 'rw',
            ...(record.access === 'ro' ? { ownership: referenceOwnership(item) } : {}),
          },
        }
      : {}),
    ...(status ? { status } : {}),
    ...(game?.selfTestVerification?.outcome ? { selfTest: game.selfTestVerification.outcome } : {}),
    ...(game?.controls ? { controls: game.controls } : {}),
    ...(screenshots.length ? { screenshots } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * Resolves the optional L4 `<clarification>` guard for a cloud Pilot turn.
 * Emits `forbid` on evals, failFastOnApproval, hard-locked direct turns, coding, publish turns,
 * active/referenced projects, attachments, compaction, or follow-up turns;
 * emits `no_card` when the client cannot render Choice Cards (with no hard-forbid lock);
 * omits the tag (`undefined`) on card-capable Turn 1.
 */
export function resolveCloudTurnClarification(
  turn: PilotTurn,
  options: {
    hasActiveOrReferencedProjects: boolean;
    hasAttachments: boolean;
    hasPublishSelection: boolean;
    hasCompactedHistory?: boolean;
    failFastOnApproval?: boolean;
    supportsChoiceCard?: boolean;
  },
): TurnContextClarification | undefined {
  const messages = turn.chat.messages;
  const turnIdx = turn.turnUserMessageId
    ? messages.findIndex(item => item.role === 'user' && item.id === turn.turnUserMessageId)
    : -1;
  const turnUserMessage = turnIdx >= 0
    ? messages[turnIdx]
    : [...messages].reverse().find(item => item.role === 'user');
  const priorMessages = turnIdx >= 0
    ? messages.slice(0, turnIdx)
    : messages.slice(0, Math.max(0, messages.length - 1));
  const isDirectTrack =
    turnUserMessage?.clarification === 'forbid'
    || (
      turnUserMessage?.clarification !== 'no_card'
      && (
        turnUserMessage?.interactionTrack === 'direct'
        || (!turnUserMessage?.interactionTrack && turn.chat.interactionTrack === 'direct')
      )
    );
  const supportsChoiceCard =
    options.supportsChoiceCard !== undefined
      ? options.supportsChoiceCard
      : turnUserMessage?.supportsChoiceCard === true
        && turnUserMessage?.interactionTrack === 'creative-align';
  return resolveTurnClarificationGuard({
    isEval: Boolean(turn.chat.remote?.evalSkillsVersion),
    failFastOnApproval: Boolean(options.failFastOnApproval),
    isDirectTrack,
    isCoding: turn.chat.intent === 'coding' || turnUserMessage?.mode === 'coding',
    isPublishTurn: options.hasPublishSelection,
    hasActiveOrReferencedProjects: options.hasActiveOrReferencedProjects,
    hasAttachments: options.hasAttachments,
    hasCompactedHistory: Boolean(options.hasCompactedHistory || turn.chat.compactedSummary?.trim()),
    isFollowUpTurn: priorMessages.some(item => item.role === 'assistant' || item.role === 'user'),
    supportsChoiceCard,
  });
}

/**
 * The `<opendesign_turn_context>` block of one turn: the active project, then the other projects of the
 * conversation, which the block lists by ID.
 */
export function formatTurnContext(
  entryMode: EntryMode,
  active: PilotContextProject | undefined,
  others: readonly PilotContextProject[],
  options: readonly SuperAgentContextTag[] = [],
  clarification?: TurnContextClarification,
  /** The sandbox folder of the conversation's outputs project and how it is mounted (OPEND-6755). */
  outputs?: TurnContext['outputs'],
): string {
  return renderTurnContext({
    entryMode,
    ...(clarification ? { clarification } : {}),
    ...(options.length ? { options } : {}),
    ...(outputs ? { outputs } : {}),
    ...(active ? { active: contextProject(active) } : {}),
    references: others.slice(0, TURN_CONTEXT_MAX_REFERENCES).map(contextProject),
  });
}

/** Read the selection from this user message only. A publish turn has one selected game. */
export function publishTurnAttachment(turn: PilotTurn) {
  const attachments = turn.chat.messages.find(item => item.role === 'user' && item.id === turn.turnUserMessageId)?.attachments;
  const selections = attachments?.filter(item => item.publishTarget !== undefined);
  if (!selections?.length) return undefined;
  if (selections.length !== 1 || selections[0].kind !== 'game-project') throw invalidPublishSelection();
  return selections[0];
}

function invalidPublishSelection() {
  return new CloudTurnError(409, 'publish_selection_mismatch', 'Reopen Publish on the selected game and try again.');
}

const channelGuides: Record<HostedPackageTarget, { file: string; guidance: string }> = {
  crazygames: {
    file: 'crazygames.md',
    guidance: 'Start new games with ad-free Basic Launch. Studio builds the ZIP. The user tests it in CrazyGames QA Tool, unzips it and uploads the folder with index.html at the root in the Developer Portal, then submits for review.',
  },
  xiaohongshu: {
    file: 'xiaohongshu-minitool.md',
    guidance: 'Check offline local assets, Chrome 61 / ES2017 code, externalized scripts, allowed file types and the 8 MB ZIP limit. Studio builds the ES2017 package. The user uploads it to Builder Hub, tests on a device and submits for review.',
  },
  openpaas: {
    file: 'openpaas-runtime3.md',
    guidance: 'Keep the Runtime 3 CommonJS port under openpaas-minigame/. Load ./openpaas-ads-bridge.js first in main.js. Run mock-sud-test.js before recording a successful port-report.json. Studio supplies the generated bridge and ad configuration. The user configures ad units in Studio, signs the package in PinK, uploads it in the OpenPaaS console, tests via HelloPinK and submits for review.',
  },
  playgama: {
    file: 'playgama.md',
    guidance: 'Check root index.html, relative ASCII asset paths and semantic ad placements. Studio injects Playgama Bridge SDK v2 and playgama-bridge-config.json. The user uploads the ZIP, verifies ads and pause/mute behavior in Playgama QA Tool and submits in the developer console.',
  },
};

const packageChecks = ['Entry', 'Zip entry layout', 'Package size', 'File count', 'File names', 'Pure-ASCII filenames',
  'Relative paths', 'Local files', 'External resources', 'Dynamic code', 'ES modules', 'ES2017', 'Inline event handlers',
  'Inline scripts', 'Cold start size', 'Text budget', 'Uncompressed size', 'Unsupported files', 'Playgama Bridge SDK',
  'Runtime 3 entry', 'OpenPaaS Ads bridge', 'CrazyGames SDK v3'];

/** Build instructions from the hosted channel contract and verified mount. Browser-authored prompts never enter it. */
export async function pilotPublishInstructions(
  selection: SuperAgentResourceAttachment | undefined, game: PilotSessionGame | undefined,
  origin: string | undefined, orientation: PilotGame['orientation'], readRevision?: (projectId: string) => Promise<string | undefined>,
) {
  if (!selection) return undefined;
  const { id, publishTarget: target, publishAction: action, versionId: revision } = selection;
  if (game?.gameId !== id || (revision !== undefined &&
    (typeof revision !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(revision)))) throw invalidPublishSelection();
  if (target === 'taptap' && action === undefined && origin) return taptapPublishInstructions(id, origin, revision, orientation);
  if (target === 'compliance') {
    if (!game.shelfProjectId || (action !== 'fix' && action !== 'remake')) throw invalidPublishSelection();
    if (revision && await readRevision?.(game.shelfProjectId).catch(() => undefined) !== revision) {
      throw new CloudTurnError(409, 'publish_revision_changed', 'The selected revision is no longer current or could not be verified. Open the current game revision before requesting edits.');
    }
    const reasons = filterKnownComplianceReasons(selection.publishChecks);
    const chinaStore = selection.publishChinaStore === true || reasons.some(isChinaStoreComplianceReason);
    const guidanceLines = reasons
      .map(reason => {
        const guidance = complianceReasonGuidance(reason);
        return guidance ? `- ${reason}: ${guidance}` : null;
      })
      .filter((line): line is string => Boolean(line));
    if (action === 'fix') {
      return [
        `Use the game Skill reference references/game-original-remake.md (Audit-first triage Yellow path) to perform a surgical in-place compliance fix on game ${id}${revision ? ` at revision ${revision}` : ''}.`,
        `Compliance audit scope: chinaStore=${chinaStore ? 'true' : 'false'}.`,
        ...(reasons.length
          ? [`Studio compliance audit flagged these specific rules: ${reasons.join(', ')}.`, ...guidanceLines]
          : []),
        `First call opendesign_verify(studio="game", projectId="${id}", verifier="compliance", params={triage:true, chinaStore:${chinaStore}}) to inspect the exact failing rules, file paths, and details before editing.`,
        'Edit ONLY the mounted game files required to resolve those failing findings. Do NOT rewrite core gameplay and do NOT replace the creator’s working art assets.',
        `After editing, run opendesign_verify(studio="game", projectId="${id}", verifier="validate") AND re-run opendesign_verify(studio="game", projectId="${id}", verifier="compliance", params={triage:true, chinaStore:${chinaStore}}) until passed is true with zero remaining reasons.`,
        `Then call opendesign_project_write(action="set_status", studio="game", projectId="${id}", status="ready") and reply with the updated revision, passed status, and remaining reasons.`,
      ].join('\n');
    }
    return [
      `Use the game Skill reference references/game-original-remake.md for a Clean-Room Original Remake based on game ${id}${revision ? ` at revision ${revision}` : ''}.`,
      `Compliance audit scope: chinaStore=${chinaStore ? 'true' : 'false'}.`,
      ...(reasons.length
        ? [`Studio compliance audit flagged these risks: ${reasons.join(', ')}.`, ...guidanceLines]
        : []),
      `NEVER overwrite or edit game ${id} in place: treat it as read-only reference, create a fresh detached clean project via opendesign_project_write(action="create", studio="game", requestId=..., title=..., prompt=...) copying zero template files, and preserve any intentional user theme/balance edits and original user-uploaded assets.`,
      `Complete all 5 stages end-to-end in this run: author decoupled clean code and original art/audio in the new project's mounted directory, save assets/cover.png and call opendesign_studio_action(studio="game", projectId=newId, action="capture_cover") BEFORE finalizing provenance, call opendesign_verify(studio="game", projectId=newId, verifier="compliance", params={chinaStore:${chinaStore}}) to obtain server fileDigests (covering assets/cover.png) and write provenance.json, then re-run opendesign_verify(studio="game", projectId=newId, verifier="compliance", params={chinaStore:${chinaStore}}) until passed is true (zero skipped pillars), write that passing markdownReport to COMMERCIAL_AUDIT.md, run opendesign_verify(studio="game", projectId=newId, verifier="validate"), and set status to ready via opendesign_project_write(action="set_status", studio="game", projectId=newId, status="ready").`,
      'State clearly that automated compliance checks are technical pre-submission aids rather than legal advice.',
    ].join('\n');
  }
  if (!game.shelfProjectId || !isHostedPackageTarget(target) || !(action === 'fix' || (target === 'crazygames' && (action === 'guide' || action === 'sdk')))) {
    throw invalidPublishSelection();
  }
  if (revision && action !== 'guide' && await readRevision?.(game.shelfProjectId).catch(() => undefined) !== revision) {
    throw new CloudTurnError(409, 'publish_revision_changed', 'The selected revision is no longer current or could not be verified. Open the current game revision before requesting edits.');
  }
  const guide = channelGuides[target];
  const reported = selection.publishChecks;
  const checks = Array.isArray(reported) ? packageChecks.filter(label => reported.includes(label)) : [];
  return [
    `Use the publish Skill reference references/${guide.file} for the selected game ${id}${revision ? ` at revision ${revision}` : ''}.`,
    ...(origin ? [`Selected preview: ${origin}${gamePublishPath(id, 'play/', revision)}. Inspect this revision for the handoff.`] : []),
    action === 'guide' ? 'Explain the manual submission steps for this selected build. Keep the game files as they are.'
      : action === 'sdk' ? 'The user requested CrazyGames SDK v3 integration. Confirm Basic Launch has passed before enabling live ads. For Full Launch wire SDK.init(), loading and gameplay events, platform mute and ad callbacks with a graceful fallback.'
      : 'Inspect the mounted source and fix reproducible package blockers while preserving gameplay and original assets.',
    ...(action === 'fix' && checks.length ? [`Studio flagged these checks: ${checks.join(', ')}. Verify them against the game files.`] : []),
    guide.guidance,
    ...(action !== 'guide' ? ['Edit only the selected game in its mounted directory. Verify the edits with the available game validation and playtest tools. Studio packages the resulting revision.'] : []),
    'Use the mounted Skill and the tools listed for this turn. If a package or platform check is unavailable, name it and give the user the corresponding Studio download and manual console step. Leave account access, external uploads and submission to the user.',
  ].join('\n');
}

export type PilotInputParts = {
  /** The user's message exactly as sent. */
  text: string;
  /** The turn's attachment list (OPEND-6095); omitted when the turn has none. */
  attachments?: string;
  /** Server-generated instructions for this publish turn. */
  publishInstructions?: string;
  /** The turn's `<opendesign_turn_context>` block. */
  turnContext?: string;
  /** Optional compact TV canvas summary (<= 250 UTF-8 bytes); fail-open when no TV canvas is attached. */
  tvCanvas?: TvCanvasSummaryInput | string | null;
  /** Summary of the earlier conversation; only for a new Pilot session. */
  summary?: string;
};

/** The text sent as one Pilot input. */
export function buildPilotInput({ text, attachments, turnContext, tvCanvas, publishInstructions, summary }: PilotInputParts): string {
  const blocks = [stripNul(text)];
  if (attachments) blocks.push(stripNul(attachments));
  if (turnContext) blocks.push(stripNul(turnContext));
  const tvBlock = formatTvCanvasTurnContext(tvCanvas);
  if (tvBlock) blocks.push(tvBlock);
  const publish = stripNul(publishInstructions ?? '').trim();
  if (publish) {
    blocks.push(publish.startsWith(`<${PUBLISH_CONTEXT_TAG}>`) ? publish : wrap(PUBLISH_CONTEXT_TAG, publish));
  }
  const history = stripNul(summary ?? '').trim();
  if (history) {
    blocks.push(wrap(HISTORY_TAG, `Earlier messages in this conversation were compacted into this summary:\n${history}`));
  }
  return blocks.join('\n\n');
}
