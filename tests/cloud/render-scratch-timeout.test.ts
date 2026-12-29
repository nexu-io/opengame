import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DelayedError, Queue, Worker } from 'bullmq';
import { createLogger } from '../../src/infra/logger.ts';
import { gameTrailerRecordJobId } from '../../src/infra/queues.ts';
import { DEFAULT_PAT_SCOPES } from '../../src/contracts/auth.ts';
import type { DisklessStudioDeps } from '../../src/studio/context.ts';
import { createStudioRenderRoutes } from '../../src/studio/routes/render.ts';
import { delayYieldedCatalogBake, handleLowRenderSpace, RENDER_DELAYED, runWithRenderScratch } from '../../src/workers/render-scratch.ts';
import type { RenderWorkerDeps } from '../../src/workers/worker.ts';

const logger = createLogger({ sink() {} });
const workspaceId = randomUUID();
const runId = randomUUID();
const payload = {
  jobId: randomUUID(), workspaceId, projectId: randomUUID(), versionId: randomUUID(),
  revision: 'a'.repeat(64), outputName: 'test.mp4', attemptNo: 3,
};
const low = async () => ({ available: 0, free: 0, used: 0, low: true });
const limit = 30 * 60_000;

function fixture() {
  const events: unknown[] = [];
  const tracked: unknown[] = [];
  const removed: string[] = [];
  const cooldowns: unknown[] = [];
  const row = { state: 'queued', status: 'recording' };
  const deps = {
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => row.state === 'removed' ? [] : [row] }) }) }),
      update: () => ({
        set: (patch: object) => ({ where: () => ({
          returning: async () => {
            if (row.state !== 'queued') return [];
            Object.assign(row, patch);
            return [{ id: payload.jobId }];
          },
        }) }),
      }),
    },
    eventBus: { async publish(_channel: string, event: unknown) { events.push(event); } },
    storage: { async deletePrefix(prefix: string) { removed.push(prefix); } },
    cloudTracking: {
      isEnabled: () => true,
      trackExportFinished(_actor: unknown, props: unknown) { tracked.push(props); },
    },
  } as unknown as RenderWorkerDeps;
  const bake = { async markFailed(...args: unknown[]) { cooldowns.push(args); } };
  return { deps, row, events, tracked, removed, bake, cooldowns };
}

test('only the winning queued export transition publishes a timeout and releases the active slot', async () => {
  const { deps, row, events, tracked, bake } = fixture();
  const job = { name: 'export_render', data: { ...payload, telemetryOptOut: true } };
  assert.equal(await handleLowRenderSpace(deps, bake, job, false, 0), true);
  assert.equal(row.state, 'queued');
  assert.ok('updatedAt' in row && row.updatedAt instanceof Date);
  assert.equal(await handleLowRenderSpace(deps, bake, job, true, limit), true);
  assert.equal(await handleLowRenderSpace(deps, bake, job, true, limit), false);
  assert.equal(row.state, 'failed');
  assert.ok('terminalAt' in row && row.terminalAt instanceof Date);
  assert.equal(events.length, 2);
  assert.equal(tracked.length, 1);
  assert.partialDeepStrictEqual(tracked[0], {
    export_id: payload.jobId, attempt_no: 3, outcome: 'failure', failure_code: 'timeout', duration_ms: limit,
  });
});

test('recording cleanup and catalog cooldown run only at timeout', async () => {
  const { deps, events, removed, bake, cooldowns } = fixture();
  const trailer = { name: 'game_trailer_record', data: { workspaceId, runId, gameId: 'game' } };
  const catalog = { name: 'bake_catalog_filmstrips', data: {
    templateId: 'test', catalogVersion: '1', templateBakeHash: 'a'.repeat(64),
    files: [{ path: 'index.html', mimeType: 'text/html', remoteUrl: 'https://example.org', sizeBytes: 1, sha256: 'b'.repeat(64) }],
  } };
  for (const job of [trailer, catalog]) await handleLowRenderSpace(deps, bake, job, false, 0);
  assert.deepEqual([removed.length, cooldowns.length], [0, 0]);
  for (const job of [trailer, catalog]) await handleLowRenderSpace(deps, bake, job, true, limit);
  assert.deepEqual(removed, [`workspaces/${workspaceId}/trailers/${runId}/`]);
  assert.deepEqual(events, [{ state: 'failed' }]);
  assert.equal(cooldowns.length, 1);
});

