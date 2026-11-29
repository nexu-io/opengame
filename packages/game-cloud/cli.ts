import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameCloudApiKeyScope, GameCloudUsageRange } from '../../shared/game-contract.ts';
import { gameProjectsFor } from '../../game-projects.ts';
import { defaultDataDir } from '../../workspace.ts';
import {
  createProjectApiKey,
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
  listProjectApiKeys,
  listProjectSecrets,
  listStorageBuckets,
  listStorageObjects,
  pushGameCloudRemote,
  readGameCloudOsStatus,
  readGameCloudSummary,
  readGameCloudUsage,
  readStorageObject,
  resetGameCloudRuntime,
  revokeProjectApiKey,
  setProjectSecret,
  startGameCloudRuntime,
  stopGameCloudRuntime,
  updateGameCloudConfig,
  uploadStorageObject,
} from './index.ts';

type ParsedCli = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

function parseArgv(argv: string[]): ParsedCli {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function flagString(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === 'string' ? val : undefined;
}

export async function runGameCloudCli(
  argv: string[],
  io: { write?: (chunk: string) => void } = {},
): Promise<unknown> {
  const write = io.write ?? (chunk => process.stdout.write(chunk));
  const { positionals, flags } = parseArgv(argv);
  const [group = 'help', sub = '', ...rest] = positionals;

  if (group === 'help' || flags.help) {
    const help = {
      usage: 'npm run cloud -- <command> --game <gameId> [--workspace <dir>] [--json]',
      commands: [
        'status',
        'enable [--provider supabase-local|supabase|custom] [--url <url>] [--anon-key <key>]',
        'config [--provider supabase-local|supabase|custom] [--url <url>] [--anon-key <key>] [--pat <token>]',
        'push',
        'db tables | sql "<query>" | policies',
        'users list',
        'storage buckets | create-bucket <name> | delete-bucket <name> | ls <bucket> [prefix] | mkdir <bucket> <dir> | put <bucket> <remotePath> <localFile> | get <bucket> <path> | rm <bucket> <path>',
        'functions invoke <slug> [--payload <json>]',
        'ai status | invoke --prompt "<text>" [--model <id>]',
        'secrets list | set <NAME> <VALUE> | rm <NAME>',
        'keys list | create <label> [--scopes db,users,storage,ai,mcp] | revoke <keyId>',
        'os status | start | stop | reset',
        'usage [--range 24h|7d|30d]',
        'mcp-config [--origin http://127.0.0.1:55234]',
      ],
    };
    write(`${JSON.stringify(help, null, 2)}\n`);
    return help;
  }

  const gameId = flagString(flags, 'game') || process.env.OPENMOTION_CLOUD_GAME_ID;
  if (!gameId) {
    throw new Error('Missing required flag --game <gameId>');
  }
  const workspace = flagString(flags, 'workspace') || defaultDataDir;
  const service = gameProjectsFor(workspace);
  const { dir: gameDir } = await service.locate(gameId, true);

  let result: unknown;

  if (group === 'status') {
    result = await readGameCloudSummary(gameDir, workspace, gameId);
  } else if (group === 'enable') {
    const provider = flagString(flags, 'provider') as any;
    result = await enableGameCloud(gameDir, gameId, workspace, {
      ...(provider ? { provider } : {}),
      ...(flagString(flags, 'url') ? { projectUrl: flagString(flags, 'url') } : {}),
      ...(flagString(flags, 'anon-key') ? { anonKey: flagString(flags, 'anon-key') } : {}),
      ...(flagString(flags, 'pat') ? { managementToken: flagString(flags, 'pat') } : {}),
    });
  } else if (group === 'config') {
    const provider = flagString(flags, 'provider') as any;
    result = await updateGameCloudConfig(gameDir, gameId, workspace, {
      ...(provider ? { provider } : {}),
      ...(flagString(flags, 'url') ? { projectUrl: flagString(flags, 'url') } : {}),
      ...(flagString(flags, 'anon-key') ? { anonKey: flagString(flags, 'anon-key') } : {}),
      ...(flagString(flags, 'pat') ? { managementToken: flagString(flags, 'pat') } : {}),
    });
  } else if (group === 'push') {
    result = await pushGameCloudRemote(gameDir, workspace, gameId);
  } else if (group === 'db' && sub === 'tables') {
    result = await inspectGameCloudTables(gameDir, workspace, gameId);
  } else if (group === 'db' && sub === 'sql') {
    const query = flagString(flags, 'file')
      ? await readFile(String(flagString(flags, 'file')), 'utf8')
      : (flagString(flags, 'query') || rest.join(' '));
    result = await executeGameCloudSql(gameDir, workspace, gameId, query);
  } else if (group === 'db' && sub === 'policies') {
    result = await listGameCloudRlsPolicies(gameDir, workspace, gameId);
  } else if (group === 'users' && (sub === 'list' || !sub)) {
    const tables = await inspectGameCloudTables(gameDir, workspace, gameId);
    result = { players: tables.player_profiles };
  } else if (group === 'storage') {
    if (sub === 'buckets' || !sub) {
      result = { buckets: await listStorageBuckets(gameDir) };
    } else if (sub === 'create-bucket') {
      result = await createStorageBucket(gameDir, {
        name: rest[0] || '',
        public: flags.public === false ? false : true,
      });
    } else if (sub === 'delete-bucket') {
      result = await deleteStorageBucket(gameDir, rest[0] || '');
    } else if (sub === 'ls') {
      result = await listStorageObjects(gameDir, rest[0] || '', rest[1] || '');
    } else if (sub === 'mkdir') {
      result = await createStorageFolder(gameDir, rest[0] || '', rest[1] || '');
    } else if (sub === 'put') {
      const [bucket = '', remotePath = '', localFile = ''] = rest;
      const content = flagString(flags, 'text') !== undefined
        ? { contentText: String(flagString(flags, 'text')) }
        : { contentBase64: (await readFile(localFile)).toString('base64') };
      result = await uploadStorageObject(gameDir, bucket, { path: remotePath, ...content });
    } else if (sub === 'get') {
      const obj = await readStorageObject(gameDir, rest[0] || '', rest[1] || '');
      result = { path: obj.path, mimeType: obj.mimeType, size: obj.size, contentText: obj.data.toString('utf8') };
    } else if (sub === 'rm') {
      result = await deleteStorageObject(gameDir, rest[0] || '', rest[1] || '');
    } else {
      throw new Error(`Unknown storage subcommand "${sub}"`);
    }
  } else if (group === 'functions' && sub === 'invoke') {
    const slug = rest[0] || flagString(flags, 'slug') || '';
    const rawPayload = flagString(flags, 'payload');
    const payload = rawPayload ? JSON.parse(rawPayload) as Record<string, unknown> : undefined;
    result = await invokeGameCloudFunction(gameDir, workspace, gameId, slug, payload);
  } else if (group === 'ai') {
    if (sub === 'invoke') {
      result = await invokeGameCloudAi(gameDir, workspace, gameId, {
        prompt: flagString(flags, 'prompt') || rest.join(' '),
        model: flagString(flags, 'model'),
        runName: flagString(flags, 'run-name'),
      });
    } else {
      const [summary, usage] = await Promise.all([
        readGameCloudSummary(gameDir, workspace, gameId),
        readGameCloudUsage(gameDir, gameId, '24h'),
      ]);
      result = { ai: summary.ai, usage };
    }
  } else if (group === 'secrets') {
    if (sub === 'list' || !sub) result = { secrets: await listProjectSecrets(workspace, gameId) };
    else if (sub === 'set') result = await setProjectSecret(workspace, gameId, rest[0] || '', rest[1] || '');
    else if (sub === 'rm' || sub === 'delete') result = await deleteProjectSecret(workspace, gameId, rest[0] || '');
    else throw new Error(`Unknown secrets subcommand "${sub}"`);
  } else if (group === 'keys') {
    if (sub === 'list' || !sub) result = { keys: await listProjectApiKeys(workspace, gameId) };
    else if (sub === 'create') {
      const scopesRaw = flagString(flags, 'scopes');
      const scopes = scopesRaw
        ? scopesRaw.split(',').map(s => s.trim()).filter(Boolean) as GameCloudApiKeyScope[]
        : undefined;
      result = await createProjectApiKey(workspace, gameId, { label: rest[0] || 'CLI Key', scopes });
    } else if (sub === 'revoke') result = await revokeProjectApiKey(workspace, gameId, rest[0] || '');
    else throw new Error(`Unknown keys subcommand "${sub}"`);
  } else if (group === 'os') {
    if (sub === 'start') result = await startGameCloudRuntime(gameDir, gameId, workspace);
    else if (sub === 'stop') result = await stopGameCloudRuntime(gameDir, gameId, workspace);
    else if (sub === 'reset') result = await resetGameCloudRuntime(gameDir, gameId, workspace);
    else result = await readGameCloudOsStatus(gameDir, gameId, workspace);
  } else if (group === 'usage') {
    const rawRange = flagString(flags, 'range');
    const range: GameCloudUsageRange = rawRange === '7d' || rawRange === '30d' ? rawRange : '24h';
    result = await readGameCloudUsage(gameDir, gameId, range);
  } else if (group === 'mcp-config') {
    const origin = (flagString(flags, 'origin') || 'http://127.0.0.1:55234').replace(/\/+$/, '');
    const serverName = `openmotion-cloud-${gameId}`;
    result = {
      gameId,
      mcpServers: {
        [serverName]: {
          type: 'http',
          url: `${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`,
          headers: {
            Authorization: 'Bearer <YOUR_PROJECT_API_KEY>',
          },
        },
        [`${serverName}-stdio`]: {
          command: 'npm',
          args: ['run', 'cloud:mcp', '--', '--game', gameId, '--workspace', workspace],
        },
      },
    };
  } else {
    throw new Error(`Unknown command "${group}${sub ? ` ${sub}` : ''}"`);
  }

  write(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  void runGameCloudCli(process.argv.slice(2)).catch(err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
