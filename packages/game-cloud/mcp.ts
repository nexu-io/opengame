import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { GameCloudApiKeyScope, GameCloudUsageRange } from '../../shared/game-contract.ts';
import { GameCloudProviderError } from './contract.ts';
import {
  buildGameCloudComplianceCheck,
  createStorageBucket,
  createStorageFolder,
  deleteProjectSecret,
  deleteStorageBucket,
  deleteStorageObject,
  enableGameCloud,
  executeGameCloudSql,
  inspectGameCloudTables,
  invokeGameCloudAi,
  invokeGameCloudFunction,
  listGameCloudRlsPolicies,
  listProjectSecrets,
  listStorageBuckets,
  listStorageObjects,
  pushGameCloudRemote,
  readGameCloudOsStatus,
  readGameCloudSummary,
  readGameCloudUsage,
  readStorageObject,
  recordCloudUsage,
  resetGameCloudRuntime,
  setProjectSecret,
  startGameCloudRuntime,
  stopGameCloudRuntime,
  updateGameCloudConfig,
  uploadStorageObject,
} from './index.ts';

export type CloudMcpContext = {
  gameId: string;
  gameDir: string;
  workspace: string;
  authorizeScope?: (scope: GameCloudApiKeyScope) => Promise<void> | void;
};

export type CloudMcpToolDef = {
  name: string;
  description: string;
  scope: GameCloudApiKeyScope;
  inputSchema: Record<string, unknown>;
};

export const CLOUD_MCP_TOOLS: readonly CloudMcpToolDef[] = [
  {
    name: 'cloud_status',
    description: 'Read the bound project Cloud summary, capabilities, binding endpoints, storage stats, and runtime status.',
    scope: 'os',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'cloud_enable',
    description: 'Enable and initialize Cloud capabilities, provider credentials, AI config, and initial secrets for this project.',
    scope: 'os',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['supabase-local', 'supabase', 'custom'] },
        projectUrl: { type: 'string' },
        anonKey: { type: 'string' },
        managementToken: { type: 'string' },
        capabilities: { type: 'object' },
        ai: { type: 'object' },
        multiplayer: { type: 'object' },
        initialSecrets: { type: 'object', additionalProperties: { type: 'string' } },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'cloud_db_tables',
    description: 'Inspect database tables (player_profiles, game_saves, leaderboard_scores, game_runs, game_rooms) and schema SQL.',
    scope: 'db',
    inputSchema: {
      type: 'object',
      properties: {
        table: {
          type: 'string',
          enum: ['player_profiles', 'game_saves', 'leaderboard_scores', 'game_runs', 'game_rooms'],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_db_sql',
    description: 'Execute a SQL query or schema migration against the project bound Cloud database (Supabase Remote with PAT or running Local Supabase).',
    scope: 'db',
    inputSchema: {
      type: 'object',
      required: ['sql'],
      properties: {
        sql: { type: 'string', description: 'SQL query or migration statement to execute.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_db_policies',
    description: 'List Row-Level Security (RLS) policies for this project (live pg_policies when connected with PAT, otherwise parsed from migrations).',
    scope: 'db',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'cloud_config_update',
    description: 'Update Cloud provider, capability toggles (auth, database, storage, functions, ai, multiplayer), authProviders, or antiCheat thresholds.',
    scope: 'os',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['none', 'supabase-local', 'supabase', 'custom'] },
        projectUrl: { type: 'string' },
        anonKey: { type: 'string' },
        capabilities: { type: 'object' },
        authProviders: { type: 'array', items: { type: 'string' } },
        antiCheat: { type: 'object' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'cloud_push',
    description: 'Push SQL migrations and Edge Functions to the bound remote Supabase project using the locally stored Management PAT.',
    scope: 'os',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'cloud_users_list',
    description: 'List authenticated and guest player profiles bound to this project.',
    scope: 'users',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', enum: ['all', 'guest', 'registered'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_storage_buckets',
    description: 'List, create, or delete isolated object storage buckets for this project.',
    scope: 'storage',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'delete'] },
        name: { type: 'string' },
        public: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_storage_objects',
    description: 'List, mkdir, upload, read, or delete objects inside a project storage bucket.',
    scope: 'storage',
    inputSchema: {
      type: 'object',
      required: ['action', 'bucket'],
      properties: {
        action: { type: 'string', enum: ['list', 'upload', 'mkdir', 'read', 'delete'] },
        bucket: { type: 'string' },
        path: { type: 'string' },
        contentText: { type: 'string' },
        contentBase64: { type: 'string' },
        mimeType: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_functions_invoke',
    description: 'Invoke a server-side Edge Function bound to this project (e.g. start-game-run, submit-score-verify).',
    scope: 'functions',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        slug: { type: 'string' },
        payload: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_ai_config',
    description: 'Read or update project AI Gateway provider, models, and monthly credit cap.',
    scope: 'ai',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['get', 'update'] },
        enabled: { type: 'boolean' },
        provider: { type: 'string', enum: ['none', 'openmotion-managed', 'edge-proxy', 'custom'] },
        gatewayUrl: { type: 'string' },
        allowedModels: { type: 'array', items: { type: 'string' } },
        creditLimit: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_ai_invoke',
    description: 'Invoke a metered AI Gateway request for this project and record credits and latency.',
    scope: 'ai',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string' },
        runName: { type: 'string' },
        model: { type: 'string' },
        systemPrompt: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_secrets_manage',
    description: 'List secret names/masked values, set, or delete project secrets (raw secret values are never returned on list).',
    scope: 'secrets',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'set', 'delete'] },
        name: { type: 'string' },
        value: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_os_status',
    description: 'Inspect isolated OS/runtime ports and tools or start/stop/reset the local backend stack.',
    scope: 'os',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start', 'stop', 'reset'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cloud_usage_summary',
    description: 'Read project usage metrics across Database, Storage, Edge Functions, MCP calls, and AI credits.',
    scope: 'usage',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['24h', '7d', '30d'] },
      },
      additionalProperties: false,
    },
  },
];

