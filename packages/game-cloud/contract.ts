import {
  gameAiBillingModes,
  gameAiModalities,
  gameAiProviders,
  gameAuthProviders,
  gameBackendProviders,
  gameMultiplayerTransports,
  type GameAiBillingMode,
  type GameAiConfig,
  type GameAiModality,
  type GameAiProvider,
  type GameAiProviderMeta,
  type GameAiQuotaPolicy,
  type GameAuthProvider,
  type GameBackendAntiCheatConfig,
  type GameBackendCapabilities,
  type GameBackendProvider,
  type GameBackendProviderMeta,
  type GameCloudAiActivityItem,
  type GameCloudApiKeyMeta,
  type GameCloudApiKeyScope,
  type GameCloudBindingSummary,
  type GameCloudOsStatus,
  type GameCloudRuntimeStatus,
  type GameCloudSecretMeta,
  type GameCloudStorageBucket,
  type GameCloudStorageObject,
  type GameCloudUsageRange,
  type GameCloudUsageSummary,
  type GameCustomCloudConfig,
  type GameMultiplayerConfig,
  type GameMultiplayerTransport,
  type GameTargetPlatform,
} from '../../shared/game-contract.ts';

export type {
  GameCloudAiActivityItem,
  GameCloudApiKeyMeta,
  GameCloudApiKeyScope,
  GameCloudBindingSummary,
  GameCloudOsStatus,
  GameCloudSecretMeta,
  GameCloudStorageBucket,
  GameCloudStorageObject,
  GameCloudUsageRange,
  GameCloudUsageSummary,
};

export class GameCloudProviderError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = 'CLOUD_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type IsolatedPortBlock = {
  api: number;
  db: number;
  shadowDb: number;
  studio: number;
  inbucket: number;
  analytics: number;
};

export type GameCloudManifest = {
  version: 2;
  gameId: string;
  provider: GameBackendProvider;
  projectSlug: string;
  ports: IsolatedPortBlock;
  authProviders: GameAuthProvider[];
  capabilities: GameBackendCapabilities;
  antiCheat: GameBackendAntiCheatConfig;
  multiplayer: GameMultiplayerConfig;
  ai: GameAiConfig;
  supabase?: {
    projectUrl?: string;
    projectRef?: string;
    anonKey?: string;
  };
  custom?: GameCustomCloudConfig;
  rlsEnabled: boolean;
  updatedAt: string;
};

export type CloudTablePlayerRow = {
  id: string;
  email: string | null;
  nickname: string;
  isAnonymous: boolean;
  platform: string;
  bestScore: number;
  createdAt: string;
  updatedAt: string;
};

export type CloudTableSaveRow = {
  userId: string;
  slot: string;
  revision: number;
  level: number;
  coins: number;
  payload: Record<string, unknown>;
  updatedAt: string;
};

export type CloudTableLeaderboardRow = {
  rank: number;
  id: number;
  userId: string;
  nickname: string;
  score: number;
  platform: string;
  createdAt: string;
};

export type CloudTableRunRow = {
  id: string;
  userId: string;
  startedAt: string;
  consumedAt: string | null;
  verifiedScore: number | null;
};

export type CloudTableRoomRow = {
  id: string;
  code: string;
  hostUserId: string;
  status: string;
  maxPlayers: number;
  createdAt: string;
  updatedAt: string;
};

export type GameCloudTablesSnapshot = {
  player_profiles: CloudTablePlayerRow[];
  game_saves: CloudTableSaveRow[];
  leaderboard_scores: CloudTableLeaderboardRow[];
  game_runs: CloudTableRunRow[];
  game_rooms?: CloudTableRoomRow[];
  migrationSql: string;
  multiplayerMigrationSql?: string;
  liveConnected: boolean;
  runtimeNotice?: string;
};

export type CloudPushResult = {
  ok: boolean;
  projectRef: string;
  migrationApplied: boolean;
  deployedFunctions: string[];
};

export type CloudInvokeResult = {
  ok: boolean;
  status: number;
  slug: string;
  durationMs: number;
  result: unknown;
};

export type CloudAdapterContext = {
  gameDir: string;
  workspace: string;
  manifest: GameCloudManifest;
  readPat: (workspace: string) => Promise<string | null>;
};

