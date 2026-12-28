import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

import {
  decodeCallbackMediaPayload,
  encodeCallbackMediaPayload,
} from './codecs/turn-job-media.ts';

export const DEFAULT_CALLBACK_MAX_ATTEMPTS = 5;
export const DEFAULT_CALLBACK_RETRY_BASE_MS = 1_000;
export const DEFAULT_CALLBACK_RETRY_MAX_MS = 30_000;

export function computeCallbackBackoffMs(
  attempts: number,
  baseMs = DEFAULT_CALLBACK_RETRY_BASE_MS,
  maxMs = DEFAULT_CALLBACK_RETRY_MAX_MS,
): number {
  const safeBase = Math.max(1, baseMs);
  const safeMax = Math.max(safeBase, maxMs);
  const exp = Math.max(0, attempts - 1);
  return Math.min(safeMax, safeBase * (2 ** exp));
}

export type CallbackRetryOptions = {
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  nextAttemptAt?: string;
};

export type CloudTurnJob = {
  id: string;
  idempotencyKey: string;
  workspaceId: string;
  channelId: string;
  payload: unknown;
  status: 'queued' | 'running' | 'cancelled' | 'completed' | 'failed';
  lastHeartbeatAt: string;
  result?: unknown;
  error?: string;
};

export type CallbackDelivery = {
  deliveryId: string;
  jobId: string;
  channelId: string;
  status: 'pending' | 'delivering' | 'delivered' | 'failed';
  attempts: number;
  maxAttempts?: number;
  nextAttemptAt?: string;
  payload: unknown;
  updatedAt: string;
  error?: string;
};

export type TurnJobConsumerHandle = {
  stop: () => Promise<void>;
};

export type TurnJobConsumerOptions = {
  pollIntervalMs?: number;
  maxBatchPerTick?: number;
  concurrency?: number;
  onError?: (error: unknown, job?: CloudTurnJob) => void;
};

export interface CloudTurnJobPort {
  submit(input: { idempotencyKey: string; workspaceId: string; channelId: string; payload: unknown }): Promise<CloudTurnJob>;
  heartbeat(id: string): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  getJob?(id: string): Promise<CloudTurnJob | null>;
  claimNextJob?(): Promise<CloudTurnJob | null>;
  completeJob?(id: string, result?: unknown): Promise<CloudTurnJob | null>;
  failJob?(id: string, error: string): Promise<CloudTurnJob | null>;
  startConsumer?(
    handler: (job: CloudTurnJob) => Promise<void>,
    options?: TurnJobConsumerOptions,
  ): TurnJobConsumerHandle;
  enqueueCallback?(input: { deliveryId?: string; jobId: string; channelId: string; payload: unknown }): Promise<CallbackDelivery>;
  claimPendingCallbacks?(limit?: number): Promise<CallbackDelivery[]>;
  markCallbackDelivered?(deliveryId: string): Promise<CallbackDelivery | null>;
  markCallbackFailed?(deliveryId: string, error: string): Promise<CallbackDelivery | null>;
  scheduleCallbackRetry?(
    deliveryId: string,
    error: string,
    options?: CallbackRetryOptions,
  ): Promise<CallbackDelivery | null>;
  getCallback?(deliveryId: string): Promise<CallbackDelivery | null>;
}

function buildPollingConsumer(
  claimNextJob: () => Promise<CloudTurnJob | null>,
  handler: (job: CloudTurnJob) => Promise<void>,
  options?: TurnJobConsumerOptions,
): TurnJobConsumerHandle {
  const pollIntervalMs = Math.max(20, options?.pollIntervalMs ?? 150);
  const maxBatchPerTick = Math.max(1, options?.maxBatchPerTick ?? 10);
  const concurrency = Math.max(1, options?.concurrency ?? 4);
  let stopped = false;
  let polling = false;
  let activeTick: Promise<void> | null = null;
  const activeJobs = new Set<Promise<void>>();

  const tick = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      for (let i = 0; i < maxBatchPerTick && activeJobs.size < concurrency && !stopped; i += 1) {
        const job = await claimNextJob();
        if (!job) break;
        const run = Promise.resolve().then(() => handler(job)).catch((error) => {
          if (!stopped) options?.onError?.(error, job);
        });
        activeJobs.add(run);
        void run.finally(() => activeJobs.delete(run));
      }
    } catch (error) {
      if (!stopped) options?.onError?.(error);
    } finally {
      polling = false;
    }
  };

  const scheduleTick = () => {
    if (stopped || polling) return;
    activeTick = tick().finally(() => {
      activeTick = null;
    });
  };

  const timer = setInterval(scheduleTick, pollIntervalMs);
  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
  scheduleTick();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (activeTick) {
        await activeTick.catch(() => {
          // fail-open: consumer shutdown waits best-effort for in-flight tick.
        });
      }
      await Promise.allSettled(activeJobs);
    },
  };
}

