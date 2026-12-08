// Stopping a cloud turn, picking one up after a restart, and failure messages (OPEND-6093). How a turn ends
// is decided by Pilot's state for its input: Stop asks Pilot to cancel, a turn whose process went away is
// continued from the recorded input and event cursor, and an input the conversation no longer follows is
// cancelled before the next one is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import type { SettledEvent, StreamUpdate } from '@powerformer-internal/pilot-sdk';
import type { PilotAccess } from '../gateway/cloud/pilot/authorization.ts';
import { CloudTurnError } from '../gateway/cloud/pilot/models.ts';
import type { AmrPilotGrant } from '../src/auth/amr-pilot-auth.ts';
import {
  PILOT_MESSAGES,
  pilotFailureMessage,
  pilotInputRequestId,
  resumePilotTurn,
  runPilotTurn,
  setPilotTurnLimitMs,
  settlePilotInput,
  type PilotSessions,
  type PilotTurnDeps,
} from '../gateway/cloud/pilot/run.ts';
import { SuperAgentConversations, setConversationStores, setPilotTurnStore } from '../gateway/super-agent.ts';
import { readWorkspacePaidGenerationPolicy } from '../gateway/settings-storage.ts';
import { PILOT_TURN_HOLD_TTL_MS, type PilotTurnStore, type StoredPilotGrant } from '../src/contracts/pilot-turns.ts';
import type { AgentRunEvent } from '../shared/agent-runtimes.ts';
import type { SuperAgentChat, SuperAgentPilotInput, SuperAgentResourceAttachment } from '../shared/super-agent.ts';
import { applyChatPatch, type SuperAgentChatPatch } from '../shared/super-agent-stream.ts';
import { fixture } from './fixtures.ts';
import { sharedConversations } from './shared-conversations.ts';

const sdkError = (code: string) => Object.assign(new Error(code), { code });
const usage = { input: 1, output: 1, total: 2, cost: 0 };
const reply = (cursor: string, text: string): SettledEvent =>
  ({ v: 1, cursor, type: 'assistant', entryId: Number(cursor), text, calls: [], usage, outcome: 'stop' } as SettledEvent);

type Held = { state: 'processing' | 'completed' | 'failed' | 'cancelled'; reason: string | null; finalCursor: string | null };

/** An in-memory Pilot with one session: it holds inputs, keeps the session's events and obeys cancel. */
class FakePilot {
  readonly inputs = new Map<string, Held>();
  readonly sent: string[] = [];
  readonly texts: string[] = [];
  sessionConfig?: unknown;
  readonly streamsFrom: (string | null)[] = [];
  events_: SettledEvent[] = [];
  drafts: StreamUpdate[] = [];
  cancels = 0;
  reachable = true;
  /** Whether a cancel ends the inputs Pilot is running. */
  obeysCancel = true;
  private readonly changed = new Set<() => void>();

  private notify() {
    for (const wake of [...this.changed]) wake();
  }

  private next(signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const wake = () => { this.changed.delete(wake); resolve(); };
      this.changed.add(wake);
      signal?.addEventListener('abort', () => { this.changed.delete(wake); reject(sdkError('aborted')); }, { once: true });
    });
  }

  private ask() {
    if (!this.reachable) throw sdkError('network');
  }

  emit(event: SettledEvent) {
    this.events_.push(event);
    this.notify();
  }

  finish(requestId: string, state: Held['state'], reason: string | null = null) {
    this.inputs.set(requestId, { state, reason, finalCursor: state === 'completed' ? this.events_.at(-1)?.cursor ?? '0' : null });
    this.notify();
  }

  async listModels() {
    return { models: [{ provider: 'vela', id: 'model-a', label: 'Model A', default: true }] };
  }

  async getSession(sessionId: string) {
    this.ask();
    return { sessionId, project: (this.sessionConfig as { project?: { shelfProjectId: string } }).project };
  }

  createSession(config: unknown, requestId = 'session') {
    this.sessionConfig = config;
    return { requestId, execute: async () => { this.ask(); return { sessionId: 's-1' }; } };
  }

  sendInput(_sessionId: string, text: string, requestId = 'input') {
    return {
      requestId,
      execute: async () => {
        this.ask();
        this.sent.push(requestId);
        this.texts.push(text);
        if (!this.inputs.has(requestId)) this.inputs.set(requestId, { state: 'processing', reason: null, finalCursor: null });
        return { commandId: `cmd-${requestId}` };
      },
    };
  }

  cancel(_sessionId: string, requestId = `cancel-${this.cancels}`) {
    return {
      requestId,
      execute: async () => {
        this.ask();
        this.cancels += 1;
        if (this.obeysCancel) {
          for (const [id, held] of this.inputs) if (held.state === 'processing') this.finish(id, 'cancelled', 'aborted');
        }
        return { commandId: `cmd-${requestId}` };
      },
    };
  }

  async getInput(_sessionId: string, requestId: string) {
    this.ask();
    const held = this.inputs.get(requestId);
    if (!held) throw sdkError('not_found');
    return { requestId, ...held };
  }

  async waitForInput(_sessionId: string, requestId: string, signal?: AbortSignal) {
    for (;;) {
      this.ask();
      const held = this.inputs.get(requestId);
      if (!held) throw sdkError('not_found');
      if (held.state !== 'processing') return { requestId, ...held };
      await this.next(signal);
    }
  }

  async *events(_sessionId: string, { after, signal }: { after?: string | null; signal?: AbortSignal } = {}) {
    this.ask();
    this.streamsFrom.push(after ?? null);
    let index = after ? this.events_.findIndex(event => event.cursor === after) + 1 : 0;
    for (const draft of this.drafts.splice(0)) yield draft;
    for (;;) {
      while (index < this.events_.length) yield { kind: 'settled' as const, event: this.events_[index++] };
      for (const draft of this.drafts.splice(0)) yield draft;
      try {
        await this.next(signal);
      } catch {
        return;
      }
    }
  }

  async readHistory(_sessionId: string, { after }: { after?: string | null } = {}) {
    this.ask();
    const start = after ? this.events_.findIndex(event => event.cursor === after) + 1 : 0;
    return { items: this.events_.slice(start), next: null };
  }
}

function chatRecord(overrides: Partial<SuperAgentChat> = {}): SuperAgentChat {
  return {
    id: 'chat-1', title: 'Game', engine: 'pilot', permissionMode: 'default', createdAt: 0, updatedAt: 0,
    state: 'running', messages: [], artifacts: [], approvals: [], ...overrides,
  } as SuperAgentChat;
}

/** The turn runner against the fake, with the conversation's messages kept the way the conversation keeps them. */
function turnSetup(chat = chatRecord()) {
  const pilot = new FakePilot();
  const controller = new AbortController();
  const shown: AgentRunEvent[] = [];
  const sessions: PilotSessions = {
    ensureSession: async () => ({ sessionId: 's-1', fresh: !chat.remote?.cursor }),
    rebuildSession: async () => ({ sessionId: 's-1', fresh: true }),
    sessionSummary: async () => '',
    createPilotClient: () => pilot as any,
  };
  const deps: PilotTurnDeps = {
    sessions,
    readGame: async () => { throw new Error('no game'); },
    persist: async () => {},
    signal: controller.signal,
    onEvent: event => {
      shown.push(event);
      if (event.type !== 'message.delta' && event.type !== 'message.complete') return;
      const existing = chat.messages.find(message => message.id === event.messageId);
      const text = event.type === 'message.delta' ? (existing?.text ?? '') + event.delta : event.text;
      if (existing) existing.text = text;
      else chat.messages.push({ id: event.messageId!, role: 'assistant', text, createdAt: 0 });
    },
    stopConfirmMs: 40,
    streamSettleMs: 40,
  };
  return { chat, pilot, controller, shown, deps };
}

const input = { requestId: 'req-2', text: 'Add a boss wave' };
const sendId = pilotInputRequestId('chat-1', 'req-2');
const earlierRecord = (): SuperAgentPilotInput => ({ requestId: 'og-turn:chat-1:req-1', sessionId: 's-1', startedAt: 1 });
const settle = async () => { for (let i = 0; i < 5; i += 1) await delay(5); };
/** Waits for something the service does in the background. */
const until = async (done: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 400 && !await done(); i += 1) await delay(5);
  assert.ok(await done(), `timed out waiting until ${what}`);
};