test('obsolete recordings clean up cancelled and missing runs without disturbing composition', async () => {
  for (const state of ['cancelled', 'removed', 'running']) {
    const { deps, row, events, removed, bake } = fixture();
    row.state = state;
    if (state === 'running') row.status = 'composing';
    const job = { name: 'game_trailer_record', data: { workspaceId, runId, gameId: 'game' } };
    assert.equal(await handleLowRenderSpace(deps, bake, job, true, limit), false);
    assert.equal(removed.length, state === 'running' ? 0 : 1);
    assert.deepEqual(events, []);
  }
});

test('only a catalog yield with persisted previews resets the disk wait before releasing the job', async () => {
  for (const bakedCount of [0, 1]) {
    const writes: string[] = [];
    const job = {
      name: 'bake_catalog_filmstrips',
      data: { scratchDeferredAt: 100, templateId: 'test' } as Record<string, unknown>,
      async updateData(data: Record<string, unknown>) { this.data = data; writes.push('save'); },
      async moveToDelayed() { writes.push('delay'); },
    };
    const yieldBake = () => delayYieldedCatalogBake(job, 'lease', { status: 'yielded', bakedCount });
    assert.equal(await runWithRenderScratch(job, 'lease', 1, logger, yieldBake, false, {
      measure: async () => ({ ...await low(), low: false }), now: () => 30_100,
    }), RENDER_DELAYED);
    assert.deepEqual(writes, bakedCount ? ['save', 'delay'] : ['delay']);
    const next = () => runWithRenderScratch(job, 'lease', 1, logger, async () => assert.fail(), false, {
      measure: low, now: () => 100 + limit + 1_000,
    });
    if (bakedCount) {
      assert.deepEqual({ ...job.data }, { templateId: 'test' });
      assert.equal(await next(), RENDER_DELAYED);
      assert.equal(job.data.scratchDeferredAt, 100 + limit + 1_000);
    } else {
      await assert.rejects(next(), /Export render failed/);
    }
  }
});

test('Studio returns the winning timeout without publishing a cancellation after a stale queued read', async () => {
  const { deps, events, tracked, bake, row } = fixture();
  const job = { name: 'export_render', data: payload };
  const db = {
    select: () => ({ from: () => ({ where: async () => [{ ...row, id: payload.jobId }] }) }),
    update: () => ({ set: () => ({ where: () => ({
      async returning() {
        // The worker commits after Studio reads queued but before the conditional cancellation.
        await handleLowRenderSpace(deps, bake, job, true, limit);
        return [];
      },
    }) }) }),
  };
  const app = createStudioRenderRoutes({
    db, eventBus: deps.eventBus,
    resolveAuth: () => ({ workspaceId, userId: randomUUID(), role: 'editor', scopes: [...DEFAULT_PAT_SCOPES],
      effectiveWriteAccess: 'writable' }),
  } as unknown as DisklessStudioDeps);
  const response = await app.request(`http://studio.local/api/render/${payload.jobId}/cancel`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { jobId: payload.jobId, status: 'failed', state: 'failed', workerActive: false });
  assert.equal(tracked.length, 1);
  assert.equal(events.length, 2);
  for (const event of events) assert.partialDeepStrictEqual(event, { state: 'failed' });
});

