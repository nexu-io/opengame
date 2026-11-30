/**
 * One shared publish state per game. All 8 platforms (including WeChat Mini Game) run completely
 * inside the right-hand publish panel without polluting the conversation stream.
 * State lives in memory for the session; persisting it is a backend task.
 *
 * Only real work is reported as done: the OpenDesign link (webPublishClient), browser-built
 * packages, and WeChat local-service actions (gateway/wechat-minigame.ts).
 */
import { useSyncExternalStore } from 'react';
import { buildPlatformPackage, buildPlayablePackage, downloadPackage, formatBytes, gameSlug, taptapFolderName, type GamePackageResult, type GamePackageTarget } from './gamePackage';
import { buildTaptapStoreArt } from './taptapStoreArt';
import { buildCrazyGamesStoreArt } from './crazygamesStoreArt';
import { crazygamesClient, type CrazyGamesConfirmStep, type CrazyGamesLaunchMode, type CrazyGamesPublishStatus, type CrazyGamesRevealTarget } from './crazygamesClient';
import { describeLinkError, publishGameLink, type GamePublishLinkTarget } from './gamePublishAdapter';
import type { GamePublishDevToolId } from './devTools';
import { sessionPublishPlatform, storeLinkProblem, type GamePublishPlatform, type GamePublishPlatformId, type GamePublishStep } from './platforms';
import { playableNetwork, type PlayableNetworkId } from './playableNetworks';
import { queueSuperAgentHandoff } from '../../motion/superAgentHandoff';
import type { SuperAgentArtifact } from '../../../../shared/super-agent';
import { startBackgroundSuperAgentTask } from '../backgroundSuperAgentTask';
import { deleteSuperAgentChat, getSuperAgentChat, SILENT_PUBLISH_CHAT_PREFIX, stopSuperAgentChat, trackSilentPublishChat } from '../superAgentClient';
import { wechatClient, type WechatConfirmStepKey, type WechatPublishStatus } from './wechatClient';
import { readLocale, translate } from '../../i18n/I18n';
import wechatPortGuide from '../../../../skills/openmotion-game/references/wechat-minigame-port.md?raw';
import crazygamesPublishGuide from '../../../../skills/openmotion-game/references/crazygames-publish.md?raw';

export type GamePublishView = 'list' | 'step' | 'result';

export interface GamePublishStatus {
  tone: 'idle' | 'running' | 'done' | 'error';
  /** English source key; `vars` values are substituted as-is. */
  key: string;
  vars?: Record<string, string | number>;
}

export interface GamePublishPackageState {
  state: 'building' | 'adapting' | 'ready' | 'failed';
  target: GamePackageTarget;
  result?: GamePackageResult;
  error?: string;
  /** True once silent background Agent adaptation has run for this build attempt. */
  autoFixAttempted?: boolean;
}

/** WeChat Mini Game state, driven directly inside the right-hand publish panel. */
export interface WechatPortFailure {
  /** 'project' = content/compatibility hard blocker after auto-repair; 'transient' = timeout/env/network error worth retrying. */
  kind: 'project' | 'transient';
  /** English i18n key explaining the specific porting failure reason. */
  reasonKey: string;
  reasonVars?: Record<string, string | number>;
  /** Concrete next-step guidance key. */
  fixKey?: string;
  fixVars?: Record<string, string | number>;
}

export interface GamePublishWechatState {
  /** What the local service last reported. */
  status?: WechatPublishStatus;
  /** Saved AppIDs already present on this machine (~/.config/opendesign-wechat/). */
  savedAppIds?: string[];
  /** Could not read the progress (OpenDesign not running on this computer, …). */
  error?: string;
  keySaving?: boolean;
  keyError?: string;
  /** Active WeChat operation currently running inside the panel. */
  busyAction?: 'appid' | 'ip' | 'port' | 'preview' | 'upload' | 'confirm';
  /** Action-level error message (English source key or raw WeChat message). */
  actionError?: string;
  /** Specific porting failure diagnosis shown on Step 2 when porting fails or times out. */
  portFailure?: WechatPortFailure;
  /** Optional live sub-status shown while porting / auto-repairing in the background. */
  portStatusKey?: string;
  portStatusVars?: Record<string, string | number>;
  /** Explicit step index chosen via the 3-step WeChat top stepper (0: 配置, 1: 转包, 2: 预览与上传). */
  selectedStep?: number;
}

export interface CrazyGamesAutoFixFailure {
  kind: 'project' | 'transient';
  reasonKey: string;
  reasonVars?: Record<string, string | number>;
  fixKey?: string;
}

export interface GamePublishCrazyGamesCoversState {
  state: 'building' | 'ready' | 'failed';
  result?: GamePackageResult;
  error?: string;
}

export interface GamePublishCrazyGamesState {
  status?: CrazyGamesPublishStatus;
  error?: string;
  busyAction?: 'mode' | 'export' | 'autofix' | 'native-sdk' | 'confirm' | 'media';
  actionError?: string;
  mediaError?: string;
  autoFixAttempted?: boolean;
  autoFixStatusKey?: string;
  autoFixStatusVars?: Record<string, string | number>;
  autoFixFailure?: CrazyGamesAutoFixFailure;
  covers?: GamePublishCrazyGamesCoversState;
  downloading?: boolean;
  downloadingMedia?: boolean;
  revealingTarget?: CrazyGamesRevealTarget;
  /** Explicit step index chosen via the 3-step CrazyGames top stepper (0: Build, 1: Upload & QA, 2: Details & Submit). */
  selectedStep?: number;
}

export interface GamePublishSession {
  artifactId: string;
  chatId: string | null;
  /** The game as the preview shows it (see GamePublishOpenInput.artifact). */
  artifact?: Partial<SuperAgentArtifact>;
  gameId: string;
  gameTitle: string;
  orientation?: 'portrait' | 'landscape';
  /** Share target for the OpenDesign link; missing when the game cannot be shared. */
  link?: GamePublishLinkTarget;
  open: boolean;
  view: GamePublishView;
  platformId?: GamePublishPlatformId;
  /** Ad network chosen from its own tile; its playable-ad steps skip the network choice. */
  network?: PlayableNetworkId;
  stepIndex: number;
  /** Furthest step index unlocked on the current platform (preserves progress when peeking at earlier steps). */
  maxStepIndex: number;
  picked?: string;
  inputs: Record<string, string>;
  /** Why the current step cannot continue yet (English source key). */
  stepProblem?: string;
  status: GamePublishStatus;
  linkUrl?: string;
  linkPublishing: boolean;
  /** OpenDesign is selected by default: picking a platform also publishes the OpenDesign play link. */
  linkToo: boolean;
  /** True when a platform was picked while account state was still loading, so link publish waits until resolved. */
  linkDeferred?: boolean;
  linkError?: { message: string; authRequired: boolean };
  published: GamePublishPlatformId[];
  /** Developer tool the user must confirm before the platform steps. */
  toolCheck?: { toolId: GamePublishDevToolId; state: 'checking' | 'missing' | 'ok'; path?: string };
  package?: GamePublishPackageState;
  wechat?: GamePublishWechatState;
  crazygames?: GamePublishCrazyGamesState;
}

const sessions = new Map<string, GamePublishSession>();
const listeners = new Set<() => void>();
/** Monotonically bumped whenever a platform run starts or cancels, so stale async work can never touch a newer run. */
const platformRuns = new Map<string, number>();
let runSeq = 0;
function bumpPlatformRun(artifactId: string): number {
  const next = ++runSeq;
  platformRuns.set(artifactId, next);
  return next;
}