test('pilot failure messages follow Pilot\'s reason', () => {
  assert.equal(pilotFailureMessage('rate_limited'), PILOT_MESSAGES.rateLimited);
  for (const reason of ['upstream_unavailable', 'timeout', 'network', 'stream_error', 'worker_retry']) {
    assert.equal(pilotFailureMessage(reason), PILOT_MESSAGES.temporarilyUnavailable, reason);
  }
  for (const reason of ['model_not_found', 'no_model']) {
    assert.equal(pilotFailureMessage(reason), PILOT_MESSAGES.modelUnavailable, reason);
  }
  // A model service authorization failure does not establish that the browser session expired.
  assert.equal(pilotFailureMessage('auth_failed', false), 'The cloud model could not be authorized. Contact support if the problem persists.');
  assert.equal(pilotFailureMessage('quota_exceeded', false), PILOT_MESSAGES.quotaExceeded);
  assert.equal(pilotFailureMessage('model_not_entitled', false), PILOT_MESSAGES.modelNotEntitled);
  assert.equal(pilotFailureMessage('turn_limit'), PILOT_MESSAGES.stepLimit);
  for (const reason of ['bad_request', 'restart_limit']) {
    assert.equal(pilotFailureMessage(reason), PILOT_MESSAGES.turnFailed, reason);
  }
  // Reasons that can succeed when sent again, including ones outside Pilot's table.
  for (const reason of ['model_error', 'interrupted', 'something_new', null]) {
    assert.equal(pilotFailureMessage(reason), PILOT_MESSAGES.turnFailedRetry, String(reason));
  }
  // For a reason outside the table, Pilot's retryable flag decides.
  assert.equal(pilotFailureMessage('something_new', false), PILOT_MESSAGES.turnFailed);
  assert.equal(pilotFailureMessage('something_new', true), PILOT_MESSAGES.turnFailedRetry);
});

test('every message a cloud turn can end with is translated in every language', async () => {
  const translations = JSON.parse(await readFile(new URL('../studio/src/i18n/cloud-agent-ui.json', import.meta.url), 'utf8')) as Record<string, Record<string, string>>;
  const shown = [
    PILOT_MESSAGES.turnFailed, PILOT_MESSAGES.turnFailedRetry, PILOT_MESSAGES.turnCancelled, PILOT_MESSAGES.turnLost,
    PILOT_MESSAGES.rateLimited, PILOT_MESSAGES.temporarilyUnavailable, PILOT_MESSAGES.stepLimit, PILOT_MESSAGES.modelUnavailable,
    PILOT_MESSAGES.unavailable, PILOT_MESSAGES.sendUncertain, PILOT_MESSAGES.previousTurnRunning,
    PILOT_MESSAGES.quotaExceeded, PILOT_MESSAGES.authFailed, PILOT_MESSAGES.noWorkspaceAccess, PILOT_MESSAGES.modelNotEntitled,
  ];
  for (const [locale, entries] of Object.entries(translations)) {
    for (const message of shown) assert.ok(entries[message], `${locale}: ${message}`);
  }
});

test('settling a recorded input: cancel first when stop was requested, then report Pilot\'s state', async () => {
  const pilot = new FakePilot();
  const signal = new AbortController().signal;
  const record = earlierRecord();
  assert.deepEqual(await settlePilotInput(pilot as any, record, { signal }), { kind: 'absent' });

  pilot.inputs.set(record.requestId, { state: 'processing', reason: null, finalCursor: null });
  assert.deepEqual(await settlePilotInput(pilot as any, record, { signal, waitMs: 20 }), { kind: 'running' });
  assert.equal(pilot.cancels, 0, 'an input nobody asked to stop is not cancelled');

  record.stopRequested = true;
  assert.deepEqual(await settlePilotInput(pilot as any, record, { signal, waitMs: 20 }), { kind: 'cancelled' });
  assert.equal(pilot.cancels, 1);

  pilot.reachable = false;
  assert.deepEqual(await settlePilotInput(pilot as any, record, { signal }), { kind: 'unreachable' });
});

test('pilot turn: an earlier input still recorded is cancelled before the next one is sent', async () => {
  const { chat, pilot, deps } = turnSetup(chatRecord({ remote: { activeInput: earlierRecord() } }));
  pilot.inputs.set('og-turn:chat-1:req-1', { state: 'processing', reason: null, finalCursor: null });
  const pending = runPilotTurn({ chat }, input, deps);
  await settle();
  assert.equal(pilot.inputs.get('og-turn:chat-1:req-1')?.state, 'cancelled');
  assert.deepEqual(pilot.sent, [sendId]);
  pilot.finish(sendId, 'completed');
  assert.deepEqual(await pending, { state: 'idle' });
  assert.equal(chat.remote?.activeInput, undefined);
});

test('pilot turn: an earlier input Pilot never held does not block the next one', async () => {
  const { chat, pilot, deps } = turnSetup(chatRecord({ remote: { activeInput: earlierRecord() } }));
  const pending = runPilotTurn({ chat }, input, deps);
  await settle();
  pilot.finish(sendId, 'completed');
  assert.deepEqual(await pending, { state: 'idle' });
});

test('pilot turn: settling an earlier input still requires the session binding check before a new send', async () => {
  const earlier = earlierRecord();
  const { chat, pilot, deps } = turnSetup(chatRecord({ remote: { activeInput: earlier } }));
  pilot.inputs.set(earlier.requestId, { state: 'processing', reason: null, finalCursor: null });
  deps.sessions.ensureSession = async () => {
    assert.equal(pilot.inputs.get(earlier.requestId)?.state, 'cancelled');
    throw Object.assign(new Error('The cloud Agent could not confirm the Shelf project for this game.'), {
      code: 'project_binding_unverified',
    });
  };
  assert.deepEqual(await runPilotTurn({ chat }, input, deps), {
    state: 'failed', error: 'The cloud Agent could not confirm the Shelf project for this game.',
  });
  assert.deepEqual(pilot.sent, []);
});

test('pilot turn: nothing is sent while the earlier input cannot be settled', async () => {
  const unreachable = turnSetup(chatRecord({ remote: { activeInput: earlierRecord() } }));
  unreachable.pilot.reachable = false;
  assert.deepEqual(
    await runPilotTurn({ chat: unreachable.chat }, input, unreachable.deps),
    { state: 'failed', error: PILOT_MESSAGES.unavailable },
  );
  assert.deepEqual(unreachable.chat.remote?.activeInput, { ...earlierRecord(), stopRequested: true });

  const stillRunning = turnSetup(chatRecord({ remote: { activeInput: earlierRecord() } }));
  stillRunning.pilot.inputs.set('og-turn:chat-1:req-1', { state: 'processing', reason: null, finalCursor: null });
  stillRunning.pilot.obeysCancel = false;
  assert.deepEqual(
    await runPilotTurn({ chat: stillRunning.chat }, input, stillRunning.deps),
    { state: 'failed', error: PILOT_MESSAGES.previousTurnRunning },
  );
  assert.deepEqual(stillRunning.pilot.sent, []);
  assert.equal(stillRunning.chat.remote?.activeInput?.requestId, 'og-turn:chat-1:req-1');
});

test('pilot turn: after a stop request the turn ends as cancelled on Pilot\'s answer', async () => {
  const { chat, pilot, deps } = turnSetup();
  const pending = runPilotTurn({ chat }, input, deps);
  await settle();
  chat.remote!.activeInput!.stopRequested = true;
  await pilot.cancel('s-1').execute();
  assert.deepEqual(await pending, { state: 'cancelled' });
  assert.equal(chat.remote?.activeInput, undefined);
});

test('pilot turn: a stop request made before Pilot held the input is repeated once it does', async () => {
  const { chat, pilot, deps } = turnSetup();
  const send = pilot.sendInput.bind(pilot);
  pilot.sendInput = (sessionId: string, text: string, requestId?: string) => {
    const command = send(sessionId, text, requestId);
    return {
      ...command,
      execute: async () => {
        // Stop arrives while the send is in flight; its cancel reaches Pilot before the input does.
        chat.remote!.activeInput!.stopRequested = true;
        await pilot.cancel('s-1').execute();
        return command.execute();
      },
    };
  };
  assert.deepEqual(await runPilotTurn({ chat }, input, deps), { state: 'cancelled' });
  assert.equal(pilot.cancels, 2);
});

test('pilot turn: Pilot completing the input wins over a stop request', async () => {
  const { chat, pilot, deps } = turnSetup();
  const pending = runPilotTurn({ chat }, input, deps);
  await settle();
  chat.remote!.activeInput!.stopRequested = true;
  pilot.emit(reply('1', 'Done.'));
  pilot.finish(sendId, 'completed');
  assert.deepEqual(await pending, { state: 'idle' });
});

