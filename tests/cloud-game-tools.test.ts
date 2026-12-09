// Cloud game tools (OPEND-6188): the Pilot turn check behind the per-turn MCP token, and game tools that run
// against exactly the Shelf revision Pilot committed before the call, only on the games the conversation mounts
// (OPEND-6489).
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { GameError, gameProjectsFor } from '../game-projects.ts';
import { designProjectsFor } from '../design-projects.ts';
import { createCloudGameTools, type CloudGameToolCall, type CloudGameTools } from '../gateway/cloud/game-tools.ts';
import { checkPilotDelivery } from '../gateway/cloud/pilot/delivery.ts';
import { PilotSessionError, type PilotProjectMount } from '../gateway/cloud/pilot/sessions.ts';
import type { ChatProjectRecord, ChatProjectStores } from '../src/contracts/agent-chat-projects.ts';
import { loadShelfSdk, setGameShelfForTesting, type ShelfClient } from '../gateway/cloud/shelf/client.ts';
import { setLibraryAccess, type LibraryIndexInput } from '../gateway/cloud/shelf/library-index.ts';
import { superAgentConversations } from '../gateway/super-agent.ts';
import { cloudDataDir, type CloudDataOwner } from '../shared/cloud-data-dir.ts';
import { WorkspaceStore } from '../workspace.ts';
import { issuePilotTurnTokens } from '../src/auth/pilot-turn-grants.ts';
import { InMemoryAuthStore } from '../src/auth/store.ts';
import { parseConfig } from '../src/infra/config.ts';
import { createMcpHttpRoutes, InMemoryMcpSessionStore, McpToolDispatcher } from '../src/mcp/index.ts';

const OWNER: CloudDataOwner = { workspaceId: '00000000-0000-4000-8000-00000000000a', userId: '00000000-0000-4000-8000-000000000001' };
const LOCAL_OWNER: CloudDataOwner = { workspaceId: '00000000-0000-4000-8000-00000000000b', userId: '00000000-0000-4000-8000-000000000002' };
const WAIT_MS = 25;
const CHAT_ID = '00000000-0000-4000-8000-0000000000c1';
const WRITE_TOOLS = new Set(['set_status', 'update_meta', 'publish', 'capture_cover']);

/** Conversation project records kept in memory, keyed by owner and conversation. */
function memoryChatProjects() {
  const records = new Map<string, ChatProjectRecord[]>();
  const stores: ChatProjectStores = {
    forOwner: owner => {
      const key = (chatId: string) => `${owner.workspaceId}/${owner.userId}/${chatId}`;
      return {
        list: async chatId => [...(records.get(key(chatId)) ?? [])],
        add: async (chatId, project) => {
          const list = records.get(key(chatId)) ?? [];
          const existing = list.find(item => item.studio === project.studio && item.projectId === project.projectId);
          if (existing) return existing;
          const record = { ...project, addedAt: Date.now() };
          records.set(key(chatId), [...list, record]);
          return record;
        },
      };
    },
  };
  return stores;
}

/** A game tool call for one game, with the single-project revision header. */
function gameCall(gameId: string, name: string, args: Record<string, unknown>, revision: string): CloudGameToolCall {
  return { gameId, name, args, write: WRITE_TOOLS.has(name.replace(/^openmotion_game_/, '')), revisions: { single: revision } };
}

/** A Shelf stand-in with numbered revisions; reads and listings at a revision see exactly that revision. */
function fakeShelf() {
  const { ShelfError } = loadShelfSdk();
  const projects = new Map<string, Array<Map<string, Buffer>>>();
  const revisionWaits: Array<{ atLeast?: string; waitMs?: number }> = [];
  let commits = 0;
  const revisionsOf = (projectId: string) => {
    const revisions = projects.get(projectId);
    if (!revisions) throw new ShelfError('not_found', 'project not found', { status: 404 });
    return revisions;
  };
  const at = (projectId: string, revision?: string) => {
    const revisions = revisionsOf(projectId);
    const index = revision === undefined ? revisions.length - 1 : Number(/^r(\d+)$/.exec(revision)?.[1] ?? NaN) - 1;
    const files = revisions[index];
    if (!files) throw new ShelfError('not_found', 'revision not found', { status: 404 });
    return { revision: `r${index + 1}`, files };
  };
  const client = {
    async createProject(input: { requestId: string; files?: Array<{ path: string; body: Uint8Array | string }> }) {
      const projectId = `p-${projects.size + 1}`;
      projects.set(projectId, [new Map((input.files ?? []).map(file => [file.path, Buffer.from(file.body)]))]);
      return { projectId, revision: 'r1' };
    },
    async getRevision(input: { projectId: string; atLeast?: string; waitMs?: number }) {
      revisionWaits.push({ atLeast: input.atLeast, waitMs: input.waitMs });
      // Like Shelf after the wait: the latest revision, which may still be older than the one asked for.
      return { revision: at(input.projectId).revision };
    },
    async list(input: { projectId: string; revision?: string; prefix?: string }) {
      const { revision, files } = at(input.projectId, input.revision);
      const entries = [...files].filter(([name]) => !input.prefix || name.startsWith(input.prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, body]) => ({ kind: 'file' as const, path: name, size: body.length, etag: `${revision}:${name}` }));
      return { revision, entries };
    },
    async read(input: { projectId: string; path: string; revision?: string }) {
      const { revision, files } = at(input.projectId, input.revision);
      const body = files.get(input.path);
      if (!body) throw new ShelfError('not_found', 'file not found', { status: 404 });
      return { status: 'ok' as const, body: new Uint8Array(body), revision, etag: `${revision}:${input.path}` };
    },
    async stat(input: { projectId: string; path: string; revision?: string }) {
      const { revision, files } = at(input.projectId, input.revision);
      const body = files.get(input.path);
      return body ? { path: input.path, size: body.length, etag: `${revision}:${input.path}` } : null;
    },
  } as unknown as ShelfClient;
  /** What the Agent's sandbox does through Pilot: a new revision with these files. */
  const commit = (projectId: string, files: Record<string, string | Buffer>) => {
    const revisions = revisionsOf(projectId);
    revisions.push(new Map(Object.entries(files).map(([name, body]) => [name, Buffer.from(body)])));
    commits += 1;
    return `r${revisions.length}`;
  };
  return { client, commit, revisionWaits, commits: () => commits };
}

