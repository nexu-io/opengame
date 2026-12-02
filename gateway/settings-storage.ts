import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const WIN_BUSY_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

export type RetryBusyFsOptions = {
  platform?: NodeJS.Platform;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  retrySyntaxError?: boolean;
};

type StorageFsOps = {
  readFile?: typeof readFile;
  writeFile?: typeof writeFile;
  rename?: typeof rename;
  mkdir?: typeof mkdir;
  rm?: typeof rm;
};

export type SettingsStorageOptions = RetryBusyFsOptions & {
  fsOps?: StorageFsOps;
};

/**
 * Retry transient Windows NTFS file-lock / sharing-violation errors (EBUSY, EPERM, EACCES)
 * and optional partial-read JSON SyntaxErrors during concurrent read/replace operations.
 * On non-Windows platforms, executes once with zero overhead.
 */
export async function retryBusyFs<T>(
  work: () => Promise<T>,
  options: RetryBusyFsOptions = {},
): Promise<T> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return work();
  const maxAttempts = Math.max(1, options.maxAttempts ?? 6);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 25);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 250);
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const retryable = (typeof code === 'string' && WIN_BUSY_FS_CODES.has(code))
        || (Boolean(options.retrySyntaxError) && error instanceof SyntaxError);
      if (!retryable || attempt >= maxAttempts) throw error;
      const waitMs = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }
}

export async function renameWithWinRetry(
  from: string,
  to: string,
  options: SettingsStorageOptions = {},
): Promise<void> {
  const renameFn = options.fsOps?.rename ?? rename;
  await retryBusyFs(() => renameFn(from, to), options);
}

export async function readSettings<T>(
  file: string,
  fallback: T,
  options: SettingsStorageOptions = {},
): Promise<T> {
  const readFileFn = options.fsOps?.readFile ?? readFile;
  try {
    return await retryBusyFs(
      async () => JSON.parse(await readFileFn(file, 'utf8')) as T,
      { ...options, retrySyntaxError: options.retrySyntaxError ?? true },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return fallback;
    throw Object.assign(new Error('Settings could not be read', { cause: error }), {
      code: 'LOCAL_SETTINGS_UNREADABLE',
      errorSource: 'local' as const,
    });
  }
}

export async function writeSettings(
  file: string,
  value: unknown,
  options: SettingsStorageOptions = {},
): Promise<void> {
  const mkdirFn = options.fsOps?.mkdir ?? mkdir;
  const writeFileFn = options.fsOps?.writeFile ?? writeFile;
  const rmFn = options.fsOps?.rm ?? rm;
  await mkdirFn(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFileFn(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await renameWithWinRetry(temp, file, options);
  } finally {
    await rmFn(temp, { force: true }).catch(() => {});
  }
}
