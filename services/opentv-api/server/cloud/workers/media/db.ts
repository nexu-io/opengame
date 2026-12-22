import type { Pool, PoolClient } from 'pg';
import type { JobStatus } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { blobKey } from '../../storage/index.ts';
import { writeTake } from '../gen/media.ts';
import { sanitizeJobError } from '../gen/queue.ts';
import type { BlobRef } from './objects.ts';

export type Scope = { workspaceId: string; projectId: string; jobId: string };
export type Output = BlobRef & { assetId?: string };

export interface CanvasEditorBinding {
  canvasId: string;
  runId: string;
  orderSeq: string;
}

export async function transaction<T>(db: Pool, callback: (tx: PoolClient) => Promise<T>) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const result = await callback(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

export async function claim(db: Pool, scope: Scope) {
  const { workspaceId, projectId, jobId } = scope;
  // BullMQ may deliver a stalled running job again after a pod restart.
  const result = await db.query(
    "UPDATE tv_jobs j SET status = 'running' FROM tv_dag_runs r " +
    'WHERE j.workspace_id = $1 AND j.job_id = $2 AND r.workspace_id = j.workspace_id ' +
    "AND r.project_id = $3 AND r.run_id = j.run_id AND j.status IN ('queued','submitting','running')",
    [workspaceId, jobId, projectId]);
  if (result.rowCount !== 1) throw new Error('Media job unavailable');
}

async function syncRunStatus(tx: Pool | PoolClient, ws: string, runId: string) {
  const { rows } = await tx.query<{ status: string }>(
    'SELECT status FROM tv_jobs WHERE workspace_id = $1 AND run_id = $2',
    [ws, runId],
  );
  if (!rows.length) return;
  const states = new Set(rows.map(r => r.status));
  const status = states.has('cancelling') ? 'cancelling'
    : (states.has('queued') || states.has('running') || states.has('submitting')) ? 'running'
    : states.has('failed') ? 'failed'
    : states.size === 1 && states.has('succeeded') ? 'succeeded' : 'cancelled';
  await tx.query('UPDATE tv_dag_runs SET status = $3 WHERE workspace_id = $1 AND run_id = $2', [ws, runId, status]);
}

export async function finish(
  db: Pool | PoolClient,
  scope: Scope,
  status: JobStatus,
  error?: { errorCode?: string | null; errorMessage?: string | null },
  canvasEditor?: CanvasEditorBinding,
) {
  const err = status === 'failed' && error ? sanitizeJobError(error.errorCode, error.errorMessage) : null;
  const result = err
    ? await db.query(
        "UPDATE tv_jobs SET status = CASE WHEN status = 'cancelling' THEN 'cancelled' ELSE $3 END, " +
        'error_code = COALESCE($4, error_code), error_message = COALESCE($5, error_message) ' +
        "WHERE workspace_id = $1 AND job_id = $2 AND status IN ('running','cancelling') RETURNING status",
        [scope.workspaceId, scope.jobId, status, err.errorCode, err.errorMessage],
      )
    : await db.query(
        "UPDATE tv_jobs SET status = CASE WHEN status = 'cancelling' THEN 'cancelled' ELSE $3 END " +
        "WHERE workspace_id = $1 AND job_id = $2 AND status IN ('running','cancelling') RETURNING status",
        [scope.workspaceId, scope.jobId, status],
      );
  const finalStatus = result.rows[0]?.status;
  if (canvasEditor && finalStatus) {
    await db.query(
      "UPDATE tv_video_orders SET status = $3 WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting','running','cancelling')",
      [scope.workspaceId, scope.jobId, finalStatus === 'succeeded' ? 'succeeded' : finalStatus === 'cancelled' ? 'cancelled' : 'failed'],
    );
    await syncRunStatus(db, scope.workspaceId, canvasEditor.runId);
  }
  return finalStatus;
}

export async function register(tx: PoolClient, ws: string, ref: BlobRef) {
  await tx.query('INSERT INTO tv_workspace_blobs(workspace_id, sha256, s3_key, size_bytes) ' +
    'VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [ws, ref.blobSha256, blobKey(ws, ref.blobSha256), ref.sizeBytes]);
}

export async function publish(
  db: Pool,
  ws: string,
  outputs: Record<string, Output>,
  scope?: Scope,
  sourceId?: string,
  canvasEditor?: CanvasEditorBinding,
) {
  await transaction(db, async tx => {
    if (scope && await finish(tx, scope, 'succeeded', undefined, canvasEditor) !== 'succeeded') {
      throw new Error('Media job no longer active');
    }
    for (const ref of Object.values(outputs)) {
      await register(tx, ws, ref);
      if (scope && ref.assetId) {
        await tx.query('INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256) ' +
          'VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [ws, scope.projectId, ref.assetId, ref.blobSha256]);
      }
    }
    if (scope && canvasEditor && outputs.video) {
      await writeTake(
        tx,
        ws,
        scope.jobId,
        canvasEditor.orderSeq,
        { sha: outputs.video.blobSha256, size: outputs.video.sizeBytes },
        'video',
      );
      await syncRunStatus(tx, ws, canvasEditor.runId);
    }
    if (sourceId) {
      const result = await tx.query('INSERT INTO tv_adapt_sources(workspace_id, source_id, blob_sha256) ' +
        'VALUES ($1,$2,$3) ON CONFLICT (workspace_id,source_id) DO UPDATE SET blob_sha256 = excluded.blob_sha256 ' +
        'WHERE tv_adapt_sources.blob_sha256 = excluded.blob_sha256', [ws, sourceId, outputs.source.blobSha256]);
      if (!result.rowCount) throw new Error('Adapt source changed');
    }
  });
}
