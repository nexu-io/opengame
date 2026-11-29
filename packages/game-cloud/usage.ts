import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  GameCloudAiActivityItem,
  GameCloudUsageRange,
  GameCloudUsageSummary,
} from '../../shared/game-contract.ts';
import { BACKEND_DIR, writeJsonAtomic } from './isolation.ts';
import { getStorageStats } from './storage.ts';

const MAX_AI_LOG_ENTRIES = 200;

type UsageStoreFile = {
  dbRequests: number;
  functionCalls: number;
  mcpCalls: number;
  createdAt: string;
  updatedAt: string;
  aiActivity: GameCloudAiActivityItem[];
};

function usageFilePath(gameDir: string): string {
  return path.join(gameDir, BACKEND_DIR, 'usage.json');
}

function defaultUsageStore(): UsageStoreFile {
  const now = new Date().toISOString();
  return {
    dbRequests: 0,
    functionCalls: 0,
    mcpCalls: 0,
    createdAt: now,
    updatedAt: now,
    aiActivity: [],
  };
}

async function readUsageStore(gameDir: string): Promise<UsageStoreFile> {
  try {
    const parsed = JSON.parse(await readFile(usageFilePath(gameDir), 'utf8')) as Partial<UsageStoreFile>;
    if (parsed && typeof parsed === 'object') {
      return {
        dbRequests: typeof parsed.dbRequests === 'number' ? parsed.dbRequests : 0,
        functionCalls: typeof parsed.functionCalls === 'number' ? parsed.functionCalls : 0,
        mcpCalls: typeof parsed.mcpCalls === 'number' ? parsed.mcpCalls : 0,
        createdAt: parsed.createdAt || new Date().toISOString(),
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        aiActivity: Array.isArray(parsed.aiActivity) ? parsed.aiActivity : [],
      };
    }
  } catch {
    // Initialize empty ledger when file doesn't exist yet.
  }
  return defaultUsageStore();
}

export async function recordCloudUsage(
  gameDir: string,
  delta: { dbRequests?: number; functionCalls?: number; mcpCalls?: number },
): Promise<void> {
  const store = await readUsageStore(gameDir);
  if (typeof delta.dbRequests === 'number' && delta.dbRequests > 0) {
    store.dbRequests += delta.dbRequests;
  }
  if (typeof delta.functionCalls === 'number' && delta.functionCalls > 0) {
    store.functionCalls += delta.functionCalls;
  }
  if (typeof delta.mcpCalls === 'number' && delta.mcpCalls > 0) {
    store.mcpCalls += delta.mcpCalls;
  }
  store.updatedAt = new Date().toISOString();
  await writeJsonAtomic(usageFilePath(gameDir), store);
}

export async function recordAiActivity(
  gameDir: string,
  entry: Omit<GameCloudAiActivityItem, 'id' | 'createdAt'>,
): Promise<GameCloudAiActivityItem> {
  const store = await readUsageStore(gameDir);
  const item: GameCloudAiActivityItem = {
    id: `ai_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  store.aiActivity = [item, ...store.aiActivity].slice(0, MAX_AI_LOG_ENTRIES);
  store.updatedAt = item.createdAt;
  await writeJsonAtomic(usageFilePath(gameDir), store);
  return item;
}

function cutoffForRange(range: GameCloudUsageRange): number {
  const now = Date.now();
  if (range === '24h') return now - 24 * 60 * 60 * 1000;
  if (range === '7d') return now - 7 * 24 * 60 * 60 * 1000;
  return now - 30 * 24 * 60 * 60 * 1000;
}

export async function readCloudUsageSummary(
  gameDir: string,
  range: GameCloudUsageRange = '24h',
  creditLimit = 1000,
): Promise<GameCloudUsageSummary> {
  const [store, storage] = await Promise.all([
    readUsageStore(gameDir),
    getStorageStats(gameDir),
  ]);
  const cutoff = cutoffForRange(range);
  const filteredAi = store.aiActivity.filter(item => {
    const ts = Date.parse(item.createdAt);
    return Number.isFinite(ts) ? ts >= cutoff : true;
  });

  const aiRequests = filteredAi.length;
  const aiCreditsUsed = Number(
    filteredAi.reduce((acc, item) => acc + (Number.isFinite(item.credits) ? item.credits : 0), 0).toFixed(2),
  );
  const okCount = filteredAi.filter(item => item.status === 'ok').length;
  const aiSuccessRate = aiRequests > 0 ? Math.round((okCount / aiRequests) * 100) : null;
  const aiAvgLatencyMs = aiRequests > 0
    ? Math.round(filteredAi.reduce((acc, item) => acc + (Number.isFinite(item.latencyMs) ? item.latencyMs : 0), 0) / aiRequests)
    : null;

  const totalHours = Math.max(
    0,
    Number(((Date.now() - Date.parse(store.createdAt || new Date().toISOString())) / 3_600_000).toFixed(2)),
  );

  return {
    range,
    dbRequests: store.dbRequests,
    dbHours: store.dbRequests > 0 ? Math.max(0.01, totalHours) : 0,
    storageBytes: storage.totalBytes,
    storageFiles: storage.fileCount,
    bucketCount: storage.bucketCount,
    functionCalls: store.functionCalls,
    mcpCalls: store.mcpCalls,
    aiRequests,
    aiCreditsUsed,
    aiCreditLimit: Math.max(0, creditLimit),
    aiSuccessRate,
    aiAvgLatencyMs,
    aiActivity: filteredAi,
    updatedAt: store.updatedAt,
  };
}
