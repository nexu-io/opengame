/**
 * Standalone, decoupled per-game Cloud & Multiplayer backend control-plane module.
 *
 * Keeps OpenMotion's main codebase independent of game backend implementations:
 * each game stores its own manifest, isolated Supabase workdir, migrations, and
 * Edge Functions under `<gameDir>/backend/`, while runtime API requests flow
 * directly from GameBridge to the configured Supabase/Custom cloud endpoint.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  GameBackendCheckItem,
  GameBackendCheckReport,
  GameBackendConfigPatch,
  GameBackendSummary,
  GameCloudRuntimeStatus,
  GameTargetPlatform,
} from '../../shared/game-contract.ts';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_ANTI_CHEAT_CONFIG,
  DEFAULT_BACKEND_CAPABILITIES,
  DEFAULT_MULTIPLAYER_CONFIG,
  GameCloudProviderError,
  normalizeAiConfig,
  normalizeAntiCheatConfig,
  normalizeAuthProviders,
  normalizeBackendCapabilities,
  normalizeBackendProvider,
  normalizeCustomConfig,
  normalizeMultiplayerConfig,
  type AiProviderAdapter,
  type CloudProviderAdapter,
  type GameCloudManifest,
  type GameCloudTablesSnapshot,
} from './contract.ts';
import { getAiProvider, listAiProviders, registerAiProvider } from './ai-registry.ts';
import {
  BACKEND_DIR,
  collectClientFilesForScan,
  defaultCloudManifest,
  ensureGameBridgeSdk,
  ensureIsolatedSupabaseFiles,
  readGameCloudManifest,
  readSupabasePat,
  resolveGameMigrationPath,
  saveSupabasePat,
  scanClientSecrets,
  serializeGameCloudOp,
  writeGameCloudManifest,
} from './isolation.ts';
import { setSupabaseCliExecutorForTests } from './providers/supabase-cli.ts';
import {
  executeSupabaseManagementSql,
  listSupabaseRlsPolicies,
  parseRlsPoliciesFromSql,
  parseSupabaseProjectRef,
  validateSupabaseUrl,
  type CloudRlsPolicyItem,
  type CloudSqlQueryResult,
} from './providers/supabase-protocol.ts';
import {
  CORE_FUNCTIONS,
  CORE_TABLES,
  DEFAULT_MIGRATION_SQL,
  DEFAULT_MULTIPLAYER_MIGRATION_SQL,
  MULTIPLAYER_TABLES,
} from './providers/supabase-templates.ts';
import { getCloudProvider, listCloudProviders, registerCloudProvider } from './registry.ts';
import {
  createProjectApiKey,
  deleteProjectSecret,
  getVaultCounts,
  listProjectApiKeys,
  listProjectSecrets,
  readProjectSecretsMap,
  revokeProjectApiKey,
  setProjectSecret,
  setProjectSecretsBatch,
  verifyProjectApiKey,
} from './secrets.ts';
import {
  createStorageBucket,
  createStorageFolder,
  deleteStorageBucket,
  deleteStorageObject,
  ensureStorageDir,
  getStorageStats,
  listStorageBuckets,
  listStorageObjects,
  readStorageObject,
  uploadStorageObject,
} from './storage.ts';
import { readCloudUsageSummary, recordAiActivity, recordCloudUsage } from './usage.ts';
import { readGameCloudOsStatus } from './os.ts';

export { gameCloudHttp } from './http.ts';
export { BACKEND_DIR, readGameCloudManifest, readSupabasePat, saveSupabasePat, scanClientSecrets };
export {
  GameCloudProviderError,
  registerCloudProvider,
  getCloudProvider,
  listCloudProviders,
  registerAiProvider,
  getAiProvider,
  listAiProviders,
  setSupabaseCliExecutorForTests,
};
export { parseSupabaseProjectRef, validateSupabaseUrl };
export {
  createProjectApiKey,
  deleteProjectSecret,
  listProjectApiKeys,
  listProjectSecrets,
  readProjectSecretsMap,
  revokeProjectApiKey,
  setProjectSecret,
  setProjectSecretsBatch,
  verifyProjectApiKey,
};
export {
  createStorageBucket,
  createStorageFolder,
  deleteStorageBucket,
  deleteStorageObject,
  listStorageBuckets,
  listStorageObjects,
  readStorageObject,
  uploadStorageObject,
};
export { readCloudUsageSummary, recordAiActivity, recordCloudUsage };
export { readGameCloudOsStatus };
export type { AiProviderAdapter, CloudProviderAdapter, GameCloudManifest, GameCloudTablesSnapshot };

function tablesListFor(manifest: GameCloudManifest): string[] {
  if (manifest.provider === 'none') return [];
  return manifest.multiplayer.enabled || manifest.capabilities.multiplayer
    ? [...CORE_TABLES, ...MULTIPLAYER_TABLES]
    : [...CORE_TABLES];
}

async function summarizeManifest(
  gameDir: string,
  workspace: string,
  manifest: GameCloudManifest,
  hasPat: boolean,
  runtime?: GameCloudRuntimeStatus,
  counts?: GameBackendSummary['counts'],
): Promise<GameBackendSummary> {
  const provider = manifest.provider;
  const [storageStats, vaultCounts] = await Promise.all([
    getStorageStats(gameDir).catch(() => ({ buckets: [], bucketCount: 0, fileCount: 0, totalBytes: 0 })),
    getVaultCounts(workspace, manifest.gameId).catch(() => ({ secretCount: 0, activeKeyCount: 0 })),
  ]);
  return {
    provider,
    ...(manifest.supabase?.projectUrl ? { projectUrl: manifest.supabase.projectUrl } : {}),
    ...(manifest.supabase?.projectRef ? { projectRef: manifest.supabase.projectRef } : { projectRef: manifest.projectSlug }),
    anonKeyConfigured: Boolean(manifest.supabase?.anonKey),
    hasManagementToken: hasPat,
    authProviders: [...manifest.authProviders],
    capabilities: { ...manifest.capabilities },
    antiCheat: { ...manifest.antiCheat },
    ...(manifest.custom ? { custom: { ...manifest.custom } } : {}),
    multiplayer: { ...manifest.multiplayer },
    ai: { ...manifest.ai },
    storage: {
      buckets: storageStats.buckets,
      totalBytes: storageStats.totalBytes,
      fileCount: storageStats.fileCount,
    },
    secretsCount: vaultCounts.secretCount,
    binding: {
      gameId: manifest.gameId,
      projectSlug: manifest.projectSlug,
      activeKeyCount: vaultCounts.activeKeyCount,
      secretCount: vaultCounts.secretCount,
      mcpHttpPath: `/motion-api/games/${encodeURIComponent(manifest.gameId)}/backend/mcp`,
      cliCommand: `npm run cloud -- status --game ${manifest.gameId}`,
    },
    isolationDir: BACKEND_DIR,
    ...(runtime ? { runtime } : {}),
    rlsEnabled: manifest.rlsEnabled,
    tables: tablesListFor(manifest),
    functions: provider === 'none' ? [] : [...CORE_FUNCTIONS],
    ...(counts ? { counts } : {}),
    updatedAt: manifest.updatedAt,
  };
}

async function writeClientConfigFile(
  gameDir: string,
  manifest: GameCloudManifest,
  runtimeInfo: { status: GameCloudRuntimeStatus; publicUrl?: string; publicKey?: string },
  targetPlatform?: GameTargetPlatform,
): Promise<void> {
  const adapter = getCloudProvider(manifest.provider);
  const aiAdapter = getAiProvider(manifest.ai?.provider);
  const configObj = {
    ...adapter.buildClientConfig(
      manifest,
      runtimeInfo.status,
      { apiUrl: runtimeInfo.publicUrl, anonKey: runtimeInfo.publicKey },
      targetPlatform,
    ),
    ai: aiAdapter.buildClientAiConfig(manifest),
  };
  const target = path.join(gameDir, 'sdk', 'game-config.js');
  await mkdir(path.dirname(target), { recursive: true });
  const content = `// Public client backend configuration generated by OpenMotion (never place secret keys here).\nexport const gameBackendConfig = ${JSON.stringify(configObj, null, 2)};\n`;
  await writeFile(target, content, 'utf8');
}

export async function readGameCloudSummary(
  gameDir: string,
  workspace: string,
  fallbackGameId?: string,
): Promise<GameBackendSummary> {
  const gameId = fallbackGameId || path.basename(gameDir);
  const manifest = await readGameCloudManifest(gameDir, gameId);
  const hasPat = Boolean(await readSupabasePat(workspace));
  if (!manifest) {
    const empty = defaultCloudManifest(gameId, { provider: 'none' });
    return summarizeManifest(gameDir, workspace, empty, hasPat, {
      state: 'not_applicable',
      isolatedWorkdir: BACKEND_DIR,
      projectId: empty.projectSlug,
    });
  }
  const adapter = getCloudProvider(manifest.provider);
  const { status } = await adapter.getRuntimeStatus({ gameDir, manifest });
  let counts: GameBackendSummary['counts'];
  if (manifest.provider !== 'none' && status.state === 'running' && adapter.inspectTables) {
    try {
      const snapshot = await adapter.inspectTables({ gameDir, workspace, manifest, readPat: readSupabasePat });
      if (snapshot.liveConnected !== false) {
        counts = {
          players: snapshot.player_profiles.length,
          saves: snapshot.game_saves.length,
          leaderboard: snapshot.leaderboard_scores.length,
          runs: snapshot.game_runs.length,
        };
      }
    } catch {
      // Keep counts undefined when table inspection is unavailable.
    }
  }
  return summarizeManifest(gameDir, workspace, manifest, hasPat, status, counts);
}

export async function enableGameCloud(
  gameDir: string,
  gameId: string,
  workspace: string,
  input: GameBackendConfigPatch & { targetPlatform?: GameTargetPlatform } = {},
): Promise<GameBackendSummary> {
  return serializeGameCloudOp(gameDir, async () => {
    const existing = await readGameCloudManifest(gameDir, gameId);
    const requestedProvider = input.provider ? normalizeBackendProvider(input.provider) : undefined;
    const provider = requestedProvider && requestedProvider !== 'none'
      ? requestedProvider
      : (existing?.provider && existing.provider !== 'none' ? existing.provider : 'supabase-local');

    if (typeof input.managementToken === 'string') {
      await saveSupabasePat(workspace, input.managementToken);
    }
    if (input.initialSecrets && typeof input.initialSecrets === 'object') {
      await setProjectSecretsBatch(workspace, gameId, input.initialSecrets);
    }

    const urlInfo: { projectUrl?: string; projectRef?: string } = input.projectUrl
      ? validateSupabaseUrl(input.projectUrl, { allowLoopback: true })
      : existing?.supabase?.projectUrl
        ? { projectUrl: existing.supabase.projectUrl, projectRef: existing.supabase.projectRef }
        : {};
    const anonKey = typeof input.anonKey === 'string' && input.anonKey.trim()
      ? input.anonKey.trim()
      : existing?.supabase?.anonKey;

    const nextMultiplayer = normalizeMultiplayerConfig(
      input.multiplayer,
      existing?.multiplayer ?? DEFAULT_MULTIPLAYER_CONFIG,
    );
    const aiInput = typeof input.aiCreditLimit === 'number'
      ? {
          ...(input.ai ?? {}),
          quota: {
            ...(input.ai?.quota ?? existing?.ai?.quota ?? {}),
            monthlyCreditCap: input.aiCreditLimit,
          },
        }
      : input.ai;
    const nextAi = normalizeAiConfig(aiInput, existing?.ai ?? DEFAULT_AI_CONFIG);
    const nextCapabilities = normalizeBackendCapabilities(
      {
        ...(input.capabilities ?? {}),
        ...(nextMultiplayer.enabled ? { realtime: true, multiplayer: true } : {}),
        ...(nextAi.enabled ? { ai: true } : {}),
      },
      existing?.capabilities ?? DEFAULT_BACKEND_CAPABILITIES,
    );

    // When remixing copies backend/cloud.manifest.json from another game, regenerate projectSlug and ports for the new gameId.
    const existingBase = existing && existing.gameId !== gameId
      ? (() => {
          const { projectSlug: _discardSlug, ports: _discardPorts, gameId: _discardId, ...rest } = existing;
          return rest;
        })()
      : (existing ?? {});

    const nextManifest = defaultCloudManifest(gameId, {
      ...existingBase,
      provider,
      authProviders: input.authProviders
        ? normalizeAuthProviders(input.authProviders)
        : (existing?.authProviders ?? ['anonymous', 'email_password']),
      capabilities: nextCapabilities,
      antiCheat: normalizeAntiCheatConfig(
        input.antiCheat,
        existing?.antiCheat ?? DEFAULT_ANTI_CHEAT_CONFIG,
      ),
      multiplayer: nextMultiplayer,
      ai: nextAi,
      supabase: urlInfo.projectUrl || anonKey
        ? {
            ...(urlInfo.projectUrl ? { projectUrl: urlInfo.projectUrl } : {}),
            ...(urlInfo.projectRef ? { projectRef: urlInfo.projectRef } : {}),
            ...(anonKey ? { anonKey } : {}),
          }
        : undefined,
      custom: normalizeCustomConfig(input.custom, existing?.custom),
      rlsEnabled: provider !== 'custom',
      updatedAt: new Date().toISOString(),
    });

    const adapter = getCloudProvider(provider);
    const aiAdapter = getAiProvider(nextManifest.ai.provider);
    adapter.validateConfig(nextManifest);
    aiAdapter.validateConfig(nextManifest);
    await writeGameCloudManifest(gameDir, nextManifest);
    await ensureGameBridgeSdk(gameDir);
    await ensureIsolatedSupabaseFiles(gameDir, nextManifest);
    if (nextCapabilities.storage !== false) {
      await ensureStorageDir(gameDir);
    }
    const runtimeInfo = await adapter.getRuntimeStatus({ gameDir, manifest: nextManifest });
    await writeClientConfigFile(gameDir, nextManifest, runtimeInfo, input.targetPlatform);
    const hasPat = Boolean(await readSupabasePat(workspace));
    return summarizeManifest(gameDir, workspace, nextManifest, hasPat, runtimeInfo.status);
  });
}

export async function updateGameCloudConfig(
  gameDir: string,
  gameId: string,
  workspace: string,
  patch: GameBackendConfigPatch & { targetPlatform?: GameTargetPlatform },
): Promise<GameBackendSummary> {
  return serializeGameCloudOp(gameDir, async () => {
    if (patch.managementToken !== undefined) {
      await saveSupabasePat(workspace, patch.managementToken);
    }
    if (patch.initialSecrets && typeof patch.initialSecrets === 'object') {
      await setProjectSecretsBatch(workspace, gameId, patch.initialSecrets);
    }
    const existing = (await readGameCloudManifest(gameDir, gameId)) ?? defaultCloudManifest(gameId, { provider: 'supabase-local' });
    const nextProvider = patch.provider !== undefined
      ? normalizeBackendProvider(patch.provider)
      : existing.provider;

    let urlInfo: { projectUrl?: string; projectRef?: string } = {
      projectUrl: existing.supabase?.projectUrl,
      projectRef: existing.supabase?.projectRef,
    };
    if (patch.projectUrl !== undefined) {
      urlInfo = patch.projectUrl.trim()
        ? validateSupabaseUrl(patch.projectUrl, { allowLoopback: true })
        : { projectUrl: undefined, projectRef: undefined };
    }
    const anonKey = patch.anonKey !== undefined
      ? (patch.anonKey.trim() || undefined)
      : existing.supabase?.anonKey;

    const nextMultiplayer = normalizeMultiplayerConfig(patch.multiplayer, existing.multiplayer);
    const aiPatch = typeof patch.aiCreditLimit === 'number'
      ? {
          ...(patch.ai ?? {}),
          quota: {
            ...(patch.ai?.quota ?? existing.ai?.quota ?? {}),
            monthlyCreditCap: patch.aiCreditLimit,
          },
        }
      : patch.ai;
    const nextAi = normalizeAiConfig(aiPatch, existing.ai);
    const nextCapabilities = normalizeBackendCapabilities(
      {
        ...(patch.capabilities ?? {}),
        ...(patch.multiplayer?.enabled !== undefined
          ? { realtime: nextMultiplayer.enabled, multiplayer: nextMultiplayer.enabled }
          : {}),
        ...(patch.ai?.enabled !== undefined || patch.ai?.provider !== undefined
          ? { ai: nextAi.enabled && nextAi.provider !== 'none' }
          : {}),
      },
      existing.capabilities,
    );

    const nextManifest = defaultCloudManifest(gameId, {
      ...existing,
      provider: nextProvider,
      authProviders: patch.authProviders !== undefined
        ? normalizeAuthProviders(patch.authProviders)
        : existing.authProviders,
      capabilities: nextCapabilities,
      antiCheat: normalizeAntiCheatConfig(patch.antiCheat, existing.antiCheat),
      multiplayer: nextMultiplayer,
      ai: nextAi,
      supabase: urlInfo.projectUrl || anonKey
        ? {
            ...(urlInfo.projectUrl ? { projectUrl: urlInfo.projectUrl } : {}),
            ...(urlInfo.projectRef ? { projectRef: urlInfo.projectRef } : {}),
            ...(anonKey ? { anonKey } : {}),
          }
        : undefined,
      custom: normalizeCustomConfig(patch.custom, existing.custom),
      rlsEnabled: nextProvider !== 'none' && nextProvider !== 'custom',
      updatedAt: new Date().toISOString(),
    });

    const adapter = getCloudProvider(nextProvider);
    const aiAdapter = getAiProvider(nextManifest.ai.provider);
    adapter.validateConfig(nextManifest);
    aiAdapter.validateConfig(nextManifest);
    await writeGameCloudManifest(gameDir, nextManifest);
    if (nextProvider !== 'none' || nextMultiplayer.enabled || nextAi.enabled) {
      await ensureGameBridgeSdk(gameDir);
    }
    if (nextProvider !== 'none') {
      await ensureIsolatedSupabaseFiles(gameDir, nextManifest);
    }
    const runtimeInfo = await adapter.getRuntimeStatus({ gameDir, manifest: nextManifest });
    await writeClientConfigFile(gameDir, nextManifest, runtimeInfo, patch.targetPlatform);
    const hasPat = Boolean(await readSupabasePat(workspace));
    return summarizeManifest(gameDir, workspace, nextManifest, hasPat, runtimeInfo.status);
  });
}

export async function startGameCloudRuntime(
  gameDir: string,
  gameId: string,
  workspace: string,
  targetPlatform?: GameTargetPlatform,
): Promise<GameBackendSummary> {
  return serializeGameCloudOp(gameDir, async () => {
    const manifest = (await readGameCloudManifest(gameDir, gameId))
      ?? defaultCloudManifest(gameId, { provider: 'supabase-local' });
    if (manifest.provider === 'none') {
      throw new GameCloudProviderError('Enable a cloud provider before starting runtime', 409, 'BACKEND_DISABLED');
    }
    const adapter = getCloudProvider(manifest.provider);
    if (adapter.startRuntime) {
      await adapter.startRuntime({ gameDir, manifest });
    }
    const runtimeInfo = await adapter.getRuntimeStatus({ gameDir, manifest });
    await writeClientConfigFile(gameDir, manifest, runtimeInfo, targetPlatform);
    const hasPat = Boolean(await readSupabasePat(workspace));
    return summarizeManifest(gameDir, workspace, manifest, hasPat, runtimeInfo.status);
  });
}

export async function stopGameCloudRuntime(
  gameDir: string,
  gameId: string,
  workspace: string,
  targetPlatform?: GameTargetPlatform,
): Promise<GameBackendSummary> {
  return serializeGameCloudOp(gameDir, async () => {
    const manifest = await readGameCloudManifest(gameDir, gameId);
    if (!manifest) {
      throw new GameCloudProviderError('Cloud backend is not configured for this game', 404, 'MANIFEST_NOT_FOUND');
    }
    const adapter = getCloudProvider(manifest.provider);
    if (adapter.stopRuntime) {
      await adapter.stopRuntime({ gameDir, manifest });
    }
    const runtimeInfo = await adapter.getRuntimeStatus({ gameDir, manifest });
    await writeClientConfigFile(gameDir, manifest, runtimeInfo, targetPlatform);
    const hasPat = Boolean(await readSupabasePat(workspace));
    return summarizeManifest(gameDir, workspace, manifest, hasPat, runtimeInfo.status);
  });
}

export async function resetGameCloudRuntime(
  gameDir: string,
  gameId: string,
  workspace: string,
  targetPlatform?: GameTargetPlatform,
): Promise<GameBackendSummary> {
  return serializeGameCloudOp(gameDir, async () => {
    const manifest = await readGameCloudManifest(gameDir, gameId);
    if (!manifest) {
      throw new GameCloudProviderError('Cloud backend is not configured for this game', 404, 'MANIFEST_NOT_FOUND');
    }
    const adapter = getCloudProvider(manifest.provider);
    if (adapter.resetRuntime) {
      await adapter.resetRuntime({ gameDir, manifest });
    }
    const runtimeInfo = await adapter.getRuntimeStatus({ gameDir, manifest });
    await writeClientConfigFile(gameDir, manifest, runtimeInfo, targetPlatform);
    const hasPat = Boolean(await readSupabasePat(workspace));
    return summarizeManifest(gameDir, workspace, manifest, hasPat, runtimeInfo.status);
  });
}

export async function inspectGameCloudTables(
  gameDir: string,
  workspace: string,
  gameId: string,
): Promise<GameCloudTablesSnapshot> {
  const manifest = (await readGameCloudManifest(gameDir, gameId))
    ?? defaultCloudManifest(gameId, { provider: 'none' });
  if (manifest.provider !== 'none') {
    await Promise.all([
      ensureGameBridgeSdk(gameDir).catch(() => {}),
      ensureIsolatedSupabaseFiles(gameDir, manifest).catch(() => {}),
    ]);
  }
  const adapter = getCloudProvider(manifest.provider);
  const snapshot = await adapter.inspectTables({
    gameDir,
    workspace,
    manifest,
    readPat: readSupabasePat,
  });
  if (manifest.provider !== 'none') {
    await recordCloudUsage(gameDir, { dbRequests: 1 }).catch(() => {});
  }
  return snapshot;
}

export async function invokeGameCloudFunction(
  gameDir: string,
  workspace: string,
  gameId: string,
  slug: string,
  payload?: Record<string, unknown>,
) {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest || manifest.provider === 'none') {
    throw new GameCloudProviderError('Enable Cloud backend before invoking functions', 409, 'BACKEND_DISABLED');
  }
  const adapter = getCloudProvider(manifest.provider);
  const res = await adapter.invokeFunction({
    gameDir,
    workspace,
    manifest,
    readPat: readSupabasePat,
    slug,
    payload,
  });
  await recordCloudUsage(gameDir, { functionCalls: 1 }).catch(() => {});
  return res;
}

export async function readGameCloudUsage(
  gameDir: string,
  gameId: string,
  range: '24h' | '7d' | '30d' = '24h',
) {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  const limit = manifest?.ai?.quota?.monthlyCreditCap ?? 1000;
  return readCloudUsageSummary(gameDir, range, limit);
}

export async function invokeGameCloudAi(
  gameDir: string,
  workspace: string,
  gameId: string,
  input: { runName?: string; prompt: string; model?: string; systemPrompt?: string; maxTokens?: number },
) {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest || (!manifest.ai?.enabled && manifest.provider === 'none')) {
    throw new GameCloudProviderError('Enable AI Gateway before invoking AI models', 409, 'AI_DISABLED');
  }
  const prompt = String(input.prompt || '').trim();
  if (!prompt) {
    throw new GameCloudProviderError('Prompt is required for AI invocation', 400, 'MISSING_PROMPT');
  }
  const provider = manifest.ai?.provider && manifest.ai.provider !== 'none'
    ? manifest.ai.provider
    : 'openmotion-managed';
  const model = input.model?.trim()
    || manifest.ai?.allowedModels?.[0]
    || 'gemini-2.5-flash';
  const runName = input.runName?.trim() || 'studio-test';
  const limit = manifest.ai?.quota?.monthlyCreditCap ?? 1000;
  const usageBefore = await readCloudUsageSummary(gameDir, '30d', limit);
  if (limit > 0 && usageBefore.aiCreditsUsed >= limit) {
    await recordAiActivity(gameDir, {
      runName,
      model,
      provider,
      credits: 0,
      latencyMs: 1,
      status: 'error',
      error: `Monthly AI credit limit (${limit}) reached`,
    });
    throw new GameCloudProviderError(`Monthly AI credit limit (${limit}) reached`, 429, 'AI_CREDIT_LIMIT');
  }

  const startedAt = Date.now();
  const secrets = await readProjectSecretsMap(workspace, gameId);
  let outputText = '';
  let credits = Math.max(0.25, Number((prompt.length / 240).toFixed(2)));
  let status: 'ok' | 'error' = 'ok';
  let errorMsg: string | undefined;

  try {
    if (provider === 'custom' && manifest.ai?.gatewayUrl) {
      const apiKey = secrets.AI_API_KEY || secrets.OPENAI_API_KEY || secrets.GEMINI_API_KEY || '';
      const targetUrl = manifest.ai.gatewayUrl.replace(/\/+$/, '');
      const endpoint = targetUrl.endsWith('/chat/completions') ? targetUrl : `${targetUrl}/v1/chat/completions`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [
            ...(input.systemPrompt ? [{ role: 'system', content: input.systemPrompt }] : []),
            { role: 'user', content: prompt },
          ],
          ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(`Custom AI gateway returned HTTP ${res.status}`);
      }
      const data = await res.json() as { choices?: Array<{ message?: { content?: string } }>; usage?: { total_tokens?: number } };
      outputText = data.choices?.[0]?.message?.content ?? JSON.stringify(data);
      if (typeof data.usage?.total_tokens === 'number') {
        credits = Number(Math.max(0.1, data.usage.total_tokens / 1000).toFixed(2));
      }
    } else {
      throw new GameCloudProviderError(
        `AI gateway for provider "${provider}" is not configured for live execution. Configure a custom gateway URL before running metered AI calls.`,
        501,
        'AI_GATEWAY_NOT_CONFIGURED',
      );
    }
  } catch (err) {
    if (err instanceof GameCloudProviderError && err.code === 'AI_GATEWAY_NOT_CONFIGURED') {
      throw err;
    }
    status = 'error';
    errorMsg = err instanceof Error ? err.message : 'AI invocation failed';
    credits = 0;
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  const activity = await recordAiActivity(gameDir, {
    runName,
    model,
    provider,
    credits,
    latencyMs,
    status,
    ...(errorMsg ? { error: errorMsg } : {}),
  });
  if (status === 'error') {
    throw new GameCloudProviderError(errorMsg || 'AI invocation failed', 502, 'AI_GATEWAY_ERROR');
  }
  return {
    ok: true,
    provider,
    model,
    output: outputText,
    credits,
    latencyMs,
    activity,
  };
}

export async function pushGameCloudRemote(gameDir: string, workspace: string, gameId: string) {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest || manifest.provider === 'none') {
    throw new GameCloudProviderError('Enable full-stack backend first', 400, 'BACKEND_DISABLED');
  }
  const adapter = getCloudProvider(manifest.provider);
  if (!adapter.pushRemote) {
    throw new GameCloudProviderError(`Provider "${manifest.provider}" does not support remote push`, 400, 'PUSH_UNSUPPORTED');
  }
  return adapter.pushRemote({
    gameDir,
    workspace,
    manifest,
    readPat: readSupabasePat,
  });
}

export async function executeGameCloudSql(
  gameDir: string,
  workspace: string,
  gameId: string,
  query: string,
): Promise<CloudSqlQueryResult> {
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    throw new GameCloudProviderError('SQL query cannot be empty', 400, 'EMPTY_SQL');
  }
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest || manifest.provider === 'none') {
    throw new GameCloudProviderError('Enable Cloud backend before running SQL queries.', 409, 'BACKEND_DISABLED');
  }
  await recordCloudUsage(gameDir, { dbRequests: 1 }).catch(() => {});

  if (manifest.provider === 'supabase') {
    const ref = manifest.supabase?.projectRef;
    const pat = await readSupabasePat(workspace);
    if (!ref || !manifest.supabase?.projectUrl) {
      throw new GameCloudProviderError(
        'Configure your Supabase Project URL in Settings first, then refresh and run SQL.',
        400,
        'SUPABASE_NOT_CONFIGURED',
      );
    }
    if (!pat) {
      throw new GameCloudProviderError(
        'Add your Supabase Personal Access Token (sbp_...) in Cloud → Settings to run SQL directly from Studio, or paste this SQL into Supabase Dashboard → SQL Editor.',
        400,
        'MISSING_PAT',
      );
    }
    return executeSupabaseManagementSql({ ref, pat, query: trimmed });
  }

  if (manifest.provider === 'supabase-local') {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${manifest.ports.db}/postgres`;
    const started = performance.now();
    try {
      const wrapped = `select coalesce(json_agg(t), '[]'::json) from (${trimmed.replace(/;\s*$/, '')}) t;`;
      const isSelectLike = /^(?:select|with|show|values|table)\b/i.test(trimmed);
      const args = isSelectLike
        ? [dbUrl, '-t', '-A', '-c', wrapped]
        : [dbUrl, '-v', 'ON_ERROR_STOP=1', '-c', trimmed];
      const { stdout } = await execFileAsync('psql', args, { timeout: 15_000 });
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      if (isSelectLike) {
        const parsed = JSON.parse(stdout.trim() || '[]');
        const rows: Array<Record<string, unknown>> = Array.isArray(parsed)
          ? parsed.map(item => (item && typeof item === 'object' ? item as Record<string, unknown> : { value: item }))
          : [];
        return {
          ok: true,
          source: 'supabase-local',
          columns: rows.length > 0 ? Object.keys(rows[0]!) : [],
          rows,
          rowCount: rows.length,
          durationMs,
        };
      }
      return {
        ok: true,
        source: 'supabase-local',
        columns: ['status'],
        rows: [{ status: stdout.trim() || 'OK' }],
        rowCount: 1,
        durationMs,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new GameCloudProviderError(
        `Local SQL execution requires a running Local Supabase stack with psql installed (${msg.slice(0, 180)}). Or connect a remote Supabase project + PAT in Settings.`,
        400,
        'LOCAL_SQL_UNAVAILABLE',
      );
    }
  }

  throw new GameCloudProviderError(
    `SQL editor execution is supported for Supabase Remote (with PAT) and Local Supabase, not "${manifest.provider}".`,
    400,
    'SQL_UNSUPPORTED',
  );
}

export async function listGameCloudRlsPolicies(
  gameDir: string,
  workspace: string,
  gameId: string,
): Promise<{
  source: 'live' | 'migration';
  policies: CloudRlsPolicyItem[];
  notice?: string;
}> {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (manifest?.provider === 'supabase' && manifest.supabase?.projectRef) {
    const pat = await readSupabasePat(workspace);
    if (pat) {
      try {
        const policies = await listSupabaseRlsPolicies({
          ref: manifest.supabase.projectRef,
          pat,
        });
        return { source: 'live', policies };
      } catch (err) {
        const fallback = await readMigrationPolicies(gameDir, Boolean(manifest.multiplayer?.enabled || manifest.capabilities.multiplayer));
        return {
          source: 'migration',
          policies: fallback,
          notice: err instanceof Error ? err.message : 'Could not query live pg_policies; showing migration policies.',
        };
      }
    }
  }

  const includeMp = Boolean(manifest?.multiplayer?.enabled || manifest?.capabilities.multiplayer);
  const policies = await readMigrationPolicies(gameDir, includeMp);
  return {
    source: 'migration',
    policies,
    ...(manifest?.provider === 'supabase'
      ? { notice: 'Add a Supabase Personal Access Token in Settings to inspect live pg_policies directly from Postgres.' }
      : {}),
  };
}

async function readMigrationPolicies(gameDir: string, includeMultiplayer: boolean): Promise<CloudRlsPolicyItem[]> {
  const coreSql = await readFile(await resolveGameMigrationPath(gameDir, '001_om_game_core.sql'), 'utf8')
    .catch(() => DEFAULT_MIGRATION_SQL);
  const parts = [coreSql];
  if (includeMultiplayer) {
    const mpSql = await readFile(await resolveGameMigrationPath(gameDir, '002_om_game_multiplayer.sql'), 'utf8')
      .catch(() => DEFAULT_MULTIPLAYER_MIGRATION_SQL);
    parts.push(mpSql);
  }
  return parseRlsPoliciesFromSql(parts.join('\n\n'));
}

export type { CloudRlsPolicyItem, CloudSqlQueryResult };

export async function getGameCloudCspOrigins(
  gameDir: string,
  localOrigin: URL,
  encodedGameId: string,
  gameId?: string,
): Promise<string[]> {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest) return [];
  const origins: string[] = [];
  if (manifest.provider !== 'none') {
    origins.push(...getCloudProvider(manifest.provider).cspOrigins(manifest, localOrigin, encodedGameId));
  }
  if (manifest.multiplayer?.enabled && manifest.multiplayer.roomServerUrl) {
    try {
      const parsed = new URL(manifest.multiplayer.roomServerUrl);
      const wsProto = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 'wss:' : 'ws:';
      origins.push(`${wsProto}//${parsed.host}`);
    } catch {
      // Ignore invalid roomServerUrl; validated elsewhere.
    }
  }
  if (manifest.ai?.enabled && manifest.ai.provider !== 'none') {
    origins.push(...getAiProvider(manifest.ai.provider).cspOrigins(manifest, localOrigin, encodedGameId));
  }
  return [...new Set(origins)];
}

export async function getGameCloudAllowedHosts(gameDir: string, gameId?: string): Promise<string[]> {
  const manifest = await readGameCloudManifest(gameDir, gameId);
  if (!manifest) return [];
  const rawHosts: string[] = [];
  if (manifest.provider !== 'none') {
    const adapter = getCloudProvider(manifest.provider);
    if (adapter.allowedValidateHosts) rawHosts.push(...adapter.allowedValidateHosts(manifest));
  }
  if (manifest.multiplayer?.enabled && manifest.multiplayer.roomServerUrl) {
    try {
      rawHosts.push(new URL(manifest.multiplayer.roomServerUrl).host);
    } catch {
      // Ignore invalid roomServerUrl.
    }
  }
  if (manifest.ai?.enabled && manifest.ai.provider !== 'none') {
    const aiAdapter = getAiProvider(manifest.ai.provider);
    if (aiAdapter.allowedValidateHosts) rawHosts.push(...aiAdapter.allowedValidateHosts(manifest));
  }
  const hostnames: string[] = [];
  for (const host of rawHosts) {
    try {
      hostnames.push(new URL(`http://${host}`).hostname);
    } catch {
      hostnames.push(host.replace(/:\d+$/, ''));
    }
  }
  return [...new Set(hostnames)];
}

export async function buildGameCloudComplianceCheck(
  gameDir: string,
  workspace: string,
  gameId: string,
  meta: { playableAd?: boolean; targetPlatform?: GameTargetPlatform; multiplayer?: boolean } = {},
): Promise<GameBackendCheckReport> {
  const summary = await readGameCloudSummary(gameDir, workspace, gameId);
  const files = await collectClientFilesForScan(gameDir);
  const secretIssues = scanClientSecrets(files);
  const usesBridge = files.some(f => /game-bridge\.js|window\.GameBridge|GameBridge\./.test(f.content));
  const checks: GameBackendCheckItem[] = [];

  if (meta.playableAd || meta.targetPlatform === 'playable') {
    const hasNetworkFeature = summary.provider !== 'none' || Boolean(summary.ai?.enabled) || Boolean(summary.multiplayer?.enabled);
    checks.push({
      id: 'playable-isolation',
      label: 'Playable Ad network isolation',
      status: !hasNetworkFeature ? 'pass' : 'fail',
      detail:
        !hasNetworkFeature
          ? 'Backend, AI, and multiplayer disabled; CSP locks connect-src to none.'
          : 'Playable Ads prohibit backend, AI, and multiplayer network requests. Disable them or switch out of Playable Ad format.',
      ...(hasNetworkFeature
        ? { fixPrompt: 'Disable full-stack/AI backend calls so this Playable Ad runs 100% offline with zero network requests.' }
        : {}),
    });
  } else {
    checks.push({
      id: 'rls-enabled',
      label: 'Row Level Security (RLS)',
      status: summary.provider === 'none'
        ? 'warn'
        : summary.rlsEnabled
          ? 'pass'
          : 'warn',
      detail: summary.provider === 'none'
        ? 'Cloud backend is not enabled yet.'
        : summary.rlsEnabled
          ? 'Owner-isolated RLS enabled across player_profiles, game_saves, game_runs, and leaderboard_scores.'
          : 'Custom backend selected; ensure server-side authorization enforces per-player isolation.',
    });
    checks.push({
      id: 'game-bridge',
      label: 'Unified GameBridge SDK',
      status: usesBridge ? 'pass' : 'warn',
      detail: usesBridge
        ? 'Client code routes Auth, Cloud Saves, Leaderboard, and Rooms through GameBridge.'
        : 'Client code does not import sdk/game-bridge.js yet.',
      ...(!usesBridge
        ? { fixPrompt: 'Integrate sdk/game-bridge.js into client.js for guest-first auth, cloud saves, and verified leaderboard submission.' }
        : {}),
    });
  }

  checks.push({
    id: 'secret-leak-scan',
    label: 'Client secret leak scan',
    status: secretIssues.length === 0 ? 'pass' : 'fail',
    detail: secretIssues.length === 0
      ? 'No service_role or platform app secrets detected in client files.'
      : secretIssues.join(' '),
    ...(secretIssues.length > 0
      ? { fixPrompt: `Remove leaked server secrets from client files and keep secrets in Edge Functions only:\n${secretIssues.join('\n')}` }
      : {}),
  });

  if (summary.provider === 'supabase-local') {
    const rt = summary.runtime;
    const ready = rt?.state === 'running';
    checks.push({
      id: 'supabase-local-runtime',
      label: 'Isolated Local Supabase Stack',
      status: ready ? 'pass' : 'warn',
      detail: ready
        ? `Running isolated stack (${rt?.projectId}) at ${rt?.apiUrl}.`
        : rt?.state === 'prerequisites_missing'
          ? `Missing local tools: ${(rt.missingPrerequisites ?? []).join(', ')}. Install Supabase CLI + Docker or connect a remote Supabase project.`
          : `Isolated stack (${rt?.projectId}) is stopped. Start it from the Cloud panel when testing locally.`,
    });
  }

  if (summary.provider === 'supabase') {
    const supabaseReady = Boolean(summary.projectUrl && summary.anonKeyConfigured);
    checks.push({
      id: 'supabase-byok',
      label: 'Supabase BYOK configuration',
      status: supabaseReady ? 'pass' : 'warn',
      detail: supabaseReady
        ? `Connected to ${summary.projectUrl} with anon key configured.`
        : 'Provide both Supabase Project URL and Anon Key before deploying externally.',
    });
  }

  if (summary.provider === 'custom') {
    const customReady = Boolean(summary.custom?.apiUrl);
    checks.push({
      id: 'custom-cloud-config',
      label: 'Custom Cloud endpoint configuration',
      status: customReady ? 'pass' : 'warn',
      detail: customReady
        ? `Configured endpoint ${summary.custom?.apiUrl}.`
        : 'Provide your custom HTTP backend API URL in Connection.',
    });
  }

  if (meta.multiplayer || summary.multiplayer?.enabled) {
    checks.push({
      id: 'multiplayer-bridge',
      label: 'Multiplayer room transport & schema',
      status: summary.multiplayer?.transport && summary.multiplayer.transport !== 'none' ? 'pass' : 'warn',
      detail: summary.multiplayer?.transport === 'supabase-realtime'
        ? 'Configured for Supabase Realtime (002_om_game_multiplayer.sql + Phoenix channels).'
        : summary.multiplayer?.transport === 'openmotion-ws'
          ? 'Configured for OpenMotion authoritative WebSocket rooms (/rooms/:id).'
          : summary.multiplayer?.transport === 'custom-ws'
            ? `Configured for custom WebSocket room server (${summary.multiplayer.roomServerUrl || 'not set'}).`
            : 'Select a multiplayer transport in Connection.',
    });
  }

  if (meta.targetPlatform === 'wechat') {
    checks.push({
      id: 'wechat-compliance',
      label: 'WeChat Mini Game auth & iOS IAP note',
      status: summary.authProviders.includes('platform_native') ? 'pass' : 'warn',
      detail: summary.authProviders.includes('platform_native')
        ? 'Platform native exchange enabled for wx.login(). Remember iOS virtual payments are restricted.'
        : 'Enable platform_native auth provider so WeChat wx.login() exchanges through auth-platform-exchange.',
    });
  }

  if (!meta.playableAd && meta.targetPlatform !== 'playable' && summary.ai?.enabled) {
    const aiReady = summary.ai.provider !== 'none'
      && (summary.ai.provider === 'edge-proxy' || Boolean(summary.ai.gatewayUrl) || summary.ai.provider === 'openmotion-managed');
    checks.push({
      id: 'ai-runtime-boundary',
      label: 'AI Gateway & quota isolation',
      status: aiReady ? 'pass' : 'warn',
      detail: aiReady
        ? `AI enabled via ${summary.ai.provider} (${summary.ai.billingMode || 'creator-plan'}) with server-mediated credentials.`
        : 'Select an AI provider (openmotion-managed, edge-proxy, or custom) before calling GameBridge.ai.',
    });
  }

  const hasAnyEnabledPlane = summary.provider !== 'none' || Boolean(summary.ai?.enabled) || Boolean(summary.multiplayer?.enabled);
  const ok = !checks.some(c => c.status === 'fail') && (meta.playableAd ? true : hasAnyEnabledPlane);
  return {
    ok,
    provider: summary.provider,
    rlsEnabled: summary.rlsEnabled,
    authProviders: summary.authProviders,
    tables: summary.tables,
    functions: summary.functions,
    checks,
  };
}
