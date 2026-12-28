import type { Pool, PoolClient } from 'pg';
import { digest } from '../auth/amr.ts';
import type { Step } from '../workers/gen/plan.ts';
import { Denied, transaction } from './access.ts';

export function retakeBinding(step: Step) {
  return digest(JSON.stringify([step.body, step.mode, step.maxInputImages, step.mediaInputs, step.staticAssets]));
}

export async function recordRetake(client: PoolClient, ws: string, quote: string, run: string, amount: bigint, job: string, step: Step) {
  await client.query(
    'INSERT INTO tv_retake_reservations(workspace_id,quote_id,run_id,amount,retake_job_id,binding_sha256) VALUES ($1,$2,$3,$4,$5,$6)',
    [ws, quote, run, amount, job, retakeBinding(step)],
  );
}

// readConfirmed already locked the confirmation and job. Restoration and reacquisition roll back together.
export async function reacquireRetake(client: PoolClient, ws: string, quote: string, run: string) {
  const { rows: [released] } = await client.query(
    `UPDATE tv_retake_reservations SET state='reserved', release_reason=NULL
     WHERE workspace_id=$1 AND quote_id=$2 AND run_id=$3 AND state='released' RETURNING amount`, [ws, quote, run]);
  if (!released) return;
  const reserved = await client.query(
    `UPDATE tv_quote_confirmations SET reserved_cost=reserved_cost+$3
     WHERE workspace_id=$1 AND quote_id=$2 AND $3::bigint<=baseline_cost/5-reserved_cost
       AND revoked_at IS NULL AND expires_at>clock_timestamp()`, [ws, quote, released.amount]);
  if (!reserved.rowCount) throw new Denied(409, 'RETAKE_BUDGET_EXCEEDED');
}

const eligible = `r.state='reserved' AND (
  j.status IN ('cancelled','skipped_upstream_failed') OR
  (j.status='failed' AND j.error_code IN ('SESSION_EXPIRED','MEMBERSHIP_REVOKED','GENERATION_PLAN_MISSING','INVALID_GENERATION_PLAN',
    'UPSTREAM_ASSET_NOT_FOUND','UPSTREAM_ASSET_CHANGED','MISSING_UPSTREAM_ASSET','MISSING_UPSTREAM_CANVAS',
    'UPSTREAM_MEDIA_UPLOAD_FAILED','QUOTE_CHANGED'))
) AND NOT EXISTS (SELECT 1 FROM tv_video_orders o WHERE o.workspace_id=j.workspace_id AND o.job_id=j.job_id
  AND (o.task_id IS NOT NULL OR o.uncertain_since IS NOT NULL OR o.status NOT IN ('failed','cancelled')))`;

// Always run AFTER the worker transaction releases its run/job locks. Match produce's quote -> job -> reservation order.
export async function releaseRetake(db: Pool, ws: string, run: string) {
  await transaction(db, async client => {
    const { rows: [quote] } = await client.query(
      `SELECT q.quote_id FROM tv_retake_reservations r JOIN tv_quote_confirmations q USING(workspace_id,quote_id)
       WHERE r.workspace_id=$1 AND r.run_id=$2 AND r.state='reserved' FOR UPDATE OF q`, [ws, run]);
    if (!quote) return;
    const { rows: [job] } = await client.query(
      `SELECT COALESCE(j.error_code,j.status) AS reason FROM tv_retake_reservations r
       JOIN tv_jobs j ON j.workspace_id=r.workspace_id AND j.job_id=r.retake_job_id AND j.run_id=r.run_id
       WHERE r.workspace_id=$1 AND r.run_id=$2 AND ${eligible}
       FOR UPDATE OF j`, [ws, run]);
    if (!job) return;
    const { rows: [row] } = await client.query(
      `UPDATE tv_retake_reservations SET state='released', release_reason=$3
       WHERE workspace_id=$1 AND run_id=$2 AND state='reserved' RETURNING amount`, [ws, run, job.reason]);
    if (row) await client.query(
      'UPDATE tv_quote_confirmations SET reserved_cost=reserved_cost-$3 WHERE workspace_id=$1 AND quote_id=$2',
      [ws, quote.quote_id, row.amount]);
  });
}

export async function reconcileRetakes(db: Pool) {
  const { rows } = await db.query(
    `SELECT r.workspace_id,r.run_id FROM tv_retake_reservations r JOIN tv_jobs j ON j.workspace_id=r.workspace_id AND j.job_id=r.retake_job_id AND j.run_id=r.run_id
     WHERE ${eligible} LIMIT 100`);
  for (const row of rows) await releaseRetake(db, row.workspace_id, row.run_id);
}

export async function cancelQueuedJob(client: PoolClient, ws: string, job: string, project: string, canvas?: string) {
  const { rows: [row] } = await client.query(
    `UPDATE tv_jobs j SET status='cancelled' FROM tv_dag_runs r
     WHERE j.workspace_id=r.workspace_id AND j.run_id=r.run_id AND j.workspace_id=$1 AND j.job_id=$2
       AND r.project_id=$3 AND ($4::text IS NULL OR r.canvas_id=$4) AND j.status='queued'
     RETURNING j.job_id, j.run_id, r.project_id, r.canvas_id, j.node_id, j.status`, [ws, job, project, canvas]);
  if (row) await client.query(
    "UPDATE tv_video_orders SET status='cancelled' WHERE workspace_id=$1 AND job_id=$2 AND status='queued'", [ws, job]);
  return row;
}
