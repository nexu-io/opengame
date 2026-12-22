import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Pool, PoolClient } from 'pg';
import type { JobStatus } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { CanvasEdge, CanvasNode } from '../../../../../../packages/opentv-shared/types.ts';
import { redis } from '../../runtime.ts';
import { digest } from '../../auth/amr.ts';
import type { MediaJob } from '../media/jobs.ts';
import { orderKey, planSteps, transaction, type Plan, type Step } from './plan.ts';

export interface Ticket {
  workspaceId: string;
  jobId: string;
}

export const queueName = 'tv-worker-gen';
export const mediaQueueName = 'tv-worker-media';
export const channel = (ws: string) => 'tv:events:ws:' + ws + ':';
const planKey = (ws: string, run: string) => 'tv:gen:plan:' + ws + ':' + run;
const slots = (ws: string) => 'tv:video-slots:' + ws;
const retryKey = (ws: string, job: string) => 'tv:gen:retry429:' + ws + ':' + job;
const ticketKey = (ws: string, id: string) => digest(JSON.stringify([ws, id]));

export interface JobErrorInfo {
  errorCode?: string | null;
  errorMessage?: string | null;
}

export function sanitizeJobError(
  code?: string | null,
  message?: string | null,
): { errorCode: string | null; errorMessage: string | null } {
  const rawCode = typeof code === 'string' ? code.trim().replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64) : '';
  const cleanedMsg = typeof message === 'string'
    ? message
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
        .replace(/([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|token|key|secret)=)[^&\s]+/gi, '$1[redacted]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300)
    : '';
  return {
    errorCode: rawCode || null,
    errorMessage: cleanedMsg || null,
  };
}

export function transport(env: NodeJS.ProcessEnv, prefix = 'bull') {
  const connection = redis(env);
  const client = new Redis(connection.url, { password: connection.password, maxRetriesPerRequest: 1 });
  const queue = new Queue<Ticket>(queueName, { prefix, connection: { ...connection, maxRetriesPerRequest: 1 } });
  let mediaQueue: Queue<MediaJob> | undefined;
  const limit = Number(env.OPENTV_VIDEO_CONCURRENCY || 4);
  return {
    client, queue,
    async close() {
      await Promise.all([
        queue.close(),
        mediaQueue ? mediaQueue.close() : Promise.resolve(),
      ]);
      client.disconnect();
    },
    async save(ws: string, run: string, plan: Plan) {
      await client.set(planKey(ws, run), JSON.stringify(plan), 'EX', 7 * 86400);
    },
    async load(ws: string, run: string): Promise<Plan | null> {
      const raw = await client.get(planKey(ws, run));
      return raw && JSON.parse(raw);
    },
    async reserve(ws: string, job: string) {
      return await client.eval(`
        local now = tonumber(redis.call('TIME')[1])
        redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
        if not redis.call('ZSCORE', KEYS[1], ARGV[1]) and redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2])
          then return 0 end
        redis.call('ZADD', KEYS[1], now + 65, ARGV[1])
        redis.call('EXPIRE', KEYS[1], 90)
        return 1`, 1, slots(ws), job, limit) === 1;
    },
    release(ws: string, job: string) {
      return client.zrem(slots(ws), job);
    },
    async bumpRetry429(ws: string, job: string): Promise<number> {
      const key = retryKey(ws, job);
      const count = await client.incr(key);
      await client.expire(key, 3600);
      return count;
    },
    async clearRetry429(ws: string, job: string): Promise<void> {
      await client.del(retryKey(ws, job)).catch(() => {});
    },
    async enqueue(workspaceId: string, jobId: string, delay = 0) {
      await queue.add('video', { workspaceId, jobId }, {
        jobId: ticketKey(workspaceId, jobId), delay, removeOnComplete: true, removeOnFail: true,
      });
    },
    async enqueueMedia(job: MediaJob) {
      if (!mediaQueue) {
        mediaQueue = new Queue<MediaJob>(mediaQueueName, { connection: { ...connection, maxRetriesPerRequest: 1 } });
      }
      const id = 'jobId' in job && job.jobId ? job.jobId : undefined;
      await mediaQueue.add(job.kind, job, {
        ...(id ? { jobId: id } : {}),
        attempts: 2,
        backoff: { type: 'fixed', delay: 3000 },
        removeOnComplete: { age: 86400 },
        removeOnFail: 100,
      });
    },
  };
}
type FullTransport = ReturnType<typeof transport>;
export type Transport = Omit<FullTransport, 'bumpRetry429' | 'clearRetry429' | 'enqueueMedia'>
  & Partial<Pick<FullTransport, 'bumpRetry429' | 'clearRetry429' | 'enqueueMedia'>>;