/** A canvas game whose square moves right while `d` is held. */
const playableHtml = `<!doctype html><html><body style="margin:0;background:#0f172a">
<canvas id="game" width="1280" height="720" style="width:1280px;height:720px"></canvas>
<script src="./main.js"></script></body></html>`;
const playableMain = `const g = document.getElementById('game').getContext('2d');
let x = 200, held = false;
addEventListener('keydown', e => { if (e.key === 'd') held = true; });
addEventListener('keyup', e => { if (e.key === 'd') held = false; });
function frame() {
  if (held) x += 8;
  g.fillStyle = '#0f172a'; g.fillRect(0, 0, 1280, 720);
  g.fillStyle = '#38bdf8'; g.fillRect(x, 220, 240, 240);
  g.fillStyle = '#facc15'; g.fillRect(60, 60, 120, 60);
  requestAnimationFrame(frame);
}
frame();
`;
const brokenHtml = '<!doctype html><html><body><canvas id="game"></canvas><script src="./missing.js"></script></body></html>';

/** The start of a PNG file: enough for the cover size check, which reads only the IHDR dimensions. */
function pngHeader(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** A complete PNG filled with one color, like a screenshot taken before the game paints. */
function solidPng(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    let crc = ~0;
    for (const byte of Buffer.concat([head.subarray(4), data])) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(~crc >>> 0, 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3); // filter 0, black pixels
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const status = (expected: number, code?: string) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.equal((error as GameError).status, expected, (error as Error).message);
  if (code) assert.equal((error as GameError).code, code);
  return true;
};

describe('cloud game tools', () => {
  let dataDir: string;
  let snapshotDir: string;
  let shelf: ReturnType<typeof fakeShelf>;
  let stores: Map<string, WorkspaceStore>;
  let tools: CloudGameTools;
  let gameId: string;
  let projectId: string;
  let r2: string;
  let r3: string;

  const storeFor = async (owner: CloudDataOwner) => {
    const key = `${owner.workspaceId}/${owner.userId}`;
    let store = stores.get(key);
    if (!store) {
      store = new WorkspaceStore(cloudDataDir(dataDir, owner));
      stores.set(key, store);
    }
    await mkdir(store.directory, { recursive: true });
    return store;
  };
  let projects: ChatProjectStores;
  const claims = (overrides: Partial<{ chatId: string; turnId: string }> = {}) => ({
    ...OWNER, chatId: CHAT_ID, turnId: 'og-turn:x:1', ...overrides,
  });
  const call = (name: string, args: Record<string, unknown>, revision: string) => gameCall(gameId, name, args, revision);

  let kernelCall: (name: string, args: Record<string, unknown>, revision: string) => Promise<any>;

  before(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'cloud-game-tools-'));
    snapshotDir = path.join(dataDir, 'snapshots');
    await mkdir(snapshotDir);
    // No process-wide Shelf client: only the cloud owner's games are bound to the fake one.
    setGameShelfForTesting(null);
    shelf = fakeShelf();
    stores = new Map();
    const store = await storeFor(OWNER);
    const games = gameProjectsFor(store.directory);
    games.setShelfClient(shelf.client, dataDir);
    const created = await games.create({ prompt: 'A square that slides right', multiplayer: false } as never);
    gameId = created.game.id;
    projectId = (await games.getShelfBinding(gameId))!;
    assert.equal(projectId, 'p-1');
    r2 = shelf.commit(projectId, { 'index.html': playableHtml, 'main.js': playableMain, 'notes.md': 'revision two' });
    r3 = shelf.commit(projectId, { 'index.html': brokenHtml, 'notes.md': 'revision three' });
    projects = memoryChatProjects();
    await projects.forOwner(OWNER).add(CHAT_ID, { studio: 'game', projectId: gameId, shelfProjectId: projectId, access: 'rw' });
    tools = createCloudGameTools({ storeFor, shelf: shelf.client, projects, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir });

    const chat = await superAgentConversations(store).create({ title: 'Hosted Kernel game' });
    const file = await superAgentConversations(store).file(chat.id);
    const turnId = 'og-turn:' + chat.id + ':1';
    await projects.forOwner(OWNER).add(chat.id, { studio: 'game', projectId: gameId, shelfProjectId: projectId, access: 'rw' });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...saved, state: 'running', remote: {
      session: { gameId, seq: 1, instructionsVersion: 1 },
      activeInput: { requestId: turnId, sessionId: 'p1', startedAt: Date.now() },
    } }));
    const authStore = new InMemoryAuthStore();
    authStore.seedWorkspace(OWNER);
    const secret = 'g'.repeat(32);
    const config = parseConfig({
      NODE_ENV: 'test', WORKER_ROLE: 'api', APP_PUBLIC_ORIGIN: 'https://game.example.test',
      AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://idp.example.test', OIDC_CLIENT_ID: 'game',
      SESSION_SECRET: secret, MODEL_GATEWAY_MODE: 'mock', DATABASE_URL: 'postgres://localhost/test',
      REDIS_URL: 'redis://localhost',
    });
    const { accessToken } = await issuePilotTurnTokens(authStore, secret, claims({ chatId: chat.id, turnId }));
    const app = createMcpHttpRoutes({ config, dispatcher: new McpToolDispatcher(config, { pilotGames: tools }),
      sessionStore: new InMemoryMcpSessionStore(), auth: { config, store: authStore, isPilotTurnActive: tools.isPilotTurnActive },
    });
    kernelCall = async (name, args, revision) => {
      const response = await app.request('https://game.example.test/mcp', {
        method: 'POST',
        headers: { Host: 'game.example.test', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + accessToken, 'X-Shelf-Revision': revision },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { studio: 'game', projectId: gameId, ...args },
        } }),
      });
      assert.equal(response.status, 200);
      const { result } = await response.json();
      assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
      return result.structuredContent;
    };
  });

  after(async () => {
    setGameShelfForTesting(undefined);
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('a token works only while its turn runs on that chat', async () => {
    const store = await storeFor(OWNER);
    const conversations = superAgentConversations(store);
    const chat = await conversations.create({ title: 'Cloud game' });
    const file = await conversations.file(chat.id);
    const write = async (remote: unknown, state = 'running') => {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...saved, state, remote }));
    };
    const session = { seq: 1, gameId, modelProvider: 'test', modelId: 'test', instructionsVersion: 1 };
    const turnId = `og-turn:${chat.id}:turn-1`;
    await write({ session, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now() } });
    const before = await readFile(file, 'utf8');

    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), true);
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId: `og-turn:${chat.id}:turn-0` })), false, 'an earlier turn');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: '00000000-0000-4000-8000-0000000000c2', turnId })), false, 'another chat');
    assert.equal(await tools.isPilotTurnActive({ ...claims({ chatId: chat.id, turnId }), workspaceId: 'not-a-uuid' }), false);
    assert.equal(await readFile(file, 'utf8'), before, 'the check never writes the conversation');

    await write({ session, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now(), stopRequested: true } });
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false, 'a turn being stopped');
    await write({ session }, 'idle');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false, 'an ended turn');
    await write({ session, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now() } }, 'failed');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false, 'an ended turn whose input stays recorded');


    // The session's game does not matter: the conversation's project table decides what the turn may touch.
    const { gameId: _gameId, ...gameless } = session;
    await write({ session: gameless, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now() } });
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), true, 'a turn without a session game');
  });

  test('stops only the running turn the token names, once its person lost write access (OPEND-6489)', async () => {
    const store = await storeFor(OWNER);
    const conversations = superAgentConversations(store);
    const chat = await conversations.create({ title: 'Cloud game' });
    const file = await conversations.file(chat.id);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    const session = { seq: 1, gameId, modelProvider: 'test', modelId: 'test', instructionsVersion: 1 };
    const turnId = `og-turn:${chat.id}:turn-1`;
    await writeFile(file, JSON.stringify({ ...saved, state: 'running', engine: 'pilot', threadId: 's-1',
      remote: { session, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now() } } }));

    await tools.stopPilotTurn(claims({ chatId: chat.id, turnId: `og-turn:${chat.id}:turn-0` }), 'Access lost');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), true, 'another turn is left running');
    await tools.stopPilotTurn(claims({ chatId: '00000000-0000-4000-8000-0000000000c3', turnId }), 'Access lost');

    await tools.stopPilotTurn(claims({ chatId: chat.id, turnId }), 'Access lost');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false);
    const stopped = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(stopped.remote.activeInput.stopRequested, true);
    assert.equal(stopped.state, 'cancelled');
  });

  test('a revision Shelf does not show after the wait is a retryable 503', async () => {
    const waits = shelf.revisionWaits.length;
    await assert.rejects(tools.callGameTool(claims(), call('openmotion_game_get', { id: gameId }, 'r9')),
      status(503, 'shelf_revision_unavailable'));
    assert.deepEqual(shelf.revisionWaits.slice(waits), [{ atLeast: 'r9', waitMs: WAIT_MS }]);
    await assert.rejects(tools.callGameTool(claims(), call('openmotion_game_validate', { id: gameId }, 'r9')),
      status(503, 'shelf_revision_unavailable'));
    await assert.rejects(tools.callGameTool(claims(), { ...call('openmotion_game_get', { id: gameId }, r2), revisions: {} }),
      status(400, 'shelf_revision_required'));
    await assert.rejects(tools.callGameTool(claims(), call('openmotion_game_get', { id: gameId }, 'bad revision!')),
      status(400, 'invalid_revision'));
  });

  test('get returns the requested revision, not a later one', async () => {
    const got = await kernelCall('opendesign_project_read', { action: 'get' }, r2);
    assert.equal(got.id, gameId);
    assert.equal(got.revision, r2);
    assert.deepEqual(got.files.map((file: { path: string }) => file.path), ['index.html', 'main.js', 'notes.md']);
    const later = await tools.callGameTool(claims(), call('openmotion_game_get', { id: gameId }, r3)) as any;
    assert.deepEqual(later.files.map((file: { path: string }) => file.path), ['index.html', 'notes.md']);
  });

  test('validate runs on a snapshot of the revision, which is removed afterwards', async () => {
    const good = await kernelCall('opendesign_verify', { verifier: 'validate' }, r2);
    assert.equal(good.id, gameId);
    assert.equal(good.revision, r2);
    assert.deepEqual(good.diagnostics, []);
    assert.equal(good.passed, true);
    const bad = await tools.callGameTool(claims(), call('openmotion_game_validate', { id: gameId }, r3)) as any;
    assert.equal(bad.passed, false);
    assert.ok(bad.diagnostics.some((item: { message: string }) => /missing\.js/.test(item.message)), JSON.stringify(bad.diagnostics));
    assert.deepEqual(await readdir(snapshotDir), []);
  });

  test('set_status, update_meta and publish change the real game; publish validates the given revision', async () => {
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    const commits = shelf.commits();
    const ready = await tools.callGameTool(claims(), call('openmotion_game_set_status', { id: gameId, status: 'ready' }, r3)) as any;
    assert.equal(ready.status, 'ready');
    const meta = await tools.callGameTool(claims(), call('openmotion_game_update_meta', { id: gameId, description: 'Slide the square' }, r3)) as any;
    assert.equal(meta.description, 'Slide the square');
    const ads = { placements: [{ id: 'revive', kind: 'rewarded', label: 'Continue' }] };
    await kernelCall('opendesign_project_write', { action: 'update_meta', params: { ads } }, r3);
    assert.deepEqual((await games.get(gameId)).ads, ads);
    await kernelCall('opendesign_project_write', { action: 'update_meta', params: { ads: null } }, r3);
    assert.equal((await games.get(gameId)).ads, undefined);

    await assert.rejects(tools.callGameTool(claims(), call('openmotion_game_publish', { id: gameId }, r3)),
      status(409, 'GAME_VALIDATION_FAILED'));
    assert.equal((await games.get(gameId)).status, 'ready');
    const published = await tools.callGameTool(claims(), call('openmotion_game_publish', { id: gameId }, r2)) as any;
    assert.equal(published.game.status, 'published');
    assert.equal(published.revision, r2);
    assert.equal((await games.get(gameId)).status, 'published');
    assert.equal(shelf.commits(), commits, 'tools never write Shelf');
    assert.deepEqual(await readdir(snapshotDir), []);
  });

  test('unknown and retired tools, games kept on disk and other owners are refused', async () => {
    for (const name of ['openmotion_game_write_files', 'openmotion_game_read_file', 'openmotion_game_simulate', 'openmotion_game_playtest']) {
      await assert.rejects(tools.callGameTool(claims(), call(name, { id: gameId, path: 'index.html' }, r2)),
        status(404, 'unknown_tool'));
    }
    await assert.rejects(tools.callGameTool({ ...claims(), userId: 'nobody' }, call('openmotion_game_get', {}, r2)),
      status(400, 'INVALID_WORKSPACE'));
    const local = gameProjectsFor((await storeFor(LOCAL_OWNER)).directory);
    const { game } = await local.create({ prompt: 'A game kept on disk', multiplayer: false } as never);
    await projects.forOwner(LOCAL_OWNER).add('c', { studio: 'game', projectId: game.id, access: 'rw' });
    await assert.rejects(tools.callGameTool({ ...LOCAL_OWNER, chatId: 'c', turnId: 't' }, gameCall(game.id, 'openmotion_game_validate', {}, r2)),
      status(409, 'game_not_on_shelf'));
  });

  test('acts only on games the conversation mounts, and writes only the writable ones (OPEND-6489)', async () => {
    await assert.rejects(tools.callGameTool(claims(), gameCall('not-mounted', 'openmotion_game_get', {}, r2)),
      status(403, 'project_not_mounted'));
    await assert.rejects(tools.callGameTool(claims({ chatId: 'chat-without-projects' }), call('openmotion_game_get', {}, r2)),
      status(403, 'project_not_mounted'));
    const refChat = 'chat-with-reference';
    await projects.forOwner(OWNER).add(refChat, { studio: 'game', projectId: gameId, shelfProjectId: projectId, access: 'ro' });
    const read = await tools.callGameTool(claims({ chatId: refChat }), call('openmotion_game_get', {}, r2)) as any;
    assert.equal(read.revision, r2);
    for (const name of ['openmotion_game_set_status', 'openmotion_game_update_meta', 'openmotion_game_publish', 'openmotion_game_capture_cover']) {
      await assert.rejects(tools.callGameTool(claims({ chatId: refChat }), call(name, { status: 'ready' }, r2)),
        status(403, 'project_read_only'), name);
    }
    const noTable = createCloudGameTools({ storeFor, shelf: shelf.client, projects: undefined, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir });
    await assert.rejects(noTable.callGameTool(claims(), call('openmotion_game_get', {}, r2)), status(503, 'projects_unavailable'));
  });

  test("each game reads its own Shelf project's revision from X-Shelf-Revisions", async () => {
    const byProject = { [projectId]: r2, 'p-other': r3 };
    const got = await tools.callGameTool(claims(), { ...call('openmotion_game_get', {}, r3), revisions: { byProject, single: r3 } }) as any;
    assert.equal(got.revision, r2, 'the per-project revision wins over the single one');
    await assert.rejects(
      tools.callGameTool(claims(), { ...call('openmotion_game_get', {}, r2), revisions: { byProject: { 'p-other': r3 } } }),
      status(400, 'shelf_revision_required'),
    );
    // With a per-project map, a game missing from it never borrows the single revision, which may be another project's.
    await assert.rejects(
      tools.callGameTool(claims(), { ...call('openmotion_game_get', {}, r2), revisions: { byProject: { 'p-other': r3 }, single: r2 } }),
      status(400, 'shelf_revision_required'),
    );
  });

  test('create makes a game, records it for the conversation as writable and returns where it is mounted', async () => {
    const mounts: Array<{ chatId: string; turnId: string; projectId: string; shelfProjectId?: string; access: string }> = [];
    let failMount = true;
    const creator = createCloudGameTools({
      storeFor, shelf: shelf.client, projects, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir,
      mountProject: async (_owner, turn, project): Promise<PilotProjectMount> => {
        mounts.push({ chatId: turn.chatId, turnId: turn.turnId, ...project });
        if (failMount) throw new PilotSessionError('pilot_unavailable', 'Pilot is restarting.');
        return { name: project.projectId, shelfProjectId: project.shelfProjectId!, path: `/workspace/projects/${project.projectId}/`, access: 'rw', writable: true };
      },
    });
    const chatId = 'chat-that-creates';
    const create = { action: 'create' as const, requestId: 'req-create', fields: { prompt: 'Pop balloons for points', title: 'Balloon Pop' } };

    // The mount fails: the game and its record stay, and repeating the call mounts the same game.
    await assert.rejects(creator.createGame(claims({ chatId }), create), status(503, 'pilot_unavailable'));
    const [recorded] = await projects.forOwner(OWNER).list(chatId);
    assert.equal(recorded?.access, 'rw');
    failMount = false;
    const created = await creator.createGame(claims({ chatId }), create);
    assert.equal(created.projectId, recorded.projectId);
    assert.equal(created.title, 'Balloon Pop');
    assert.deepEqual(created.mount, { path: `/workspace/projects/${created.projectId}/`, writable: true });
    assert.equal((await projects.forOwner(OWNER).list(chatId)).length, 1);
    assert.deepEqual(mounts.map(mount => [mount.chatId, mount.projectId, mount.access]), [[chatId, created.projectId, 'rw'], [chatId, created.projectId, 'rw']]);
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    assert.equal(mounts[1].shelfProjectId, await games.getShelfBinding(created.projectId));

    // The same request ID in another conversation makes another game.
    const elsewhere = await creator.createGame(claims({ chatId: 'another-chat' }), create);
    assert.notEqual(elsewhere.projectId, created.projectId);

    // The new game is the conversation's own: its tools may write it.
    const ready = await creator.callGameTool(claims({ chatId }), gameCall(created.projectId, 'openmotion_game_set_status', { status: 'ready' }, 'r1')) as any;
    assert.equal(ready.status, 'ready');
  });

  test('duplicate copies a game the conversation has mounted, even read-only, into a writable game', async () => {
    const creator = createCloudGameTools({
      storeFor, shelf: shelf.client, projects, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir,
      mountProject: async (_owner, _turn, project) =>
        ({ name: project.projectId, shelfProjectId: project.shelfProjectId!, path: `/workspace/projects/${project.projectId}/`, access: 'rw', writable: true }),
    });
    const chatId = 'chat-that-copies';
    const duplicate = { action: 'duplicate' as const, requestId: 'req-copy', sourceGameId: gameId };
    await assert.rejects(creator.createGame(claims({ chatId }), duplicate), status(403, 'project_not_mounted'));
    await projects.forOwner(OWNER).add(chatId, { studio: 'game', projectId: gameId, shelfProjectId: projectId, access: 'ro' });
    const copy = await creator.createGame(claims({ chatId }), duplicate);
    assert.notEqual(copy.projectId, gameId);
    assert.deepEqual((await projects.forOwner(OWNER).list(chatId)).map(item => [item.projectId, item.access]), [[gameId, 'ro'], [copy.projectId, 'rw']]);
    assert.equal((await creator.createGame(claims({ chatId }), duplicate)).projectId, copy.projectId, 'the same request returns the same copy');

    const noTable = createCloudGameTools({ storeFor, shelf: shelf.client, projects: undefined });
    await assert.rejects(noTable.createGame(claims({ chatId }), duplicate), status(503, 'projects_unavailable'));
  });

  test('create makes a design project from a template, records it as writable and mounts it (OPEND-6489)', async () => {
    const mounts: Array<{ chatId: string; projectId: string; shelfProjectId?: string; access: string }> = [];
    let failMount = true;
    const creator = createCloudGameTools({
      storeFor, shelf: shelf.client, projects, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir,
      mountProject: async (_owner, turn, project): Promise<PilotProjectMount> => {
        mounts.push({ chatId: turn.chatId, ...project });
        if (failMount) throw new PilotSessionError('pilot_unavailable', 'Pilot is restarting.');
        return { name: project.projectId, shelfProjectId: project.shelfProjectId!, path: `/workspace/projects/${project.projectId}/`, writable: true };
      },
    });
    const designs = designProjectsFor((await storeFor(OWNER)).directory);
    const shelfOf = designs.shelfProject.bind(designs);
    const chatId = 'chat-that-designs';
    const create = { requestId: 'req-deck', title: 'Launch deck', templateId: 'dashboard' };
    try {
      // A design project kept on disk has no Shelf project to mount.
      await assert.rejects(creator.createDesign(claims({ chatId }), create), status(503, 'design_not_on_shelf'));
      designs.shelfProject = async id => { await designs.get(id); return `shelf-${id}`; };

      // The mount fails: the project and its record stay, and repeating the call mounts the same project.
      await assert.rejects(creator.createDesign(claims({ chatId }), create), status(503, 'pilot_unavailable'));
      failMount = false;
      const created = await creator.createDesign(claims({ chatId }), create);
      assert.equal(created.studio, 'design');
      assert.equal(created.title, 'Launch deck');
      assert.deepEqual(created.mount, { path: `/workspace/projects/${created.projectId}/`, writable: true });
      assert.deepEqual((await projects.forOwner(OWNER).list(chatId)).map(item => [item.studio, item.projectId, item.shelfProjectId, item.access]),
        [['design', created.projectId, `shelf-${created.projectId}`, 'rw']]);
      assert.deepEqual(mounts.slice(-2).map(mount => mount.projectId), [created.projectId, created.projectId]);

      // The same request ID in another conversation makes another project.
      const elsewhere = await creator.createDesign(claims({ chatId: 'another-chat' }), create);
      assert.notEqual(elsewhere.projectId, created.projectId);

      await assert.rejects(creator.createDesign(claims({ chatId }), { requestId: 'req-missing', templateId: 'no-such-template' }), status(404));
    } finally {
      designs.shelfProject = shelfOf;
    }
  });

  // Runs last: it commits revisions after r3.
  test('capture_cover makes the screenshot the Agent saved in the revision the cover, without a browser', async () => {
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    const coverOf = async () => JSON.parse(await readFile(path.join(games.root, gameId, 'game.json'), 'utf8')).cover;
    const capture = (revision: string) => tools.callGameTool(claims(), call('openmotion_game_capture_cover', { id: gameId }, revision));
    const before = await coverOf();

    await assert.rejects(capture(r2), status(404, 'GAME_COVER_NOT_FOUND'));
    const notImage = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': 'not an image' });
    await assert.rejects(capture(notImage), status(400, 'GAME_COVER_INVALID'));
    const tooSmall = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': pngHeader(320, 180) });
    await assert.rejects(capture(tooSmall), status(400, 'GAME_COVER_INVALID'));
    const blank = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': solidPng(1280, 720) });
    await assert.rejects(capture(blank), status(422, 'GAME_BLANK_SCREEN'));
    assert.equal(await coverOf(), before, 'a rejected cover leaves the game unchanged');

    // The cover is checked at the revision the call names, not at a later one (OPEND-6489).
    const pinnedTooSmall = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': pngHeader(320, 180) });
    shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': pngHeader(1280, 720) });
    await assert.rejects(capture(pinnedTooSmall), status(400, 'GAME_COVER_INVALID'));
    assert.equal(await coverOf(), before);
    const pinnedGood = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': pngHeader(1280, 720) });
    shelf.commit(projectId, { 'index.html': playableHtml });
    const pinned = await capture(pinnedGood) as { cover: string };
    assert.equal(pinned.cover, 'assets/cover.png');

    const saved = shelf.commit(projectId, { 'index.html': playableHtml, 'main.js': playableMain, 'assets/cover.png': pngHeader(1280, 720) });
    const commits = shelf.commits();
    const coverUrlBefore = (await games.get(gameId)).cover;
    await new Promise(resolve => setTimeout(resolve, 5));
    const captured = await kernelCall('opendesign_studio_action', { action: 'capture_cover' }, saved);
    assert.equal(captured.cover, 'assets/cover.png');
    assert.equal(captured.revision, saved);
    const current = await games.get(gameId);
    assert.equal(captured.game.cover, current.playUrl.replace(/index\.html$/, '') + `assets/cover.png?updatedAt=${encodeURIComponent(current.updatedAt)}`);
    assert.notEqual(current.cover, coverUrlBefore, 'a captured cover gets a new URL so edge caches cannot serve the old image');
    assert.equal(await coverOf(), 'assets/cover.png');
    const served = await games.staticFile(gameId, 'assets/cover.png');
    assert.equal(served.mime, 'image/png');
    assert.deepEqual(served.data, pngHeader(1280, 720));
    assert.equal(shelf.commits(), commits, 'the tool never writes Shelf');
    assert.deepEqual(await readdir(snapshotDir), [], 'no snapshot is made');
  });

  test('validate records selfTestReport + 1–3 gameplayScreenshots, enforces write access, and ignores cover/screenshot churn on delivery', async () => {
    const store = await storeFor(OWNER);
    const games = gameProjectsFor(store.directory);
    const shot1 = pngHeader(800, 450);
    const shot2 = pngHeader(800, 450);
    const shot3 = pngHeader(800, 450);
    const shot4 = pngHeader(800, 450);

    const revWithShots = shelf.commit(projectId, {
      'index.html': playableHtml,
      'main.js': playableMain,
      'assets/playtest-shot-1.png': shot1,
      'assets/playtest-shot-2.png': shot2,
      'assets/playtest-shot-3.png': shot3,
      'assets/playtest-shot-4.png': shot4,
    });

    // Read-only mounted reference games cannot record selfTestReport writes.
    const roChat = 'chat-ro-selftest';
    await projects.forOwner(OWNER).add(roChat, { studio: 'game', projectId: gameId, shelfProjectId: projectId, access: 'ro' });
    await assert.rejects(
      tools.callGameTool(claims({ chatId: roChat }), {
        ...call('openmotion_game_validate', {
          id: gameId,
          selfTestReport: { outcome: 'verified', checks: [{ name: 'boot', pass: true }] },
        }, revWithShots),
        write: true,
      }),
      status(403, 'project_read_only'),
    );

    // Invalid traversal paths, missing screenshot files, blank PNG screenshots, and failed checks are rejected.
    await assert.rejects(
      tools.callGameTool(claims(), {
        ...call('openmotion_game_validate', {
          id: gameId,
          selfTestReport: { outcome: 'verified', checks: [{ name: 'boot', pass: true }], screenshotPaths: ['../secret.png'] },
        }, revWithShots),
        write: true,
      }),
      status(400, 'INVALID_ARGUMENT'),
    );
    await assert.rejects(
      tools.callGameTool(claims(), {
        ...call('openmotion_game_validate', {
          id: gameId,
          selfTestReport: { outcome: 'verified', checks: [{ name: 'boot', pass: true }], screenshotPaths: ['assets/missing-shot.png'] },
        }, revWithShots),
        write: true,
      }),
      status(404, 'GAME_SCREENSHOT_NOT_FOUND'),
    );
    await assert.rejects(
      tools.callGameTool(claims(), {
        ...call('openmotion_game_validate', {
          id: gameId,
          selfTestReport: { outcome: 'verified', checks: [{ name: 'score', pass: false }] },
        }, revWithShots),
        write: true,
      }),
      status(422, 'GAME_SELF_TEST_FAILED'),
    );
    const revBlankShot = shelf.commit(projectId, {
      'index.html': playableHtml,
      'main.js': playableMain,
      'assets/playtest-shot-1.png': solidPng(640, 360),
    });
    await assert.rejects(
      tools.callGameTool(claims(), {
        ...call('openmotion_game_validate', {
          id: gameId,
          selfTestReport: { outcome: 'verified', checks: [{ name: 'boot', pass: true }], screenshotPath: 'assets/playtest-shot-1.png' },
        }, revBlankShot),
        write: true,
      }),
      status(422, 'GAME_BLANK_SCREEN'),
    );

    // Kernel MCP opendesign_verify(verifier="validate") normalizes screenshotPaths + legacy screenshotPath, deduplicating and capping to 3.
    const verified = await kernelCall('opendesign_verify', {
      verifier: 'validate',
      params: {
        selfTestReport: {
          outcome: 'verified',
          checks: [{ name: 'boot', pass: true }, { name: 'move', pass: true, detail: 'x advanced' }],
          screenshotPaths: [
            './assets/playtest-shot-1.png',
            'assets/playtest-shot-1.png',
            'assets/playtest-shot-2.png',
            'assets/playtest-shot-3.png',
          ],
          screenshotPath: 'assets/playtest-shot-4.png',
        },
      },
    }, revWithShots);
    assert.equal(verified.passed, true);
    assert.equal(verified.selfTestVerification.outcome, 'verified');
    assert.equal(verified.selfTestVerification.shelfRevision, revWithShots);
    assert.deepEqual(verified.gameplayScreenshots, [
      'assets/playtest-shot-1.png',
      'assets/playtest-shot-2.png',
      'assets/playtest-shot-3.png',
    ]);

    const reloaded = await games.get(gameId);
    assert.equal(reloaded.selfTestVerification?.outcome, 'verified');
    assert.deepEqual(reloaded.gameplayScreenshots, [
      'assets/playtest-shot-1.png',
      'assets/playtest-shot-2.png',
      'assets/playtest-shot-3.png',
    ]);

    // update_meta also normalizes, persists, and clears gameplayScreenshots via MCP.
    await kernelCall('opendesign_project_write', {
      action: 'update_meta',
      params: { gameplayScreenshots: ['assets/playtest-shot-2.png', 'assets/playtest-shot-1.png', 'assets/playtest-shot-2.png'] },
    }, revWithShots);
    assert.deepEqual((await games.get(gameId)).gameplayScreenshots, ['assets/playtest-shot-2.png', 'assets/playtest-shot-1.png']);
    await kernelCall('opendesign_project_write', { action: 'update_meta', params: { gameplayScreenshots: null } }, revWithShots);
    assert.equal((await games.get(gameId)).gameplayScreenshots, undefined);

    // Content-addressed Shelf delivery check: adding cover/playtest screenshots keeps selfTestVerification="verified",
    // whereas editing playable source (main.js) without re-verifying transitions outcome to "unverified_missing".
    const casFiles = new Map<string, Buffer>([
      ['index.html', Buffer.from(playableHtml)],
      ['main.js', Buffer.from(playableMain)],
      ['assets/playtest-shot-1.png', shot1],
    ]);
    let casRev = 'cas-1';
    const casShelf = {
      async getRevision() { return { revision: casRev }; },
      async list(input: { revision?: string }) {
        const rev = input.revision ?? casRev;
        const entries = [...casFiles.entries()]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([name, body]) => ({
            kind: 'file' as const,
            path: name,
            size: body.length,
            etag: createHash('sha256').update(body).digest('hex'),
          }));
        return { revision: rev, entries };
      },
      async read(input: { path: string; revision?: string }) {
        const body = casFiles.get(input.path)!;
        return {
          status: 'ok' as const,
          body: new Uint8Array(body),
          revision: input.revision ?? casRev,
          etag: createHash('sha256').update(body).digest('hex'),
        };
      },
      async stat(input: { path: string }) {
        const body = casFiles.get(input.path);
        return body ? { path: input.path, size: body.length, etag: createHash('sha256').update(body).digest('hex') } : null;
      },
    } as unknown as ShelfClient;

    const casTools = createCloudGameTools({ storeFor, shelf: casShelf, projects, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir });
    await casTools.callGameTool(claims(), {
      ...call('openmotion_game_validate', {
        id: gameId,
        selfTestReport: {
          outcome: 'verified',
          checks: [{ name: 'boot', pass: true }],
          screenshotPath: 'assets/playtest-shot-1.png',
        },
      }, 'cas-1'),
      write: true,
    });
    assert.equal((await games.get(gameId)).selfTestVerification?.outcome, 'verified');

    // Follow-up commit adding cover + another playtest screenshot does NOT invalidate selfTestVerification!
    casFiles.set('assets/cover.png', pngHeader(1280, 720));
    casFiles.set('assets/playtest-shot-2.png', shot2);
    casRev = 'cas-2';
    assert.equal(await checkPilotDelivery({ gameId, games, shelf: casShelf, revision: 'cas-2' }), 'delivered');
    assert.equal((await games.get(gameId)).selfTestVerification?.outcome, 'verified');

    // Screenshot-only turn afterwards reports 'unchanged' (no spurious delivery loop) and stays 'verified'.
    casFiles.set('assets/playtest-shot-3.png', shot3);
    casRev = 'cas-3';
    assert.equal(await checkPilotDelivery({ gameId, games, shelf: casShelf, revision: 'cas-3' }), 'unchanged');
    assert.equal((await games.get(gameId)).selfTestVerification?.outcome, 'verified');

    // Editing playable JS without submitting a new selfTestReport marks selfTestVerification 'unverified_missing'.
    casFiles.set('main.js', Buffer.from(playableMain + '\n// speed tweaked\n'));
    casRev = 'cas-4';
    assert.equal(await checkPilotDelivery({ gameId, games, shelf: casShelf, revision: 'cas-4' }), 'delivered');
    assert.equal((await games.get(gameId)).selfTestVerification?.outcome, 'unverified_missing');
  });

  test('listGames, getGameVersions, getDesign, and indexGameAssets honor conversation mount isolation and real Shelf indexing', async () => {
    const isolatedChatId = '00000000-0000-4000-8000-0000000000c9';
    const isolatedClaims = () => ({ ...claims(), chatId: isolatedChatId });
    const store = await storeFor(OWNER);
    const games = gameProjectsFor(store.directory);
    const { game } = await games.create({ prompt: 'Arcade Runner', multiplayer: false });
    const shelfProjectId = (await games.getShelfBinding(game.id))!;
    const heroPng = pngHeader(64, 64);
    const rev = shelf.commit(shelfProjectId, {
      'index.html': '<!doctype html><html><body></body></html>',
      'assets/hero.png': heroPng,
    });
    await projects.forOwner(OWNER).add(isolatedChatId, { studio: 'game', projectId: game.id, shelfProjectId, access: 'rw' });

    const indexedPayloads: LibraryIndexInput[] = [];
    setLibraryAccess(store.directory, {
      index: async input => {
        indexedPayloads.push(input);
        return { queued: input.files.length };
      },
      versionFile: async () => null,
    });
    try {
      const listed = await tools.listGames(isolatedClaims());
      assert.equal(listed.studio, 'game');
      assert.equal(listed.total, 1);
      assert.equal((listed.games as Array<{ projectId: string }>)[0].projectId, game.id);

      const versions = await tools.getGameVersions(isolatedClaims(), { gameId: game.id, revisions: { single: rev } });
      assert.deepEqual(versions, {
        studio: 'game',
        projectId: game.id,
        versioningSupported: false,
        currentRevision: rev,
        versions: [{ versionId: rev, revision: rev, current: true }],
      });

      const indexed = await tools.indexGameAssets(isolatedClaims(), {
        gameId: game.id,
        paths: ['assets/hero.png'],
        revisions: { single: rev },
      });
      assert.deepEqual(indexed, {
        studio: 'game',
        projectId: game.id,
        revision: rev,
        indexedPaths: ['assets/hero.png'],
        queued: 1,
      });
      assert.equal(indexedPayloads.length, 1);
      assert.equal(indexedPayloads[0].projectId, shelfProjectId);
      assert.equal(indexedPayloads[0].revision, rev);
      assert.deepEqual(indexedPayloads[0].files.map(f => f.path), ['assets/hero.png']);

      // Unmounted game and missing asset path fail cleanly
      await assert.rejects(
        tools.getGameVersions(isolatedClaims(), { gameId: 'unmounted-game', revisions: { single: rev } }),
        (error: Error & { status?: number }) => error.status === 403,
      );
      await assert.rejects(
        tools.indexGameAssets(isolatedClaims(), { gameId: game.id, paths: ['assets/missing.png'], revisions: { single: rev } }),
        (error: Error & { status?: number }) => error.status === 404,
      );

      // Mounted design project lookup succeeds; unmounted design project returns 403
      const design = await designProjectsFor(store.directory).create({
        title: 'Slide Deck',
        scenario: 'deck',
        requestId: 'req-design-get-test',
      });
      const designShelfId = (await designProjectsFor(store.directory).shelfProject(design.id))!;
      await projects.forOwner(OWNER).add(isolatedChatId, { studio: 'design', projectId: design.id, shelfProjectId: designShelfId, access: 'rw' });
      const readDesign = await tools.getDesign(isolatedClaims(), design.id);
      assert.equal(readDesign.studio, 'design');
      assert.equal(readDesign.projectId, design.id);
      assert.equal(readDesign.title, 'Slide Deck');
      await assert.rejects(
        tools.getDesign(isolatedClaims(), 'unmounted-design'),
        (error: Error & { status?: number }) => error.status === 403,
      );
    } finally {
      setLibraryAccess(store.directory, undefined);
    }
  });
});