export async function dispatchCloudMcpTool(
  name: string,
  args: Record<string, unknown> = {},
  ctx: CloudMcpContext,
): Promise<unknown> {
  const toolDef = CLOUD_MCP_TOOLS.find(t => t.name === name);
  if (!toolDef) {
    throw new GameCloudProviderError(`Unknown Cloud MCP tool "${name}"`, 404, 'UNKNOWN_MCP_TOOL');
  }
  if (ctx.authorizeScope) {
    await ctx.authorizeScope(toolDef.scope);
  }
  const { gameDir, gameId, workspace } = ctx;
  await recordCloudUsage(gameDir, { mcpCalls: 1 }).catch(() => {});

  switch (name) {
    case 'cloud_status': {
      const [summary, compliance] = await Promise.all([
        readGameCloudSummary(gameDir, workspace, gameId),
        buildGameCloudComplianceCheck(gameDir, workspace, gameId),
      ]);
      return { summary, compliance };
    }
    case 'cloud_enable':
      return enableGameCloud(gameDir, gameId, workspace, args as any);
    case 'cloud_db_tables': {
      const snapshot = await inspectGameCloudTables(gameDir, workspace, gameId);
      const table = typeof args.table === 'string' ? args.table : undefined;
      if (table && table in snapshot) {
        return { table, rows: (snapshot as Record<string, unknown>)[table], liveConnected: snapshot.liveConnected };
      }
      return snapshot;
    }
    case 'cloud_db_sql':
      return executeGameCloudSql(gameDir, workspace, gameId, String(args.sql ?? args.query ?? ''));
    case 'cloud_db_policies':
      return listGameCloudRlsPolicies(gameDir, workspace, gameId);
    case 'cloud_config_update':
      return updateGameCloudConfig(gameDir, gameId, workspace, args as any);
    case 'cloud_push':
      return pushGameCloudRemote(gameDir, workspace, gameId);
    case 'cloud_users_list': {
      const snapshot = await inspectGameCloudTables(gameDir, workspace, gameId);
      const filter = args.filter === 'guest' || args.filter === 'registered' ? args.filter : 'all';
      const users = snapshot.player_profiles.filter(u => {
        if (filter === 'guest') return u.isAnonymous;
        if (filter === 'registered') return !u.isAnonymous;
        return true;
      });
      return { total: users.length, filter, users };
    }
    case 'cloud_storage_buckets': {
      const action = String(args.action || 'list');
      if (action === 'list') return { buckets: await listStorageBuckets(gameDir) };
      if (action === 'create') {
        return createStorageBucket(gameDir, {
          name: String(args.name || ''),
          public: typeof args.public === 'boolean' ? args.public : true,
        });
      }
      if (action === 'delete') return deleteStorageBucket(gameDir, String(args.name || ''));
      throw new GameCloudProviderError(`Unsupported bucket action "${action}"`, 400, 'INVALID_ACTION');
    }
    case 'cloud_storage_objects': {
      const action = String(args.action || 'list');
      const bucket = String(args.bucket || '');
      if (action === 'list') {
        return listStorageObjects(gameDir, bucket, typeof args.path === 'string' ? args.path : '');
      }
      if (action === 'mkdir') {
        return createStorageFolder(gameDir, bucket, String(args.path || ''));
      }
      if (action === 'upload') {
        return uploadStorageObject(gameDir, bucket, {
          path: String(args.path || ''),
          contentText: typeof args.contentText === 'string' ? args.contentText : undefined,
          contentBase64: typeof args.contentBase64 === 'string' ? args.contentBase64 : undefined,
          mimeType: typeof args.mimeType === 'string' ? args.mimeType : undefined,
        });
      }
      if (action === 'read') {
        const obj = await readStorageObject(gameDir, bucket, String(args.path || ''));
        const isText = obj.mimeType.startsWith('text/') || obj.mimeType === 'application/json' || obj.mimeType === 'image/svg+xml';
        return {
          path: obj.path,
          mimeType: obj.mimeType,
          size: obj.size,
          ...(isText ? { contentText: obj.data.toString('utf8') } : { contentBase64: obj.data.toString('base64') }),
        };
      }
      if (action === 'delete') {
        return deleteStorageObject(gameDir, bucket, String(args.path || ''));
      }
      throw new GameCloudProviderError(`Unsupported storage object action "${action}"`, 400, 'INVALID_ACTION');
    }
    case 'cloud_functions_invoke':
      return invokeGameCloudFunction(
        gameDir,
        workspace,
        gameId,
        String(args.slug || ''),
        args.payload && typeof args.payload === 'object' ? args.payload as Record<string, unknown> : undefined,
      );
    case 'cloud_ai_config': {
      const action = String(args.action || 'get');
      if (action === 'get') {
        const summary = await readGameCloudSummary(gameDir, workspace, gameId);
        return { ai: summary.ai, aiCreditLimit: summary.ai?.quota?.monthlyCreditCap ?? 1000 };
      }
      return updateGameCloudConfig(gameDir, gameId, workspace, {
        ai: {
          ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
          ...(typeof args.provider === 'string' ? { provider: args.provider as any } : {}),
          ...(typeof args.gatewayUrl === 'string' ? { gatewayUrl: args.gatewayUrl } : {}),
          ...(Array.isArray(args.allowedModels) ? { allowedModels: args.allowedModels.map(String) } : {}),
        },
        ...(typeof args.creditLimit === 'number' ? { aiCreditLimit: args.creditLimit } : {}),
      });
    }
    case 'cloud_ai_invoke':
      return invokeGameCloudAi(gameDir, workspace, gameId, {
        prompt: String(args.prompt || ''),
        runName: typeof args.runName === 'string' ? args.runName : undefined,
        model: typeof args.model === 'string' ? args.model : undefined,
        systemPrompt: typeof args.systemPrompt === 'string' ? args.systemPrompt : undefined,
      });
    case 'cloud_secrets_manage': {
      const action = String(args.action || 'list');
      if (action === 'list') return { secrets: await listProjectSecrets(workspace, gameId) };
      if (action === 'set') return setProjectSecret(workspace, gameId, String(args.name || ''), String(args.value || ''));
      if (action === 'delete') return deleteProjectSecret(workspace, gameId, String(args.name || ''));
      throw new GameCloudProviderError(`Unsupported secrets action "${action}"`, 400, 'INVALID_ACTION');
    }
    case 'cloud_os_status': {
      const action = String(args.action || 'status');
      if (action === 'start') return startGameCloudRuntime(gameDir, gameId, workspace);
      if (action === 'stop') return stopGameCloudRuntime(gameDir, gameId, workspace);
      if (action === 'reset') return resetGameCloudRuntime(gameDir, gameId, workspace);
      return readGameCloudOsStatus(gameDir, gameId, workspace);
    }
    case 'cloud_usage_summary': {
      const range: GameCloudUsageRange = args.range === '7d' || args.range === '30d' ? args.range : '24h';
      return readGameCloudUsage(gameDir, gameId, range);
    }
    default:
      throw new GameCloudProviderError(`Unknown Cloud MCP tool "${name}"`, 404, 'UNKNOWN_MCP_TOOL');
  }
}