export type CloudProviderAdapter = {
  meta: GameBackendProviderMeta;
  validateConfig(manifest: Partial<GameCloudManifest>): void;
  cspOrigins(manifest: GameCloudManifest, localOrigin: URL, encodedGameId: string): string[];
  allowedValidateHosts?(manifest: GameCloudManifest): string[];
  buildClientConfig(
    manifest: GameCloudManifest,
    runtime: GameCloudRuntimeStatus | undefined,
    localCredentials: { apiUrl?: string; anonKey?: string } | undefined,
    targetPlatform?: GameTargetPlatform,
  ): Record<string, unknown>;
  getRuntimeStatus(ctx: { gameDir: string; manifest: GameCloudManifest }): Promise<{
    status: GameCloudRuntimeStatus;
    publicUrl?: string;
    publicKey?: string;
  }>;
  startRuntime?(ctx: { gameDir: string; manifest: GameCloudManifest }): Promise<GameCloudRuntimeStatus>;
  stopRuntime?(ctx: { gameDir: string; manifest: GameCloudManifest }): Promise<GameCloudRuntimeStatus>;
  resetRuntime?(ctx: { gameDir: string; manifest: GameCloudManifest }): Promise<GameCloudRuntimeStatus>;
  inspectTables(ctx: CloudAdapterContext): Promise<GameCloudTablesSnapshot>;
  invokeFunction(
    ctx: CloudAdapterContext & { slug: string; payload?: Record<string, unknown> },
  ): Promise<CloudInvokeResult>;
  pushRemote?(ctx: CloudAdapterContext): Promise<CloudPushResult>;
};

export type AiProviderAdapter = {
  meta: GameAiProviderMeta;
  validateConfig(manifest: Partial<GameCloudManifest>): void;
  cspOrigins(manifest: GameCloudManifest, localOrigin: URL, encodedGameId: string): string[];
  allowedValidateHosts?(manifest: GameCloudManifest): string[];
  buildClientAiConfig(manifest: GameCloudManifest): Record<string, unknown>;
  /** Optional hook for issuing short-lived player AI grants bound to creator plan quotas. */
  issuePlayerGrant?(ctx: {
    gameId: string;
    playerId: string;
    manifest: GameCloudManifest;
  }): Promise<{ token: string; expiresAt: string }>;
};

export const DEFAULT_BACKEND_CAPABILITIES: GameBackendCapabilities = {
  auth: true,
  database: true,
  functions: true,
  leaderboard: true,
  realtime: false,
  multiplayer: false,
  storage: true,
  ai: false,
};

export const DEFAULT_AI_CONFIG: GameAiConfig = {
  enabled: false,
  provider: 'none',
  billingMode: 'creator-plan',
  modalities: ['text', 'structured'],
};

export const DEFAULT_ANTI_CHEAT_CONFIG: GameBackendAntiCheatConfig = {
  minRunDurationMs: 500,
  maxScorePerSecond: 250,
  maxScore: 100_000,
};

export const DEFAULT_MULTIPLAYER_CONFIG: GameMultiplayerConfig = {
  enabled: false,
  transport: 'supabase-realtime',
  maxPlayers: 4,
  syncMode: 'authoritative',
};

export function normalizeBackendProvider(raw?: unknown): GameBackendProvider {
  if (raw === 'local') return 'supabase-local';
  if (typeof raw === 'string' && (gameBackendProviders as readonly string[]).includes(raw)) {
    return raw as GameBackendProvider;
  }
  return 'none';
}

export function normalizeAuthProviders(input?: unknown): GameAuthProvider[] {
  if (!Array.isArray(input) || !input.length) {
    return ['anonymous', 'email_password'];
  }
  const set = new Set<GameAuthProvider>();
  for (const item of input) {
    if (typeof item === 'string' && (gameAuthProviders as readonly string[]).includes(item)) {
      set.add(item as GameAuthProvider);
    }
  }
  return set.size ? [...set] : ['anonymous', 'email_password'];
}

