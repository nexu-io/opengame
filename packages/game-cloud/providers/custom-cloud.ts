import { readFile } from 'node:fs/promises';
import {
  GameCloudProviderError,
  type CloudProviderAdapter,
} from '../contract.ts';
import { resolveGameMigrationPath } from '../isolation.ts';
import { validateSupabaseUrl } from './supabase-protocol.ts';
import { DEFAULT_MIGRATION_SQL, DEFAULT_MULTIPLAYER_MIGRATION_SQL } from './supabase-templates.ts';

function wsOrigin(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') return parsed.origin;
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}

export const customCloudAdapter: CloudProviderAdapter = {
  meta: {
    id: 'custom',
    label: 'Custom Cloud / Self-Hosted',
    description: 'Connect your own HTTP + WebSocket game backend or third-party BaaS through GameBridge driver plugins.',
    supportsRemotePush: false,
    supportsLocalRuntime: false,
    supportsMultiplayerRealtime: true,
  },
  validateConfig(manifest) {
    if (manifest.custom?.apiUrl) {
      validateSupabaseUrl(manifest.custom.apiUrl, { allowLoopback: true });
    }
    if (manifest.custom?.realtimeUrl) {
      const parsed = new URL(manifest.custom.realtimeUrl);
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
        throw new GameCloudProviderError('Custom realtimeUrl must use https://, wss://, http://, or ws://', 400, 'INVALID_CUSTOM_URL');
      }
    }
  },
  cspOrigins(manifest) {
    const origins: string[] = [];
    if (manifest.custom?.apiUrl) {
      try {
        const api = new URL(manifest.custom.apiUrl);
        origins.push(api.origin);
      } catch {
        // Ignore invalid URL.
      }
    }
    for (const candidate of [manifest.custom?.realtimeUrl, manifest.multiplayer?.roomServerUrl]) {
      const ws = wsOrigin(candidate);
      if (ws) origins.push(ws);
    }
    return [...new Set(origins)];
  },
  allowedValidateHosts(manifest) {
    const hosts: string[] = [];
    for (const urlStr of [manifest.custom?.apiUrl, manifest.custom?.realtimeUrl, manifest.multiplayer?.roomServerUrl]) {
      if (!urlStr) continue;
      try {
        hosts.push(new URL(urlStr).host);
      } catch {
        // Ignore invalid URL.
      }
    }
    return hosts;
  },
  buildClientConfig(manifest, _runtime, _creds, targetPlatform) {
    return {
      schemaVersion: 2,
      gameId: manifest.gameId,
      provider: 'custom',
      driver: 'custom',
      projectUrl: manifest.custom?.apiUrl ?? '',
      anonKey: manifest.custom?.apiKey ?? '',
      custom: manifest.custom ?? {},
      authProviders: manifest.authProviders,
      capabilities: manifest.capabilities,
      multiplayer: manifest.multiplayer,
      targetPlatform: targetPlatform ?? 'web',
    };
  },
  async getRuntimeStatus({ manifest }) {
    const configured = Boolean(manifest.custom?.apiUrl);
    return {
      status: {
        state: configured ? 'running' : 'stopped',
        isolatedWorkdir: 'backend',
        projectId: manifest.projectSlug,
        ...(manifest.custom?.apiUrl ? { apiUrl: manifest.custom.apiUrl } : {}),
      },
      publicUrl: manifest.custom?.apiUrl,
      publicKey: manifest.custom?.apiKey,
    };
  },
  async inspectTables({ gameDir, manifest }) {
    const migrationSql = await readFile(await resolveGameMigrationPath(gameDir, '001_om_game_core.sql'), 'utf8')
      .catch(() => DEFAULT_MIGRATION_SQL);
    const multiplayerMigrationSql = await readFile(await resolveGameMigrationPath(gameDir, '002_om_game_multiplayer.sql'), 'utf8')
      .catch(() => DEFAULT_MULTIPLAYER_MIGRATION_SQL);
    const includeRooms = Boolean(manifest.multiplayer?.enabled || manifest.capabilities.multiplayer);

    const apiUrl = manifest.custom?.apiUrl?.replace(/\/+$/, '');
    if (!apiUrl) {
      return {
        player_profiles: [],
        game_saves: [],
        leaderboard_scores: [],
        game_runs: [],
        ...(includeRooms ? { game_rooms: [] } : {}),
        migrationSql,
        multiplayerMigrationSql,
        liveConnected: false,
        runtimeNotice: 'Configure Custom Cloud API URL in Connection to enable GameBridge custom HTTP & room transport.',
      };
    }

    return {
      player_profiles: [],
      game_saves: [],
      leaderboard_scores: [],
      game_runs: [],
      ...(includeRooms ? { game_rooms: [] } : {}),
      migrationSql,
      multiplayerMigrationSql,
      liveConnected: true,
      runtimeNotice: `Connected to ${manifest.custom?.label || apiUrl} via Custom Cloud HTTP driver.`,
    };
  },
  async invokeFunction({ manifest, slug, payload }) {
    const apiUrl = manifest.custom?.apiUrl?.replace(/\/+$/, '');
    if (!apiUrl) {
      throw new GameCloudProviderError('Configure Custom Cloud API URL first.', 400, 'CUSTOM_CLOUD_NOT_CONFIGURED');
    }
    const fnPath = manifest.custom?.paths?.functions
      ? `${manifest.custom.paths.functions.replace(/\/+$/, '')}/${encodeURIComponent(slug)}`
      : `/functions/${encodeURIComponent(slug)}`;
    const started = performance.now();
    const res = await fetch(`${apiUrl}${fnPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(manifest.custom?.apiKey ? { 'x-api-key': manifest.custom.apiKey } : {}),
      },
      body: JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    return {
      ok: res.ok,
      status: res.status,
      slug,
      durationMs: Math.round(performance.now() - started),
      result: parsed,
    };
  },
};