test('pilot turn: each shown event moves the recorded cursor and reply count', async () => {
  const { chat, pilot, deps } = turnSetup();
  const pending = runPilotTurn({ chat }, input, deps);
  await settle();
  pilot.emit(reply('1', 'Building.'));
  await settle();
  assert.deepEqual(chat.remote?.cursor, { sessionId: 's-1', value: '1' });
  assert.equal(chat.remote?.activeInput?.settledReplies, 1);
  pilot.emit(reply('2', 'Done.'));
  pilot.finish(sendId, 'completed');
  await pending;
  assert.deepEqual(chat.remote?.cursor, { sessionId: 's-1', value: '2' });
});

test('picking a turn up: it continues after the recorded cursor without repeating or renumbering replies', async () => {
  const record: SuperAgentPilotInput = { requestId: sendId, sessionId: 's-1', startedAt: 1, settledReplies: 1 };
  const { chat, pilot, shown, deps } = turnSetup(chatRecord({
    remote: { activeInput: record, cursor: { sessionId: 's-1', value: '1' } },
    messages: [
      { id: `pilot:${sendId}:0`, role: 'assistant', text: 'Building.', createdAt: 0 },
      { id: `pilot:${sendId}:1`, role: 'assistant', text: 'Almost', createdAt: 0, status: 'streaming' },
    ],
  }));
  pilot.inputs.set(sendId, { state: 'processing', reason: null, finalCursor: null });
  pilot.events_ = [reply('1', 'Building.')];
  pilot.drafts = [{ kind: 'draft', text: 'Almost done', tools: [], reset: false }];
  const pending = resumePilotTurn({ chat }, deps);
  await settle();
  pilot.emit(reply('2', 'Almost done.'));
  pilot.finish(sendId, 'completed');
  assert.deepEqual(await pending, { state: 'idle' });
  assert.deepEqual(pilot.streamsFrom, ['1']);
  assert.deepEqual(chat.messages.map(message => [message.id, message.text]), [
    [`pilot:${sendId}:0`, 'Building.'],
    [`pilot:${sendId}:1`, 'Almost done.'],
  ]);
  assert.deepEqual(shown.find(event => event.type === 'message.delta'), { type: 'message.delta', messageId: `pilot:${sendId}:1`, delta: ' done' });
  assert.equal(chat.remote?.activeInput, undefined);
  assert.deepEqual(chat.remote?.cursor, { sessionId: 's-1', value: '2' });
});

test('picking a turn up: no answer from Pilot concludes nothing; an input Pilot lost fails the turn', async () => {
  const record: SuperAgentPilotInput = { requestId: sendId, sessionId: 's-1', startedAt: 1 };
  const unreachable = turnSetup(chatRecord({ remote: { activeInput: { ...record } } }));
  unreachable.pilot.reachable = false;
  assert.deepEqual(await resumePilotTurn({ chat: unreachable.chat }, unreachable.deps), { state: 'unreachable' });
  assert.equal(unreachable.chat.remote?.activeInput?.requestId, sendId);

  const lost = turnSetup(chatRecord({ remote: { activeInput: { ...record } } }));
  assert.deepEqual(await resumePilotTurn({ chat: lost.chat }, lost.deps), { state: 'failed', error: PILOT_MESSAGES.turnLost });
  assert.equal(lost.chat.remote?.activeInput, undefined);

  const stopped = turnSetup(chatRecord({ remote: { activeInput: { ...record, stopRequested: true } } }));
  stopped.pilot.inputs.set(sendId, { state: 'processing', reason: null, finalCursor: null });
  assert.deepEqual(await resumePilotTurn({ chat: stopped.chat }, stopped.deps), { state: 'cancelled' });
});

/** What the fake Pilot authorization was asked to do. */
type PilotGrants = { opened: number; revoked: number; released: number; adopted: string[]; discarded: string[]; signedOut: boolean };

const testGrant = (id: string): AmrPilotGrant => ({
  id,
  token: `amr-grant-${id.padEnd(43, 'x')}`,
  actor: 'actor-1',
  workspace: 'workspace-1',
  expires: '9999-01-01T00:00:00Z',
});

/** The conversation's Pilot grant file (OPEND-6259). */
const grantFile = (store: any, chatId: string) => path.join(store.directory, 'super-agent', 'pilot-grants', `${chatId}.json`);
const readGrantFile = async (store: any, chatId: string) => {
  try {
    return JSON.parse(await readFile(grantFile(store, chatId), 'utf8'));
  } catch {
    return null;
  }
};

/** The conversation service in cloud mode, with every request carrying a credential for the fake Pilot. */
async function cloudService(store: any, pilot: FakePilot, run: (ctx: {
  service: () => SuperAgentConversations;
  restart: () => Promise<void>;
  runtime: any;
  grants: PilotGrants;
}) => Promise<void>) {
  const saved = { ...process.env };
  process.env.APP_DEPLOYMENT_MODE = 'cloud';
  const grants: PilotGrants = { opened: 0, revoked: 0, released: 0, adopted: [], discarded: [], signedOut: false };
  const lease = (grant: AmrPilotGrant) => ({
    client: pilot as any,
    grant,
    revoke: async () => { grants.revoked += 1; },
    release: () => { grants.released += 1; },
  });
  const pilotAccess: PilotAccess = {
    sessionKey: 'session-1',
    open: async () => {
      grants.opened += 1;
      return lease(testGrant(`grant-${grants.opened}`));
    },
    adopt: async grant => {
      if (grants.signedOut) throw new CloudTurnError(401, 'AMR_SESSION_REQUIRED', 'Sign in again to use cloud models.');
      grants.adopted.push(grant.id);
      return lease(grant);
    },
    discard: async grant => { grants.discarded.push(grant.id); },
  };
  const runtime = { origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); }, pilotAccess };
  let current = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
  try {
    await run({
      service: () => current,
      restart: async () => {
        await current.close();
        current = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
      },
      runtime,
      grants,
    });
  } finally {
    await current.close();
    process.env = saved;
  }
}

const onDisk = async (service: SuperAgentConversations, id: string) => JSON.parse(await readFile(await service.file(id), 'utf8')) as SuperAgentChat;

test('cloud turn: Stop cancels the input on Pilot and the conversation can send again', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the first input');
    const first = pilotInputRequestId(chat.id, 'req-1');
    assert.equal(pilot.inputs.get(first)?.state, 'processing');
    const kept = await readGrantFile(store, chat.id);
    assert.equal(kept?.requestId, first, 'the grant is kept on disk for the input it was issued for');
    assert.equal(kept?.sessionKey, 'session-1');
    assert.equal(kept?.grant.id, 'grant-1');
    assert.ok(!(await readFile(await service().file(chat.id), 'utf8')).includes('amr-grant-'), 'the conversation file never holds the token');

    const stopped = await service().stop(chat.id);
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.error, undefined);
    assert.equal(pilot.inputs.get(first)?.state, 'cancelled', 'Pilot stopped running the input');
    assert.equal(stopped.remote?.activeInput, undefined);
    assert.equal(grants.revoked, grants.opened, 'the credential is given back after Pilot answered');
    await until(async () => await readGrantFile(store, chat.id) === null, 'the ended turn\'s grant file is removed');

    await service().start(chat.id, { requestId: 'req-2', text: 'Add a boss wave' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-2')), 'Pilot holds the second input');
    pilot.emit(reply('1', 'Added.'));
    pilot.finish(pilotInputRequestId(chat.id, 'req-2'), 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
  });
}));

/** A stand-in for the browser's event stream that keeps the frames the service writes. */
function streamRecorder() {
  const frames: { id?: string; event: string; data: string }[] = [];
  const res = {
    destroyed: false,
    writableLength: 0,
    writeHead() { return res; },
    write(chunk: string) {
      const fields = Object.fromEntries(chunk.trim().split('\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
      frames.push({ ...(fields.id ? { id: fields.id } : {}), event: fields.event, data: fields.data });
      return true;
    },
    once() { return res; },
    end() { res.destroyed = true; },
  };
  return { res, frames };
}

test('cloud turn: while a reply streams, the conversation stream sends only what changed', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');

    const first = streamRecorder();
    await service().subscribe(chat.id, first.res as any);
    pilot.emit(reply('1', 'Building the runner.'));
    await until(() => first.frames.some(frame => frame.event === 'chat-patch'), 'a patch is sent');
    // A view that joins now starts from the state the next patch applies to.
    const second = streamRecorder();
    await service().subscribe(chat.id, second.res as any);
    pilot.finish(pilotInputRequestId(chat.id, 'req-1'), 'completed');
    const done = await service().waitForChat(chat.id);
    await settle();

    for (const { frames } of [first, second]) {
      let shown = JSON.parse(frames[0].data) as SuperAgentChat;
      let eventId = frames[0].id ?? '';
      for (const frame of frames.slice(1)) {
        if (frame.event === 'chat') shown = JSON.parse(frame.data) as SuperAgentChat;
        else {
          const patch = JSON.parse(frame.data) as SuperAgentChatPatch;
          assert.equal(patch.base, eventId, 'every patch follows the event before it');
          shown = applyChatPatch(shown, patch)!;
        }
        eventId = frame.id ?? eventId;
      }
      assert.deepEqual(shown, JSON.parse(JSON.stringify(done)));
    }
    assert.ok(second.frames[0].id, 'a view joining a running turn learns which event it starts from');
  });
}));

