// End-to-end check of a cloud turn sent to Pilot (OPEND-5966): the conversation service receives the
// message, session management (OPEND-5965) creates the Pilot session, and the real Pilot SDK client sends
// the input to a local stand-in that speaks Pilot's HTTP protocol.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { gameProjectsFor } from '../game-projects.ts';
import { createCloudBridge } from '../gateway/cloud-bridge.ts';
import { createPilotClient, type PilotSendInputOptions } from '../gateway/cloud/pilot/client.ts';
import { AmrPilotAuthClient } from '../src/auth/amr-pilot-auth.ts';
import { SuperAgentConversations } from '../gateway/super-agent.ts';
import { PILOT_RUNTIME_ID } from '../shared/agent-runtimes.ts';
import type { SuperAgentChat } from '../shared/super-agent.ts';
import { applyChatPatch } from '../shared/super-agent-stream.ts';
import { fixture } from './fixtures.ts';

/** A Pilot authorization that hands every turn the same client and a grant that needs no AMR. */
const testPilotAccess = (client: unknown) => {
  const grant = { id: 'grant-test', token: `amr-grant-${'t'.repeat(43)}`, actor: 'actor', workspace: 'workspace', expires: '9999-01-01T00:00:00Z' };
  const lease = () => ({ client: client as any, grant, revoke: async () => {}, release: () => {} });
  return { sessionKey: 'session-test', open: async () => lease(), adopt: async () => lease(), discard: async () => {} };
};

type Received = { sessionId: string; requestId: string; text: string; recordOnDisk: any; mediaPolicy?: unknown };
type ProjectInput = { shelfProjectId: string; name: string; access: 'rw' | 'ro' };
type Mount = { name: string; shelfProjectId: string; path: string; writable: boolean };
type Created = { requestId: string; modelProvider: string; modelId: string; instructions: string; projects?: ProjectInput[] };

/** Where Pilot mounts a session's projects (OPEND-6526). */
function mountsOf(session: Created): Mount[] {
  return (session.projects ?? []).map(project => ({
    name: project.name,
    shelfProjectId: project.shelfProjectId,
    path: `${project.access === 'rw' ? '/workspace/projects' : '/workspace/refs'}/${project.name}/`,
    writable: project.access === 'rw',
  }));
}

/** What Pilot streams for an input before its final reply: draft frames, or settled events without a cursor. */
type TurnItem = { progress: { text: string; tools: unknown[] } } | Record<string, unknown>;

/** Pilot's HTTP protocol, reduced to the calls a send makes. */
function startPilot(readRecord: () => Promise<any>, isComplete = () => true,
  readMounts: (session: Created) => Mount[] | undefined = mountsOf,
  turnItems: (requestId: string) => TurnItem[] = () => []) {
  const requests: Array<{ path: string; method: string; authorization?: string }> = [];
  const sessions = new Map<string, Map<string, string>>();
  const created = new Map<string, Created & { sessionId: string }>();
  const received: Received[] = [];
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  /**
   * Every input's events in order, numbered with cursors: its turn items, then a final reply. A draft frame is
   * kept with the cursor it follows (`at`); a settled event with its own cursor minus one.
   */
  const timeline = (inputs: Map<string, string>) => {
    const frames: Array<{ at: number; event?: Record<string, unknown> & { cursor: string }; progress?: { text: string; tools: unknown[] } }> = [];
    const finals = new Map<string, string>();
    let cursor = 0;
    const settle = (event: Record<string, unknown>) => {
      frames.push({ at: cursor, event: { v: 1, cursor: String(cursor + 1), entryId: cursor + 1, ...event } });
      cursor += 1;
    };
    for (const requestId of inputs.keys()) {
      for (const item of turnItems(requestId)) {
        if ('progress' in item) frames.push({ at: cursor, progress: item.progress as { text: string; tools: unknown[] } });
        else settle(item);
      }
      settle({ type: 'assistant', text: `Pilot finished ${requestId}`, calls: [], usage: { input: 1, output: 1, total: 2, cost: 0 }, outcome: 'stop' });
      finals.set(requestId, String(cursor));
    }
    return { frames, finals };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://pilot.test');
    requests.push({ path: url.pathname, method: req.method ?? '', authorization: req.headers.authorization });
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return reply(res, 200, { models: [{ provider: 'vela', id: 'claude-haiku-5.5', label: 'Claude Haiku', default: true }] });
    }
    if (req.method === 'POST' && url.pathname === '/v1/sessions') {
      const body = await readBody(req) as Created;
      let session = created.get(body.requestId);
      if (!session) {
        session = { ...body, sessionId: `s-${created.size + 1}` };
        created.set(body.requestId, session);
        sessions.set(session.sessionId, new Map());
      }
      return reply(res, 200, { sessionId: session.sessionId });
    }
    const lookup = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && lookup) {
      const sessionId = decodeURIComponent(lookup[1]);
      const session = [...created.values()].find(entry => entry.sessionId === sessionId);
      if (!session || !sessions.has(sessionId)) return reply(res, 404, { error: { code: 'not_found' } });
      return reply(res, 200, { sessionId, state: 'idle', createdBy: null, reason: null, queuedInput: false, mounts: readMounts(session) });
    }
    const match = /^\/v1\/sessions\/([^/]+)\/(inputs|events|history)$/.exec(url.pathname);
    const inputs = match ? sessions.get(decodeURIComponent(match[1])) : undefined;
    if (!match || !inputs) return reply(res, 404, { error: { code: 'not_found' } });
    const sessionId = decodeURIComponent(match[1]);
    if (req.method === 'GET' && match[2] !== 'inputs') {
      const after = Number(url.searchParams.get('after'));
      const { frames } = timeline(inputs);
      const shown = frames.filter(frame => frame.at >= after);
      if (match[2] === 'history') return reply(res, 200, { items: shown.flatMap(frame => frame.event ? [frame.event] : []), next: null });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      for (const frame of shown) {
        if (frame.event) res.write(`id: ${frame.event.cursor}\nevent: settled\ndata: ${JSON.stringify(frame.event)}\n\n`);
        else res.write(`event: progress\ndata: ${JSON.stringify({ v: 1, offset: 0, ...frame.progress })}\n\n`);
      }
      return;
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.text !== 'string' || body.text.includes('\0')) return reply(res, 400, { error: { code: 'invalid_request' } });
      received.push({ sessionId, requestId: body.requestId, text: body.text, mediaPolicy: body.mediaPolicy, recordOnDisk: await readRecord() });
      if (!inputs.has(body.requestId)) inputs.set(body.requestId, body.text);
      return reply(res, 200, { commandId: `cmd-${body.requestId}` });
    }
    const requestId = url.searchParams.get('requestId') ?? '';
    if (!inputs.has(requestId)) return reply(res, 404, { error: { code: 'not_found' } });
    const completed = isComplete();
    const finalCursor = completed ? timeline(inputs).finals.get(requestId) ?? null : null;
    return reply(res, 200, { requestId, state: completed ? 'completed' : 'processing', finalCursor, reason: null });
  });
  return { server, sessions, created, received, requests };
}