function emit() { for (const listener of listeners) listener(); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

function update(artifactId: string, patch: Partial<GamePublishSession>) {
  const current = sessions.get(artifactId);
  if (!current) return;
  sessions.set(artifactId, { ...current, ...patch });
  emit();
}

function stepInProgress(session: GamePublishSession): boolean {
  const platform = sessionPublishPlatform(session);
  return Boolean(platform && session.stepIndex < platform.steps.length);
}

function toolReady(session: GamePublishSession) { return !session.toolCheck || session.toolCheck.state === 'ok'; }

/** Whether the current step's main button is disabled (shared by the conversation card and the panel). */
export function stepBlocked(session: GamePublishSession, step: GamePublishStep): boolean {
  const pkgFailed = step.kind === 'package' && (
    session.package?.state !== 'ready'
    || Boolean(session.package.result?.checks.some(check => check.tone === 'fail'))
  );
  return session.toolCheck?.state === 'missing'
    || pkgFailed
    || (step.kind === 'link' && !session.linkUrl);
}

/** Controls under an Agent message only act on the platform and step they were shown for. */
export interface GamePublishStepRef { platformId: GamePublishPlatformId; stepIndex: number }
function matchesStep(session: GamePublishSession, ref: GamePublishStepRef) {
  return session.platformId === ref.platformId && session.stepIndex === ref.stepIndex && stepInProgress(session) && toolReady(session);
}

const WAITING: GamePublishStatus = { tone: 'idle', key: 'Waiting for you' };

function patchWechat(artifactId: string, patch: Partial<GamePublishWechatState>) {
  const session = sessions.get(artifactId);
  if (!session?.wechat) return;
  update(artifactId, { wechat: { ...session.wechat, ...patch } });
}

function patchCrazyGames(artifactId: string, patch: Partial<GamePublishCrazyGamesState>) {
  const session = sessions.get(artifactId);
  if (!session?.crazygames) return;
  update(artifactId, { crazygames: { ...session.crazygames, ...patch } });
}

/** Active background adaptation tasks per artifact so switching platforms cancels and cleans them up cleanly. */
const autoFixCleanups = new Map<string, () => void>();
const AUTO_FIX_POLL_MS = 2000;
const AUTO_FIX_MAX_POLLS = 90;

function cancelAutoFix(artifactId: string) {
  const stop = autoFixCleanups.get(artifactId);
  if (!stop) return;
  autoFixCleanups.delete(artifactId);
  stop();
}

/** Progress polling per artifact while the WeChat panel is open. */
const wechatPolls = new Map<string, ReturnType<typeof setInterval>>();
function stopWechatPoll(artifactId: string) {
  const timer = wechatPolls.get(artifactId);
  if (timer) clearInterval(timer);
  wechatPolls.delete(artifactId);
}
const WECHAT_POLL_MS = 2500;

/** Builds a concrete, user-facing diagnosis when WeChat Mini Game porting fails or times out. */
export function diagnoseWechatPortFailure(
  status: WechatPublishStatus | undefined,
  opts: { timedOut?: boolean; waiting?: boolean; errorMessage?: string } = {},
): WechatPortFailure {
  if (opts.timedOut) {
    return {
      kind: 'transient',
      reasonKey: 'Porting timed out after 5 minutes.',
      fixKey: 'Try again to continue from the files already generated in wechat-minigame/.',
    };
  }
  if (opts.waiting) {
    return {
      kind: 'transient',
      reasonKey: 'Porting paused because the Agent requested manual approval.',
      fixKey: 'Check Agent permissions in Settings or try again.',
    };
  }
  if (opts.errorMessage) {
    return {
      kind: 'transient',
      reasonKey: 'Porting stopped: {message}',
      reasonVars: { message: opts.errorMessage },
      fixKey: 'Check your local Agent connection or quota, then try again.',
    };
  }
  const project = status?.project;
  if (!project || !project.exists) {
    return {
      kind: 'project',
      reasonKey: 'The Agent finished without creating the wechat-minigame/ folder.',
      fixKey: 'Automatic retries did not create the project folder. Ask the Agent in chat to inspect the source game files.',
    };
  }
  if (!project.hasGameJs || !project.hasGameJson) {
    const missing = [!project.hasGameJs && 'game.js', !project.hasGameJson && 'game.json'].filter(Boolean).join(', ');
    return {
      kind: 'project',
      reasonKey: 'Missing required Mini Game entry file(s): {files}.',
      reasonVars: { files: missing },
      fixKey: 'Automatic repair could not generate the complete entry files. Ask the Agent in chat to inspect and fix it.',
    };
  }
  if (project.totalBytes > project.mainPackageLimitBytes) {
    return {
      kind: 'project',
      reasonKey: 'Main package size is {size}, exceeding WeChat’s {limit} limit.',
      reasonVars: {
        size: formatBytes(project.totalBytes),
        limit: formatBytes(project.mainPackageLimitBytes),
      },
      fixKey: 'Still over the limit after automatic compression. Ask the Agent in chat to help trim large images, audio, or 3D models.',
    };
  }
  return {
    kind: 'project',
    reasonKey: 'The Mini Game smoke test did not pass yet.',
    fixKey: 'Still failing after automatic repair. The game may rely on browser APIs unsupported in WeChat Mini Games; ask the Agent in chat to adjust it.',
  };
}

/** Calm live status copy while an automatic background self-repair round is running. */
function wechatAutoRepairStatus(status: WechatPublishStatus | undefined): { key: string; vars?: Record<string, string | number> } {
  const project = status?.project;
  if (!project || !project.exists) {
    return { key: 'Mini Game folder not ready yet — automatically retrying generation…' };
  }
  if (!project.hasGameJs || !project.hasGameJson) {
    const missing = [!project.hasGameJs && 'game.js', !project.hasGameJson && 'game.json'].filter(Boolean).join(', ');
    return { key: 'Missing {files} — automatically completing the Mini Game project…', vars: { files: missing } };
  }
  if (project.totalBytes > project.mainPackageLimitBytes) {
    return {
      key: 'Main package is {size} (limit {limit}) — automatically compressing and trimming assets…',
      vars: { size: formatBytes(project.totalBytes), limit: formatBytes(project.mainPackageLimitBytes) },
    };
  }
  return { key: 'Smoke test did not pass yet — automatically fixing compatibility issues and re-testing…' };
}

/** Non-destructive fidelity rule shared by silent background adaptation and WeChat porting. */
const NON_DESTRUCTIVE_ASSET_RULE = [
  'STRICT FIDELITY RULE (NO DESTRUCTIVE CUTS):',
  '- Allowed optimizations: lossless or gentle compression, moderate texture/image downscaling, audio bitrate reduction, deduplicating libraries, and removing genuinely unreferenced dead files.',
  '- STRICTLY FORBIDDEN: deleting core sprites, character/scene artwork, 3D models, levels, or key audio actively used by the game, or replacing existing artwork with crude colored shapes/placeholders just to satisfy a package size limit.',
  '- If fitting under the size limit is impossible without cutting or visibly degrading core art or gameplay, DO NOT make destructive cuts or fake a passing report; stop and leave the real size/state intact so the publish panel can let the user decide trade-offs in chat.',
].join('\n');

/** Hidden instructions for silent background WeChat Mini Game porting (never touches the user's conversation). */
function wechatPortInstructions(session: GamePublishSession) {
  const project = session.wechat?.status?.project;
  const retryGuidance: string[] = [];
  if (project?.exists && !project.portReady) {
    if (project.totalBytes > project.mainPackageLimitBytes) {
      retryGuidance.push(
        `Previous attempt exceeded WeChat's ${formatBytes(project.mainPackageLimitBytes)} main package limit (currently ${formatBytes(project.totalBytes)}). Try non-destructive compression/downscaling, lower audio bitrate, and removing genuinely unused files so total size stays under ${formatBytes(project.mainPackageLimitBytes)} — never delete core gameplay art/models/audio to force a pass.`,
      );
    } else if (!project.hasGameJs || !project.hasGameJson) {
      retryGuidance.push(
        'Previous attempt left wechat-minigame/ incomplete (missing game.js or game.json). Finish generating all required files.',
      );
    } else {
      retryGuidance.push(
        'Previous files exist in wechat-minigame/ but the smoke test did not pass yet. Inspect the existing files, fix any errors, run node wechat-minigame/mock-wx-test.js until it passes, and write port-report.json.',
      );
    }
  }
  return [
    wechatPortGuide,
    '',
    `Port game "${session.gameTitle}" (game ID: ${session.gameId}) into a WeChat Mini Game project under wechat-minigame/ using openmotion_game_* tools.`,
    'Follow the "Port a web game to a WeChat Mini Game" section strictly: write wechat-minigame/game.js, wechat-minigame/game.json, wechat-minigame/project.config.json, and wechat-minigame/mock-wx-test.js, run the smoke test until it passes, write wechat-minigame/port-report.json with {"smokeTest":"passed",...}, and keep the web game status ready.',
    NON_DESTRUCTIVE_ASSET_RULE,
    ...retryGuidance,
    'Do not ask the user questions or call preview/upload; the right-hand publish panel handles credentials, preview, and upload directly.',
  ].join('\n');
}

/** Hidden instructions for silent background CrazyGames adaptation or native SDK v3 wiring. */
function crazygamesBackgroundInstructions(session: GamePublishSession, kind: 'fix' | 'native-sdk') {
  const cg = session.crazygames;
  const status = cg?.status;
  const mode = status?.mode ?? 'full';
  const failedChecks = (status?.lastExport?.checks ?? status?.lastAudit?.checks ?? [])
    .filter(check => check.tone === 'fail')
    .map(check => `- ${check.label}: ${translate('en', check.value, check.vars)}`);
  const baseLines = [
    crazygamesPublishGuide,
    '',
    `Prepare game "${session.gameTitle}" (game ID: ${session.gameId}) for CrazyGames (${mode === 'basic' ? 'Basic Launch · 50 MB' : 'Full Launch · HTML5 SDK v3 · 250 MB'}) using openmotion_game_* tools.`,
    NON_DESTRUCTIVE_ASSET_RULE,
  ];
  if (kind === 'fix') {
    baseLines.push(
      'The automatic CrazyGames compliance audit found blocking issue(s):',
      ...(failedChecks.length > 0 ? failedChecks : ['- Export failed compliance checks; run openmotion_game_crazygames(id, action="inspect") to inspect details.']),
      'Inspect the game files with openmotion_game_get / openmotion_game_read_file and fix every blocking issue cleanly in place (remove forbidden third-party ad SDKs such as mraid.js/Poki/GameDistribution/AdSense, inline or vendor disallowed external scripts/CDNs, fix broken local asset URLs, remove unapproved outbound promotional links, or trim non-essential bloat without cutting core art/gameplay).',
    );
  } else {
    baseLines.push(
      'Wire native CrazyGames HTML5 SDK v3 directly into the game source so it does not rely solely on the fallback bridge:',
      '- Add <script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script> in index.html.',
      '- Create a safe helper (e.g. src/crazygames.js, graceful no-op locally when window.CrazyGames is absent) that calls SDK.init() once inside try/catch, SDK.game.loadingStart() / loadingStop(), SDK.game.gameplayStart() on active play/resume, SDK.game.gameplayStop() on menu/pause/level-end/game-over, SDK.game.happytime() on major wins, reads SDK.game.settings.muteAudio + registers addSettingsChangeListener to mute Web Audio / <audio> / new Audio(), and wires optional midgame/rewarded ad calls (SDK.ad.requestAd) cleanly at natural level transitions or retry/continue moments (pausing gameplay and muting audio in adStarted, resuming in adFinished/adError; never firing an ad on first load).',
      '- Keep Arrow keys and Space from scrolling the host frame and preserve full desktop 16:9 + mobile responsiveness.',
    );
  }
  baseLines.push(
    'Validate with openmotion_game_validate (and restore openmotion_game_set_status(id, "ready") if the game was ready/published before editing), then run openmotion_game_crazygames(id, action="export", mode="' + mode + '").',
    'Do not ask the user questions and never open developer.crazygames.com or crazygames.com/preview in the embedded preview browser; the right-hand publish panel handles download, QA Tool, covers, and submission links directly.',
  );
  return baseLines.join('\n');
}

function say(key: string, vars?: Record<string, string | number>) {
  return translate(readLocale(), key, vars);
}

/** Makes step `index` current, builds its package if it has one and no clean build is cached. */
function enterStep(artifactId: string, platform: GamePublishPlatform, index: number) {
  const current = sessions.get(artifactId);
  const step = platform.steps[index];
  const hasCleanPackage = Boolean(
    step.kind === 'package'
    && step.packageTarget
    && current?.package?.state === 'ready'
    && current.package.target === step.packageTarget
    && !current.package.result?.checks.some(c => c.tone === 'fail'),
  );
  update(artifactId, {
    stepIndex: index,
    maxStepIndex: Math.max(current?.maxStepIndex ?? 0, index),
    view: 'step',
    stepProblem: undefined,
    status: WAITING,
  });
  if (step.kind === 'package' && step.packageTarget && !hasCleanPackage) void gamePublishActions.buildPackage(artifactId);
}

export interface GamePublishOpenInput {
  artifactId: string; chatId: string | null; gameId: string; gameTitle: string; orientation?: 'portrait' | 'landscape'; link?: GamePublishLinkTarget;
  /** The game as the preview shows it; a handoff from a standalone preview starts a conversation that already holds it. */
  artifact?: Partial<SuperAgentArtifact>;
}

export interface GamePublishChooseOptions { signedIn?: boolean; deferLink?: boolean; network?: PlayableNetworkId }

export const gamePublishActions = {
  open(input: GamePublishOpenInput) {
    const existing = sessions.get(input.artifactId);
    if (existing) {
      // A checkpoint result (steps still to go) stays; a final result goes back to the list.
      const view: GamePublishView = existing.view === 'result' && !stepInProgress(existing) ? 'list' : existing.view === 'list' && stepInProgress(existing) ? 'step' : existing.view;
      update(input.artifactId, { open: true, view: (existing.platformId === 'wechat' || existing.platformId === 'crazygames') && view !== 'list' ? 'step' : view, chatId: input.chatId ?? existing.chatId, link: input.link ?? existing.link, artifact: input.artifact ?? existing.artifact });
      if (existing.platformId === 'wechat' && existing.wechat) gamePublishActions.watchWechat(input.artifactId);
      if (existing.platformId === 'crazygames' && existing.crazygames) void gamePublishActions.refreshCrazyGames(input.artifactId);
      return;
    }
    sessions.set(input.artifactId, {
      ...input,
      open: true,
      view: 'list',
      stepIndex: 0,
      maxStepIndex: 0,
      inputs: {},
      status: WAITING,
      linkPublishing: false,
      linkToo: true,
      published: [],
    });
    emit();
  },
  close(artifactId: string) { update(artifactId, { open: false }); },
  /** The conversation a chat-less publish run now lives in (created by an Agent handoff from a standalone preview). */
  bindChat(artifactId: string, chatId: string) {
    const session = sessions.get(artifactId);
    if (!session || session.chatId) return;
    update(artifactId, { chatId });
  },
  /** A deleted conversation can no longer receive publish handoffs; the next one starts a conversation with the game. */
  unbindChat(chatId: string) {
    for (const [artifactId, session] of sessions) if (session.chatId === chatId) update(artifactId, { chatId: null });
  },
  /** Show the panel again for a game that already has publish state (e.g. from a conversation card). */
  reopen(artifactId: string) {
    const session = sessions.get(artifactId);
    if (session) gamePublishActions.open({ ...session, artifactId });
  },
  toggle(input: GamePublishOpenInput) {
    if (sessions.get(input.artifactId)?.open) gamePublishActions.close(input.artifactId);
    else gamePublishActions.open(input);
  },
  showList(artifactId: string) { update(artifactId, { view: 'list' }); },
  /** The OpenDesign choice at the top of the platform list (selected by default). */
  setLinkToo(artifactId: string, on: boolean) { update(artifactId, { linkToo: on, linkDeferred: false }); },
  /** Resolves a deferred OpenDesign link decision once the account summary resolves or fails. */
  resolveDeferredLink(artifactId: string, signedIn: boolean) {
    const session = sessions.get(artifactId);
    if (!session?.linkDeferred) return;
    if (signedIn) {
      update(artifactId, { linkDeferred: false });
      const latest = sessions.get(artifactId)!;
      if (latest.linkToo && !latest.linkUrl && !latest.linkPublishing && !latest.linkError) {
        void gamePublishActions.publishLink(artifactId);
      }
      return;
    }
    update(artifactId, {
      linkDeferred: false,
      ...(session.platformId && session.platformId !== 'telegram' ? { linkToo: false, linkError: undefined } : {}),
    });
  },
  /** Clears an OpenDesign link failure and continues with the chosen platform only. */
  dismissLinkError(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    update(artifactId, { linkToo: false, linkDeferred: false, linkError: undefined });
  },
  /** Publishes the game on OpenDesign Cloud, the same way the toolbar Share button does. */
  async publishLink(artifactId: string): Promise<void> {
    const session = sessions.get(artifactId);
    if (!session || session.linkPublishing) return;
    if (!session.link) {
      const linkError = { message: 'This game cannot get a share link yet', authRequired: false };
      update(artifactId, { linkError, linkDeferred: false });
      return;
    }
    update(artifactId, { linkPublishing: true, linkDeferred: false, linkError: undefined });
    try {
      const { url } = await publishGameLink(session.link);
      update(artifactId, { linkUrl: url, linkPublishing: false });
    } catch (error) {
      const linkError = describeLinkError(error);
      update(artifactId, { linkPublishing: false, linkError });
    }
  },
  choose(artifactId: string, platformId: GamePublishPlatformId, options?: GamePublishChooseOptions) {
    const session = sessions.get(artifactId);
    const network = platformId === 'playable-ad' ? playableNetwork(options?.network) : undefined;
    if (options?.network && !network) return;
    const platform = sessionPublishPlatform({ platformId, network: network?.id });
    if (!session || !platform) return;
    cancelAutoFix(artifactId);
    bumpPlatformRun(artifactId);
    const guestOnNonLinkPlatform = options?.signedIn === false && platformId !== 'telegram';
    const guestOnTelegram = options?.signedIn === false && platformId === 'telegram';
    update(artifactId, {
      platformId,
      network: network?.id,
      stepIndex: 0,
      maxStepIndex: 0,
      picked: network?.name,
      inputs: {},
      view: 'step',
      stepProblem: undefined,
      toolCheck: undefined,
      package: undefined,
      status: WAITING,
      linkDeferred: Boolean(options?.deferLink),
      ...(guestOnNonLinkPlatform ? { linkToo: false, linkError: undefined } : {}),
      ...(guestOnTelegram ? { linkError: undefined } : {}),
    });
    const latest = sessions.get(artifactId)!;
    // OpenDesign is selected by default when signed in; guests on non-Telegram platforms proceed without a blocking auth error,
    // guests on Telegram sign in directly inside Step 1 (LinkStep), and unknown account states defer until resolved.
    if (latest.linkToo && !latest.linkUrl && !latest.linkPublishing && options?.signedIn !== false && !options?.deferLink) {
      void gamePublishActions.publishLink(artifactId);
    }
    if (platform.id === 'wechat') {
      gamePublishActions.startWechat(artifactId);
      return;
    }
    if (platform.id === 'crazygames') {
      gamePublishActions.startCrazyGames(artifactId);
      return;
    }
    if (platform.id === 'taptap') {
      // The Agent publishes with TapTap's CLI in the conversation; the panel keeps the same steps for reference.
      enterStep(artifactId, platform, 0);
      gamePublishActions.startTaptapAgent(artifactId);
      return;
    }
    if (platform.devTool) {
      update(artifactId, { toolCheck: { toolId: platform.devTool, state: 'missing' } });
      return;
    }
    enterStep(artifactId, platform, 0);
  },
  /** The user says the developer tool is installed. OpenDesign does not check the machine yet. */
  confirmDevTool(artifactId: string) {
    const session = sessions.get(artifactId);
    const platform = sessionPublishPlatform(session);
    if (!session || !platform || session.toolCheck?.state !== 'missing') return;
    // WeChat does not wait for the tool: keep the current step.
    if (platform.id === 'wechat') { gamePublishActions.dismissDevTool(artifactId); return; }
    const { toolId } = session.toolCheck;
    update(artifactId, { toolCheck: { toolId, state: 'ok' } });
    enterStep(artifactId, platform, 0);
  },
  /** "Later": leave this platform and go back to the list. */
  skipDevTool(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session || session.toolCheck?.state !== 'missing') return;
    cancelAutoFix(artifactId);
    bumpPlatformRun(artifactId);
    update(artifactId, { view: 'list', platformId: undefined, network: undefined, toolCheck: undefined, stepIndex: 0, maxStepIndex: 0, status: WAITING });
  },
  pick(artifactId: string, option: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    const changed = session.picked !== option;
    update(artifactId, {
      picked: option,
      stepProblem: undefined,
      ...(changed ? { package: undefined, maxStepIndex: Math.min(session.maxStepIndex, session.stepIndex) } : {}),
    });
  },
  setInput(artifactId: string, label: string, value: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    const changed = (session.inputs[label] ?? '') !== value;
    update(artifactId, {
      inputs: { ...session.inputs, [label]: value },
      stepProblem: undefined,
      ...(changed ? { package: undefined, maxStepIndex: Math.min(session.maxStepIndex, session.stepIndex) } : {}),
    });
  },
  /**
   * Builds the current step's real package (full multi-file directory + Deflate compression).
   * When blocking errors occur on the first attempt, silently triggers a background Agent adaptation
   * without exposing manual fix buttons or polluting the user's conversation, then rebuilds once.
   */
  async buildPackage(artifactId: string, options?: { allowAutoFix?: boolean }): Promise<void> {
    const session = sessions.get(artifactId);
    const platform = sessionPublishPlatform(session);
    const step = platform?.steps[session?.stepIndex ?? 0];
    if (!session || !platform || !step?.packageTarget) return;
    if (session.package?.state === 'building' || session.package?.state === 'adapting') return;
    const target = step.packageTarget;
    // Store art is built from the cover and metadata; changing game files cannot fix its checks.
    const allowAutoFix = target !== 'taptap-store' && (options?.allowAutoFix ?? true);
    const run = platformRuns.get(artifactId);
    const isCurrent = () => platformRuns.get(artifactId) === run;
    update(artifactId, {
      package: { state: 'building', target, autoFixAttempted: !allowAutoFix },
      status: { tone: 'running', key: 'Building the package' },
    });

    const slug = gameSlug(session.gameTitle, session.gameId);
    const runAutoAdapt = async (
      failureItems: string[],
      fallbackPatch: { package: GamePublishPackageState; status: GamePublishStatus },
    ) => {
      if (!allowAutoFix || !failureItems.length) {
        update(artifactId, fallbackPatch);
        return;
      }
      const targetName = target === 'playable' && session.picked
        ? `${say(platform.name)} · ${session.picked}`
        : say(platform.name);
      update(artifactId, {
        package: { state: 'adapting', target, autoFixAttempted: true },
        status: { tone: 'running', key: 'Adapting for {name}…', vars: { name: targetName } },
      });
      try {
        const started = await startBackgroundSuperAgentTask({
          title: `${SILENT_PUBLISH_CHAT_PREFIX}adapt:${session.gameId}`,
          prompt: say('Fix packaging issues for “{title}” ({name})', { title: session.gameTitle, name: targetName }),
          hiddenInstructions: [
            `Automatically adapt game “${session.gameTitle}” (game ID ${session.gameId}) so it passes packaging checks for ${targetName}:`,
            ...failureItems.map((item, idx) => `${idx + 1}. ${item}`),
            'Inspect and update the game files directly using openmotion_game_* tools while preserving gameplay. Keep changes minimal, remove any forbidden external links or APIs, and verify the game remains playable.',
            NON_DESTRUCTIVE_ASSET_RULE,
          ].join('\n'),
          mode: 'game',
        });
        if (!isCurrent()) {
          if (started.ok) {
            void stopSuperAgentChat(started.chat.id).catch(() => {});
            void deleteSuperAgentChat(started.chat.id).catch(() => {});
          }
          return;
        }
        if (!started.ok) {
          update(artifactId, fallbackPatch);
          return;
        }
        const tempChatId = started.chat.id;
        const untrackSilentChat = trackSilentPublishChat(tempChatId);
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleanup = (stopRunning: boolean) => {
          cancelled = true;
          if (timer) clearTimeout(timer);
          autoFixCleanups.delete(artifactId);
          untrackSilentChat();
          if (stopRunning) void stopSuperAgentChat(tempChatId).catch(() => {});
          void deleteSuperAgentChat(tempChatId).catch(() => {});
        };
        autoFixCleanups.set(artifactId, () => cleanup(true));

        let polls = 0;
        const finishAndRebuild = (stopRunning: boolean) => {
          cleanup(stopRunning);
          if (!isCurrent()) return;
          update(artifactId, { package: undefined, status: WAITING });
          void gamePublishActions.buildPackage(artifactId, { allowAutoFix: false });
        };

        const checkState = async () => {
          if (cancelled || !isCurrent()) return;
          polls += 1;
          try {
            const { conversation } = await getSuperAgentChat(tempChatId, { fresh: true });
            if (cancelled || !isCurrent()) return;
            if (conversation.state === 'running' && polls < AUTO_FIX_MAX_POLLS) {
              timer = setTimeout(() => void checkState(), AUTO_FIX_POLL_MS);
              return;
            }
            finishAndRebuild(conversation.state === 'running' || conversation.state === 'waiting');
          } catch {
            if (cancelled || !isCurrent()) return;
            if (polls < 3) {
              timer = setTimeout(() => void checkState(), AUTO_FIX_POLL_MS);
              return;
            }
            cleanup(false);
            update(artifactId, fallbackPatch);
          }
        };

        if (started.chat.state === 'running') {
          timer = setTimeout(() => void checkState(), AUTO_FIX_POLL_MS);
        } else {
          finishAndRebuild(started.chat.state === 'waiting');
        }
      } catch {
        if (!isCurrent()) return;
        update(artifactId, fallbackPatch);
      }
    };

    try {
      const result = target === 'playable'
        ? await buildPlayablePackage(session.gameId, {
          networkName: session.picked ?? '',
          slug,
          ios: session.inputs['iOS App Store link']?.trim(),
          android: session.inputs['Google Play link']?.trim(),
          orientation: session.orientation,
          buttonText: 'Download',
        })
        : target === 'taptap-store'
          ? await buildTaptapStoreArt({ gameId: session.gameId, gameTitle: session.gameTitle, orientation: session.orientation, locale: readLocale(), slug })
          : await buildPlatformPackage(session.gameId, target, slug, fetch, { orientation: session.orientation });
      if (!isCurrent()) return;
      const failedChecks = result.checks.filter(check => check.tone === 'fail');
      if (failedChecks.length > 0) {
        const failureItems = failedChecks.map(check => {
          const detail = `${say(check.label)}: ${say(check.value, check.vars)}`;
          return check.fix ? `${detail} (${say(check.fix, check.fixVars)})` : detail;
        });
        await runAutoAdapt(failureItems, {
          package: { state: 'ready', target, result, autoFixAttempted: true },
          status: { tone: 'error', key: '{count} check(s) failed', vars: { count: failedChecks.length } },
        });
        return;
      }
      update(artifactId, { package: { state: 'ready', target, result, autoFixAttempted: !allowAutoFix }, status: WAITING });
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : String(error);
      update(artifactId, {
        package: { state: 'failed', target, error: message, autoFixAttempted: !allowAutoFix },
        status: { tone: 'error', key: 'Could not build the package' },
      });
    }
  },
  /** Navigates to any unlocked step (preserving progress, inputs, and clean built packages). */
  editStep(artifactId: string, stepIndex: number) {
    const session = sessions.get(artifactId);
    const platform = sessionPublishPlatform(session);
    if (!session || !platform || platform.id === 'wechat') return;
    if (stepIndex < 0 || stepIndex >= platform.steps.length) return;
    if (stepIndex > session.maxStepIndex) return;
    cancelAutoFix(artifactId);
    bumpPlatformRun(artifactId);
    const step = platform.steps[stepIndex];
    const hasCleanPackage = Boolean(
      session.package?.state === 'ready'
      && !session.package.result?.checks.some(c => c.tone === 'fail'),
    );
    const targetHasCleanPackage = Boolean(
      step.kind === 'package'
      && step.packageTarget
      && hasCleanPackage
      && session.package?.target === step.packageTarget,
    );
    update(artifactId, {
      view: 'step',
      stepIndex,
      stepProblem: undefined,
      status: WAITING,
      ...(!hasCleanPackage ? { package: undefined } : {}),
    });
    if (step.kind === 'package' && step.packageTarget && !targetHasCleanPackage) {
      void gamePublishActions.buildPackage(artifactId);
    }
  },
  /**
   * TapTap: choosing the card hands the whole publish to the Agent in the game's conversation (a new one when the
   * game has none). The Agent follows skills/openmotion-game/references/taptap-h5-publish.md with TapTap's official
   * CLI: installs it, sends the sign-in link, creates the game, builds and uploads the H5 package, binds it and fills
   * the store fields. Each explicit choice of the card hands off again, so a failed send can be retried by choosing
   * TapTap once more (the handoff queue reports no delivery result).
   */
  startTaptapAgent(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    const slug = gameSlug(session.gameTitle, session.gameId);
    const folder = taptapFolderName(slug);
    const origin = typeof location === 'undefined' ? '' : location.origin;
    const gameUrl = `${origin}/motion-api/games/${encodeURIComponent(session.gameId)}`;
    const orientation = session.orientation === 'landscape' ? '0 (landscape)' : session.orientation === 'portrait' ? '1 (portrait)' : 'unknown: ask the user or check the game';
    update(artifactId, { status: { tone: 'running', key: 'The Agent is guiding you in the conversation' } });
    queueSuperAgentHandoff({
      prompt: say('Publish “{title}” to TapTap', { title: session.gameTitle }),
      hiddenInstructions: [
        `The user chose TapTap in the publish panel for “${session.gameTitle}” (game ID ${session.gameId}). Publish it on TapTap China with TapTap's official CLI, following the openmotion-game reference references/taptap-h5-publish.md (openmotion_read_workflow(workflow="game", section="taptap")) step by step.`,
        'Choosing TapTap is the user\'s request to publish there: if taptap-cli is missing, install the official @taptap/cli automatically without asking, then continue.',
        `Build the H5 package yourself: download ${gameUrl}/export, unzip it into a folder named ${folder}, delete the export's offline-play helpers (serve.mjs, Start-Mac.command, Start-Windows.bat, PLAY-README.txt) only when the game's own file list (GET ${gameUrl}/files) does not contain them, and zip that folder as ${slug}-taptap.zip so the zip root holds only ${folder}/ with index.html directly inside. Screen orientation for the upload: ${orientation}. If the export answers 413 (the game is over 64 MiB), stop: tell the user the game is too large to package and suggest compressing large images, audio or 3D models first. Do not build a package from the raw game files instead, because it would miss library assets and keep local Studio URLs.`,
        `For a user-facing preview, use the existing game card or the Studio play URL at ${gameUrl}/play/. If you use a temporary server to test the exported ZIP, keep that address out of the reply and report the test result instead.`,
        `Store art: build a 512 × 512 icon and a 1920 × 1080 16:9 image from the game cover (${gameUrl}/play/assets/cover.png or the cover listed by openmotion_game_get), with the game name on the 16:9 image and no other slogans; the description comes from the game metadata (zh-CN first). If you cannot render images, ask the user to download the store art from the publish panel and tell you where it is.`,
        'Agree the scope once (new game name and category, or the existing app ID), then dry-run and run each write without asking again. Never handle the user\'s codes or tokens, never accept TapTap agreements, never answer qualification facts and never submit for review for the user. Finish by reporting what TapTap returned and what is still missing, exactly as analyze-status returns it.',
      ].join('\n'),
      mode: 'game',
      newChat: !session.chatId,
      autoSend: true,
      // The panel may reopen outside its conversation (game library, standalone preview): go back to it.
      ...(session.chatId ? { existingChatId: session.chatId, openExistingChat: true } : {}),
      // From a standalone preview (no conversation) the new conversation is created with the game in it, so the
      // preview and the publish panel stay beside the Agent's steps.
      ...(!session.chatId && session.artifact ? { initialArtifact: { ...session.artifact, id: session.artifactId }, title: session.gameTitle } : {}),
    });
  },
  /** On-demand Agent help for a manual console step when the user explicitly requests assistance. */
  askAgentForHelp(artifactId: string) {
    const session = sessions.get(artifactId);
    const platform = sessionPublishPlatform(session);
    if (!session || !platform || platform.id === 'wechat') return;
    const step = platform.steps[session.stepIndex];
    if (!step) return;
    queueSuperAgentHandoff({
      prompt: say('Help me with “{title}” — {name}: {step}', {
        title: session.gameTitle,
        name: say(platform.name),
        step: say(step.title),
      }),
      hiddenInstructions: [
        `The user asked for help on step ${session.stepIndex + 1} of ${platform.steps.length} (${say(step.title)}) while publishing “${session.gameTitle}” (game ID ${session.gameId}) to ${say(platform.name)}.`,
        say(step.why),
        ...step.todo.map(item => say(item)),
        ...(step.links ?? []).map(link => `${say(link.label)}: ${link.href}`),
        'Answer concisely and practically. Do not claim platform actions you cannot verify.',
      ].join('\n'),
      mode: 'game',
      newChat: !session.chatId,
      autoSend: true,
      ...(session.chatId ? { existingChatId: session.chatId, openExistingChat: true } : {}),
    });
  },
  /**
   * WeChat Mini Game: runs completely inside the right-hand publish panel using the local
   * WeChat service (gateway/wechat-minigame.ts) and silent background porting when needed.
   */
  startWechat(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    const run = platformRuns.get(artifactId);
    update(artifactId, {
      wechat: { status: session.wechat?.status, savedAppIds: session.wechat?.savedAppIds },
      status: WAITING,
    });
    gamePublishActions.watchWechat(artifactId);
    void wechatClient.listCredentials().then(({ saved }) => {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'wechat') return;
      patchWechat(artifactId, { savedAppIds: saved.map(item => item.appid) });
    }).catch(() => {});
  },
  setWechatStep(artifactId: string, stepIndex: number) {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat') return;
    if (stepIndex < 0 || stepIndex > 2) return;
    patchWechat(artifactId, { selectedStep: stepIndex, actionError: undefined, keyError: undefined });
  },
  /** Reads the progress now and every few seconds while the WeChat panel is open. */
  watchWechat(artifactId: string) {
    stopWechatPoll(artifactId);
    void gamePublishActions.refreshWechat(artifactId);
    wechatPolls.set(artifactId, setInterval(() => {
      const session = sessions.get(artifactId);
      if (!session || session.platformId !== 'wechat' || !session.open) { stopWechatPoll(artifactId); return; }
      void gamePublishActions.refreshWechat(artifactId);
    }, WECHAT_POLL_MS));
  },
  async refreshWechat(artifactId: string): Promise<void> {
    const session = sessions.get(artifactId);
    if (!session) return;
    const run = platformRuns.get(artifactId);
    try {
      const status = await wechatClient.state(session.gameId);
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'wechat') return;
      const busyPort = sessions.get(artifactId)?.wechat?.busyAction === 'port';
      patchWechat(artifactId, {
        status,
        error: undefined,
        ...(status.project?.portReady ? { portFailure: undefined } : {}),
      });
      const done = status.steps.filter(step => !step.later).every(step => step.status === 'done');
      update(artifactId, {
        status: done
          ? { tone: 'done', key: 'Testers can play it now' }
          : busyPort
            ? { tone: 'running', key: 'The Agent is porting the game' }
            : WAITING,
      });
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return;
      patchWechat(artifactId, { error: error instanceof Error ? error.message : String(error) });
    }
  },
  async saveWechatAppId(artifactId: string, rawAppId: string): Promise<WechatPublishStatus | null> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat') return null;
    const appid = rawAppId.trim();
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'appid', actionError: undefined });
    try {
      const status = await wechatClient.setAppId(session.gameId, appid);
      if (platformRuns.get(artifactId) !== run) return null;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: undefined, error: undefined });
      return status;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return null;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      return null;
    }
  },
  /** Sends the .key file directly to the local service; the text never enters the conversation or Agent context. */
  async saveWechatKey(artifactId: string, privateKey: string, appidOverride?: string): Promise<boolean> {
    const session = sessions.get(artifactId);
    const appid = (appidOverride?.trim() || session?.wechat?.status?.appid || '').trim();
    if (!session?.wechat || session.wechat.keySaving || !appid) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { keySaving: true, keyError: undefined, actionError: undefined });
    try {
      if (session.wechat.status?.appid?.toLowerCase() !== appid.toLowerCase()) {
        const updated = await wechatClient.setAppId(session.gameId, appid);
        if (platformRuns.get(artifactId) !== run) return false;
        patchWechat(artifactId, { status: updated });
      }
      await wechatClient.saveKey(appid, privateKey);
      if (platformRuns.get(artifactId) !== run) return false;
      const existing = sessions.get(artifactId)?.wechat?.savedAppIds ?? [];
      const lower = appid.toLowerCase();
      patchWechat(artifactId, {
        keySaving: false,
        keyError: undefined,
        savedAppIds: existing.includes(lower) ? existing : [...existing, lower].sort(),
      });
      await gamePublishActions.refreshWechat(artifactId);
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { keySaving: false, keyError: error instanceof Error ? error.message : String(error) });
      return false;
    }
  },
  async checkWechatIp(artifactId: string): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'ip', actionError: undefined });
    try {
      const status = await wechatClient.ipCheck(session.gameId);
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: undefined, error: undefined });
      return Boolean(status.ipCheck?.allowed);
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      await gamePublishActions.refreshWechat(artifactId);
      return false;
    }
  },
  /**
   * Runs silent background Agent porting into `wechat-minigame/` without touching the user's conversation
   * or sidebar. When a run finishes with a recoverable verification issue (missing entry files, > 4 MB main
   * package, or failed smoke test), automatically performs up to 2 targeted self-repair rounds before
   * surfacing a failure card.
   */
  async portWechatGame(artifactId: string): Promise<boolean> {
    const initial = sessions.get(artifactId);
    if (!initial?.wechat || initial.platformId !== 'wechat' || initial.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    const isCurrent = () => platformRuns.get(artifactId) === run && sessions.get(artifactId)?.platformId === 'wechat';
    cancelAutoFix(artifactId);
    patchWechat(artifactId, {
      busyAction: 'port',
      actionError: undefined,
      portFailure: undefined,
      portStatusKey: undefined,
      portStatusVars: undefined,
    });
    update(artifactId, { status: { tone: 'running', key: 'The Agent is porting the game' } });

    const MAX_PORT_ATTEMPTS = 3;
    const MAX_PORT_POLLS = 150;
    let cancelled = false;
    let activeCleanup: (() => void) | null = null;
    autoFixCleanups.set(artifactId, () => {
      cancelled = true;
      activeCleanup?.();
    });

    const runSingleAttempt = async (session: GamePublishSession): Promise<
      | { kind: 'done' }
      | { kind: 'cancelled' }
      | { kind: 'no-agent' }
      | { kind: 'fatal'; outcome: { timedOut?: boolean; waiting?: boolean; errorMessage?: string } }
    > => {
      const started = await startBackgroundSuperAgentTask({
        title: `${SILENT_PUBLISH_CHAT_PREFIX}wechat-port:${session.gameId}`,
        prompt: say('Port “{title}” to a WeChat Mini Game', { title: session.gameTitle }),
        hiddenInstructions: wechatPortInstructions(session),
        mode: 'game',
      });
      if (cancelled || !isCurrent()) {
        if (started.ok) {
          void stopSuperAgentChat(started.chat.id).catch(() => {});
          void deleteSuperAgentChat(started.chat.id).catch(() => {});
        }
        return { kind: 'cancelled' };
      }
      if (!started.ok) return { kind: 'no-agent' };

      const tempChatId = started.chat.id;
      const untrackSilentChat = trackSilentPublishChat(tempChatId);
      return await new Promise(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let polls = 0;
        let settled = false;
        const finishAttempt = (
          stopRunning: boolean,
          result:
            | { kind: 'done' }
            | { kind: 'cancelled' }
            | { kind: 'fatal'; outcome: { timedOut?: boolean; waiting?: boolean; errorMessage?: string } },
        ) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          activeCleanup = null;
          untrackSilentChat();
          if (stopRunning) void stopSuperAgentChat(tempChatId).catch(() => {});
          void deleteSuperAgentChat(tempChatId).catch(() => {});
          resolve(result);
        };
        activeCleanup = () => finishAttempt(true, { kind: 'cancelled' });

        const poll = async () => {
          if (cancelled || !isCurrent()) { finishAttempt(true, { kind: 'cancelled' }); return; }
          polls += 1;
          try {
            const { conversation } = await getSuperAgentChat(tempChatId, { fresh: true });
            if (cancelled || !isCurrent()) { finishAttempt(true, { kind: 'cancelled' }); return; }
            if (conversation.state === 'running' && polls < MAX_PORT_POLLS) {
              timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
              return;
            }
            const timedOut = conversation.state === 'running' && polls >= MAX_PORT_POLLS;
            const waiting = conversation.state === 'waiting';
            const errorMessage = conversation.error
              || (conversation.state === 'failed' ? 'Agent task failed' : undefined);
            if (timedOut || waiting || errorMessage) {
              finishAttempt(timedOut || waiting, { kind: 'fatal', outcome: { timedOut, waiting, errorMessage } });
            } else {
              finishAttempt(false, { kind: 'done' });
            }
          } catch (error) {
            if (cancelled || !isCurrent()) { finishAttempt(false, { kind: 'cancelled' }); return; }
            if (polls < 3) {
              timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
              return;
            }
            finishAttempt(false, { kind: 'fatal', outcome: { errorMessage: error instanceof Error ? error.message : String(error) } });
          }
        };

        if (started.chat.state === 'running') {
          timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
        } else if (started.chat.state === 'waiting' || started.chat.state === 'failed' || started.chat.error) {
          finishAttempt(started.chat.state === 'waiting', {
            kind: 'fatal',
            outcome: {
              waiting: started.chat.state === 'waiting',
              errorMessage: started.chat.error || (started.chat.state === 'failed' ? 'Agent task failed' : undefined),
            },
          });
        } else {
          finishAttempt(false, { kind: 'done' });
        }
      });
    };

    try {
      for (let attempt = 1; attempt <= MAX_PORT_ATTEMPTS; attempt += 1) {
        const currentSession = sessions.get(artifactId);
        if (cancelled || !isCurrent() || !currentSession) return false;
        const result = await runSingleAttempt(currentSession);
        if (result.kind === 'cancelled' || cancelled || !isCurrent()) return false;
        if (result.kind === 'no-agent') {
          patchWechat(artifactId, {
            busyAction: undefined,
            portStatusKey: undefined,
            portStatusVars: undefined,
            portFailure: attempt === 1
              ? {
                  kind: 'transient',
                  reasonKey: 'No local Agent is configured to port this game.',
                  fixKey: 'Enable a local Agent in Settings, then try again.',
                }
              : diagnoseWechatPortFailure(sessions.get(artifactId)?.wechat?.status),
          });
          update(artifactId, { status: WAITING });
          return false;
        }
        await gamePublishActions.refreshWechat(artifactId);
        if (cancelled || !isCurrent()) return false;
        const latestStatus = sessions.get(artifactId)?.wechat?.status;
        if (latestStatus?.project?.portReady) {
          patchWechat(artifactId, {
            busyAction: undefined,
            actionError: undefined,
            portFailure: undefined,
            portStatusKey: undefined,
            portStatusVars: undefined,
          });
          update(artifactId, { status: WAITING });
          return true;
        }
        if (result.kind === 'fatal') {
          patchWechat(artifactId, {
            busyAction: undefined,
            actionError: undefined,
            portStatusKey: undefined,
            portStatusVars: undefined,
            portFailure: diagnoseWechatPortFailure(latestStatus, result.outcome),
          });
          update(artifactId, { status: WAITING });
          return false;
        }
        if (attempt < MAX_PORT_ATTEMPTS) {
          const repair = wechatAutoRepairStatus(latestStatus);
          patchWechat(artifactId, {
            portStatusKey: repair.key,
            portStatusVars: repair.vars,
          });
          continue;
        }
        patchWechat(artifactId, {
          busyAction: undefined,
          actionError: undefined,
          portStatusKey: undefined,
          portStatusVars: undefined,
          portFailure: diagnoseWechatPortFailure(latestStatus),
        });
        update(artifactId, { status: WAITING });
        return false;
      }
      return false;
    } catch (error) {
      if (!isCurrent()) return false;
      patchWechat(artifactId, {
        busyAction: undefined,
        portStatusKey: undefined,
        portStatusVars: undefined,
        portFailure: diagnoseWechatPortFailure(sessions.get(artifactId)?.wechat?.status, {
          errorMessage: error instanceof Error ? error.message : String(error),
        }),
      });
      update(artifactId, { status: WAITING });
      return false;
    } finally {
      if (isCurrent()) autoFixCleanups.delete(artifactId);
    }
  },
  /** Stops an in-progress silent background WeChat porting run and cleans up its hidden task. */
  cancelWechatPort(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction !== 'port') return;
    cancelAutoFix(artifactId);
    patchWechat(artifactId, {
      busyAction: undefined,
      portStatusKey: undefined,
      portStatusVars: undefined,
    });
    update(artifactId, { status: WAITING });
    void gamePublishActions.refreshWechat(artifactId);
  },
  /** Hands off a failed WeChat Mini Game port into the user's active conversation so the user and Agent can make trade-offs together. */
  askWechatPortHelp(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat') return;
    const status = session.wechat.status;
    const failure = session.wechat.portFailure
      ?? (!status?.project?.portReady && status?.project?.exists ? diagnoseWechatPortFailure(status) : undefined);
    const reasonText = failure
      ? say(failure.reasonKey, failure.reasonVars)
      : session.wechat.actionError
        ? say(session.wechat.actionError)
        : say('Porting failed');
    const project = status?.project;
    const facts = project
      ? `Current wechat-minigame/ status: exists=${project.exists}, hasGameJs=${project.hasGameJs}, hasGameJson=${project.hasGameJson}, totalBytes=${formatBytes(project.totalBytes)} (limit ${formatBytes(project.mainPackageLimitBytes)}), portReady=${project.portReady}.`
      : 'Current wechat-minigame/ status: unavailable.';
    queueSuperAgentHandoff({
      prompt: say('Help me fix WeChat Mini Game porting for “{title}”', { title: session.gameTitle }),
      hiddenInstructions: [
        `Automatic WeChat Mini Game porting (including automatic self-repair rounds) failed for “${session.gameTitle}” (game ID ${session.gameId}).`,
        `Failure reason shown to the user: ${reasonText}`,
        facts,
        'Inspect the source game files and wechat-minigame/ using openmotion_game_* tools.',
        'Explain the specific blocker concisely in plain language. If resolving it requires product trade-offs (for example, trimming or compressing large images, audio, or 3D models to fit under WeChat’s 4 MB main package limit, or simplifying unsupported DOM/WebGL features), present concrete options and ask the user how they would like to proceed before making destructive asset cuts.',
        'Once resolved, ensure wechat-minigame/ passes node wechat-minigame/mock-wx-test.js and writes wechat-minigame/port-report.json with {"smokeTest":"passed",...} so the right-hand publish panel updates automatically.',
      ].join('\n'),
      mode: 'game',
      newChat: !session.chatId,
      autoSend: true,
      ...(session.chatId ? { existingChatId: session.chatId, openExistingChat: true } : {}),
    });
  },
  async createWechatPreview(artifactId: string): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'preview', actionError: undefined });
    try {
      const status = await wechatClient.preview(session.gameId);
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: undefined, error: undefined });
      return Boolean(status.preview);
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      await gamePublishActions.refreshWechat(artifactId);
      return false;
    }
  },
  async uploadWechatVersion(artifactId: string, version: string, desc: string, confirmMissing?: boolean): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'upload', actionError: undefined });
    try {
      const status = await wechatClient.upload(session.gameId, { version, desc, ...(confirmMissing ? { confirmMissing } : {}) });
      if (platformRuns.get(artifactId) !== run) return false;
      const failedMsg = status.upload?.state === 'failed' ? status.upload.error : undefined;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: failedMsg, error: undefined });
      if (status.upload?.state === 'done') {
        const latest = sessions.get(artifactId)!;
        update(artifactId, {
          published: latest.published.includes('wechat') ? latest.published : [...latest.published, 'wechat'],
        });
      }
      return status.upload?.state === 'done';
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      await gamePublishActions.refreshWechat(artifactId);
      return false;
    }
  },
  async confirmWechatStep(artifactId: string, step: WechatConfirmStepKey): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'confirm', actionError: undefined });
    try {
      const status = await wechatClient.confirm(session.gameId, step);
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: undefined, error: undefined });
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      return false;
    }
  },
  async confirmWechatUpload(artifactId: string, present: boolean): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.wechat || session.platformId !== 'wechat' || session.wechat.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchWechat(artifactId, { busyAction: 'confirm', actionError: undefined });
    try {
      const status = await wechatClient.confirmUpload(session.gameId, present);
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { status, busyAction: undefined, actionError: undefined, error: undefined });
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      patchWechat(artifactId, { busyAction: undefined, actionError: error instanceof Error ? error.message : String(error) });
      return false;
    }
  },
  /**
   * CrazyGames: runs completely inside the right-hand publish panel (3-step stepper: Build → QA Test → Submit)
   * backed by gateway/crazygames-publish.ts, silent background Agent adaptation, and browser-built 3-ratio covers.
   */
  startCrazyGames(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session) return;
    update(artifactId, {
      crazygames: {
        status: session.crazygames?.status,
        covers: session.crazygames?.covers,
      },
      status: WAITING,
    });
    void gamePublishActions.refreshCrazyGames(artifactId, { autoExport: true });
  },
  setCrazyGamesStep(artifactId: string, stepIndex: number) {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames') return;
    if (stepIndex < 0 || stepIndex > 2) return;
    patchCrazyGames(artifactId, { selectedStep: stepIndex, actionError: undefined });
    if (stepIndex === 2 && !session.crazygames.covers) {
      void gamePublishActions.buildCrazyGamesCovers(artifactId);
    }
  },
  async refreshCrazyGames(artifactId: string, options?: { autoExport?: boolean }): Promise<void> {
    const session = sessions.get(artifactId);
    if (!session || session.platformId !== 'crazygames') return;
    const run = platformRuns.get(artifactId);
    try {
      const status = await crazygamesClient.state(session.gameId);
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return;
      patchCrazyGames(artifactId, { status, error: undefined });
      const submitDone = status.steps.find(step => step.key === 'submit')?.status === 'done';
      const qaDone = status.steps.find(step => step.key === 'qa_tool')?.status === 'done';
      if (submitDone) {
        const latest = sessions.get(artifactId)!;
        update(artifactId, {
          published: latest.published.includes('crazygames') ? latest.published : [...latest.published, 'crazygames'],
          status: { tone: 'done', key: 'Submitted to CrazyGames' },
        });
      } else {
        update(artifactId, { status: WAITING });
      }
      if (options?.autoExport && !status.lastExport) {
        void gamePublishActions.exportCrazyGamesPackage(artifactId, { mode: status.mode, allowAutoFix: true });
      } else if (qaDone && !sessions.get(artifactId)?.crazygames?.covers) {
        void gamePublishActions.buildCrazyGamesCovers(artifactId);
      }
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return;
      patchCrazyGames(artifactId, { error: error instanceof Error ? error.message : String(error) });
    }
  },
  async setCrazyGamesMode(artifactId: string, mode: CrazyGamesLaunchMode): Promise<void> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames') return;
    if (session.crazygames.busyAction) return;
    const run = platformRuns.get(artifactId);
    cancelAutoFix(artifactId);
    patchCrazyGames(artifactId, {
      busyAction: 'mode',
      actionError: undefined,
      autoFixAttempted: false,
      autoFixFailure: undefined,
      selectedStep: 0,
    });
    try {
      const status = await crazygamesClient.setMode(session.gameId, mode);
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return;
      patchCrazyGames(artifactId, { status, busyAction: undefined, error: undefined });
      await gamePublishActions.exportCrazyGamesPackage(artifactId, { mode, allowAutoFix: true });
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return;
      patchCrazyGames(artifactId, {
        busyAction: undefined,
        actionError: error instanceof Error ? error.message : String(error),
      });
    }
  },
  async exportCrazyGamesPackage(
    artifactId: string,
    options?: { mode?: CrazyGamesLaunchMode; allowAutoFix?: boolean; resetCovers?: boolean },
  ): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames') return false;
    const run = platformRuns.get(artifactId);
    const mode = options?.mode ?? session.crazygames.status?.mode ?? 'full';
    patchCrazyGames(artifactId, {
      busyAction: 'export',
      actionError: undefined,
      error: undefined,
      ...(options?.resetCovers ? { covers: undefined } : {}),
    });
    update(artifactId, { status: { tone: 'running', key: 'Building CrazyGames ZIP' } });
    try {
      const res = await crazygamesClient.exportPackage(session.gameId, { mode });
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      const status: CrazyGamesPublishStatus = {
        gameId: res.gameId,
        mode: res.mode,
        modeConfirmed: res.modeConfirmed,
        steps: res.steps,
        current: res.current,
        lastAudit: res.lastAudit,
        lastExport: res.lastExport,
        mediaKit: res.mediaKit ?? null,
        listingDraft: res.listingDraft,
        portalUrls: res.portalUrls,
      };
      const alreadyTriedAutoFix = Boolean(sessions.get(artifactId)?.crazygames?.autoFixAttempted);
      patchCrazyGames(artifactId, {
        status,
        busyAction: undefined,
        actionError: undefined,
        ...(res.failedCount === 0 ? { autoFixFailure: undefined } : {}),
      });
      if (res.failedCount > 0 && options?.allowAutoFix !== false && !alreadyTriedAutoFix) {
        void gamePublishActions.runCrazyGamesBackgroundAgent(artifactId, 'fix');
        return false;
      }
      update(artifactId, {
        status: res.failedCount === 0
          ? WAITING
          : { tone: 'error', key: 'CrazyGames compliance check found blocking issues' },
      });
      return res.failedCount === 0;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      patchCrazyGames(artifactId, {
        busyAction: undefined,
        actionError: error instanceof Error ? error.message : String(error),
      });
      update(artifactId, { status: { tone: 'error', key: 'Could not build the CrazyGames ZIP' } });
      return false;
    }
  },
  async runCrazyGamesBackgroundAgent(artifactId: string, kind: 'fix' | 'native-sdk'): Promise<void> {
    const initial = sessions.get(artifactId);
    if (!initial?.crazygames || initial.platformId !== 'crazygames') return;
    const run = platformRuns.get(artifactId);
    const isCurrent = () => platformRuns.get(artifactId) === run && sessions.get(artifactId)?.platformId === 'crazygames';
    const mode = initial.crazygames.status?.mode ?? 'full';
    cancelAutoFix(artifactId);
    patchCrazyGames(artifactId, {
      busyAction: kind === 'fix' ? 'autofix' : 'native-sdk',
      ...(kind === 'fix' ? { autoFixAttempted: true } : {}),
      autoFixFailure: undefined,
      actionError: undefined,
      autoFixStatusKey: kind === 'fix'
        ? 'Automatically fixing CrazyGames compliance issues in the background…'
        : 'Wiring native CrazyGames SDK v3 and ad hooks in the background…',
    });
    update(artifactId, {
      status: {
        tone: 'running',
        key: kind === 'fix' ? 'Adapting the game for CrazyGames' : 'Wiring native CrazyGames SDK v3',
      },
    });

    let cancelled = false;
    let activeCleanup: (() => void) | null = null;
    autoFixCleanups.set(artifactId, () => {
      cancelled = true;
      activeCleanup?.();
    });

    try {
      const started = await startBackgroundSuperAgentTask({
        title: `${SILENT_PUBLISH_CHAT_PREFIX}crazygames-${kind}:${initial.gameId}`,
        prompt: kind === 'fix'
          ? say('Fix CrazyGames compliance blockers for “{title}”', { title: initial.gameTitle })
          : say('Wire native CrazyGames SDK v3 into “{title}”', { title: initial.gameTitle }),
        hiddenInstructions: crazygamesBackgroundInstructions(initial, kind),
        mode: 'game',
      });
      if (cancelled || !isCurrent()) {
        if (started.ok) {
          void stopSuperAgentChat(started.chat.id).catch(() => {});
          void deleteSuperAgentChat(started.chat.id).catch(() => {});
        }
        return;
      }
      if (!started.ok) {
        patchCrazyGames(artifactId, {
          busyAction: undefined,
          autoFixStatusKey: undefined,
          autoFixFailure: {
            kind: 'transient',
            reasonKey: 'No local Agent is available for automatic adaptation right now.',
            fixKey: 'Check your local Agent connection in Settings, or ask the Agent in chat.',
          },
        });
        update(artifactId, { status: WAITING });
        return;
      }

      const tempChatId = started.chat.id;
      const untrackSilentChat = trackSilentPublishChat(tempChatId);
      const outcome = await new Promise<
        | { kind: 'done' }
        | { kind: 'cancelled' }
        | { kind: 'fatal'; timedOut?: boolean; waiting?: boolean; errorMessage?: string }
      >(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let polls = 0;
        let settled = false;
        const finishAttempt = (
          stopRunning: boolean,
          result:
            | { kind: 'done' }
            | { kind: 'cancelled' }
            | { kind: 'fatal'; timedOut?: boolean; waiting?: boolean; errorMessage?: string },
        ) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          activeCleanup = null;
          untrackSilentChat();
          if (stopRunning) void stopSuperAgentChat(tempChatId).catch(() => {});
          void deleteSuperAgentChat(tempChatId).catch(() => {});
          resolve(result);
        };
        activeCleanup = () => finishAttempt(true, { kind: 'cancelled' });

        const poll = async () => {
          if (cancelled || !isCurrent()) { finishAttempt(true, { kind: 'cancelled' }); return; }
          polls += 1;
          try {
            const { conversation } = await getSuperAgentChat(tempChatId, { fresh: true });
            if (cancelled || !isCurrent()) { finishAttempt(true, { kind: 'cancelled' }); return; }
            if (conversation.state === 'running' && polls < AUTO_FIX_MAX_POLLS) {
              timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
              return;
            }
            const timedOut = conversation.state === 'running' && polls >= AUTO_FIX_MAX_POLLS;
            const waiting = conversation.state === 'waiting';
            const errorMessage = conversation.error
              || (conversation.state === 'failed' ? 'Agent task failed' : undefined);
            if (timedOut || waiting || errorMessage) {
              finishAttempt(timedOut || waiting, { kind: 'fatal', timedOut, waiting, errorMessage });
            } else {
              finishAttempt(false, { kind: 'done' });
            }
          } catch (error) {
            if (cancelled || !isCurrent()) { finishAttempt(false, { kind: 'cancelled' }); return; }
            if (polls < 3) {
              timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
              return;
            }
            finishAttempt(false, { kind: 'fatal', errorMessage: error instanceof Error ? error.message : String(error) });
          }
        };
        timer = setTimeout(() => void poll(), AUTO_FIX_POLL_MS);
      });

      if (cancelled || !isCurrent() || outcome.kind === 'cancelled') return;

      patchCrazyGames(artifactId, { autoFixStatusKey: undefined });

      if (outcome.kind === 'fatal') {
        const failure: CrazyGamesAutoFixFailure = outcome.timedOut
          ? { kind: 'transient', reasonKey: 'Automatic adaptation timed out.', fixKey: 'Try rebuilding or ask the Agent in chat.' }
          : outcome.waiting
            ? { kind: 'transient', reasonKey: 'Automatic adaptation paused waiting for approval.', fixKey: 'Check Agent permissions in Settings or ask the Agent in chat.' }
            : { kind: 'transient', reasonKey: 'Automatic adaptation stopped: {message}', reasonVars: { message: outcome.errorMessage ?? 'Unknown error' }, fixKey: 'Try again or ask the Agent in chat.' };
        patchCrazyGames(artifactId, { busyAction: undefined, autoFixFailure: failure });
        update(artifactId, { status: { tone: 'error', key: 'Could not adapt automatically' } });
        return;
      }

      const ok = await gamePublishActions.exportCrazyGamesPackage(artifactId, { mode, allowAutoFix: false, resetCovers: true });
      if (!isCurrent()) return;
      if (!ok) {
        patchCrazyGames(artifactId, {
          autoFixFailure: {
            kind: 'project',
            reasonKey: 'Some CrazyGames compliance checks still need attention after automatic adaptation.',
            fixKey: 'Ask the Agent in chat to review the remaining issues with you.',
          },
        });
      }
    } finally {
      if (autoFixCleanups.has(artifactId)) autoFixCleanups.delete(artifactId);
    }
  },
  cancelCrazyGamesAutoFix(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames') return;
    cancelAutoFix(artifactId);
    patchCrazyGames(artifactId, { busyAction: undefined, autoFixStatusKey: undefined });
    update(artifactId, { status: WAITING });
  },
  askCrazyGamesHelp(artifactId: string, kind: 'fix' | 'qa' | 'native-sdk' = 'fix') {
    const session = sessions.get(artifactId);
    if (!session || session.platformId !== 'crazygames') return;
    const status = session.crazygames?.status;
    const mode = status?.mode ?? 'full';
    const failedLines = (status?.lastExport?.checks ?? status?.lastAudit?.checks ?? [])
      .filter(check => check.tone === 'fail')
      .map(check => `- ${check.label}: ${translate('en', check.value, check.vars)}`);
    const prompt = kind === 'qa'
      ? say('Help me fix a CrazyGames QA Tool issue for “{title}”', { title: session.gameTitle })
      : kind === 'native-sdk'
        ? say('Wire native CrazyGames SDK v3 and ads into “{title}”', { title: session.gameTitle })
        : say('Help me fix CrazyGames publish blockers for “{title}”', { title: session.gameTitle });
    const hiddenInstructions = [
      `The user asked for help publishing “${session.gameTitle}” (game ID ${session.gameId}) to CrazyGames (${mode === 'basic' ? 'Basic Launch · 50 MB' : 'Full Launch · HTML5 SDK v3 · 250 MB'}).`,
      'Read openmotion://workflow/game/crazygames (openmotion_read_workflow(workflow="game", section="crazygames")) and call openmotion_game_crazygames(id, action="status").',
      ...(kind === 'fix' && failedLines.length > 0 ? ['Current blocking compliance checks:', ...failedLines] : []),
      ...(kind === 'qa' ? ['Ask the user for the QA Tool error/console log or screenshot if not already provided, fix the cause in the game source, validate, and run openmotion_game_crazygames(id, action="export") so the publish panel refreshes the ZIP.'] : []),
      ...(kind === 'native-sdk' ? ['Inspect index.html and entry scripts, wire native CrazyGames HTML5 SDK v3 (init, loadingStart/Stop, gameplayStart/Stop, happytime, muteAudio listener, and optional midgame/rewarded ads at natural transitions), validate, and run openmotion_game_crazygames(id, action="export").'] : []),
      'Never open developer.crazygames.com or crazygames.com/preview inside the embedded preview browser (Google OAuth blocks embedded headless browsers); direct the user to the external links in the right-hand publish panel.',
    ].join('\n');
    queueSuperAgentHandoff({
      prompt,
      hiddenInstructions,
      mode: 'game',
      newChat: !session.chatId,
      autoSend: true,
      ...(session.chatId ? { existingChatId: session.chatId, openExistingChat: true } : {}),
      ...(!session.chatId && session.artifact ? { initialArtifact: { ...session.artifact, id: session.artifactId }, title: session.gameTitle } : {}),
    });
  },
  async downloadCrazyGamesZip(artifactId: string, onNotify?: (message: string, tone?: 'info' | 'error') => void): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames' || session.crazygames.downloading) return false;
    const run = platformRuns.get(artifactId);
    const fileName = session.crazygames.status?.lastExport?.fileName ?? `${gameSlug(session.gameTitle, session.gameId)}-crazygames.zip`;
    patchCrazyGames(artifactId, { downloading: true, actionError: undefined });
    try {
      const blob = await crazygamesClient.downloadZip(session.gameId);
      if (platformRuns.get(artifactId) !== run) return false;
      downloadPackage({ fileName, blob });
      patchCrazyGames(artifactId, { downloading: false });
      onNotify?.(say('Downloaded {file}', { file: fileName }));
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      const message = error instanceof Error ? error.message : String(error);
      patchCrazyGames(artifactId, { downloading: false, actionError: message });
      onNotify?.(say('Could not download the ZIP: {message}', { message }), 'error');
      return false;
    }
  },
  async revealCrazyGamesFolder(
    artifactId: string,
    target: CrazyGamesRevealTarget,
    onNotify?: (message: string, tone?: 'info' | 'error') => void,
  ): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames' || session.crazygames.revealingTarget) return false;
    const run = platformRuns.get(artifactId);
    patchCrazyGames(artifactId, { revealingTarget: target, actionError: undefined });
    try {
      await crazygamesClient.revealFolder(session.gameId, target);
      if (platformRuns.get(artifactId) !== run) return false;
      patchCrazyGames(artifactId, { revealingTarget: undefined });
      onNotify?.(target === 'media'
        ? say('Opened the media folder on your computer')
        : say('Opened the upload folder on your computer'));
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      const message = error instanceof Error ? error.message : String(error);
      patchCrazyGames(artifactId, { revealingTarget: undefined, actionError: message });
      onNotify?.(message, 'error');
      return false;
    }
  },
  async generateCrazyGamesMedia(
    artifactId: string,
    onNotify?: (message: string, tone?: 'info' | 'error') => void,
  ): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames' || session.crazygames.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchCrazyGames(artifactId, { busyAction: 'media', mediaError: undefined, actionError: undefined });
    update(artifactId, { status: { tone: 'running', key: 'Recording CrazyGames covers & videos' } });
    try {
      const status = await crazygamesClient.generateMedia(session.gameId);
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      patchCrazyGames(artifactId, { status, busyAction: undefined, mediaError: undefined, actionError: undefined });
      update(artifactId, { status: WAITING });
      onNotify?.(say('Generated 3 covers and 2 muted preview videos'));
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      const message = error instanceof Error ? error.message : String(error);
      patchCrazyGames(artifactId, { busyAction: undefined, mediaError: message });
      update(artifactId, { status: WAITING });
      onNotify?.(message, 'error');
      return false;
    }
  },
  async downloadCrazyGamesMediaZip(
    artifactId: string,
    onNotify?: (message: string, tone?: 'info' | 'error') => void,
  ): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames' || session.crazygames.downloadingMedia) return false;
    const run = platformRuns.get(artifactId);
    const title = session.crazygames.status?.listingDraft.title || session.gameTitle;
    const fileName = `${gameSlug(title, session.gameId)}-crazygames-media.zip`;
    patchCrazyGames(artifactId, { downloadingMedia: true, mediaError: undefined });
    try {
      const blob = await crazygamesClient.downloadMediaZip(session.gameId);
      if (platformRuns.get(artifactId) !== run) return false;
      downloadPackage({ fileName, blob });
      patchCrazyGames(artifactId, { downloadingMedia: false });
      onNotify?.(say('Downloaded {file}', { file: fileName }));
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run) return false;
      const message = error instanceof Error ? error.message : String(error);
      patchCrazyGames(artifactId, { downloadingMedia: false, mediaError: message });
      onNotify?.(message, 'error');
      return false;
    }
  },
  async buildCrazyGamesCovers(
    artifactId: string,
    options?: { download?: boolean; onNotify?: (message: string, tone?: 'info' | 'error') => void },
  ): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames?.status || session.platformId !== 'crazygames') return false;
    if (session.crazygames.covers?.state === 'ready' && session.crazygames.covers.result) {
      if (options?.download) {
        downloadPackage(session.crazygames.covers.result);
        options.onNotify?.(say('Downloaded {file}', { file: session.crazygames.covers.result.fileName }));
      }
      return true;
    }
    if (session.crazygames.covers?.state === 'building') return false;
    const run = platformRuns.get(artifactId);
    patchCrazyGames(artifactId, { covers: { state: 'building' } });
    try {
      const result = await buildCrazyGamesStoreArt({
        gameId: session.gameId,
        slug: gameSlug(session.gameTitle, session.gameId),
        listingDraft: session.crazygames.status.listingDraft,
      });
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      patchCrazyGames(artifactId, { covers: { state: 'ready', result } });
      if (options?.download) {
        downloadPackage(result);
        options.onNotify?.(say('Downloaded {file}', { file: result.fileName }));
      }
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      const message = error instanceof Error ? error.message : String(error);
      patchCrazyGames(artifactId, { covers: { state: 'failed', error: message } });
      if (options?.download) options.onNotify?.(message, 'error');
      return false;
    }
  },
  async confirmCrazyGamesStep(artifactId: string, step: CrazyGamesConfirmStep): Promise<boolean> {
    const session = sessions.get(artifactId);
    if (!session?.crazygames || session.platformId !== 'crazygames' || session.crazygames.busyAction) return false;
    const run = platformRuns.get(artifactId);
    patchCrazyGames(artifactId, { busyAction: 'confirm', actionError: undefined });
    try {
      const status = await crazygamesClient.confirm(session.gameId, step);
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      const isSubmit = step === 'submit' || step === 'submitted' || step === 'portal_upload';
      const isQa = step === 'qa_tool';
      patchCrazyGames(artifactId, {
        status,
        busyAction: undefined,
        actionError: undefined,
        ...(isQa ? { selectedStep: 2 } : {}),
      });
      if (isQa && !sessions.get(artifactId)?.crazygames?.covers) {
        void gamePublishActions.buildCrazyGamesCovers(artifactId);
      }
      if (isSubmit) {
        const latest = sessions.get(artifactId)!;
        update(artifactId, {
          published: latest.published.includes('crazygames') ? latest.published : [...latest.published, 'crazygames'],
          status: { tone: 'done', key: 'Submitted to CrazyGames' },
        });
      }
      return true;
    } catch (error) {
      if (platformRuns.get(artifactId) !== run || sessions.get(artifactId)?.platformId !== 'crazygames') return false;
      patchCrazyGames(artifactId, {
        busyAction: undefined,
        actionError: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  },
  /** Closes the "DevTools not installed" notice; publishing continues without it. */
  dismissDevTool(artifactId: string) {
    const session = sessions.get(artifactId);
    if (!session || session.toolCheck?.state !== 'missing') return;
    update(artifactId, { toolCheck: { ...session.toolCheck, state: 'ok' } });
  },
  /** The user finished the current step (from the panel or the conversation card). */
  completeStep(artifactId: string, from?: GamePublishStepRef) {
    const session = sessions.get(artifactId);
    if (!session || session.view === 'result' || (from && !matchesStep(session, from))) return;
    const platform = sessionPublishPlatform(session);
    if (!platform || !stepInProgress(session) || !toolReady(session)) return;
    const step = platform.steps[session.stepIndex];
    const problem = step.pick && !session.picked
      ? 'Choose one first.'
      : step.fields ? storeLinkProblem(session.inputs)
        : step.kind === 'package' && session.package?.state !== 'ready' ? 'The package is not ready yet.'
          : step.kind === 'link' && !session.linkUrl ? 'Publish the OpenDesign link first.'
            : undefined;
    if (problem) { update(artifactId, { open: true, view: 'step', stepProblem: problem }); return; }
    const next = session.stepIndex + 1;
    if (next < platform.steps.length) {
      enterStep(artifactId, platform, next);
      return;
    }
    const latest = sessions.get(artifactId)!;
    update(artifactId, {
      stepIndex: platform.steps.length,
      maxStepIndex: platform.steps.length,
      view: 'result',
      published: latest.published.includes(platform.id) ? latest.published : [...latest.published, platform.id],
      status: { tone: 'done', key: 'Recorded what you did' },
    });
  },
};

export function useGamePublishSession(artifactId: string | null | undefined): GamePublishSession | undefined {
  return useSyncExternalStore(subscribe, () => (artifactId ? sessions.get(artifactId) : undefined));
}

export function gamePublishSessionFor(artifactId: string): GamePublishSession | undefined { return sessions.get(artifactId); }

/** Test helper. */
export function resetGamePublishStore() {
  for (const key of [...autoFixCleanups.keys()]) cancelAutoFix(key);
  for (const key of [...wechatPolls.keys()]) stopWechatPoll(key);
  sessions.clear();
  platformRuns.clear();
  emit();
}

/** Copies the published link and reports the real outcome. */
export async function copyGamePublishLink(url: string | undefined, notify: ((message: string, tone?: 'info' | 'error') => void) | undefined, t: (key: string) => string) {
  if (!url) return;
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try {
    await navigator.clipboard.writeText(full);
    notify?.(t('Link copied'));
  } catch {
    notify?.(t('Could not copy the link'), 'error');
  }
}
