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
import { isHostedPackageTarget, type HostedPackageTarget, type SuperAgentResourceAttachment } from '../../../shared/super-agent.ts';
import { type SuperAgentChat } from '../../../shared/super-agent.ts';
import { normalizeGameplayScreenshots, parseGameplayScreenshotPath, type GameCard } from '../../../shared/game-contract.ts';
import { projectMountPath, type EntryMode, type ProjectCategory, type ReferenceOwnership } from '../../../shared/agent-projects.ts';
import {
  renderTurnContext,
  resolveTurnClarificationGuard,
  TURN_CONTEXT_MAX_REFERENCES,
  TURN_CONTEXT_MAX_SCREENSHOTS,
  type TurnContextClarification,
  type TurnContextProject,
} from '../../../shared/agent-turn-context.ts';
import type { ChatProjectRecord } from '../../../src/contracts/agent-chat-projects.ts';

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

/** How the user started the conversation: the studio of its project, else the mode it was created in. */
export function conversationEntryMode(chat: Pick<SuperAgentChat, 'projectKind' | 'intent'>): EntryMode {
  const kind = chat.projectKind;
  if (kind === 'game' || kind === 'motion' || kind === 'design') return kind;
  return chat.intent === 'game' ? 'game' : chat.intent === 'video' ? 'motion' : chat.intent === 'design' ? 'design' : 'super-agent';
}

/** The composer options the user sent with this turn's message (genre, style, layout and the like). */
export function turnOptions(turn: PilotTurn): string[] {
  const message = turn.chat.messages.find(item => item.role === 'user' && item.id === turn.turnUserMessageId);
  return (message?.contextTags ?? []).filter(tag => tag.kind === 'param').map(tag => tag.label);
}

/** One conversation project as the turn context lists it; `game` is its card, when it could be read. */
export type PilotContextProject = {
  record: ChatProjectRecord;
  game?: PilotGame;
  /** Optional display title for non-game projects (Design / Motion). */
  title?: string;
  /** Design scenario (`slides | poster | prototype` or Studio scenario ID like `deck` / `image`). */
  scenario?: string;
  /** Explicit reference ownership for read-only (`access === 'ro'`) mounts. */
  ownership?: ReferenceOwnership;
  /** Optional lifecycle status for non-game projects. */
  status?: string;
  /** Optional description for non-game projects. */
  description?: string;
};

const GAME_PLAY_ASSET_URL_RE = /^\/(?:motion-api|cloud-api|api)\/games\/[^/]+\/play\/(?:\.publication\/[^/]+\/)?(assets\/[^?#]+)$/;

/** Map a Design Studio scenario or L4 category name to one of the 3 Design `ProjectCategory` values. */
export function resolveDesignProjectCategory(scenario: string | undefined): Extract<ProjectCategory, 'slides' | 'poster' | 'prototype'> {
  const normalized = scenario?.trim().toLowerCase();
  if (normalized === 'slides' || normalized === 'deck' || normalized === 'ppt' || normalized === 'presentation') return 'slides';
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
 * Emits `forbid` on evals, coding, publish turns, active/referenced projects, attachments, or follow-up turns;
 * emits `no_card` when the client cannot render Choice Cards; omits the tag (`undefined`) on card-capable Turn 1.
 */
export function resolveCloudTurnClarification(
  turn: PilotTurn,
  options: {
    hasActiveOrReferencedProjects: boolean;
    hasAttachments: boolean;
    hasPublishSelection: boolean;
    hasCompactedHistory?: boolean;
    supportsChoiceCard?: boolean;
  },
): TurnContextClarification | undefined {
  const messages = turn.chat.messages;
  const turnIdx = turn.turnUserMessageId
    ? messages.findIndex(item => item.role === 'user' && item.id === turn.turnUserMessageId)
    : -1;
  const priorMessages = turnIdx >= 0
    ? messages.slice(0, turnIdx)
    : messages.slice(0, Math.max(0, messages.length - 1));
  return resolveTurnClarificationGuard({
    isEval: Boolean(turn.chat.remote?.evalSkillsVersion),
    isCoding: turn.chat.intent === 'coding',
    isPublishTurn: options.hasPublishSelection,
    hasActiveOrReferencedProjects: options.hasActiveOrReferencedProjects,
    hasAttachments: options.hasAttachments,
    hasCompactedHistory: Boolean(options.hasCompactedHistory || turn.chat.compactedSummary?.trim()),
    isFollowUpTurn: priorMessages.some(item => item.role === 'assistant' || item.role === 'user'),
    supportsChoiceCard: options.supportsChoiceCard,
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
  options: readonly string[] = [],
  clarification?: TurnContextClarification,
): string {
  return renderTurnContext({
    entryMode,
    ...(clarification ? { clarification } : {}),
    ...(options.length ? { options } : {}),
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

const COMPLIANCE_REASON_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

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
  if (target === 'compliance' && action === 'fix') {
    if (!game.shelfProjectId) throw invalidPublishSelection();
    if (revision && await readRevision?.(game.shelfProjectId).catch(() => undefined) !== revision) {
      throw new CloudTurnError(409, 'publish_revision_changed', 'The selected revision is no longer current or could not be verified. Open the current game revision before requesting edits.');
    }
    const reasons = Array.isArray(selection.publishChecks)
      ? [...new Set(selection.publishChecks.filter((reason): reason is string => typeof reason === 'string' && COMPLIANCE_REASON_RE.test(reason)))].slice(0, 32)
      : [];
    const chinaStore = Boolean(selection.publishChinaStore);
    return [
      `Perform a surgical in-place store compliance update on the selected game ${id}${revision ? ` at revision ${revision}` : ''}.`,
      ...(reasons.length ? [`Detected audit reasons: ${reasons.join(', ')}.`] : []),
      ...(origin ? [`Selected preview: ${origin}${gamePublishPath(id, 'play/', revision)}.`] : []),
      'Fix ONLY the reported compliance and store readiness issues in the mounted game directory while preserving core gameplay and existing original art assets.',
      ...(reasons.includes('raw-emoji-sprite-slop')
        ? ['For raw-emoji-sprite-slop, replace raw Unicode emoji sprites/UI glyphs in scripts with drawn Canvas/SVG/procedural graphics or local image assets.']
        : []),
      `After editing files, verify the updated build with opendesign_verify(studio="game", projectId="${id}", verifier="validate") and re-run opendesign_verify(studio="game", projectId="${id}", verifier="compliance", params={chinaStore:${chinaStore}}) with the same chinaStore parameter. Confirm the reported rules are cleared; if any audit reasons remain, report the remaining reasons accurately.`,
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
  /** Summary of the earlier conversation; only for a new Pilot session. */
  summary?: string;
};

/** The text sent as one Pilot input. */
export function buildPilotInput({ text, attachments, turnContext, publishInstructions, summary }: PilotInputParts): string {
  const blocks = [stripNul(text)];
  if (attachments) blocks.push(stripNul(attachments));
  if (turnContext) blocks.push(stripNul(turnContext));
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