test('cloud turn: the message reaches Pilot once, with the turn context, after the send ID is on disk', () => fixture(async store => {
  const saved = { ...process.env };
  let chatFile = '';
  const pilot = startPilot(async () => JSON.parse(await readFile(chatFile, 'utf8')));
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';

    const { game: { id: gameId } } = await gameProjectsFor(store.directory).create({ prompt: 'A space runner through an asteroid field', multiplayer: false });
    const service = new SuperAgentConversations(store);
    const runtime = { origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); } } as any;

    const chat = await service.create({ engine: 'codex', permissionMode: 'on-request' });
    chatFile = await service.file(chat.id);
    const input = {
      requestId: 'req-1',
      runtimeId: 'local',
      text: 'Make the ship faster',
      hiddenInstructions: 'Call openmotion_game_get before editing.',
      attachments: [{ id: gameId, kind: 'game-project' as const, title: 'Game' }],
    };
    await assert.rejects(service.start(chat.id, { ...input, runtimeId: 'bridge:user-machine' }, runtime), {
      code: 'RUNTIME_NOT_AVAILABLE',
    });
    assert.equal(pilot.created.size, 0);
    await service.start(chat.id, input, runtime);
    const done = await service.waitForChat(chat.id);

    assert.equal(done.runtimeId, PILOT_RUNTIME_ID);
    assert.equal(pilot.created.size, 1, 'one Pilot session for the conversation');
    assert.deepEqual([...pilot.created.values()][0].projects, undefined);
    assert.equal(done.threadId, 's-1');
    assert.equal(done.remote?.session?.gameId, gameId);
    assert.equal(done.state, 'idle', done.error);
    assert.equal(done.remote?.activeInput, undefined, 'cleared once Pilot finished the input');
    assert.equal(pilot.received.length, 1);
    const [sent] = pilot.received;
    assert.equal(sent.requestId, `og-turn:${chat.id}:req-1`);
    assert.equal(sent.sessionId, 's-1');
    assert.equal(sent.recordOnDisk.remote?.activeInput?.requestId, sent.requestId, 'the send ID was on disk before Pilot got the input');
    assert.ok(sent.text.startsWith('Make the ship faster\n\n<opendesign_turn_context>'));
    assert.match(sent.text, /<title>A space runner through an asteroid field<\/title>/);
    assert.doesNotMatch(sent.text, /openmotion_game_get|openmotion-task-instructions|Task project directory/);

    // The browser resending the same request does not reach Pilot again.
    await service.start(chat.id, input, runtime);
    await service.waitForChat(chat.id);
    assert.equal(pilot.received.length, 1);
    assert.equal(pilot.sessions.get('s-1')?.size, 1);

    // The next message goes to the same session, without the earlier-conversation summary.
    await service.start(chat.id, { requestId: 'req-2', text: 'Add a boss wave' }, runtime);
    const second = await service.waitForChat(chat.id);
    assert.equal(second.state, 'idle', second.error);
    assert.equal(pilot.created.size, 1);
    assert.deepEqual(pilot.received.map(item => [item.sessionId, item.requestId]), [
      ['s-1', `og-turn:${chat.id}:req-1`],
      ['s-1', `og-turn:${chat.id}:req-2`],
    ]);
    assert.ok(pilot.received[1].text.startsWith('Add a boss wave\n\n<opendesign_turn_context>'));
    assert.doesNotMatch(pilot.received[1].text, /opendesign_compacted_history|openmotion-compacted-history/);
    assert.deepEqual(second.remote?.cursor, { sessionId: 's-1', value: '2' });
    assert.deepEqual(second.messages.filter(item => item.role === 'assistant' && item.text.startsWith('Pilot finished ')).map(item => item.text),
      pilot.received.map(item => `Pilot finished ${item.requestId}`));
  } finally {
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('a Pilot tool card shows its arguments, its result and the artifact a JSON result presents (OPEND-6302)', () => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store);
  const presented = { artifact: { id: 'art-1', kind: 'web', title: 'Space Run', url: 'https://example.com/space-run' } };
  const pilot = startPilot(async () => ({}), () => true, mountsOf, () => [
    // Pilot shows the call in a draft before the model's reply with its arguments settles.
    { progress: { text: '', tools: [{ callId: 'c1', name: 'opendesign_present', status: 'running', text: 'Presenting the game' }] } },
    { type: 'assistant', text: '', calls: [{ id: 'c1', name: 'opendesign_present', arguments: { studio: 'game', projectId: 'p-1' } }],
      usage: { input: 1, output: 1, total: 2, cost: 0 }, outcome: 'toolUse' },
    { type: 'tool', text: JSON.stringify(presented), callId: 'c1', name: 'opendesign_present', outcome: 'ok' },
  ]);
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({});
    await service.start(chat.id, { requestId: 'req-present', text: 'Show me the game' }, runtime);
    const finished = await service.waitForChat(chat.id);
    assert.equal(finished.state, 'idle', finished.error);
    assert.equal(pilot.requests.filter(request => request.path.endsWith('/history')).length, 0, 'the card came from the stream');
    const card = finished.messages.find(message => message.id === 'tool:c1')?.toolEvent;
    assert.ok(card);
    assert.equal(card.status, 'completed');
    assert.equal(card.label, 'Presenting the game');
    assert.deepEqual(JSON.parse(card.inputPreview ?? ''), { studio: 'game', projectId: 'p-1' });
    assert.equal(card.artifactId, 'art-1');
    assert.deepEqual(JSON.parse(card.outputPreview ?? ''), presented);
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('pilot SDK compatibility preserves existing send options and the media policy on the wire', async t => {
  let wire: unknown;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    wire = JSON.parse(String(init.body));
    return Response.json({ commandId: 'fixture-command' });
  });
  const client = createPilotClient({}, { getTicket: async () => 'fixture-ticket' }, ['https://pilot.invalid'])!;
  const options: PilotSendInputOptions = {
    model: { provider: 'fixture-provider', id: 'fixture-model' },
    attachments: [{ kind: 'image', uri: 'fixture-image', mimeType: 'image/png' }],
    mcpToken: 'fixture-access',
    mcpRefreshToken: 'fixture-refresh',
    mcpTokenExpiresIn: 60,
    mediaPolicy: { version: 1, mode: 'ask' },
  };
  assert.deepEqual(await client.sendInput('fixture-session', 'Text', 'fixture-request', options).execute(), { commandId: 'fixture-command' });
  assert.deepEqual(wire, { ...options, text: 'Text', requestId: 'fixture-request' });
});

