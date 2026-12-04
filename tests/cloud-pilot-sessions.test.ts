import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { SessionConfig } from '@powerformer-internal/pilot-sdk';
import { buildPilotInstructions, PILOT_INSTRUCTIONS_MAX_BYTES, PILOT_INSTRUCTIONS_VERSION } from '../gateway/cloud/pilot/instructions.ts';
import {
  configuredPilotSkills,
  createPilotSessions,
  DEFAULT_PILOT_SKILLS_RESOURCE_ID,
  PILOT_SESSION_RESTARTED_NOTICE,
  pilotMcpUrl,
  PilotSessionError,
  type PilotSessionGame,
  type PilotSessionsClient,
  type PilotSessionsDeps,
  type PilotTurn,
} from '../gateway/cloud/pilot/sessions.ts';
import { RuntimeEnv } from '../shared/runtime-env.ts';
import type { SuperAgentChat, SuperAgentMessage } from '../shared/super-agent.ts';

class SdkLikeError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

type CreateCall = { requestId: string; config: SessionConfig; recorded?: string; threadIdAtCall?: string };

/** A Pilot stand-in that deduplicates session creation by request ID, as Pilot does. */
function fakePilot() {
  const sessions = new Map<string, { id: string; config: SessionConfig }>();
  const calls: CreateCall[] = [];
  const failures: (string | 'hang')[] = [];
  let chat: SuperAgentChat | undefined;
  const client = {
    createSession(config: SessionConfig, requestId?: string) {
      const id = requestId!;
      return {
        requestId: id,
        execute: async (signal?: AbortSignal) => {
          calls.push({ requestId: id, config, recorded: chat?.remote?.session?.pendingRequestId, threadIdAtCall: chat?.threadId });
          const failure = failures.shift();
          if (failure === 'hang') {
            await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new SdkLikeError('aborted'))));
          }
          if (failure === 'lost') {
            // Pilot created the session but the answer never arrived.
            if (!sessions.has(id)) sessions.set(id, { id: `session-${sessions.size + 1}`, config });
            throw new SdkLikeError('result_uncertain');
          }
          if (failure) throw new SdkLikeError(failure);
          const existing = sessions.get(id);
          if (existing && JSON.stringify(existing.config) !== JSON.stringify(config)) throw new SdkLikeError('request_conflict');
          if (!existing) sessions.set(id, { id: `session-${sessions.size + 1}`, config });
          return { sessionId: sessions.get(id)!.id };
        },
      };
    },
    async getSession(sessionId: string) {
      const session = [...sessions.values()].find(entry => entry.id === sessionId);
      if (!session) throw new SdkLikeError('not_found');
      return { sessionId, createdBy: null, state: 'idle', reason: null, queuedInput: false, project: session.config.project };
    },
    sendInput() { throw new Error('not used'); },
    cancel() { throw new Error('not used'); },
    getInput() { throw new Error('not used'); },
    waitForInput() { throw new Error('not used'); },
    events() { throw new Error('not used'); },
    readHistory() { throw new Error('not used'); },
  } satisfies PilotSessionsClient;
  return { client, calls, failures, sessions, watch(value: SuperAgentChat) { chat = value; } };
}

function message(id: string, role: SuperAgentMessage['role'], text: string, gameId?: string): SuperAgentMessage {
  return {
    id,
    role,
    text,
    createdAt: 1,
    ...(gameId ? { attachments: [{ id: gameId, kind: 'game-project', title: 'Game' }] } : {}),
  };
}

function newChat(): SuperAgentChat {
  return {
    id: 'chat-1',
    title: 'Chat',
    engine: 'pilot',
    model: 'vela/claude-haiku-5.5',
    permissionMode: 'default',
    createdAt: 1,
    updatedAt: 1,
    state: 'running',
    messages: [],
    artifacts: [],
    approvals: [],
  } as SuperAgentChat;
}

/** Adds a user message to the conversation and returns the turn that starts with it. */
function userTurn(chat: SuperAgentChat, id: string, text: string, gameId?: string): PilotTurn {
  chat.messages.push(message(id, 'user', text, gameId));
  return { chat, turnUserMessageId: id };
}

