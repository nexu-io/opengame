import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountDirectory } from '../../gateway/account-directory.ts';
import { readSettings, writeSettings } from '../../gateway/settings-storage.ts';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_ANTI_CHEAT_CONFIG,
  DEFAULT_BACKEND_CAPABILITIES,
  DEFAULT_MULTIPLAYER_CONFIG,
  normalizeAiConfig,
  normalizeAntiCheatConfig,
  normalizeAuthProviders,
  normalizeBackendCapabilities,
  normalizeBackendProvider,
  normalizeCustomConfig,
  normalizeMultiplayerConfig,
  type GameCloudManifest,
  type IsolatedPortBlock,
} from './contract.ts';
import {
  DEFAULT_MIGRATION_SQL,
  DEFAULT_MULTIPLAYER_MIGRATION_SQL,
  DEFAULT_PLATFORM_EXCHANGE_FUNCTION_TS,
  DEFAULT_START_RUN_FUNCTION_TS,
  renderSupabaseConfigToml,
  renderVerifyFunctionTs,
} from './providers/supabase-templates.ts';

export const BACKEND_DIR = 'backend';
export const MANIFEST_REL_PATH = `${BACKEND_DIR}/cloud.manifest.json`;

type SupabaseCredentialsFile = {
  managementToken?: string;
  updatedAt?: string;
};

const starterBridgeSourcePath = fileURLToPath(
  new URL('../../templates/game-kits/fullstack-arcade/sdk/game-bridge.js', import.meta.url),
);

const gameLocks = new Map<string, Promise<unknown>>();
export function serializeGameCloudOp<T>(gameDir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(gameDir);
  const prev = gameLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  gameLocks.set(key, next.catch(() => undefined));
  return next;
}

export function allocateIsolatedPorts(gameId: string): IsolatedPortBlock {
  const digest = createHash('sha256').update(gameId || 'default').digest();
  const slot = digest.readUInt16BE(0) % 500;
  const base = 55000 + slot * 10;
  return {
    api: base + 1,
    db: base + 2,
    shadowDb: base + 3,
    studio: base + 4,
    inbucket: base + 5,
    analytics: base + 6,
  };
}

export function makeIsolatedProjectSlug(gameId: string): string {
  const clean = String(gameId || 'game').toLowerCase().replace(/[^a-z0-9]/g, '');
  const hash = createHash('sha256').update(String(gameId || 'game')).digest('hex').slice(0, 8);
  const prefix = clean.slice(0, 8) || 'game';
  return `om-${prefix}-${hash}`;
}

export function defaultCloudManifest(
  gameId: string,
  overrides: Partial<GameCloudManifest> = {},
): GameCloudManifest {
  const provider = normalizeBackendProvider(overrides.provider ?? 'none');
  return {
    version: 2,
    gameId,
    provider,
    projectSlug: overrides.projectSlug ?? makeIsolatedProjectSlug(gameId),
    ports: overrides.ports ?? allocateIsolatedPorts(gameId),
    authProviders: normalizeAuthProviders(overrides.authProviders),
    capabilities: normalizeBackendCapabilities(overrides.capabilities, DEFAULT_BACKEND_CAPABILITIES),
    antiCheat: normalizeAntiCheatConfig(overrides.antiCheat, DEFAULT_ANTI_CHEAT_CONFIG),
    multiplayer: normalizeMultiplayerConfig(overrides.multiplayer, DEFAULT_MULTIPLAYER_CONFIG),
    ai: normalizeAiConfig(overrides.ai, DEFAULT_AI_CONFIG),
    ...(overrides.supabase ? { supabase: { ...overrides.supabase } } : {}),
    ...(overrides.custom ? { custom: { ...overrides.custom } } : {}),
    rlsEnabled: provider !== 'none' && provider !== 'custom',
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
  };
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(data, null, 2), 'utf8');
  await rename(temp, filePath);
}

export function manifestPath(gameDir: string): string {
  return path.join(gameDir, BACKEND_DIR, 'cloud.manifest.json');
}

function legacyStorePath(gameDir: string): string {
  return path.join(gameDir, '.backend', 'store.json');
}