test('scoped recordings use the journal clock and keep their strict delivery intact', async () => {
  const { deps, bake } = fixture();
  const dispatchId = randomUUID();
  let now = 1;
  const journal = {
    async resolve() { return {}; },
    async update(_run: unknown, decide: Function) {
      return decide({ state: 'running', status: 'recording', stage: { dispatchId, expires: 2 } }, now);
    },
  } as unknown as RenderWorkerDeps['trailerJournal'];
  const job = {
    name: 'game_trailer_scoped', id: gameTrailerRecordJobId(runId), data: { workspaceId, runId, dispatchId },
    async updateData() { assert.fail('unexpected delivery mutation'); }, async moveToDelayed() {},
  };
  const deliver = () => runWithRenderScratch(job, 'lease', 1, logger, async () => assert.fail(), false, {
    measure: low,
    onLowSpace: (expired, waited) => handleLowRenderSpace({ ...deps, trailerJournal: journal }, bake, job, expired, waited),
  });
  assert.equal(await deliver(), RENDER_DELAYED);
  now = 2;
  await assert.rejects(deliver(), /Recording failed or expired/);
});

// Run only against a disposable server on a private Unix socket.
test('BullMQ preserves the first deferral across workers and settles timeout, recovery and cancellation once', {
  skip: spawnSync('redis-server', ['--version']).status !== 0 && 'redis-server is unavailable',
  timeout: 30_000,
}, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'scratch-'));
  const connection = { path: path.join(dir, 'r.sock') };
  const server = spawn('redis-server', [
    '--port', '0', '--unixsocket', connection.path, '--dir', dir, '--save', '', '--appendonly', 'no',
  ]);
  t.after(async () => {
    if (server.pid && server.exitCode === null && !server.signalCode) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', () => reject(new Error('Redis exited during startup')));
    server.stdout.on('data', chunk => { if (String(chunk).includes('Ready to accept connections')) resolve(); });
  });
  const queue = new Queue('render-export', { connection });
  try {
    for (const scenario of ['timeout', 'recovery', 'cancel']) {
      const { deps, row, tracked, bake } = fixture();
      const first = Date.now();
      const job = await queue.add('export_render', payload, { timestamp: first - limit, attempts: 1 });
      let executions = 0;
      let failures = 0;
      const end = scenario === 'recovery' ? limit / 2 : limit;
      for (const elapsed of [0, end / 2, end]) {
        if (elapsed) await job.promote();
        if (elapsed === limit && scenario === 'cancel') row.state = 'cancelled';
        const worker = new Worker(queue.name, async (delivery, token) => {
          const result = await runWithRenderScratch(delivery, token, 1, logger, async () => ++executions, false, {
            measure: async () => ({ ...await low(), low: scenario !== 'recovery' || elapsed < end }),
            onLowSpace: (expired, waited) => handleLowRenderSpace(deps, bake, delivery, expired, waited),
            now: () => first + elapsed,
          });
          if (result === RENDER_DELAYED) throw new DelayedError();
          return result;
        }, { connection, autorun: false });
        worker.on('failed', () => { failures++; });
        try {
          const token = randomUUID();
          const delivery = await worker.getNextJob(token, { block: false });
          assert.ok(delivery);
          await worker.processJob(delivery, token, () => false);
        } finally {
          await worker.close();
        }
        const saved = await queue.getJob(job.id!);
        assert.equal(saved?.data.scratchDeferredAt, first);
        assert.equal(saved?.data.jobId, payload.jobId);
        if (elapsed < end) assert.equal(await job.getState(), 'delayed');
      }
      assert.equal(await job.getState(), scenario === 'timeout' ? 'failed' : 'completed');
      assert.equal(executions, Number(scenario === 'recovery'));
      assert.equal(failures, Number(scenario === 'timeout'));
      assert.equal(tracked.length, failures);
      if (scenario === 'cancel') assert.equal(row.state, 'cancelled');
    }
  } finally {
    await queue.close();
  }
});