test('cloud turn: when Pilot does not answer Stop in time, the turn ends here and the next message settles the input first', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the first input');
    pilot.reachable = false;
    const stopped = await service().stop(chat.id);
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.remote?.activeInput?.stopRequested, true, 'the input stays recorded as stopped');

    // Pilot is still unreachable: the next message is not sent.
    await service().start(chat.id, { requestId: 'req-2', text: 'Add a boss wave' }, runtime).catch(() => {});
    await service().waitForChat(chat.id);
    assert.deepEqual(pilot.sent, [pilotInputRequestId(chat.id, 'req-1')]);

    pilot.reachable = true;
    await service().start(chat.id, { requestId: 'req-3', text: 'Add a boss wave' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-3')), 'Pilot holds the third input');
    assert.equal(pilot.inputs.get(pilotInputRequestId(chat.id, 'req-1'))?.state, 'cancelled');
    pilot.emit(reply('1', 'Added.'));
    pilot.finish(pilotInputRequestId(chat.id, 'req-3'), 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
  });
}));

test('cloud turn: a restart leaves the turn running and the next request picks it up to its end', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the first input');
    pilot.emit(reply('1', 'Building the runner.'));
    await until(() => service().active.get(chat.id)?.chat.remote?.cursor?.value === '1', 'the first reply is shown');
    await service().enqueueMessage(chat.id, { requestId: 'req-2', text: 'Add a boss wave' }, runtime.pilotAccess);

    await restart();
    const first = pilotInputRequestId(chat.id, 'req-1');
    assert.equal(pilot.inputs.get(first)?.state, 'processing', 'the restart did not cancel the input');
    assert.equal(pilot.cancels, 0);
    assert.deepEqual({ revoked: grants.revoked, released: grants.released }, { revoked: 0, released: 1 },
      'the restart stops renewing the grant Pilot holds but does not revoke it');
    assert.equal((await readGrantFile(store, chat.id))?.grant.id, 'grant-1');
    const kept = await service().get(chat.id);
    assert.equal(kept.state, 'running');
    assert.equal(kept.remote?.activeInput?.requestId, first);

    // Pilot keeps working while nobody follows the turn.
    pilot.emit(reply('2', 'The runner is ready.'));
    await service().resumePilot(chat.id, runtime);
    await service().resumePilot(chat.id, runtime);
    await until(() => service().active.get(chat.id)?.chat.remote?.cursor?.value === '2', 'the picked-up turn shows the second reply');
    assert.deepEqual(grants.adopted, ['grant-1'], 'the picked-up turn adopts the grant Pilot holds, once');
    assert.equal(grants.opened, 1, 'no new grant is issued for it');
    pilot.finish(first, 'completed');

    // The queued message was waiting from before the restart; it goes out once the turn has ended.
    const second = pilotInputRequestId(chat.id, 'req-2');
    await until(() => pilot.sent.length === 2, 'the queued message is sent');
    assert.deepEqual(pilot.sent, [first, second]);
    pilot.finish(second, 'completed');
    const done = await service().waitForChat(chat.id);
    assert.equal(done.state, 'idle', done.error);
    assert.deepEqual(
      done.messages.filter(message => message.role === 'assistant').map(message => message.text),
      ['Building the runner.', 'The runner is ready.'],
    );
    assert.deepEqual(pilot.streamsFrom.slice(0, 2), [null, '1'], 'the picked-up turn reads on from the recorded cursor');
  });
}));

test('cloud turn: while Pilot is unreachable a picked-up turn stays running, and Stop still ends it', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the first input');
    await restart();

    pilot.reachable = false;
    await service().resumePilot(chat.id, runtime);
    await until(() => !service().active.has(chat.id), 'the turn is let go again');
    const waiting = await onDisk(service(), chat.id);
    assert.equal(waiting.state, 'running', 'no answer from Pilot concludes nothing');
    assert.equal(service().active.has(chat.id), false);

    const stopped = await service().stop(chat.id);
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.remote?.activeInput?.stopRequested, true);
  });
}));

test('cloud turn: after a restart the scan picks a turn up with its grant while nobody has the conversation open', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const first = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(first), 'Pilot holds the input');
    await restart();

    const sessions: string[] = [];
    await service().resumeDetachedPilotTurns(sessionKey => {
      sessions.push(sessionKey);
      return runtime;
    });
    assert.deepEqual(sessions, ['session-1'], 'the turn is picked up with the session of the person who started it');
    assert.ok(service().active.has(chat.id));
    assert.deepEqual(grants.adopted, ['grant-1']);
    // A second scan leaves a turn that is already followed alone.
    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.adopted, ['grant-1']);

    pilot.emit(reply('1', 'The runner is ready.'));
    pilot.finish(first, 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
    await until(async () => await readGrantFile(store, chat.id) === null, 'the grant file is removed when the turn ends');
    assert.equal(grants.revoked, 1);
  });
}));

test('cloud turn: when the person signed out before the turn is picked up, its grant is revoked and the turn stops', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await restart();

    grants.signedOut = true;
    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.discarded, ['grant-1']);
    assert.equal(await readGrantFile(store, chat.id), null);
    assert.equal(service().active.has(chat.id), false);
    const stopped = await onDisk(service(), chat.id);
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.remote?.activeInput?.stopRequested, true, 'the next message cancels the input on Pilot first');
  });
}));

test('cloud turn: a grant on disk for a turn the conversation does not record is revoked once it is no longer new', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    const stale = (savedAt: number) => mkdir(path.dirname(grantFile(store, chat.id)), { recursive: true })
      .then(() => writeFile(grantFile(store, chat.id), JSON.stringify({
        requestId: pilotInputRequestId(chat.id, 'never-sent'), sessionKey: 'session-1', grant: testGrant('grant-stale'), savedAt,
      })));

    // A turn may still be starting in another process; its grant is left alone for a while.
    await stale(Date.now());
    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.discarded, []);
    await access(grantFile(store, chat.id));

    await stale(Date.now() - 10 * 60_000);
    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.discarded, ['grant-stale']);
    assert.equal(await readGrantFile(store, chat.id), null);
    assert.deepEqual(grants.adopted, []);
    assert.equal(service().active.has(chat.id), false);
  });
}));

test('cloud turn: a new turn revokes the grant an earlier turn left on disk before replacing it', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    // Left by a turn that could not be picked up yet; the next message starts a turn of its own.
    await mkdir(path.dirname(grantFile(store, chat.id)), { recursive: true });
    await writeFile(grantFile(store, chat.id), JSON.stringify({
      requestId: pilotInputRequestId(chat.id, 'earlier'), sessionKey: 'session-1', grant: testGrant('grant-earlier'), savedAt: Date.now(),
    }));

    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    assert.equal((await readGrantFile(store, chat.id))?.grant.id, 'grant-1');
    assert.deepEqual(grants.discarded, ['grant-earlier'], 'the replaced grant does not outlive its record');

    pilot.emit(reply('1', 'The runner is ready.'));
    pilot.finish(pilotInputRequestId(chat.id, 'req-1'), 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
    assert.deepEqual(grants.discarded, ['grant-earlier']);
  });
}));

/** Turn holds and grants shared by simulated replicas, as PostgreSQL keeps them in the cloud (OPEND-6399). */
function sharedTurns() {
  const holds = new Map<string, { holder: string; heartbeatAt: number }>();
  const grants = new Map<string, StoredPilotGrant>();
  const live = (chatId: string, holder: string) => {
    const hold = holds.get(chatId);
    return Boolean(hold && hold.holder !== holder && Date.now() - hold.heartbeatAt <= PILOT_TURN_HOLD_TTL_MS);
  };
  const replica = (holder: string): PilotTurnStore => ({
    hold: async chatId => {
      if (live(chatId, holder)) return false;
      holds.set(chatId, { holder, heartbeatAt: Date.now() });
      return true;
    },
    release: async chatId => { if (holds.get(chatId)?.holder === holder) holds.delete(chatId); },
    heldElsewhere: async chatId => live(chatId, holder),
    readGrant: async chatId => grants.get(chatId) ?? null,
    saveGrant: async (chatId, stored) => {
      if (holds.get(chatId)?.holder !== holder) return false;
      grants.set(chatId, stored);
      return true;
    },
    removeGrant: async (chatId, grantId) => { if (grants.get(chatId)?.grant.id === grantId) grants.delete(chatId); },
    listGrants: async () => [...grants.keys()],
  });
  return { holds, grants, replica };
}