export function normalizeBackendCapabilities(
  input?: Partial<GameBackendCapabilities> | null,
  fallback: GameBackendCapabilities = DEFAULT_BACKEND_CAPABILITIES,
): GameBackendCapabilities {
  if (!input || typeof input !== 'object') return { ...fallback };
  return {
    auth: typeof input.auth === 'boolean' ? input.auth : fallback.auth,
    database: typeof input.database === 'boolean' ? input.database : fallback.database,
    functions: typeof input.functions === 'boolean' ? input.functions : fallback.functions,
    leaderboard: typeof input.leaderboard === 'boolean' ? input.leaderboard : fallback.leaderboard,
    realtime: typeof input.realtime === 'boolean' ? input.realtime : Boolean(fallback.realtime),
    multiplayer: typeof input.multiplayer === 'boolean' ? input.multiplayer : Boolean(fallback.multiplayer),
    storage: typeof input.storage === 'boolean' ? input.storage : Boolean(fallback.storage ?? true),
    ai: typeof input.ai === 'boolean' ? input.ai : Boolean(fallback.ai),
  };
}

export function normalizeAntiCheatConfig(
  input?: Partial<GameBackendAntiCheatConfig> | null,
  fallback: GameBackendAntiCheatConfig = DEFAULT_ANTI_CHEAT_CONFIG,
): GameBackendAntiCheatConfig {
  if (!input || typeof input !== 'object') return { ...fallback };
  const minRunDurationMs =
    typeof input.minRunDurationMs === 'number' && Number.isFinite(input.minRunDurationMs)
      ? Math.max(0, Math.min(60_000, Math.floor(input.minRunDurationMs)))
      : fallback.minRunDurationMs;
  const maxScorePerSecond =
    typeof input.maxScorePerSecond === 'number' && Number.isFinite(input.maxScorePerSecond)
      ? Math.max(1, Math.min(100_000, Number(input.maxScorePerSecond)))
      : fallback.maxScorePerSecond;
  const maxScore =
    typeof input.maxScore === 'number' && Number.isFinite(input.maxScore)
      ? Math.max(1, Math.min(10_000_000, Math.floor(input.maxScore)))
      : fallback.maxScore;
  return { minRunDurationMs, maxScorePerSecond, maxScore };
}

export function normalizeMultiplayerConfig(
  input?: Partial<GameMultiplayerConfig> | null,
  fallback: GameMultiplayerConfig = DEFAULT_MULTIPLAYER_CONFIG,
): GameMultiplayerConfig {
  if (!input || typeof input !== 'object') return { ...fallback };
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled;
  const transport: GameMultiplayerTransport =
    typeof input.transport === 'string' && (gameMultiplayerTransports as readonly string[]).includes(input.transport)
      ? input.transport as GameMultiplayerTransport
      : fallback.transport;
  const maxPlayers =
    typeof input.maxPlayers === 'number' && Number.isFinite(input.maxPlayers)
      ? Math.max(2, Math.min(32, Math.floor(input.maxPlayers)))
      : fallback.maxPlayers;
  const roomServerUrl =
    typeof input.roomServerUrl === 'string'
      ? (input.roomServerUrl.trim() || undefined)
      : fallback.roomServerUrl;
  const syncMode = input.syncMode === 'broadcast' || input.syncMode === 'authoritative'
    ? input.syncMode
    : (fallback.syncMode ?? 'authoritative');
  return {
    enabled,
    transport,
    maxPlayers,
    ...(roomServerUrl ? { roomServerUrl } : {}),
    syncMode,
  };
}

