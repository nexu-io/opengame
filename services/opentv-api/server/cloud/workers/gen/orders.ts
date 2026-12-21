import type { Pool } from 'pg';
import { digest, type Amr, type Attribution } from '../../auth/amr.ts';
import { writeTake, type Media } from './media.ts';
import { orderKey, transaction } from './plan.ts';
import { advance, type Ticket, type Transport } from './queue.ts';

interface Order extends Attribution {
  job_id: string;
  run_id: string;
  order_seq: string;
  idempotency_key: string;
  request_body_sha256: string;
  task_id: string | null;
  status: string;
}

export interface Services {
  bus: Transport;
  media: Media;
}

const columns = `o.*, o.workspace_id AS "workspaceId", j.run_id,
  j.amr_workspace_member_id AS "memberId", j.amr_workspace_role AS role`;

async function finish(db: Pool, order: Order, state: string, task: string | null, services?: Services) {
  const { workspaceId: ws, job_id: job, order_seq: seq } = order;
  // Persist the provider ID before potentially slow object storage I/O. An interrupted
  // download resumes by task ID, even if the fingerprint receipt has since expired.
  if (task && state === 'succeeded') {
    const claimed = await db.query(`UPDATE tv_video_orders SET task_id=$2,inspect_at=now()+interval '150 seconds'
      WHERE idempotency_key=$1 AND status IN ('submitting','running','queued','cancelling')
      AND (task_id IS NULL OR task_id=$2) AND inspect_at<now()+interval '120 seconds'`,
    [order.idempotency_key, task]);
    if (!claimed.rowCount) return;
  }
  const blob = state === 'succeeded' && task && services ? await services.media.save(order, task) : undefined;
  const changed = await transaction(db, async cx => {
    const { rows: [current] } = await cx.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE', [ws, job]);
    if (order.status === 'queued' && !order.task_id && current.status !== 'queued') return false;
    const result = await cx.query(`UPDATE tv_video_orders SET status=$2, task_id=$3
      WHERE idempotency_key=$1 AND status IN ('submitting','running','queued','cancelling')
      AND (task_id IS NULL OR task_id=$3) RETURNING status`, [order.idempotency_key, state, task]);
    if (!result.rowCount) return false;
    await cx.query('UPDATE tv_jobs SET status=$3 WHERE workspace_id=$1 AND job_id=$2', [ws, job, state]);
    if (state === 'succeeded') await writeTake(cx, ws, job, seq, blob);
    return true;
  });
  if (changed && services) {
    await services.bus.release(ws, job);
    await advance(db, services.bus, ws, order.run_id);
  }
}

async function persist(db: Pool, order: Order, response: Response, services?: Services) {
  if (!response.ok) {
    // 404/409 or a gateway failure is not evidence that no money changed hands.
    await response.body?.cancel();
    return;
  }
  const { task_id: id = order.task_id, status } = await response.json();
  if (typeof id !== 'string' || !id || id === '.' || id === '..' || (order.task_id && order.task_id !== id)) return;
  const state = status === 'expired' ? 'failed' : status === 'canceled' ? 'cancelled' : status ?? 'queued';
  if (['succeeded', 'failed', 'cancelled'].includes(state)) {
    await finish(db, order, state, id, services);
    return;
  }
  if (!['queued', 'running'].includes(state)) return;

  // Keep a late task ID even if cancel raced the POST. Never revive a cancelled job.
  await db.query(`WITH locked AS (
    SELECT j.workspace_id, j.job_id FROM tv_jobs j JOIN tv_video_orders o USING (workspace_id,job_id)
    WHERE o.idempotency_key=$1 FOR UPDATE OF j
  ), changed AS (
    UPDATE tv_video_orders o SET task_id=$2, status=CASE WHEN o.status='cancelling' THEN o.status ELSE $3 END,
      inspect_at=now()+interval '2.5 seconds'
    FROM locked l WHERE o.workspace_id=l.workspace_id AND o.job_id=l.job_id AND o.idempotency_key=$1
      AND (o.status=$4 OR o.status='cancelling') AND (o.task_id IS NULL OR o.task_id=$2)
    RETURNING o.workspace_id,o.job_id
  )
  UPDATE tv_jobs j SET status='running' FROM changed c
    WHERE j.workspace_id=c.workspace_id AND j.job_id=c.job_id AND j.status='submitting'`,
    [order.idempotency_key, id, state, order.status]);
  if (services && !order.task_id) await advance(db, services.bus, order.workspaceId, order.run_id);
}

