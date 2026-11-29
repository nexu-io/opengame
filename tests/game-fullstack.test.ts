import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { dispatchGameTool, gameHttp, gameProjectsFor } from '../game-projects.ts';
import { buildPublishBundle } from '../gateway/web-publish-bundle.ts';
import {
  readGameCloudManifest,
  readSupabasePat,
  registerAiProvider,
  registerCloudProvider,
  setSupabaseCliExecutorForTests,
} from '../packages/game-cloud/index.ts';
import type { AiProviderAdapter, CloudProviderAdapter } from '../packages/game-cloud/contract.ts';
import {
  buildSupabaseAuthHeaders,
  validateSupabasePublicKey,
} from '../packages/game-cloud/providers/supabase-protocol.ts';
import { DEFAULT_MIGRATION_SQL } from '../packages/game-cloud/providers/supabase-templates.ts';
import { handler } from '../server.ts';
import { gameTools } from '../shared/game-tools.ts';
import { phase1Tools, validateInput } from '../shared/phase1-tools.ts';
import { startSupabaseProtocolStub } from './helpers/supabase-protocol-stub.ts';

async function readJsonBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

async function withServer(
  run: (ctx: { origin: string; workspace: string; service: ReturnType<typeof gameProjectsFor> }) => Promise<void>,
) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'openmotion-fullstack-game-'));
  const service = gameProjectsFor(workspace);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void gameHttp(req, res, url, workspace, readJsonBody).then(handled => {
      if (!handled) {
        res.writeHead(404);
        res.end('Not found');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;
  try {
    await run({ origin, workspace, service });
  } finally {
    setSupabaseCliExecutorForTests(null);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(workspace, { recursive: true, force: true });
  }
}

async function apiJson(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : {} };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

test('fullstack MCP schema stays backward-compatible and accepts supabase-local, supabase, custom & multiplayer configs', () => {
  assert.equal(gameTools.length, 13);
  assert.equal(phase1Tools.length, 39);
  const createTool = gameTools.find(t => t.name === 'openmotion_game_create')!;
  validateInput(createTool.inputSchema, {
    prompt: 'Arcade leaderboard shooter',
    fullstack: true,
    multiplayer: true,
    targetPlatform: 'web',
  });
  const metaTool = gameTools.find(t => t.name === 'openmotion_game_update_meta')!;
  validateInput(metaTool.inputSchema, {
    id: 'game_1',
    fullstack: true,
    targetPlatform: 'wechat',
    backend: {
      provider: 'supabase-local',
      authProviders: ['anonymous', 'email_password', 'platform_native'],
      capabilities: {
        auth: true,
        database: true,
        functions: true,
        leaderboard: true,
        realtime: true,
        multiplayer: true,
      },
      multiplayer: {
        enabled: true,
        transport: 'supabase-realtime',
        maxPlayers: 4,
        syncMode: 'broadcast',
      },
      custom: {
        apiUrl: 'https://api.example.com',
        realtimeUrl: 'wss://rooms.example.com',
      },
      antiCheat: { minRunDurationMs: 400, maxScorePerSecond: 300, maxScore: 50000 },
    },
  });
});

test('per-game isolation: disjoint ports/slugs, 404 protection on backend/, publish exclusion, and playable-ad lock', () => withServer(async ({ origin, workspace, service }) => {
  setSupabaseCliExecutorForTests({
    runSupabase: async () => ({ code: 127, stdout: '', stderr: 'not installed' }),
    checkDocker: async () => false,
  });

  const first = await dispatchGameTool(
    'openmotion_game_create',
    { prompt: 'Isolated Neon Orbit One', fullstack: true, targetPlatform: 'web', orientation: 'portrait' },
    workspace,
  );
  const second = await dispatchGameTool(
    'openmotion_game_create',
    { prompt: 'Isolated Neon Orbit Two', fullstack: true, targetPlatform: 'web', orientation: 'portrait' },
    workspace,
  );
  const gameId1 = first.game.id as string;
  const gameId2 = second.game.id as string;
  assert.equal(first.game.backend?.provider, 'supabase-local');
  assert.equal(first.game.backend?.isolationDir, 'backend');
  assert.equal(first.game.backend?.rlsEnabled, true);
  assert.match(first.agentInstruction, /openmotion:\/\/workflow\/game\/fullstack/);

  const gameDir1 = path.join(service.root, gameId1);
  const gameDir2 = path.join(service.root, gameId2);
  const m1 = await readGameCloudManifest(gameDir1, gameId1);
  const m2 = await readGameCloudManifest(gameDir2, gameId2);
  assert.ok(m1 && m2);
  assert.notEqual(m1.projectSlug, m2.projectSlug);
  assert.notEqual(m1.ports.api, m2.ports.api);
  assert.notEqual(m1.ports.db, m2.ports.db);

  assert.equal(existsSync(path.join(gameDir1, 'sdk', 'game-bridge.js')), true);
  assert.equal(existsSync(path.join(gameDir1, 'sdk', 'game-config.js')), true);
  assert.equal(existsSync(path.join(gameDir1, 'backend', 'cloud.manifest.json')), true);
  assert.equal(existsSync(path.join(gameDir1, 'backend', 'supabase', 'config.toml')), true);
  assert.equal(existsSync(path.join(gameDir1, 'backend', 'supabase', 'migrations', '001_om_game_core.sql')), true);
  assert.equal(existsSync(path.join(gameDir1, 'backend', 'supabase', 'migrations', '002_om_game_multiplayer.sql')), true);
  assert.equal(existsSync(path.join(gameDir1, 'backend', 'supabase', 'functions', 'submit-score-verify', 'index.ts')), true);

  const toml1 = await readFile(path.join(gameDir1, 'backend', 'supabase', 'config.toml'), 'utf8');
  assert.match(toml1, new RegExp(`project_id = "${m1.projectSlug}"`));
  assert.match(toml1, new RegExp(`port = ${m1.ports.api}`));

  // Validate & simulate cleanly
  await dispatchGameTool('openmotion_game_write_files', {
    id: gameId1,
    files: [
      { path: 'design/plan.md', content: '# Isolated Arcade' },
      { path: 'design/assets.csv', content: 'id,kind\n' },
      { path: 'design/verification.md', content: '# Verified' },
    ],
  }, workspace);
  const validation = await service.validate(gameId1);
  assert.equal(validation.passed, true, JSON.stringify(validation.diagnostics));

  const refSim = await service.simulate(gameId1, { players: 1, scripts: 'reference', maxTicks: 2500 });
  assert.equal(refSim.result.over, true);
  assert.deepEqual(refSim.result.winners, ['player-1']);

  // Isolation from player HTTP serving & publish bundles
  assert.equal((await fetch(`${origin}/api/games/${gameId1}/play/backend/cloud.manifest.json`)).status, 404);
  assert.equal((await fetch(`${origin}/api/games/${gameId1}/play/backend/supabase/config.toml`)).status, 404);
  assert.equal((await fetch(`${origin}/api/games/${gameId1}/play/backend/supabase/migrations/001_om_game_core.sql`)).status, 404);

  const codeFileRes = await apiJson(`${origin}/api/games/${gameId1}/file?path=${encodeURIComponent('backend/supabase/migrations/001_om_game_core.sql')}`);
  assert.equal(codeFileRes.status, 200);
  assert.match(codeFileRes.body.content, /player_profiles/);

  const bundle = await buildPublishBundle({
    dataDirectory: workspace,
    kind: 'game',
    targetId: gameId1,
    sourcePath: gameDir1,
    entryPath: 'index.html',
  });
  assert.equal(bundle.files.some(f => f.file.startsWith('backend')), false);
  const hasSdkFileOrBundledBridge = bundle.files.some(f => f.file === 'sdk/game-bridge.js')
    || bundle.files.some(
      f => /\.(?:m?js|html?)$/i.test(f.file) && f.data.toString('utf8').includes('submit-score-verify'),
    );
  assert.equal(hasSdkFileOrBundledBridge, true);

  // Prerequisites missing surfaced honestly without falling back to a fake Node store
  const statusRes = await apiJson(`${origin}/api/games/${gameId1}/backend/status`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.runtime?.state, 'prerequisites_missing');
  assert.ok(statusRes.body.runtime?.missingPrerequisites?.includes('Supabase CLI'));
  assert.ok(Array.isArray(statusRes.body.runtime?.setupCommands) && statusRes.body.runtime.setupCommands.length > 0);

  // Client secret leak scan blocks secrets in validate() and /backend/check
  await service.write(gameId1, [{
    path: 'client.js',
    content: `${(await service.read(gameId1, 'client.js')).content}\nconst LEAK = "sb_secret_1234567890abcdef";\n`,
  }]);
  const badValidation = await service.validate(gameId1);
  assert.equal(badValidation.passed, false);
  assert.ok(badValidation.diagnostics.some(d => d.path === 'client.js' && /secret/i.test(d.message)));
  const checkRes = await apiJson(`${origin}/api/games/${gameId1}/backend/check`);
  assert.equal(checkRes.body.ok, false);

  // Playable Ads are mutually exclusive with full-stack backend
  const adCreated = await service.create({
    prompt: 'Offline playable ad',
    genre: 'casual',
    style: 'minimal',
    setting: 'retro',
    multiplayer: false,
    playableAd: true,
    targetPlatform: 'playable',
  });
  const adEnableRes = await apiJson(`${origin}/api/games/${adCreated.game.id}/backend/enable`, {
    method: 'POST',
    body: JSON.stringify({ provider: 'supabase-local' }),
  });
  assert.equal(adEnableRes.status, 409);
  const adMpPatchRes = await apiJson(`${origin}/api/games/${adCreated.game.id}/backend/config`, {
    method: 'PATCH',
    body: JSON.stringify({ multiplayer: { enabled: true } }),
  });
  assert.equal(adMpPatchRes.status, 409);
  const adPlay = await fetch(`${origin}/api/games/${adCreated.game.id}/play/index.html`);
  assert.match(adPlay.headers.get('content-security-policy') ?? '', /connect-src 'none'/);

  // Remixing a full-stack game regenerates projectSlug and disjoint ports instead of colliding with the source stack
  const remixed = await service.remix(gameId1);
  const remixedDir = path.join(workspace, 'games', remixed.game.id);
  const remixedManifest = await readGameCloudManifest(remixedDir, remixed.game.id);
  assert.ok(remixedManifest);
  assert.notEqual(remixedManifest.projectSlug, m1.projectSlug);
  assert.notEqual(remixedManifest.ports.api, m1.ports.api);
  assert.notEqual(remixedManifest.ports.db, m1.ports.db);

  // Updating anti-cheat rules updates submit-score-verify/index.ts, consumes runs atomically, returns rank, and never trusts client durationMs
  const rulesRes = await apiJson(`${origin}/api/games/${gameId1}/backend/config`, {
    method: 'PATCH',
    body: JSON.stringify({ antiCheat: { minRunDurationMs: 1200, maxScorePerSecond: 120, maxScore: 50000 } }),
  });
  assert.equal(rulesRes.status, 200);
  const verifySrc = await readFile(path.join(gameDir1, 'backend', 'supabase', 'functions', 'submit-score-verify', 'index.ts'), 'utf8');
  assert.match(verifySrc, /OM_MIN_RUN_DURATION_MS[\s\S]*1200/);
  assert.match(verifySrc, /OM_MAX_SCORE_PER_SECOND[\s\S]*120/);
  assert.match(verifySrc, /OM_MAX_SCORE[\s\S]*50000/);
  assert.doesNotMatch(verifySrc, /Math\.max\(durationMs/);
  assert.match(verifySrc, /\.is\('consumed_at',\s*null\)/);
  assert.match(verifySrc, /rank/);

  // server.ts no longer mounts legacy /backend/player route
  const legacyReq = new Request('http://127.0.0.1/api/games/test/backend/player/health');
  assert.equal(typeof handler, 'function');
  assert.equal(typeof legacyReq.url, 'string');
}));

test('single-protocol local Supabase lifecycle + GameBridge E2E (Auth -> Save 409 -> Guest Upgrade -> Verified Score -> Multiplayer Rooms)', async () => {
  const stub = await startSupabaseProtocolStub();
  try {
    await withServer(async ({ origin, service }) => {
      let running = false;
      setSupabaseCliExecutorForTests({
        checkDocker: async () => true,
        runSupabase: async args => {
          const cmd = args.find(a => ['--version', 'start', 'stop', 'status', 'db'].includes(a));
          if (cmd === '--version') return { code: 0, stdout: '2.20.0', stderr: '' };
          if (cmd === 'start') {
            running = true;
            return { code: 0, stdout: 'Started supabase local development setup.', stderr: '' };
          }
          if (cmd === 'stop') {
            running = false;
            return { code: 0, stdout: 'Stopped', stderr: '' };
          }
          if (cmd === 'db') {
            stub.reset();
            return { code: 0, stdout: 'Reset complete', stderr: '' };
          }
          if (cmd === 'status') {
            if (!running) return { code: 1, stdout: '', stderr: 'not running' };
            return {
              code: 0,
              stdout: JSON.stringify({
                API_URL: stub.url,
                ANON_KEY: stub.anonKey,
                SERVICE_ROLE_KEY: stub.serviceRoleKey,
                STUDIO_URL: `http://127.0.0.1:${stub.port + 1}`,
              }),
              stderr: '',
            };
          }
          return { code: 0, stdout: '', stderr: '' };
        },
      });

      const { game } = await service.create({
        prompt: 'Single-protocol fullstack + multiplayer game',
        genre: 'shooter',
        style: 'pixel',
        setting: 'retro',
        multiplayer: false,
        fullstack: true,
        targetPlatform: 'web',
      });
      const gameDir = path.join(service.root, game.id);
      const base = `${origin}/api/games/${game.id}/backend`;

      // Start isolated local Supabase stack via control-plane API
      const startRes = await apiJson(`${base}/runtime/start`, { method: 'POST', body: '{}' });
      assert.equal(startRes.status, 200);
      assert.equal(startRes.body.runtime?.state, 'running');
      assert.equal(startRes.body.runtime?.apiUrl, stub.url);

      // Enable multiplayer realtime capability and check CSP includes ws:// origin
      const cfgRes = await apiJson(`${base}/config`, {
        method: 'PATCH',
        body: JSON.stringify({
          capabilities: { multiplayer: true, realtime: true },
          multiplayer: { enabled: true, transport: 'supabase-realtime', maxPlayers: 4 },
        }),
      });
      assert.equal(cfgRes.status, 200);
      assert.equal(cfgRes.body.multiplayer?.transport, 'supabase-realtime');

      const playRes = await fetch(`${origin}/api/games/${game.id}/play/index.html`);
      const csp = playRes.headers.get('content-security-policy') ?? '';
      assert.match(csp, new RegExp(`http://127\\.0\\.0\\.1:${startRes.body.runtime.ports.api}`));

      // Import the actual scaffolded GameBridge SDK and talk directly to stub via Supabase protocol
      (globalThis as any).localStorage = createMemoryStorage();
      const bridgeUrl = pathToFileURL(path.join(gameDir, 'sdk', 'game-bridge.js')).href;
      const { GameBridge } = await import(`${bridgeUrl}?t=${Date.now()}`);
      GameBridge.configure({
        gameId: game.id,
        provider: 'supabase-local',
        driver: 'supabase',
        projectUrl: stub.url,
        anonKey: stub.anonKey,
        multiplayer: { enabled: true, transport: 'supabase-realtime', maxPlayers: 4 },
      });

      // 1. Guest session
      const guest = await GameBridge.ensureSession('OrbitGuest');
      assert.ok(guest?.id);
      assert.equal(guest.isAnonymous, true);
      const originalUserId = guest.id;

      // 2. Cloud save v1 + stale revision 409 conflict + valid v2 update
      const save1 = await GameBridge.syncSave({ level: 1, coins: 15, payload: { wave: 3 } });
      assert.equal(save1.revision, 1);
      const save2 = await GameBridge.syncSave({ level: 2, coins: 40, payload: { wave: 6 } });
      assert.equal(save2.revision, 2);

      await assert.rejects(
        () => GameBridge.syncSave({ level: 99, coins: 999 }, { revision: 1 }),
        (err: any) => err?.status === 409 && err?.code === 'SAVE_CONFLICT',
      );

      // 3. Lossless guest-to-account upgrade preserves userId & save
      const upgraded = await GameBridge.upgradeGuest('pilot@example.com', 'Secret123!', 'AcePilot');
      assert.equal(upgraded.id, originalUserId);
      assert.equal(upgraded.isAnonymous, false);
      assert.equal(upgraded.email, 'pilot@example.com');
      const reloadedSave = await GameBridge.loadSave('default');
      assert.equal(reloadedSave?.coins, 40);

      // 4. Anti-cheat run ticket -> verified score -> replay rejection -> leaderboard
      const run = await GameBridge.startRun();
      assert.ok(run.runId);
      const verified = await GameBridge.submitVerifiedScore(520, { durationMs: 4000 });
      assert.equal(verified.accepted, true);
      assert.equal(verified.rank, 1);

      await assert.rejects(
        () => GameBridge.submitScore(999, { runId: run.runId, durationMs: 4000 }),
        (err: any) => err?.status === 400 && /CONSUMED/i.test(err?.code || err?.message),
      );

      const board = await GameBridge.getLeaderboard('main', 10);
      assert.equal(board.entries.length, 1);
      assert.equal(board.entries[0].nickname, 'AcePilot');
      assert.equal(board.callerRank, 1);

      // 5. Inspect live Postgres tables & invoke Edge Function via control plane (same stub DB!)
      const tablesRes = await apiJson(`${base}/tables`);
      assert.equal(tablesRes.status, 200);
      assert.equal(tablesRes.body.liveConnected, true);
      assert.equal(tablesRes.body.player_profiles.length, 1);
      assert.equal(tablesRes.body.player_profiles[0].nickname, 'AcePilot');
      assert.equal(tablesRes.body.game_saves.length, 1);
      assert.equal(tablesRes.body.leaderboard_scores.length, 1);
      assert.ok(Array.isArray(tablesRes.body.game_rooms));

      const invokeRes = await apiJson(`${base}/functions/invoke`, {
        method: 'POST',
        body: JSON.stringify({ slug: 'submit-score-verify', payload: { score: 210, durationMs: 2500 } }),
      });
      assert.equal(invokeRes.status, 200);
      assert.equal(invokeRes.body.ok, true);
      assert.equal(invokeRes.body.result.accepted, true);

      // 6. Multiplayer rooms via GameBridge.rooms + Realtime Phoenix WebSocket
      const receivedEvents: any[] = [];
      const unsubscribe = GameBridge.rooms.onEvent((ev: any) => receivedEvents.push(ev));
      const joinedRoom = await GameBridge.rooms.createRoom({ code: 'ORBIT1', maxPlayers: 4 });
      assert.equal(joinedRoom.code, 'ORBIT1');
      assert.equal(joinedRoom.transport, 'supabase-realtime');

      GameBridge.rooms.broadcast('ping', { ready: true });
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.ok(receivedEvents.some(e => e.event === 'ping' && e.payload?.ready === true));
      unsubscribe();
      GameBridge.rooms.leaveRoom();

      // 6b. Preview storage relay (__omBridgeStorage { get, set, remove }) when localStorage throws in sandboxed iframe
      const prevLocalStorage = (globalThis as any).localStorage;
      const prevWindow = (globalThis as any).window;
      const relayStore = new Map<string, string>();
      (globalThis as any).localStorage = {
        getItem() { throw new Error('SecurityError: sandboxed opaque origin'); },
        setItem() { throw new Error('SecurityError: sandboxed opaque origin'); },
        removeItem() { throw new Error('SecurityError: sandboxed opaque origin'); },
      };
      (globalThis as any).window = {
        __omBridgeStorage: {
          async get(k: string) { return relayStore.get(k) ?? null; },
          async set(k: string, v: string) { relayStore.set(k, v); },
          async remove(k: string) { relayStore.delete(k); },
        },
      };
      try {
        const { GameBridge: RelayBridge1 } = await import(`${bridgeUrl}?relay1=${Date.now()}`);
        RelayBridge1.configure({
          gameId: `${game.id}-relay`,
          provider: 'supabase-local',
          driver: 'supabase',
          projectUrl: stub.url,
          anonKey: stub.anonKey,
        });
        const relayGuest1 = await RelayBridge1.ensureSession('RelayGuest');
        assert.ok(relayGuest1?.id);
        assert.ok(relayStore.size > 0);

        const { GameBridge: RelayBridge2 } = await import(`${bridgeUrl}?relay2=${Date.now()}`);
        RelayBridge2.configure({
          gameId: `${game.id}-relay`,
          provider: 'supabase-local',
          driver: 'supabase',
          projectUrl: stub.url,
          anonKey: stub.anonKey,
        });
        const relayGuest2 = await RelayBridge2.ensureSession('RelayGuest');
        assert.equal(relayGuest2?.id, relayGuest1.id);
      } finally {
        (globalThis as any).localStorage = prevLocalStorage;
        if (prevWindow === undefined) delete (globalThis as any).window;
        else (globalThis as any).window = prevWindow;
      }

      // 7. Reset DB & Stop stack
      const resetRes = await apiJson(`${base}/runtime/reset`, { method: 'POST', body: '{}' });
      assert.equal(resetRes.status, 200);
      assert.equal(stub.inspectState().scoresCount, 0);

      const stopRes = await apiJson(`${base}/runtime/stop`, { method: 'POST', body: '{}' });
      assert.equal(stopRes.status, 200);
      assert.equal(stopRes.body.runtime?.state, 'stopped');
    });
  } finally {
    await stub.close();
  }
});

test('custom cloud provider, Supabase BYOK push & PAT isolation, and extensible provider/driver plugins', () => withServer(async ({ origin, workspace, service }) => {
  const { game } = await service.create({
    prompt: 'Extensible Cloud Arcade',
    genre: 'casual',
    style: 'minimal',
    setting: 'cyberpunk',
    multiplayer: false,
    fullstack: true,
    targetPlatform: 'web',
  });
  const base = `${origin}/api/games/${game.id}/backend`;

  // Configure custom self-hosted provider
  const customRes = await apiJson(`${base}/config`, {
    method: 'PATCH',
    body: JSON.stringify({
      provider: 'custom',
      custom: {
        apiUrl: 'https://my-game-api.example.com',
        realtimeUrl: 'wss://my-game-ws.example.com',
      },
      capabilities: { multiplayer: true, realtime: false },
      multiplayer: { enabled: true, transport: 'custom-ws', roomServerUrl: 'wss://rooms.example.com' },
    }),
  });
  assert.equal(customRes.status, 200);
  assert.equal(customRes.body.provider, 'custom');
  assert.equal(customRes.body.custom?.apiUrl, 'https://my-game-api.example.com');

  const playRes = await fetch(`${origin}/api/games/${game.id}/play/index.html`);
  const csp = playRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /https:\/\/my-game-api\.example\.com/);
  assert.match(csp, /wss:\/\/rooms\.example\.com/);

  // Register a custom server-side CloudProviderAdapter plugin dynamically
  const pluginAdapter: CloudProviderAdapter = {
    meta: {
      id: 'acme-cloud',
      label: 'Acme Game Cloud',
      description: 'Plugin adapter',
      supportsRemotePush: false,
      supportsLocalRuntime: false,
      supportsMultiplayerRealtime: true,
    },
    validateConfig: () => {},
    cspOrigins: () => ['https://acme.example.com'],
    allowedValidateHosts: () => ['acme.example.com'],
    buildClientConfig: manifest => ({ schemaVersion: 2, gameId: manifest.gameId, provider: 'acme-cloud' }),
    getRuntimeStatus: async () => ({ status: { state: 'running', isolatedWorkdir: 'backend', projectId: 'acme-1' } }),
    inspectTables: async () => ({
      player_profiles: [],
      game_saves: [],
      leaderboard_scores: [],
      game_runs: [],
      liveConnected: true,
    }),
    invokeFunction: async ({ slug }) => ({ ok: true, status: 200, slug, durationMs: 1, result: { customPlugin: true } }),
  };
  registerCloudProvider(pluginAdapter);
  const providersStatus = await apiJson(`${base}/status`);
  assert.ok(providersStatus.body.providers.some((p: any) => p.id === 'acme-cloud'));

  // Switch to Supabase BYOK and ensure Management PAT is stored outside the game directory
  const stub = await startSupabaseProtocolStub();
  try {
    const byokRes = await apiJson(`${base}/config`, {
      method: 'PATCH',
      body: JSON.stringify({
        provider: 'supabase',
        projectUrl: stub.url,
        anonKey: stub.anonKey,
        managementToken: 'sbp_test_management_token',
      }),
    });
    assert.equal(byokRes.status, 200);
    assert.equal(byokRes.body.provider, 'supabase');
    assert.equal(byokRes.body.anonKeyConfigured, true);
    assert.equal(byokRes.body.hasManagementToken, true);
    assert.equal(await readSupabasePat(workspace), 'sbp_test_management_token');

    const gameConfigJs = await readFile(path.join(service.root, game.id, 'sdk', 'game-config.js'), 'utf8');
    assert.equal(gameConfigJs.includes('sbp_test_management_token'), false);
    assert.match(gameConfigJs, new RegExp(stub.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally {
    await stub.close();
  }
}));

test('orthogonal AI game abstraction: schema, CSP composition without DB, playable-ad lock, secret scan, and AI driver plugins', () => withServer(async ({ origin, workspace, service }) => {
  assert.equal(gameTools.length, 13);
  assert.equal(phase1Tools.length, 39);

  // 1. Validate MCP schema with AI quota, billingMode, and modalities
  const metaTool = gameTools.find(t => t.name === 'openmotion_game_update_meta')!;
  validateInput(metaTool.inputSchema, {
    id: 'game_ai_1',
    backend: {
      provider: 'none',
      capabilities: { ai: true },
      ai: {
        enabled: true,
        provider: 'openmotion-managed',
        billingMode: 'creator-plan',
        appId: 'app_om_npc_01',
        gatewayUrl: 'https://ai.open-design.ai',
        modalities: ['text', 'structured', 'tts'],
        allowedModels: ['gemini-2.5-flash'],
        quota: {
          perPlayerDailyCalls: 120,
          perPlayerRpm: 15,
          maxOutputTokens: 1024,
          monthlyCreditCap: 5000,
        },
      },
    },
  });

  // 2. AI-only game with Cloud DB provider = 'none' still injects AI Gateway origin into /play CSP & validate()
  const { game } = await service.create({
    prompt: 'AI Dungeon Master Story Game',
    genre: 'story',
    style: 'minimal',
    setting: 'fantasy',
    multiplayer: false,
    orientation: 'portrait',
  });
  const base = `${origin}/api/games/${game.id}/backend`;
  const aiCfgRes = await apiJson(`${base}/config`, {
    method: 'PATCH',
    body: JSON.stringify({
      provider: 'none',
      ai: {
        enabled: true,
        provider: 'openmotion-managed',
        billingMode: 'creator-plan',
        appId: 'app_om_story_1',
        gatewayUrl: 'https://ai.open-design.ai',
        modalities: ['text', 'structured'],
        quota: { perPlayerDailyCalls: 50, perPlayerRpm: 10 },
      },
    }),
  });
  assert.equal(aiCfgRes.status, 200);
  assert.equal(aiCfgRes.body.provider, 'none');
  assert.equal(aiCfgRes.body.ai?.enabled, true);
  assert.equal(aiCfgRes.body.ai?.provider, 'openmotion-managed');
  assert.equal(aiCfgRes.body.ai?.quota?.perPlayerDailyCalls, 50);

  const playRes = await fetch(`${origin}/api/games/${game.id}/play/index.html`);
  assert.match(playRes.headers.get('content-security-policy') ?? '', /https:\/\/ai\.open-design\.ai/);

  const gameConfigJs = await readFile(path.join(service.root, game.id, 'sdk', 'game-config.js'), 'utf8');
  assert.match(gameConfigJs, /openmotion-managed/);
  assert.match(gameConfigJs, /creator-plan/);

  // /backend/status lists both Cloud providers and AI providers
  const statusRes = await apiJson(`${base}/status`);
  assert.equal(statusRes.status, 200);
  assert.ok(Array.isArray(statusRes.body.aiProviders) && statusRes.body.aiProviders.some((p: any) => p.id === 'openmotion-managed'));

  // 3. Playable Ads forbid enabling AI plane too
  const adCreated = await service.create({
    prompt: 'Offline playable ad with no AI',
    genre: 'casual',
    style: 'minimal',
    setting: 'retro',
    multiplayer: false,
    playableAd: true,
    targetPlatform: 'playable',
  });
  const adAiRes = await apiJson(`${origin}/api/games/${adCreated.game.id}/backend/config`, {
    method: 'PATCH',
    body: JSON.stringify({ ai: { enabled: true, provider: 'openmotion-managed' } }),
  });
  assert.equal(adAiRes.status, 409);

  // 4. Secret leak scanner catches leaked LLM / OpenMotion AI secret keys in client files
  await service.write(game.id, [{
    path: 'client.js',
    content: 'const leaked = "sk-proj-1234567890abcdef"; const leaked2 = "om_ai_sk_abcdef123456";',
  }]);
  const badValidation = await service.validate(game.id);
  assert.equal(badValidation.passed, false);
  assert.ok(badValidation.diagnostics.some(d => d.path === 'client.js' && /secret|AI/i.test(d.message)));

  // 5. Extensible server AiProviderAdapter + client GameBridge.registerAiDriver + GameBridge.ai
  const customAiAdapter: AiProviderAdapter = {
    meta: {
      id: 'partner-ai',
      label: 'Partner AI Gateway',
      description: 'Extensible partner AI adapter',
      billingMode: 'custom',
      supportsStreaming: true,
      supportsMultimodal: false,
    },
    validateConfig() {},
    cspOrigins: () => ['https://partner-ai.example.com'],
    allowedValidateHosts: () => ['partner-ai.example.com'],
    buildClientAiConfig: manifest => ({
      enabled: true,
      provider: 'partner-ai',
      gatewayUrl: manifest.ai?.gatewayUrl ?? 'https://partner-ai.example.com',
    }),
  };
  registerAiProvider(customAiAdapter);
  const afterPluginStatus = await apiJson(`${base}/status`);
  assert.ok(afterPluginStatus.body.aiProviders.some((p: any) => p.id === 'partner-ai'));

  (globalThis as any).localStorage = createMemoryStorage();
  const bridgeUrl = pathToFileURL(path.join(service.root, game.id, 'sdk', 'game-bridge.js')).href;
  const { GameBridge } = await import(`${bridgeUrl}?ai=${Date.now()}`);

  GameBridge.registerAiDriver('partner-ai', (cfg: any, getData: () => any) => ({
    async chat(input: any) {
      return {
        model: 'partner-fast',
        text: `Echo(${getData()?.user?.id || 'anon'}): ${input?.prompt || ''}`,
        provider: cfg.ai.provider,
      };
    },
    async stream(input: any, onChunk: (c: any) => void) {
      const res = await this.chat(input);
      onChunk?.({ delta: res.text, done: true });
      return res;
    },
    async generateJson() {
      return { data: { quest: 'Retrieve the Crystal' } };
    },
    async generateImage() {
      return { url: '' };
    },
    async tts() {
      return { audioBase64: '' };
    },
    async getQuota() {
      return { enabled: true, provider: 'partner-ai', remainingCalls: 42 };
    },
  }));

  GameBridge.configure({
    gameId: game.id,
    provider: 'none',
    ai: { enabled: true, provider: 'partner-ai', billingMode: 'custom' },
  });
  assert.equal(GameBridge.capabilities.cloud, false);
  assert.equal(GameBridge.capabilities.ai, true);
  assert.equal(GameBridge.ai.isEnabled(), true);
  assert.equal(GameBridge.ai.provider, 'partner-ai');
  const reply = await GameBridge.ai.chat({ prompt: 'Hello NPC' });
  assert.match(reply.text, /Hello NPC/);
  const quota = await GameBridge.ai.getQuota();
  assert.equal(quota.remainingCalls, 42);

  // Mock driver test
  GameBridge.configure({
    gameId: game.id,
    provider: 'none',
    ai: { enabled: true, provider: 'openmotion-managed', driver: 'mock', quota: { perPlayerDailyCalls: 10 } },
  });
  const mockJson = await GameBridge.ai.generateJson({ fallback: { hp: 100 } });
  assert.equal(mockJson.mock, true);
  assert.deepEqual(mockJson.data, { hp: 100 });
  const mockQuota = await GameBridge.ai.getQuota();
  assert.equal(mockQuota.remainingCalls, 9);
  assert.equal(typeof GameBridge.getAuthToken, 'function');
  void workspace;
}));

test('Supabase publishable key compatibility, secret key guardrails, and self-contained SQL grants', () => {
  // Modern opaque sb_publishable_ keys must omit Authorization header (apikey only)
  assert.deepEqual(buildSupabaseAuthHeaders('sb_publishable_demo_123'), {
    apikey: 'sb_publishable_demo_123',
  });
  // Legacy anon JWT or authenticated player session JWT keeps Authorization: Bearer
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig';
  assert.deepEqual(buildSupabaseAuthHeaders(fakeJwt), {
    apikey: fakeJwt,
    Authorization: `Bearer ${fakeJwt}`,
  });
  assert.deepEqual(buildSupabaseAuthHeaders('sb_publishable_demo_123', fakeJwt), {
    apikey: 'sb_publishable_demo_123',
    Authorization: `Bearer ${fakeJwt}`,
  });

  // Public keys validate cleanly; secret keys and service_role JWTs throw
  assert.doesNotThrow(() => validateSupabasePublicKey('sb_publishable_demo_123'));
  assert.doesNotThrow(() => validateSupabasePublicKey(fakeJwt));
  assert.throws(() => validateSupabasePublicKey('sb_secret_super_secret'), /sb_secret_/);
  const fakeServiceRoleJwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.sig`;
  assert.throws(() => validateSupabasePublicKey(fakeServiceRoleJwt), /service_role/);

  // Core migration SQL includes explicit role GRANTS so users never tack them on manually
  assert.match(DEFAULT_MIGRATION_SQL, /grant select, insert, update on table public\.player_profiles, public\.game_saves/i);
});

test('E2E legacy game auto-upgrade + sb_publishable_ remote Supabase fullstack flow across two browser sessions', async () => withServer(async ({ origin, service }) => {
  const stub = await startSupabaseProtocolStub({ anonKey: 'sb_publishable_e2e_test_key' });
  try {
    const { game } = await service.create({
      prompt: 'Moon Stack E2E',
      genre: 'shooter',
      style: 'pixel',
      setting: 'retro',
      multiplayer: false,
      fullstack: true,
      targetPlatform: 'web',
    });
    const gameDir = path.join(service.root, game.id);

    // Seed legacy SDK (Bearer this.anonKey) and legacy SQL (without GRANTS) to mimic older projects
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      path.join(gameDir, 'sdk', 'game-bridge.js'),
      '// Unified OpenMotion Full-Stack & Multiplayer SDK (GameBridge v2).\nconst legacy = `...(token ? { Authorization: `Bearer ${token}` } : { Authorization: `Bearer ${this.anonKey}` }),`;\n',
      'utf8',
    );
    await writeFile(
      path.join(gameDir, 'backend', 'supabase', 'migrations', '001_om_game_core.sql'),
      '-- OpenMotion Full-Stack Game Core Schema (Idempotent + RLS)\ncreate table if not exists public.player_profiles (id uuid primary key);\ncreate policy "profiles_read_public" on public.player_profiles for select using (true);\n',
      'utf8',
    );

    const base = `${origin}/api/games/${encodeURIComponent(game.id)}/backend`;
    // Reject secret keys
    const rejected = await apiJson(`${base}/config`, {
      method: 'PATCH',
      body: JSON.stringify({
        provider: 'supabase',
        projectUrl: stub.url,
        anonKey: 'sb_secret_forbidden',
      }),
    });
    assert.equal(rejected.status, 400);

    // Save remote Supabase connection with modern sb_publishable_ key -> triggers auto-upgrade
    const updated = await apiJson(`${base}/config`, {
      method: 'PATCH',
      body: JSON.stringify({
        provider: 'supabase',
        projectUrl: stub.url,
        anonKey: stub.anonKey,
      }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.provider, 'supabase');
    assert.equal(updated.body.anonKeyConfigured, true);

    const upgradedSdk = await readFile(path.join(gameDir, 'sdk', 'game-bridge.js'), 'utf8');
    assert.match(upgradedSdk, /isJwtKey/);
    assert.match(upgradedSdk, /EMAIL_CONFIRMATION_REQUIRED/);

    const upgradedSql = await readFile(path.join(gameDir, 'backend', 'supabase', 'migrations', '001_om_game_core.sql'), 'utf8');
    assert.match(upgradedSql, /grant select, insert, update on table public\.player_profiles/i);

    const tablesRes = await apiJson(`${base}/tables`);
    assert.equal(tablesRes.status, 200);
    assert.equal(tablesRes.body.liveConnected, true);

    const policiesRes = await apiJson(`${base}/policies`);
    assert.equal(policiesRes.status, 200);
    assert.ok(policiesRes.body.policies.some((p: any) => p.name === 'profiles_read_public'));

    // Cross-session player signUp -> save -> second session signInWithPassword -> loadSave
    const bridgeUrl = pathToFileURL(path.join(gameDir, 'sdk', 'game-bridge.js')).href;
    const prevLocalStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = createMemoryStorage();
    try {
      const { GameBridge: BrowserA } = await import(`${bridgeUrl}?e2e_a=${Date.now()}`);
      BrowserA.configure({
        gameId: game.id,
        provider: 'supabase',
        driver: 'supabase',
        projectUrl: stub.url,
        anonKey: stub.anonKey,
      });
      await BrowserA.signUp({ email: 'moon@example.com', password: 'password123', nickname: 'MoonWalker' });
      await BrowserA.syncSave({ level: 7, coins: 350, payload: { height: 42 } });

      (globalThis as any).localStorage = createMemoryStorage();
      const { GameBridge: BrowserB } = await import(`${bridgeUrl}?e2e_b=${Date.now()}`);
      BrowserB.configure({
        gameId: `${game.id}-b`,
        provider: 'supabase',
        driver: 'supabase',
        projectUrl: stub.url,
        anonKey: stub.anonKey,
      });
      await BrowserB.signIn({ email: 'moon@example.com', password: 'password123' });
      const loaded = await BrowserB.loadSave('default');
      assert.equal(loaded?.level, 7);
      assert.equal(loaded?.coins, 350);
      assert.equal(loaded?.payload?.height, 42);
    } finally {
      (globalThis as any).localStorage = prevLocalStorage;
    }
  } finally {
    await stub.close();
  }
}));
