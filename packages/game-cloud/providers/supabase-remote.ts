import { readFile } from 'node:fs/promises';
import {
  GameCloudProviderError,
  type CloudProviderAdapter,
} from '../contract.ts';
import { resolveGameMigrationPath } from '../isolation.ts';
import {
  invokeSupabaseFunction,
  pushSupabaseManagementApi,
  querySupabaseTables,
  validateSupabasePublicKey,
  validateSupabaseUrl,
} from './supabase-protocol.ts';
import { DEFAULT_MIGRATION_SQL, DEFAULT_MULTIPLAYER_MIGRATION_SQL } from './supabase-templates.ts';

export const supabaseRemoteAdapter: CloudProviderAdapter = {
  meta: {
    id: 'supabase',
    label: 'Supabase Cloud (BYOK)',
    description: 'Connect any hosted or self-hosted Supabase URL + anon key and deploy migrations & Edge Functions.',
    supportsRemotePush: true,
    supportsLocalRuntime: false,
    supportsMultiplayerRealtime: true,
  },
  validateConfig(manifest) {
    if (manifest.supabase?.projectUrl) {
      validateSupabaseUrl(manifest.supabase.projectUrl, { allowLoopback: true });
    }
    if (manifest.supabase?.anonKey) {
      validateSupabasePublicKey(manifest.supabase.anonKey);
    }
  },
  cspOrigins(manifest) {
    const origins: string[] = [];
    for (const urlCandidate of [manifest.supabase?.projectUrl, manifest.multiplayer?.roomServerUrl]) {
      if (!urlCandidate) continue;
      try {
        const parsed = new URL(urlCandidate);
        origins.push(parsed.origin, `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`);
      } catch {
        // Invalid URLs are rejected by validateConfig / validate().
      }
    }
    return [...new Set(origins)];
  },
  allowedValidateHosts(manifest) {
    const hosts: string[] = [];
    for (const urlCandidate of [manifest.supabase?.projectUrl, manifest.multiplayer?.roomServerUrl]) {
      if (!urlCandidate) continue;
      try {
        hosts.push(new URL(urlCandidate).host);
      } catch {
        // Ignore invalid URL.
      }
    }
    return hosts;
  },
  buildClientConfig(manifest, _runtime, _localCreds, targetPlatform) {
    return {
      schemaVersion: 2,
      gameId: manifest.gameId,
      provider: 'supabase',
      driver: 'supabase',
      projectUrl: manifest.supabase?.projectUrl ?? '',
      anonKey: manifest.supabase?.anonKey ?? '',
      authProviders: manifest.authProviders,
      capabilities: manifest.capabilities,
      multiplayer: manifest.multiplayer,
      targetPlatform: targetPlatform ?? 'web',
    };
  },
  async getRuntimeStatus({ manifest }) {
    const configured = Boolean(manifest.supabase?.projectUrl && manifest.supabase?.anonKey);
    return {
      status: {
        state: configured ? 'running' : 'stopped',
        isolatedWorkdir: 'backend/supabase',
        projectId: manifest.supabase?.projectRef ?? manifest.projectSlug,
        ...(manifest.supabase?.projectUrl ? { apiUrl: manifest.supabase.projectUrl } : {}),
      },
      publicUrl: manifest.supabase?.projectUrl,
      publicKey: manifest.supabase?.anonKey,
    };
  },
  async inspectTables({ gameDir, manifest }) {
    const migrationSql = await readFile(await resolveGameMigrationPath(gameDir, '001_om_game_core.sql'), 'utf8')
      .catch(() => DEFAULT_MIGRATION_SQL);
    const includeRooms = Boolean(manifest.multiplayer?.enabled || manifest.capabilities.multiplayer);
    const multiplayerMigrationSql = await readFile(await resolveGameMigrationPath(gameDir, '002_om_game_multiplayer.sql'), 'utf8')
      .catch(() => DEFAULT_MULTIPLAYER_MIGRATION_SQL);

    const apiUrl = manifest.supabase?.projectUrl;
    const anonKey = manifest.supabase?.anonKey;
    if (!apiUrl || !anonKey) {
      return {
        player_profiles: [],
        game_saves: [],
        leaderboard_scores: [],
        game_runs: [],
        ...(includeRooms ? { game_rooms: [] } : {}),
        migrationSql,
        multiplayerMigrationSql,
        liveConnected: false,
        runtimeNotice: 'Provide Supabase Project URL and Anon Public Key in Connection to query live remote tables.',
      };
    }

    try {
      return await querySupabaseTables({
        apiUrl,
        apiKey: anonKey,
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
        runtimeNotice: error instanceof Error ? error.message : 'Remote Supabase query unavailable (check Push Schema or RLS policies).',
      };
    }
  },
  async invokeFunction({ manifest, slug, payload }) {
    const apiUrl = manifest.supabase?.projectUrl;
    const anonKey = manifest.supabase?.anonKey;
    if (!apiUrl || !anonKey) {
      throw new GameCloudProviderError(
        'Configure Supabase Project URL and Anon Key first.',
        400,
        'SUPABASE_NOT_CONFIGURED',
      );
    }
    return invokeSupabaseFunction({ apiUrl, apiKey: anonKey, slug, payload });
  },
  async pushRemote({ gameDir, workspace, manifest, readPat }) {
    const pat = await readPat(workspace);
    if (!pat) {
      throw new GameCloudProviderError(
        'Supabase Management Token (PAT) is not configured in local account credentials.',
        400,
        'MISSING_PAT',
      );
    }
    const ref = manifest.supabase?.projectRef;
    if (!ref || manifest.provider !== 'supabase') {
      throw new GameCloudProviderError(
        'Configure Supabase Project URL and switch provider to supabase first.',
        400,
        'SUPABASE_NOT_CONFIGURED',
      );
    }
    const includeMultiplayer = Boolean(manifest.multiplayer?.enabled || manifest.capabilities.multiplayer);
    return pushSupabaseManagementApi({
      gameDir,
      ref,
      pat,
      includeMultiplayer,
    });
  },
};
