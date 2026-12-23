import { once } from 'node:events';
import type { Job, JobsOptions, Queue } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../db/client.ts';
import { jobs } from '../db/schema/jobs.ts';
import { createLogger } from './logger.ts';
import { isDemotionReply, RedisReplyLost } from './redis-client.ts';

const CHECK_BUDGET_MS = 3000;

// These dispatches follow a committed job row. Their callers roll back receipts,
// tickets or reservations on definite rejection. A lost response is not rejection.
const durableJobs = new Set([
  'generate_media', 'resume_generation', 'retry_save_generation', 'export_render',
  'freeze_frame', 'loudness_normalize', 'upload_commit', 'url_fetch',
]);

type Admission = {
  db?: Database;
  client: Redis;
  queue: Queue;
  name: string;
  data: object;
  options: JobsOptions;
};

// Read only after confirming the queue entry is missing. A worker may have
// completed and removed it in the meantime. Only the worker can claim the row.
async function stillQueued(db: Database, name: string, workspaceId: string, jobId: string) {
  const [row] = await db.select({
    state: jobs.state, kind: jobs.kind, stage: jobs.stage, remoteId: jobs.remoteId, claim: jobs.claimToken,
    started: jobs.startedAt, deleted: jobs.deletedAt, terminal: jobs.terminalAt, savePending: jobs.savePending,
  }).from(jobs).where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId))).limit(1);
  // Older export and ingest workers can run a redelivery without claiming it.
  return name === 'generate_media' && row?.kind === 'media_generate' && row.state === 'queued' &&
    (row.stage === 'queued' || row.stage === 'queued_busy') && row.savePending === false &&
    row.remoteId == null && row.claim == null && row.started == null && row.deleted == null && row.terminal == null;
}

export async function addQueueJob(input: Admission): Promise<Job | undefined> {
  const { queue, name, data, options, client } = input;
  const add = () => queue.add(name, data, options);
  if (!durableJobs.has(name) || !options.jobId ||
      !('workspaceId' in data) || typeof data.workspaceId !== 'string' ||
      !('jobId' in data) || typeof data.jobId !== 'string') return add();

  // A pending add may still reach Redis. Never repair it on a local timeout.
  const timeout = new Error('Queue admission is still pending');
  let pendingTimer: NodeJS.Timeout | undefined;
  const initial = client.stream;
  let demoted: boolean;
  try {
    return await Promise.race([
      add(),
      new Promise<never>((_, reject) => {
        pendingTimer = setTimeout(() => reject(timeout), 10_000);
      }),
    ]);
  } catch (error) {
    if (error === timeout) return undefined;
    demoted = isDemotionReply(error);
    if (!demoted && !(error instanceof RedisReplyLost)) throw error;
  } finally {
    clearTimeout(pendingTimer);
  }

  // Bound the lookup and any single repair. Never schedule a write from a late lookup.
  const id = options.jobId;
  const { workspaceId, jobId } = data;
  const controller = new AbortController();
  const deadline = new Promise<undefined>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  const expires = performance.now() + CHECK_BUDGET_MS;
  const timer = setTimeout(() => controller.abort(), CHECK_BUDGET_MS);
  async function reconcile() {
    // ioredis can reject READONLY just before the old socket actually closes.
    if (client.status !== 'ready' || (demoted && client.stream === initial)) {
      await once(client, 'ready', { signal: controller.signal });
    }
    const socket = client.stream;
    const current = () => !controller.signal.aborted && performance.now() < expires &&
      socket && socket !== initial && !socket.destroyed && client.stream === socket && client.status === 'ready';
    if (!current()) return;
    const role = await client.info('replication');
    if (!current() || !/^role:master\r?$/m.test(role)) return;
    const existing = await queue.getJob(id);
    if (existing !== undefined) return existing;
    if (!current() || !input.db || id !== jobId) return;
    if (!await stillQueued(input.db, name, workspaceId, jobId) || !current()) return;
    return add();
  }
  try {
    return await Promise.race([reconcile(), deadline]);
  } catch {
    createLogger().warn('Queue admission check failed. Preserving the durable job.', { name });
  } finally {
    clearTimeout(timer);
  }
  return undefined;
}
