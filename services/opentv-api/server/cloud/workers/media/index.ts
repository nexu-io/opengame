import { Worker } from 'bullmq';
import { Pool } from 'pg';
import { metrics } from '../../metrics.ts';
import { redis, runtime } from '../../runtime.ts';
import { storage, temporaryKey } from '../../storage/index.ts';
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
const worker = new Worker<MediaJob | { workspaceId: string; uploadId: string }>('tv-worker-media', async job => {
  if ('kind' in job.data) {
    return processMedia(db, blobs, config, job.data, job.attemptsMade + 1 < (job.opts.attempts ?? 1));
  }
  const { workspaceId, uploadId } = job.data;
  const { rows } = await db.query(`SELECT expected_sha256 FROM tv_upload_sessions
    WHERE workspace_id = $1 AND upload_id = $2 AND expires_at > now()`, [workspaceId, uploadId]);
  if (!rows.length) throw new Error('Missing or expired upload');
  const hash = await store.hash(temporaryKey(workspaceId, uploadId));
  if (rows[0].expected_sha256 && rows[0].expected_sha256 !== hash) throw new Error('Upload digest mismatch');
  return hash;
}, {
  connection: redis(env),
  concurrency: config.concurrency,
  lockDuration: config.lockDuration,
});
worker.on('error', monitor.error);
worker.on('failed', monitor.error);
db.on('error', monitor.error);
process.once('SIGTERM', async () => {
  try {
    await worker.close();
  } finally {
    store.client.destroy();
    await Promise.all([db.end(), monitor.close()]);
  }
});
