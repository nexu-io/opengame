import test from 'node:test';
import assert from 'node:assert/strict';
import type { AttachmentRef, StreamUpdate } from '@powerformer-internal/pilot-sdk';
import {
  PILOT_GAME_CONTEXT_MAX_BYTES,
  buildPilotInput,
  formatGameContext,
  type PilotGame,
} from '../gateway/cloud/pilot/input.ts';
import {
  PILOT_MESSAGES,
  pilotInputRequestId,
  pilotTurnTokenAccess,
  runPilotTurn,
  type PilotInputClient,
  type PilotInputState,
  type PilotSession,
  type PilotSessions,
  type PilotTurn,
  type PilotTurnDeps,
} from '../gateway/cloud/pilot/run.ts';
import { ATTACHMENT_MESSAGES } from '../gateway/cloud/shelf/attachments.ts';
import { issuePilotTurnTokens } from '../src/auth/pilot-turn-grants.ts';
import { verifyPilotTurnRefreshToken, verifyPilotTurnToken, type PilotTurnClaims } from '../src/auth/pilot-turn-token.ts';
import { InMemoryAuthStore } from '../src/auth/store.ts';
import type { SuperAgentChat } from '../shared/super-agent.ts';

class FakeSdkError extends Error {
  readonly code: string;
  readonly uncertain: boolean;
  constructor(code: string, uncertain = false) {
    super(code);
    this.code = code;
    this.uncertain = uncertain;
  }
}

const game: PilotGame = {
  title: 'Star Runner',
  description: 'An endless runner through an asteroid field.',
  remixOf: null,
  genre: 'action',
  style: null,
  setting: null,
  orientation: 'portrait',
  status: 'draft',
  updatedAt: '2026-12-01T00:00:00.000Z',
} as PilotGame;

function chat(overrides: Partial<SuperAgentChat> = {}): SuperAgentChat {
  return {
    id: 'chat-1',
    title: 'Game',
    engine: 'pilot',
    permissionMode: 'default',
    createdAt: 0,
    updatedAt: 0,
    state: 'running',
    messages: [],
    artifacts: [],
    approvals: [],
    ...overrides,
  } as SuperAgentChat;
}

/** A send Pilot refuses with this code. */
type Refusal = 'request_conflict' | 'input_too_large' | 'quota_exceeded' | 'workspace_forbidden' | 'authorization_unavailable' | 'unknown_model'
  | 'model_not_entitled' | 'unsupported_attachment';
type Step = 'ok' | 'uncertain' | 'hang' | 'not_found' | Refusal;
const REFUSALS = new Set<Step>([
  'request_conflict', 'input_too_large', 'quota_exceeded', 'workspace_forbidden', 'authorization_unavailable', 'unknown_model',
  'model_not_entitled', 'unsupported_attachment',
]);

/** A Pilot stand-in that records which inputs it holds and can fail sends on request. */
class FakePilot implements PilotInputClient {
  readonly held = new Map<string, Map<string, string>>(); // sessionId -> requestId -> text
  readonly sends: {
    sessionId: string; requestId: string; text: string; persisted: unknown; attachments?: readonly AttachmentRef[];
    mcpToken?: string; mcpRefreshToken?: string; mcpTokenExpiresIn?: number;
  }[] = [];
  readonly sessions = new Set<string>(['s-1']);
  steps: Step[] = [];
  readonly cancellations: string[] = [];
  lookups = 0;
  lookupError?: FakeSdkError;
  final: Extract<PilotInputState, { state: 'completed' | 'failed' | 'cancelled' }> | 'hang' = {
    requestId: '', state: 'completed', finalCursor: 'c-1', reason: null,
  };
  /** Snapshot of the persisted conversation record, taken by each send. */
  persisted: () => unknown = () => undefined;

  createSession(): never { throw new Error('Session creation belongs to the session fixture'); }
  getSession(): never { throw new Error('Session verification belongs to the session fixture'); }
  events(): never { throw new Error('No event sink is configured'); }
  async readHistory() { return { items: [], next: null }; }

  cancel(sessionId: string, requestId = 'cancel') {
    return { requestId, execute: async () => {
      this.cancellations.push(sessionId);
      return { commandId: `cmd-${requestId}` };
    } };
  }