test('cloud turn: a turn another replica runs is neither started nor picked up here until that replica stops heartbeating', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const first = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(first), 'Pilot holds the input');
    assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1', 'the grant is kept where every replica reads it');

    setPilotTurnStore(store.directory, turns.replica('replica-b'));
    const replicaB = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
    try {
      await replicaB.resumePilot(chat.id, runtime);
      await replicaB.resumeDetachedPilotTurns(() => runtime);
      assert.equal(replicaB.active.has(chat.id), false, 'a turn another replica runs is not picked up');
      assert.deepEqual(grants.adopted, []);
      await assert.rejects(replicaB.start(chat.id, { requestId: 'req-2', text: 'Add a boss wave' }, runtime), /running in another window/);
      await assert.rejects(replicaB.start('x'.repeat(300), { requestId: 'req-3', text: 'Hi' }, runtime), /CONVERSATION_NOT_FOUND/);
      assert.equal(turns.holds.size, 1, 'an invalid conversation ID takes no hold');
      assert.equal(pilot.sent.length, 1, 'nothing is sent for a turn another replica runs');

      // Replica A stops heartbeating, so replica B picks the turn up with the grant Pilot holds.
      turns.holds.set(chat.id, { holder: 'replica-a', heartbeatAt: Date.now() - PILOT_TURN_HOLD_TTL_MS - 1 });
      await replicaB.resumeDetachedPilotTurns(() => runtime);
      assert.ok(replicaB.active.has(chat.id));
      assert.deepEqual(grants.adopted, ['grant-1']);
      assert.equal(turns.holds.get(chat.id)?.holder, 'replica-b');

      // Should replica A see the turn end before its next heartbeat, it leaves the grant to replica B.
      const released = grants.released;
      await replicaA.active.get(chat.id)!.pilotGrant!.revoke();
      assert.equal(grants.revoked, 0, 'a process that lost the turn does not revoke the grant');
      assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1');
      assert.equal(grants.released, released + 1);

      // Replica A's next heartbeat finds the turn taken over and lets it go without ending it.
      await (replicaA as any).renewHold(chat.id, replicaA.active.get(chat.id));
      assert.equal(replicaA.active.has(chat.id), false);
      assert.equal(grants.released, released + 2, 'replica A stops renewing the grant');
      assert.equal(grants.revoked, 0, 'the grant replica B uses stays valid');
      assert.equal(pilot.cancels, 0, 'the input keeps running on Pilot');
      assert.equal(turns.holds.get(chat.id)?.holder, 'replica-b', 'replica B keeps its hold');

      pilot.emit(reply('1', 'The runner is ready.'));
      pilot.finish(first, 'completed');
      assert.equal((await replicaB.waitForChat(chat.id)).state, 'idle');
      await until(() => !turns.grants.has(chat.id) && !turns.holds.has(chat.id), 'the turn ends with no hold or grant left');
    } finally {
      await replicaB.close();
    }
  });
}));

test('cloud turn: a rename another replica saves during the turn is kept, and a replica that lost the turn cannot overwrite the conversation', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const conversations = sharedConversations(chatId => turns.holds.get(chatId)?.holder);
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  setConversationStores(store.directory, conversations.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await assert.rejects(access(path.join(store.directory, 'super-agent', 'chats', `${chat.id}.json`)), 'the conversation is not kept on the disk');

    setPilotTurnStore(store.directory, turns.replica('replica-b'));
    setConversationStores(store.directory, conversations.replica('replica-b'));
    const replicaB = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
    try {
      const listed = await replicaB.list();
      assert.deepEqual(listed.map(item => [item.id, item.state]), [[chat.id, 'running']], 'another replica sees the running turn');
      assert.equal((await replicaB.update(chat.id, { title: 'Runner game', pinned: true })).title, 'Runner game');

      pilot.emit(reply('1', 'Building the runner.'));
      await until(() => conversations.stored(chat.id).messages.some(message => message.text === 'Building the runner.'), 'the reply is saved');
      const saved = conversations.stored(chat.id);
      assert.equal(saved.title, 'Runner game', 'the turn keeps the rename saved meanwhile');
      assert.equal(saved.pinned, true);
      assert.equal(replicaA.active.get(chat.id)?.chat.title, 'Runner game');

      // Replica B has taken the turn over while replica A still runs it: A saves nothing more and lets the turn go.
      turns.holds.set(chat.id, { holder: 'replica-b', heartbeatAt: Date.now() });
      pilot.emit(reply('2', 'Words from a lost turn.'));
      await until(() => !replicaA.active.has(chat.id), 'replica A lets the turn go');
      assert.ok(!conversations.stored(chat.id).messages.some(message => message.text?.includes('lost turn')), 'replica A saved nothing after losing the turn');
      assert.equal(pilot.cancels, 0, 'the input keeps running on Pilot for replica B');
    } finally {
      await replicaB.close();
    }
  });
}));

test('cloud preferences: what one replica saves is what every replica reads next', () => fixture(async store => {
  const conversations = sharedConversations();
  setConversationStores(store.directory, conversations.replica('replica-a'));
  const replicaA = new SuperAgentConversations(store);
  setConversationStores(store.directory, conversations.replica('replica-b'));
  const replicaB = new SuperAgentConversations(store);
  try {
    assert.equal((await replicaA.getPreferences()).paidGenerationPolicy, undefined);
    await replicaB.updatePreferences({ paidGenerationPolicy: 'forbid' });
    assert.equal((await replicaA.getPreferences()).paidGenerationPolicy, 'forbid', 'no replica keeps an older copy');
    assert.equal(await readWorkspacePaidGenerationPolicy(store.directory, {}), 'forbid', 'media generation reads the same preferences');
    await replicaA.updatePreferences({ paidGenerationPolicy: 'auto' });
    assert.equal((await replicaB.getPreferences()).autoMultimodalGeneration, true);
    await assert.rejects(access(path.join(store.directory, 'super-agent', 'preferences.json')), 'nothing is kept on the disk');
  } finally {
    await replicaA.close();
    await replicaB.close();
  }
}));

test('cloud turn: what other replicas save during the turn stays, and the turn\'s own changes stay too', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const conversations = sharedConversations(chatId => turns.holds.get(chatId)?.holder);
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  setConversationStores(store.directory, conversations.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    const artifact = (id: string, title: string) =>
      ({ id, kind: 'web', title, url: `https://example.com/${id}`, createdAt: 1, updatedAt: 1 }) as SuperAgentChat['artifacts'][number];
    conversations.saveElsewhere(chat.id, stored => { stored.artifacts = [artifact('art-old', 'Old page')]; });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const input = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(input), 'Pilot holds the input');

    setPilotTurnStore(store.directory, turns.replica('replica-b'));
    setConversationStores(store.directory, conversations.replica('replica-b'));
    const replicaB = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
    try {
      // Requests handled by replica B: a pin, a rating, and an artifact presented in place of another.
      await replicaB.update(chat.id, { pinned: true });
      await replicaB.recordFeedback({ chatId: chat.id, turnId: 'turn-earlier', rating: 'positive' });
      conversations.saveElsewhere(chat.id, stored => {
        stored.artifacts = [artifact('art-new', 'New page')];
        stored.messages.push({ id: 'presentation:art-new', role: 'assistant', text: '', status: 'completed', createdAt: 2, artifactIds: ['art-new'] });
      });

      pilot.emit(reply('1', 'Building the runner.'));
      await until(() => conversations.stored(chat.id).messages.some(message => message.text === 'Building the runner.'), 'the reply is saved');
      const saved = conversations.stored(chat.id);
      assert.equal(saved.pinned, true, 'the pin stays');
      assert.equal(saved.turnFeedback?.['turn-earlier']?.rating, 'positive', 'the rating stays');
      assert.deepEqual(saved.artifacts.map(item => item.id), ['art-new'], 'the removed artifact stays removed and the new one stays');
      assert.ok(saved.messages.some(message => message.id === 'presentation:art-new'), 'the presentation message stays');
      assert.ok(replicaA.active.get(chat.id)!.chat.messages.some(message => message.id === 'presentation:art-new'), 'the turn sees it too');

      // Replica B keeps saving while the turn ends: the turn's final save still lands, with its title and B's unpin.
      conversations.beforeSave.push(
        () => conversations.saveElsewhere(chat.id, stored => { stored.pinned = false; }),
        () => conversations.saveElsewhere(chat.id, stored => { stored.updatedAt += 1; }),
      );
      pilot.finish(input, 'completed');
      assert.equal((await replicaA.waitForChat(chat.id)).state, 'idle');
      const ended = conversations.stored(chat.id);
      assert.equal(ended.state, 'idle', 'the final state is saved');
      assert.equal(ended.pinned, false);
      assert.notEqual(ended.title, 'New conversation', 'the title the turn generated is kept');
      assert.ok(ended.messages.some(message => message.text === 'Building the runner.'));
    } finally {
      await replicaB.close();
    }
  });
}));

