import type { Pool, PoolClient } from 'pg';
import type { JobStatus } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { blobKey } from '../../storage/index.ts';
import type { BlobRef } from './objects.ts';

export type Scope = { workspaceId: string; projectId: string; jobId: string };
export type Output = BlobRef & { assetId?: string };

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
    "AND r.project_id = $3 AND r.run_id = j.run_id AND j.status IN ('queued','running')",
    [workspaceId, jobId, projectId]);
  if (result.rowCount !== 1) throw new Error('Media job unavailable');
}

export async function finish(db: Pool | PoolClient, scope: Scope, status: JobStatus) {
  const result = await db.query(
    "UPDATE tv_jobs SET status = CASE WHEN status = 'cancelling' THEN 'cancelled' ELSE $3 END " +
    "WHERE workspace_id = $1 AND job_id = $2 AND status IN ('running','cancelling') RETURNING status",
    [scope.workspaceId, scope.jobId, status]);
  return result.rows[0]?.status;
}

export async function register(tx: PoolClient, ws: string, ref: BlobRef) {
  await tx.query('INSERT INTO tv_workspace_blobs(workspace_id, sha256, s3_key, size_bytes) ' +
    'VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [ws, ref.blobSha256, blobKey(ws, ref.blobSha256), ref.sizeBytes]);
}

export async function publish(db: Pool, ws: string, outputs: Record<string, Output>, scope?: Scope, sourceId?: string) {
  await transaction(db, async tx => {
    if (scope && await finish(tx, scope, 'succeeded') !== 'succeeded') throw new Error('Media job no longer active');
    for (const ref of Object.values(outputs)) {
      await register(tx, ws, ref);
      if (scope && ref.assetId) {
        await tx.query('INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256) ' +
          'VALUES ($1,$2,$3,$4)', [ws, scope.projectId, ref.assetId, ref.blobSha256]);
      }
    }
    if (sourceId) {
      const result = await tx.query('INSERT INTO tv_adapt_sources(workspace_id, source_id, blob_sha256) ' +
        'VALUES ($1,$2,$3) ON CONFLICT (workspace_id,source_id) DO UPDATE SET blob_sha256 = excluded.blob_sha256 ' +
        'WHERE tv_adapt_sources.blob_sha256 = excluded.blob_sha256', [ws, sourceId, outputs.source.blobSha256]);
      if (!result.rowCount) throw new Error('Adapt source changed');
    }
  });
}
