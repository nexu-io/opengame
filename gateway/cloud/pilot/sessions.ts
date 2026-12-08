/**
 * Pilot session management for cloud conversations (OPEND-5965).
 *
 * Each conversation has at most one current Pilot session. Its ID is stored in `chat.threadId`, and
 * `chat.remote.session` records how it was created: the session number, the game it works on, the model,
 * the instructions version and the version of OpenGame's Skills package.
 *
 * - A session is created with the request ID `og-chat:<chat ID>:<session number>`. The ID and parameters are
 *   written to the conversation before Pilot is called. Pilot deduplicates by this ID, so a create whose
 *   result was lost is retried with the same ID on the next turn and returns the same session.
 * - A new session is started only when the conversation has none (first turn, or compaction cleared it),
 *   when the game or its Shelf project changes, when the instructions or Skills version changes (OPEND-6188),
 *   or when Pilot no longer has a usable session.
 *   Shelf-backed sessions must attest their project before each turn. Timeouts and unavailability
 *   preserve the current session because a new session loses the conversation's context.
 * - A new session's first input carries a local summary of the earlier conversation (`sessionSummary`).
 * - A session gets OpenGame's game Skills package from Prism and OpenGame's cloud MCP endpoint, where the Agent
 *   calls the game tools with the per-turn token `run.ts` sends (OPEND-6188).
 *
 * Sending the turn's input belongs to OPEND-5966, which calls these functions. Functions throw
 * `PilotSessionError` with a `code` the caller maps to a message.
 */
import { randomUUID } from 'node:crypto';
import type { PilotClient, SessionConfig, SessionSkillsConfig } from '@powerformer-internal/pilot-sdk';
import { MCP_HTTP_PATH } from '../../../shared/mcp-http.ts';
import { runtimeEnv, type RuntimeEnv } from '../../../shared/runtime-env.ts';
import type { SuperAgentChat, SuperAgentPilotSession } from '../../../shared/super-agent.ts';
import { conversationDigest } from '../../conversation-digest.ts';
import { observePilotRequest } from '../../../src/observability/metrics.ts';
import { pilotClient } from './client.ts';
import { attachedGameId } from './attachments.ts';
import { buildPilotInstructions, PILOT_INSTRUCTIONS_VERSION } from './instructions.ts';
import { splitModelValue } from './models.ts';

/** Creating or replacing a session, including one retry after a request conflict, gives up after this long. */
export const PILOT_SESSION_DEADLINE_MS = 30_000;

/** The chat line added when a session Pilot no longer has is replaced. */
export const PILOT_SESSION_RESTARTED_NOTICE = 'The cloud Agent session restarted. The earlier conversation was carried over as a summary.';

/** The parts of an active turn that session management reads. */
export interface PilotTurn {
  readonly chat: SuperAgentChat;
  /** The user message that started this turn; its game attachment decides the turn's game. */
  readonly turnUserMessageId?: string;
  readonly abortController?: AbortController;
}

export type PilotSessionGame = { gameId: string; shelfProjectId?: string };

/** OpenGame's game Skills package in Prism, pinned to one version per environment. */
export type PilotSkills = SessionSkillsConfig;

/** The Prism resource of OpenGame's Skills package, unless `APP_PILOT_SKILLS_RESOURCE_ID` names another. */
export const DEFAULT_PILOT_SKILLS_RESOURCE_ID = '01306d95-1eac-45cd-a2f4-35759cd20c0d';

/** Studios currently exposed to a cloud Pilot Agent turn (`src/mcp/server.ts` + `instructions.ts`). */
export const CLOUD_PILOT_ENABLED_STUDIOS = ['game'] as const;

export const VALID_PILOT_SKILLS_VERSION = /^[A-Za-z0-9._+-]{1,128}$/;

/** True only when the deployment explicitly enables candidate Skills version overrides for strategy evaluations. */
export function isEvalSkillOverrideAllowed(env: RuntimeEnv = runtimeEnv): boolean {
  return env.bool('pilotAllowEvalSkillOverride', false);
}

