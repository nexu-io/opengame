// Cloud game tools (OPEND-6188): the Pilot turn check behind the per-turn MCP token, and game tools that run
// against exactly the Shelf revision Pilot committed before the call.
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { browserExecutable } from '../browser.ts';
import { GameError, gameProjectsFor } from '../game-projects.ts';
import { createCloudGameTools, type CloudGameTools } from '../gateway/cloud/game-tools.ts';
import { loadShelfSdk, setGameShelfForTesting, type ShelfClient } from '../gateway/cloud/shelf/client.ts';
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

/** A canvas game whose square moves right while `d` is held, so playtests see a visual response. */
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
  const claims = (overrides: Partial<{ gameId: string; chatId: string; turnId: string }> = {}) => ({
    ...OWNER, gameId, chatId: '00000000-0000-4000-8000-0000000000c1', turnId: 'og-turn:x:1', ...overrides,
  });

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
    tools = createCloudGameTools({ storeFor, shelf: shelf.client, revisionWaitMs: WAIT_MS, tmpDir: snapshotDir });

    const chat = await superAgentConversations(store).create({ title: 'Hosted Kernel game' });
    const file = await superAgentConversations(store).file(chat.id);
    const turnId = 'og-turn:' + chat.id + ':1';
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

  test('a token works only while its turn runs on that chat for that game', async () => {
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
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId, gameId: 'another-game' })), false, 'another game');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: '00000000-0000-4000-8000-0000000000c2', turnId })), false, 'another chat');
    assert.equal(await tools.isPilotTurnActive({ ...claims({ chatId: chat.id, turnId }), workspaceId: 'not-a-uuid' }), false);
    assert.equal(await readFile(file, 'utf8'), before, 'the check never writes the conversation');

    await write({ session, activeInput: { requestId: turnId, sessionId: 's-1', startedAt: Date.now(), stopRequested: true } });
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false, 'a turn being stopped');
    await write({ session }, 'idle');
    assert.equal(await tools.isPilotTurnActive(claims({ chatId: chat.id, turnId })), false, 'an ended turn');
  });

  test('a revision Shelf does not show after the wait is a retryable 503', async () => {
    const waits = shelf.revisionWaits.length;
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_get', args: { id: gameId }, revision: 'r9' }),
      status(503, 'shelf_revision_unavailable'));
    assert.deepEqual(shelf.revisionWaits.slice(waits), [{ atLeast: 'r9', waitMs: WAIT_MS }]);
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_validate', args: { id: gameId }, revision: 'r9' }),
      status(503, 'shelf_revision_unavailable'));
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_get', args: { id: gameId }, revision: '' }),
      status(400, 'invalid_revision'));
  });

  test('get and read_file return the requested revision, not a later one', async () => {
    const got = await kernelCall('opendesign_project_read', { action: 'get' }, r2);
    assert.equal(got.id, gameId);
    assert.equal(got.revision, r2);
    assert.deepEqual(got.files.map((file: { path: string }) => file.path), ['index.html', 'main.js', 'notes.md']);
    const later = await tools.callGameTool(claims(), { name: 'openmotion_game_get', args: { id: gameId }, revision: r3 }) as any;
    assert.deepEqual(later.files.map((file: { path: string }) => file.path), ['index.html', 'notes.md']);

    const read = await kernelCall('opendesign_file_read', { path: 'notes.md' }, r2);
    assert.deepEqual(read, { path: 'notes.md', content: 'revision two', revision: r2 });
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_read_file', args: { id: gameId, path: 'main.js' }, revision: r3 }),
      status(404));
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_read_file', args: { id: gameId, path: 'game.json' }, revision: r2 }),
      status(400));
  });

  test('validate and simulate run on a snapshot of the revision, which is removed afterwards', async () => {
    const good = await kernelCall('opendesign_verify', { verifier: 'validate' }, r2);
    assert.equal(good.id, gameId);
    assert.equal(good.revision, r2);
    assert.deepEqual(good.diagnostics, []);
    assert.equal(good.passed, true);
    const bad = await tools.callGameTool(claims(), { name: 'openmotion_game_validate', args: { id: gameId }, revision: r3 }) as any;
    assert.equal(bad.passed, false);
    assert.ok(bad.diagnostics.some((item: { message: string }) => /missing\.js/.test(item.message)), JSON.stringify(bad.diagnostics));
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_simulate', args: { id: gameId }, revision: r2 }),
      status(400, 'GAME_NO_LOGIC_MODULE'));
    assert.deepEqual(await readdir(snapshotDir), []);
  });

  test('set_status, update_meta and publish change the real game; publish validates the given revision', async () => {
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    const commits = shelf.commits();
    const ready = await tools.callGameTool(claims(), { name: 'openmotion_game_set_status', args: { id: gameId, status: 'ready' }, revision: r3 }) as any;
    assert.equal(ready.status, 'ready');
    const meta = await tools.callGameTool(claims(), { name: 'openmotion_game_update_meta', args: { id: gameId, description: 'Slide the square' }, revision: r3 }) as any;
    assert.equal(meta.description, 'Slide the square');

    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_publish', args: { id: gameId }, revision: r3 }),
      status(409, 'GAME_VALIDATION_FAILED'));
    assert.equal((await games.get(gameId)).status, 'ready');
    const published = await tools.callGameTool(claims(), { name: 'openmotion_game_publish', args: { id: gameId }, revision: r2 }) as any;
    assert.equal(published.game.status, 'published');
    assert.equal(published.revision, r2);
    assert.equal((await games.get(gameId)).status, 'published');
    assert.equal(shelf.commits(), commits, 'tools never write Shelf');
    assert.deepEqual(await readdir(snapshotDir), []);
  });

  test('unknown tools, games kept on disk and other owners are refused', async () => {
    await assert.rejects(tools.callGameTool(claims(), { name: 'openmotion_game_write_files', args: { id: gameId }, revision: r2 }),
      status(404, 'unknown_tool'));
    await assert.rejects(tools.callGameTool({ ...claims(), userId: 'nobody' }, { name: 'openmotion_game_get', args: {}, revision: r2 }),
      status(400, 'INVALID_WORKSPACE'));
    const local = gameProjectsFor((await storeFor(LOCAL_OWNER)).directory);
    const { game } = await local.create({ prompt: 'A game kept on disk', multiplayer: false } as never);
    await assert.rejects(tools.callGameTool({ ...LOCAL_OWNER, gameId: game.id, chatId: 'c', turnId: 't' }, { name: 'openmotion_game_validate', args: {}, revision: r2 }),
      status(409, 'game_not_on_shelf'));
  });

  test('playtest runs in a browser on the revision and keeps its images on the data disk', async t => {
    if (!await browserExecutable().catch(() => undefined)) { t.skip('Local Chrome is unavailable'); return; }
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    const commits = shelf.commits();
    try {
      const report = await kernelCall('opendesign_verify', {
        verifier: 'playtest', durationMs: 600, scripts: [{ type: 'key', key: 'd', event: 'down' }, { type: 'wait', ms: 300 }, { type: 'screenshot', label: 'moved' }, { type: 'key', key: 'd', event: 'up' }],
      }, r2);
      assert.equal(report.revision, r2);
      const [client] = report.clients;
      assert.ok(client.screenshotPath.startsWith('/motion-api/games/' + gameId + '/playtests/'), client.screenshotPath);
      assert.ok(!JSON.stringify(report).includes(snapshotDir), 'no snapshot paths leak into the result');
      for (const url of [client.screenshotPath, ...client.screenshots.map((shot: { path: string }) => shot.path)]) {
        assert.equal((await games.playtestDiagnosticFile(gameId, path.posix.basename(url))).mime, 'image/png');
      }
      let failureImage: string | undefined;
      await assert.rejects(tools.callGameTool(claims(), {
        name: 'openmotion_game_playtest', args: { durationMs: 50 }, revision: r3,
      }), (error: GameError) => {
        assert.equal(error.code, 'GAME_ASSET_LOAD_FAILED');
        failureImage = error.message.match(/Screenshot: (\/motion-api\/games\/[^ ]+\.png)/)?.[1];
        return Boolean(failureImage);
      });
      assert.equal((await games.playtestDiagnosticFile(gameId, path.posix.basename(failureImage!))).mime, 'image/png');
    } catch (error) {
      if (/EPERM|EACCES|Operation not permitted|Failed to launch|sandbox|MachPortRendezvous|bootstrap_check_in/i.test(String(error))) {
        t.skip('Sandbox blocks local Chrome or loopback: ' + String(error).slice(0, 300));
        return;
      }
      throw error;
    }
    assert.equal(shelf.commits(), commits, 'outputs never go to Shelf');
    assert.deepEqual(await readdir(snapshotDir), []);
  });

  // Runs last: it commits revisions after r3.
  test('capture_cover makes the screenshot the Agent saved in the revision the cover, without a browser', async () => {
    const games = gameProjectsFor((await storeFor(OWNER)).directory);
    const coverOf = async () => JSON.parse(await readFile(path.join(games.root, gameId, 'game.json'), 'utf8')).cover;
    const capture = (revision: string) => tools.callGameTool(claims(), { name: 'openmotion_game_capture_cover', args: { id: gameId }, revision });
    const before = await coverOf();

    await assert.rejects(capture(r2), status(404, 'GAME_COVER_NOT_FOUND'));
    const notImage = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': 'not an image' });
    await assert.rejects(capture(notImage), status(400, 'GAME_COVER_INVALID'));
    const tooSmall = shelf.commit(projectId, { 'index.html': playableHtml, 'assets/cover.png': pngHeader(320, 180) });
    await assert.rejects(capture(tooSmall), status(400, 'GAME_COVER_INVALID'));
    assert.equal(await coverOf(), before, 'a rejected cover leaves the game unchanged');

    const saved = shelf.commit(projectId, { 'index.html': playableHtml, 'main.js': playableMain, 'assets/cover.png': pngHeader(1280, 720) });
    const commits = shelf.commits();
    const captured = await kernelCall('opendesign_studio_action', { action: 'capture_cover' }, saved);
    assert.equal(captured.cover, 'assets/cover.png');
    assert.equal(captured.revision, saved);
    assert.equal(captured.game.cover, (await games.get(gameId)).playUrl.replace(/index\.html$/, '') + 'assets/cover.png');
    assert.equal(await coverOf(), 'assets/cover.png');
    const served = await games.staticFile(gameId, 'assets/cover.png');
    assert.equal(served.mime, 'image/png');
    assert.deepEqual(served.data, pngHeader(1280, 720));
    assert.equal(shelf.commits(), commits, 'the tool never writes Shelf');
    assert.deepEqual(await readdir(snapshotDir), [], 'no snapshot is made');
  });
});