export async function readGameCloudManifest(
  gameDir: string,
  fallbackGameId?: string,
): Promise<GameCloudManifest | null> {
  try {
    const raw = JSON.parse(await readFile(manifestPath(gameDir), 'utf8')) as Partial<GameCloudManifest>;
    if (raw && typeof raw === 'object' && raw.provider) {
      const gid = raw.gameId || fallbackGameId || path.basename(gameDir);
      return defaultCloudManifest(gid, {
        ...raw,
        gameId: gid,
        provider: normalizeBackendProvider(raw.provider),
        custom: normalizeCustomConfig(raw.custom),
      });
    }
  } catch {
    // Check legacy v1 manifest below.
  }

  try {
    const legacy = JSON.parse(await readFile(legacyStorePath(gameDir), 'utf8')) as {
      config?: {
        provider?: string;
        projectUrl?: string;
        projectRef?: string;
        anonKey?: string;
        authProviders?: unknown;
        capabilities?: any;
        antiCheat?: any;
        rlsEnabled?: boolean;
        updatedAt?: string;
      };
    };
    if (legacy?.config) {
      const gid = fallbackGameId || path.basename(gameDir);
      const provider = normalizeBackendProvider(legacy.config.provider);
      return defaultCloudManifest(gid, {
        provider,
        authProviders: normalizeAuthProviders(legacy.config.authProviders),
        capabilities: normalizeBackendCapabilities(legacy.config.capabilities),
        antiCheat: normalizeAntiCheatConfig(legacy.config.antiCheat),
        supabase: legacy.config.projectUrl || legacy.config.projectRef || legacy.config.anonKey
          ? {
              ...(legacy.config.projectUrl ? { projectUrl: legacy.config.projectUrl } : {}),
              ...(legacy.config.projectRef ? { projectRef: legacy.config.projectRef } : {}),
              ...(legacy.config.anonKey ? { anonKey: legacy.config.anonKey } : {}),
            }
          : undefined,
        rlsEnabled: legacy.config.rlsEnabled ?? provider !== 'none',
        updatedAt: legacy.config.updatedAt ?? new Date().toISOString(),
      });
    }
  } catch {
    // No manifest present yet.
  }
  return null;
}

export async function writeGameCloudManifest(gameDir: string, manifest: GameCloudManifest): Promise<void> {
  await writeJsonAtomic(manifestPath(gameDir), manifest);
}

export async function resolveGameMigrationPath(gameDir: string, filename: string): Promise<string> {
  const isolated = path.join(gameDir, BACKEND_DIR, 'supabase', 'migrations', filename);
  try {
    await readFile(isolated, 'utf8');
    return isolated;
  } catch {
    const legacy = path.join(gameDir, 'supabase', 'migrations', filename);
    try {
      await readFile(legacy, 'utf8');
      return legacy;
    } catch {
      return isolated;
    }
  }
}

export async function resolveGameFunctionPath(gameDir: string, slug: string): Promise<string> {
  const isolated = path.join(gameDir, BACKEND_DIR, 'supabase', 'functions', slug, 'index.ts');
  try {
    await readFile(isolated, 'utf8');
    return isolated;
  } catch {
    const legacy = path.join(gameDir, 'supabase', 'functions', slug, 'index.ts');
    try {
      await readFile(legacy, 'utf8');
      return legacy;
    } catch {
      return isolated;
    }
  }
}

export async function ensureGameBridgeSdk(gameDir: string): Promise<void> {
  const target = path.join(gameDir, 'sdk', 'game-bridge.js');
  try {
    const existing = await readFile(target, 'utf8');
    const isCanonicalBridge = existing.startsWith('// Unified OpenMotion Full-Stack & Multiplayer SDK (GameBridge v2).');
    const hasLegacyHeaderLine = existing.includes('...(token ? { Authorization: `Bearer ${token}` } : { Authorization: `Bearer ${this.anonKey}` }),');
    const missingEmailConfirmCode = !existing.includes('EMAIL_CONFIRMATION_REQUIRED');
    if (!isCanonicalBridge || (!hasLegacyHeaderLine && !missingEmailConfirmCode)) {
      return;
    }
  } catch {
    // Copy canonical GameBridge SDK when enabling backend on an existing game.
  }
  try {
    const sdkSource = await readFile(starterBridgeSourcePath, 'utf8');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, sdkSource, 'utf8');
  } catch {
    // Starter kit may not be present in minimal test fixtures.
  }
}