function parseRetryAfterSeconds(header: string | null): number {
  if (!header) return 30;
  const parsed = Number(header);
  if (Number.isFinite(parsed) && parsed > 0) return Math.min(300, Math.max(5, Math.ceil(parsed)));
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const delta = Math.ceil((dateMs - Date.now()) / 1000);
    if (delta > 0) return Math.min(300, Math.max(5, delta));
  }
  return 30;
}

export interface Submission extends Ticket {
  orderSeq: string;
  body: string;
  batchId?: string;
  quoteId?: string;
  executionId?: string;
  authUserId?: string;
  retryReason?: 'user_confirmed_regenerate';
}

export interface SubmitOutcome {
  jobId: string;
  submitted: boolean;
  deduplicated?: boolean;
  rejected?: 'quote_invalid' | 'membership_revoked' | 'upstream_rejected';
  retryAfterSec?: number;
}

async function send(db: Pool, api: Amr, order: Order, body: string, services?: Services): Promise<number | SubmitOutcome | undefined> {
  const response = await api.submit(order, order.idempotency_key, body);
  if ([400, 401, 402, 403, 422].includes(response.status)) {
    await response.body?.cancel();
    await finish(db, order, 'failed', null, services);
    return services ? undefined : { jobId: order.job_id, submitted: false, rejected: 'upstream_rejected' };
  }
  if (response.status === 429) {
    const retry = response.headers.get('retry-after');
    if (services) {
      let data: { error?: { code?: string }; code?: string } | undefined;
      try {
        data = await response.json();
      } catch (error) {
        // fail-open: empty or non-JSON 429 body is treated as unaccepted without a concurrency code.
        void error;
      }
      // Only this explicit pre-billing rejection permits another POST with the same key.
      if ((data?.error?.code ?? data?.code) !== 'video_concurrency_limit_exceeded') return undefined;
      const seconds = Number(retry) || (Date.parse(retry ?? '') - Date.now()) / 1000 || 30;
      const delay = Math.max(1000, Math.ceil(seconds * 1000));
      const { workspaceId: ws, job_id: job } = order;
      const next = await transaction(db, async cx => {
        const { rows: [row] } = await cx.query(`UPDATE tv_jobs SET status=CASE WHEN status='cancelling'
          THEN 'cancelled' ELSE 'queued' END WHERE workspace_id=$1 AND job_id=$2
          AND status IN ('submitting','cancelling') RETURNING status`, [ws, job]);
        if (row) await cx.query(`UPDATE tv_video_orders SET status=$2,inspect_at=now()+$3*interval '1 ms'
          WHERE idempotency_key=$1`, [order.idempotency_key, row.status, delay]);
        return row?.status;
      });
      await services.bus.release(ws, job);
      await advance(db, services.bus, ws, order.run_id);
      if (next === 'queued') return delay;
      return undefined;
    }
    const retryAfterSec = parseRetryAfterSeconds(retry);
    await response.body?.cancel();
    await transaction(db, async cx => {
      await cx.query(
        `UPDATE tv_video_orders SET status='failed' WHERE idempotency_key=$1 AND status='submitting'`,
        [order.idempotency_key],
      );
      await cx.query(
        `UPDATE tv_jobs SET status='queued' WHERE workspace_id=$1 AND job_id=$2 AND status='submitting'`,
        [order.workspaceId, order.job_id],
      );
    });
    return { jobId: order.job_id, submitted: false, retryAfterSec };
  }
  await persist(db, order, response, services);
  return services ? undefined : { jobId: order.job_id, submitted: true };
}