export function createInMemoryCloudTurnJobPort(): CloudTurnJobPort & {
  jobs: Map<string, CloudTurnJob>;
  callbacks: Map<string, CallbackDelivery>;
} {
  const jobs = new Map<string, CloudTurnJob>();
  const jobQueue: string[] = [];
  const callbacks = new Map<string, CallbackDelivery>();

  const claimNextJob = async (): Promise<CloudTurnJob | null> => {
    while (jobQueue.length > 0) {
      const nextId = jobQueue.shift()!;
      const job = jobs.get(nextId);
      if (!job || job.status !== 'queued') continue;
      job.status = 'running';
      job.lastHeartbeatAt = new Date().toISOString();
      return { ...job };
    }
    return null;
  };

  return {
    jobs,
    callbacks,
    async submit(input) {
      const previous = [...jobs.values()].find((job) => job.idempotencyKey === input.idempotencyKey);
      if (previous) return previous;
      const job: CloudTurnJob = {
        id: randomUUID(),
        ...input,
        status: 'queued',
        lastHeartbeatAt: new Date().toISOString(),
      };
      jobs.set(job.id, job);
      jobQueue.push(job.id);
      return job;
    },
    async heartbeat(id) {
      const job = jobs.get(id);
      if (!job || job.status === 'cancelled' || job.status === 'completed' || job.status === 'failed') return false;
      if (job.status === 'queued') job.status = 'running';
      job.lastHeartbeatAt = new Date().toISOString();
      return true;
    },
    async cancel(id) {
      const job = jobs.get(id);
      if (!job) return false;
      job.status = 'cancelled';
      job.lastHeartbeatAt = new Date().toISOString();
      return true;
    },
    async getJob(id) {
      const job = jobs.get(id);
      return job ? { ...job } : null;
    },
    claimNextJob,
    async completeJob(id, result) {
      const job = jobs.get(id);
      if (!job) return null;
      job.status = 'completed';
      if (result !== undefined) job.result = result;
      job.lastHeartbeatAt = new Date().toISOString();
      return { ...job };
    },
    async failJob(id, error) {
      const job = jobs.get(id);
      if (!job) return null;
      job.status = 'failed';
      job.error = error;
      job.lastHeartbeatAt = new Date().toISOString();
      return { ...job };
    },
    startConsumer(handler, options) {
      return buildPollingConsumer(claimNextJob, handler, options);
    },
    async enqueueCallback(input) {
      const deliveryId = input.deliveryId ?? randomUUID();
      const existing = callbacks.get(deliveryId);
      if (existing) {
        return { ...existing, payload: decodeCallbackMediaPayload(existing.payload) };
      }
      const encodedPayload = JSON.parse(JSON.stringify(encodeCallbackMediaPayload(input.payload)));
      const rec: CallbackDelivery = {
        deliveryId,
        jobId: input.jobId,
        channelId: input.channelId,
        status: 'pending',
        attempts: 0,
        maxAttempts: DEFAULT_CALLBACK_MAX_ATTEMPTS,
        payload: encodedPayload,
        updatedAt: new Date().toISOString(),
      };
      callbacks.set(deliveryId, rec);
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async claimPendingCallbacks(limit = 20) {
      const claimed: CallbackDelivery[] = [];
      const now = Date.now();
      for (const rec of callbacks.values()) {
        if (claimed.length >= limit) break;
        const due = !rec.nextAttemptAt || Date.parse(rec.nextAttemptAt) <= now;
        const isPendingDue = rec.status === 'pending' && due;
        const isStaleDelivering = rec.status === 'delivering' && Date.parse(rec.updatedAt) < now - 30_000;
        if (isPendingDue || isStaleDelivering) {
          rec.status = 'delivering';
          rec.attempts += 1;
          delete rec.nextAttemptAt;
          rec.updatedAt = new Date(now).toISOString();
          try {
            claimed.push({ ...rec, payload: decodeCallbackMediaPayload(rec.payload) });
          } catch (error) {
            rec.status = 'failed';
            rec.error = error instanceof Error ? error.message : String(error);
            rec.updatedAt = new Date().toISOString();
          }
        }
      }
      return claimed;
    },
    async markCallbackDelivered(deliveryId) {
      const rec = callbacks.get(deliveryId);
      if (!rec) return null;
      rec.status = 'delivered';
      delete rec.nextAttemptAt;
      delete rec.error;
      rec.updatedAt = new Date().toISOString();
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async markCallbackFailed(deliveryId, error) {
      const rec = callbacks.get(deliveryId);
      if (!rec) return null;
      rec.status = 'failed';
      rec.error = error;
      delete rec.nextAttemptAt;
      rec.updatedAt = new Date().toISOString();
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async scheduleCallbackRetry(deliveryId, error, retryOptions) {
      const rec = callbacks.get(deliveryId);
      if (!rec) return null;
      const maxAttempts = Math.max(1, retryOptions?.maxAttempts ?? rec.maxAttempts ?? DEFAULT_CALLBACK_MAX_ATTEMPTS);
      rec.maxAttempts = maxAttempts;
      rec.error = error;
      rec.updatedAt = new Date().toISOString();
      if (rec.attempts >= maxAttempts) {
        rec.status = 'failed';
        delete rec.nextAttemptAt;
      } else {
        rec.status = 'pending';
        const delayMs = computeCallbackBackoffMs(
          rec.attempts,
          retryOptions?.retryBaseMs ?? DEFAULT_CALLBACK_RETRY_BASE_MS,
          retryOptions?.retryMaxMs ?? DEFAULT_CALLBACK_RETRY_MAX_MS,
        );
        rec.nextAttemptAt = retryOptions?.nextAttemptAt ?? new Date(Date.now() + delayMs).toISOString();
      }
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async getCallback(deliveryId) {
      const rec = callbacks.get(deliveryId);
      return rec ? { ...rec, payload: decodeCallbackMediaPayload(rec.payload) } : null;
    },
  };
}

const JOB_PREFIX = 'og:turnjob:';
const JOB_IDEM_PREFIX = 'og:turnjob:idem:';
const JOB_QUEUE_KEY = 'og:turnjob:queue';
const CB_HASH_KEY = 'og:turnjob:callbacks';
const CB_CHANNEL_PREFIX = 'og:turnjob:cb:';

/** Durable Redis-backed CloudTurnJobPort for cross-replica job & callback recovery. */
export function createRedisCloudTurnJobPort(
  redis: Redis,
  options?: { claimLockTtlMs?: number },
): CloudTurnJobPort {
  const claimLockTtlMs = Math.max(250, options?.claimLockTtlMs ?? 30_000);

  const claimNextJob = async (): Promise<CloudTurnJob | null> => {
    if (redis.status === 'end' || redis.status === 'close') return null;
    while (true) {
      const jobId = await redis.lpop(JOB_QUEUE_KEY);
      if (!jobId) return null;
      const raw = await redis.get(`${JOB_PREFIX}${jobId}`);
      if (!raw) continue;
      const job = JSON.parse(raw) as CloudTurnJob;
      if (job.status !== 'queued') continue;
      job.status = 'running';
      job.lastHeartbeatAt = new Date().toISOString();
      await redis.set(`${JOB_PREFIX}${job.id}`, JSON.stringify(job), 'EX', 3600);
      return job;
    }
  };

  return {
    async submit(input) {
      const idemKey = `${JOB_IDEM_PREFIX}${input.idempotencyKey}`;
      const existingId = await redis.get(idemKey);
      if (existingId) {
        const raw = await redis.get(`${JOB_PREFIX}${existingId}`);
        if (raw) return JSON.parse(raw) as CloudTurnJob;
      }
      const job: CloudTurnJob = {
        id: randomUUID(),
        ...input,
        status: 'queued',
        lastHeartbeatAt: new Date().toISOString(),
      };
      // Publish the record before claiming the idempotency key so a concurrent loser can always read the winner.
      await redis.set(`${JOB_PREFIX}${job.id}`, JSON.stringify(job), 'EX', 3600);
      const claimed = await redis.set(idemKey, job.id, 'EX', 3600, 'NX');
      if (claimed !== 'OK') {
        await redis.del(`${JOB_PREFIX}${job.id}`);
        const winnerId = await redis.get(idemKey);
        if (winnerId) {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const raw = await redis.get(`${JOB_PREFIX}${winnerId}`);
            if (raw) return JSON.parse(raw) as CloudTurnJob;
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }
        throw new Error('Idempotent turn job winner is temporarily unavailable');
      }
      await redis.rpush(JOB_QUEUE_KEY, job.id);
      return job;
    },
    async heartbeat(id) {
      const raw = await redis.get(`${JOB_PREFIX}${id}`);
      if (!raw) return false;
      const job = JSON.parse(raw) as CloudTurnJob;
      if (job.status === 'cancelled' || job.status === 'completed' || job.status === 'failed') return false;
      job.status = 'running';
      job.lastHeartbeatAt = new Date().toISOString();
      await redis.set(`${JOB_PREFIX}${id}`, JSON.stringify(job), 'EX', 3600);
      return true;
    },
    async cancel(id) {
      const raw = await redis.get(`${JOB_PREFIX}${id}`);
      if (!raw) return false;
      const job = JSON.parse(raw) as CloudTurnJob;
      job.status = 'cancelled';
      job.lastHeartbeatAt = new Date().toISOString();
      await redis.set(`${JOB_PREFIX}${id}`, JSON.stringify(job), 'EX', 3600);
      return true;
    },
    async getJob(id) {
      const raw = await redis.get(`${JOB_PREFIX}${id}`);
      return raw ? (JSON.parse(raw) as CloudTurnJob) : null;
    },
    claimNextJob,
    async completeJob(id, result) {
      const raw = await redis.get(`${JOB_PREFIX}${id}`);
      if (!raw) return null;
      const job = JSON.parse(raw) as CloudTurnJob;
      job.status = 'completed';
      if (result !== undefined) job.result = result;
      job.lastHeartbeatAt = new Date().toISOString();
      await redis.set(`${JOB_PREFIX}${id}`, JSON.stringify(job), 'EX', 3600);
      return job;
    },
    async failJob(id, error) {
      const raw = await redis.get(`${JOB_PREFIX}${id}`);
      if (!raw) return null;
      const job = JSON.parse(raw) as CloudTurnJob;
      job.status = 'failed';
      job.error = error;
      job.lastHeartbeatAt = new Date().toISOString();
      await redis.set(`${JOB_PREFIX}${id}`, JSON.stringify(job), 'EX', 3600);
      return job;
    },
    startConsumer(handler, consumerOptions) {
      return buildPollingConsumer(claimNextJob, handler, consumerOptions);
    },
    async enqueueCallback(input) {
      const deliveryId = input.deliveryId ?? randomUUID();
      const existing = await redis.hget(CB_HASH_KEY, deliveryId);
      if (existing) {
        const parsed = JSON.parse(existing) as CallbackDelivery;
        return { ...parsed, payload: decodeCallbackMediaPayload(parsed.payload) };
      }
      const encodedPayload = encodeCallbackMediaPayload(input.payload);
      const rec: CallbackDelivery = {
        deliveryId,
        jobId: input.jobId,
        channelId: input.channelId,
        status: 'pending',
        attempts: 0,
        maxAttempts: DEFAULT_CALLBACK_MAX_ATTEMPTS,
        payload: encodedPayload,
        updatedAt: new Date().toISOString(),
      };
      await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
      await redis.rpush(`${CB_CHANNEL_PREFIX}${input.channelId}`, deliveryId).catch(() => {
        // fail-open: per-channel callback index is supplementary to canonical hash.
      });
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async claimPendingCallbacks(limit = 20) {
      const all = await redis.hgetall(CB_HASH_KEY);
      const claimed: CallbackDelivery[] = [];
      const now = Date.now();
      for (const [deliveryId, raw] of Object.entries(all)) {
        if (claimed.length >= limit) break;
        const rec = JSON.parse(raw) as CallbackDelivery;
        const due = !rec.nextAttemptAt || Date.parse(rec.nextAttemptAt) <= now;
        const isPendingDue = rec.status === 'pending' && due;
        const isStaleDelivering = rec.status === 'delivering' && Date.parse(rec.updatedAt) < now - claimLockTtlMs;
        if (isPendingDue || isStaleDelivering) {
          const lock = await redis.set(`og:turnjob:cb:lock:${deliveryId}`, '1', 'PX', claimLockTtlMs, 'NX');
          if (lock !== 'OK') continue;
          rec.status = 'delivering';
          rec.attempts += 1;
          delete rec.nextAttemptAt;
          rec.updatedAt = new Date(now).toISOString();
          await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
          try {
            claimed.push({ ...rec, payload: decodeCallbackMediaPayload(rec.payload) });
          } catch (error) {
            rec.status = 'failed';
            rec.error = error instanceof Error ? error.message : String(error);
            rec.updatedAt = new Date().toISOString();
            await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
            await redis.del(`og:turnjob:cb:lock:${deliveryId}`);
            await redis.lrem(`${CB_CHANNEL_PREFIX}${rec.channelId}`, 0, deliveryId).catch(() => {
              // fail-open: per-channel callback index cleanup is best-effort.
            });
          }
        }
      }
      return claimed;
    },
    async markCallbackDelivered(deliveryId) {
      const raw = await redis.hget(CB_HASH_KEY, deliveryId);
      if (!raw) return null;
      const rec = JSON.parse(raw) as CallbackDelivery;
      rec.status = 'delivered';
      delete rec.nextAttemptAt;
      delete rec.error;
      rec.updatedAt = new Date().toISOString();
      await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
      await redis.del(`og:turnjob:cb:lock:${deliveryId}`);
      await redis.lrem(`${CB_CHANNEL_PREFIX}${rec.channelId}`, 0, deliveryId).catch(() => {
        // fail-open: per-channel callback index cleanup is best-effort.
      });
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async markCallbackFailed(deliveryId, error) {
      const raw = await redis.hget(CB_HASH_KEY, deliveryId);
      if (!raw) return null;
      const rec = JSON.parse(raw) as CallbackDelivery;
      rec.status = 'failed';
      rec.error = error;
      delete rec.nextAttemptAt;
      rec.updatedAt = new Date().toISOString();
      await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
      await redis.del(`og:turnjob:cb:lock:${deliveryId}`);
      await redis.lrem(`${CB_CHANNEL_PREFIX}${rec.channelId}`, 0, deliveryId).catch(() => {
        // fail-open: per-channel callback index cleanup is best-effort.
      });
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async scheduleCallbackRetry(deliveryId, error, retryOptions) {
      const raw = await redis.hget(CB_HASH_KEY, deliveryId);
      if (!raw) return null;
      const rec = JSON.parse(raw) as CallbackDelivery;
      const maxAttempts = Math.max(1, retryOptions?.maxAttempts ?? rec.maxAttempts ?? DEFAULT_CALLBACK_MAX_ATTEMPTS);
      rec.maxAttempts = maxAttempts;
      rec.error = error;
      rec.updatedAt = new Date().toISOString();
      if (rec.attempts >= maxAttempts) {
        rec.status = 'failed';
        delete rec.nextAttemptAt;
        await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
        await redis.del(`og:turnjob:cb:lock:${deliveryId}`);
        await redis.lrem(`${CB_CHANNEL_PREFIX}${rec.channelId}`, 0, deliveryId).catch(() => {
          // fail-open: per-channel callback index cleanup is best-effort.
        });
      } else {
        rec.status = 'pending';
        const delayMs = computeCallbackBackoffMs(
          rec.attempts,
          retryOptions?.retryBaseMs ?? DEFAULT_CALLBACK_RETRY_BASE_MS,
          retryOptions?.retryMaxMs ?? DEFAULT_CALLBACK_RETRY_MAX_MS,
        );
        rec.nextAttemptAt = retryOptions?.nextAttemptAt ?? new Date(Date.now() + delayMs).toISOString();
        await redis.hset(CB_HASH_KEY, deliveryId, JSON.stringify(rec));
        await redis.del(`og:turnjob:cb:lock:${deliveryId}`);
      }
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
    async getCallback(deliveryId) {
      const raw = await redis.hget(CB_HASH_KEY, deliveryId);
      if (!raw) return null;
      const rec = JSON.parse(raw) as CallbackDelivery;
      return { ...rec, payload: decodeCallbackMediaPayload(rec.payload) };
    },
  };
}