test('pilot SDK: a policy tightening fences transport retries before another HTTP attempt', async t => {
  const bodies: unknown[] = [];
  let allowed = true;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    allowed = false;
    return Response.json({ error: { code: 'unavailable' } }, { status: 503 });
  });
  const client = createPilotClient({}, {
    getTicket: async () => 'fixture-ticket', maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5,
  }, ['https://pilot.invalid'])!;
  const options: PilotSendInputOptions = {
    mediaPolicy: { version: 1, mode: 'auto' }, beforeSendAttempt: async () => allowed,
  };
  await assert.rejects(client.sendInput('fixture-session', 'Text', 'fixture-request', options).execute());
  assert.deepEqual(bodies, [{ mediaPolicy: options.mediaPolicy, text: 'Text', requestId: 'fixture-request' }]);
});

test('cloud paid media policy reaches the real SDK HTTP body and policy denials are persisted as blocked tools', () => fixture(async store => {
  const env = { ...process.env };
  let service = new SuperAgentConversations(store);
  let chatFile = '';
  const pilot = startPilot(async () => JSON.parse(await readFile(chatFile, 'utf8')), () => true, mountsOf, requestId => {
    const mode = requestId.split(':').at(-1);
    if (mode === 'auto' || mode === 'always-allow') return [];
    const code = mode === 'forbid' || mode === 'always-allow-forbid' || mode === 'workspace-forbid' || mode === 'option-forbid' ? 'paid_media_forbidden' : 'paid_media_approval_unavailable';
    return [{ type: 'tool', callId: 'media-' + mode, name: 'generate_media', outcome: 'failed',
      text: `[media_error:permission_denied] ${code}: Media generation denied.` }];
  });
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({ permissionMode: 'auto' });
    chatFile = await service.file(chat.id);
    for (const [requestId, policy, permissionMode, mode] of [
      ['forbid', 'forbid', 'auto', 'forbid'],
      ['ask', 'ask', 'auto', 'ask'],
      ['on-request', 'auto', 'on-request', 'ask'],
      ['auto', 'auto', 'auto', 'auto'],
      ['always-allow', 'ask', 'on-request', 'auto'],
      ['always-allow-forbid', 'forbid', 'auto', 'forbid'],
      ['workspace-forbid', 'auto', 'auto', 'forbid'],
    ] as const) {
      if (requestId === 'always-allow') {
        // Simulate a conversation in which the user previously selected Always allow.
        const recorded = JSON.parse(await readFile(chatFile, 'utf8'));
        recorded.generationAutoApproved = true;
        await writeFile(chatFile, JSON.stringify(recorded));
      }
      if (requestId === 'workspace-forbid') await service.updatePreferences({ paidGenerationPolicy: 'forbid' });
      await service.start(chat.id, { requestId, text: 'Create an icon.', paidGenerationPolicy: policy, permissionMode }, runtime);
      const finished = await service.waitForChat(chat.id);
      assert.equal(finished.state, 'idle', finished.error);
      const sent = pilot.received.at(-1)!;
      assert.deepEqual(sent.mediaPolicy, { version: 1, mode });
      assert.deepEqual(sent.recordOnDisk.remote.activeInput.mediaPolicy, sent.mediaPolicy);
      if (mode !== 'auto') {
        const tool = finished.messages.find(message => message.id === 'tool:media-' + requestId)?.toolEvent;
        assert.equal(tool?.status, 'blocked');
        assert.match(tool?.summary ?? '', /No paid media request was sent/);
        if (mode === 'ask') assert.match(tool?.summary ?? '', /Always allow/);
        assert.equal(tool?.fileOp, undefined);
      }
    }
    await service.updatePreferences({ paidGenerationPolicy: 'auto' });
    await service.close();
    service = new SuperAgentConversations(store, { paidGenerationPolicy: 'forbid' });
    const restricted = await service.create({ permissionMode: 'auto' });
    chatFile = await service.file(restricted.id);
    await service.start(restricted.id, { requestId: 'option-forbid', text: 'Create an icon.', paidGenerationPolicy: 'auto' }, runtime);
    const finished = await service.waitForChat(restricted.id);
    assert.equal(finished.state, 'idle', finished.error);
    assert.deepEqual(pilot.received.at(-1)!.mediaPolicy, { version: 1, mode: 'forbid' });
    assert.equal(finished.messages.find(message => message.id === 'tool:media-option-forbid')?.toolEvent?.status, 'blocked');
  } finally {
    await service.close();
    process.env = env;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

// The fake supplies Pilot's documented native media result at the fixed-price boundary.
// Link, not OpenGame, owns the actual admission decision and ledger.
for (const balance of [0, 50, 500]) {
  test(`cloud image task: Pilot media result for a fixture balance of ${balance} against a 100-credit price`, () => fixture(async store => {
    const saved = { ...process.env };
    const service = new SuperAgentConversations(store);
    const insufficient = balance < 100;
    const prompt = 'Generate one original geometric image.';
    const pilot = startPilot(async () => ({}), () => true, session => session.project, () => [
      { type: 'assistant', text: '', calls: [{ id: 'image-1', name: 'generate_media', arguments: { kind: 'image', model: 'gpt-image-2', prompt, filename: 'image.png' } }],
        usage: { input: 1, output: 1, total: 2, cost: 0 }, outcome: 'toolUse' },
      { type: 'tool', callId: 'image-1', name: 'generate_media', outcome: insufficient ? 'failed' : 'ok',
        text: insufficient
          ? '[media_error:insufficient_quota] Insufficient credits or balance for media generation.\nUser credits/balance are insufficient for media generation. Do not retry automatically; use procedural/code-drawn visuals or synthesized audio instead and inform the user.'
          : JSON.stringify({ path: 'assets/image.png', kind: 'image', model: 'gpt-image-2' }) },
    ]);
    await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
    try {
      process.env.APP_DEPLOYMENT_MODE = 'cloud';
      process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
      process.env.PILOT_TICKET = 'test-ticket';
      const runtime = {
        origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); },
        pilotAccess: testPilotAccess(createPilotClient()!),
      };
      const chat = await service.create({});
      await service.start(chat.id, { requestId: 'req-image', text: prompt }, runtime);
      await service.waitForChat(chat.id);
      const persisted = await service.get(chat.id);
      assert.equal(persisted.state, 'idle', persisted.error);
      assert.equal(persisted.remote?.activeInput, undefined);
      assert.equal(persisted.messages.find(message => message.role === 'user')?.text, prompt);
      const card = persisted.messages.find(message => message.id === 'tool:image-1')?.toolEvent;
      assert.ok(card);
      assert.equal(card.status, insufficient ? 'failed' : 'completed');
      assert.equal(card.actionCard?.kind, insufficient ? 'top_up' : undefined);
      assert.equal(pilot.received.length, 1);
    } finally {
      await service.close();
      process.env = saved;
      await new Promise<void>(resolve => pilot.server.close(() => resolve()));
    }
  }));
}

test('a Pilot turn on a migrated conversation ignores changes in its former local working directory', () => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store);
  const hostDir = path.join(store.directory, 'old-local-project');
  await mkdir(hostDir);
  const pilot = startPilot(async () => {
    await writeFile(path.join(hostDir, 'local-only.txt'), 'changed during turn');
  });
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'local';
    const chat = await service.create({ workingDir: hostDir });
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const client = createPilotClient()!;
    const runtime = {
      origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(client),
    };
    await service.start(chat.id, { requestId: 'req-migrated', text: 'Summarize the task' }, runtime);
    const finished = await service.waitForChat(chat.id);
    assert.equal(finished.state, 'idle', finished.error);
    assert.equal(pilot.received.length, 1);
    const userTurn = finished.messages.find(message => message.role === 'user');
    assert.ok(userTurn);
    assert.deepEqual(finished.turnChangedFiles?.[userTurn.id] ?? [], []);
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('a Shelf-backed turn sends input only after Pilot confirms the owned project on create, reuse and rebuild', t => fixture(async store => {
  const saved = { ...process.env };
  let readback: 'stored' | 'missing' | 'wrong' = 'missing';
  const pilot = startPilot(async () => null, () => true, session => {
    if (readback === 'missing') return undefined;
    const mounts = mountsOf(session);
    return readback === 'wrong' ? mounts.map(mount => ({ ...mount, shelfProjectId: 'another-project' })) : mounts;
  });
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const games = gameProjectsFor(store.directory);
    const { game: source } = await games.create({ prompt: 'Shelf runner', multiplayer: false });
    const snapshot = { ...source, source: 'template' as const, status: 'published' as const };
    t.mock.method(games, 'readRemixSource', async () => ({ game: snapshot, files: new Map([
      ['game.json', Buffer.from(JSON.stringify(snapshot))], ['index.html', Buffer.from('<canvas></canvas>')],
    ]) }));
    games.setShelfRemixWriter(async () => ({ projectId: 'owned-project', revision: 'seed' }));
    const { game } = await games.remix(source.id, {
      templatePublicationId: '00000000-0000-4000-8000-000000000001', requestId: 'remix-for-pilot',
    });
    const service = new SuperAgentConversations(store);
    const client = createPilotClient()!;
    const runtime = {
      origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(client),
    };
    const chat = await service.create({ engine: 'codex', permissionMode: 'on-request' });
    const turn = async (requestId: string, conversations = service, chatId = chat.id) => {
      const input = { requestId, text: 'Edit the game', attachments: [{
        kind: 'game-project' as const, id: game.id, title: 'Game', shelfProjectId: 'browser-project',
      }] };
      await conversations.start(chatId, input, runtime);
      return conversations.waitForChat(chatId);
    };

    for (const mode of ['missing', 'wrong'] as const) {
      readback = mode;
      const failed = await turn(mode);
      assert.equal(failed.state, 'failed');
      assert.match(failed.error ?? '', /could not confirm the projects mounted/);
      assert.equal(failed.threadId, undefined);
      assert.equal(failed.remote?.session?.pendingRequestId, undefined);
      assert.equal(pilot.received.length, 0);
    }
    readback = 'stored';
    const first = await turn('retry');
    assert.equal(first.state, 'idle', first.error);
    assert.equal(first.remote?.session?.shelfProjectId, 'owned-project');
    assert.equal(first.threadId, 's-3');
    assert.equal((await turn('edit')).threadId, first.threadId);
    readback = 'wrong';
    assert.equal((await turn('wrong-on-reuse')).state, 'failed');
    assert.equal(pilot.received.length, 2);
    readback = 'stored';
    assert.equal((await turn('restore')).threadId, 's-4');
    pilot.sessions.delete('s-4');
    const rebuilt = await turn('rebuild');
    assert.equal(rebuilt.state, 'idle', rebuilt.error);
    assert.equal(pilot.created.size, 5);
    for (const session of pilot.created.values()) assert.deepEqual(session.projects, [{ shelfProjectId: 'owned-project', name: game.id, access: 'rw' }]);
    assert.deepEqual(pilot.received.map(sent => sent.sessionId), ['s-3', 's-3', 's-4', 's-5']);
    const writes = pilot.requests.filter(call => call.method === 'POST' && call.path.endsWith('/inputs'));
    for (const write of writes) {
      const previous = pilot.requests[pilot.requests.indexOf(write) - 1];
      assert.deepEqual([previous.method, previous.path], ['GET', write.path.replace(/\/inputs$/, '')]);
    }

    const gameFile = path.join(games.root, game.id, 'game.json');
    const metadata = JSON.parse(await readFile(gameFile, 'utf8'));
    const sessionsBeforeTampering = pilot.requests.filter(call => call.path.startsWith('/v1/sessions')).length;
    await fixture(async otherStore => {
      const foreignGame = path.join(gameProjectsFor(otherStore.directory).root, game.id);
      await mkdir(foreignGame, { recursive: true });
      await writeFile(path.join(foreignGame, 'game.json'), JSON.stringify(metadata));
      const other = new SuperAgentConversations(otherStore);
      const otherChat = await other.create({ engine: 'codex', permissionMode: 'on-request' });
      const foreign = await turn('foreign-workspace', other, otherChat.id);
      assert.equal(foreign.state, 'failed');
      assert.match(foreign.error ?? '', /verify the Shelf project/);
    });
    await writeFile(gameFile, JSON.stringify({ ...metadata, shelfProjectId: 'forged-project' }));
    const tampered = await turn('tampered-metadata');
    assert.equal(tampered.state, 'failed');
    assert.match(tampered.error ?? '', /verify the Shelf project/);
    assert.equal(pilot.requests.filter(call => call.path.startsWith('/v1/sessions')).length, sessionsBeforeTampering);
  } finally {
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('cloud bridge uses a fresh AMR grant for models and each turn, then revokes on completion, stop and logout', () => fixture(async store => {
  const saved = { ...process.env };
  const serviceToken = 'dummy-service-token-'.repeat(2);
  const identity = { actor: 'amr-user', workspace: 'amr-workspace' };
  const workspaceId = '00000000-0000-4000-8000-00000000000a';
  const publicOrigin = 'http://app.example.test';
  const authorizations: Array<{ path: string; method?: string; body: unknown }> = [];
  let grants = 0;
  let complete = true;
  let signedIn = false;
  const ticket = (number: number) => `amr-grant-${String(number).padStart(43, '0')}`;
  const amrPilotAuth = new AmrPilotAuthClient({
    baseUrl: 'https://amr.example.test',
    serviceToken,
    fetch: async (url, init) => {
      assert.equal(new Headers(init?.headers).get('x-opengame-service-token'), serviceToken);
      const { pathname } = new URL(String(url));
      authorizations.push({ path: pathname, method: init?.method, body: JSON.parse(String(init?.body)) });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      grants += 1;
      return Response.json({
        ...identity, id: `grant-${grants}`, token: ticket(grants), expires: '9999-01-01T00:00:00Z',
      }, { status: 201 });
    },
  });
  const pilot = startPilot(async () => null, () => complete);
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
  process.env.PILOT_TICKET = 'dummy-fallback-must-not-be-used';
  const bridge = await createCloudBridge({ dataDir: store.directory, publicOrigin, amrPilotAuth });
  const app = createServer((req, res) => {
    const session = signedIn ? { key: 'test-session', readIdentity: async () => signedIn ? identity : null } : undefined;
    void bridge.handleRequest(req, res, { workspaceId, userId: '00000000-0000-4000-8000-000000000001' }, session).catch(error => {
      res.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (path: string, body?: object) => fetch(`${base}/cloud-api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      origin: publicOrigin,
      'content-type': 'application/json',
      'x-amr-actor': 'forged-actor',
      'x-amr-workspace': 'forged-workspace',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const expectOk = async (response: Response) => {
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const waitFor = async (predicate: () => Promise<boolean> | boolean) => {
    const deadline = Date.now() + 5_000;
    while (!await predicate()) {
      assert.ok(Date.now() < deadline, 'timed out waiting for the turn');
      await delay(20);
    }
  };
  try {
    // Signed-out request hitting the bridge directly degrades the read-only directory cleanly to offline
    // without minting a grant or sending PILOT_TICKET (guests on the HTTP API use the public route instead).
    const signedOutDir = await expectOk(await request('agent-runtimes'));
    assert.equal(signedOutDir.runtimes[0]?.status, 'offline');
    assert.equal(grants, 0);

    // Starting a turn without an AMR session still rejects with 401 and issues zero grants.
    const guestChat = await expectOk(await request('super-agent/chats', {}));
    assert.equal((await request(`super-agent/chats/${guestChat.conversation.id}/turn`, { requestId: 'guest-blocked', text: 'Make a game' })).status, 401);
    assert.equal(grants, 0);
    signedIn = true;

    // Signed-in directory read mints a scoped AMR grant so Pilot filters models by user entitlement.
    const signedInDir = await expectOk(await request('agent-runtimes'));
    assert.equal(signedInDir.runtimes[0]?.status, 'online');
    assert.equal(grants, 1);
    const createChat = async () => {
      const { conversation } = await expectOk(await request('super-agent/chats', {}));
      return `super-agent/chats/${conversation.id}`;
    };
    const path = await createChat();
    const turn = async (chat: string, requestId: string) =>
      expectOk(await request(`${chat}/turn`, { requestId, text: 'Make a game' }));

    await turn(path, 'finish');
    await waitFor(async () => (await expectOk(await request(path))).conversation.state === 'idle');
    await waitFor(() => authorizations.some(call => call.path.endsWith('/grant-2')));

    complete = false;
    await turn(path, 'stop');
    await waitFor(() => pilot.requests.some(call => call.method === 'GET' && call.authorization === `Bearer ${ticket(3)}`));
    assert.equal((await expectOk(await request(`${path}/stop`, {}))).conversation.state, 'cancelled');

    const logoutPath = await createChat();
    await turn(logoutPath, 'logout');
    await waitFor(() => pilot.requests.some(call => call.method === 'GET' && call.authorization === `Bearer ${ticket(4)}`));
    signedIn = false;
    await bridge.stopPilotSession('test-session');
    assert.equal((await expectOk(await request(logoutPath))).conversation.state, 'cancelled');

    const authorizationPath = '/api/internal/pilot/authorizations';
    assert.deepEqual(authorizations, [1, 2, 3, 4].flatMap(number => [
      { path: authorizationPath, method: 'POST', body: identity },
      { path: `${authorizationPath}/grant-${number}`, method: 'DELETE', body: { actor: identity.actor } },
    ]));
    const secondGrant = pilot.requests.filter(call => call.authorization === `Bearer ${ticket(2)}`).map(({ method, path }) => [method, path]);
    // Reading the turn's events (OPEND-6092) runs beside the input-state check, so it is compared separately.
    const isEventRead = ([, path]: string[]) => path.endsWith('/events') || path.endsWith('/history');
    assert.deepEqual(secondGrant.filter(call => !isEventRead(call)), [
      ['GET', '/v1/models'],
      ['POST', '/v1/sessions'],
      ['POST', '/v1/sessions/s-1/inputs'],
      ['GET', '/v1/sessions/s-1/inputs'],
    ]);
    assert.ok(secondGrant.some(([method, path]) => method === 'GET' && path === '/v1/sessions/s-1/events'), 'the turn reads its events with the same grant');
    assert.equal(pilot.requests[0].authorization, `Bearer ${ticket(1)}`);
    assert.ok(pilot.requests.every(call => call.authorization?.startsWith('Bearer amr-grant-')));
  } finally {
    await bridge.close();
    await new Promise<void>(resolve => app.close(() => resolve()));
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
    process.env = saved;
  }
}));

/** Subscribes to a SuperAgentConversations SSE stream in-memory and replays full + patched snapshots. */
async function observeChatStream(service: SuperAgentConversations, chatId: string, onChat: (chat: SuperAgentChat) => void): Promise<() => void> {
  let current: SuperAgentChat | undefined;
  const fakeRes = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    writeHead() {},
    end() {
      this.writableEnded = true;
      this.destroyed = true;
    },
    write(chunk: string) {
      for (const frame of String(chunk).split('\n\n')) {
        const event = /^event: (.+)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (!data) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (event === 'chat-patch') {
          const next = current && applyChatPatch(current, parsed as Parameters<typeof applyChatPatch>[1]);
          if (!next) continue;
          current = next;
        } else {
          current = parsed as SuperAgentChat;
        }
        onChat(current);
      }
      return true;
    },
  });
  await service.subscribe(chatId, fakeRes as unknown as ServerResponse);
  return () => {
    fakeRes.writableEnded = true;
    fakeRes.destroyed = true;
    fakeRes.emit('close');
  };
}

test('cloud turn: mediaPolicy reaches Pilot via compat client and PAID_GENERATION_FORBIDDEN yields no action card or stuck media job', () => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store, { paidGenerationPolicy: 'forbid' });
  const observedLiveJobs: unknown[][] = [];
  const pilot = startPilot(async () => ({}), () => true, mountsOf, () => [
    {
      type: 'assistant',
      text: '',
      calls: [{
        id: 'cap-forbid',
        name: 'opendesign_capability_run',
        arguments: { requestId: 'req-forbid-1', capabilityId: 'text-to-image', modality: 'image', filename: 'assets/hero.png', prompt: 'Hero' },
      }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'cap-forbid',
      name: 'opendesign_capability_run',
      outcome: 'failed',
      text: JSON.stringify({
        ok: false,
        category: 'policy',
        code: 'PAID_GENERATION_FORBIDDEN',
        error: 'Paid media generation is disabled for this turn.',
      }),
    },
  ]);
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173',
      phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({});
    const unsub = await observeChatStream(service, chat.id, snapshot => {
      if (snapshot.turnActivity?.liveMediaJobs) {
        observedLiveJobs.push(snapshot.turnActivity.liveMediaJobs);
      }
    });
    try {
      await service.start(chat.id, { requestId: 'req-forbid', text: 'Create a game without paid assets' }, runtime);
      const finished = await service.waitForChat(chat.id);
      assert.equal(finished.state, 'idle', finished.error);
      assert.deepEqual(pilot.received[0]?.mediaPolicy, { version: 1, mode: 'forbid' });
      const toolCard = finished.messages.find(m => m.id === 'tool:cap-forbid')?.toolEvent;
      assert.ok(toolCard);
      assert.equal(toolCard.status, 'failed');
      assert.equal(toolCard.actionCard, undefined, 'policy-forbidden generation must not trigger a top-up or setup card');
      const lastLive = observedLiveJobs.at(-1);
      if (lastLive) {
        assert.equal(lastLive.length, 0, 'policy-forbidden generation must clear its provisional live media job');
      }
    } finally {
      unsub();
    }
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('cloud turn: auto-opens GameBuildWait for bound draft game, streams live media cards, saves supporting assets, and maps insufficient_quota to top_up', () => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store);
  const { game: { id: gameId } } = await gameProjectsFor(store.directory).create({ prompt: 'Neon dungeon crawler', multiplayer: false });
  const observedStates: Array<{ buildPhase?: string; liveJobs: Array<{ id: string; state: string; modality: string }> }> = [];

  const pilot = startPilot(async () => ({}), () => true, mountsOf, () => [
    {
      type: 'assistant',
      text: '',
      calls: [{
        id: 'cap-img',
        name: 'opendesign_capability_run',
        arguments: { requestId: 'req-hero', capabilityId: 'text-to-image', modality: 'image', filename: 'assets/hero.png', prompt: 'Neon hero' },
      }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'cap-img',
      name: 'opendesign_capability_run',
      outcome: 'ok',
      text: JSON.stringify({
        ok: true,
        job: { id: 'job-hero', requestId: 'req-hero', state: 'queued', phase: 'queued', modality: 'image', title: 'Neon hero', targetFilename: 'assets/hero.png' },
      }),
    },
    {
      progress: {
        text: '',
        tools: [{
          callId: 'wait-1',
          name: 'opendesign_job_read',
          status: 'running',
          text: '{"kind":"media_job_progress"}',
          details: {
            kind: 'media_job_progress',
            jobs: [{ id: 'job-hero', requestId: 'req-hero', state: 'running', phase: 'generating', modality: 'image', title: 'Neon hero', targetFilename: 'assets/hero.png' }],
          },
        }],
      },
    },
    {
      type: 'assistant',
      text: '',
      calls: [{ id: 'wait-1', name: 'opendesign_job_read', arguments: { action: 'wait_all', jobIds: ['job-hero'] } }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'wait-1',
      name: 'opendesign_job_read',
      outcome: 'ok',
      text: JSON.stringify({
        ok: true,
        jobs: [{
          id: 'job-hero',
          requestId: 'req-hero',
          state: 'completed',
          phase: 'completed',
          modality: 'image',
          capabilityId: 'text-to-image',
          title: 'Neon hero',
          path: 'assets/hero.png',
          bytes: 2048,
          mimeType: 'image/png',
        }],
      }),
    },
    {
      type: 'assistant',
      text: '',
      calls: [{
        id: 'cap-sfx',
        name: 'opendesign_capability_run',
        arguments: { requestId: 'req-sfx', capabilityId: 'sound-effects', modality: 'audio', filename: 'assets/hit.wav', prompt: 'Laser hit' },
      }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'cap-sfx',
      name: 'opendesign_capability_run',
      outcome: 'failed',
      text: JSON.stringify({
        ok: false,
        category: 'insufficient_quota',
        code: 'insufficient_quota',
        error: 'Insufficient credits for audio generation.',
      }),
    },
  ]);

  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173',
      phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({ intent: 'game' });
    const unsub = await observeChatStream(service, chat.id, snapshot => {
      const gameArt = snapshot.artifacts.find(a => a.id === `game:${gameId}`);
      observedStates.push({
        buildPhase: gameArt?.buildPhase,
        liveJobs: (snapshot.turnActivity?.liveMediaJobs ?? []).map(j => ({ id: j.id, state: j.state, modality: j.modality })),
      });
    });
    try {
      await service.start(chat.id, {
        requestId: 'req-game-media',
        text: 'Build the neon dungeon crawler with sprites and sound effects',
        attachments: [{ id: gameId, kind: 'game-project', title: 'Neon dungeon crawler' }],
      }, runtime);
      const finished = await service.waitForChat(chat.id);
      assert.equal(finished.state, 'idle', finished.error);

      // Server-driven build wait stage opened automatically on bound draft game without set_status("building").
      assert.ok(observedStates.some(s => s.buildPhase === 'building'), 'build wait stage opened automatically for bound draft game');
      assert.equal(finished.activeArtifactId, `game:${gameId}`, 'supporting image asset must not steal focus from the game');

      // Live media job progressed queued -> running -> completed.
      assert.ok(observedStates.some(s => s.liveJobs.some(j => j.modality === 'image' && j.state === 'running')));
      assert.ok(observedStates.some(s => s.liveJobs.some(j => j.modality === 'image' && j.state === 'completed')));

      // Completed asset registered as a supporting artifact served from the game play route.
      const supporting = finished.artifacts.find(a => a.id === `pilot-asset:${gameId}:assets/hero.png`);
      assert.ok(supporting);
      assert.equal(supporting.kind, 'asset-image');
      assert.equal(supporting.url, `/motion-api/games/${gameId}/play/assets/hero.png`);

      // Kernel v2 insufficient_quota maps cleanly to agent_media_balance_low top_up action card.
      const sfxCard = finished.messages.find(m => m.id === 'tool:cap-sfx')?.toolEvent;
      assert.equal(sfxCard?.actionCard?.kind, 'top_up');
      assert.equal(sfxCard?.actionCard?.entry, 'agent_media_balance_low');
    } finally {
      unsub();
    }
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('cloud turn: remote opendesign_present presents non-game artifact directly into chat artifacts and activeArtifactId', () => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store);
  const presentedArtifact = {
    id: 'design:d-remote-1',
    kind: 'design-project',
    title: 'Launch Landing Page',
    projectId: 'd-remote-1',
    scenario: 'prototype',
    url: '/api/design/projects/d-remote-1/raw/index.html',
  };
  const pilot = startPilot(async () => ({}), () => true, mountsOf, () => [
    {
      type: 'assistant',
      text: '',
      calls: [{ id: 'c-pres', name: 'opendesign_present', arguments: { target: 'artifact', studio: 'design', projectId: 'd-remote-1' } }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'c-pres',
      name: 'opendesign_present',
      outcome: 'ok',
      text: JSON.stringify({ presented: true, target: 'artifact', studio: 'design', projectId: 'd-remote-1', artifact: presentedArtifact }),
    },
  ]);
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173',
      phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({});
    await service.start(chat.id, { requestId: 'req-remote-present', text: 'Show the design' }, runtime);
    const finished = await service.waitForChat(chat.id);
    assert.equal(finished.state, 'idle', finished.error);
    assert.equal(finished.activeArtifactId, 'design:d-remote-1');
    const stored = finished.artifacts.find(a => a.id === 'design:d-remote-1');
    assert.ok(stored);
    assert.equal(stored.title, 'Launch Landing Page');
    assert.ok(typeof stored.presentedAt === 'number');
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));

test('cloud turn: opendesign_present promotes a validated building Shelf-backed game and immediately transitions the right pane to playable_preview', t => fixture(async store => {
  const saved = { ...process.env };
  const service = new SuperAgentConversations(store);
  const games = gameProjectsFor(store.directory);
  const { game } = await games.create({ prompt: 'Orbital Blaster', multiplayer: false });
  // Attach a Shelf binding and place the game in building status with validated playable content.
  await games.status(game.id, 'building');
  t.mock.method(games, 'get', async (id: string) => {
    const base = await Object.getPrototypeOf(games).get.call(games, id);
    return id === game.id ? { ...base, shelfProjectId: 'shelf-orb-1', shelfRevision: 'rev-live-1' } : base;
  });
  t.mock.method(games, 'validate', async () => ({ passed: true, errors: [], warnings: [] } as any));
  t.mock.method(games, 'isUntouchedDraft', async () => false);
  const statusOrig = Object.getPrototypeOf(games).status;
  t.mock.method(games, 'status', async (id: string, nextStatus: any) => {
    const updated = await statusOrig.call(games, id, nextStatus);
    return id === game.id ? { ...updated, shelfProjectId: 'shelf-orb-1', shelfRevision: 'rev-live-1' } : updated;
  });

  const observedPhases: Array<{ id: string; buildPhase?: string }> = [];
  const pilot = startPilot(async () => ({}), () => true, mountsOf, () => [
    {
      type: 'assistant',
      text: '',
      calls: [{ id: 'c-present-game', name: 'opendesign_present', arguments: { target: 'artifact', studio: 'game', projectId: game.id } }],
      usage: { input: 1, output: 1, total: 2, cost: 0 },
      outcome: 'toolUse',
    },
    {
      type: 'tool',
      callId: 'c-present-game',
      name: 'opendesign_present',
      outcome: 'ok',
      text: JSON.stringify({
        presented: true,
        target: 'artifact',
        studio: 'game',
        projectId: game.id,
        artifact: { id: `game:${game.id}`, kind: 'game-project', title: 'Orbital Blaster', projectId: game.id, url: `/motion-api/games/${game.id}/play/index.html` },
      }),
    },
  ]);
  await new Promise<void>(resolve => pilot.server.listen(0, '127.0.0.1', resolve));
  try {
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${(pilot.server.address() as AddressInfo).port}`;
    process.env.PILOT_TICKET = 'test-ticket';
    const runtime = {
      origin: 'http://127.0.0.1:4173',
      phase1: () => { throw new Error('not used'); },
      pilotAccess: testPilotAccess(createPilotClient()!),
    };
    const chat = await service.create({ intent: 'game' });
    const unsub = await observeChatStream(service, chat.id, snapshot => {
      for (const art of snapshot.artifacts) {
        if (art.kind === 'game-project' && art.projectId === game.id) {
          observedPhases.push({ id: art.id, buildPhase: art.buildPhase });
        }
      }
    });
    try {
      await service.start(chat.id, {
        requestId: 'req-promote-present',
        text: 'Finish and present Orbital Blaster',
        attachments: [{ id: game.id, kind: 'game-project', title: 'Orbital Blaster' }],
      }, runtime);
      const finished = await service.waitForChat(chat.id);
      assert.equal(finished.state, 'idle', finished.error);

      // Right pane started in building wait, then transitioned to playable_preview on opendesign_present promotion.
      assert.ok(observedPhases.some(p => p.id === `game:${game.id}` && p.buildPhase === 'building'), 'initial building wait stage opened');
      assert.ok(observedPhases.some(p => p.id === `game:${game.id}` && p.buildPhase === 'playable_preview'), 'opendesign_present promotion transitioned right pane to playable_preview');
      const finalCard = finished.artifacts.find(a => a.kind === 'game-project' && a.projectId === game.id);
      assert.equal(finalCard?.id, `game:${game.id}@rev-live-1`, 'turn end replaces unversioned preview with single pinned revision card');
      assert.equal(finalCard?.buildPhase, 'ready');
    } finally {
      unsub();
    }
  } finally {
    await service.close();
    process.env = saved;
    await new Promise<void>(resolve => pilot.server.close(() => resolve()));
  }
}));