const OWN_GAMES = new Set(['game-a', 'game-b']);

function setup(overrides: Partial<PilotSessionsDeps> = {}) {
  const pilot = fakePilot();
  const chat = newChat();
  pilot.watch(chat);
  const persisted: string[] = [];
  const logs: { message: string; detail: Record<string, unknown> }[] = [];
  const sessions = createPilotSessions({
    workspaceDir: '/unused',
    persist: async turn => { persisted.push(JSON.stringify(turn.chat.remote ?? null)); },
    client: () => pilot.client,
    locateGame: async (gameId): Promise<PilotSessionGame> => {
      if (!OWN_GAMES.has(gameId)) throw Object.assign(new Error('Game not found'), { status: 404 });
      return { gameId };
    },
    log: (message, detail) => logs.push({ message, detail }),
    ...overrides,
  });
  return { pilot, chat, sessions, persisted, logs };
}

/** Session dependencies for another session manager on the same Pilot and conversation. */
function sessionDeps(fixture: ReturnType<typeof setup>): PilotSessionsDeps {
  return {
    workspaceDir: '/unused',
    persist: async () => {},
    client: () => fixture.pilot.client,
    locateGame: async gameId => ({ gameId }),
    log: (message, detail) => fixture.logs.push({ message, detail }),
  };
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof PilotSessionError);
    assert.equal(error.code, code);
    return true;
  });
}

