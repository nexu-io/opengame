import type { Context } from 'hono';
import type { Pool } from 'pg';
import { SETTLED_MEDIA_PERSIST_FAILED } from '../../../../../../packages/opentv-shared/generation-outcome.ts';
import type { Amr } from '../../auth/amr.ts';
import type { CloudEnv } from '../../auth/session.ts';
import { browserCanvas } from '../../failure-response.ts';
import { readCanvas } from '../../db/index.ts';
import { checkTvProjectAccess } from './common.ts';

type VideoOrderRow = {
  workspaceId: string;
  jobId: string;
  projectId: string;
  canvasId: string;
  nodeId: string;
  idempotencyKey: string;
  requestBodySha256: string;
  taskId: string | null;
  modality: string | null;
  orderStatus: string;
  jobStatus: string;
  jobErrorCode?: string | null;
};

/**
 * Cloud recovery & idempotent reconciliation handler for
 * `POST /api/opentv/projects/:project/video-orders/:orderId/recover` (OPEND-8424 / OTVC-57).
 *
 * Matches the desktop `recoverVideoOrder` response contract
 * (`{ status, waitTimedOut?, canvas? }`) while safely reconciling `submitting` /
 * `request_state_unknown` orders against AMR's idempotent receipt/inspect endpoints
 * and accelerating worker inspection via `inspect_at = now()`.
 */