test('cloud turn: saves queued while one merges keep what other replicas saved, in order, and the turn keeps its state', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const conversations = sharedConversations(chatId => turns.holds.get(chatId)?.holder);
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  setConversationStores(store.directory, conversations.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    const artifact = (id: string) =>
      ({ id, kind: 'web', title: id, url: `https://example.com/${id}`, createdAt: 1, updatedAt: 1 }) as SuperAgentChat['artifacts'][number];
    conversations.saveElsewhere(chat.id, stored => { stored.artifacts = [artifact('a1'), artifact('a2')]; });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const input = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(input), 'Pilot holds the input');
    const active = replicaA.active.get(chat.id)!;
    await active.writes;

    // Another replica adds artifacts between and after the turn's, pins the conversation, and, reading the turn
    // as interrupted, records it as failed; meanwhile the turn queues two saves.
    conversations.beforeSave.push(() => conversations.saveElsewhere(chat.id, stored => {
      stored.artifacts = [artifact('a1'), artifact('x'), artifact('a2'), artifact('y')];
      stored.pinned = true;
      stored.state = 'failed';
      stored.error = 'Agent session was interrupted. Send a message to continue.';
    }));
    await Promise.all([
      replicaA.update(chat.id, { addArtifact: artifact('a3') }),
      replicaA.update(chat.id, { activeArtifactId: 'a1' }),
    ]);
    await active.writes;
    const saved = conversations.stored(chat.id);
    assert.deepEqual(saved.artifacts.map(item => item.id), ['a1', 'x', 'a2', 'y', 'a3'], 'artifacts added elsewhere keep their places');
    assert.equal(saved.pinned, true, 'the later save keeps the pin');
    assert.equal(saved.state, 'running', 'the turn keeps its state');
    assert.equal(saved.error, undefined);
    assert.equal(active.chat.state, 'running');

    // A change made while the turn's final save runs is saved before the turn is let go.
    let renamed: Promise<SuperAgentChat> | undefined;
    conversations.beforeSave.push(() => { renamed = replicaA.update(chat.id, { title: 'Runner game' }); });
    pilot.finish(input, 'completed');
    assert.equal((await replicaA.waitForChat(chat.id)).state, 'idle');
    assert.ok(renamed, 'the change was made during the final save');
    assert.equal((await renamed).title, 'Runner game');
    assert.equal(conversations.stored(chat.id).title, 'Runner game');
    assert.equal(conversations.stored(chat.id).state, 'idle');
  });
}));

test('cloud turn: a change sent to a replica whose turn another replica took over is saved', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const conversations = sharedConversations(chatId => turns.holds.get(chatId)?.holder);
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  setConversationStores(store.directory, conversations.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await replicaA.active.get(chat.id)!.writes;

    turns.holds.set(chat.id, { holder: 'replica-b', heartbeatAt: Date.now() });
    const pinned = await replicaA.update(chat.id, { pinned: true });
    assert.equal(pinned.pinned, true);
    assert.equal(conversations.stored(chat.id).pinned, true, 'the pin is saved although replica A no longer runs the turn');
    await until(() => !replicaA.active.has(chat.id), 'replica A lets the turn go');
    assert.equal(conversations.stored(chat.id).state, 'running', 'the turn keeps running for replica B');
  });
}));

test('cloud turn: a turn whose conversation another replica deleted ends instead of running on', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const conversations = sharedConversations(chatId => turns.holds.get(chatId)?.holder);
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  setConversationStores(store.directory, conversations.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const replicaA = service();
    const chat = await replicaA.create({ engine: 'codex', permissionMode: 'on-request' });
    await replicaA.start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');

    setPilotTurnStore(store.directory, turns.replica('replica-b'));
    setConversationStores(store.directory, conversations.replica('replica-b'));
    const replicaB = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
    try {
      await replicaB.remove(chat.id);
      pilot.emit(reply('1', 'Building the runner.'));
      await until(() => !replicaA.active.has(chat.id), 'replica A ends the turn');
      assert.equal(pilot.cancels, 1, 'Pilot is asked to stop the input');
      assert.equal(conversations.chats.has(chat.id), false, 'the conversation is not saved back');
    } finally {
      await replicaB.close();
    }
  });
}));

test('cloud conversations: a change is applied again when another replica saves first, and one request ID creates one conversation', () => fixture(async store => {
  const conversations = sharedConversations();
  setConversationStores(store.directory, conversations.replica('replica-a'));
  const replicaA = new SuperAgentConversations(store);
  setConversationStores(store.directory, conversations.replica('replica-b'));
  const replicaB = new SuperAgentConversations(store);
  try {
    const [one, two] = await Promise.all([
      replicaA.create({ engine: 'codex', requestId: 'req-create-1' }),
      replicaB.create({ engine: 'codex', requestId: 'req-create-1' }),
    ]);
    assert.equal(one.id, two.id);
    assert.equal(conversations.chats.size, 1);

    for (const save of [
      () => replicaA.update(one.id, { title: 'Runner game' }),
      () => replicaA.recordFeedback({ chatId: one.id, turnId: 'turn-1', rating: 'negative', note: 'Too slow' }),
      () => replicaA.enqueueMessage(one.id, { requestId: 'req-queued-1', text: 'Then add a boss' }),
    ]) {
      conversations.beforeSave.push(() => conversations.saveElsewhere(one.id, stored => { stored.pinned = !stored.pinned; }));
      await save();
    }
    const saved = conversations.stored(one.id);
    assert.equal(saved.title, 'Runner game');
    assert.equal(saved.turnFeedback?.['turn-1']?.rating, 'negative');
    assert.deepEqual(saved.queuedMessages?.map(item => item.text), ['Then add a boss']);
    assert.equal(saved.pinned, true, 'each change another replica saved in between stays');
  } finally {
    await replicaA.close();
    await replicaB.close();
  }
}));

test('cloud preferences: when they cannot be read, an update fails instead of replacing them', () => fixture(async store => {
  const conversations = sharedConversations();
  setConversationStores(store.directory, conversations.replica('replica-a'));
  const service = new SuperAgentConversations(store);
  try {
    await service.updatePreferences({ paidGenerationPolicy: 'forbid', approvalTimeoutMs: 120_000 });
    conversations.state.failPreferenceReads = true;
    assert.equal((await service.getPreferences()).autoMultimodalGeneration, false, 'reading fails closed');
    await assert.rejects(service.updatePreferences({ cloudModel: 'p/m' }), /connection terminated/);
    assert.deepEqual(conversations.preferences(), { autoMultimodalGeneration: false, paidGenerationPolicy: 'forbid', approvalTimeoutMs: 120_000 });
  } finally {
    await service.close();
  }
}));

test('cloud turn: a conversation that cannot be read right now keeps its grant until it can be', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const first = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(first), 'Pilot holds the input');
    await restart();
    assert.equal(turns.holds.has(chat.id), false, 'shutting down lets the turn go');

    // The conversation's storage fails for a moment, long after the grant was saved.
    turns.grants.set(chat.id, { ...turns.grants.get(chat.id)!, savedAt: 0 });
    const unreadable = new SuperAgentConversations(store, { pilotStopConfirmMs: 60 });
    (unreadable as any).readChat = async () => { throw new Error('EIO: i/o error, read'); };
    try {
      await unreadable.resumeDetachedPilotTurns(() => runtime);
      assert.equal(unreadable.active.has(chat.id), false);
      assert.deepEqual({ discarded: grants.discarded, revoked: grants.revoked }, { discarded: [], revoked: 0 });
      assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1', 'the grant Pilot uses is kept');
    } finally {
      await unreadable.close();
    }

    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.adopted, ['grant-1'], 'once the conversation can be read the turn is picked up');
    pilot.emit(reply('1', 'The runner is ready.'));
    pilot.finish(first, 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
  });
}));

test('cloud turn: deleting a conversation whose turn no process follows revokes its kept grant', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await restart();

    await service().remove(chat.id, runtime.pilotAccess);
    assert.deepEqual(grants.discarded, ['grant-1']);
    assert.equal(await readGrantFile(store, chat.id), null);
  });
}));