export async function handleCloudMcpRpcRequest(
  message: any,
  ctx: CloudMcpContext,
): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
  }
  const id = message.id;
  if (message.method === 'notifications/initialized' || id === undefined) {
    return null;
  }

  const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, msg: string) => ({ jsonrpc: '2.0', id, error: { code, message: msg } });

  try {
    switch (message.method) {
      case 'initialize':
        return reply({
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: {
            name: `openmotion-cloud-${ctx.gameId}`,
            version: '1.0.0',
          },
          meta: { gameId: ctx.gameId },
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: CLOUD_MCP_TOOLS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        });
      case 'tools/call': {
        const toolName = String(message.params?.name || '');
        const toolArgs = message.params?.arguments && typeof message.params.arguments === 'object'
          ? message.params.arguments as Record<string, unknown>
          : {};
        const data = await dispatchCloudMcpTool(toolName, toolArgs, ctx);
        return reply({
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
        });
      }
      case 'resources/list':
        return reply({
          resources: [
            {
              uri: `cloud://${ctx.gameId}/status`,
              name: `Cloud Status (${ctx.gameId})`,
              mimeType: 'application/json',
            },
            {
              uri: `cloud://${ctx.gameId}/usage`,
              name: `Cloud Usage (${ctx.gameId})`,
              mimeType: 'application/json',
            },
          ],
        });
      case 'resources/read': {
        const uri = String(message.params?.uri || '');
        if (uri === `cloud://${ctx.gameId}/status`) {
          if (ctx.authorizeScope) await ctx.authorizeScope('os');
          const summary = await readGameCloudSummary(ctx.gameDir, ctx.workspace, ctx.gameId);
          return reply({
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }],
          });
        }
        if (uri === `cloud://${ctx.gameId}/usage`) {
          if (ctx.authorizeScope) await ctx.authorizeScope('usage');
          const usage = await readGameCloudUsage(ctx.gameDir, ctx.gameId, '24h');
          return reply({
            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(usage, null, 2) }],
          });
        }
        return fail(-32002, `Resource not found: ${uri}`);
      }
      default:
        return fail(-32601, `Method not found: ${message.method}`);
    }
  } catch (err) {
    if (err instanceof GameCloudProviderError && err.status === 403) {
      return fail(-32003, err.message);
    }
    return fail(-32603, err instanceof Error ? err.message : 'Cloud MCP error');
  }
}

