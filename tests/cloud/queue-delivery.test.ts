import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { it } from 'node:test';
import { Queue } from 'bullmq';
import { runtimeEnv } from '../../shared/runtime-env.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { addQueueJob } from '../../src/infra/queue-admission.ts';
import { createRedisClient } from '../../src/infra/redis-client.ts';

const pg = Number(runtimeEnv.source.TEST_ADMISSION_PG_PORT);
const redis = Number(runtimeEnv.source.TEST_ADMISSION_REDIS_PORT);

// Use disposable loopback instances. Warm the add script before dropping its reply.
it('repairs only missing eligible deliveries after a producer disconnect', {
  skip: !pg || !redis, timeout: 30000,
}, async t => {
  const connectionString = `postgres://postgres@127.0.0.1:${pg}/postgres`;
  await runMigrations({ connectionString });
  const handle = createDbHandle({ connectionString });
  const { db, pool } = handle;
  const user = randomUUID(), workspaceId = randomUUID();
  t.after(() => handle.close());
  await pool.query("INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,'test')", [user, user]);
  await pool.query("INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,'test',$3)", [workspaceId, workspaceId, user]);

  let drop: 'command' | 'reply' | undefined;
  const proxy = createServer(client => {
    const server = createConnection(redis, '127.0.0.1');
    client.on('close', () => server.destroy());
    server.on('close', () => client.destroy());
    server.pipe(client);
    client.on('data', chunk => {
      if (!drop) return server.write(chunk);
      const fault = drop;
      drop = undefined;
      if (fault === 'command') return client.destroy();
      server.unpipe(client);
      server.once('data', () => client.destroy());
      server.resume();
      server.write(chunk);
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const client = createRedisClient(`redis://127.0.0.1:${(proxy.address() as AddressInfo).port}`, 'producer');
  const queue = new Queue(randomUUID(), { connection: client });
  t.after(async () => {
    await queue.close();
    client.disconnect();
    proxy.close();
  });
  await queue.add('warm', {}, { priority: 1 });
  const add = t.mock.method(queue, 'add');
  for (const name of ['generate_media', 'upload_commit', 'url_fetch', 'export_render', 'freeze_frame', 'loudness_normalize']) {
    await t.test(name, async () => {
      const kind = name === 'generate_media' ? 'media_generate' : name === 'export_render' ? name : 'media_ingest';
      const stage = name === 'freeze_frame' || name === 'loudness_normalize' ? name : 'queued';
      const jobId = randomUUID();
      const data = { jobId, workspaceId, marker: randomUUID() };
      const options = { jobId, priority: 1 };
      const submit = () => addQueueJob({ db, client, queue, name, data, options });
      await pool.query("INSERT INTO jobs(id,workspace_id,kind,state,stage,input_payload) VALUES($1,$2,$3,'queued',$4,$5)",
        [jobId, workspaceId, kind, stage, { operation: name }]);
      for (const fault of ['reply', 'command'] as const) {
        add.mock.resetCalls();
        drop = fault;
        const job = await submit();
        assert.equal(drop, undefined);
        const stored = await queue.getJob(jobId);
        assert.equal((await pool.query('SELECT state FROM jobs WHERE id=$1', [jobId])).rows[0].state, 'queued');
        if (fault === 'command' && name !== 'generate_media') {
          assert.equal(add.mock.callCount(), 1);
          assert.equal(job, undefined);
          assert.equal(stored, undefined);
          continue;
        }
        assert.equal(add.mock.callCount(), fault === 'command' ? 2 : 1);
        assert.equal(job?.id, jobId);
        assert.equal(stored?.name, name);
        assert.equal(stored?.opts.priority, 1);
        assert.deepEqual(stored?.data, data);
        await stored.remove();
      }
      await pool.query("UPDATE jobs SET state='completed', terminal_at=now() WHERE id=$1", [jobId]);
      add.mock.resetCalls();
      drop = 'command';
      assert.equal(await submit(), undefined);
      assert.equal(add.mock.callCount(), 1);
      assert.equal(await queue.getJob(jobId), undefined);
    });
  }
});