test('cloud turn: deleting a conversation without Pilot access keeps its grant for the scan to revoke', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await restart();

    await service().remove(chat.id);
    assert.deepEqual(grants.discarded, []);
    assert.equal((await readGrantFile(store, chat.id))?.grant.id, 'grant-1', 'the grant stays until it can be revoked');
  });
}));

test('cloud turn: a kept grant this process cannot open is neither replaced nor revoked when the turn is picked up', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const replica = turns.replica('replica-a');
  let unreadable = false;
  setPilotTurnStore(store.directory, {
    ...replica,
    readGrant: async chatId => {
      if (unreadable) throw new Error('PILOT_GRANT_UNREADABLE');
      return replica.readGrant(chatId);
    },
  });
  await cloudService(store, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    await restart();

    unreadable = true;
    await service().resumePilot(chat.id, runtime);
    await service().resumeDetachedPilotTurns(() => runtime);
    assert.equal(service().active.has(chat.id), false);
    assert.deepEqual({ opened: grants.opened, discarded: grants.discarded, adopted: grants.adopted }, { opened: 1, discarded: [], adopted: [] });
    assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1', 'the grant stays for a process that can open it');
  });
}));

test('cloud turn: a replica whose disk does not have the conversation leaves its grant to the replica that does', () => fixture(async storeA => fixture(async storeB => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  setPilotTurnStore(storeA.directory, turns.replica('replica-a'));
  setPilotTurnStore(storeB.directory, turns.replica('replica-b'));
  await cloudService(storeA, pilot, async ({ service, restart, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    const first = pilotInputRequestId(chat.id, 'req-1');
    await until(() => pilot.inputs.has(first), 'Pilot holds the input');
    await restart();
    assert.equal(turns.holds.has(chat.id), false, 'shutting down lets the turn go');

    // Replica B keeps its conversations on its own disk, so it finds the grant but not the conversation.
    const replicaB = new SuperAgentConversations(storeB, { pilotStopConfirmMs: 60 });
    try {
      await replicaB.resumeDetachedPilotTurns(() => runtime);
      assert.equal(replicaB.active.has(chat.id), false);
      assert.deepEqual({ discarded: grants.discarded, revoked: grants.revoked }, { discarded: [], revoked: 0 });
      assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1', 'the grant Pilot uses is kept');
    } finally {
      await replicaB.close();
    }

    await service().resumeDetachedPilotTurns(() => runtime);
    assert.deepEqual(grants.adopted, ['grant-1'], 'the replica that has the conversation picks the turn up');
    pilot.emit(reply('1', 'The runner is ready.'));
    pilot.finish(first, 'completed');
    assert.equal((await service().waitForChat(chat.id)).state, 'idle');
  });
})));

test('cloud turn: a turn whose hold another process took before its grant was kept leaves that process\'s grant alone', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const replica = turns.replica('replica-a');
  const theirs: StoredPilotGrant = {
    requestId: 'og-turn:other:req-9',
    sessionKey: 'session-b',
    grant: { id: 'grant-b', token: `amr-grant-${'b'.repeat(43)}`, actor: 'actor', workspace: 'workspace', expires: '9999-01-01T00:00:00Z' },
    savedAt: Date.now(),
  };
  setPilotTurnStore(store.directory, {
    ...replica,
    // Another process takes the turn over and keeps its own grant just before this one keeps its grant.
    saveGrant: async (chatId, stored) => {
      turns.holds.set(chatId, { holder: 'replica-b', heartbeatAt: Date.now() });
      turns.grants.set(chatId, theirs);
      return replica.saveGrant(chatId, stored);
    },
  });
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await assert.rejects(service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime), /running in another window/);
    assert.equal(pilot.sent.length, 0, 'nothing is sent');
    assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-b', 'the grant the other process keeps stays');
    assert.deepEqual(grants.discarded, [], 'the other process\'s grant is not revoked');
    assert.deepEqual({ opened: grants.opened, revoked: grants.revoked }, { opened: 1, revoked: 1 }, 'this turn\'s own grant is revoked once');
  });
}));

test('cloud turn: a turn whose hold another process took while it was being prepared does not start', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const replica = turns.replica('replica-a');
  let holds = 0;
  setPilotTurnStore(store.directory, {
    ...replica,
    // The second hold confirms the first just before the turn starts; another process has it by then.
    hold: async chatId => {
      holds += 1;
      if (holds === 2) turns.holds.set(chatId, { holder: 'replica-b', heartbeatAt: Date.now() });
      return replica.hold(chatId);
    },
  });
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await assert.rejects(service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime), /running in another window/);
    assert.equal(pilot.sent.length, 0, 'nothing is sent');
    assert.equal(service().active.has(chat.id), false);
    assert.equal(grants.revoked, 0, 'the grant is left to the process that took the turn');
    assert.equal(turns.holds.get(chat.id)?.holder, 'replica-b', 'its hold is kept');
  });
}));

test('cloud turn: a send whose preparation outlasts the hold keeps it renewed and starts', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  setPilotTurnStore(store.directory, turns.replica('replica-a'));
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    let opening!: () => void;
    const opened = new Promise<void>(resolve => { opening = resolve; });
    let preparing = false;
    const slow = {
      ...runtime,
      pilotAccess: {
        ...runtime.pilotAccess,
        open: async () => {
          preparing = true;
          await opened;
          return runtime.pilotAccess.open();
        },
      },
    };
    const started = service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, slow);
    await until(() => preparing, 'the send is waiting for its grant');

    // The heartbeat renews the hold while the send is prepared, so the cleanup of stale grant-less holds leaves it.
    turns.holds.set(chat.id, { holder: 'replica-a', heartbeatAt: Date.now() - PILOT_TURN_HOLD_TTL_MS - 1 });
    await (service() as any).renewHolds();
    for (const [id, hold] of turns.holds) {
      if (!turns.grants.has(id) && Date.now() - hold.heartbeatAt > PILOT_TURN_HOLD_TTL_MS) turns.holds.delete(id);
    }
    assert.equal(turns.holds.get(chat.id)?.holder, 'replica-a', 'the hold survives the cleanup');

    opening();
    await started;
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    assert.equal(turns.grants.get(chat.id)?.grant.id, 'grant-1', 'the grant is kept');
  });
}));

test('cloud turn: a turn whose hold cannot be renewed is let go before the hold lapses', () => fixture(async store => {
  const pilot = new FakePilot();
  const turns = sharedTurns();
  const replica = turns.replica('replica-a');
  let failing = false;
  setPilotTurnStore(store.directory, {
    ...replica,
    hold: async chatId => {
      if (failing) throw new Error('database unreachable');
      return replica.hold(chatId);
    },
  });
  await cloudService(store, pilot, async ({ service, runtime, grants }) => {
    const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
    await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
    await until(() => pilot.inputs.has(pilotInputRequestId(chat.id, 'req-1')), 'Pilot holds the input');
    const active = service().active.get(chat.id)!;
    failing = true;
    await (service() as any).renewHold(chat.id, active);
    assert.ok(service().active.has(chat.id), 'one failed renewal keeps the turn');
    // Last confirmed so long ago that the hold lapses before the next heartbeat.
    (service() as any).holdRenewedAt.set(active, Date.now() - PILOT_TURN_HOLD_TTL_MS + 15_000);
    await (service() as any).renewHold(chat.id, active);
    assert.equal(service().active.has(chat.id), false, 'the turn is let go before its hold lapses');
    assert.deepEqual({ revoked: grants.revoked, cancels: pilot.cancels }, { revoked: 0, cancels: 0 });
  });
}));

