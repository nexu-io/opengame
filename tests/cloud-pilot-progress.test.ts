// A Pilot turn's progress and delivery (OPEND-6092): Pilot's stream becomes conversation run events, a
// completed turn shows every event up to the input's final cursor, and the game is delivered only when its
// Shelf files changed and the game page exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SettledEvent, StreamUpdate } from '@powerformer-internal/pilot-sdk';
import type { AgentRunEvent } from '../shared/agent-runtimes.ts';
import { createPilotEventTranslator } from '../gateway/cloud/pilot/events.ts';
import { followPilotTurn, type PilotInputClient } from '../gateway/cloud/pilot/run.ts';
import { checkPilotDelivery, shelfFilesDigest } from '../gateway/cloud/pilot/delivery.ts';
import { SHELF_ATTACHMENTS_DIR } from '../gateway/cloud/shelf/client.ts';

const usage = { input: 10, output: 5, total: 15, cost: 0 };
const settled = (cursor: string, event: Record<string, unknown>): SettledEvent => ({ v: 1, cursor, ...event } as SettledEvent);
const assistant = (cursor: string, text: string, calls: { id: string; name: string; arguments: Record<string, unknown> }[] = []) =>
  settled(cursor, { type: 'assistant', entryId: Number(cursor), text, calls, usage, outcome: 'stop' });
const toolResult = (cursor: string, callId: string, outcome: 'ok' | 'failed') =>
  settled(cursor, { type: 'tool', entryId: Number(cursor), text: `edited ${callId}`, callId, name: 'edit_file', outcome });

test('pilot progress: drafts stream into one message, tools get cards, settled events finish them', async () => {
  const events: AgentRunEvent[] = [];
  const translator = createPilotEventTranslator(event => { events.push(event); }, 'turn-1');
  const updates: StreamUpdate[] = [
    { kind: 'draft', text: '', tools: [], reset: true },
    { kind: 'draft', text: 'Buil', tools: [], reset: false },
    { kind: 'draft', text: 'Building', tools: [{ callId: 'c1', name: 'edit_file', status: 'running', text: 'Editing index.html' }], reset: false },
    { kind: 'settled', event: assistant('1', 'Building the game.', [{ id: 'c1', name: 'edit_file', arguments: { path: 'index.html' } }]) },
    { kind: 'settled', event: toolResult('2', 'c1', 'ok') },
    { kind: 'settled', event: toolResult('2', 'c1', 'ok') },
    { kind: 'draft', text: 'Done', tools: [], reset: false },
    { kind: 'settled', event: assistant('3', 'Done. Try it.') },
  ];
  for (const update of updates) await translator.apply(update);
  assert.deepEqual(events.map(event => event.type), [
    'message.delta', 'message.delta', 'tool.started', 'message.complete', 'usage.update',
    'tool.finished', 'message.delta', 'message.complete', 'usage.update',
  ]);
  const deltas = events.filter(event => event.type === 'message.delta') as Extract<AgentRunEvent, { type: 'message.delta' }>[];
  assert.deepEqual(deltas.slice(0, 2).map(event => [event.messageId, event.delta]), [['pilot:turn-1:0', 'Buil'], ['pilot:turn-1:0', 'ding']]);
  const completes = events.filter(event => event.type === 'message.complete') as Extract<AgentRunEvent, { type: 'message.complete' }>[];
  assert.deepEqual(completes.map(event => [event.messageId, event.text]), [['pilot:turn-1:0', 'Building the game.'], ['pilot:turn-1:1', 'Done. Try it.']]);
  assert.deepEqual(events.find(event => event.type === 'tool.started'), { type: 'tool.started', callId: 'c1', tool: 'edit_file', title: 'Editing index.html' });
  assert.deepEqual(events.find(event => event.type === 'tool.finished'), { type: 'tool.finished', callId: 'c1', tool: 'edit_file', ok: true, summary: 'edited c1' });
  assert.deepEqual(events.at(-1), { type: 'usage.update', usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } });
});

type FakeOptions = {
  stream: StreamUpdate[];
  /** The first subscription throws after streaming this many updates, as the SDK does when it gives up. */
  breakAfter?: number;
  history: SettledEvent[];
  finalCursor: string;
  /** How long the input takes to reach its final state. */
  finishMs?: number;
};

