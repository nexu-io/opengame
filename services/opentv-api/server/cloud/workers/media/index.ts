import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { metrics } from '../../metrics.ts';
import { redis, runtime } from '../../runtime.ts';
import { storage, temporaryKey } from '../../storage/index.ts';
import { channel, jobView, type JobView } from '../gen/queue.ts';
import { processMedia, type MediaJob } from './jobs.ts';
import { objects } from './objects.ts';
import { mediaConfig } from './runtime.ts';

const { env, connectionString } = runtime(process);
const config = mediaConfig(env);
const db = new Pool({ connectionString, connectionTimeoutMillis: 10000, statement_timeout: 30000 });
const store = storage(env, {
  requestHandler: { connectionTimeout: 10000, socketTimeout: 30000 },
});
const monitor = metrics(env);
const blobs = objects(store, env.S3_BUCKET!);
const conn = redis(env);
const events = new Redis(conn.url, { password: conn.password, maxRetriesPerRequest: 1 });

async function publishCanvasEditorUpdate(ws: string, projectId: string, canvasId: string, jobId: string, updatedCanvas: boolean) {
  const topic = channel(ws) + 'proj:' + projectId;
  const now = new Date().toISOString();
  if (updatedCanvas) {
    await events.publish(topic, JSON.stringify({
      type: 'canvas:updated',
      projectId,
      canvasId,
      timestamp: now,
    })).catch(() => {});
  }
  const { rows: [job] } = await db.query<JobView>(jobView + ' AND j.job_id=$2', [ws, jobId]).catch(() => ({ rows: [] as JobView[] }));
  if (job) {
    await events.publish(topic, JSON.stringify({
      type: 'job:progress',
      projectId: job.projectId,
      canvasId: job.canvasId,
      nodeId: job.nodeId,
      jobId: job.id,
      payload: { job },
      timestamp: now,
    })).catch(() => {});
  }
}

const worker = new Worker<MediaJob | { workspaceId: string; uploadId: string }>('tv-worker-media', async job => {
  if ('kind' in job.data) {
    const data = job.data;
    const willRetry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    const canvasEditorTarget =
      (data.kind === 'stitch' || data.kind === 'export') && data.canvasEditor && data.canvasId
        ? { workspaceId: data.workspaceId, projectId: data.projectId, canvasId: data.canvasId, jobId: data.jobId }
        : null;
    try {
      const result = await processMedia(db, blobs, config, data, willRetry);
      if (canvasEditorTarget) {
        await publishCanvasEditorUpdate(
          canvasEditorTarget.workspaceId,
          canvasEditorTarget.projectId,
          canvasEditorTarget.canvasId,
          canvasEditorTarget.jobId,
          true,
        );
      }
      return result;
    } catch (error) {
      if (!willRetry && canvasEditorTarget) {
        await publishCanvasEditorUpdate(
          canvasEditorTarget.workspaceId,
          canvasEditorTarget.projectId,
          canvasEditorTarget.canvasId,
          canvasEditorTarget.jobId,
          false,
        );
      }
      throw error;
    }
  }
  const { workspaceId, uploadId } = job.data;
  const { rows } = await db.query(`SELECT expected_sha256 FROM tv_upload_sessions
    WHERE workspace_id = $1 AND upload_id = $2 AND expires_at > now()`, [workspaceId, uploadId]);
  if (!rows.length) throw new Error('Missing or expired upload');
  const hash = await store.hash(temporaryKey(workspaceId, uploadId));
  if (rows[0].expected_sha256 && rows[0].expected_sha256 !== hash) throw new Error('Upload digest mismatch');
  return hash;
}, {
  connection: conn,
  concurrency: config.concurrency,
  lockDuration: config.lockDuration,
});
worker.on('error', monitor.error);
worker.on('failed', monitor.error);
events.on('error', monitor.error);
db.on('error', monitor.error);
process.once('SIGTERM', async () => {
  try {
    await worker.close();
  } finally {
    events.disconnect();
    store.client.destroy();
    await Promise.all([db.end(), monitor.close()]);
  }
});