/** True only when the deployment explicitly enables headless ZIP archive import in cloud mode. */
export function isGameArchiveImportEnabled(env: RuntimeEnv = runtimeEnv): boolean {
  return env.bool('gameArchiveImportEnabled', false);
}

/** The configured Skills package; none without a pinned `APP_PILOT_SKILLS_VERSION`. */
export function configuredPilotSkills(env: RuntimeEnv = runtimeEnv): PilotSkills | undefined {
  const version = env.get('pilotSkillsVersion');
  return version ? { resourceId: env.get('pilotSkillsResourceId') ?? DEFAULT_PILOT_SKILLS_RESOURCE_ID, version } : undefined;
}

/** Resolves the effective Skills package for a conversation, applying a per-chat candidate version only when allowed. */
export function effectivePilotSkills(
  base: PilotSkills | undefined,
  chat: Pick<SuperAgentChat, 'remote'>,
  env: RuntimeEnv = runtimeEnv,
): PilotSkills | undefined {
  const override = chat.remote?.evalSkillsVersion;
  if (override && VALID_PILOT_SKILLS_VERSION.test(override) && isEvalSkillOverrideAllowed(env)) {
    return {
      resourceId: base?.resourceId ?? env.get('pilotSkillsResourceId') ?? DEFAULT_PILOT_SKILLS_RESOURCE_ID,
      version: override,
    };
  }
  return base;
}

/** OpenGame's cloud MCP endpoint at the public origin; none without a valid public origin. */
export function pilotMcpUrl(env: RuntimeEnv = runtimeEnv): string | undefined {
  const origin = env.get('publicOrigin');
  if (!origin) return undefined;
  try {
    return `${new URL(origin).origin}${MCP_HTTP_PATH}`;
  } catch {
    return undefined;
  }
}

export type PilotSession = {
  sessionId: string;
  /** True when the session was just created, so it has none of the earlier conversation. */
  fresh: boolean;
  /** The conversation's game; absent when the conversation has none. */
  game?: PilotSessionGame;
};

/** The Pilot SDK client calls used for a cloud turn. */
export type PilotSessionsClient = Pick<PilotClient, 'createSession' | 'getSession' | 'sendInput' | 'cancel' | 'getInput' | 'waitForInput' | 'events' | 'readHistory'>;

/** Session management as used by the turn runner (OPEND-5966). */
export interface PilotSessions {
  ensureSession(turn: PilotTurn): Promise<PilotSession>;
  /** Replaces a session Pilot no longer has; the result is always fresh. */
  rebuildSession(turn: PilotTurn): Promise<PilotSession>;
  /** Summary of the earlier conversation for a fresh session; empty on the first turn. Never throws. */
  sessionSummary(turn: PilotTurn): Promise<string>;
  createPilotClient(turn: PilotTurn): PilotSessionsClient;
}

export type PilotSessionErrorCode =
  | 'game_not_found'
  | 'model_unavailable'
  | 'model_not_entitled'
  | 'no_workspace_access'
  | 'pilot_unavailable'
  | 'skills_unavailable'
  | 'not_configured'
  | 'project_binding_unverified';

export class PilotSessionError extends Error {
  readonly code: PilotSessionErrorCode;
  constructor(code: PilotSessionErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PilotSessionError';
    this.code = code;
  }
}

export type PilotSessionsDeps = {
  /** Workspace data directory; its game store decides which games belong to the caller. */
  workspaceDir: string;
  /** Writes the conversation record and resolves once it is durable. */
  persist(turn: PilotTurn): Promise<unknown>;
  /** The Pilot client, or null when Pilot is not configured. Defaults to the process-wide client. */
  client?: () => PilotSessionsClient | null;
  /** Finds one of the workspace's own games; throws when it does not exist. Defaults to the game store. */
  locateGame?: (gameId: string) => Promise<PilotSessionGame>;
  /** OpenGame's Skills package for new sessions; a different version starts a new session. */
  skills?: PilotSkills;
  /** OpenGame's cloud MCP endpoint for new sessions. */
  mcpUrl?: string;
  log?: (message: string, detail: Record<string, unknown>) => void;
  deadlineMs?: number;
};