export async function recoverCloudVideoOrder(
  c: Context<CloudEnv>,
  db: Pool,
  projectId: string,
  orderId: string,
  amr?: Amr,
): Promise<Response> {
  const actor = c.get('actor');
  if (!actor.writable) return c.body(null, 403);
  const access = await checkTvProjectAccess(db, actor, projectId);
  if (access === 'hidden') {
    return c.json({ error: 'Video order unavailable / 视频订单不可用' }, 404);
  }
  if (access !== 'writable') {
    return c.json({ error: 'forbidden' }, 403);
  }

  const { rows } = await db.query<VideoOrderRow>(
    `SELECT o.workspace_id AS "workspaceId",
            o.job_id AS "jobId",
            r.project_id AS "projectId",
            r.canvas_id AS "canvasId",
            j.node_id AS "nodeId",
            o.idempotency_key AS "idempotencyKey",
            o.request_body_sha256 AS "requestBodySha256",
            o.task_id AS "taskId",
            o.modality, o.status AS "orderStatus",
            j.status AS "jobStatus",
            j.error_code AS "jobErrorCode"
     FROM tv_video_orders o
     JOIN tv_jobs j USING (workspace_id, job_id)
     JOIN tv_dag_runs r USING (workspace_id, run_id)
     WHERE o.workspace_id = $1
       AND r.project_id = $2
       AND (o.idempotency_key = $3 OR o.job_id = $3 OR o.task_id = $3)
     ORDER BY o.order_seq DESC
     LIMIT 1`,
    [actor.workspaceId, projectId, orderId],
  );
  if (!rows.length) {
    return c.json({ error: 'Video order unavailable / 视频订单不可用' }, 404);
  }
  const row = rows[0];

  const loadCanvas = async () => {
    const canvas = await readCanvas(db, actor.workspaceId, projectId, row.canvasId);
    return canvas ? browserCanvas({ id: row.canvasId, ...canvas }) : undefined;
  };

  if (row.orderStatus === 'succeeded' || row.jobStatus === 'succeeded') {
    return c.json({ status: 'saved', canvas: await loadCanvas() });
  }
  if (row.orderStatus === 'failed' || row.orderStatus === 'cancelled') {
    return c.json({ status: row.orderStatus, canvas: await loadCanvas() });
  }

  if (row.modality && row.modality !== 'video') {
    return c.json({ error: 'Not a video order' }, 400);
  }

  // Wake the generation worker immediately for active/uncertain orders.
  await db.query(
    `UPDATE tv_video_orders
     SET inspect_at = now()
     WHERE workspace_id = $1 AND idempotency_key = $2
       AND status IN ('submitting', 'queued', 'running', 'cancelling')`,
    [actor.workspaceId, row.idempotencyKey],
  );

  if (amr) {
    try {
      const upstream = row.taskId
        ? await amr.inspect(actor, row.taskId, 'video')
        : await amr.receipt(actor, row.idempotencyKey, row.requestBodySha256, 'video');

      if (upstream.status === 404 && row.orderStatus === 'submitting' && !row.taskId) {
        await db.query(
          `UPDATE tv_video_orders SET status = 'failed' WHERE workspace_id = $1 AND idempotency_key = $2 AND status = 'submitting'`,
          [actor.workspaceId, row.idempotencyKey],
        );
        await db.query(
          `UPDATE tv_jobs SET status = 'failed', error_code = 'ORDER_NOT_FOUND_UPSTREAM',
             error_message = 'Upstream video task was not found during recovery reconciliation.'
           WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued', 'submitting')`,
          [actor.workspaceId, row.jobId],
        );
        return c.json({ status: 'failed', canvas: await loadCanvas() });
      }

      if (upstream.ok) {
        const data = (await upstream.json().catch(() => ({}))) as {
          task_id?: unknown;
          status?: unknown;
        };
        const upstreamTaskId = typeof data.task_id === 'string' && data.task_id.trim()
          ? data.task_id.trim()
          : row.taskId;
        const rawState = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
        if (rawState === 'failed' || rawState === 'expired') {
          await db.query(
            `UPDATE tv_video_orders SET status = 'failed', task_id = COALESCE(task_id, $3)
             WHERE workspace_id = $1 AND idempotency_key = $2 AND status IN ('submitting', 'queued', 'running', 'cancelling')`,
            [actor.workspaceId, row.idempotencyKey, upstreamTaskId],
          );
          await db.query(
            `UPDATE tv_jobs SET status = 'failed', error_code = 'UPSTREAM_VIDEO_FAILED',
               error_message = 'Upstream video generation failed.'
             WHERE workspace_id = $1 AND job_id = $2 AND status NOT IN ('succeeded', 'failed', 'cancelled')`,
            [actor.workspaceId, row.jobId],
          );
          return c.json({ status: 'failed', canvas: await loadCanvas() });
        }
        if (rawState === 'cancelled' || rawState === 'canceled') {
          await db.query(
            `UPDATE tv_video_orders SET status = 'cancelled', task_id = COALESCE(task_id, $3)
             WHERE workspace_id = $1 AND idempotency_key = $2 AND status IN ('submitting', 'queued', 'running', 'cancelling')`,
            [actor.workspaceId, row.idempotencyKey, upstreamTaskId],
          );
          await db.query(
            `UPDATE tv_jobs SET status = 'cancelled'
             WHERE workspace_id = $1 AND job_id = $2 AND status NOT IN ('succeeded', 'failed', 'cancelled')`,
            [actor.workspaceId, row.jobId],
          );
          return c.json({ status: 'cancelled', canvas: await loadCanvas() });
        }
        if (upstreamTaskId && (rawState === 'queued' || rawState === 'running' || rawState === 'processing' || rawState === 'pending' || rawState === 'succeeded')) {
          const nextOrderStatus = rawState === 'queued' || rawState === 'pending' ? 'queued' : 'running';
          await db.query(
            `UPDATE tv_video_orders SET task_id = COALESCE(task_id, $3), status = $4, inspect_at = now()
             WHERE workspace_id = $1 AND idempotency_key = $2 AND status IN ('submitting', 'queued', 'running')`,
            [actor.workspaceId, row.idempotencyKey, upstreamTaskId, nextOrderStatus],
          );
          await db.query(
            `UPDATE tv_jobs SET status = 'running'
             WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued', 'submitting')`,
            [actor.workspaceId, row.jobId],
          );
          return c.json({
            status: nextOrderStatus,
            waitTimedOut: false,
            ...(rawState === 'succeeded' ? { recovering: true, settled: true } : {}),
          });
        }
      }
    } catch {
      // Fall through: inspect_at = now() already scheduled worker reconciliation.
    }
  }

  const isSettledTransfer = row.jobErrorCode === SETTLED_MEDIA_PERSIST_FAILED;
  return c.json({
    status: row.orderStatus,
    waitTimedOut: row.orderStatus === 'submitting' ? 'needs_reconciliation' : false,
    ...(isSettledTransfer ? { recovering: true, settled: true } : {}),
  });
}
