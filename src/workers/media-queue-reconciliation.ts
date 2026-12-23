import type { Queue } from 'bullmq';
import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { QUEUE_NAMES, resumeQueueJobId, retrySaveQueueJobId, type MediaGenerateJobName } from '../contracts/jobs.ts';
import type { Database } from '../db/client.ts';
import { asUpdate } from '../db/helpers.ts';
import { jobs } from '../db/schema/jobs.ts';
import type { Logger } from '../infra/logger.ts';
import { validateMediaGeneratePayload } from '../infra/queues.ts';
import { jobChannel, projectChannel, type RedisEventBus } from '../infra/redis.ts';
import { DEFAULT_GENERATION_LOST_TIMEOUT_MS } from '../services/tracking-reconciliation.ts';

export const MEDIA_RECONCILE_BATCH_SIZE = 50;

// Keep the scan on idx_jobs_workspace_active and avoid fetching prompts or outputs.
const columns = {
  id: jobs.id,
  workspaceId: jobs.workspaceId,
  stage: jobs.stage,
  remoteId: jobs.remoteId,
  savePending: jobs.savePending,
  claimToken: jobs.claimToken,
  resumeRequest: sql<string | null>`${jobs.inputPayload}->>'__resumeRequestId'`,
  saveRequest: sql<string | null>`${jobs.resultJson}->>'retrySaveRequestId'`,
};
type Candidate = {
  id: string;
  workspaceId: string;
  stage: string | null;
  remoteId: string | null;
  savePending: boolean;
  claimToken: string | null;
  resumeRequest: string | null;
  saveRequest: string | null;
};

function delivery(row: Candidate): { name: MediaGenerateJobName; jobId: string } | undefined {
  if (row.savePending) {
    // Retry-save preserves the failed attempt's claim token as part of its queue ID.
    if (!row.remoteId || !row.saveRequest || row.stage !== 'saving') return;
    return { name: 'retry_save_generation', jobId: retrySaveQueueJobId(row.id, row.claimToken, row.saveRequest) };
  }
  if (row.claimToken || row.stage === 'saving') return;
  if (row.stage === 'resuming') {
    // Older resume requests did not persist their request ID. Never guess another queue key.
    if (!row.remoteId || !row.resumeRequest) return;
    return { name: 'resume_generation', jobId: resumeQueueJobId(row.id, row.resumeRequest) };
  }
  if (row.remoteId) return { name: 'resume_generation', jobId: row.id };
  if (row.stage === 'queued' || row.stage === 'queued_busy') return { name: 'generate_media', jobId: row.id };
}

// A BullMQ producer may wait indefinitely during failover. Bound each wait, particularly
// while holding a PG row lock. A late add is still fenced by the stable ID and PG claim.
class QueueTimeout extends Error {}

async function bounded<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new QueueTimeout('Media queue unavailable')), 2_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// A missing hash alone is insufficient. Check the lock, BullMQ indexes and replication
// role on the same live QueueService connection while holding the PostgreSQL row.
async function confirmMissing(queue: Queue, id: string) {
  const client = queue.opts.connection;
  if (!(client instanceof Redis) || client.status !== 'ready') throw new Error('Queue unavailable');
  const socket = client.stream;
  const key = queue.toKey(id);
  const state = await bounded(queue.getJobState(id));
  const [exists, info] = await bounded(Promise.all([
    client.exists(key, key + ':lock'), client.info('replication'),
  ]));
  if (!socket || client.stream !== socket || client.status !== 'ready' || !/^role:master\r?$/m.test(info)) {
    throw new Error('Queue primary unavailable');
  }
  return exists === 0 && state === 'unknown';
}

type ImportType = 'url_fetch' | 'upload_commit' | 'freeze_frame' | 'loudness_normalize';
const importType = sql<ImportType | null>`case
  when ${jobs.stage} in ('loudness_normalize','freeze_frame') then ${jobs.stage}
  when ${jobs.stage} = 'queued' then case
    when ${jobs.inputPayload}->>'operation' = 'upload_commit' or ${jobs.inputPayload}->>'kind' = 'upload_ticket' then 'upload_commit'
    when ${jobs.inputPayload}->>'operation' = 'url_fetch' or ${jobs.inputPayload}->>'kind' = 'url' then 'url_fetch'
  end end`;