function fakeClient(options: FakeOptions) {
  const calls: string[] = [];
  const client = {
    sendInput() { throw new Error('The input has already been sent'); },
    getInput() { throw new Error('waitForInput supplies the final input state'); },
    async *events(_sessionId: string, { after, signal }: { after?: string | null; signal?: AbortSignal } = {}) {
      calls.push(`events after=${after ?? 'start'}`);
      const first = calls.filter(call => call.startsWith('events')).length === 1;
      // Pilot continues after the cursor; a new subscription starts with an empty reset draft.
      const updates = after
        ? [{ kind: 'draft', text: '', tools: [], reset: true } as StreamUpdate,
          ...options.stream.filter(update => update.kind === 'draft' || Number(update.event.cursor) > Number(after))]
        : options.stream;
      let index = 0;
      for (const update of updates) {
        if (first && options.breakAfter !== undefined && index === options.breakAfter) throw Object.assign(new Error('disconnected'), { code: 'stream_disconnected' });
        index += 1;
        yield update;
      }
      // Pilot keeps the stream open; wait until the reader lets go.
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
    },
    async readHistory(_sessionId: string, { after }: { after?: string | null } = {}) {
      calls.push(`history after=${after ?? 'start'}`);
      const start = after ? options.history.findIndex(item => item.cursor === after) + 1 : 0;
      return { items: options.history.slice(start), next: null };
    },
    async waitForInput(_sessionId: string, requestId: string) {
      calls.push('wait');
      if (options.finishMs) await new Promise(resolve => setTimeout(resolve, options.finishMs));
      return { requestId, state: 'completed' as const, finalCursor: options.finalCursor, reason: null };
    },
  } satisfies PilotInputClient;
  return { client, calls };
}

const history = [assistant('1', 'Building the game.'), toolResult('2', 'c1', 'ok'), assistant('3', 'Done.')];

test('pilot progress: a completed turn shows the stream up to the final cursor', async () => {
  const shown: AgentRunEvent[] = [];
  const { client, calls } = fakeClient({ stream: history.map(event => ({ kind: 'settled', event })), history, finalCursor: '3' });
  const result = await followPilotTurn({
    client, sessionId: 's-1', requestId: 'og-turn:c:r', after: null, onEvent: event => { shown.push(event); },
    signal: new AbortController().signal, settleMs: 1000, log: () => {},
  });
  assert.equal(result.cursor, '3');
  assert.equal(result.final.state, 'completed');
  assert.deepEqual(calls.filter(call => call.startsWith('history')), [], 'nothing to fill in');
  assert.equal(shown.filter(event => event.type === 'message.complete').length, 2);
});

test('pilot progress: reports events before the first reply text or tool (OPEND-6244)', async () => {
  const milestones: string[] = [];
  const stream: StreamUpdate[] = [
    { kind: 'draft', text: '', tools: [], reset: true },
    { kind: 'draft', text: 'Buil', tools: [], reset: false },
    ...history.map(event => ({ kind: 'settled', event }) as StreamUpdate),
  ];
  const { client } = fakeClient({ stream, history, finalCursor: '3' });
  await followPilotTurn({
    client, sessionId: 's-1', requestId: 'og-turn:c:r', after: null, onEvent: () => {},
    onMilestone: milestone => { milestones.push(milestone); },
    signal: new AbortController().signal, settleMs: 1000, log: () => {},
  });
  const firstContent = milestones.indexOf('first_content');
  assert.equal(milestones[0], 'first_event', 'the empty draft is the first event');
  assert.ok(firstContent > 1, 'the empty draft is not content; the first text is');
  assert.ok(milestones.slice(1, firstContent).every(milestone => milestone === 'first_event'));
});