export async function handleGameCloudMcpHttp(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: CloudMcpContext,
  readBody: (req: IncomingMessage, maxBytes?: number) => Promise<any>,
): Promise<boolean> {
  const sendJson = (status: number, data: unknown) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
    return true;
  };

  if (req.method === 'GET') {
    return sendJson(200, {
      protocol: 'mcp',
      protocolVersion: '2025-03-26',
      gameId: ctx.gameId,
      tools: CLOUD_MCP_TOOLS.map(t => t.name),
      endpoint: `/motion-api/games/${encodeURIComponent(ctx.gameId)}/backend/mcp`,
    });
  }

  if (req.method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    if (Array.isArray(body)) {
      const results = (await Promise.all(body.map(item => handleCloudMcpRpcRequest(item, ctx))))
        .filter((entry): entry is Record<string, unknown> => entry !== null);
      return sendJson(200, results);
    }
    const result = await handleCloudMcpRpcRequest(body, ctx);
    if (result === null) {
      res.writeHead(202, { 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    return sendJson(200, result);
  }

  return sendJson(405, { error: 'Method not allowed on MCP endpoint' });
}

async function runStdioMcp() {
  const argv = process.argv.slice(2);
  let gameId = process.env.OPENMOTION_CLOUD_GAME_ID || '';
  let workspace = process.env.MOTION_DATA_DIR || '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--game' && argv[i + 1]) gameId = argv[++i]!;
    else if (argv[i] === '--workspace' && argv[i + 1]) workspace = argv[++i]!;
  }
  if (!gameId) {
    process.stderr.write('Usage: npm run cloud:mcp -- --game <gameId> [--workspace <dir>]\n');
    process.exit(1);
  }
  const [{ defaultDataDir }, { gameProjectsFor }] = await Promise.all([
    import('../../workspace.ts'),
    import('../../game-projects.ts'),
  ]);
  const resolvedWorkspace = workspace || defaultDataDir;
  const service = gameProjectsFor(resolvedWorkspace);
  const { dir } = await service.locate(gameId, true);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      const reply = await handleCloudMcpRpcRequest(msg, { gameId, gameDir: dir, workspace: resolvedWorkspace });
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' },
      })}\n`);
    }
  }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  void runStdioMcp();
}
