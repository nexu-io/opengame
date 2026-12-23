import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { TestContext } from 'node:test';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { DbHandle } from '../../src/db/client.ts';
import { QueueService } from '../../src/infra/queues.ts';
import { jobChannel, projectChannel } from '../../src/infra/redis.ts';
import { createStudioRenderRoutes } from '../../src/studio/routes/render.ts';
import { workspaceBlobKey } from '../../src/infra/storage.ts';
import { reconcileMediaQueue } from '../../src/workers/media-queue-reconciliation.ts';
import { processExportRenderJob, type RenderExportDeps } from '../../src/workers/render-export.ts';
import { processBlobGcJob } from '../../src/workers/blob-gc.ts';
import { SILENT_LOGGER as logger } from './media-queue-test-helpers.ts';
import { InMemoryStorage } from './worker-media-fixtures.ts';

export async function testMissingDeliveries(t: TestContext, handle: DbHandle, auth: AuthContext,
  old: QueueService, queues: QueueService, peer: QueueService, promotedUrl: string, oldUrl: string) {
  const { db, pool } = handle;
  const { workspaceId, userId } = auth;
  const sessionId = randomUUID(), projectId = randomUUID(), versionId = randomUUID();
  const storage = new InMemoryStorage();
  const html = '<html><body><div data-composition-id="main">Test</div></body></html>';
  const revision = createHash('sha256').update(html).digest('hex');
  await storage.putObject(workspaceBlobKey(workspaceId, revision), html, 'text/html');
  await pool.query("insert into sessions(id,workspace_id,title) values($1,$2,'test')", [sessionId, workspaceId]);
  await pool.query(`insert into projects(id,workspace_id,session_id,title,revision,current_version_id,owner_user_id)
    values($1,$2,$3,'test',$4,$5,$6)`, [projectId, workspaceId, sessionId, revision, versionId, userId]);
  await pool.query(`insert into project_versions(id,workspace_id,project_id,version_number,revision,source,summary)
    values($1,$2,$3,1,$4,'studio','test')`, [versionId, workspaceId, projectId, revision]);
  await pool.query(`insert into project_version_files(version_id,workspace_id,project_id,path,blob_scope,sha256,size_bytes,mime_type)
    values($1,$2,$3,'index.html','workspace',$4,$5,'text/html')`, [versionId, workspaceId, projectId, revision, html.length]);
  const read = async (id: string) => (await pool.query(
    'select state,error_code,failure_stage,terminal_at,xmin::text from jobs where id=$1', [id],
  )).rows[0];
  const post = async (service: QueueService, requestId: string) => {
    const app = createStudioRenderRoutes({ db, queues: service, resolveAuth: async () => ({
      ...auth, scopes: ['exports:write', 'projects:read'],
    }) } as unknown as Parameters<typeof createStudioRenderRoutes>[0]);
    const route = app.routes.find(r => r.method === 'POST' && r.path.endsWith('/:id/render'));
    assert.ok(route);
    const response = await app.request(route.path.replace(':id', projectId), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, format: 'mov' }),
    });
    assert.equal(response.status, 200);
    return await response.json() as { id: string; state: string; replayed?: boolean };
  };
  const queue = queues.renderExport;
  const redis = queue.opts.connection;
  assert.ok(redis instanceof Redis);
  const sweep = () => reconcileMediaQueue(db, queue, logger);
  const stale = async (id = randomUUID()) => {
    await pool.query(`insert into jobs(id,workspace_id,project_id,kind,state,stage,updated_at)
      values($1,$2,$3,'export_render','queued','queued',now()-interval '61 minutes')`, [id, workspaceId, projectId]);
    return id;
  };
  let renders = 0;
  const deps: RenderExportDeps = {
    db, storage, workerId: randomUUID(), logger, captureWorkers: 1,
    eventBus: { publish: async () => 1, subscribe: async () => async () => {}, publishRenderWorkerHealth: async () => {} },
    runRenderCommand: async (_, _dir, args) => {
      renders++;
      await writeFile(args[args.indexOf('--output') + 1], Buffer.concat([Buffer.from('0000ftyp'), Buffer.alloc(40, 1)]));
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  await t.test('a missing export fails once and a new Studio request can export again', async () => {
    const notices: string[] = [];
    const request = randomUUID();
    const { id } = await post(old, request);
    const scan = async (service: QueueService) => {
      const deps = { db, storage, queues: service, logger,
        eventBus: { async publish(channel: string) {
          notices.push(channel + ':' + (await read(id)).state);
          return 1;
        } } };
      await processBlobGcJob(deps, 'reconcile_media_queue', {});
    };
    assert.ok(await old.renderExport.getJob(id));
    assert.equal(await queues.renderExport.getJob(id), undefined);
    await scan(queues);
    assert.equal((await read(id)).state, 'queued');
    await pool.query("update jobs set updated_at=now()-interval '61 minutes' where id=$1", [id]);
    await Promise.all([scan(queues), scan(peer)]);
    const failed = await read(id);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error_code, 'QUEUE_ENQUEUE_FAILED');
    assert.equal(failed.failure_stage, 'enqueue');
    assert.ok(failed.terminal_at);
    await scan(peer);
    assert.deepEqual(await read(id), failed);
    assert.deepEqual(notices.sort(), [jobChannel(id) + ':failed', projectChannel(workspaceId, projectId) + ':failed'].sort());
    assert.equal((await post(queues, request)).state, 'failed');
    assert.equal(await queues.renderExport.getJob(id), undefined);
    const retry = await post(queues, randomUUID());
    assert.notEqual(retry.id, id);
    assert.equal(await queues.renderExport.getJobState(retry.id), 'prioritized');
    const previous = await old.renderExport.getJob(id);
    assert.ok(previous);
    assert.equal((await processExportRenderJob(deps, previous.data)).skipped, true);
    assert.deepEqual(await read(id), failed);
    await previous.remove();
    const worker = new Worker(queue.name, null, { connection: { url: promotedUrl }, autorun: false });
    try {
      const token = randomUUID();
      const job = await worker.getNextJob(token, { block: false });
      assert.ok(job);
      assert.equal(job.id, retry.id);
      const result = await processExportRenderJob(deps, job.data);
      await job.moveToCompleted(result, token, false);
      assert.equal((await read(retry.id)).state, 'completed');
      assert.ok(await storage.headObject(String(result.s3Key)));
      assert.equal(renders, 1);
    } finally {
      await worker.close();
    }
  });

  await t.test('a producer that enqueues after the deadline cannot revive a failed export', async () => {
    const entered = Promise.withResolvers<string>();
    const release = Promise.withResolvers<void>();
    const delayed = Object.create(queues) as QueueService;
    delayed.enqueueRenderExport = async (name, data, options) => {
      assert.ok('jobId' in data && typeof data.jobId === 'string');
      entered.resolve(data.jobId);
      await release.promise;
      return queues.enqueueRenderExport(name, data, options);
    };
    const request = randomUUID();
    const response = post(delayed, request);
    const id = await entered.promise;
    try {
      assert.equal((await sweep()).scanned, 0);
      await pool.query("update jobs set updated_at=now()-interval '61 minutes' where id=$1", [id]);
      assert.equal((await sweep()).failed, 1);
    } finally {
      release.resolve();
    }
    const failed = await read(id);
    assert.equal(failed.state, 'failed');
    assert.equal((await response).id, id);
    const job = await queue.getJob(id);
    assert.ok(job);
    const before = renders;
    assert.equal((await processExportRenderJob(deps, job.data)).skipped, true);
    assert.equal(renders, before);
    assert.deepEqual(await read(id), failed);
    assert.equal((await post(queues, request)).state, 'failed');
    await job.remove();
  });

  await t.test('ten concurrent scans and claims always leave exactly one winner', async () => {
    for (let i = 0; i < 10; i++) {
      const id = await stale();
      const [attempt, other, claim] = await Promise.all([
        sweep(), reconcileMediaQueue(db, peer.renderExport, logger),
        pool.query("update jobs set state='running' where id=$1 and workspace_id=$2 and state='queued'", [id, workspaceId]),
      ]);
      assert.equal(attempt.failed + other.failed + Number(claim.rowCount), 1);
      assert.equal((await read(id)).state, claim.rowCount ? 'running' : 'failed');
      assert.equal((await sweep()).scanned, 0);
    }
    for (const change of ["state='cancelled'", "state='completed'", 'deleted_at=now()']) {
      const id = await stale();
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('update jobs set ' + change + ' where id=$1', [id]);
        assert.equal((await sweep()).skipped, 1);
        await client.query('commit');
        assert.equal((await sweep()).scanned, 0);
      } finally {
        await client.query('rollback');
        client.release();
      }
    }
  });

  await t.test('retained queue entries, partial indexes and locks protect an overdue export', async () => {
    for (const state of ['waiting', 'delayed', 'prioritized', 'active', 'completed', 'failed']) {
      const id = await stale();
      const job = await queue.add('export_render', { jobId: id }, { jobId: id,
        priority: state === 'prioritized' ? 1 : 0, delay: state === 'delayed' ? 60_000 : 0 });
      const worker = new Worker(queue.name, null, { connection: { url: promotedUrl }, autorun: false });
      try {
        if (['active', 'completed', 'failed'].includes(state)) {
          const token = randomUUID();
          const active = await worker.getNextJob(token, { block: false });
          assert.ok(active);
          if (state === 'completed') await active.moveToCompleted({}, token, false);
          if (state === 'failed') await active.moveToFailed(new Error('test'), token, false);
        }
        assert.equal(await job.getState(), state);
        assert.equal((await sweep()).present, 1);
        assert.equal((await read(id)).state, 'queued');
        await pool.query("update jobs set state='cancelled' where id=$1", [id]);
      } finally {
        await worker.close();
        if (state !== 'active') await job.remove();
      }
    }
    const id = await stale();
    await redis.zadd(queue.toKey('delayed'), 1, id);
    assert.equal((await sweep()).present, 1);
    await redis.zrem(queue.toKey('delayed'), id);
    await redis.set(queue.toKey(id) + ':lock', 'active');
    assert.equal((await sweep()).present, 1);
    await redis.del(queue.toKey(id) + ':lock');
    assert.equal((await sweep()).failed, 1);
  });

  await t.test('missing imports are reported without changing jobs or re-enqueuing work', async () => {
    const ids = [];
    for (const [stage, input] of [
      ['queued', { operation: 'url_fetch' }], ['queued', { kind: 'upload_ticket' }],
      ['freeze_frame', {}], ['loudness_normalize', {}], ['export_archive', {}],
    ] as const) {
      const id = randomUUID();
      await pool.query(`insert into jobs(id,workspace_id,kind,state,stage,updated_at,input_payload)
        values($1,$2,'media_ingest','queued',$3,now()-interval '11 minutes',$4)`, [id, workspaceId, stage, input]);
      ids.push(id);
    }
    const before = await Promise.all(ids.map(read));
    const warnings: unknown[] = [];
    const now = Date.now();
    const scan = (round: number, service = queues) => reconcileMediaQueue(db, service.mediaIngest, {
      ...logger, warn(message, fields) {
        if (message === 'Missing ingest deliveries require review') warnings.push(fields);
      },
    }, undefined, now + round * 60_000);
    const result = await scan(0);
    assert.equal(result.scanned, 4);
    assert.equal(result.missingIngest, 0);
    assert.equal((await scan(0, peer)).missingIngest, 0);
    assert.equal((await scan(2)).missingIngest, 0, 'a missed tick breaks the sequence');
    assert.deepEqual(warnings, []);
    assert.equal((await scan(3, peer)).missingIngest, 4);
    assert.equal((await scan(4)).missingIngest, 4);
    assert.equal(warnings.length, 4);
    for (const type of ['url_fetch', 'upload_commit', 'freeze_frame', 'loudness_normalize']) {
      assert.ok(warnings.some(item => JSON.stringify(item) === JSON.stringify({ type, count: 1 })));
    }
    const retry = await queues.mediaIngest.add('url_fetch', {}, { jobId: ids[0], attempts: 3, backoff: 60_000 });
    const worker = new Worker(queues.mediaIngest.name, null, { connection: { url: promotedUrl }, autorun: false });
    try {
      const token = randomUUID();
      const job = await worker.getNextJob(token, { block: false });
      assert.ok(job);
      await job.moveToFailed(new Error('transient'), token, false);
      assert.equal(await retry.getState(), 'delayed');
      const delayed = await scan(5);
      assert.equal(delayed.present, 1);
      assert.equal(delayed.missingIngest, 3);
      await retry.remove();
      assert.equal((await scan(6)).missingIngest, 3, 'a present retry resets confirmation');
      assert.equal((await scan(7)).missingIngest, 4);
      assert.deepEqual(await Promise.all(ids.map(read)), before);
    } finally { await worker.close(); }

    await pool.query(`insert into jobs(id,workspace_id,kind,state,stage,updated_at)
      select id,$1,'media_ingest','queued','freeze_frame',now()-interval '11 minutes' from unnest($2::uuid[]) as id`,
      [workspaceId, Array.from({ length: 47 }, () => randomUUID())]);
    assert.equal((await scan(10)).missingIngest, 0);
    assert.equal((await scan(11, peer)).missingIngest, 50);
    assert.equal((await scan(12)).missingIngest, 0);
    assert.equal((await scan(13, peer)).missingIngest, 1);
    assert.equal(warnings.length, 4, 'shared cooldown applies to the next page and other workers');
  });

  await t.test('one bad hash cannot block later exports and uncertain Redis reads defer failure', async () => {
    const [bad, good] = [randomUUID(), randomUUID()].sort();
    await stale(bad);
    await stale(good);
    await redis.set(queue.toKey(bad), 'invalid');
    const result = await sweep();
    assert.equal(result.unreadable, 1);
    assert.equal(result.failed, 1);
    assert.equal((await read(good)).state, 'failed');
    await redis.del(queue.toKey(bad));
    const before = await read(bad);
    const disconnected = new QueueService(promotedUrl);
    await disconnected.renderExport.waitUntilReady();
    await disconnected.close();
    assert.equal((await reconcileMediaQueue(db, disconnected.renderExport, logger)).failed, 0);
    await redis.call('CLIENT', 'PAUSE', '2300', 'ALL');
    assert.equal((await sweep()).errors, 1);
    assert.deepEqual(await read(bad), before);
    assert.equal((await sweep()).failed, 1);
  });

  await t.test('three active deliveries held across demotion cannot overwrite a failed export', async () => {
    const former = old.renderExport.opts.connection;
    assert.ok(former instanceof Redis);
    const worker = new Worker(queue.name, null, { connection: { url: oldUrl }, autorun: false });
    const held = [];
    try {
      for (let i = 0; i < 3; i++) {
        const { id } = await post(old, randomUUID());
        const job = await worker.getNextJob(randomUUID(), { block: false });
        assert.ok(job);
        assert.equal(job.id, id);
        assert.equal(await job.getState(), 'active');
        held.push({ id, data: job.data });
        await pool.query("update jobs set updated_at=now()-interval '61 minutes' where id=$1", [id]);
      }
      await former.replicaof('replica', 6379);
      await redis.set('demotion-barrier', '1');
      assert.equal(await redis.wait(1, 15_000), 1);
      assert.equal(await former.get('demotion-barrier'), '1');
      assert.equal((await former.role())[0], 'slave');
      const onReplica = await reconcileMediaQueue(db, old.renderExport, logger);
      assert.equal(onReplica.failed, 0);
      assert.equal(onReplica.errors, 1);
      const before = renders;
      assert.equal((await sweep()).failed, 3);
      for (const { id, data } of held) {
        assert.equal(await old.renderExport.getJob(id), undefined);
        assert.equal(await queue.getJob(id), undefined);
        const failed = await read(id);
        assert.equal(failed.state, 'failed');
        assert.equal((await processExportRenderJob(deps, data)).skipped, true);
        assert.deepEqual(await read(id), failed);
      }
      assert.equal(renders, before);
    } finally { await worker.close(); }
  });
}