// Low-level submission for previously persisted jobs. BullMQ tickets always use dispatch below.
export async function submitVideo(db: Pool, api: Amr, input: Submission): Promise<SubmitOutcome> {
  const { workspaceId: ws, jobId, orderSeq, body, batchId, quoteId, executionId, authUserId, retryReason } = input;
  const bodySha = digest(body);

  if (executionId || quoteId) {
    const quoteRes = await db.query<{
      auth_user_id: string | null;
      input_fingerprint: string | null;
      member_id: string;
    }>(
      `SELECT auth_user_id, input_fingerprint, member_id FROM tv_quote_confirmations
       WHERE workspace_id = $1
         AND ($2::text IS NULL OR execution_id = $2)
         AND ($3::text IS NULL OR quote_id = $3)
         AND revoked_at IS NULL AND expires_at > now()`,
      [ws, executionId ?? null, quoteId ?? null],
    );
    const quote = quoteRes.rows[0];
    if (!quote || (quote.input_fingerprint && quote.input_fingerprint !== bodySha)) {
      await db.query(
        `UPDATE tv_jobs SET status = 'failed' WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
        [ws, jobId],
      );
      return { jobId, submitted: false, rejected: 'quote_invalid' };
    }
    const verifyUser = authUserId ?? quote.auth_user_id;
    if (verifyUser) {
      const liveActor = await api.membership(verifyUser, ws);
      if (!liveActor || !liveActor.writable || liveActor.memberId !== quote.member_id) {
        await db.query(
          `UPDATE tv_jobs SET status = 'failed' WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
          [ws, jobId],
        );
        return { jobId, submitted: false, rejected: 'membership_revoked' };
      }
    }
  } else if (authUserId) {
    const liveActor = await api.membership(authUserId, ws);
    if (!liveActor || !liveActor.writable) {
      await db.query(
        `UPDATE tv_jobs SET status = 'failed' WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
        [ws, jobId],
      );
      return { jobId, submitted: false, rejected: 'membership_revoked' };
    }
  }

  const key = orderKey(ws, jobId, orderSeq);
  const order = await transaction(db, async cx => {
    const result = await cx.query(`SELECT 1 FROM tv_jobs
      WHERE workspace_id=$1 AND job_id=$2 AND status IN ('queued','submitting') FOR UPDATE`, [ws, jobId]);
    if (!result.rowCount) return;
    const { rows } = await cx.query<Order>(`WITH inserted AS (
      INSERT INTO tv_video_orders(
        workspace_id, job_id, project_id, canvas_id, node_id, order_seq,
        idempotency_key, request_body_sha256, batch_id, quote_id, execution_id, retry_reason
      )
      SELECT j.workspace_id, j.job_id, r.project_id, r.canvas_id, j.node_id, $3,
             $4, $5, $6, $7, $8, $9
      FROM tv_jobs j
      JOIN tv_dag_runs r ON r.workspace_id = j.workspace_id AND r.run_id = j.run_id
      WHERE j.workspace_id=$1 AND j.job_id=$2
      ON CONFLICT DO NOTHING RETURNING *
    ) SELECT ${columns} FROM inserted o JOIN tv_jobs j USING (workspace_id,job_id)`,
    [ws, jobId, orderSeq, key, bodySha, batchId ?? null, quoteId ?? null, executionId ?? null, retryReason ?? null]);
    if (rows.length) await cx.query("UPDATE tv_jobs SET status='submitting' WHERE workspace_id=$1 AND job_id=$2", [ws, jobId]);
    return rows[0];
  });
  if (!order) return { jobId, submitted: false, deduplicated: true };
  const outcome = await send(db, api, order, body);
  return (outcome && typeof outcome === 'object') ? outcome : { jobId, submitted: true };
}

export async function dispatch(db: Pool, api: Amr, services: Services, ticket: Ticket) {
  const { bus } = services;
  const { workspaceId: ws, jobId } = ticket;
  const { rows: [order] } = await db.query<Order & { node_id: string; wait: number }>(`
    SELECT ${columns}, j.node_id, extract(epoch from (o.inspect_at-now()))*1000 AS wait
    FROM tv_video_orders o JOIN tv_jobs j USING (workspace_id,job_id)
    WHERE o.workspace_id=$1 AND o.job_id=$2 AND j.status='queued' AND o.status='queued' AND o.task_id IS NULL`,
    [ws, jobId]);
  if (!order) return;
  if (order.wait > 0) return Math.ceil(order.wait);
  const plan = await bus.load(ws, order.run_id);
  const step = plan?.steps.find(s => s.nodeId === order.node_id);
  if (!plan || !step || digest(step.body) !== order.request_body_sha256) throw new Error('Invalid generation plan');
  const parents = await db.query(`SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2
    AND node_id=ANY($3) AND status='succeeded'`, [ws, order.run_id, step.parents]);
  if (parents.rowCount !== step.parents.length) return;
  const { rows: [session] } = await db.query(`SELECT auth_user_id,app_user_id FROM tv_auth_sessions
    WHERE session_sha256=$1 AND workspace_id=$2 AND revoked_at IS NULL AND expires_at>now()`, [plan.sessionHash, ws]);
  const actor = session && await api.membership(session.auth_user_id, ws);
  if (!actor?.writable || actor.memberId !== order.memberId || actor.appUserId !== session.app_user_id ||
      actor.role !== order.role || actor.workspaceId !== ws) {
    await finish(db, order, 'failed', null, services);
    return;
  }
  if (!await bus.reserve(ws, jobId)) return 2500;
  const claimed = await transaction(db, async cx => {
    const result = await cx.query(`UPDATE tv_jobs SET status='submitting'
      WHERE workspace_id=$1 AND job_id=$2 AND status='queued' AND EXISTS (
        SELECT 1 FROM tv_auth_sessions WHERE workspace_id=$1 AND session_sha256=$3
          AND revoked_at IS NULL AND expires_at>now())
      RETURNING job_id`, [ws, jobId, plan.sessionHash]);
    if (!result.rowCount) return false;
    const updated = await cx.query(`UPDATE tv_video_orders SET status='submitting',inspect_at=now()+interval '30 seconds'
      WHERE idempotency_key=$1 AND status='queued' AND task_id IS NULL AND inspect_at<=now()`, [order.idempotency_key]);
    if (!updated.rowCount) throw new Error('Order not claimable');
    return true;
  });
  if (!claimed) {
    // A duplicate delivery must not free a slot owned by an in-flight submission.
    const current = await db.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2', [ws, jobId]);
    if (current.rows[0]?.status === 'queued') await finish(db, order, 'failed', null, services);
    else if (!['submitting', 'running', 'cancelling'].includes(current.rows[0]?.status)) await bus.release(ws, jobId);
    return;
  }
  order.status = 'submitting';
  const delay = await send(db, api, order, step.body, services);
  return typeof delay === 'number' ? delay : undefined;
}

export async function inspectDue(db: Pool, api: Amr, services?: Services, pollOnly = false) {
  // Commit leases before network I/O. Queued jobs without an ID have never been dispatched.
  const { rows } = await db.query<Order>(`
    WITH due AS (
      SELECT idempotency_key FROM tv_video_orders
      WHERE status IN ('submitting','queued','running','cancelling') AND inspect_at<=now()
        AND (status<>'queued' OR task_id IS NOT NULL) ${pollOnly ? 'AND task_id IS NOT NULL' : ''}
      ORDER BY inspect_at LIMIT 16 FOR UPDATE SKIP LOCKED
    )
    UPDATE tv_video_orders o SET inspect_at=now()+interval '30 seconds'
    FROM due,tv_jobs j WHERE o.idempotency_key=due.idempotency_key
      AND j.workspace_id=o.workspace_id AND j.job_id=o.job_id RETURNING ${columns}`);
  const results = await Promise.allSettled(rows.map(async order => {
    if (services) await services.bus.reserve(order.workspaceId, order.job_id);
    if (order.task_id && order.status === 'cancelling' && services) {
      // A cancellation transport error must not hide an already paid result.
      try {
        await services.media.cancel(order, order.task_id);
      } catch (error) {
        await persist(db, order, await api.inspect(order, order.task_id), services);
        throw error;
      }
    }
    const response = order.task_id ? await api.inspect(order, order.task_id)
      : await api.receipt(order, order.idempotency_key, order.request_body_sha256);
    await persist(db, order, response, services);
  }));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return rows.length;
}
