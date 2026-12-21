import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { runCommand } from './child-processes.ts';

export function mediaConfig(env: NodeJS.ProcessEnv) {
  function limit(key: string, fallback: number, max = Number.MAX_SAFE_INTEGER) {
    const value = Number(env['OPENTV_' + key] ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0 || value > max) throw new Error('Invalid ' + key);
    return value;
  }
  const partBytes = limit('UPLOAD_PART_BYTES', 10485760, 512 * 1024 ** 2);
  if (partBytes < 5 * 1024 ** 2) throw new Error('S3 parts must be at least 5 MiB');
  return {
    maxBytes: limit('UPLOAD_MAX_BYTES', 524288000),
    partBytes,
    maxClips: limit('STITCH_MAX_CLIPS', 60),
    maxDuration: limit('STITCH_MAX_DURATION_SEC', 1800),
    threads: String(limit('FFMPEG_THREADS', 2)),
    filterThreads: String(limit('FFMPEG_FILTER_THREADS', 2)),
    timeout: limit('FFMPEG_TIMEOUT_MS', 900000, 2147483647),
    concurrency: limit('MEDIA_CONCURRENCY', 4),
    lockDuration: limit('MEDIA_LOCK_DURATION_MS', 180000, 2147483647),
    disk: { available: limit('WORKER_TMP_MAX_BYTES', 8589934592) },
    root: env.TMPDIR || tmpdir(),
    path: env.PATH,
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
    ffprobe: env.FFPROBE_PATH || 'ffprobe',
    sculta: env.SCULTA_BIN || 'sculta-3d',
    fontDir: env.OPENTV_FONT_DIR,
  };
}
export type MediaConfig = ReturnType<typeof mediaConfig>;
export type Sandbox = {
  dir: string;
  config: MediaConfig;
  signal: AbortSignal;
  save: (name: string, source: AsyncIterable<Uint8Array>, length?: number) => Promise<string>;
  run: (binary: string, args: string[]) => Promise<string>;
};

// A single budget is shared by all concurrent jobs in this worker.
export async function withSandbox<T>(config: MediaConfig, work: (sandbox: Sandbox) => Promise<T>) {
  const dir = await mkdtemp(join(config.root, 'opentv-'));
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(config.timeout)]);
  let used = 0;
  function account(total: number) {
    config.disk.available -= total - used;
    used = total;
    if (config.disk.available < 0) throw new Error('Media scratch space exhausted');
  }
  async function measure() {
    let total = 0;
    for (const name of await readdir(dir)) {
      try {
        total += (await stat(join(dir, name))).size;
      } catch (error) {
        // A child can unlink a scratch file after readdir returns.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    account(total);
  }
  async function save(name: string, source: AsyncIterable<Uint8Array>, length?: number) {
    if (length !== undefined && length > Math.min(config.maxBytes, config.disk.available)) {
      throw new Error('Media too large');
    }
    const path = join(dir, name);
    let size = 0;
    await pipeline(source, async function* (chunks) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > config.maxBytes) throw new Error('Media too large');
        account(used + chunk.length);
        yield chunk;
      }
    }, createWriteStream(path, { flags: 'wx' }), { signal });
    if (!size || (length !== undefined && size !== length)) throw new Error('Invalid media length');
    return path;
  }
  async function run(binary: string, args: string[]) {
    signal.throwIfAborted();
    await measure();
    let check: Promise<void> | undefined;
    const timer = setInterval(() => {
      check ??= measure().catch(error => abort.abort(error)).finally(() => { check = undefined; });
    }, 250);
    try {
      return await runCommand(binary, args, dir, {
        PATH: config.path, HOME: dir, TMPDIR: dir, XDG_CACHE_HOME: dir, npm_config_offline: 'true',
      }, signal);
    } finally {
      clearInterval(timer);
      await check;
      await measure();
      signal.throwIfAborted();
    }
  }
  try {
    return await work({ dir, config, signal, save, run });
  } finally {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    } finally {
      config.disk.available += used;
    }
  }
}
