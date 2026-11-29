import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  GameBackendSummary,
  GameCloudApiKeyScope,
  GameCloudUsageRange,
  GameTargetPlatform,
} from '../../shared/game-contract.ts';
import { GameCloudProviderError } from './contract.ts';
import {
  buildGameCloudComplianceCheck,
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
  listAiProviders,
  listCloudProviders,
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
  verifyProjectApiKey,
} from './index.ts';
import { handleGameCloudMcpHttp } from './mcp.ts';

function scopeForRoute(subPath: string, method: string): GameCloudApiKeyScope {
  if (subPath.startsWith('/storage')) return 'storage';
  if (subPath.startsWith('/secrets')) return 'secrets';
  if (subPath.startsWith('/api-keys')) return 'secrets';
  if (subPath.startsWith('/usage')) return 'usage';
  if (subPath.startsWith('/ai')) return 'ai';
  if (subPath.startsWith('/functions')) return 'functions';
  if (subPath.startsWith('/tables') || subPath.startsWith('/sql') || subPath.startsWith('/policies')) return 'db';
  if (subPath.startsWith('/mcp')) return 'mcp';
  void method;
  return 'os';
}

export async function gameCloudHttp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  gameId: string,
  gameDir: string,
  workspace: string,
  readBody: (req: IncomingMessage, maxBytes?: number) => Promise<any>,
  options?: {
    targetPlatform?: GameTargetPlatform;
    playableAd?: boolean;
    multiplayer?: boolean;
    onConfigSynced?: (summary: GameBackendSummary) => Promise<void>;
  },
): Promise<boolean> {
  const prefix = new RegExp(`^/(?:api|motion-api)/games/${gameId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/backend(?=/|$)`);
  const match = prefix.exec(url.pathname);
  if (!match) return false;
  const subPath = url.pathname.slice(match[0].length) || '/';

  const json = (status: number, data: unknown) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
    return true;
  };

  try {
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const bearerMatch = /^Bearer\s+(om_cloud_\S+)$/i.exec(authHeader);
    let bearerVerified = false;
    let verifiedKeyScopes: GameCloudApiKeyScope[] | null = null;

    const assertScopeIfExternal = async (scope: GameCloudApiKeyScope) => {
      if (!bearerMatch) return;
      const verified = await verifyProjectApiKey(workspace, gameId, bearerMatch[1]!, scope);
      if (!verified) {
        throw new GameCloudProviderError('Invalid or revoked project Cloud API key', 401, 'UNAUTHORIZED');
      }
      bearerVerified = true;
      verifiedKeyScopes = verified.scopes;
    };

    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      if (!bearerMatch) {
        throw new GameCloudProviderError('Invalid project Cloud Bearer token format', 401, 'UNAUTHORIZED');
      }
      if (!subPath.startsWith('/mcp')) {
        await assertScopeIfExternal(scopeForRoute(subPath, req.method || 'GET'));
      }
    }

    const host = req.headers.host || '';
    const sameHostOrigin = (() => {
      if (!req.headers.origin) return false;
      try {
        return new URL(req.headers.origin).host === host;
      } catch {
        return false;
      }
    })();
    if (req.headers.origin && !sameHostOrigin && !bearerMatch && !bearerVerified) {
      throw new GameCloudProviderError('Cross-origin Cloud access requires a valid project API key', 403, 'FORBIDDEN');
    }

    if (subPath === '/status' && req.method === 'GET') {
      const summary = await readGameCloudSummary(gameDir, workspace, gameId);
      return json(200, { ...summary, providers: listCloudProviders(), aiProviders: listAiProviders() });
    }

    if (subPath === '/enable' && req.method === 'POST') {
      if (options?.playableAd || options?.targetPlatform === 'playable') {
        throw new GameCloudProviderError('Playable ads forbid backend network calls', 409, 'PLAYABLE_AD_LOCKED');
      }
      const body = await readBody(req, 64 * 1024);
      const summary = await enableGameCloud(gameDir, gameId, workspace, {
        ...(body ?? {}),
        targetPlatform: options?.targetPlatform,
      });
      if (options?.onConfigSynced) await options.onConfigSynced(summary);
      return json(200, summary);
    }

    if (subPath === '/config' && req.method === 'PATCH') {
      const body = await readBody(req, 64 * 1024);
      const isPlayable = options?.playableAd || options?.targetPlatform === 'playable';
      const caps = body?.capabilities && typeof body.capabilities === 'object' ? body.capabilities : null;
      const enablesNetwork = (body?.provider && body.provider !== 'none')
        || body?.ai?.enabled === true
        || body?.multiplayer?.enabled === true
        || Boolean(
          caps && (
            caps.auth === true
            || caps.database === true
            || caps.functions === true
            || caps.leaderboard === true
            || caps.realtime === true
            || caps.multiplayer === true
            || caps.ai === true
          ),
        );
      if (isPlayable && enablesNetwork) {
        throw new GameCloudProviderError('Playable ads forbid backend, multiplayer, or AI network calls', 409, 'PLAYABLE_AD_LOCKED');
      }
      const summary = await updateGameCloudConfig(gameDir, gameId, workspace, {
        ...(body ?? {}),
        targetPlatform: options?.targetPlatform,
      });
      if (options?.onConfigSynced) await options.onConfigSynced(summary);
      return json(200, summary);
    }

    if (subPath === '/runtime/start' && req.method === 'POST') {
      const summary = await startGameCloudRuntime(gameDir, gameId, workspace, options?.targetPlatform);
      return json(200, summary);
    }

    if (subPath === '/runtime/stop' && req.method === 'POST') {
      const summary = await stopGameCloudRuntime(gameDir, gameId, workspace, options?.targetPlatform);
      return json(200, summary);
    }

    if (subPath === '/runtime/reset' && req.method === 'POST') {
      const summary = await resetGameCloudRuntime(gameDir, gameId, workspace, options?.targetPlatform);
      return json(200, summary);
    }

    if (subPath === '/check' && req.method === 'GET') {
      return json(200, await buildGameCloudComplianceCheck(gameDir, workspace, gameId, {
        playableAd: options?.playableAd,
        targetPlatform: options?.targetPlatform,
        multiplayer: options?.multiplayer,
      }));
    }

    if (subPath === '/tables' && req.method === 'GET') {
      return json(200, await inspectGameCloudTables(gameDir, workspace, gameId));
    }

    if (subPath === '/sql' && req.method === 'POST') {
      const body = await readBody(req, 256 * 1024);
      const sql = typeof body?.sql === 'string' ? body.sql : (typeof body?.query === 'string' ? body.query : '');
      return json(200, await executeGameCloudSql(gameDir, workspace, gameId, sql));
    }

    if (subPath === '/policies' && req.method === 'GET') {
      return json(200, await listGameCloudRlsPolicies(gameDir, workspace, gameId));
    }

    if (subPath === '/functions/invoke' && req.method === 'POST') {
      const body = await readBody(req, 32 * 1024);
      const slug = typeof body?.slug === 'string' ? body.slug : '';
      if (!slug) throw new GameCloudProviderError('Function slug is required', 400, 'MISSING_FUNCTION_SLUG');
      return json(200, await invokeGameCloudFunction(gameDir, workspace, gameId, slug, body?.payload));
    }

    if ((subPath === '/push' || subPath === '/supabase/push') && req.method === 'POST') {
      return json(200, await pushGameCloudRemote(gameDir, workspace, gameId));
    }

    // Storage buckets & objects
    if (subPath === '/storage/buckets' && req.method === 'GET') {
      return json(200, { buckets: await listStorageBuckets(gameDir) });
    }
    if (subPath === '/storage/buckets' && req.method === 'POST') {
      const body = await readBody(req, 32 * 1024);
      const bucket = await createStorageBucket(gameDir, {
        name: String(body?.name || ''),
        public: typeof body?.public === 'boolean' ? body.public : true,
        maxFileSizeMb: typeof body?.maxFileSizeMb === 'number' ? body.maxFileSizeMb : undefined,
      });
      return json(201, bucket);
    }
    if (subPath.startsWith('/storage/buckets/') && req.method === 'DELETE') {
      const bucketName = decodeURIComponent(subPath.slice('/storage/buckets/'.length));
      return json(200, await deleteStorageBucket(gameDir, bucketName));
    }
    if (subPath === '/storage/objects' && req.method === 'GET') {
      const bucket = url.searchParams.get('bucket') || '';
      const prefixParam = url.searchParams.get('prefix') || '';
      return json(200, await listStorageObjects(gameDir, bucket, prefixParam));
    }
    if (subPath === '/storage/objects' && req.method === 'POST') {
      const body = await readBody(req, 8 * 1024 * 1024);
      const bucket = String(body?.bucket || '');
      if (body?.kind === 'folder') {
        return json(201, await createStorageFolder(gameDir, bucket, String(body?.path || '')));
      }
      return json(201, await uploadStorageObject(gameDir, bucket, {
        path: String(body?.path || ''),
        contentText: typeof body?.contentText === 'string' ? body.contentText : undefined,
        contentBase64: typeof body?.contentBase64 === 'string' ? body.contentBase64 : undefined,
        mimeType: typeof body?.mimeType === 'string' ? body.mimeType : undefined,
      }));
    }
    if (subPath === '/storage/object' && req.method === 'GET') {
      const bucket = url.searchParams.get('bucket') || '';
      const objPath = url.searchParams.get('path') || '';
      const obj = await readStorageObject(gameDir, bucket, objPath);
      res.writeHead(200, {
        'Content-Type': obj.mimeType,
        'Content-Length': obj.size,
        'Cache-Control': 'no-store',
      });
      res.end(obj.data);
      return true;
    }
    if (subPath === '/storage/objects' && req.method === 'DELETE') {
      const bucket = url.searchParams.get('bucket') || '';
      const objPath = url.searchParams.get('path') || '';
      return json(200, await deleteStorageObject(gameDir, bucket, objPath));
    }

    // Secrets vault
    if (subPath === '/secrets' && req.method === 'GET') {
      return json(200, { secrets: await listProjectSecrets(workspace, gameId) });
    }
    if ((subPath === '/secrets' || subPath === '/secrets/') && (req.method === 'PUT' || req.method === 'POST')) {
      const body = await readBody(req, 32 * 1024);
      return json(200, await setProjectSecret(workspace, gameId, String(body?.name || ''), String(body?.value || '')));
    }
    if (subPath.startsWith('/secrets/') && req.method === 'DELETE') {
      const secretName = decodeURIComponent(subPath.slice('/secrets/'.length));
      return json(200, await deleteProjectSecret(workspace, gameId, secretName));
    }

    // Scoped Project API Keys
    if (subPath === '/api-keys' && req.method === 'GET') {
      return json(200, { keys: await listProjectApiKeys(workspace, gameId) });
    }
    if (subPath === '/api-keys' && req.method === 'POST') {
      const body = await readBody(req, 32 * 1024);
      const requestedScopes = Array.isArray(body?.scopes) ? body.scopes : undefined;
      if (verifiedKeyScopes) {
        const effectiveRequested = requestedScopes && requestedScopes.length ? requestedScopes : verifiedKeyScopes;
        const escalated = effectiveRequested.filter((s: unknown) => !verifiedKeyScopes!.includes(s as GameCloudApiKeyScope));
        if (escalated.length > 0) {
          throw new GameCloudProviderError(
            `Caller API key cannot mint scopes it does not hold: ${escalated.join(', ')}`,
            403,
            'API_KEY_SCOPE_ESCALATION',
          );
        }
      }
      return json(201, await createProjectApiKey(workspace, gameId, {
        label: typeof body?.label === 'string' ? body.label : undefined,
        scopes: requestedScopes ?? (verifiedKeyScopes ? [...verifiedKeyScopes] : undefined),
      }));
    }
    if (subPath.startsWith('/api-keys/') && req.method === 'DELETE') {
      const keyId = decodeURIComponent(subPath.slice('/api-keys/'.length));
      return json(200, await revokeProjectApiKey(workspace, gameId, keyId));
    }

    // Usage, AI Invocation, OS & MCP
    if (subPath === '/usage' && req.method === 'GET') {
      const rawRange = url.searchParams.get('range');
      const range: GameCloudUsageRange = rawRange === '7d' || rawRange === '30d' ? rawRange : '24h';
      return json(200, await readGameCloudUsage(gameDir, gameId, range));
    }
    if (subPath === '/ai/invoke' && req.method === 'POST') {
      const body = await readBody(req, 64 * 1024);
      return json(200, await invokeGameCloudAi(gameDir, workspace, gameId, {
        prompt: String(body?.prompt || ''),
        runName: typeof body?.runName === 'string' ? body.runName : undefined,
        model: typeof body?.model === 'string' ? body.model : undefined,
        systemPrompt: typeof body?.systemPrompt === 'string' ? body.systemPrompt : undefined,
        maxTokens: typeof body?.maxTokens === 'number' ? body.maxTokens : undefined,
      }));
    }
    if (subPath === '/os/status' && req.method === 'GET') {
      return json(200, await readGameCloudOsStatus(gameDir, gameId, workspace));
    }
    if (subPath === '/mcp') {
      return handleGameCloudMcpHttp(req, res, {
        gameId,
        gameDir,
        workspace,
        authorizeScope: async scope => {
          if (bearerMatch) {
            const verified = await verifyProjectApiKey(workspace, gameId, bearerMatch[1]!, scope);
            if (!verified) {
              throw new GameCloudProviderError('Invalid or revoked project Cloud API key', 401, 'UNAUTHORIZED');
            }
          }
        },
      }, readBody);
    }

    return json(404, { error: `Unknown game cloud control-plane endpoint: ${subPath}` });
  } catch (error) {
    if (error instanceof GameCloudProviderError) {
      return json(error.status, { error: error.message, code: error.code });
    }
    return json(400, { error: error instanceof Error ? error.message : 'Game Cloud request failed' });
  }
}