export async function reconcileMediaQueue(
  db: Database, queue: Queue, logger: Logger, eventBus?: Pick<RedisEventBus, 'publish'>, nowMs = Date.now(),
) {
  const render = queue.name === QUEUE_NAMES.renderExport;
  const ingest = queue.name === QUEUE_NAMES.mediaIngest;
  if (!render && !ingest && queue.name !== QUEUE_NAMES.mediaGenerate) throw new Error('Unsupported recovery queue');
  const kind = render ? 'export_render' : ingest ? 'media_ingest' : 'media_generate';
  // Use the existing lost-export window (twice the export deadline) and allow two
  // five-minute download windows before reporting a missing ingest.
  const ageMs = render ? 60 * 60_000 : ingest ? 10 * 60_000 : DEFAULT_GENERATION_LOST_TIMEOUT_MS;
  const targetFor = (row: Candidate) => kind === 'media_generate' ? delivery(row) : { name: kind, jobId: row.id } as const;
  const counts = { queue: queue.name, failed: 0, missingIngest: 0, scanned: 0, present: 0, unreadable: 0, requeued: 0, skipped: 0, errors: 0 };
  const cursorKey = queue.toKey('reconcile-cursor');
  const eligible = and(
    eq(jobs.kind, kind),
    render ? and(isNull(jobs.startedAt), isNull(jobs.claimToken), isNull(jobs.workerId)) : undefined,
    ingest ? isNotNull(importType) : undefined,
    sql`${jobs.state} = 'queued'`,
    isNull(jobs.deletedAt),
    isNull(jobs.terminalAt),
    lt(jobs.updatedAt, new Date(nowMs - ageMs)),
  );

  try {
    const redis = await bounded(queue.client);
    if (redis.status !== 'ready') throw new Error('Media queue unavailable');
    const cursor = await bounded(redis.get(cursorKey));
    // One scheduler tick per minute. Keep at most one page of opaque identifiers,
    // shared across instances. A gap or a changed row requires a fresh observation.
    const round = Math.floor(nowMs / 60_000);
    const observations = (tick: number) => queue.toKey(`missing-ingest-${tick}-${cursor ?? 'first'}`);
    const prior = ingest ? await bounded(redis.get(observations(round - 1))) : null;
    const previous = new Set(prior?.split(','));
    const missing: string[] = [];
    const confirmed = new Map<ImportType, number>();
    const inspect = async (jobId: string, row: Candidate) => {
      try {
        return await bounded(queue.getJob(jobId)) === undefined ? 'missing' : 'present';
      } catch (error) {
        // An isolated hash can be malformed. A timed-out or disconnected queue must stop the page.
        if (error instanceof QueueTimeout || redis.status !== 'ready') throw error;
        await bounded(redis.get(cursorKey));
        // Queue IDs may contain user request IDs. Log only the database UUIDs.
        logger.warn('Unreadable media queue record', {
          queue: queue.name, workspaceId: row.workspaceId, jobId: row.id,
        });
        return 'unreadable';
      }
    };
    const [workspace, id] = cursor?.split('/') ?? [];
    const rows = await db.select(columns).from(jobs).where(and(
      eligible,
      workspace && id ? sql`(${jobs.workspaceId}, ${jobs.id}) > (${workspace}, ${id})` : undefined,
    )).orderBy(jobs.workspaceId, jobs.id).limit(MEDIA_RECONCILE_BATCH_SIZE);

    for (const row of rows) {
      counts.scanned++;
      const target = targetFor(row);
      if (!target) {
        counts.skipped++;
        continue;
      }
      // Check the job hash regardless of state, including retained terminal records.
      const initial = await inspect(target.jobId, row);
      if (initial !== 'missing') {
        counts[initial]++;
        continue;
      }
      const result = await db.transaction(async (tx) => {
        const scope = and(eligible, eq(jobs.workspaceId, row.workspaceId), eq(jobs.id, row.id));
        const [current] = await tx.select({
          ...columns, projectId: jobs.projectId, updatedAt: jobs.updatedAt,
          importType: ingest ? importType : sql<null>`null`,
        }).from(jobs)
          .where(scope).for('update', { skipLocked: true });
        const next = current && targetFor(current);
        if (!next || next.jobId !== target.jobId || next.name !== target.name) return 'skipped';
        const checked = await inspect(target.jobId, current);
        if (checked !== 'missing') return checked;
        if (next.name === 'media_ingest' || next.name === 'export_render') {
          if (!await confirmMissing(queue, current.id)) return 'present';
          // Ingest handlers can still write after losing the Redis record, even while PG
          // says queued. Only render workers atomically claim a queued row before work.
          if (next.name === 'media_ingest') {
            if (!current.importType) return 'skipped';
            return { kind: 'media_ingest' as const, type: current.importType, key: `${current.id}/${current.importType}/${current.updatedAt.getTime()}` };
          }
          const now = new Date();
          const failure = {
            state: 'failed' as const, stage: 'failed', errorCode: 'QUEUE_ENQUEUE_FAILED',
            errorMessage: 'Failed to enqueue render job',
          };
          const [updated] = await tx.update(jobs).set(asUpdate(jobs, {
            ...failure, failureStage: 'enqueue', terminalAt: now, updatedAt: now,
          })).where(scope).returning({ id: jobs.id });
          if (!updated) return 'skipped';
          return { ...failure, jobId: current.id, workspaceId: current.workspaceId, projectId: current.projectId,
            kind: 'export_render' as const, progress: 0, ts: now.getTime() };
        }
        const payload = validateMediaGeneratePayload(next.name, {
          jobId: current.id, workspaceId: current.workspaceId, remoteId: current.remoteId,
        });
        // Explicit user retries can replace terminal entries. Reconciliation must never
        // remove one, so use BullMQ's atomic add-by-ID directly.
        await bounded(queue.add(next.name, payload, {
          jobId: next.jobId, attempts: 1, priority: next.name === 'generate_media' ? 1 : 0,
        }));
        return 'requeued';
      });
      if (typeof result === 'string') {
        counts[result]++;
      } else if (result.kind === 'media_ingest') {
        missing.push(result.key);
        if (previous.has(result.key)) {
          counts.missingIngest++;
          confirmed.set(result.type, (confirmed.get(result.type) ?? 0) + 1);
        }
      } else {
        counts.failed++;
        if (!eventBus) continue;
        const { jobId, workspaceId, projectId, state, stage, progress, ts } = result;
        const notices = [eventBus.publish(jobChannel(jobId), result)];
        if (projectId) notices.push(eventBus.publish(projectChannel(workspaceId, projectId), {
          type: 'render-updated', workspaceId, projectId, jobId, state, stage, progress, ts,
        }));
        await bounded(Promise.all(notices)).catch(() => { counts.errors++; });
      }
    }

    if (ingest) {
      const client = queue.opts.connection;
      if (!(client instanceof Redis)) throw new Error('Queue unavailable');
      for (const [type, count] of confirmed) {
        if (await bounded(client.set(queue.toKey(`missing-warning-${type}`), '1', 'EX', 3600, 'NX'))) {
          logger.warn('Missing ingest deliveries require review', { type, count });
        }
      }
      // Revisit the same full page once before advancing, even with more than 50 candidates.
      if (missing.length && (!prior || (!cursor && rows.length < MEDIA_RECONCILE_BATCH_SIZE))) {
        await bounded(redis.set(observations(round), missing.join(','), { EX: 180 }));
      }
    }
    // Shared keyset pagination advances past healthy jobs even when workers alternate.
    if (!missing.length || prior) {
      const last = rows.at(-1);
      if (last && rows.length === MEDIA_RECONCILE_BATCH_SIZE) {
        await bounded(redis.set(cursorKey, `${last.workspaceId}/${last.id}`, { EX: 3600 }));
      } else if (cursor) {
        await bounded(redis.del(cursorKey));
      }
    }
  } catch {
    // No error payloads: Redis errors can contain command arguments.
    counts.errors++;
  }
  counts.errors += counts.unreadable;
  if (counts.errors || counts.skipped || counts.failed) logger.warn('Media queue reconciliation incomplete', counts);
  else if (counts.scanned) logger.info('Media queue reconciliation finished', counts);
  return counts;
}