export function normalizeCustomConfig(
  input?: Partial<GameCustomCloudConfig> | null,
  fallback?: GameCustomCloudConfig,
): GameCustomCloudConfig | undefined {
  if (input === undefined) return fallback ? { ...fallback } : undefined;
  if (!input || typeof input !== 'object') return fallback ? { ...fallback } : undefined;
  const label = typeof input.label === 'string' ? (input.label.trim() || undefined) : fallback?.label;
  const apiUrl = typeof input.apiUrl === 'string' ? (input.apiUrl.trim() || undefined) : fallback?.apiUrl;
  const realtimeUrl = typeof input.realtimeUrl === 'string'
    ? (input.realtimeUrl.trim() || undefined)
    : fallback?.realtimeUrl;
  const apiKey = typeof input.apiKey === 'string' ? (input.apiKey.trim() || undefined) : fallback?.apiKey;
  const paths = input.paths && typeof input.paths === 'object' && !Array.isArray(input.paths)
    ? Object.fromEntries(Object.entries(input.paths).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : fallback?.paths;
  if (!label && !apiUrl && !realtimeUrl && !apiKey && !paths) return undefined;
  return {
    ...(label ? { label } : {}),
    ...(apiUrl ? { apiUrl } : {}),
    ...(realtimeUrl ? { realtimeUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(paths ? { paths } : {}),
  };
}

function defaultBillingModeForAiProvider(provider: GameAiProvider): GameAiBillingMode {
  if (provider === 'openmotion-managed') return 'creator-plan';
  if (provider === 'edge-proxy') return 'byok';
  return 'custom';
}

export function normalizeAiConfig(
  input?: Partial<GameAiConfig> | null,
  fallback: GameAiConfig = DEFAULT_AI_CONFIG,
): GameAiConfig {
  if (!input || typeof input !== 'object') {
    return {
      ...fallback,
      ...(fallback.modalities ? { modalities: [...fallback.modalities] } : {}),
      ...(fallback.allowedModels ? { allowedModels: [...fallback.allowedModels] } : {}),
      ...(fallback.quota ? { quota: { ...fallback.quota } } : {}),
    };
  }
  const provider: GameAiProvider =
    typeof input.provider === 'string' && (gameAiProviders as readonly string[]).includes(input.provider)
      ? input.provider as GameAiProvider
      : fallback.provider;
  const enabled = typeof input.enabled === 'boolean'
    ? input.enabled
    : (input.provider !== undefined ? provider !== 'none' : fallback.enabled);
  const billingMode: GameAiBillingMode =
    typeof input.billingMode === 'string' && (gameAiBillingModes as readonly string[]).includes(input.billingMode)
      ? input.billingMode as GameAiBillingMode
      : (input.provider !== undefined ? defaultBillingModeForAiProvider(provider) : (fallback.billingMode ?? defaultBillingModeForAiProvider(provider)));
  const appId = typeof input.appId === 'string' ? (input.appId.trim() || undefined) : fallback.appId;
  const gatewayUrl = typeof input.gatewayUrl === 'string'
    ? (input.gatewayUrl.trim() || undefined)
    : fallback.gatewayUrl;
  const modalities: GameAiModality[] | undefined = Array.isArray(input.modalities)
    ? input.modalities.filter((m): m is GameAiModality => typeof m === 'string' && (gameAiModalities as readonly string[]).includes(m))
    : fallback.modalities
      ? [...fallback.modalities]
      : undefined;
  const allowedModels = Array.isArray(input.allowedModels)
    ? input.allowedModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map(m => m.trim())
    : fallback.allowedModels
      ? [...fallback.allowedModels]
      : undefined;

  let quota: GameAiQuotaPolicy | undefined = fallback.quota ? { ...fallback.quota } : undefined;
  if (input.quota && typeof input.quota === 'object') {
    const nextQuota: GameAiQuotaPolicy = { ...(quota ?? {}) };
    if (typeof input.quota.perPlayerDailyCalls === 'number' && Number.isFinite(input.quota.perPlayerDailyCalls)) {
      nextQuota.perPlayerDailyCalls = Math.max(1, Math.floor(input.quota.perPlayerDailyCalls));
    }
    if (typeof input.quota.perPlayerRpm === 'number' && Number.isFinite(input.quota.perPlayerRpm)) {
      nextQuota.perPlayerRpm = Math.max(1, Math.floor(input.quota.perPlayerRpm));
    }
    if (typeof input.quota.maxOutputTokens === 'number' && Number.isFinite(input.quota.maxOutputTokens)) {
      nextQuota.maxOutputTokens = Math.max(1, Math.floor(input.quota.maxOutputTokens));
    }
    if (typeof input.quota.monthlyCreditCap === 'number' && Number.isFinite(input.quota.monthlyCreditCap)) {
      nextQuota.monthlyCreditCap = Math.max(0, Number(input.quota.monthlyCreditCap));
    }
    quota = Object.keys(nextQuota).length ? nextQuota : undefined;
  }

  return {
    enabled,
    provider,
    billingMode,
    ...(appId ? { appId } : {}),
    ...(gatewayUrl ? { gatewayUrl } : {}),
    ...(modalities && modalities.length ? { modalities } : {}),
    ...(allowedModels && allowedModels.length ? { allowedModels } : {}),
    ...(quota ? { quota } : {}),
  };
}