export async function ensureIsolatedSupabaseFiles(
  gameDir: string,
  manifest: GameCloudManifest,
): Promise<void> {
  const supabaseRoot = path.join(gameDir, BACKEND_DIR, 'supabase');
  await mkdir(supabaseRoot, { recursive: true });
  await writeFile(path.join(supabaseRoot, 'config.toml'), renderSupabaseConfigToml(manifest), 'utf8');

  const verifyTarget = path.join(supabaseRoot, 'functions', 'submit-score-verify', 'index.ts');
  const renderedVerify = renderVerifyFunctionTs(manifest.antiCheat);
  const files: Array<[string, string]> = [
    [path.join(supabaseRoot, 'migrations', '001_om_game_core.sql'), DEFAULT_MIGRATION_SQL],
    [path.join(supabaseRoot, 'migrations', '002_om_game_multiplayer.sql'), DEFAULT_MULTIPLAYER_MIGRATION_SQL],
    [path.join(supabaseRoot, 'functions', 'start-game-run', 'index.ts'), DEFAULT_START_RUN_FUNCTION_TS],
    [path.join(supabaseRoot, 'functions', 'auth-platform-exchange', 'index.ts'), DEFAULT_PLATFORM_EXCHANGE_FUNCTION_TS],
  ];
  for (const [target, fallback] of files) {
    await mkdir(path.dirname(target), { recursive: true });
    try {
      const existing = await readFile(target, 'utf8');
      if (
        target.endsWith('001_om_game_core.sql')
        && existing.startsWith('-- OpenMotion Full-Stack Game Core Schema (Idempotent + RLS)')
        && !existing.includes('grant select, insert, update on table public.player_profiles')
      ) {
        const grants = [
          '',
          'grant usage on schema public to anon, authenticated;',
          'grant select on table public.player_profiles, public.leaderboard_scores to anon;',
          'grant select, insert, update on table public.player_profiles, public.game_saves, public.game_runs, public.leaderboard_scores to authenticated;',
          'grant usage, select on all sequences in schema public to authenticated;',
          '',
        ].join('\n');
        await writeFile(target, `${existing.trimEnd()}\n${grants}`, 'utf8');
      } else if (
        target.endsWith('002_om_game_multiplayer.sql')
        && existing.startsWith('-- OpenMotion Multiplayer Rooms')
        && !existing.includes('grant select, insert, update on table public.game_rooms')
      ) {
        await writeFile(
          target,
          `${existing.trimEnd()}\n\ngrant select, insert, update on table public.game_rooms, public.game_room_players to authenticated;\n`,
          'utf8',
        );
      }
    } catch {
      await writeFile(target, fallback, 'utf8');
    }
  }
  await mkdir(path.dirname(verifyTarget), { recursive: true });
  try {
    const existingVerify = await readFile(verifyTarget, 'utf8');
    if (existingVerify.startsWith('// @om-generated-anti-cheat')) {
      await writeFile(verifyTarget, renderedVerify, 'utf8');
    }
  } catch {
    await writeFile(verifyTarget, renderedVerify, 'utf8');
  }
}

function supabasePatPath(workspace: string): string {
  return path.join(accountDirectory(workspace), 'supabase-byok.json');
}

export async function readSupabasePat(workspace: string): Promise<string | null> {
  const data = await readSettings<SupabaseCredentialsFile>(supabasePatPath(workspace), {});
  return typeof data.managementToken === 'string' && data.managementToken.trim()
    ? data.managementToken.trim()
    : null;
}

export async function saveSupabasePat(workspace: string, token: string | null): Promise<void> {
  const file = supabasePatPath(workspace);
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) {
    await writeSettings(file, { updatedAt: new Date().toISOString() });
    return;
  }
  await writeSettings(file, {
    managementToken: trimmed,
    updatedAt: new Date().toISOString(),
  });
}

const CLIENT_SECRET_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bsb_secret_[A-Za-z0-9_-]{8,}/, label: 'Supabase secret key (sb_secret_*)' },
  { pattern: /\bsbp_[A-Za-z0-9]{16,}/, label: 'Supabase personal access token (sbp_*)' },
  { pattern: /["']role["']\s*:\s*["']service_role["']|SUPABASE_SERVICE_ROLE_KEY/, label: 'Supabase service_role credential' },
  { pattern: /\b(?:WX_APP_SECRET|WECHAT_APP_SECRET|TT_CLIENT_SECRET|FB_APP_SECRET)\s*[:=]\s*["'][^"']+["']/, label: 'Mini-game platform app secret' },
  { pattern: /\bsk-(?:proj|ant|live)-[A-Za-z0-9_-]{12,}/, label: 'AI provider secret key (sk-*)' },
  { pattern: /\bom_ai_sk_[A-Za-z0-9_-]{8,}/, label: 'OpenMotion AI secret key (om_ai_sk_*)' },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}/, label: 'Google/Gemini API key (AIza*)' },
  { pattern: /\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|OPENMOTION_AI_SECRET)\s*[:=]\s*["'][^"']+["']/, label: 'AI provider secret credential' },
];

export function scanClientSecrets(files: Array<{ path: string; content: string }>): string[] {
  const issues: string[] = [];
  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/').toLowerCase();
    if (
      normalized.startsWith('backend/')
      || normalized.startsWith('.backend/')
      || normalized.startsWith('supabase/')
      || normalized.startsWith('design/')
    ) {
      continue;
    }
    for (const rule of CLIENT_SECRET_PATTERNS) {
      if (rule.pattern.test(file.content)) {
        issues.push(`${file.path} exposes ${rule.label}; move server secrets strictly into backend Edge Functions.`);
      }
    }
  }
  return issues;
}

export async function collectClientFilesForScan(
  dir: string,
  prefix = '',
): Promise<Array<{ path: string; content: string }>> {
  const out: Array<{ path: string; content: string }> = [];
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (rel === BACKEND_DIR || rel === 'supabase' || rel === 'design' || rel === 'vendor' || rel === 'trailer') continue;
      out.push(...await collectClientFilesForScan(dir, rel));
    } else if (entry.isFile() && /\.(?:html?|css|m?js|cjs|ts|json)$/i.test(entry.name)) {
      const content = await readFile(path.join(dir, rel), 'utf8').catch(() => '');
      if (content) out.push({ path: rel, content });
    }
  }
  return out;
}
