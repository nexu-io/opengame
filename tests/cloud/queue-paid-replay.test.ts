import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { it } from 'node:test';
import { runtimeEnv } from '../../shared/runtime-env.ts';
import { Queue } from 'bullmq';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { createRedisClient } from '../../src/infra/redis-client.ts';
import { RedisWorker } from '../../src/infra/redis-worker.ts';
import { DEFAULT_LIBRARY_QUOTA_SETTINGS } from '../../src/services/library-quota-config.ts';
import { reserveLibraryCapacity } from '../../src/services/library-quota-ledger.ts';
import { processMediaGenerateJob } from '../../src/workers/media-generate.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';
import { InMemoryStorage } from './worker-media-fixtures.ts';

// Opt in only with disposable local services. The database is migrated before use.
const pgPort = Number(runtimeEnv.source.TEST_ADMISSION_PG_PORT);
const redisPort = Number(runtimeEnv.source.TEST_ADMISSION_REDIS_PORT);
it('fences a second dispatch after BullMQ removes the paid job', {
  skip: !pgPort || !redisPort, timeout: 30000,
}, async t => {
  const connectionString = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
  await runMigrations({ connectionString });
  const handle = createDbHandle({ connectionString });
  const { db, pool } = handle;
  const connection = createRedisClient(`redis://127.0.0.1:${redisPort}`, 'bullmq');
  const queue = new Queue(randomUUID(), { connection });
  const workspaceId = randomUUID();
  const userId = randomUUID();
  const jobId = randomUUID();
  const requestId = `generation:${jobId}`;
  let calls = 0;
  const worker = new RedisWorker(queue.name, job => processMediaGenerateJob({
    db, libraryQuotaHardBlockEnabled: true, workerId: randomUUID(),
    logger: createLogger({ level: 'error', sink: () => {} }),
    storage: new InMemoryStorage(), library: new FakeLibraryFileStore(),
    eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
    probeMedia: async () => ({ modality: 'image', mimeType: 'image/png', extension: 'png', sizeBytes: 6, width: 16, height: 16 }),
    gateway: {
      providerId: 'opendesign', async listMediaModels() { return []; },
      async uploadReference() { throw new Error('unexpected reference'); },
      async downloadOutput() { throw new Error('expected inline output'); },
      async submitTask() { calls++; return { remoteTaskId: 'remote' }; },
      async pollTask() {
        return { remoteTaskId: 'remote', status: 'succeeded',
          outputs: [{ inlineBytes: Buffer.from('sample'), mimeType: 'image/png', sizeBytes: 6 }] };
      },
    },
  }, 'generate_media', job.data), { connection, lockDuration: 120000, maxStalledCount: 5 });
  t.after(async () => {
    await worker.close();
    await queue.close();
    connection.disconnect();
    await handle.close();
  });
  await pool.query("INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,'fixture')", [userId, userId]);
  await pool.query("INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,'fixture',$3)", [workspaceId, workspaceId, userId]);
  await pool.query("INSERT INTO jobs(id,workspace_id,kind,state,stage,input_payload) VALUES($1,$2,'media_generate','queued','queued',$3)",
    [jobId, workspaceId, { modality: 'image', modelId: 'mock-image-1', mode: 'text-to-image', prompt: 'fixture', parameters: {}, assetName: 'fixture' }]);
  await reserveLibraryCapacity(db, { workspaceId, requestId, plan: 'free', sizeBytes: 10485760,
    settings: { ...DEFAULT_LIBRARY_QUOTA_SETTINGS, hardBlockEnabled: true } });
  const ledger = async () => (await pool.query(
    'SELECT state, xmin::text AS version FROM library_quota_reservations WHERE workspace_id=$1 AND request_id=$2',
    [workspaceId, requestId])).rows;
  const dispatch = async () => {
    const done = once(worker, 'completed');
    await queue.add('generate_media', { jobId, workspaceId }, { jobId, attempts: 1 });
    return done;
  };
  const [job] = await dispatch();
  const committed = await ledger();
  assert.equal(committed.length, 1);
  assert.equal(committed[0].state, 'committed');
  await job.remove();
  assert.equal(await job.getState(), 'unknown');
  const [again, result] = await dispatch();
  assert.equal(again.id, jobId);
  assert.equal(result.skipped, true);
  assert.equal(calls, 1);
  assert.deepEqual(await ledger(), committed);
});
