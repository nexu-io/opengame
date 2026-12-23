import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Worker } from 'bullmq';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { MediaGenerateJobName } from '../../src/contracts/jobs.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { createCloudMediaJobsPort } from '../../src/entrypoints/api.ts';
import { QueueService, validateMediaGeneratePayload } from '../../src/infra/queues.ts';
import { createRedisClient } from '../../src/infra/redis.ts';
import { DEFAULT_LIBRARY_QUOTA_SETTINGS } from '../../src/services/library-quota-config.ts';
import { reserveLibraryCapacity } from '../../src/services/library-quota-ledger.ts';
import { processMediaGenerateJob, type MediaGenerateDeps, type PlatformModelGateway } from '../../src/workers/media-generate.ts';
import { MEDIA_RECONCILE_BATCH_SIZE, reconcileMediaQueue } from '../../src/workers/media-queue-reconciliation.ts';
import { testMissingDeliveries } from './missing-delivery-cases.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';
import { SILENT_LOGGER as logger } from './media-queue-test-helpers.ts';
import { InMemoryStorage } from './worker-media-fixtures.ts';

test('all media workers register a single recurring recovery schedule', async () => {
  const schedules = new Map<string, { every: number; name: string; attempts: number }>();
  const blobGc = {
    async upsertJobScheduler(id: string, repeat: { every: number }, job: { name: string; opts?: { attempts: number } }) {
      schedules.set(id, { every: repeat.every, name: job.name, attempts: job.opts?.attempts ?? 0 });
    },
  };
  await QueueService.prototype.scheduleBlobGcRepeatable.call({ blobGc } as unknown as QueueService);
  assert.deepEqual(schedules.get('reconcile-media-queue'), { every: 60_000, name: 'reconcile_media_queue', attempts: 1 });
});