export interface JobView {
  id: string;
  runId: string;
  projectId: string;
  canvasId: string;
  nodeId: string;
  status: JobStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export const jobView = `SELECT j.job_id AS id, j.run_id AS "runId", r.project_id AS "projectId",
  r.canvas_id AS "canvasId", j.node_id AS "nodeId", j.status,
  j.error_code AS "errorCode", j.error_message AS "errorMessage"
  FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id) WHERE j.workspace_id = $1`;

const blocked = new Set(['failed', 'cancelled', 'cancelling', 'skipped_upstream_failed']);

/**
 * When a whole-canvas Run All batch was confirmed via pilot/quotes (which prices only model-backed nodes),
 * enroll any wired downstream `editor` node into the same DAG run at 0 credits so final FFmpeg stitching
 * runs automatically after all upstream video & audio nodes succeed (and skips cleanly if any upstream fails).
 */
async function maybeEnrollCanvasEditors(
  cx: PoolClient,
  ws: string,
  run: string,
  plan: Plan,
  rows: JobView[],
): Promise<Plan | null> {
  if (!rows.length || plan.steps.some(s => s.modality === 'editor')) return null;
  const first = rows[0];
  // Only enroll on whole-canvas runs (node_id IS NULL on tv_quote_confirmations); never on single-node runs.
  const quoteRes = await cx.query<{ node_id: string | null; quote_id: string }>(
    `SELECT node_id, quote_id FROM tv_quote_confirmations
     WHERE workspace_id=$1 AND project_id=$2 AND execution_id=$3 LIMIT 1`,
    [ws, first.projectId, run],
  ).catch(() => ({ rows: [] as Array<{ node_id: string | null; quote_id: string }> }));
  const quoteRow = quoteRes.rows[0];
  if (!quoteRow || quoteRow.node_id !== null) return null;

  const canvasRes = await cx.query<{ graph: { nodes?: CanvasNode[]; edges?: CanvasEdge[] } }>(
    `SELECT graph FROM tv_canvases WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [ws, first.projectId, first.canvasId],
  ).catch(() => ({ rows: [] as Array<{ graph: { nodes?: CanvasNode[]; edges?: CanvasEdge[] } }> }));
  const graph = canvasRes.rows[0]?.graph;
  if (!graph || !Array.isArray(graph.nodes)) return null;

  let plannedAll: Step[];
  try {
    plannedAll = planSteps({ nodes: graph.nodes, edges: Array.isArray(graph.edges) ? graph.edges : [] });
  } catch {
    return null;
  }

  const existingNodes = new Set(rows.map(r => r.nodeId));
  const editors = plannedAll.filter(
    step =>
      step.modality === 'editor'
      && !existingNodes.has(step.nodeId)
      && step.parents.length > 0
      && step.parents.every(parentId => existingNodes.has(parentId)),
  );
  if (!editors.length) return null;

  const sampleJob = await cx.query<{ amr_workspace_member_id: string; amr_workspace_role: string }>(
    `SELECT amr_workspace_member_id, amr_workspace_role FROM tv_jobs
     WHERE workspace_id=$1 AND run_id=$2 LIMIT 1`,
    [ws, run],
  );
  const memberId = sampleJob.rows[0]?.amr_workspace_member_id;
  const role = sampleJob.rows[0]?.amr_workspace_role;
  if (!memberId || !role) return null;

  const latestSeq = await cx.query<{ seq: string }>(
    `SELECT COALESCE(max(order_seq), 0)::text AS seq FROM tv_video_orders
     WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [ws, first.projectId, first.canvasId],
  );
  let seq = BigInt(latestSeq.rows[0]?.seq ?? '0');

  const addedSteps: Step[] = [];
  for (const editor of editors) {
    const { rows: [insertedJob] } = await cx.query<{ job_id: string }>(
      `INSERT INTO tv_jobs(workspace_id, job_id, run_id, node_id, amr_workspace_member_id, amr_workspace_role)
       VALUES ($1, gen_random_uuid()::text, $2, $3, $4, $5) RETURNING job_id`,
      [ws, run, editor.nodeId, memberId, role],
    );
    const jobId = insertedJob?.job_id;
    if (!jobId) continue;
    const orderSeq = String(++seq);
    await cx.query(
      `INSERT INTO tv_video_orders(workspace_id, project_id, canvas_id, node_id, job_id, order_seq,
         idempotency_key, request_body_sha256, quote_id, execution_id, status, inspect_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',now()) ON CONFLICT DO NOTHING`,
      [ws, first.projectId, first.canvasId, editor.nodeId, jobId, orderSeq, orderKey(ws, jobId, orderSeq), digest(editor.body), quoteRow.quote_id, run],
    );
    rows.push({
      id: jobId,
      runId: run,
      projectId: first.projectId,
      canvasId: first.canvasId,
      nodeId: editor.nodeId,
      status: 'queued',
      errorCode: null,
      errorMessage: null,
    });
    addedSteps.push(editor);
  }
  if (!addedSteps.length) return null;
  return { ...plan, steps: [...plan.steps, ...addedSteps] };
}

// A run lock serializes fan-in. Replaying this after a queue outage is safe:
// BullMQ coalesces pending tickets and only a queued -> submitting CAS can authorize a POST.
export async function advance(db: Pool, bus: Transport, ws: string, run: string, cancelId?: string) {
  let plan = await bus.load(ws, run);
  // A lost/expired snapshot must never cause a paid retry with newly edited inputs.
  // Orders already dispatched still reconcile using their durable PG receipts.
  const ready = new Set<string>();
  let updatedPlan: Plan | null = null;
  const jobs = await transaction(db, async cx => {
    await cx.query('SELECT 1 FROM tv_dag_runs WHERE workspace_id=$1 AND run_id=$2 FOR UPDATE', [ws, run]);
    const { rows } = await cx.query<JobView>(jobView + ' AND j.run_id=$2 FOR UPDATE OF j', [ws, run]);
    if (plan) {
      const enrolled = await maybeEnrollCanvasEditors(cx, ws, run, plan, rows);
      if (enrolled) {
        plan = enrolled;
        updatedPlan = enrolled;
      }
    }
    // Record the cancel intent and skip every dependent in the same transaction.
    // A late paid result may promote the parent to succeeded but cannot restart its children.
    const cancel = rows.find(j => j.id === cancelId);
    if (cancel && ['queued', 'submitting', 'running'].includes(cancel.status)) {
      cancel.status = cancel.status === 'queued' ? 'cancelled' : 'cancelling';
      await cx.query('UPDATE tv_jobs SET status=$3 WHERE workspace_id=$1 AND job_id=$2', [ws, cancel.id, cancel.status]);
      await cx.query(`UPDATE tv_video_orders SET status=$3,
        inspect_at=CASE WHEN inspect_at>now()+interval '30 seconds' THEN inspect_at ELSE now() END
        WHERE workspace_id=$1 AND job_id=$2 AND status IN ('queued','submitting','running')`, [ws, cancel.id, cancel.status]);
    }
    const nodes = new Map(rows.map(j => [j.nodeId, j]));
    if (!plan) {
      const err = sanitizeJobError('plan_expired', 'Generation plan expired before dispatch');
      await cx.query(`UPDATE tv_video_orders o SET status='failed' FROM tv_jobs j
        WHERE j.workspace_id=$1 AND j.run_id=$2 AND j.status='queued' AND o.workspace_id=j.workspace_id
        AND o.job_id=j.job_id AND o.status='queued' AND o.task_id IS NULL`, [ws, run]);
      await cx.query(
        `UPDATE tv_jobs SET status='failed', error_code=COALESCE(error_code,$3), error_message=COALESCE(error_message,$4)
         WHERE workspace_id=$1 AND run_id=$2 AND status='queued'`,
        [ws, run, err.errorCode, err.errorMessage],
      );
      for (const job of rows) {
        if (job.status === 'queued') {
          job.status = 'failed';
          job.errorCode ??= err.errorCode;
          job.errorMessage ??= err.errorMessage;
        }
      }
    }
    for (const step of plan?.steps ?? []) {
      const job = nodes.get(step.nodeId);
      if (!job || job.status !== 'queued') continue;
      const parentJobs = step.parents.map(id => nodes.get(id)).filter((j): j is JobView => Boolean(j));
      const failedParents = parentJobs.filter(j => blocked.has(j.status));
      if (failedParents.length > 0) {
        const failedIds = failedParents.map(j => j.nodeId);
        const firstCause = failedParents.find(j => j.errorMessage)?.errorMessage;
        const err = sanitizeJobError(
          'skipped_upstream_failed',
          firstCause
            ? `Upstream node failed (${failedIds.join(', ')}): ${firstCause}`
            : `Skipped because upstream node failed: ${failedIds.join(', ')}`,
        );
        job.status = 'skipped_upstream_failed';
        job.errorCode = err.errorCode;
        job.errorMessage = err.errorMessage;
        await cx.query(
          `UPDATE tv_jobs SET status='skipped_upstream_failed', error_code=$3, error_message=$4
           WHERE workspace_id=$1 AND job_id=$2`,
          [ws, job.id, err.errorCode, err.errorMessage],
        );
        await cx.query(`UPDATE tv_video_orders SET status='cancelled' WHERE workspace_id=$1 AND job_id=$2 AND status='queued'`, [ws, job.id]);
      } else if (parentJobs.length === step.parents.length && parentJobs.every(j => j.status === 'succeeded')) {
        ready.add(job.id);
      }
    }
    const states = new Set(rows.map(j => j.status));
    const status = states.has('cancelling') ? 'cancelling'
      : (states.has('queued') || states.has('running') || states.has('submitting')) ? 'running'
      : states.has('failed') ? 'failed' : states.size === 1 && states.has('succeeded') ? 'succeeded' : 'cancelled';
    await cx.query('UPDATE tv_dag_runs SET status=$3 WHERE workspace_id=$1 AND run_id=$2', [ws, run, status]);
    return rows;
  });
  if (updatedPlan) {
    await bus.save(ws, run, updatedPlan);
  }
  for (const job of jobs) {
    if (ready.has(job.id)) await bus.enqueue(ws, job.id);
    if (job.status === 'cancelled' || job.status === 'skipped_upstream_failed') {
      await bus.queue.remove(ticketKey(ws, job.id));
    }
    await bus.client.publish(channel(ws) + 'proj:' + job.projectId, JSON.stringify({
      type: 'job:progress', projectId: job.projectId, canvasId: job.canvasId, nodeId: job.nodeId,
      jobId: job.id, payload: { job }, timestamp: new Date().toISOString(),
    }));
  }
  return jobs;
}
