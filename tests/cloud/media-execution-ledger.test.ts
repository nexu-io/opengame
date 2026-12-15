import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import sharp from 'sharp';
import { savedPilotDeliveryKinds } from '../../gateway/cloud/pilot/saved-delivery.ts';
import { handleShelfIndexJob } from '../../src/workers/media-ingest.ts';
import type { AuthEnv } from '../../src/auth/middleware.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { assetVersions } from '../../src/db/schema/blobs-assets.ts';
import { jobs } from '../../src/db/schema/jobs.ts';
import { createApiApp, createPhase1CallHandler, type ApiQueuesPort } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';
import { processMediaGenerateJob } from '../../src/workers/media-generate.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';

const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL;

test('media ledger separates provider execution from claims, save retries and instant results',
  { skip: !connectionString }, async t => {
    await runMigrations({ connectionString });
    const handle = createDbHandle({ connectionString: connectionString!, max: 1 });
    const { db } = handle;
    const workspaceId = randomUUID();
    const userId = randomUUID();
    const testRun = randomUUID();
    t.after(async () => {
      await db.execute(sql`DELETE FROM workspaces WHERE id = ${workspaceId}`);
      await db.execute(sql`DELETE FROM users WHERE id = ${userId}`);
      await handle.close();
    });
    await db.execute(sql`INSERT INTO users(id, oidc_sub, display_name) VALUES (${userId}, ${userId}, 'Test')`);
    await db.execute(sql`INSERT INTO workspaces(id, owner_user_id, slug, name, external_workspace_id)
      VALUES (${workspaceId}, ${userId}, ${workspaceId}, 'Test', ${workspaceId})`);
    const auth: AuthContext = {
      workspaceId, userId, appUserId: userId, externalWorkspaceId: workspaceId, workspaceType: 'personal',
      entry: 'web', role: 'owner', authMethod: 'session_cookie', authMode: 'oidc', scopes: ['media:generate', 'assets:read', 'mcp:tools'],
    };
    const config = parseConfig({
      NODE_ENV: 'test', WORKER_ROLE: 'api', APP_PUBLIC_ORIGIN: 'http://localhost:5173',
      AUTH_MODE: 'dev', SESSION_SECRET: randomUUID(), MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: connectionString, REDIS_URL: 'redis://localhost:6379',
    });
    const rows: Record<string, unknown>[] = [];
    const pending: string[] = [];
    const gateway = new MockModelGateway({ pollCountBeforeSuccess: 2 });
    const eventBus = { getRenderWorkersHealth: async () => [], publish: async () => 1, subscribe: async () => async () => {} };
    const storage = { putObject: async () => {}, headObject: async () => null } as unknown as StoragePort;
    const library = new FakeLibraryFileStore();
    const runtime = createApiApp({
      config, db, storage, gateway, eventBus, library, disableWelcomeBootstrap: true,
      queues: {
        enqueueMediaGenerate: async (_name: string, data: { jobId: string }) => { pending.push(data.jobId); },
      } as unknown as ApiQueuesPort,
      trackingEnv: {
        APP_TRACKING_ENV: 'test', APP_TRACKING_ENABLED: '1', APP_TRACKING_TEST_RUN_ID: testRun,
        APP_TRACKING_INTERNAL_EMAIL_DOMAINS: 'example.test',
        APP_POSTHOG_TOKEN: 'phc_test', APP_POSTHOG_HOST: 'https://posthog.example.test',
      },
      trackingOptions: {
        posthogFetch: async (_url, init) => {
          const { batch } = JSON.parse(String(init?.body)) as { batch: Array<{ properties: Record<string, unknown> }> };
          rows.push(...batch.map(item => item.properties));
          return Response.json({ status: 1 });
        },
      },
    });
    const { services, cloudTracking } = runtime;
    t.after(async () => {
      runtime.unregisterShelfBridge();
      await cloudTracking.shutdown({ timeoutMs: 2000 });
    });
    assert.equal(cloudTracking.isEnabled(), true);
    const app = new Hono<AuthEnv>();
    app.post('/motion-api/phase1/call', createPhase1CallHandler({
      getAuth: () => auth, resolveActiveProjectId: async () => '',
      dispatch: (...args) => services.mcpDispatcher.dispatch(...args),
    }));
    const submit = async (requestId: string, prompt: string, extra: Record<string, unknown> = {}) => {
      const { selectedReferenceVersions, ...args } = extra;
      const response = await app.request('/motion-api/phase1/call', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'openmotion_assets_use', channel: 'gui', selectedReferenceVersions,
          arguments: { action: 'generate', modality: 'image', model: 'opendesign:mock-image-1', prompt, requestId, ...args },
        }),
      });
      assert.ok(response.ok, await response.text());
    };
    const worker = {
      db, gateway, eventBus, storage, library, cloudTracking, pollIntervalMs: 1, workerId: 'test',
      logger: createLogger({ sink() {} }), generateThumbnailBuffer: async () => null,
    };

    const readJob = async (jobId: string) => (await db.select().from(jobs).where(eq(jobs.id, jobId)))[0]!;
    const versions = (jobId: string) => db.select().from(assetVersions).where(eq(assetVersions.jobId, jobId));
    const request = randomUUID();
    const prompt = 'This private input should never appear in analytics';
    await submit(request, prompt);
    await submit(request, prompt);
    assert.equal(pending.length, 1);
    const jobId = pending[0]!;
    const job = await readJob(jobId);
    assert.equal(job.inputPayload.traceId, request);
    assert.equal(job.requestId, request);
    assert.equal(job.inputPayload.caller, 'user');
    assert.equal(job.executionObservedAt, null);
    const generate = (id: string) => processMediaGenerateJob(worker, 'generate_media', { jobId: id, workspaceId });
    // Simulate a worker behind PostgreSQL. Fast jobs must not land before submission.
    t.mock.timers.enable({ apis: ['Date'], now: job.createdAt.getTime() - 5000 });
    try {
      await generate(jobId);
    } finally {
      t.mock.timers.reset();
    }
    await generate(jobId);
    const completed = await readJob(jobId);
    assert.ok(completed.executionObservedAt);
    assert.ok(completed.createdAt <= completed.startedAt!, 'worker claim predates job creation');
    assert.ok(completed.startedAt! <= completed.executionObservedAt && completed.executionObservedAt <= completed.terminalAt!);
    const [version] = await versions(jobId);
    assert.ok(version && version.shelfPath && library.bytesAt(version.shelfPath)?.length);

    assert.ok(completed.executionObservedAt <= version.createdAt && version.createdAt <= completed.terminalAt!);

    const references = [{ assetId: version.assetId, versionId: version.id }];
    const referenceRequest = randomUUID();
    await submit(referenceRequest, prompt, { references, selectedReferenceVersions: [version.id, randomUUID(), version.id] });
    await submit(referenceRequest, prompt, { references });
    assert.equal(pending.length, 2, 'selection evidence must not affect request idempotency');
    const nextJob = pending.at(-1)!;
    const pendingReference = await readJob(nextJob);
    assert.deepEqual(pendingReference.inputPayload.selectedReferenceVersions, [version.id]);
    assert.equal(pendingReference.remoteId, null);
    library.failNextPut = new Error('Simulated storage interruption');
    await assert.rejects(generate(nextJob));
    assert.equal((await versions(nextJob)).length, 0);
    const failed = await readJob(nextJob);
    assert.ok(failed.executionObservedAt);
    assert.ok(failed.remoteId);
    const retry = await app.request('/motion-api/phase1/call', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'openmotion_assets_use', arguments: { action: 'retry_save', jobId: nextJob, requestId: randomUUID() } }),
    });
    assert.ok(retry.ok, await retry.text());
    await processMediaGenerateJob(worker, 'retry_save_generation', { jobId: nextJob, workspaceId });

    assert.deepEqual((await readJob(nextJob)).executionObservedAt, failed.executionObservedAt);
    assert.equal((await versions(nextJob)).length, 1);
    assert.deepEqual((await readJob(nextJob)).inputPayload.selectedReferenceVersions, [version.id]);

    for (const modality of ['audio', 'video']) {
      await submit(randomUUID(), prompt, { modality, model: `opendesign:mock-${modality}-1` });
      const id = pending.at(-1)!;
      await generate(id);
      assert.ok((await readJob(id)).executionObservedAt);
      assert.equal((await versions(id)).length, 1);
    }
    await submit(randomUUID(), '[mock:fail=insufficient_balance]', { references, selectedReferenceVersions: [version.id] });
    const denied = pending.at(-1)!;
    await assert.rejects(generate(denied));
    const rejected = await readJob(denied);
    assert.ok(rejected.startedAt);
    assert.equal(rejected.remoteId, null);
    assert.equal(rejected.executionObservedAt, null);

    await submit(randomUUID(), '[mock:fail=upstream_error]', { references });
    const failedExecution = pending.at(-1)!;
    await assert.rejects(generate(failedExecution));
    const failedJob = await readJob(failedExecution);
    assert.equal(failedJob.state, 'failed');
    assert.equal(failedJob.inputPayload.selectedReferenceVersions, undefined, 'implicit references have no receipt');
    assert.ok(failedJob.executionObservedAt);
    assert.equal((await versions(failedExecution)).length, 0);

    await submit(randomUUID(), prompt);
    const cancelled = pending.at(-1)!;
    await services.mediaJobs.cancelJob(auth, cancelled);
    assert.equal((await readJob(cancelled)).executionObservedAt, null);

    await submit(randomUUID(), prompt, { references, selectedReferenceVersions: [version.id] });
    const instant = pending.at(-1)!;
    await processMediaGenerateJob({ ...worker, gateway: new MockModelGateway() }, 'generate_media', { jobId: instant, workspaceId });
    assert.equal((await readJob(instant)).executionObservedAt, null);
    assert.equal((await versions(instant)).length, 1);

    await submit(randomUUID(), prompt);
    const queued = pending.at(-1)!;
    const pendingGateway = new MockModelGateway();
    const poll = pendingGateway.pollTask.bind(pendingGateway);
    let polls = 0;
    pendingGateway.pollTask = async (ctx, input) => ++polls === 1
      ? { status: 'pending', remoteTaskId: input.remoteTaskId } : poll(ctx, input);
    await processMediaGenerateJob({ ...worker, gateway: pendingGateway }, 'generate_media', { jobId: queued, workspaceId });
    assert.equal(polls, 2);
    assert.equal((await readJob(queued)).executionObservedAt, null);

    // A standalone Pilot output has no asset version until the independent Shelf index commits.
    // Compare the retained card to the row actually written, including Unicode and escaped path characters.
    const bytes = await sharp({ create: { width: 13, height: 17, channels: 3, background: '#8422af' } }).png().toBuffer();
    const location = library.seed('outputs', '作品/"poster".png', bytes, 'image/png');
    const { projectId, path, revision, size } = location;
    const card = { id: 'pilot-asset:chat:poster', url: '/file?v=rev-' + revision };
    const delivery = savedPilotDeliveryKinds({
      candidates: new Map(), priorUrls: new Set(), committed: { [projectId]: revision },
      media: new Map([['job', { kind: 'image', role: 'deliverable', card, file: { path, bytes: size } }]]),
      savedArtifacts: [{ ...card, title: 'Poster', kind: 'asset-image', filePath: path, sizeBytes: size, createdAt: 1, updatedAt: 1 }],
    }, projectId, false);
    const ref = delivery.projects?.[0];
    assert.ok(ref && 'shelfLocationHash' in ref);
    assert.ok(!JSON.stringify(ref).includes('poster'));
    const matches = async (scope: string) => (await handle.pool.query(
      `SELECT min(id::text) AS version FROM asset_versions
         WHERE workspace_id = $1 AND source = 'generated' AND job_id IS NULL AND size_bytes = $2
           AND encode(sha256(convert_to(array_to_json(ARRAY[shelf_project_id, shelf_revision, shelf_path])::text,'UTF8')),'hex') = $3
         HAVING count(*) = 1`, [scope, size, ref.shelfLocationHash])).rows;
    assert.deepEqual(await matches(workspaceId), []);
    const stat = { path, size, etag: location.etag! };
    const ingest = { ...worker, shelf: {
      stat: async () => stat, list: async () => assert.fail('unexpected list'), getLockState: async () => assert.fail('unexpected lock'),
    } };
    const indexed = await handleShelfIndexJob(ingest, { ...stat, workspaceId, projectId, revision, source: 'generated' });
    assert.equal(indexed.status, 'indexed');
    assert.deepEqual(await matches(workspaceId), [{ version: indexed.versionId }]);
    assert.deepEqual(await matches(randomUUID()), []);
    await db.execute(sql`INSERT INTO asset_versions
      (workspace_id, asset_id, source, filename, sha256, size_bytes, mime_type, shelf_project_id, shelf_revision, shelf_path, shelf_etag)
      SELECT workspace_id, asset_id, source, filename, sha256, size_bytes, mime_type, shelf_project_id, shelf_revision, shelf_path, shelf_etag
      FROM asset_versions WHERE id = ${indexed.versionId}`);
    assert.deepEqual(await matches(workspaceId), [], 'multiple versions of the same location are ambiguous');

    // Recompute from committed rows. A strict linear funnel would lose two valid results.
    const { rows: [counts] } = await handle.pool.query(`
      WITH direct AS (
        SELECT j.id, j.state, j.execution_observed_at IS NOT NULL AS ran,
          j.state = 'completed' AND EXISTS (
            SELECT 1 FROM asset_versions v
            WHERE v.workspace_id = j.workspace_id AND v.job_id = j.id AND v.source = 'generated'
              AND v.size_bytes > 0 AND v.shelf_path IS NOT NULL AND v.shelf_revision IS NOT NULL
          ) AS delivered
        FROM jobs j
        WHERE j.workspace_id = $1 AND j.kind = 'media_generate' AND j.input_payload->>'caller' = 'user'
          AND j.request_id = j.input_payload->>'traceId'
      )
      SELECT count(*)::int AS jobs, count(*) FILTER (WHERE ran)::int AS running,
        count(*) FILTER (WHERE delivered)::int AS delivered,
        count(*) FILTER (WHERE delivered AND NOT ran)::int AS missing_start,
        count(*) FILTER (WHERE state = 'failed')::int AS failed,
        count(*) FILTER (WHERE state = 'cancelled')::int AS cancelled
      FROM direct`, [workspaceId]);
    assert.deepEqual(counts, { jobs: 9, running: 5, delivered: 6, missing_start: 2, failed: 2, cancelled: 1 });

    await cloudTracking.flush();
    assert.equal(rows.length, 10, 'nine generation jobs plus the same job retried at save');
    assert.deepEqual(new Set(rows.map(row => row.generation_id)), new Set(pending));
    assert.deepEqual(rows.filter(r => r.generation_id === jobId).map(r => [r.event_name, r.trace_id, r.outcome]),
      [['generation_finished', request, 'success']]);
    assert.deepEqual(rows.filter(r => r.generation_id === nextJob).map(r => [r.attempt_no, r.outcome]), [[1, 'failure'], [2, 'success']]);
    assert.ok(rows.every(r => r.event_name === 'generation_finished' && r.test_run_id === testRun && !('execution_observed_at' in r)));
    assert.ok(!JSON.stringify(rows).includes(prompt));
    assert.doesNotMatch(JSON.stringify(rows), /selectedReferenceVersions/);
  });
