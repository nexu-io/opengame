import { readFile } from 'node:fs/promises';
import {
  GameCloudProviderError,
  type CloudProviderAdapter,
} from '../contract.ts';
import { resolveGameMigrationPath } from '../isolation.ts';
import {
  inspectLocalSupabase,
  resetLocalSupabaseDb,
  startLocalSupabase,
  stopLocalSupabase,
} from './supabase-cli.ts';
import { invokeSupabaseFunction, querySupabaseTables, validateSupabaseUrl } from './supabase-protocol.ts';
import { DEFAULT_MIGRATION_SQL, DEFAULT_MULTIPLAYER_MIGRATION_SQL } from './supabase-templates.ts';

function wsOriginForHttp(httpUrl: string): string | null {
  try {
    const parsed = new URL(httpUrl);
    return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
  } catch {
    return null;
  }
}

export const supabaseLocalAdapter: CloudProviderAdapter = {
  meta: {
    id: 'supabase-local',
    label: 'Local Supabase (Isolated)',
    description: 'Isolated per-game Supabase CLI/Docker stack running exact Postgres, Auth, RLS, Realtime, and Edge Functions locally.',
    supportsRemotePush: false,
    supportsLocalRuntime: true,
    supportsMultiplayerRealtime: true,
  },
  validateConfig(manifest) {
    if (manifest.multiplayer?.roomServerUrl) {
      validateSupabaseUrl(manifest.multiplayer.roomServerUrl, { allowLoopback: true });
    }
  },
  cspOrigins(manifest) {
    const apiPort = manifest.ports.api;
    const origins = [`http://127.0.0.1:${apiPort}`, `ws://127.0.0.1:${apiPort}`, `http://localhost:${apiPort}`, `ws://localhost:${apiPort}`];
    if (manifest.multiplayer?.roomServerUrl) {
      const ws = wsOriginForHttp(manifest.multiplayer.roomServerUrl);
      if (ws) origins.push(ws);
    }
    return [...new Set(origins)];
  },
  allowedValidateHosts(manifest) {
    const hosts = [`127.0.0.1:${manifest.ports.api}`, `localhost:${manifest.ports.api}`];
    if (manifest.multiplayer?.roomServerUrl) {
      try {
        hosts.push(new URL(manifest.multiplayer.roomServerUrl).host);
      } catch {
        // Ignore invalid room URL; validateConfig flags it.
      }
    }
    return hosts;
  },
  buildClientConfig(manifest, runtime, localCredentials, targetPlatform) {
    const apiUrl = runtime?.apiUrl || localCredentials?.apiUrl || `http://127.0.0.1:${manifest.ports.api}`;
    return {
      schemaVersion: 2,
      gameId: manifest.gameId,
      provider: 'supabase-local',
      driver: 'supabase',
      projectUrl: apiUrl,
      anonKey: localCredentials?.anonKey || '',
      authProviders: manifest.authProviders,
      capabilities: manifest.capabilities,
      multiplayer: manifest.multiplayer,
      targetPlatform: targetPlatform ?? 'web',
    };
  },
  async getRuntimeStatus({ gameDir, manifest }) {
    const { status, credentials } = await inspectLocalSupabase(gameDir, manifest);
    return {
      status,
      publicUrl: status.apiUrl ?? credentials.apiUrl ?? `http://127.0.0.1:${manifest.ports.api}`,
      publicKey: credentials.anonKey,
    };
  },
  async startRuntime({ gameDir, manifest }) {
    const { status } = await startLocalSupabase(gameDir, manifest);
    return status;
  },
  async stopRuntime({ gameDir, manifest }) {
    return stopLocalSupabase(gameDir, manifest);
  },
  async resetRuntime({ gameDir, manifest }) {
    return resetLocalSupabaseDb(gameDir, manifest);
  },
  async inspectTables({ gameDir, manifest }) {
    const migrationSql = await readFile(await resolveGameMigrationPath(gameDir, '001_om_game_core.sql'), 'utf8')
      .catch(() => DEFAULT_MIGRATION_SQL);
    const includeRooms = Boolean(manifest.multiplayer?.enabled || manifest.capabilities.multiplayer);
    const multiplayerMigrationSql = await readFile(await resolveGameMigrationPath(gameDir, '002_om_game_multiplayer.sql'), 'utf8')
      .catch(() => DEFAULT_MULTIPLAYER_MIGRATION_SQL);

    const { status, credentials } = await inspectLocalSupabase(gameDir, manifest);
    if (status.state !== 'running' || !status.apiUrl || !(credentials.serviceRoleKey || credentials.anonKey)) {
      const runtimeNotice = status.state === 'prerequisites_missing'
        ? `Install Supabase CLI and start Docker (${(status.missingPrerequisites ?? []).join(', ')}) to run this game's isolated local Supabase stack.`
        : 'Local Supabase stack is stopped. Click Start Local Stack to inspect live Postgres tables.';
      return {
        player_profiles: [],
        game_saves: [],
        leaderboard_scores: [],
        game_runs: [],
        ...(includeRooms ? { game_rooms: [] } : {}),
        migrationSql,
        multiplayerMigrationSql,
        liveConnected: false,
        runtimeNotice,
      };
    }

    try {
      return await querySupabaseTables({
        apiUrl: status.apiUrl,
        apiKey: credentials.serviceRoleKey || credentials.anonKey || '',
        includeRooms,
        migrationSql,
        multiplayerMigrationSql,
      });
    } catch (error) {
      return {
        player_profiles: [],
        game_saves: [],
        leaderboard_scores: [],
        game_runs: [],
        ...(includeRooms ? { game_rooms: [] } : {}),
        migrationSql,
        multiplayerMigrationSql,
        liveConnected: false,
        runtimeNotice: error instanceof Error ? error.message : 'Could not query local Supabase PostgREST',
      };
    }
  },
  async invokeFunction({ gameDir, manifest, slug, payload }) {
    const { status, credentials } = await inspectLocalSupabase(gameDir, manifest);
    if (status.state !== 'running' || !status.apiUrl || !(credentials.serviceRoleKey || credentials.anonKey)) {
      throw new GameCloudProviderError(
        status.state === 'prerequisites_missing'
          ? 'Supabase CLI and Docker are required to invoke functions on Local Supabase.'
          : 'Start this game\'s isolated Local Supabase stack before invoking Edge Functions.',
        409,
        'RUNTIME_NOT_RUNNING',
      );
    }
    const apiKey = credentials.anonKey || credentials.serviceRoleKey || '';
    let bearer = credentials.serviceRoleKey || credentials.anonKey || '';
    // Mint a real anonymous test-player session so Edge Functions calling supabase.auth.getUser(token) receive a valid user sub.
    if (credentials.anonKey) {
      try {
        const authRes = await fetch(`${status.apiUrl.replace(/\/$/, '')}/auth/v1/signup`, {
          method: 'POST',
          headers: {
            apikey: credentials.anonKey,
            Authorization: `Bearer ${credentials.anonKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ data: { nickname: 'ConsoleTester', platform: 'web', is_anonymous: true } }),
        });
        if (authRes.ok) {
          const authJson = await authRes.json() as { access_token?: string };
          if (typeof authJson?.access_token === 'string' && authJson.access_token.trim()) {
            bearer = authJson.access_token.trim();
          }
        }
      } catch {
        // Fall back to configured bearer token when anonymous signup is unavailable.
      }
    }
    let effectivePayload = payload ?? {};
    if (slug === 'submit-score-verify' && !effectivePayload.runId) {
      const runRes = await invokeSupabaseFunction({
        apiUrl: status.apiUrl,
        apiKey,
        bearerToken: bearer,
        slug: 'start-game-run',
      });
      const runData = runRes.result as { runId?: string } | null;
      if (runData?.runId) {
        effectivePayload = { runId: runData.runId, durationMs: 6000, ...effectivePayload };
      }
    }
    return invokeSupabaseFunction({
      apiUrl: status.apiUrl,
      apiKey,
      bearerToken: bearer,
      slug,
      payload: effectivePayload,
    });
  },
};