// Run explicitly with Docker Compose on an isolated network.
// node tests/cloud/media-queue-reconciliation.test.ts --docker
test('media dispatch after Redis promotion', { skip: !process.argv.includes('--docker') }, async (t) => {
  const project = 'media-' + randomUUID();
  const compose = (...args: string[]) => execFileSync('docker', [
    'compose', '-p', project, '-f', 'tests/cloud/fixtures/media-failover.yml', ...args,
  ], { encoding: 'utf8', timeout: 60_000 }).trim();
  const address = (service: string, port = '6379') => compose('port', service, port);
  try {
    compose('up', '-d', '--wait');
    const connectionString = `postgres://postgres@${address('db', '5432')}/postgres`;
    await runMigrations({ connectionString });
    const handle = createDbHandle({ connectionString });
    const { db, pool } = handle;
    const oldUrl = 'redis://' + address('primary');
    const promotedUrl = 'redis://' + address('replica');
    const primary = createRedisClient(oldUrl);
    const replica = createRedisClient(promotedUrl);
    const old = new QueueService(oldUrl);
    const workspaceId = randomUUID();
    const userId = randomUUID();
    const auth: AuthContext = { workspaceId, userId, authMode: 'dev', authMethod: 'dev_bypass', role: 'owner', scopes: [], entry: 'web' };
    await pool.query("insert into users(id,oidc_sub,display_name) values ($1,$2,'Test')", [userId, userId]);
    await pool.query("insert into workspaces(id,slug,name,owner_user_id) values ($1,$2,'Test',$3)", [workspaceId, workspaceId, userId]);
    await pool.query("insert into workspace_members(workspace_id,user_id,role) values ($1,$2,'owner')", [workspaceId, userId]);

    await old.mediaGenerate.waitUntilReady();
    await primary.set('barrier', '1');
    assert.equal(await primary.wait(1, 5_000), 1);
    assert.equal(await replica.get('barrier'), '1');
    await replica.replicaof('NO', 'ONE');
    const queues = new QueueService(promotedUrl);
    const queue = queues.mediaGenerate;
    const peer = new QueueService(promotedUrl);
    const worker = new Worker(queue.name, null, { connection: { url: promotedUrl }, autorun: false });
    const calls = { reserve: 0, submit: 0, polls: [] as string[] };
    const gateway: PlatformModelGateway & { mode: 'mock' } = { mode: 'mock',
      providerId: 'opendesign',
      async listMediaModels() { return []; },
      async uploadReference() { throw new Error('Unexpected upload'); },
      async downloadOutput() { throw new Error('Unexpected download'); },
      async submitTask() { calls.submit++; return { remoteTaskId: randomUUID() }; },
      async pollTask(_, { remoteTaskId }) {
        calls.polls.push(remoteTaskId);
        return { remoteTaskId, status: 'succeeded', outputs: [{ inlineBytes: Buffer.from('test'), mimeType: 'image/png', sizeBytes: 4 }] };
      },
    };
    const eventBus = { publish: async () => 1, subscribe: async () => async () => {} };
    const deps: MediaGenerateDeps = {
      libraryQuotaHardBlockEnabled: true, libraryQuotaLimitBytes: 1024 ** 3,
      db, gateway, eventBus, logger, workerId: randomUUID(), storage: new InMemoryStorage(), library: new FakeLibraryFileStore(),
      probeMedia: async () => ({ modality: 'image', mimeType: 'image/png', extension: 'png', sizeBytes: 4, width: 16, height: 16 }),
    };
    const port = createCloudMediaJobsPort({
      db, gateway, eventBus, queues: old, consoleUrl: '',
      assets: { libraryQuota: {
        settings: { hardBlockEnabled: true },
        async reserveGeneration(_: unknown, id: string) {
          calls.reserve++;
          return Boolean(await reserveLibraryCapacity(db, {
            workspaceId, requestId: `generation:${id}`, plan: 'free', sizeBytes: 100,
            settings: { ...DEFAULT_LIBRARY_QUOTA_SETTINGS, hardBlockEnabled: true },
          }));
        },
      } } as unknown as Parameters<typeof createCloudMediaJobsPort>[0]['assets'],
    });
    const input = () => ({
      requestId: randomUUID(), prompt: 'test', modality: 'image', modelId: 'mock-image-1', mode: 'text-to-image', parameters: {},
    });
    const submit = async (request = input()) => ((await port.submitGeneration(auth, request)).job as { id: string }).id;
    const age = async (id: string) => pool.query("update jobs set updated_at = now() - interval '3 hours' where id = $1", [id]);
    const read = async (id: string) => (await pool.query('select state, remote_id, deleted_at from jobs where id = $1', [id])).rows[0];
    const reservations = async (id: string) => (await pool.query(
      'select state from library_quota_reservations where workspace_id = $1 and request_id = $2', [workspaceId, `generation:${id}`],
    )).rows;
    const sweep = (service = queues) => reconcileMediaQueue(db, service.mediaGenerate, logger);
    const take = async (id: string) => {
      const token = randomUUID();
      const job = await worker.getNextJob(token, { block: false });
      assert.ok(job);
      assert.equal(job.id, id);
      const name = job.name as MediaGenerateJobName;
      return { job, token, async run() {
        const result = await processMediaGenerateJob(deps, name, validateMediaGeneratePayload(name, job.data));
        await job.moveToCompleted(result, token, false);
        return result;
      } };
    };

    try {
      await t.test('an isolated primary accepts a job missing on the promoted replica and replay cannot dispatch it', async () => {
        const request = input();
        const id = await submit(request);
        assert.ok(await old.mediaGenerate.getJob(id));
        assert.equal((await port.submitGeneration(auth, request)).replayed, true);
        assert.equal((await read(id)).state, 'queued');
        assert.equal(await queue.getJob(id), undefined);
        assert.equal((await sweep()).scanned, 0);
        await age(id);
        await pool.query("update library_quota_reservations set state = 'expired', expires_at = now() where workspace_id = $1", [workspaceId]);
        const results = await Promise.all([sweep(), sweep(peer), sweep()]);
        assert.equal(results.reduce((n, r) => n + r.requeued, 0), 1);
        assert.equal((await sweep()).present, 1);
        const delivery = await take(id);
        assert.equal((await sweep()).present, 1);
        await delivery.run();
        assert.equal((await read(id)).state, 'completed');
        assert.equal((await sweep()).scanned, 0);
        assert.equal(calls.reserve, 1);
        assert.deepEqual(await reservations(id), [{ state: 'committed' }]);
        assert.equal(calls.submit, 1);
        assert.equal(calls.polls.length, 1);
      });

      await t.test('resume and retry-save restore the exact delivery and only poll the billed task', async () => {
        for (const action of ['resume', 'retry_save']) {
          const id = await submit();
          const remoteId = randomUUID();
          const requestId = randomUUID();
          const token = randomUUID();
          const saving = action === 'retry_save';
          await pool.query(`update jobs set state = 'failed', remote_id = $2, claim_token = $3,
            save_pending = $4, terminal_at = now() where id = $1`, [id, remoteId, token, saving]);
          await port.handleMediaAction(auth, { action, jobId: id, requestId });
          const key = saving ? `${id}__retry_save__${token}__${requestId}` : `${id}__resume__${requestId}`;
          assert.ok(await old.mediaGenerate.getJob(key));
          await age(id);
          assert.equal((await sweep()).requeued, 1);
          assert.equal((await sweep(peer)).present, 1);
          assert.equal(await queue.getJob(id), undefined);
          const delivery = await take(key);
          assert.equal(delivery.job.name, saving ? 'retry_save_generation' : 'resume_generation');
          await delivery.run();
          assert.equal((await read(id)).state, 'completed');
          assert.equal(calls.polls.at(-1), remoteId);
          assert.equal(calls.submit, 1);
        }
      });

      await t.test('retained jobs are untouched regardless of BullMQ state', async () => {
        for (const state of ['waiting', 'delayed', 'active', 'completed', 'failed']) {
          const id = await submit();
          await age(id);
          const existing = await queues.enqueueMediaGenerate('generate_media', { jobId: id, workspaceId },
            state === 'delayed' ? { delay: 60_000 } : {});
          assert.ok(existing);
          const active = ['active', 'completed', 'failed'].includes(state) ? await take(id) : null;
          if (state === 'completed') await active!.job.moveToCompleted({}, active!.token, false);
          if (state === 'failed') await active!.job.moveToFailed(new Error('Test failure'), active!.token, false);
          assert.equal(await existing.getState(), state);
          const before = await replica.hgetall(queue.toKey(id));
          assert.equal((await sweep()).present, 1);
          assert.deepEqual(await replica.hgetall(queue.toKey(id)), before);
          assert.equal(await existing.getState(), state);
          if (state === 'active') await active!.job.moveToCompleted({}, active!.token, false);
          await existing.remove();
          await port.cancelJob(auth, id);
        }
      });

      await t.test('an unreadable queue and a closed connection defer recovery', async () => {
        const id = await submit();
        await age(id);
        const key = queue.toKey(id);
        await replica.set(key, 'unreadable');
        assert.equal((await sweep()).errors, 1);
        assert.equal(await replica.get(key), 'unreadable');
        await replica.del(key);
        const offline = new QueueService(promotedUrl);
        await offline.mediaGenerate.waitUntilReady();
        await offline.close();
        const disconnected = await sweep(offline);
        assert.equal(disconnected.errors, 1);
        assert.equal(disconnected.scanned, 0);
        assert.equal(await queue.getJob(id), undefined);
        assert.equal((await read(id)).state, 'queued');
        assert.equal((await sweep()).requeued, 1);
        await port.cancelJob(auth, id);
        assert.equal((await (await take(id)).run()).skipped, true);
        assert.equal((await read(id)).state, 'cancelled');
      });

      await t.test('ten rounds of competing recoveries, old-primary claims and terminal transitions', async () => {
        for (let round = 0; round < 10; round++) {
          const before = calls.submit;
          const id = await submit();
          await age(id);
          const results = await Promise.all([sweep(), sweep(peer), sweep()]);
          assert.equal(results.reduce((n, r) => n + r.requeued, 0), 1);
          const delivery = await take(id);
          const oldJob = await old.mediaGenerate.getJob(id);
          assert.ok(oldJob);
          const outcomes = await Promise.all([
            delivery.run(), processMediaGenerateJob({ ...deps, workerId: randomUUID() }, 'generate_media', oldJob.data),
          ]);
          assert.equal(outcomes.filter(outcome => outcome.skipped).length, 1);
          assert.equal((await read(id)).state, 'completed');
          assert.equal(calls.submit, before + 1);
          assert.deepEqual(await reservations(id), [{ state: 'committed' }]);

          for (const change of ['cancelled', 'deleted', 'completed', 'running']) {
            const other = await submit();
            await age(other);
            const connection = await pool.connect();
            try {
              await connection.query('begin');
              if (change === 'deleted') await connection.query('update jobs set deleted_at = now() where id = $1', [other]);
              else await connection.query('update jobs set state = $2 where id = $1', [other, change]);
              // The scan sees the previous queued snapshot. The locked recheck must skip it.
              const raced = await sweep();
              assert.equal(raced.skipped, 1);
              assert.equal(raced.requeued, 0);
              await connection.query('commit');
            } finally {
              await connection.query('rollback');
              connection.release();
            }
            assert.equal((await sweep()).scanned, 0);
            assert.equal(await queue.getJob(other), undefined);
            if (change === 'deleted') {
              assert.ok((await read(other)).deleted_at);
              const stale = await processMediaGenerateJob(deps, 'generate_media', { jobId: other, workspaceId });
              assert.equal(stale.skipped, true);
            } else assert.equal((await read(other)).state, change);
          }
          assert.equal(calls.submit, before + 1);
        }
      });

      await t.test('an unreadable job cannot block another workspace on the same page or the next one', async () => {
        const [first, second] = [randomUUID(), randomUUID()].sort();
        for (const tenant of [first, second]) {
          await pool.query("insert into workspaces(id,slug,name,owner_user_id) values ($1,$2,'Test',$3)", [tenant, tenant, userId]);
        }
        const insert = async (tenant: string, ids: string[]) => pool.query(`insert into jobs(id,workspace_id,kind,state,stage,updated_at)
          select id,$1,'media_generate','queued','queued',now()-interval '125 minutes' from unnest($2::uuid[]) as id`,
          [tenant, ids]);
        const ids = Array.from({ length: MEDIA_RECONCILE_BATCH_SIZE }, () => randomUUID()).sort();
        const bad = ids[0], good = randomUUID();
        await insert(first, [bad]);
        await insert(second, [good]);
        const snapshot = async () => (await pool.query('select xmin::text, state from jobs where id=$1', [bad])).rows;
        const before = await snapshot();
        await replica.set(queue.toKey(bad), 'invalid hash value');
        const warnings: unknown[] = [];
        const scan = (service: QueueService) => reconcileMediaQueue(db, service.mediaGenerate, {
          ...logger, warn(message, fields) {
            if (message === 'Unreadable media queue record') warnings.push(fields);
          },
        });
        assert.equal((await scan(queues)).requeued, 1);
        assert.ok(await queue.getJob(good));
        assert.deepEqual(warnings, [{ queue: queue.name, workspaceId: first, jobId: bad }]);
        await (await queue.getJob(good))!.remove();
        await insert(first, ids.slice(1));
        for (const id of ids.slice(1)) await queues.enqueueMediaGenerate('generate_media', { jobId: id, workspaceId: first });
        const page = await scan(peer);
        assert.equal(page.unreadable, 1);
        assert.equal(page.present, MEDIA_RECONCILE_BATCH_SIZE - 1);
        assert.equal(page.scanned, MEDIA_RECONCILE_BATCH_SIZE);
        assert.equal((await scan(queues)).requeued, 1);
        assert.ok(await queue.getJob(good));
        assert.equal((await scan(peer)).unreadable, 1);
        assert.equal((await scan(queues)).present, 1);
        assert.equal(await replica.get(queue.toKey(bad)), 'invalid hash value');
        assert.deepEqual(await snapshot(), before);
        await pool.query("update jobs set state='cancelled' where workspace_id in ($1,$2)", [first, second]);
      });

      await testMissingDeliveries(t, handle, auth, old, queues, peer, promotedUrl, oldUrl);

      await t.test('a page of healthy records cannot hide a later missing job', async () => {
        const ids = Array.from({ length: MEDIA_RECONCILE_BATCH_SIZE + 1 }, () => randomUUID()).sort();
        await pool.query(`insert into jobs(id, workspace_id, kind, state, stage, updated_at)
          select id, $1, 'media_generate', 'queued', 'queued', now() - interval '2 days' from unnest($2::uuid[]) as id`,
          [workspaceId, ids]);
        for (const id of ids.slice(0, -1)) await queues.enqueueMediaGenerate('generate_media', { jobId: id, workspaceId });
        const first = await sweep();
        assert.equal(first.present, MEDIA_RECONCILE_BATCH_SIZE);
        assert.equal(first.scanned, MEDIA_RECONCILE_BATCH_SIZE);
        assert.equal((await sweep(peer)).requeued, 1);
        assert.ok(await queue.getJob(ids.at(-1)!));
      });
    } finally {
      await worker.close();
      await Promise.all([queues.close(), peer.close(), old.close(), primary.quit(), replica.quit(), handle.close()]);
    }
  } finally {
    compose('down', '-v');
  }
});
