import { GameCloudProviderError, type CloudProviderAdapter } from '../contract.ts';

export const noneCloudAdapter: CloudProviderAdapter = {
  meta: {
    id: 'none',
    label: 'Offline / Disabled',
    description: 'No remote or local cloud backend endpoints; purely client-side state.',
    supportsRemotePush: false,
    supportsLocalRuntime: false,
    supportsMultiplayerRealtime: false,
  },
  validateConfig() {},
  cspOrigins() {
    return [];
  },
  buildClientConfig(manifest, _runtime, _localCreds, targetPlatform) {
    return {
      schemaVersion: 2,
      gameId: manifest.gameId,
      provider: 'none',
      driver: 'none',
      projectUrl: '',
      anonKey: '',
      authProviders: manifest.authProviders,
      capabilities: manifest.capabilities,
      multiplayer: manifest.multiplayer,
      targetPlatform: targetPlatform ?? 'web',
    };
  },
  async getRuntimeStatus({ manifest }) {
    return {
      status: {
        state: 'not_applicable',
        isolatedWorkdir: 'backend',
        projectId: manifest.projectSlug,
      },
    };
  },
  async inspectTables() {
    return {
      player_profiles: [],
      game_saves: [],
      leaderboard_scores: [],
      game_runs: [],
      migrationSql: '',
      liveConnected: false,
      runtimeNotice: 'Cloud backend is disabled for this game.',
    };
  },
  async invokeFunction() {
    throw new GameCloudProviderError('Cloud backend is disabled for this game', 409, 'BACKEND_DISABLED');
  },
};