test('pilot progress: when the stream breaks, the rest is read from history without repeating events', async () => {
  const shown: AgentRunEvent[] = [];
  const { client, calls } = fakeClient({ stream: history.map(event => ({ kind: 'settled', event })), breakAfter: 1, history, finalCursor: '3' });
  const result = await followPilotTurn({
    client, sessionId: 's-1', requestId: 'og-turn:c:r', after: null, onEvent: event => { shown.push(event); },
    signal: new AbortController().signal, settleMs: 50, log: () => {},
  });
  assert.equal(result.cursor, '3');
  assert.ok(calls.includes('history after=1'), calls.join(', '));
  const completes = shown.filter(event => event.type === 'message.complete') as Extract<AgentRunEvent, { type: 'message.complete' }>[];
  assert.deepEqual(completes.map(event => event.text), ['Building the game.', 'Done.']);
  assert.equal(shown.filter(event => event.type === 'tool.finished').length, 1);
});

test('pilot progress: when the SDK gives up reconnecting, the turn subscribes again and keeps showing progress', async () => {
  const shown: AgentRunEvent[] = [];
  const logs: string[] = [];
  const { client, calls } = fakeClient({
    stream: history.map(event => ({ kind: 'settled', event })), breakAfter: 1, history, finalCursor: '3', finishMs: 150,
  });
  const result = await followPilotTurn({
    client, sessionId: 's-1', requestId: 'og-turn:c:r', after: null, onEvent: event => { shown.push(event); },
    signal: new AbortController().signal, settleMs: 1000, resubscribeMs: 10, log: message => { logs.push(message); },
  });
  assert.equal(result.cursor, '3');
  assert.ok(calls.includes('events after=1'), calls.join(', '));
  assert.deepEqual(calls.filter(call => call.startsWith('history')), [], 'the new subscription shows the rest before the turn ends');
  const completes = shown.filter(event => event.type === 'message.complete') as Extract<AgentRunEvent, { type: 'message.complete' }>[];
  assert.deepEqual(completes.map(event => event.text), ['Building the game.', 'Done.']);
  assert.equal(shown.filter(event => event.type === 'tool.finished').length, 1);
  assert.equal(logs.length, 1);
});

test('pilot progress: a reset in the middle of a reply replaces the shown text instead of repeating it', async () => {
  const events: AgentRunEvent[] = [];
  const translator = createPilotEventTranslator(event => { events.push(event); }, 'turn-1');
  // After reconnecting, Pilot sends an empty reset draft and then the reply's full text again.
  for (const update of [
    { kind: 'draft', text: 'Building', tools: [], reset: false },
    { kind: 'draft', text: '', tools: [], reset: true },
    { kind: 'draft', text: 'Building the game', tools: [], reset: false },
    { kind: 'draft', text: 'Building the game now', tools: [], reset: false },
  ] as StreamUpdate[]) await translator.apply(update);
  let shown = '';
  for (const event of events) {
    if (event.type === 'message.delta') shown += event.delta;
    if (event.type === 'message.complete') shown = event.text;
  }
  assert.equal(shown, 'Building the game now');
  assert.deepEqual(events.map(event => event.type), ['message.delta', 'message.complete', 'message.delta']);

  // A reset that already carries text replaces the reply as well, also when a resumed turn continues it.
  const resumed: AgentRunEvent[] = [];
  const picked = createPilotEventTranslator(event => { resumed.push(event); }, 'turn-2', { replies: 0, draft: 'Build' });
  await picked.apply({ kind: 'draft', text: 'Building', tools: [], reset: true });
  assert.deepEqual(resumed, [{ type: 'message.complete', messageId: 'pilot:turn-2:0', text: 'Building' }]);
});

test('pilot progress: without a known start the turn completes without reading events', async () => {
  const { client, calls } = fakeClient({ stream: [], history, finalCursor: '3' });
  const result = await followPilotTurn({
    client, sessionId: 's-1', requestId: 'og-turn:c:r', after: undefined, onEvent: () => {},
    signal: new AbortController().signal, settleMs: 50, log: () => {},
  });
  assert.equal(result.final.state, 'completed');
  assert.equal(result.cursor, null);
  assert.deepEqual(calls, ['wait']);
});

function fakeGames(project?: { projectId: string; filesDigest?: string }) {
  const recorded: { gameId: string; digest: string; playable: boolean }[] = [];
  return {
    recorded,
    games: {
      async shelfProject() { return project; },
      async recordShelfDelivery(gameId: string, digest: string, playable: boolean) {
        recorded.push({ gameId, digest, playable });
        return { title: 'Space Run' };
      },
    },
  };
}