  sendInput(
    sessionId: string,
    text: string,
    requestId = 'generated',
    options?: { attachments?: readonly AttachmentRef[]; mcpToken?: string; mcpRefreshToken?: string; mcpTokenExpiresIn?: number },
  ) {
    return {
      requestId,
      execute: async (signal?: AbortSignal) => {
        this.sends.push({
          sessionId,
          requestId,
          text,
          persisted: this.persisted(),
          ...(options?.attachments ? { attachments: options.attachments } : {}),
          ...(options?.mcpToken ? { mcpToken: options.mcpToken } : {}),
          ...(options?.mcpRefreshToken ? { mcpRefreshToken: options.mcpRefreshToken } : {}),
          ...(options?.mcpTokenExpiresIn ? { mcpTokenExpiresIn: options.mcpTokenExpiresIn } : {}),
        });
        const step = this.steps.shift() ?? 'ok';
        if (step === 'hang') {
          await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new FakeSdkError('aborted')), { once: true }));
        }
        if (step === 'not_found' || !this.sessions.has(sessionId)) throw new FakeSdkError('not_found');
        if (REFUSALS.has(step)) throw new FakeSdkError(step);
        const inputs = this.held.get(sessionId) ?? new Map<string, string>();
        this.held.set(sessionId, inputs);
        if (!inputs.has(requestId)) inputs.set(requestId, text);
        if (step === 'uncertain') throw new FakeSdkError('result_uncertain', true);
        return { commandId: `cmd-${requestId}` };
      },
    };
  }

  async getInput(sessionId: string, requestId: string): Promise<PilotInputState> {
    this.lookups++;
    if (this.lookupError) throw this.lookupError;
    if (!this.held.get(sessionId)?.has(requestId)) throw new FakeSdkError('not_found');
    return { requestId, state: 'processing', finalCursor: null, reason: null };
  }

  async waitForInput(_sessionId: string, requestId: string, signal?: AbortSignal) {
    if (this.final === 'hang') {
      return new Promise<never>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new FakeSdkError('aborted')), { once: true }));
    }
    return { ...this.final, requestId };
  }
}

function setup(options: {
  chat?: SuperAgentChat;
  session?: Partial<PilotSession>;
  summary?: string;
  ensureError?: Error;
} = {}) {
  const record = options.chat ?? chat();
  const turn: PilotTurn = { chat: record };
  const pilot = new FakePilot();
  const writes: unknown[] = [];
  const calls: string[] = [];
  let sessionCount = 1;
  const sessions: PilotSessions = {
    async ensureSession() {
      calls.push('ensure');
      if (options.ensureError) throw options.ensureError;
      return { sessionId: 's-1', fresh: false, game: { gameId: 'g-1' }, ...options.session };
    },
    async rebuildSession() {
      calls.push('rebuild');
      sessionCount++;
      const sessionId = `s-${sessionCount}`;
      pilot.sessions.add(sessionId);
      return { sessionId, fresh: true, game: { gameId: 'g-1' } };
    },
    async sessionSummary() {
      calls.push('summary');
      return options.summary ?? 'The user asked for a space runner.';
    },
    createPilotClient: () => pilot,
  };
  const controller = new AbortController();
  pilot.persisted = () => structuredClone(writes.at(-1));
  const deps: PilotTurnDeps = {
    sessions,
    readGame: async gameId => {
      if (gameId !== 'g-1') throw new Error('Game not found');
      return game;
    },
    persist: async () => {
      writes.push(structuredClone(record.remote ?? {}));
    },
    signal: controller.signal,
    sendDeadlineMs: 50,
  };
  return { record, turn, pilot, writes, calls, controller, deps };
}

const turnInput = { requestId: 'req-1', text: 'Make the ship faster' };
const sendId = pilotInputRequestId('chat-1', 'req-1');

test('pilot input: user text first, then game facts; local-only instructions are not part of it', () => {
  const text = buildPilotInput({ text: 'Make the ship faster', game });
  assert.ok(text.startsWith('Make the ship faster\n\n<openmotion-game-context>\n'));
  assert.match(text, /"title": "Star Runner"/);
  assert.match(text, /"orientation": "portrait"/);
  assert.doesNotMatch(text, /openmotion-task-instructions|openmotion-compacted-history/);
  assert.equal(buildPilotInput({ text: 'Hi' }), 'Hi');
  assert.match(buildPilotInput({ text: 'Hi', summary: 'Earlier work' }), /<openmotion-compacted-history>\n[^]*Earlier work\n<\/openmotion-compacted-history>$/);
  assert.equal(buildPilotInput({ text: 'a\0b' }), 'ab');
});