describe('Pilot session management', () => {
  it('creates a session on the first turn and reuses it on the next', async () => {
    const { pilot, chat, sessions, logs } = setup();
    const first = await sessions.ensureSession(userTurn(chat, 'm1', 'Make a snake game', 'game-a'));
    assert.deepEqual(first, { sessionId: 'session-1', fresh: true, game: { gameId: 'game-a' } });
    assert.equal(chat.threadId, 'session-1');
    assert.deepEqual(chat.remote?.session, {
      seq: 1, gameId: 'game-a', modelProvider: 'vela', modelId: 'claude-haiku-5.5', instructionsVersion: PILOT_INSTRUCTIONS_VERSION,
    });
    assert.equal(pilot.calls[0].requestId, 'og-chat:chat-1:1');
    assert.equal(pilot.calls[0].config.modelProvider, 'vela');
    assert.equal(pilot.calls[0].config.modelId, 'claude-haiku-5.5');
    assert.match(pilot.calls[0].config.instructions, /game-a/);

    const second = await sessions.ensureSession(userTurn(chat, 'm2', 'Make it faster'));
    assert.deepEqual(second, { sessionId: 'session-1', fresh: false, game: { gameId: 'game-a' } });
    assert.equal(pilot.calls.length, 1);
    assert.equal(pilot.sessions.size, 1);
    assert.deepEqual(logs.map(item => [item.message, item.detail.reason, item.detail.seq]), [['Pilot session created', 'first', 1]]);
    assert.ok(!JSON.stringify(logs).includes('ticket'));
  });

  it('records the create request in the conversation before calling Pilot', async () => {
    const { pilot, chat, sessions, persisted } = setup();
    await sessions.ensureSession(userTurn(chat, 'm1', 'Hi'));
    assert.equal(pilot.calls[0].recorded, 'og-chat:chat-1:1');
    assert.equal(pilot.calls[0].threadIdAtCall, undefined);
    assert.match(persisted[0], /"pendingRequestId":"og-chat:chat-1:1"/);
    assert.doesNotMatch(persisted.at(-1)!, /pendingRequestId/);
  });

  it('retries a create with an uncertain result using the same request, without a second session', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('lost');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'game-a')), 'pilot_unavailable');
    assert.equal(chat.threadId, undefined);
    assert.equal(chat.remote?.session?.pendingRequestId, 'og-chat:chat-1:1');

    const retried = await sessions.ensureSession(userTurn(chat, 'm2', 'Hi again'));
    assert.equal(pilot.calls[1].requestId, 'og-chat:chat-1:1');
    assert.equal(retried.sessionId, 'session-1');
    assert.equal(retried.fresh, true);
    assert.equal(pilot.sessions.size, 1);
    assert.equal(chat.remote?.session?.pendingRequestId, undefined);
  });

  it('gives up creating after the deadline and keeps the request for the next turn', async () => {
    const { pilot, chat, sessions } = setup({ deadlineMs: 20 });
    pilot.failures.push('hang');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'pilot_unavailable');
    assert.equal(chat.remote?.session?.pendingRequestId, 'og-chat:chat-1:1');
    assert.equal(chat.threadId, undefined);
  });

  it('retries uncertain Shelf creates against the original project and rotates requests when the owned project changes', async () => {
    let shelfProjectId = 'shelf-a';
    const { pilot, chat, sessions } = setup({ locateGame: async gameId => ({ gameId, shelfProjectId }) });
    pilot.failures.push('lost');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Edit', 'game-a')), 'pilot_unavailable');
    const retry = await sessions.ensureSession(userTurn(chat, 'm2', 'Retry'));
    assert.equal(retry.sessionId, 'session-1');

    shelfProjectId = 'shelf-b';
    pilot.failures.push('lost');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm3', 'Edit')), 'pilot_unavailable');
    shelfProjectId = 'shelf-c';
    const switched = await sessions.ensureSession(userTurn(chat, 'm4', 'Retry'));
    assert.equal(switched.sessionId, 'session-3');
    assert.equal(chat.remote?.session?.shelfProjectId, 'shelf-c');
    assert.deepEqual(pilot.calls.map(call => [call.requestId, call.config.project]), [
      ['og-chat:chat-1:1', { shelfProjectId: 'shelf-a' }],
      ['og-chat:chat-1:1', { shelfProjectId: 'shelf-a' }],
      ['og-chat:chat-1:2', { shelfProjectId: 'shelf-b' }],
      ['og-chat:chat-1:3', { shelfProjectId: 'shelf-c' }],
    ]);
  });

  it('checks the Shelf project of a session once, including a session recorded before the check was kept (OPEND-6244)', async () => {
    const { pilot, chat, sessions } = setup({ locateGame: async gameId => ({ gameId, shelfProjectId: 'shelf-a' }) });
    const checked: string[] = [];
    const getSession = pilot.client.getSession;
    pilot.client.getSession = async (sessionId: string) => {
      checked.push(sessionId);
      return getSession(sessionId);
    };
    await sessions.ensureSession(userTurn(chat, 'm1', 'Edit', 'game-a'));
    assert.equal(chat.remote?.session?.projectVerified, true);
    await sessions.ensureSession(userTurn(chat, 'm2', 'Again'));
    await sessions.ensureSession(userTurn(chat, 'm3', 'Again'));
    assert.deepEqual(checked, ['session-1'], 'the created session is checked once');

    delete chat.remote!.session!.projectVerified;
    await sessions.ensureSession(userTurn(chat, 'm4', 'Again'));
    await sessions.ensureSession(userTurn(chat, 'm5', 'Again'));
    assert.deepEqual(checked, ['session-1', 'session-1'], 'an older session is checked on its next use only');
  });

  it('takes the next session number once when Pilot reports a request conflict', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('request_conflict');
    const session = await sessions.ensureSession(userTurn(chat, 'm1', 'Hi'));
    assert.deepEqual(pilot.calls.map(call => call.requestId), ['og-chat:chat-1:1', 'og-chat:chat-1:2']);
    assert.equal(session.sessionId, 'session-1');
    assert.equal(chat.remote?.session?.seq, 2);

    const other = setup();
    other.pilot.failures.push('request_conflict', 'request_conflict');
    await rejectsWith(other.sessions.ensureSession(userTurn(other.chat, 'm1', 'Hi')), 'pilot_unavailable');
    assert.equal(other.pilot.calls.length, 2);
  });

  it('reports a model Pilot no longer offers as unavailable and drops the pending request', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('unknown_model');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'model_unavailable');
    assert.equal(chat.remote?.session?.pendingRequestId, undefined);
    assert.equal(chat.threadId, undefined);
  });

  it('reports a model outside the account plan and drops the pending request', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('model_not_entitled');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'model_not_entitled');
    assert.equal(chat.remote?.session?.pendingRequestId, undefined);
    assert.equal(chat.threadId, undefined);
  });

  it('reports Skills Pilot cannot load as retryable and keeps the pending request', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('skill_publication_unavailable');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'skills_unavailable');
    assert.equal(chat.remote?.session?.pendingRequestId, 'og-chat:chat-1:1');
  });

  it('reports an account without access to the workspace', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.failures.push('workspace_forbidden');
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'no_workspace_access');
  });

  it('refuses a conversation without a valid cloud model', async () => {
    const { pilot, chat, sessions } = setup();
    chat.model = 'default';
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'model_unavailable');
    assert.equal(pilot.calls.length, 0);
  });

  it('replaces a session Pilot no longer has and tells the user', async () => {
    const { pilot, chat, sessions, logs } = setup();
    await sessions.ensureSession(userTurn(chat, 'm1', 'Make a snake game', 'game-a'));
    chat.messages.push(message('a1', 'assistant', 'Done'));
    const turn = userTurn(chat, 'm2', 'Add a score');
    await sessions.ensureSession(turn);

    const rebuilt = await sessions.rebuildSession(turn);
    assert.deepEqual(rebuilt, { sessionId: 'session-2', fresh: true, game: { gameId: 'game-a' } });
    assert.equal(chat.threadId, 'session-2');
    assert.equal(chat.remote?.session?.seq, 2);
    assert.equal(pilot.calls.at(-1)!.requestId, 'og-chat:chat-1:2');
    assert.equal(chat.messages.at(-1)!.text, PILOT_SESSION_RESTARTED_NOTICE);
    assert.equal(logs.at(-1)!.detail.reason, 'missing');

    const summary = await sessions.sessionSummary(turn);
    assert.match(summary, /Make a snake game/);
    assert.doesNotMatch(summary, /Add a score/);
    assert.doesNotMatch(summary, /session restarted/);
  });

  it('starts a new session after compaction clears the thread', async () => {
    const { chat, sessions, logs } = setup();
    await sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'game-a'));
    chat.threadId = undefined;
    const session = await sessions.ensureSession(userTurn(chat, 'm2', 'Continue'));
    assert.deepEqual(session, { sessionId: 'session-2', fresh: true, game: { gameId: 'game-a' } });
    assert.equal(logs.at(-1)!.detail.reason, 'restarted');
  });

  it('starts a session bound to the new game when the turn works on another game', async () => {
    const { pilot, chat, sessions, logs } = setup();
    await sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'game-a'));
    const same = await sessions.ensureSession(userTurn(chat, 'm2', 'Again', 'game-a'));
    assert.equal(same.fresh, false);

    const switched = await sessions.ensureSession(userTurn(chat, 'm3', 'Now this one', 'game-b'));
    assert.deepEqual(switched, { sessionId: 'session-2', fresh: true, game: { gameId: 'game-b' } });
    assert.equal(chat.remote?.session?.gameId, 'game-b');
    assert.match(pilot.calls.at(-1)!.config.instructions, /game-b/);
    assert.equal(logs.at(-1)!.detail.reason, 'game-changed');
  });

  it('refuses a game that is not one of the workspace games without creating a session', async () => {
    const { pilot, chat, sessions } = setup();
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'someone-else')), 'game_not_found');
    assert.equal(pilot.calls.length, 0);
    assert.equal(chat.remote, undefined);
  });

  it('falls back to the latest game the conversation produced and ignores one that is gone', async () => {
    const { chat, sessions } = setup();
    chat.artifacts.push({ id: 'x', kind: 'game-project', title: 'Old', projectId: 'game-b', createdAt: 1, updatedAt: 1 });
    const bound = await sessions.ensureSession(userTurn(chat, 'm1', 'Hi'));
    assert.deepEqual(bound.game, { gameId: 'game-b' });

    const other = setup();
    other.chat.artifacts.push({ id: 'y', kind: 'game-project', title: 'Gone', projectId: 'deleted', createdAt: 1, updatedAt: 1 });
    const unbound = await other.sessions.ensureSession(userTurn(other.chat, 'm1', 'Hi'));
    assert.equal(unbound.game, undefined);
    assert.equal(other.chat.remote?.session?.gameId, undefined);
  });

  it('reports a missing Pilot configuration', async () => {
    const { chat, sessions } = setup({ client: () => null });
    await rejectsWith(sessions.ensureSession(userTurn(chat, 'm1', 'Hi')), 'not_configured');
    assert.throws(() => sessions.createPilotClient({ chat }), (error: unknown) => (error as PilotSessionError).code === 'not_configured');
  });

  it('summarizes nothing on the first turn', async () => {
    const { chat, sessions } = setup();
    assert.equal(await sessions.sessionSummary(userTurn(chat, 'm1', 'Hi')), '');
  });

  it('keeps the instructions within their size budget', () => {
    assert.ok(Buffer.byteLength(buildPilotInstructions({ gameId: 'g'.repeat(100) })) < PILOT_INSTRUCTIONS_MAX_BYTES);
    assert.match(buildPilotInstructions(), /no game yet/);
  });

  it('has the Agent generate assets into assets/ and fall back to code-drawn visuals', () => {
    const text = buildPilotInstructions({ gameId: 'game-a' });
    assert.match(text, /own generation tool/);
    assert.match(text, /opendesign_verify/);
    assert.match(text, /studio="game" and the assigned projectId/);
    assert.match(text, /mounted workspace/);
    assert.doesNotMatch(text, /openmotion_(?:game|assets|media)_|opendesign_file_write/);
    assert.match(text, /Web Audio/);
  });

  it('gives new sessions the configured Skills package and the OpenGame MCP endpoint', async () => {
    const skills = { resourceId: 'skills-resource', version: '1.4.0' };
    const { pilot, chat, sessions } = setup({ skills, mcpUrl: 'https://opengame.example/mcp' });
    await sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'game-a'));
    const config = pilot.calls[0].config;
    assert.deepEqual(config.skills, skills);
    assert.deepEqual(config.mcp, { url: 'https://opengame.example/mcp' });
    assert.equal(chat.remote?.session?.skillsVersion, '1.4.0');

    const unpinned = setup({ mcpUrl: 'https://opengame.example/mcp' });
    await unpinned.sessions.ensureSession(userTurn(unpinned.chat, 'm1', 'Hi', 'game-a'));
    const plain = unpinned.pilot.calls[0].config;
    assert.equal('skills' in plain, false);
    assert.deepEqual(plain.mcp, { url: 'https://opengame.example/mcp' });
    assert.equal('skillsVersion' in unpinned.chat.remote!.session!, false);
  });

  it('reads the Skills package and the MCP endpoint from the environment', () => {
    assert.equal(configuredPilotSkills(new RuntimeEnv({})), undefined);
    assert.equal(configuredPilotSkills(new RuntimeEnv({ APP_PILOT_SKILLS_RESOURCE_ID: 'other' })), undefined);
    assert.deepEqual(configuredPilotSkills(new RuntimeEnv({ APP_PILOT_SKILLS_VERSION: '1.4.0' })), {
      resourceId: DEFAULT_PILOT_SKILLS_RESOURCE_ID, version: '1.4.0',
    });
    assert.deepEqual(configuredPilotSkills(new RuntimeEnv({ APP_PILOT_SKILLS_VERSION: '2.0.0', APP_PILOT_SKILLS_RESOURCE_ID: 'other' })), {
      resourceId: 'other', version: '2.0.0',
    });
    assert.equal(pilotMcpUrl(new RuntimeEnv({ APP_PUBLIC_ORIGIN: 'https://opengame.example/app/' })), 'https://opengame.example/mcp');
    assert.equal(pilotMcpUrl(new RuntimeEnv({})), undefined);
    assert.equal(pilotMcpUrl(new RuntimeEnv({ APP_PUBLIC_ORIGIN: 'not a url' })), undefined);
  });

  it('starts a new session when the Skills version changes and reuses it while it stays the same', async () => {
    const first = setup({ skills: { resourceId: 'r', version: '1.0.0' } });
    await first.sessions.ensureSession(userTurn(first.chat, 'm1', 'Hi', 'game-a'));
    const same = createPilotSessions({ ...sessionDeps(first), skills: { resourceId: 'r', version: '1.0.0' } });
    assert.equal((await same.ensureSession(userTurn(first.chat, 'm2', 'Again'))).fresh, false);

    const upgraded = createPilotSessions({ ...sessionDeps(first), skills: { resourceId: 'r', version: '1.1.0' } });
    const session = await upgraded.ensureSession(userTurn(first.chat, 'm3', 'Again'));
    assert.deepEqual(session, { sessionId: 'session-2', fresh: true, game: { gameId: 'game-a' } });
    assert.equal(first.chat.remote?.session?.skillsVersion, '1.1.0');
    assert.equal(first.logs.at(-1)!.detail.reason, 'upgraded');

    const unpinned = createPilotSessions(sessionDeps(first));
    assert.equal((await unpinned.ensureSession(userTurn(first.chat, 'm4', 'Again'))).sessionId, 'session-3');
    assert.equal(first.chat.remote?.session?.skillsVersion, undefined);
  });

  it('starts a new session when the instructions version changes', async () => {
    const { pilot, chat, sessions, logs } = setup();
    await sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'game-a'));
    chat.remote!.session!.instructionsVersion = PILOT_INSTRUCTIONS_VERSION - 1;
    const session = await sessions.ensureSession(userTurn(chat, 'm2', 'Again'));
    assert.deepEqual(session, { sessionId: 'session-2', fresh: true, game: { gameId: 'game-a' } });
    assert.equal(chat.remote?.session?.instructionsVersion, PILOT_INSTRUCTIONS_VERSION);
    assert.equal(pilot.calls.length, 2);
    assert.equal(logs.at(-1)!.detail.reason, 'upgraded');
  });

  it('keeps reusing a session recorded before Skills versions were recorded while none is configured', async () => {
    const { pilot, chat, sessions } = setup();
    pilot.sessions.set('og-chat:chat-1:1', { id: 'legacy-session', config: {} as SessionConfig });
    chat.threadId = 'legacy-session';
    chat.remote = {
      session: { seq: 1, gameId: 'game-a', modelProvider: 'vela', modelId: 'claude-haiku-5.5', instructionsVersion: PILOT_INSTRUCTIONS_VERSION },
    };
    const session = await sessions.ensureSession(userTurn(chat, 'm1', 'Hi'));
    assert.deepEqual(session, { sessionId: 'legacy-session', fresh: false, game: { gameId: 'game-a' } });
    assert.equal(pilot.calls.length, 0);
  });

  it('only binds games the workspace owns when using the game store', async () => {
    const workspaceDir = await mkdtemp(path.join(tmpdir(), 'pilot-sessions-'));
    try {
      await mkdir(path.join(workspaceDir, 'games', 'mine'), { recursive: true });
      await writeFile(path.join(workspaceDir, 'games', 'mine', 'game.json'), '{"title":"Mine"}');
      const pilot = fakePilot();
      const chat = newChat();
      const sessions = createPilotSessions({ workspaceDir, persist: async () => {}, client: () => pilot.client, log: () => {} });
      const session = await sessions.ensureSession(userTurn(chat, 'm1', 'Hi', 'mine'));
      assert.deepEqual(session.game, { gameId: 'mine' });
      await rejectsWith(sessions.ensureSession(userTurn(chat, 'm2', 'Hi', 'not-mine')), 'game_not_found');
      await rejectsWith(sessions.ensureSession(userTurn(chat, 'm3', 'Hi', '../escape')), 'game_not_found');
    } finally {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });
});