const shelfWith = (paths: string[], fail = false) => ({
  async list() {
    if (fail) throw new Error('Shelf is unavailable');
    return { revision: 'r', entries: paths.map(path => ({ kind: 'file' as const, path, size: 10, etag: `e-${path}` })) };
  },
});

test('pilot delivery: changed files with the game page deliver; the same files again do not', async () => {
  const files = ['assets/ship.png', 'index.html'];
  const digest = shelfFilesDigest(files.map(path => ({ path, size: 10, etag: `e-${path}` })));
  const first = fakeGames({ projectId: 'p-1' });
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: first.games, shelf: shelfWith(files) }), 'delivered');
  assert.deepEqual(first.recorded, [{ gameId: 'g', digest, playable: true }]);

  const again = fakeGames({ projectId: 'p-1', filesDigest: digest });
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: again.games, shelf: shelfWith(files) }), 'unchanged');
  assert.deepEqual(again.recorded, []);

  // Attachments copied into the project before the turn are not game changes.
  const attached = fakeGames({ projectId: 'p-1', filesDigest: digest });
  const withAttachment = [`${SHELF_ATTACHMENTS_DIR}/u-1/hero.png`, ...files];
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: attached.games, shelf: shelfWith(withAttachment) }), 'unchanged');
});

test('pilot delivery: a missing game page, an unreadable list and a game outside Shelf are not delivered', async () => {
  const noEntry = fakeGames({ projectId: 'p-1' });
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: noEntry.games, shelf: shelfWith(['src/main.js']) }), 'no-entry');
  assert.equal(noEntry.recorded[0]?.playable, false);

  const unreadable = fakeGames({ projectId: 'p-1' });
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: unreadable.games, shelf: shelfWith([], true) }), 'unreadable');
  assert.deepEqual(unreadable.recorded, [], 'the next turn compares again');

  assert.equal(await checkPilotDelivery({ gameId: 'g', games: fakeGames().games, shelf: shelfWith(['index.html']) }), 'not-in-shelf');
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: fakeGames({ projectId: 'p-1' }).games, shelf: null }), 'unreadable');

  const unverified = fakeGames();
  unverified.games.shelfProject = async () => { throw Object.assign(new Error('Invalid workspace Shelf binding'), { status: 409 }); };
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: unverified.games, shelf: shelfWith(['index.html']) }), 'unreadable');
  assert.deepEqual(unverified.recorded, []);
});

test('pilot delivery: changed game media is handed to the library; unchanged files and library failures are not', async () => {
  const files = ['assets/ship.png', 'assets/theme.mp3', 'index.html', 'src/main.js'];
  const indexed: unknown[] = [];
  const indexLibrary = async (input: unknown) => { indexed.push(input); };
  assert.equal(await checkPilotDelivery({ gameId: 'g', games: fakeGames({ projectId: 'p-1' }).games, shelf: shelfWith(files), indexLibrary }), 'delivered');
  assert.deepEqual(indexed, [{
    projectId: 'p-1',
    revision: 'r',
    files: [
      { path: 'assets/ship.png', size: 10, etag: 'e-assets/ship.png' },
      { path: 'assets/theme.mp3', size: 10, etag: 'e-assets/theme.mp3' },
    ],
    source: 'game',
    game: { id: 'g', title: 'Space Run' },
  }]);

  const digest = shelfFilesDigest(files.map(path => ({ path, size: 10, etag: `e-${path}` })));
  await checkPilotDelivery({ gameId: 'g', games: fakeGames({ projectId: 'p-1', filesDigest: digest }).games, shelf: shelfWith(files), indexLibrary });
  assert.equal(indexed.length, 1, 'unchanged files are not indexed again');

  const logged: string[] = [];
  const result = await checkPilotDelivery({
    gameId: 'g', games: fakeGames({ projectId: 'p-1' }).games, shelf: shelfWith(files),
    indexLibrary: async () => { throw new Error('library down'); },
    log: message => { logged.push(message); },
  });
  assert.equal(result, 'delivered');
  assert.ok(logged.some(message => /library/.test(message)));
});
