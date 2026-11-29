import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { accountDirectory } from '../../gateway/account-directory.ts';
import type {
  GameCloudApiKeyMeta,
  GameCloudApiKeyScope,
  GameCloudSecretMeta,
} from '../../shared/game-contract.ts';
import { GameCloudProviderError } from './contract.ts';

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const DEFAULT_KEY_SCOPES: GameCloudApiKeyScope[] = [
  'db',
  'users',
  'storage',
  'functions',
  'ai',
  'secrets',
  'os',
  'usage',
  'mcp',
];

type StoredSecretEntry = {
  value: string;
  updatedAt: string;
};

type StoredApiKeyEntry = {
  id: string;
  label: string;
  prefix: string;
  hashHex: string;
  scopes: GameCloudApiKeyScope[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

type ProjectVaultFile = {
  gameId: string;
  secrets: Record<string, StoredSecretEntry>;
  apiKeys: StoredApiKeyEntry[];
  updatedAt: string;
};

function safeVaultFilename(gameId: string): string {
  const clean = String(gameId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_');
  const hash = createHash('sha256').update(String(gameId || 'default')).digest('hex').slice(0, 8);
  return `${clean.slice(0, 48)}-${hash}.json`;
}

function vaultFilePath(workspace: string, gameId: string): string {
  return path.join(accountDirectory(workspace), 'cloud-secrets', safeVaultFilename(gameId));
}

const vaultLocks = new Map<string, Promise<unknown>>();

async function withVaultLock<T>(workspace: string, gameId: string, fn: () => Promise<T>): Promise<T> {
  const key = vaultFilePath(workspace, gameId);
  const prev = vaultLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tail = prev.then(() => gate, () => gate);
  vaultLocks.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (vaultLocks.get(key) === tail) {
      vaultLocks.delete(key);
    }
  }
}

async function readVault(workspace: string, gameId: string): Promise<ProjectVaultFile> {
  const file = vaultFilePath(workspace, gameId);
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<ProjectVaultFile>;
    if (parsed && typeof parsed === 'object') {
      return {
        gameId: parsed.gameId || gameId,
        secrets: parsed.secrets && typeof parsed.secrets === 'object' ? parsed.secrets : {},
        apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    }
  } catch {
    // Initialize empty vault on first access.
  }
  return {
    gameId,
    secrets: {},
    apiKeys: [],
    updatedAt: new Date().toISOString(),
  };
}

async function writeVault(workspace: string, gameId: string, vault: ProjectVaultFile): Promise<void> {
  const file = vaultFilePath(workspace, gameId);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify({ ...vault, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  await chmod(temp, 0o600).catch(() => {});
  await rename(temp, file);
  await chmod(file, 0o600).catch(() => {});
}

export function assertValidSecretName(raw: string): string {
  const normalized = String(raw || '').trim().toUpperCase();
  if (!SECRET_NAME_RE.test(normalized)) {
    throw new GameCloudProviderError(
      'Secret name must start with A-Z and contain only A-Z, 0-9, or "_" (2–64 chars)',
      400,
      'INVALID_SECRET_NAME',
    );
  }
  return normalized;
}

export function maskSecretValue(value: string): string {
  if (!value) return '••••••';
  if (value.length >= 8) return `••••${value.slice(-4)}`;
  return '••••••';
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export async function listProjectSecrets(workspace: string, gameId: string): Promise<GameCloudSecretMeta[]> {
  const vault = await readVault(workspace, gameId);
  return Object.entries(vault.secrets)
    .map(([name, entry]) => ({
      name,
      maskedValue: maskSecretValue(entry.value),
      updatedAt: entry.updatedAt,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function readProjectSecretsMap(workspace: string, gameId: string): Promise<Record<string, string>> {
  const vault = await readVault(workspace, gameId);
  const out: Record<string, string> = {};
  for (const [name, entry] of Object.entries(vault.secrets)) {
    if (entry?.value) out[name] = entry.value;
  }
  return out;
}

export async function setProjectSecret(
  workspace: string,
  gameId: string,
  name: string,
  value: string,
): Promise<GameCloudSecretMeta> {
  const cleanName = assertValidSecretName(name);
  const cleanValue = String(value ?? '').trim();
  if (!cleanValue) {
    throw new GameCloudProviderError(`Secret "${cleanName}" value cannot be empty`, 400, 'EMPTY_SECRET_VALUE');
  }
  return withVaultLock(workspace, gameId, async () => {
    const vault = await readVault(workspace, gameId);
    const updatedAt = new Date().toISOString();
    vault.secrets[cleanName] = { value: cleanValue, updatedAt };
    await writeVault(workspace, gameId, vault);
    return {
      name: cleanName,
      maskedValue: maskSecretValue(cleanValue),
      updatedAt,
    };
  });
}

export async function setProjectSecretsBatch(
  workspace: string,
  gameId: string,
  secrets: Record<string, string>,
): Promise<GameCloudSecretMeta[]> {
  const entries = Object.entries(secrets).filter(([, val]) => typeof val === 'string' && val.trim().length > 0);
  if (!entries.length) return listProjectSecrets(workspace, gameId);
  return withVaultLock(workspace, gameId, async () => {
    const vault = await readVault(workspace, gameId);
    const now = new Date().toISOString();
    for (const [rawName, rawValue] of entries) {
      const cleanName = assertValidSecretName(rawName);
      vault.secrets[cleanName] = { value: rawValue.trim(), updatedAt: now };
    }
    await writeVault(workspace, gameId, vault);
    return Object.entries(vault.secrets)
      .map(([name, entry]) => ({
        name,
        maskedValue: maskSecretValue(entry.value),
        updatedAt: entry.updatedAt,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

export async function deleteProjectSecret(
  workspace: string,
  gameId: string,
  name: string,
): Promise<{ deleted: string }> {
  const cleanName = assertValidSecretName(name);
  return withVaultLock(workspace, gameId, async () => {
    const vault = await readVault(workspace, gameId);
    if (!vault.secrets[cleanName]) {
      throw new GameCloudProviderError(`Secret "${cleanName}" not found`, 404, 'SECRET_NOT_FOUND');
    }
    delete vault.secrets[cleanName];
    await writeVault(workspace, gameId, vault);
    return { deleted: cleanName };
  });
}

function toApiKeyMeta(entry: StoredApiKeyEntry): GameCloudApiKeyMeta {
  return {
    id: entry.id,
    label: entry.label,
    prefix: entry.prefix,
    scopes: [...entry.scopes],
    createdAt: entry.createdAt,
    ...(entry.lastUsedAt ? { lastUsedAt: entry.lastUsedAt } : {}),
    ...(entry.revokedAt ? { revokedAt: entry.revokedAt } : {}),
  };
}

export async function listProjectApiKeys(workspace: string, gameId: string): Promise<GameCloudApiKeyMeta[]> {
  const vault = await readVault(workspace, gameId);
  return vault.apiKeys
    .map(toApiKeyMeta)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function createProjectApiKey(
  workspace: string,
  gameId: string,
  input: { label?: string; scopes?: GameCloudApiKeyScope[] } = {},
): Promise<{ key: GameCloudApiKeyMeta; rawKey: string }> {
  const label = String(input.label || '').trim() || 'Default Project Key';
  const scopes = Array.isArray(input.scopes) && input.scopes.length
    ? input.scopes.filter((s): s is GameCloudApiKeyScope => DEFAULT_KEY_SCOPES.includes(s))
    : [...DEFAULT_KEY_SCOPES];
  if (!scopes.length) {
    throw new GameCloudProviderError('Select at least one API key scope', 400, 'INVALID_KEY_SCOPES');
  }

  const shortGame = String(gameId || 'game')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8) || 'game';
  const rawKey = `om_cloud_${shortGame}_${randomBytes(18).toString('base64url')}`;
  const entry: StoredApiKeyEntry = {
    id: `key_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    label: label.slice(0, 80),
    prefix: rawKey.slice(0, 20),
    hashHex: hashToken(rawKey),
    scopes,
    createdAt: new Date().toISOString(),
  };

  return withVaultLock(workspace, gameId, async () => {
    const vault = await readVault(workspace, gameId);
    vault.apiKeys.push(entry);
    await writeVault(workspace, gameId, vault);
    return { key: toApiKeyMeta(entry), rawKey };
  });
}

export async function revokeProjectApiKey(
  workspace: string,
  gameId: string,
  keyId: string,
): Promise<GameCloudApiKeyMeta> {
  return withVaultLock(workspace, gameId, async () => {
    const vault = await readVault(workspace, gameId);
    const entry = vault.apiKeys.find(item => item.id === keyId);
    if (!entry) {
      throw new GameCloudProviderError(`API key "${keyId}" not found`, 404, 'API_KEY_NOT_FOUND');
    }
    entry.revokedAt = new Date().toISOString();
    await writeVault(workspace, gameId, vault);
    return toApiKeyMeta(entry);
  });
}

export async function verifyProjectApiKey(
  workspace: string,
  gameId: string,
  rawToken: string,
  requiredScope?: GameCloudApiKeyScope,
): Promise<GameCloudApiKeyMeta | null> {
  const trimmed = String(rawToken || '').trim();
  if (!trimmed.startsWith('om_cloud_')) return null;
  const candidateBuf = Buffer.from(hashToken(trimmed), 'hex');
  const vault = await readVault(workspace, gameId);

  for (const entry of vault.apiKeys) {
    if (entry.revokedAt) continue;
    const storedBuf = Buffer.from(entry.hashHex, 'hex');
    if (storedBuf.length === candidateBuf.length && timingSafeEqual(storedBuf, candidateBuf)) {
      if (requiredScope && !entry.scopes.includes(requiredScope)) {
        throw new GameCloudProviderError(
          `Project API key lacks required "${requiredScope}" scope`,
          403,
          'API_KEY_FORBIDDEN',
        );
      }
      // Do not rewrite the vault on hot-path verification to avoid racing concurrent secret/key mutations.
      return toApiKeyMeta(entry);
    }
  }
  return null;
}

export async function getVaultCounts(
  workspace: string,
  gameId: string,
): Promise<{ secretCount: number; activeKeyCount: number }> {
  const vault = await readVault(workspace, gameId);
  return {
    secretCount: Object.keys(vault.secrets).length,
    activeKeyCount: vault.apiKeys.filter(k => !k.revokedAt).length,
  };
}