test('pilot input: the game context block stays within its byte budget', () => {
  const block = formatGameContext({ ...game, description: '星'.repeat(5000) + '"\n'.repeat(500) });
  assert.ok(Buffer.byteLength(block) <= PILOT_GAME_CONTEXT_MAX_BYTES, `${Buffer.byteLength(block)} bytes`);
  assert.match(block, /"description": "星/);
  assert.doesNotThrow(() => JSON.parse(block.split('\n').slice(1, -1).join('\n')));
});

test('pilot turn: records the send ID before sending, then sends user text with game facts', async () => {
  const { record, pilot, writes, turn, deps } = setup();
  const outcome = await runPilotTurn(turn, turnInput, deps);
  assert.deepEqual(outcome, { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(sendId, 'og-turn:chat-1:req-1');
  assert.equal(pilot.sends.length, 1);
  const [send] = pilot.sends;
  assert.equal(send.requestId, sendId);
  assert.equal(send.sessionId, 's-1');
  assert.deepEqual((send.persisted as any).activeInput.requestId, sendId);
  assert.equal((send.persisted as any).activeInput.sessionId, 's-1');
  assert.ok(send.text.startsWith('Make the ship faster\n\n<openmotion-game-context>'));
  assert.doesNotMatch(send.text, /compacted-history/);
  assert.equal(record.remote?.activeInput, undefined, 'cleared once the turn completed');
  assert.equal((writes.at(-1) as any).activeInput, undefined);
});

test('pilot turn: reports when the session is ready and when the input was sent (OPEND-6244)', async () => {
  const { turn, deps } = setup();
  const milestones: string[] = [];
  await runPilotTurn(turn, turnInput, { ...deps, onMilestone: milestone => { milestones.push(milestone); } });
  assert.deepEqual(milestones, ['session_ready', 'input_sent']);
});

const WORKSPACE_ID = '0f0c3b8e-1d2a-4c5b-9e7f-1234567890ab';
const USER_ID = '7a6b5c4d-3e2f-4a1b-8c9d-abcdef012345';
const SECRET = 'pilot-turn-token-test-secret-0123456789';

/** An issuer backed by the real grant code and an in-memory store, recording what it issued and revoked. */
function tokenIssuer(options: { fail?: boolean } = {}) {
  const store = new InMemoryAuthStore();
  const issued: PilotTurnClaims[] = [];
  const revoked: string[] = [];
  const issuer = {
    async issue(claims: PilotTurnClaims) {
      if (options.fail) throw new Error('database unavailable');
      issued.push(claims);
      return issuePilotTurnTokens(store, SECRET, claims);
    },
    async revoke(turnId: string) {
      revoked.push(turnId);
      await store.revokePilotTurnGrant(turnId);
    },
  };
  return { store, issued, revoked, turnToken: { workspaceId: WORKSPACE_ID, userId: USER_ID, issuer } };
}

test('pilot turn: each send carries the OpenGame MCP tokens of this input, issued once', async () => {
  const { pilot, turn, deps } = setup();
  const tokens = tokenIssuer();
  pilot.sessions.delete('s-1');
  const outcome = await runPilotTurn(turn, turnInput, { ...deps, turnToken: tokens.turnToken });
  assert.deepEqual(outcome, { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(pilot.sends.length, 2, 'sent once, then again to the rebuilt session');
  assert.equal(tokens.issued.length, 1, 'the resend carries the same tokens');
  const [first, second] = pilot.sends;
  assert.equal(second.mcpToken, first.mcpToken);
  assert.equal(second.mcpRefreshToken, first.mcpRefreshToken);
  const claims = { workspaceId: WORKSPACE_ID, userId: USER_ID, gameId: 'g-1', chatId: 'chat-1', turnId: sendId };
  assert.deepEqual(verifyPilotTurnToken(first.mcpToken, SECRET), claims);
  assert.equal(claims.turnId, (first.persisted as any).activeInput.requestId);
  assert.equal(verifyPilotTurnToken(first.mcpToken, 'another-secret-0123456789-0123456789'), null);
  assert.deepEqual(verifyPilotTurnRefreshToken(first.mcpRefreshToken, SECRET), { ...claims, generation: 0, nonce: verifyPilotTurnRefreshToken(first.mcpRefreshToken, SECRET)!.nonce });
  assert.equal(first.mcpTokenExpiresIn, 15 * 60);
  assert.deepEqual(tokens.revoked, [sendId], 'the turn end revokes its tokens');
  assert.ok((await tokens.store.findPilotTurnGrant(sendId))?.revokedAt);
});

test('pilot turn: a failed turn also revokes its tokens', async () => {
  const { pilot, turn, deps } = setup();
  const tokens = tokenIssuer();
  pilot.steps = ['quota_exceeded'];
  const outcome = await runPilotTurn(turn, turnInput, { ...deps, turnToken: tokens.turnToken });
  assert.equal(outcome.state, 'failed');
  assert.ok(pilot.sends[0].mcpRefreshToken);
  assert.deepEqual(tokens.revoked, [sendId]);
});

test('pilot turn: without an issuer, a working one or a game the input is sent without tokens', async () => {
  const unconfigured = setup();
  await runPilotTurn(unconfigured.turn, turnInput, unconfigured.deps);
  assert.equal(unconfigured.pilot.sends[0].mcpToken, undefined);

  const failing = setup();
  const broken = tokenIssuer({ fail: true });
  const sent = await runPilotTurn(failing.turn, turnInput, { ...failing.deps, turnToken: broken.turnToken });
  assert.deepEqual(sent, { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(failing.pilot.sends[0].mcpToken, undefined);
  assert.equal(failing.pilot.sends[0].mcpRefreshToken, undefined);

  const gameless = setup({ session: { game: undefined } });
  const tokens = tokenIssuer();
  const outcome = await runPilotTurn(gameless.turn, turnInput, { ...gameless.deps, turnToken: tokens.turnToken });
  assert.deepEqual(outcome, { state: 'idle' });
  assert.equal(gameless.pilot.sends[0].mcpToken, undefined);
  assert.deepEqual(tokens.issued, []);
});

test('pilot turn token: issued for the owner of a cloud data directory', () => {
  const dataDir = '/data';
  const storeDir = `/data/ws/${WORKSPACE_ID}/u/${USER_ID}`;
  const { issuer } = tokenIssuer().turnToken;
  assert.deepEqual(pilotTurnTokenAccess(storeDir, dataDir, issuer), { workspaceId: WORKSPACE_ID, userId: USER_ID, issuer });
  assert.equal(pilotTurnTokenAccess(storeDir, undefined, issuer), undefined);
  assert.equal(pilotTurnTokenAccess(storeDir, dataDir, undefined), undefined);
  assert.equal(pilotTurnTokenAccess('/srv/opengame-local', dataDir, issuer), undefined);
  assert.equal(pilotTurnTokenAccess('/data/ws/not-a-uuid/u/someone', dataDir, issuer), undefined);
});

test('pilot turn: a fresh session carries the summary; a chat without a game sends no game facts', async () => {
  const { pilot, turn, deps } = setup({ session: { fresh: true, game: undefined } });
  await runPilotTurn(turn, turnInput, deps);
  const [send] = pilot.sends;
  assert.doesNotMatch(send.text, /openmotion-game-context/);
  assert.match(send.text, /<openmotion-compacted-history>[^]*space runner/);
});

test('pilot turn: an uncertain send is resent with the same ID and Pilot holds the input once', async () => {
  const { record, pilot, turn, deps } = setup();
  pilot.steps = ['uncertain'];
  const outcome = await runPilotTurn(turn, turnInput, deps);
  assert.deepEqual(outcome, { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(pilot.sends.length, 2);
  assert.deepEqual(pilot.sends.map(send => send.requestId), [sendId, sendId]);
  assert.equal(pilot.sends[0].text, pilot.sends[1].text);
  assert.equal(pilot.held.get('s-1')?.size, 1);
  assert.equal(record.remote?.activeInput, undefined);
});

test('pilot turn: after two uncertain sends, Pilot is asked whether it holds the input', async () => {
  const { pilot, turn, deps } = setup();
  pilot.steps = ['uncertain', 'uncertain'];
  assert.deepEqual(await runPilotTurn(turn, turnInput, deps), { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(pilot.sends.length, 2);
  assert.equal(pilot.lookups, 1);
});

test('pilot turn: when Pilot does not hold the input after uncertain sends, it is sent once more', async () => {
  const { pilot, turn, deps } = setup();
  pilot.steps = ['hang', 'hang', 'ok'];
  assert.deepEqual(await runPilotTurn(turn, turnInput, deps), { state: 'idle', game: { gameId: 'g-1' } });
  assert.equal(pilot.sends.length, 3);
  assert.equal(pilot.lookups, 1);
  assert.equal(pilot.held.get('s-1')?.size, 1);
});

test('pilot turn: a send that stays uncertain fails the turn and keeps the send record', async () => {
  const { record, pilot, turn, deps } = setup();
  pilot.steps = ['hang', 'hang', 'hang'];
  const outcome = await runPilotTurn(turn, turnInput, deps);
  assert.deepEqual(outcome, { state: 'failed', error: PILOT_MESSAGES.sendUncertain });
  assert.equal(pilot.sends.length, 3);
  assert.equal(record.remote?.activeInput?.requestId, sendId);

  const second = setup();
  second.pilot.steps = ['uncertain', 'uncertain'];
  second.pilot.lookupError = new FakeSdkError('result_uncertain', true);
  assert.deepEqual(await runPilotTurn(second.turn, turnInput, second.deps), { state: 'failed', error: PILOT_MESSAGES.sendUncertain });
  assert.equal(second.pilot.sends.length, 2);
  assert.equal(second.record.remote?.activeInput?.requestId, sendId);
});

test('pilot turn: a missing session is rebuilt and the same ID is sent to it with the summary', async () => {
  const { record, pilot, writes, calls, turn, deps } = setup();
  pilot.sessions.delete('s-1');
  const outcome = await runPilotTurn(turn, turnInput, deps);
  assert.deepEqual(outcome, { state: 'idle', game: { gameId: 'g-1' } });
  assert.deepEqual(calls, ['ensure', 'rebuild', 'summary']);
  assert.deepEqual(pilot.sends.map(send => [send.sessionId, send.requestId]), [['s-1', sendId], ['s-2', sendId]]);
  assert.equal((pilot.sends[1].persisted as any).activeInput.sessionId, 's-2');
  assert.match(pilot.sends[1].text, /<openmotion-compacted-history>/);
  assert.ok(writes.length >= 2);
  assert.equal(record.remote?.activeInput, undefined);
});

test('pilot turn: a session missing twice fails the turn and clears the send record', async () => {
  const { record, pilot, calls, turn, deps } = setup();
  pilot.steps = ['not_found', 'not_found'];
  const outcome = await runPilotTurn(turn, turnInput, deps);
  assert.deepEqual(outcome, { state: 'failed', error: PILOT_MESSAGES.sessionLost });
  assert.deepEqual(calls.filter(call => call === 'rebuild'), ['rebuild']);
  assert.equal(pilot.sends.length, 2);
  assert.equal(record.remote?.activeInput, undefined);
});

test('pilot turn: stopping during the send does not retry and keeps the send record', async () => {
  const { record, pilot, controller, turn, deps } = setup();
  pilot.steps = ['hang'];
  const pending = runPilotTurn(turn, turnInput, { ...deps, sendDeadlineMs: 10_000 });
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  assert.deepEqual(await pending, { state: 'stopped' });
  assert.equal(pilot.sends.length, 1);
  assert.equal(pilot.lookups, 0);
  assert.equal(record.remote?.activeInput?.requestId, sendId);
});

for (const exit of ['wait failure', 'local Stop'] as const) {
  test(`pilot turn: after ${exit} the next turn resumes from the last applied event`, async t => {
    const cursor = { sessionId: 's-1', value: '0' };
    const { record, pilot, writes, turn, deps, controller } = setup({ chat: chat({ remote: { cursor } }) });
    const subscriptions: Array<[string, string | null | undefined]> = [];
    const messages: string[] = [];
    const applied = Promise.withResolvers<void>();
    let streamClosed = false;
    t.mock.method(pilot, 'events', async function* (sessionId: string, { after, signal }: { after?: string | null; signal: AbortSignal }) {
      subscriptions.push([sessionId, after]);
      const firstTurn = subscriptions.length === 1;
      for (let i = Number(after) + 1; i <= (firstTurn ? 1 : 2); i++) {
        yield { kind: 'settled', event: {
          v: 1, cursor: String(i), type: 'assistant', entryId: i, text: `Answer ${i}`, calls: [],
          usage: { input: 1, output: 1, total: 2, cost: 0 }, outcome: 'stop',
        } } satisfies StreamUpdate;
      }
      if (firstTurn) {
        applied.resolve();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        streamClosed = true;
        throw new Error('Stream disconnected');
      }
    });
    t.mock.method(pilot, 'waitForInput', async (_sessionId: string, requestId: string) => {
      if (requestId === sendId) {
        if (pilot.cancellations.length) return { requestId, state: 'cancelled', finalCursor: null, reason: 'aborted' };
        await applied.promise;
        if (exit === 'wait failure') throw new Error('Could not read input state');
        record.remote!.activeInput!.stopRequested = true;
        controller.abort();
      }
      return { requestId, state: 'completed', finalCursor: requestId === sendId ? '1' : '2', reason: null };
    });
    deps.onEvent = event => { if (event.type === 'message.complete') messages.push(event.text); };

    assert.deepEqual(await runPilotTurn(turn, turnInput, deps), exit === 'local Stop'
      ? { state: 'stopped' } : { state: 'failed', error: PILOT_MESSAGES.sendUncertain });
    assert.equal(streamClosed, true);
    const persisted = writes.at(-1) as NonNullable<SuperAgentChat['remote']>;
    assert.equal(persisted.activeInput?.requestId, sendId);
    assert.equal(persisted.activeInput?.settledReplies, 1);
    // The next turn reads the durable record and reconciles the earlier input itself.
    record.remote = structuredClone(persisted);
    const next = await runPilotTurn(turn, { ...turnInput, requestId: 'req-2' }, {
      ...deps, signal: new AbortController().signal,
    });
    assert.equal(next.state, 'idle');
    assert.deepEqual(pilot.cancellations, ['s-1']);
    assert.deepEqual(subscriptions, [['s-1', '0'], ['s-1', '1']]);
    assert.deepEqual(messages, ['Answer 1', 'Answer 2']);
    assert.deepEqual(record.remote.cursor, { sessionId: 's-1', value: '2' });
  });
}

test('pilot turn: a session or game failure fails the turn before anything is recorded or sent', async () => {
  for (const [code, message] of [
    ['model_unavailable', PILOT_MESSAGES.modelUnavailable],
    ['model_not_entitled', PILOT_MESSAGES.modelNotEntitled],
    ['skills_unavailable', PILOT_MESSAGES.temporarilyUnavailable],
  ] as const) {
    const sessionFailure = setup({ ensureError: Object.assign(new Error('x'), { code }) });
    assert.deepEqual(
      await runPilotTurn(sessionFailure.turn, turnInput, sessionFailure.deps),
      { state: 'failed', error: message },
      code,
    );
    assert.equal(sessionFailure.pilot.sends.length, 0, code);
    assert.equal(sessionFailure.writes.length, 0, code);
  }

  const missingGame = setup({ session: { game: { gameId: 'gone' } } });
  assert.deepEqual(
    await runPilotTurn(missingGame.turn, turnInput, missingGame.deps),
    { state: 'failed', error: PILOT_MESSAGES.gameNotFound },
  );
  assert.equal(missingGame.pilot.sends.length, 0);
  assert.equal(missingGame.writes.length, 0);
});

test('pilot turn: an explicit rejection clears the send record; an ID conflict keeps it', async () => {
  const rejected = setup();
  rejected.pilot.steps = ['input_too_large'];
  assert.deepEqual(
    await runPilotTurn(rejected.turn, turnInput, rejected.deps),
    { state: 'failed', error: PILOT_MESSAGES.inputTooLarge },
  );
  assert.equal(rejected.pilot.sends.length, 1);
  assert.equal(rejected.record.remote?.activeInput, undefined);

  // Codes Pilot answers a send with; the SDK passes each of them through.
  for (const [code, message] of [
    ['unsupported_attachment', PILOT_MESSAGES.attachmentUnsupported],
    ['quota_exceeded', PILOT_MESSAGES.quotaExceeded],
    ['workspace_forbidden', PILOT_MESSAGES.noWorkspaceAccess],
    ['authorization_unavailable', PILOT_MESSAGES.unavailable],
    ['unknown_model', PILOT_MESSAGES.modelUnavailable],
    ['model_not_entitled', PILOT_MESSAGES.modelNotEntitled],
  ] as const) {
    const refused = setup();
    refused.pilot.steps = [code];
    assert.deepEqual(await runPilotTurn(refused.turn, turnInput, refused.deps), { state: 'failed', error: message }, code);
    assert.equal(refused.record.remote?.activeInput, undefined, code);
  }

  const conflict = setup();
  conflict.pilot.steps = ['request_conflict'];
  assert.deepEqual(
    await runPilotTurn(conflict.turn, turnInput, conflict.deps),
    { state: 'failed', error: PILOT_MESSAGES.rejected },
  );
  assert.equal(conflict.record.remote?.activeInput?.requestId, sendId);
});

test('pilot turn: attachments are handed over to the session\'s project before the send, with the images to show', async () => {
  const bound = setup({ session: { game: { gameId: 'g-1', shelfProjectId: 'game-project-1' } } });
  const projects: (string | undefined)[] = [];
  const image: AttachmentRef = { kind: 'image', uri: 'shelf://.openmotion/attachments/u-1/hero.png', mimeType: 'image/png', name: 'hero.png' };
  bound.deps.attachments = {
    async handOver(projectId) {
      projects.push(projectId);
      return { text: '<openmotion-attachments>\n[]\n</openmotion-attachments>', attachments: [image] };
    },
  };
  assert.equal((await runPilotTurn(bound.turn, turnInput, bound.deps)).state, 'idle');
  assert.deepEqual(projects, ['game-project-1']);
  assert.deepEqual(bound.pilot.sends[0].attachments, [image]);
  assert.match(bound.pilot.sends[0].text, /<openmotion-attachments>/);

  // Without images to show, the input carries no attachment option.
  const plain = setup();
  plain.deps.attachments = { handOver: async () => ({ text: '', attachments: [] }) };
  assert.equal((await runPilotTurn(plain.turn, turnInput, plain.deps)).state, 'idle');
  assert.equal(plain.pilot.sends[0].attachments, undefined);

  // Attachments that cannot be copied fail the turn before anything is recorded or sent.
  const failing = setup();
  failing.deps.attachments = { handOver: async () => { throw new Error('Shelf is down'); } };
  assert.deepEqual(await runPilotTurn(failing.turn, turnInput, failing.deps), { state: 'failed', error: ATTACHMENT_MESSAGES.unavailable });
  assert.equal(failing.pilot.sends.length, 0);
  assert.equal(failing.record.remote?.activeInput, undefined);
});

test('pilot turn: a failed or cancelled input fails the turn and clears the send record', async () => {
  const failed = setup();
  failed.pilot.final = { requestId: '', state: 'failed', finalCursor: null, reason: 'provider_error' };
  assert.deepEqual(await runPilotTurn(failed.turn, turnInput, failed.deps), { state: 'failed', error: PILOT_MESSAGES.turnFailedRetry });
  assert.equal(failed.record.remote?.activeInput, undefined);

  const quota = setup();
  quota.pilot.final = {
    requestId: '', state: 'failed', finalCursor: null, reason: 'quota_exceeded',
    error: { code: 'quota_exceeded', message: '余额或订阅额度不足，请充值后重试。', retryable: false },
  };
  assert.deepEqual(await runPilotTurn(quota.turn, turnInput, quota.deps), { state: 'failed', error: PILOT_MESSAGES.quotaExceeded });

  const notRetryable = setup();
  notRetryable.pilot.final = {
    requestId: '', state: 'failed', finalCursor: null, reason: 'new_reason',
    error: { code: 'new_reason', message: '新的失败原因。', retryable: false },
  };
  assert.deepEqual(await runPilotTurn(notRetryable.turn, turnInput, notRetryable.deps), { state: 'failed', error: PILOT_MESSAGES.turnFailed });

  const cancelled = setup();
  cancelled.pilot.final = { requestId: '', state: 'cancelled', finalCursor: null, reason: 'cancelled' };
  assert.deepEqual(await runPilotTurn(cancelled.turn, turnInput, cancelled.deps), { state: 'failed', error: PILOT_MESSAGES.turnCancelled });
});

test('pilot turn: NUL characters are removed from what Pilot receives; a NUL-only message is refused', async () => {
  const { pilot, turn, deps } = setup();
  await runPilotTurn(turn, { requestId: 'req-1', text: 'Fast\0er' }, deps);
  assert.ok(pilot.sends[0].text.startsWith('Faster\n\n'));

  const empty = setup();
  assert.deepEqual(await runPilotTurn(empty.turn, { requestId: 'req-1', text: '\0' }, empty.deps), { state: 'failed', error: PILOT_MESSAGES.emptyMessage });
  assert.equal(empty.pilot.sends.length, 0);
});
