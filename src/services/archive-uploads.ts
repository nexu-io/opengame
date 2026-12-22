import { randomUUID } from 'node:crypto';
import { addAbortSignal } from 'node:stream';
import type { ShutdownCoordinator } from '../infra/shutdown.ts';
import type { Logger } from '../infra/logger.ts';
import type { Redis } from 'ioredis';
import { WEB_ZIP_LIMIT_BYTES } from '../../shared/project-archive.ts';
import { validateStableRequestId } from '../../shared/project-validation.ts';
import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';
import type { StoragePort } from '../contracts/storage.ts';

const ttl = 900;
const cleanup = 'archive:staging:expiry';
const invalid = () => new CloudError('INVALID_ARGUMENT', 'Invalid or expired archive upload.', { status: 400, applied: false });
const busy = () => new CloudError('RATE_LIMITED', 'An import is already pending.', { status: 429, applied: false });
const timeout = () => new CloudError('TIMEOUT', 'Archive queue wait expired.', { status: 503, applied: false });

export class ArchiveQueue {
  private active = false;
  private waiting = new Set<() => void>();

  async run<T>(signal: AbortSignal, task: () => Promise<T>, waitMs = 60_000): Promise<T> {
    signal.throwIfAborted();
    if (this.active) {
      await new Promise<void>((resolve, reject) => {
        const deadline = performance.now() + waitMs;
        const finish = (error?: Error) => {
          clearTimeout(timer);
          this.waiting.delete(start);
          signal.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve();
        };
        const start = () => {
          if (performance.now() >= deadline) return finish(timeout());
          this.active = true;
          finish();
        };
        const abort = () => finish(signal.reason);
        const timer = setTimeout(() => finish(timeout()), waitMs);
        signal.addEventListener('abort', abort, { once: true });
        this.waiting.add(start);
      });
    }
    this.active = true;
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      this.active = false;
      while (!this.active && this.waiting.size) this.waiting.values().next().value!();
    }
  }
}

type Store = Pick<StoragePort, 'presignPut' | 'getObjectStream' | 'deleteObject'>;
type Registry = Pick<Redis, 'get' | 'set' | 'eval' | 'zadd' | 'zrangebyscore' | 'zrem'>;
type Ticket = { key: string; bytes: number; requestId: string; workspace: string; owner: string };

export class ArchiveUploads {
  private readonly queue = new ArchiveQueue();
  private readonly redis: Registry;
  private readonly storage: Store;

  constructor(redis: Registry, storage: Store) {
    this.redis = redis;
    this.storage = storage;
  }

  async prepare(auth: AuthContext, bytes: number, requestId: string) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > WEB_ZIP_LIMIT_BYTES) throw invalid();
    try { validateStableRequestId(requestId); } catch { throw invalid(); }
    const id = randomUUID();
    const key = `workspaces/${auth.workspaceId}/archive-staging/${id}.zip`;
    const ticket: Ticket = { key, bytes, requestId, workspace: auth.workspaceId, owner: auth.appUserId ?? auth.userId };
    await this.redis.zadd(cleanup, Date.now() + (ttl + 3600) * 1000, key);
    await this.redis.set('archive:ticket:' + id, JSON.stringify(ticket), 'EX', ttl);
    const url = await this.storage.presignPut(key, {
      contentType: 'application/zip', contentLength: bytes, expiresInSec: ttl, createOnly: true,
    });
    return { id, url };
  }

  async sweep() {
    const keys = await this.redis.zrangebyscore(cleanup, 0, Date.now(), 'LIMIT', 0, 100);
    for (const key of keys) {
      await this.redis.zadd(cleanup, 'XX', Date.now() + 300_000, key);
      await this.storage.deleteObject(key);
      await this.redis.zrem(cleanup, key);
    }
  }

  async complete<T>(auth: AuthContext, id: string, signal: AbortSignal,
    processZip: (zip: Buffer, requestId: string, signal: AbortSignal) => Promise<T>) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw invalid();
    const raw = await this.redis.get('archive:ticket:' + id);
    if (!raw) throw invalid();
    const ticket: Ticket = JSON.parse(raw);
    const owner = auth.appUserId ?? auth.userId;
    if (ticket.owner !== owner || ticket.workspace !== auth.workspaceId) throw invalid();
    return this.admit(auth, signal, async (abort) => {
      if (!await this.redis.get('archive:ticket:' + id)) throw invalid();
      const { stream, contentLength } = await this.storage.getObjectStream(ticket.key);
      addAbortSignal(abort, stream);
      try {
        if (contentLength !== undefined && contentLength !== ticket.bytes) throw invalid();
        const zip = Buffer.allocUnsafeSlow(ticket.bytes);
        let offset = 0;
        for await (const part of stream) {
          if (offset + part.length > ticket.bytes) throw invalid();
          zip.set(part, offset);
          offset += part.length;
        }
        abort.throwIfAborted();
        if (offset !== ticket.bytes) throw invalid();
        return processZip(zip, ticket.requestId, abort);
      } finally {
        stream.destroy();
      }
    });
  }

  async admit<T>(auth: AuthContext, signal: AbortSignal, task: (signal: AbortSignal) => Promise<T>) {
    const owner = auth.appUserId ?? auth.userId;
    const key = 'archive:position:' + owner;
    const token = randomUUID();
    if (!await this.redis.set(key, token, 'EX', 120, 'NX')) throw busy();
    const lost = new AbortController();
    const abort = AbortSignal.any([signal, lost.signal]);
    const renew = async () => {
      const ok = await this.redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('expire',KEYS[1],120) end", 1, key, token);
      if (!ok) lost.abort(busy());
    };
    const heartbeat = setInterval(() => void renew().catch(() => lost.abort(busy())), 30_000);
    try {
      return await this.queue.run(abort, () => task(abort));
    } finally {
      clearInterval(heartbeat);
      // fail-open: A failed release expires automatically and must not mask a committed import.
      await this.redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end", 1, key, token).catch(() => undefined);
    }
  }
}

export function startArchiveUploads(redis: Registry, storage: Store, shutdown: ShutdownCoordinator, logger: Logger) {
  const uploads = new ArchiveUploads(redis, storage);
  const timer = setInterval(() => {
    void uploads.sweep().catch(() => logger.warn('Archive staging cleanup failed'));
  }, 60_000);
  timer.unref();
  shutdown.register('archive-cleanup', () => clearInterval(timer));
  return uploads;
}