test('cloud turn: the configured turn limit stops the turn and the conversation records that limit', () => fixture(async store => {
  const pilot = new FakePilot();
  setPilotTurnLimitMs(200);
  try {
    await cloudService(store, pilot, async ({ service, runtime }) => {
      const chat = await service().create({ engine: 'codex', permissionMode: 'on-request' });
      await service().start(chat.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
      const done = await service().waitForChat(chat.id);
      assert.equal(done.errorCode, 'TIMEOUT', done.error);
      assert.equal(done.turnLimitReached, true);
      assert.equal(done.turnLimitMs, 200);
      assert.equal(pilot.inputs.get(pilotInputRequestId(chat.id, 'req-1'))?.state, 'cancelled');
    });
  } finally {
    setPilotTurnLimitMs(undefined);
  }
}));

test('picking a turn up: the configured limit counts from the turn\'s original start', () => fixture(async store => {
  const pilot = new FakePilot();
  const limitMs = 60 * 60_000;
  setPilotTurnLimitMs(limitMs);
  try {
    await cloudService(store, pilot, async ({ service, restart, runtime }) => {
      const startedMinutesAgo = async (id: string, minutes: number) => {
        const file = await service().file(id);
        const saved = JSON.parse(await readFile(file, 'utf8')) as SuperAgentChat;
        saved.remote!.activeInput!.startedAt = Date.now() - minutes * 60_000;
        await writeFile(file, JSON.stringify(saved, null, 2));
      };

      // Past the former 30-minute limit but within the configured one: the picked-up turn keeps running.
      const within = await service().create({ engine: 'codex', permissionMode: 'on-request' });
      await service().start(within.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
      await until(() => pilot.inputs.has(pilotInputRequestId(within.id, 'req-1')), 'Pilot holds the input');
      await restart();
      await startedMinutesAgo(within.id, 31);
      await service().resumePilot(within.id, runtime);
      await until(() => service().active.has(within.id), 'the turn is picked up');
      await settle();
      assert.equal((await service().get(within.id)).state, 'running');
      pilot.finish(pilotInputRequestId(within.id, 'req-1'), 'completed');
      assert.equal((await service().waitForChat(within.id)).state, 'idle');

      // Past the configured limit: the picked-up turn is stopped at once.
      const past = await service().create({ engine: 'codex', permissionMode: 'on-request' });
      await service().start(past.id, { requestId: 'req-1', text: 'Make a runner' }, runtime);
      await until(() => pilot.inputs.has(pilotInputRequestId(past.id, 'req-1')), 'Pilot holds the input');
      await restart();
      await startedMinutesAgo(past.id, 61);
      await service().resumePilot(past.id, runtime);
      const stopped = await service().waitForChat(past.id);
      assert.equal(stopped.errorCode, 'TIMEOUT', stopped.error);
      assert.equal(stopped.turnLimitReached, true);
      assert.equal(stopped.turnLimitMs, limitMs);
    });
  } finally {
    setPilotTurnLimitMs(undefined);
  }
}));

test('standalone TapTap publishing mounts the owned Shelf game and preserves its pinned preview after the turn', () => fixture(async store => {
  const pilot = new FakePilot();
  await cloudService(store, pilot, async ({ service, runtime }) => {
    const id = 'space-game';
    const dir = path.join(store.directory, 'games', id);
    await mkdir(dir, { recursive: true });
    const key = '1'.repeat(64);
    const game = { id, title: 'Space Game', description: 'Fly home', source: 'mine', status: 'ready',
      shelfProjectId: 'owned-shelf', shelfRevision: '17', shelfRemixReceiptKey: key };
    await writeFile(path.join(dir, 'game.json'), JSON.stringify(game));
    await writeFile(path.join(dir, '..', `.remix-${key}.json`), JSON.stringify({
      fingerprint: key, gameId: id, shelfRequestId: 'create-space-game', result: { game },
    }));
    const url = '/motion-api/games/space-game/play/index.html?revision=17';
    const artifact = { id: 'preview-game', kind: 'game-project' as const, projectId: id, url, title: 'Space Game' };
    const chat = await service().create({ title: artifact.title, initialArtifact: artifact });
    const text = 'Publish Space Game to TapTap';
    await service().start(chat.id, { requestId: 'publish', text, hiddenInstructions: 'local-only-marker',
      attachments: [{ id, title: artifact.title, kind: 'game-project', publishTarget: 'taptap', versionId: '17' }],
    }, { ...runtime, origin: 'https://studio.example' });
    const requestId = pilotInputRequestId(chat.id, 'publish');
    await until(() => pilot.inputs.has(requestId), 'Pilot received the TapTap turn');
    assert.deepEqual((pilot.sessionConfig as { project: unknown }).project, { shelfProjectId: 'owned-shelf' });
    assert.match(pilot.texts[0], /"title": "Space Game"/);
    for (const resource of ['files', 'export', 'play/']) {
      assert.ok(pilot.texts[0].includes('https://studio.example/motion-api/games/space-game/' + resource + '?revision=17'));
    }
    assert.match(pilot.texts[0], /exact blocker.*Download H5 package.*Download store art.*Never claim upload success/s);
    assert.match(pilot.texts[0], /three distinct gameplay screenshots/);
    assert.match(pilot.texts[0], /user-provided recording of the selected revision.*15 seconds/);
    assert.doesNotMatch(pilot.texts[0], /local-only-marker/);
    pilot.emit(reply('1', 'The sandbox could not reach TapTap.'));
    pilot.finish(requestId, 'completed');
    const done = await service().waitForChat(chat.id);
    assert.equal(done.state, 'idle', done.error);
    assert.equal(done.remote?.session?.gameId, id);
    assert.equal(done.activeArtifactId, artifact.id);
    assert.deepEqual(done.artifacts.map(item => item.url), [url]);
    assert.deepEqual(done.messages.map(item => item.text), [text, 'The sandbox could not reach TapTap.']);
  });
}));

function publishTurn(target: SuperAgentResourceAttachment['publishTarget'], action: SuperAgentResourceAttachment['publishAction']) {
  const attachment: SuperAgentResourceAttachment = { id: 'space-game', title: 'Space Game', kind: 'game-project',
    versionId: '17', publishTarget: target, publishAction: action, publishChecks: ['Entry', 'browser-only-marker'] };
  const setup = turnSetup(chatRecord({ messages: [{ id: 'user-1', role: 'user', text: 'Help with this package', createdAt: 1, attachments: [attachment] }] }));
  setup.deps.sessions.ensureSession = async () => ({ sessionId: 's-1', fresh: true, game: { gameId: 'space-game', shelfProjectId: 'owned-shelf' } });
  setup.deps.readGame = async () => ({ title: 'Space Game', description: '', remixOf: null, genre: 'casual', style: 'pixel', setting: 'space', status: 'ready', updatedAt: '2026-12-07' });
  setup.deps.appOrigin = 'https://studio.example';
  setup.deps.readPublishRevision = async id => { assert.equal(id, 'owned-shelf'); return '17'; };
  const send = () => runPilotTurn({ chat: setup.chat, turnUserMessageId: 'user-1' }, { ...input, hiddenInstructions: 'browser-only-marker' }, setup.deps);
  return { ...setup, send, attachment };
}

for (const [target, guide, manual] of [
  ['crazygames', 'crazygames-publish', 'Developer Portal'], ['xiaohongshu', 'xiaohongshu-minitool-publish', 'Builder Hub'],
  ['openpaas', 'openpaas-runtime3-port', 'HelloPinK'], ['playgama', 'playgama-publish', 'Playgama QA Tool'],
] as const) {
  test(`Pilot receives server-owned ${target} repair guidance for the selected game and revision`, async () => {
    const { pilot, send } = publishTurn(target, 'fix');
    const pending = send();
    await until(() => pilot.inputs.has(sendId), 'Pilot received the repair');
    assert.ok(pilot.texts[0].includes(`references/${guide}.md`));
    assert.ok(pilot.texts[0].includes(manual));
    assert.match(pilot.texts[0], /space-game\/play\/\?revision=17/);
    assert.match(pilot.texts[0], /Studio flagged these checks: Entry/);
    assert.doesNotMatch(pilot.texts[0], /browser-only-marker|opendesign_file_write|opendesign_catalog/);
    pilot.finish(sendId, 'completed');
    assert.equal((await pending).state, 'idle');
  });
}

test('CrazyGames help can inspect a historical build while SDK edits require its current mount', async () => {
  for (const action of ['guide', 'sdk'] as const) {
    const { pilot, send, deps } = publishTurn('crazygames', action);
    if (action === 'guide') deps.readPublishRevision = async () => '18';
    const pending = send();
    await until(() => pilot.inputs.has(sendId), 'Pilot received the panel action');
    assert.ok(pilot.texts[0].includes(action === 'guide' ? 'Keep the game files as they are' : 'SDK.init()'));
    pilot.finish(sendId, 'completed');
    assert.equal((await pending).state, 'idle');
  }
});

test('a wrong game, stale revision or unsupported channel action never reaches Pilot', async () => {
  for (const invalid of ['game', 'revision', 'action', 'bound game'] as const) {
    const { attachment, pilot, send, deps, chat } = publishTurn('playgama', 'fix');
    if (invalid === 'game') attachment.id = 'other';
    if (invalid === 'revision') deps.readPublishRevision = async () => '18';
    if (invalid === 'action') attachment.publishAction = 'sdk';
    if (invalid === 'bound game') chat.remote = { session: { gameId: 'other' } as NonNullable<SuperAgentChat['remote']>['session'] };
    assert.equal((await send()).state, 'failed');
    assert.equal(pilot.texts.length, 0);
  }
});
