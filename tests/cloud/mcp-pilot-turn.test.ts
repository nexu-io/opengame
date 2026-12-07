import type { AuthContext } from '../../src/contracts/auth.ts';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import {
  InMemoryAuthStore,
  createAuthMiddleware,
  createPat,
  type AuthEnv,
} from '../../src/auth/index.ts';
import { signPilotTurnToken, type PilotTurnClaims } from '../../src/auth/pilot-turn-token.ts';
import { PAT_SCOPES } from '../../src/contracts/auth.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';
import {
  InMemoryMcpSessionStore,
  McpToolDispatcher,
  createMcpHttpRoutes,
} from '../../src/mcp/index.ts';
const KERNEL_NAMES = ['opendesign_project_read', 'opendesign_verify', 'opendesign_project_write', 'opendesign_studio_action', 'opendesign_publish'];

const SECRET = '0'.repeat(32);
const GAME_ID = 'game-1';
const project = { studio: 'game', projectId: GAME_ID };

function makeConfig(): AppConfig {
  return parseConfig({
    APP_PRODUCT: 'opengame',
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PUBLIC_ORIGIN: 'https://motion.example.test',
    AUTH_MODE: 'oidc',
    PAT_AUTH_ENABLED: 'true',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'openmotion-cloud',
    SESSION_SECRET: SECRET,
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
}

/** The grant `issuePilotTurnTokens` would have started for these claims. */
function seedGrant(store: InMemoryAuthStore, claims: PilotTurnClaims): void {
  store.pilotTurnGrants.set(claims.turnId, {
    ...claims,
    refreshNonceHash: '0'.repeat(64),
    generation: 0,
    rotatedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    revokedAt: null,
    createdAt: new Date(),
  });
}

type BridgeCall = { claims: PilotTurnClaims; call: { name: string; args: Record<string, unknown>; revision: string } };

function setup(options: { active?: boolean; withBridge?: boolean; bridgeError?: Error } = {}) {
  const config = makeConfig();
  const store = new InMemoryAuthStore();
  const tenant = store.seedWorkspace({ displayName: 'Pilot Tester' });
  const claims: PilotTurnClaims = {
    workspaceId: tenant.workspace.id,
    userId: tenant.user.id,
    gameId: GAME_ID,
    chatId: 'chat-1',
    turnId: 'turn-1',
  };
  const activeChecks: PilotTurnClaims[] = [];
  const bridgeCalls: BridgeCall[] = [];
  const withBridge = options.withBridge ?? true;
  const auth = {
    config,
    store,
    ...(withBridge
      ? {
          isPilotTurnActive: async (c: PilotTurnClaims) => {
            activeChecks.push(c);
            return options.active ?? true;
          },
        }
      : {}),
  };
  const dispatcher = new McpToolDispatcher(config, {
    pilotGames: {
      async callGameTool(c, call) {
        bridgeCalls.push({ claims: c, call });
        if (options.bridgeError) throw options.bridgeError;
        if (call.name === 'openmotion_game_get') return { id: call.args.id, files: ['index.html'], revision: call.revision };
        return { id: call.args.id, revision: call.revision, ok: true };
      },
    },
  });
  const app = createMcpHttpRoutes({ config, dispatcher, sessionStore: new InMemoryMcpSessionStore(), auth });
  seedGrant(store, claims);
  return { config, store, tenant, claims, dispatcher, token: signPilotTurnToken(claims, SECRET), app, auth, activeChecks, bridgeCalls };
}

async function rpc(
  app: Hono<AuthEnv>,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request('https://motion.example.test/mcp', {
    method: 'POST',
    headers: {
      Host: 'motion.example.test',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

type ToolResult = {
  result: {
    isError?: boolean;
    structuredContent: Record<string, unknown> & {
      error?: { code: string; status: number; applied?: unknown; details?: Record<string, unknown> };
    };
  };
};

async function callTool(
  app: Hono<AuthEnv>,
  token: string,
  name: string,
  args: Record<string, unknown>,
  revision: string | null = 'rev-42',
): Promise<ToolResult> {
  const res = await rpc(
    app,
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { Authorization: `Bearer ${token}`, ...(revision === null ? {} : { 'X-Shelf-Revision': revision }) },
  );
  assert.equal(res.status, 200);
  return (await res.json()) as ToolResult;
}

async function listToolNames(app: Hono<AuthEnv>, token: string): Promise<string[]> {
  const res = await rpc(
    app,
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    { Authorization: `Bearer ${token}` },
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: { tools: Array<{ name: string }> } };
  return body.result.tools.map(tool => tool.name);
}

it('exposes built-in prop search and checks workspace role and scopes before a public MCP import', async () => {
  const imports: string[] = [];
  const dispatcher = new McpToolDispatcher(makeConfig(), { importGameProp: async (auth, gameId, catalogId, palette) => {
    imports.push(auth.userId);
    return { gameId, catalogId, palette, revision: 'r2' };
  } });
  const auth: AuthContext = { workspaceId: 'test', userId: 'owner', role: 'editor', authMode: 'oidc', authMethod: 'pat',
    scopes: ['mcp:tools', 'assets:read', 'assets:write', 'projects:write'] };
  const call = (args: Record<string, unknown>, patch: Partial<AuthContext> = {}) =>
    dispatcher.dispatch('openmotion_assets_use', args, { auth: { ...auth, ...patch }, supportsMcpAppsUi: false });
  const search = await call({ action: 'search_game_props', query: 'drift' }, { scopes: ['assets:read', 'mcp:tools'] });
  assert.equal(search.isError, undefined);
  const catalogId = 'opengame-kits:vehicles/drift_coupe';
  assert.match(JSON.stringify(search.structuredContent), /opengame-kits:vehicles\/drift_coupe/);
  const args = { action: 'import_game_prop', gameId: GAME_ID, catalogId, palette: 'ember' };
  for (const patch of [{ role: 'viewer' }, { effectiveWriteAccess: 'read_only' },
    { scopes: ['mcp:tools', 'assets:write'] }, { scopes: ['mcp:tools', 'projects:write'] }] as Partial<AuthContext>[]) {
    assert.equal((await call(args, patch)).isError, true);
  }
  assert.deepEqual(imports, []);
  const imported = await call(args);
  assert.deepEqual(imported.structuredContent, { gameId: GAME_ID, catalogId, palette: 'ember', revision: 'r2' });
  assert.deepEqual(imports, ['owner']);
});

describe('Pilot turn tokens on cloud /mcp (OPEND-6188)', () => {
  it('rejects a bad or expired token with 401', async () => {
    const { app, claims } = setup();
    const forged = signPilotTurnToken(claims, '1'.repeat(32));
    const expired = signPilotTurnToken(claims, SECRET, { ttlSec: 60, nowMs: Date.now() - 3_600_000 });
    for (const token of [forged, expired, 'og_ptt_garbage']) {
      const res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
      assert.equal(res.status, 401);
      assert.match(res.headers.get('www-authenticate') ?? '', /invalid_token/);
    }
  });

  it('rejects a valid token with 401 when the cloud bridge is not configured', async () => {
    const { app, token } = setup({ withBridge: false });
    const res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
    assert.equal(res.status, 401);
  });

  it('rejects a valid token with 401 when its turn grant was revoked, or names another game', async () => {
    const { app, claims, store, token } = setup();
    const otherGame = signPilotTurnToken({ ...claims, gameId: 'game-2' }, SECRET);
    let res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${otherGame}` });
    assert.equal(res.status, 401);
    await store.revokePilotTurnGrant(claims.turnId);
    res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /invalid_token/);
  });

  it('rejects a valid token with 401 when the user is no longer a workspace member', async () => {
    const { app, claims, store } = setup();
    const stranger = { ...claims, userId: 'someone-else', turnId: 'turn-2' };
    seedGrant(store, stranger);
    const token = signPilotTurnToken(stranger, SECRET);
    const res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
    assert.equal(res.status, 401);
  });

  it('rejects a valid token with 403 pilot_turn_ended once the turn is no longer running', async () => {
    const { app, token, activeChecks, claims } = setup({ active: false });
    const res = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { errorCode: string };
    assert.equal(body.errorCode, 'pilot_turn_ended');
    assert.deepEqual(activeChecks, [claims]);
  });

  it('rejects a valid token on API routes other than /mcp', async () => {
    const { auth, token } = setup();
    const api = new Hono<AuthEnv>();
    api.get('/motion-api/projects', createAuthMiddleware(auth), c => c.json({ ok: true }));
    const res = await api.request('https://motion.example.test/motion-api/projects', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 401);
  });

  it('keeps the Pilot turn contract separate from the hosted project and media tools available to a PAT', async () => {
    const { app, token, store, tenant, bridgeCalls } = setup();
    const pilotNames = await listToolNames(app, token);
    assert.deepEqual([...pilotNames].sort(), [...KERNEL_NAMES].sort());

    const pat = await createPat(
      store,
      {
        workspaceId: tenant.workspace.id,
        userId: tenant.user.id,
        role: 'owner',
        scopes: [...PAT_SCOPES],
        authMode: 'oidc',
        authMethod: 'session_cookie',
      },
      { name: 'PAT' },
    );
    const patNames = await listToolNames(app, pat.token);
    assert.deepEqual(patNames.toSorted(), [
      'opendesign_project_read', 'opendesign_project_write', 'opendesign_file_read', 'opendesign_file_write',
      'opendesign_present', 'openmotion_media_use', 'openmotion_assets_use',
    ].sort());

    const patCall = await callTool(app, pat.token, 'opendesign_verify', { ...project, action: 'verify' });
    assert.equal(patCall.result.isError, true);
    assert.equal(patCall.result.structuredContent.error?.status, 404);
    assert.equal(bridgeCalls.length, 0);
  });

  it('rejects media, asset-library and other non-game tools in a Pilot turn with 404', async () => {
    const { app, token, bridgeCalls } = setup();
    for (const name of ['openmotion_media_use', 'openmotion_assets_use', 'openmotion_assets', 'openmotion_open_preview', 'openmotion_game_write_files', 'openmotion_game_get', 'opendesign_file_write', 'opendesign_capability_run']) {
      const body = await callTool(app, token, name, {});
      assert.equal(body.result.isError, true, name);
      assert.equal(body.result.structuredContent.error?.status, 404, name);
    }
    assert.equal(bridgeCalls.length, 0);
  });

  it('requires the X-Shelf-Revision header without calling the bridge', async () => {
    const { app, token, bridgeCalls } = setup();
    const body = await callTool(app, token, 'opendesign_verify', { ...project, verifier: 'validate' }, null);
    assert.equal(body.result.isError, true);
    assert.equal(body.result.structuredContent.error?.code, 'shelf_revision_required');
    assert.equal(body.result.structuredContent.error?.status, 400);
    assert.equal(bridgeCalls.length, 0);
  });

  it('rejects a malformed X-Shelf-Revision header', async () => {
    const { app, token } = setup();
    const res = await rpc(
      app,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'opendesign_project_read', arguments: { ...project, action: 'get' } } },
      { Authorization: `Bearer ${token}`, 'X-Shelf-Revision': 'a'.repeat(201) },
    );
    assert.equal(res.status, 400);
  });

  it('rejects a game other than the turn game with 403 game_not_in_turn', async () => {
    const { app, token, bridgeCalls } = setup();
    const body = await callTool(app, token, 'opendesign_project_read', { ...project, projectId: 'other-game', action: 'get' });
    assert.equal(body.result.isError, true);
    assert.equal(body.result.structuredContent.error?.code, 'game_not_in_turn');
    assert.equal(body.result.structuredContent.error?.status, 403);
    assert.equal(bridgeCalls.length, 0);
  });

  it('passes the claims, revision and arguments to the bridge and returns its result', async () => {
    const { app, token, bridgeCalls, claims } = setup();
    const body = await callTool(app, token, 'opendesign_project_read', { ...project, action: 'get' });
    assert.notEqual(body.result.isError, true);
    assert.deepEqual(body.result.structuredContent, { id: GAME_ID, studio: 'game', revision: 'rev-42', files: ['index.html'] });
    assert.deepEqual(bridgeCalls, [{ claims, call: { name: 'openmotion_game_get', args: { id: GAME_ID }, revision: 'rev-42' } }]);
  });

  it('tells the Agent where file reading, playtests and simulations moved without calling the bridge', async () => {
    const { app, token, bridgeCalls } = setup();
    const fileRead = await callTool(app, token, 'opendesign_file_read', { ...project, path: 'index.html' });
    assert.equal(fileRead.result.isError, true);
    assert.equal(fileRead.result.structuredContent.error?.status, 404);
    assert.match(JSON.stringify(fileRead.result.structuredContent), /directly under \/workspace/);
    for (const [verifier, hint] of [['playtest', /sandbox browser/], ['simulate', /Node/]] as const) {
      const body = await callTool(app, token, 'opendesign_verify', { ...project, verifier });
      assert.equal(body.result.isError, true, verifier);
      assert.equal(body.result.structuredContent.error?.status, 400, verifier);
      assert.equal((body.result.structuredContent.error as Record<string, unknown>)?.invalid_field, 'verifier', verifier);
      assert.match(JSON.stringify(body.result.structuredContent), hint, verifier);
    }
    assert.equal(bridgeCalls.length, 0);
  });

  it('routes each enabled operation to the game and revision authorized for this turn', async () => {
    const { app, token, bridgeCalls, claims } = setup();
    const cases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['project_read', { action: 'get' }, 'get', {}],
      ['verify', { verifier: 'validate' }, 'validate', {}],
      ['verify', { verifier: 'compliance', params: { triage: true } }, 'compliance_audit', { triage: true }],
      ['project_write', { action: 'update_meta', title: 'Updated' }, 'update_meta', { title: 'Updated' }],
      ['project_write', { action: 'set_status', status: 'ready' }, 'set_status', { status: 'ready' }],
      ['studio_action', { action: 'search_game_props', params: { query: 'hover' } }, 'search_game_props', { query: 'hover' }],
      ['studio_action', { action: 'import_game_prop', params: { catalogId: 'opengame-kits:vehicles/drift_coupe', palette: 'ember' } }, 'import_game_prop', { catalogId: 'opengame-kits:vehicles/drift_coupe', palette: 'ember' }],
      ['studio_action', { action: 'customize', params: { subAction: 'get' } }, 'customize', { subAction: 'get' }],
      ['studio_action', { action: 'customize', params: { subAction: 'save', customization: { skinId: 'blue' }, shelfRevision: 'rev-42' } }, 'customize', { subAction: 'save', customization: { skinId: 'blue' }, shelfRevision: 'rev-42' }],
      ['studio_action', { action: 'capture_cover', params: { delayMs: 20 } }, 'capture_cover', { delayMs: 20 }],
      ['studio_action', { action: 'tune', params: { subAction: 'commit', patch: { speed: 2 } } }, 'tune', { action: 'commit', patch: { speed: 2 } }],
      ['publish', { target: 'local_market', action: 'publish' }, 'publish', {}],
    ];
    for (const [tool, args, op, expected] of cases) {
      const body = await callTool(app, token, 'opendesign_' + tool, { ...project, ...args });
      assert.notEqual(body.result.isError, true, JSON.stringify(body));
      assert.deepEqual(bridgeCalls.at(-1), {
        claims, call: { name: 'openmotion_game_' + op, revision: 'rev-42', args: { id: GAME_ID, ...expected } },
      });
    }
  });

  it('rejects unsupported studios, actions and nested identity overrides before dispatch', async () => {
    const { app, token, bridgeCalls } = setup();
    const invalid: Array<[string, Record<string, unknown>]> = [
      ['project_read', { action: 'get', studio: 'design' }],
      ['project_read', { action: 'list' }],
      ['project_write', { action: 'create' }],
      ['project_write', { action: 'update_meta', params: { id: 'another-game' } }],
      ['verify', { verifier: 'validate', params: { projectId: 'another-game' } }],
      ['verify', { verifier: 'compliance', params: { action: 'export' } }],
      ['studio_action', { action: 'export' }],
      ['studio_action', { action: 'tune', params: { subAction: 'get', action: 'commit' } }],
      ['publish', { target: 'cloud_web', action: 'publish' }],
    ];
    for (const [name, args] of invalid) {
      const body = await callTool(app, token, 'opendesign_' + name, { ...project, ...args });
      assert.equal(body.result.isError, true);
    }
    assert.equal(bridgeCalls.length, 0);
  });

  it('requires write scope for a tuning commit before entering the bridge', async () => {
    const { dispatcher, claims, bridgeCalls } = setup();
    const result = await dispatcher.dispatch('opendesign_studio_action', {
      ...project, action: 'tune', params: { subAction: 'commit', patch: { speed: 2 } },
    }, { supportsMcpAppsUi: false, shelfRevision: 'rev-42', auth: {
      workspaceId: claims.workspaceId, userId: claims.userId, role: 'editor', authMode: 'oidc', authMethod: 'pilot_turn',
      scopes: ['mcp:tools', 'projects:read'], pilotTurn: claims,
    } });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.structuredContent), /projects:write/);
    assert.equal(bridgeCalls.length, 0);
  });

  it('surfaces a bridge 503 as a retryable tool error', async () => {
    const error = Object.assign(new Error('Shelf revision rev-42 is not visible yet.'), { status: 503, code: 'SHELF_REVISION_PENDING' });
    const { app, token } = setup({ bridgeError: error });
    const body = await callTool(app, token, 'opendesign_verify', { ...project, verifier: 'validate' });
    assert.equal(body.result.isError, true);
    const payload = body.result.structuredContent.error!;
    assert.equal(payload.status, 503);
    assert.equal(payload.code, 'SHELF_REVISION_PENDING');
    assert.equal(payload.applied, false);
    assert.equal(payload.details?.retryable, true);
  });

  it('maps a bridge game error status and code to the tool error', async () => {
    const error = Object.assign(new Error('Game is locked.'), { status: 423, code: 'GAME_LOCKED' });
    const { app, token } = setup({ bridgeError: error });
    const body = await callTool(app, token, 'opendesign_project_write', { ...project, action: 'set_status', status: 'ready' });
    assert.equal(body.result.isError, true);
    assert.equal(body.result.structuredContent.error?.status, 423);
    assert.equal(body.result.structuredContent.error?.code, 'GAME_LOCKED');
  });
});