type SessionReason = 'first' | 'retry' | 'restarted' | 'game-changed' | 'upgraded' | 'missing';

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** The game store rejects a missing or malformed game ID with a `GameError`, which carries an HTTP status. */
function isGameStoreError(error: unknown): error is Error & { status: number } {
  return error instanceof Error && typeof (error as { status?: unknown }).status === 'number';
}

async function storeGame(workspaceDir: string, gameId: string): Promise<PilotSessionGame> {
  const { gameProjectsFor } = await import('../../../game-projects.ts');
  const games = gameProjectsFor(workspaceDir);
  const located = await games.locate(gameId, true);
  const project = await games.shelfProject(located.resolvedId);
  return { gameId: located.resolvedId, ...(project ? { shelfProjectId: project.projectId } : {}) };
}

function sameGame(record: SuperAgentPilotSession, game?: PilotSessionGame): boolean {
  return record.gameId === game?.gameId && record.shelfProjectId === game?.shelfProjectId;
}

/** Whether the session was created with the current instructions and Skills package. */
function currentSetup(record: SuperAgentPilotSession, skills: PilotSkills | undefined): boolean {
  return record.instructionsVersion === PILOT_INSTRUCTIONS_VERSION && record.skillsVersion === skills?.version;
}

async function verifyProject(client: PilotSessionsClient, sessionId: string, shelfProjectId: string, signal: AbortSignal) {
  const status = await observePilotRequest('get_session', () => client.getSession(sessionId, signal));
  if (status.sessionId !== sessionId || status.project?.shelfProjectId !== shelfProjectId) {
    throw new PilotSessionError('project_binding_unverified', 'The cloud Agent could not confirm the Shelf project for this game.');
  }
}

/** Pass the game's Shelf project so the Pilot sandbox mounts it. */
function sessionConfig(
  model: { provider: string; id: string },
  instructions: string,
  game: PilotSessionGame | undefined,
  skills: PilotSkills | undefined,
  mcpUrl: string | undefined,
): SessionConfig {
  return {
    modelProvider: model.provider,
    modelId: model.id,
    instructions,
    ...(game?.shelfProjectId ? { project: { shelfProjectId: game.shelfProjectId } } : {}),
    ...(skills ? { skills: { resourceId: skills.resourceId, version: skills.version } } : {}),
    ...(mcpUrl ? { mcp: { url: mcpUrl } } : {}),
  };
}

/** The Pilot create request ID of a conversation's session number. */
export function pilotSessionRequestId(chatId: string, seq: number): string {
  return `og-chat:${chatId}:${seq}`;
}

export function createPilotSessions(deps: PilotSessionsDeps): PilotSessions {
  const getClient = deps.client ?? pilotClient;
  const locateGame = deps.locateGame ?? (gameId => storeGame(deps.workspaceDir, gameId));
  const log = deps.log ?? ((message, detail) => console.info(`[pilot-sessions] ${message}`, detail));
  const deadlineMs = deps.deadlineMs ?? PILOT_SESSION_DEADLINE_MS;

  function requireClient(): PilotSessionsClient {
    const client = getClient();
    if (!client) throw new PilotSessionError('not_configured', 'The cloud Agent is not configured.');
    return client;
  }

  function sessionModel(chat: SuperAgentChat): { provider: string; id: string } {
    const model = chat.model ? splitModelValue(chat.model) : null;
    if (!model) throw new PilotSessionError('model_unavailable', 'The conversation has no cloud model.');
    return model;
  }

  async function findGame(gameId: string, strict: boolean): Promise<PilotSessionGame | undefined> {
    try {
      return await locateGame(gameId);
    } catch (error) {
      if (!isGameStoreError(error)) throw error;
      if (error.status === 409) {
        throw new PilotSessionError('project_binding_unverified', 'Could not verify the Shelf project for this workspace game.', { cause: error });
      }
      if (!strict) return undefined;
      throw new PilotSessionError('game_not_found', "Could not find this conversation's game.", { cause: error });
    }
  }

  /**
   * The game this turn works on: the game attached to the turn's message (directly, or as the game of a preview
   * annotation or its errors), else the game the session is bound to, else the latest game the conversation
   * produced. Attached and bound games must exist in this workspace.
   */
  async function turnGame(turn: PilotTurn): Promise<PilotSessionGame | undefined> {
    const { chat } = turn;
    const message = turn.turnUserMessageId ? chat.messages.find(item => item.id === turn.turnUserMessageId) : undefined;
    const attached = attachedGameId(message?.attachments);
    if (attached) return findGame(attached, true);
    const bound = chat.remote?.session?.gameId;
    if (bound) return findGame(bound, true);
    const produced = chat.artifacts.findLast(item => item.kind === 'game-project' && item.projectId);
    return produced?.projectId ? findGame(produced.projectId, false) : undefined;
  }

  async function create(
    turn: PilotTurn,
    game: PilotSessionGame | undefined,
    reason: SessionReason,
  ): Promise<PilotSession> {
    const { chat } = turn;
    const client = requireClient();
    const model = sessionModel(chat);
    const instructions = buildPilotInstructions(game);
    const skills = effectivePilotSkills(deps.skills, chat);
    const previous = chat.remote?.session;
    const resend = reason === 'retry'
      && previous?.pendingRequestId !== undefined
      && sameGame(previous, game)
      && previous.modelProvider === model.provider
      && previous.modelId === model.id
      && currentSetup(previous, skills);
    let seq = resend ? previous.seq : (previous?.seq ?? 0) + 1;
    const timeout = AbortSignal.timeout(deadlineMs);
    const signal = turn.abortController?.signal;
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;

    for (let attempt = 0; ; attempt += 1) {
      deadline.throwIfAborted();
      const requestId = pilotSessionRequestId(chat.id, seq);
      const record: SuperAgentPilotSession = {
        seq,
        ...(game ? { gameId: game.gameId } : {}),
        ...(game?.shelfProjectId ? { shelfProjectId: game.shelfProjectId } : {}),
        modelProvider: model.provider,
        modelId: model.id,
        instructionsVersion: PILOT_INSTRUCTIONS_VERSION,
        ...(skills ? { skillsVersion: skills.version } : {}),
        pendingRequestId: requestId,
      };
      // Record the request before calling Pilot, so a lost answer is retried with the same ID.
      chat.threadId = undefined;
      chat.remote = { ...chat.remote, session: record };
      await deps.persist(turn);
      try {
        deadline.throwIfAborted();
        const { sessionId } = await observePilotRequest('create_session', () =>
          client
            .createSession(sessionConfig(model, instructions, game, skills, deps.mcpUrl), requestId)
            .execute(deadline),
        );
        if (game?.shelfProjectId) await verifyProject(client, sessionId, game.shelfProjectId, deadline);
        delete record.pendingRequestId;
        chat.threadId = sessionId;
        await deps.persist(turn);
        log('Pilot session created', {
          chatId: chat.id,
          seq,
          sessionId,
          reason,
          model: `${model.provider}/${model.id}`,
          gameId: game?.gameId ?? null,
          skillsVersion: skills?.version ?? null,
        });
        return { sessionId, fresh: true, ...(game ? { game } : {}) };
      } catch (error) {
        signal?.throwIfAborted();
        const code = errorCode(error);
        // The ID was used with other parameters (for example after an instructions change): take the next number once.
        if (code === 'request_conflict' && attempt === 0) {
          seq += 1;
          continue;
        }
        log('Pilot session not created', { chatId: chat.id, seq, reason, code: code ?? null });
        if (code === 'unknown_model' || code === 'model_not_entitled' || code === 'project_binding_unverified' || (game?.shelfProjectId && code === 'not_found')) {
          // A deduplicated create would return the same unusable result after Pilot is upgraded or the plan changes.
          delete record.pendingRequestId;
          await deps.persist(turn);
        }
        if (error instanceof PilotSessionError) throw error;
        if (code === 'unknown_model') {
          throw new PilotSessionError('model_unavailable', 'The selected cloud model is unavailable.', { cause: error });
        }
        if (code === 'model_not_entitled') {
          throw new PilotSessionError('model_not_entitled', "The account's plan does not include the selected cloud model.", { cause: error });
        }
        // Pilot could not fetch the pinned Skills package and has no cached copy; retrying later can succeed.
        if (code === 'skill_publication_unavailable') {
          throw new PilotSessionError('skills_unavailable', 'The cloud Agent could not load the game Skills.', { cause: error });
        }
        if (code === 'workspace_forbidden') {
          throw new PilotSessionError('no_workspace_access', 'This account cannot use the cloud Agent in this workspace.', { cause: error });
        }
        if (code === 'invalid_address' || code === 'invalid_options') {
          throw new PilotSessionError('not_configured', 'The cloud Agent is not configured.', { cause: error });
        }
        throw new PilotSessionError('pilot_unavailable', 'The cloud Agent is unavailable.', { cause: error });
      }
    }
  }

  async function rebuildSession(turn: PilotTurn): Promise<PilotSession> {
    const game = await turnGame(turn);
    const session = await create(turn, game, 'missing');
    turn.chat.messages.push({
      id: randomUUID(),
      role: 'assistant',
      text: PILOT_SESSION_RESTARTED_NOTICE,
      createdAt: Date.now(),
      status: 'completed',
    });
    await deps.persist(turn);
    return session;
  }

  return {
    async ensureSession(turn) {
      const client = requireClient();
      const { chat } = turn;
      const game = await turnGame(turn);
      const skills = effectivePilotSkills(deps.skills, chat);
      const current = chat.remote?.session;
      if (chat.threadId && current && !current.pendingRequestId && sameGame(current, game) && currentSetup(current, skills)) {
        if (game?.shelfProjectId) {
          const timeout = AbortSignal.timeout(deadlineMs);
          const signal = turn.abortController?.signal;
          try {
            await verifyProject(client, chat.threadId, game.shelfProjectId, signal ? AbortSignal.any([signal, timeout]) : timeout);
          } catch (error) {
            signal?.throwIfAborted();
            if (errorCode(error) === 'not_found') return rebuildSession(turn);
            if (error instanceof PilotSessionError) {
              chat.threadId = undefined;
              await deps.persist(turn);
              throw error;
            }
            throw new PilotSessionError('pilot_unavailable', 'The cloud Agent is unavailable.', { cause: error });
          }
        }
        return { sessionId: chat.threadId, fresh: false, ...(game ? { game } : {}) };
      }
      const reason: SessionReason = !current
        ? 'first'
        : current.pendingRequestId
          ? 'retry'
          : !sameGame(current, game)
            ? 'game-changed'
            : !currentSetup(current, skills) ? 'upgraded' : 'restarted';
      return create(turn, game, reason);
    },

    rebuildSession,

    async sessionSummary(turn) {
      try {
        const { chat } = turn;
        const messages = chat.messages.filter(item => item.id !== turn.turnUserMessageId
          && !(item.role === 'assistant' && item.text === PILOT_SESSION_RESTARTED_NOTICE));
        const hasHistory = Boolean(chat.compactedSummary?.trim())
          || messages.some(item => (item.role === 'user' || item.role === 'assistant') && item.text.trim());
        return hasHistory ? conversationDigest({ ...chat, messages }) : '';
      } catch {
        return '';
      }
    },

    createPilotClient() {
      return requireClient();
    },
  };
}
