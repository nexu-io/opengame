// Run with Node 26, an isolated TEST_GENERATION_REDIS_URL and optional PILOT_ROOT
// (AMR services/pilot with its dev dependencies installed).
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import { deterministicV2EventId } from '../../../tracking/v2/contract.ts';
import { runtimeEnv } from '../../../shared/runtime-env.ts';
import { newGenerationEvents } from './generation-observations.ts';
import { extractPilotMediaGenerationEvents } from './media-tracking.ts';
import { createCloudTracking } from '../../../src/cloud-tracking.ts';
import { generationAttempts, generationAttemptsLost, generationAttemptGaps } from '../../../src/observability/metrics.ts';
import { createApiApp } from '../../../src/entrypoints/api.ts';
import { parseConfig } from '../../../src/infra/config.ts';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../../src/auth/index.ts';
import { MockModelGateway } from '../../../src/services/mock-model-adapter.ts';
import { processMediaGenerateJob } from '../../../src/workers/media-generate.ts';
import { jobs } from '../../../src/db/schema/jobs.ts';

const url = runtimeEnv.source.TEST_GENERATION_REDIS_URL;
const actor = { accountId: 'test-account', workspaceType: 'personal', externalWorkspaceId: 'test-ws' };
const props = {
  generation_id: randomUUID(), attempt_no: 1, outcome: 'success', modality: 'image',
  model_id: 'test', model_provider: 'test', billing_route: 'platform', caller: 'user', duration_ms: 42,
};
const total = async (counter, key) => (await counter.get()).values
  .filter(row => !key || Object.values(row.labels).includes(key))
  .reduce((n, row) => n + row.value, 0);
const trackingEnv = {
  APP_TRACKING_ENABLED: '1', APP_TRACKING_ENV: 'test',
  APP_TRACKING_TEST_RUN_ID: '44444444-4444-4444-8444-444444444444',
  APP_POSTHOG_TOKEN: 'phc_test_v2_token', APP_POSTHOG_HOST: 'https://us.i.posthog.com',
};
function capture(events) {
  return async (_, init) => {
    events.push(...JSON.parse(init.body).batch);
    return Response.json({ status: 1 });
  };
}
function dispatchPilotGenerationEvents(hooks, actor, batch, keys) {
  for (const event of newGenerationEvents(hooks, actor, batch, keys)) hooks.onGenerationFinished(actor, event);
}
function pilot(job, callId) {
  return extractPilotMediaGenerationEvents({
    chatId: 'test-chat', tool: 'opendesign_job_read', callId,
    boundProjects: [], activeArtifacts: [], ok: true, durationMs: 10, output: { job },
  });
}

test('invalid sources retain legacy fields and cannot create a counted attempt', async () => {
  const job = { id: 'test', modality: 'image', state: 'completed' };
  assert.deepEqual(pilot({ ...job, state: 'running' }, 'running'), []);
  assert.equal(pilot({ ...job, id: '' }, 'missing')[0].generationGap, 'missing_id');
  for (const attemptNo of [null, 0, -1, 1.2, '1', Number.MAX_SAFE_INTEGER + 1]) {
    const [event] = pilot({ ...job, attemptNo }, 'read');
    assert.equal(event.attemptNo, 1);
    assert.equal(event.generationGap, 'invalid_attempt');
  }
  const batch = extractPilotMediaGenerationEvents({
    chatId: 'chat', callId: 'poll', tool: 'opendesign_job_read', ok: true, durationMs: 1,
    boundProjects: [], activeArtifacts: [], output: { jobs: [{ ...job, attemptNo: -1 }, job] },
  });
  assert.equal(batch.length, 1);
  assert.equal(batch[0].generationGap, undefined);
  const monitor = createCloudTracking('1', {});
  const before = await total(generationAttemptGaps);
  for (const changes of [{ generation_id: ' ' }, { attempt_no: NaN }, { outcome: 'private text' }, {}]) {
    assert.equal(monitor.trackGenerationFinished(actor, { ...props, ...changes }), false);
  }
  await monitor.shutdown();
  assert.equal(await total(generationAttemptGaps) - before, 4);
  assert.deepEqual((await generationAttemptGaps.get()).values.map(row => row.labels.reason).sort(),
    ['invalid_attempt', 'invalid_outcome', 'missing_id', 'storage']);
});

test('Redis failure leaves lost and late analytics events intact', async () => {
  const events = [];
  const monitor = createCloudTracking('1', { ...trackingEnv, REDIS_URL: 'redis://127.0.0.1:1' },
    { posthogFetch: capture(events) });
  const before = await total(generationAttemptGaps, 'storage');
  for (const outcome of ['lost', 'success']) {
    assert.equal(monitor.trackGenerationFinished(actor, { ...props, outcome }), true);
  }
  await monitor.shutdown();
  assert.equal(await total(generationAttemptGaps, 'storage') - before, 2);
  assert.deepEqual(events.map(event => event.properties.outcome), ['lost', 'success']);
  assert.notEqual(events[0].uuid, events[1].uuid);
});

test('two processes atomically claim the same terminal, lost never overwrites it, duplicate extends TTL',
  { skip: !url }, async t => {
    const redis = new Redis(url);
    t.after(() => redis.disconnect());
    const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { runtimeEnv } from './shared/runtime-env.ts';
      import {createCloudTracking} from './src/cloud-tracking.ts';
      import {generationAttempts} from './src/observability/metrics.ts';
      const handle = createCloudTracking('1', { REDIS_URL: runtimeEnv.source.TEST_GENERATION_REDIS_URL });
      for (let i = 0; i < 16; i++) handle.trackGenerationFinished({}, ${JSON.stringify(props)});
      await handle.shutdown();
      console.log((await generationAttempts.get()).values[0]?.value ?? 0);
    `]);
    const results = await Promise.all([run(), run()]);
    assert.deepEqual(results.map(r => Number(r.stdout)).sort(), [0, 1]);
    const key = 'om:metrics:generation:v1:' +
      createHash('sha256').update(JSON.stringify([props.generation_id, 1])).digest('hex');
    assert.equal(await redis.get(key), 'done');
    await redis.expire(key, 60);
    const before = await total(generationAttempts);
    const lost = await total(generationAttemptsLost);
    const handle = createCloudTracking('1', { REDIS_URL: url });
    for (const [attempt_no, outcome] of [[1, 'lost'], [1, 'success'], [2, 'lost'], [2, 'lost'],
      [2, 'success'], [2, 'failure'], [2, 'lost']]) {
      handle.trackGenerationFinished(actor, { ...props, attempt_no, outcome });
    }
    await handle.shutdown();
    assert.equal(await redis.get(key), 'done');
    const ttl = await redis.ttl(key);
    assert.ok(ttl > 31 * 86400 - 5 && ttl <= 31 * 86400);
    assert.equal(await total(generationAttempts) - before, 1);
    assert.equal(await total(generationAttemptsLost) - lost, 1);
    t.diagnostic(`two processes, 32 observations -> 1 completed; refreshed TTL ${ttl}s; next attempt lost -> success +1`);
  });

// Execute the actual AMR wire serializer with a synthetic stored job. No provider credentials.
function pilotOutput(state) {
  const root = runtimeEnv.source.PILOT_ROOT;
  const request = randomUUID();
  if (!root) return { id: request, state, modality: 'image' };
  const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { deriveJobId, toPublicJobSummary } from './src/media/job-store.ts';
    const requestId = '${request}';
    console.log(JSON.stringify(toPublicJobSummary({
      id: deriveJobId('test', requestId), requestId, remoteTaskId: 'remote',
      state: '${state}', modality: 'image', kind: 'image', model: 'test', phase: 'finished',
      title: 'test', prompt: 'fixture', targetFilename: 'test.jpg', createdAt: 1, updatedAt: 2,
    })));
  `], { cwd: root, encoding: 'utf8' });
  return JSON.parse(output);
}

// Keep the request, idempotency, worker claim, provider outcome and event paths
// real. Only the database, queue, provider, file storage and event bus are local doubles.
function setup(outcome, events, redisUrl) {
  const queued = [];
  let row;
  const db = {
    select: () => ({ from: table => ({ where: () => ({
      limit: async () => row ? [row] : [],
      for: () => ({ limit: async () => table === jobs ? [row] : [] }),
    }) }) }),
    insert: table => ({ values: data => {
      if (table === jobs) row = { ...data, createdAt: new Date(), updatedAt: new Date() };
      return { returning: async () => [row] };
    } }),
    update: table => ({ set: data => ({ where: () => {
      const skipped = data.stage === 'claiming' && row.state !== 'queued';
      if (table === jobs && !skipped) Object.assign(row, data);
      return { returning: async () => skipped ? [] : [row] };
    } }) }),
    transaction: fn => fn(db),
  };
  const eventBus = { publish: async () => {}, subscribe: async () => async () => {} };
  const app = createApiApp({
    config: parseConfig({
      NODE_ENV: 'test', WORKER_ROLE: 'api', AUTH_MODE: 'dev', SESSION_SECRET: '0'.repeat(32),
      MODEL_GATEWAY_MODE: 'mock', DATABASE_URL: 'postgres://localhost/test', REDIS_URL: redisUrl,
    }),
    db, storage: {}, eventBus, queues: { enqueueMediaGenerate: async (...args) => queued.push(args) },
    authStore: new InMemoryAuthStore(), authCache: new InMemoryAuthCache(), gateway: new MockModelGateway(),
    trackingEnv: { ...trackingEnv, REDIS_URL: redisUrl }, trackingOptions: { posthogFetch: capture(events) },
    disableWelcomeBootstrap: true,
  });
  const workerTracking = createCloudTracking('1', { ...trackingEnv, REDIS_URL: redisUrl },
    { serviceEntrypoint: 'worker-media', posthogFetch: capture(events) });
  const worker = {
    db, eventBus, cloudTracking: workerTracking, workerId: 'worker', logger: { info() {} },
    gateway: {
      submitTask: async ctx => {
        assert.equal(ctx.idempotencyKey, row.id);
        return { remoteTaskId: 'remote' };
      },
      pollTask: async () => outcome === 'success'
        ? { status: 'succeeded', outputs: [{ inlineBytes: Buffer.from('fixture') }] }
        : { status: 'failed', errorCode: 'provider_error', errorMessage: 'fixture' },
    },
    library: { put: async () => ({ projectId: randomUUID(), path: 'test.jpg', revision: 1 }) },
    probeMedia: async () => ({ modality: 'image', mimeType: 'image/jpeg', extension: 'jpg' }),
    generateThumbnailBuffer: async () => null,
  };
  return { app, worker, queued, row: () => row };
}

for (const outcome of ['success', 'failure']) {
  test(`Pilot -> gateway and standalone API -> worker contribute exactly two ${outcome} attempts`,
    { skip: !url }, async t => {
      const events = [];
      const { app, worker, queued, row } = setup(outcome, events, url);
      t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
      const before = await total(generationAttempts, outcome);
      const gap = await total(generationAttemptGaps);
      const job = pilotOutput(outcome === 'success' ? 'completed' : 'failed');
      assert.equal(job.attemptNo, undefined);
      for (const call of ['poll', 'repeat']) {
        const [event] = pilot(job, call);
        assert.equal(event.generationId, 'pilot:job:' + job.id);
        assert.equal(event.attemptNo, 1);
        app.cloudTrackingHooks.onGenerationFinished(actor, event);
      }
      for (const changes of [{ id: '', requestId: '' }, { attemptNo: 0 }]) {
        app.cloudTrackingHooks.onGenerationFinished(actor, pilot({ ...job, ...changes }, 'bad')[0]);
      }
      const auth = { ...actor, workspaceId: randomUUID(), userId: randomUUID(), appUserId: actor.accountId,
        role: 'editor', scopes: ['media:generate'], authMode: 'oidc', authMethod: 'oauth_bearer', entry: 'mcp' };
      const input = { requestId: randomUUID(), modality: 'image', model: 'opendesign:flux-pro', prompt: 'fixture' };
      const first = await app.services.mediaJobs.submitGeneration(auth, input);
      const replay = await app.services.mediaJobs.submitGeneration(auth, input);
      assert.equal(first.replayed, false);
      assert.equal(replay.replayed, true);
      assert.equal(queued.length, 1);
      assert.equal(queued[0][1].jobId, first.job.id);
      assert.equal(row().inputPayload.attemptNo, 1);
      const run = () => processMediaGenerateJob(worker, ...queued[0]);
      if (outcome === 'success') assert.equal((await run()).state, 'completed');
      else await assert.rejects(run, /REMOTE_TASK_FAILED/);
      assert.equal((await run()).skipped, true);
      // A second layer observes exactly the same worker outcome.
      app.cloudTracking.trackGenerationFinished(actor, { ...props, generation_id: first.job.id, outcome });
      await Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]);
      assert.equal(await total(generationAttempts, outcome) - before, 2);
      assert.equal(await total(generationAttemptGaps) - gap, 2);
      const finished = events.filter(e => e.event === 'generation_finished').map(e => e.properties);
      for (const id of ['pilot:job:' + job.id, first.job.id]) {
        assert.ok(finished.some(e => e.generation_id === id && e.attempt_no === 1 && e.outcome === outcome));
      }
      t.diagnostic(`${runtimeEnv.source.PILOT_ROOT ? 'AMR serializer' : 'fixture'} -> pilot:job:<id>/1 x2, invalid x2, API -> queued <jobId>/1 -> worker x1 + API duplicate, replay skipped; ${outcome} +2, gaps +2`);
    });
}

test('entitlement, balance and user limits are commercial, cancellation is separate', { skip: !url }, async () => {
  const handle = createCloudTracking('1', { REDIS_URL: url });
  const before = await Promise.all(['commercial', 'technical', 'cancelled'].map(key => total(generationAttempts, key)));
  for (const [failure_code, failure_category] of [
    ['entitlement_required', 'user'], ['insufficient_balance', 'user'], ['rate_limited', 'user'], ['rate_limited', 'upstream'], ['invalid_input', 'user'],
  ]) {
    handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID(), outcome: 'failure',
      failure_code, failure_category });
  }
  handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID(), outcome: 'cancelled' });
  await handle.shutdown();
  const after = await Promise.all(['commercial', 'technical', 'cancelled'].map(key => total(generationAttempts, key)));
  assert.deepEqual(after.map((n, i) => n - before[i]), [3, 2, 1]);
  for (const row of (await generationAttempts.get()).values) {
    assert.deepEqual(Object.keys(row.labels).sort(), ['failure_class', 'outcome']);
  }
});

test('counter and diagnostic exceptions are isolated from analytics', { skip: !url }, async t => {
  const events = [];
  const handle = createCloudTracking('1', { ...trackingEnv, REDIS_URL: url }, { posthogFetch: capture(events) });
  const fail = () => { throw new Error('counter unavailable'); };
  t.mock.method(generationAttempts, 'inc', fail);
  t.mock.method(generationAttemptGaps, 'inc', fail);
  assert.equal(handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID() }), true);
  await handle.shutdown();
  assert.equal(events.length, 1);
  assert.equal(generationAttemptGaps.inc.mock.calls.length, 1);
});

test('worker retains legacy fallback analytics but cannot synthesize a counted retry', { skip: !url }, async t => {
  const events = [];
  const { app, worker, queued, row } = setup('success', events, url);
  t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
  const before = await total(generationAttempts);
  const gaps = await total(generationAttemptGaps, 'invalid_attempt');
  const auth = { ...actor, workspaceId: randomUUID(), userId: randomUUID(), appUserId: actor.accountId,
    role: 'editor', scopes: ['media:generate'], authMode: 'oidc', authMethod: 'oauth_bearer', entry: 'mcp' };
  await app.services.mediaJobs.submitGeneration(auth,
    { requestId: randomUUID(), modality: 'image', model: 'opendesign:flux-pro', prompt: 'fixture' });
  row().inputPayload.attemptNo = 0;
  assert.equal((await processMediaGenerateJob(worker, ...queued[0])).state, 'completed');
  await worker.cloudTracking.shutdown();
  assert.equal(await total(generationAttempts), before);
  assert.equal(await total(generationAttemptGaps, 'invalid_attempt') - gaps, 1);
  assert.equal(events.find(e => e.event === 'generation_finished').properties.attempt_no, 1);
});

test('Pilot request and call fallbacks keep legacy tracking without claiming real attempts',
  { skip: !url }, async t => {
    const events = [];
    const { app, worker } = setup('failure', events, url);
    t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
    const before = await total(generationAttempts);
    const gaps = await total(generationAttemptGaps, 'missing_id');
    const requestId = randomUUID();
    const failed = { state: 'failed', kind: 'image', errorCode: 'invalid_request' };
    const emit = (chatId, callId, args, output, key, gap) => {
      const batch = extractPilotMediaGenerationEvents({
        tool: 'opendesign_capability_run', chatId, callId, args: { kind: 'image', ...args },
        output, ok: false, durationMs: 10, boundProjects: [], activeArtifacts: [],
      });
      assert.equal(batch.length, 1);
      assert.equal(batch[0].generationId, 'pilot:job:' + key);
      assert.equal(batch[0].generationGap, gap);
      app.cloudTrackingHooks.onGenerationFinished(actor, batch[0]);
    };
    const immediate = { errorCode: 'invalid_request' };
    emit('chat-a', 'first', { requestId }, immediate, requestId, 'missing_id');
    emit('chat-b', 'second', { requestId }, immediate, requestId, 'missing_id');
    emit('chat-a', 'fallback', {}, immediate, 'fallback', 'missing_id');
    emit('chat-a', 'retry', {}, immediate, 'retry', 'missing_id');
    emit('chat-a', 'poll', {}, { job: { ...failed, requestId } }, requestId, 'missing_id');
    emit('chat-a', 'repeat', { requestId }, { job: failed }, requestId, 'missing_id');
    assert.equal(await total(generationAttemptGaps, 'missing_id') - gaps, 6);
    assert.equal(await total(generationAttempts), before);

    // A real job may collide with a legacy fallback, even after the event was sent.
    emit('chat-a', 'real', {}, { ...immediate, jobId: requestId }, requestId);
    emit('chat-a', 'again', {}, { job: { ...failed, id: requestId } }, requestId);
    const other = randomUUID();
    emit('chat-b', 'other', { requestId }, { ...immediate, id: other }, other);
    await app.cloudTracking.shutdown();
    assert.equal(await total(generationAttempts) - before, 2);
    const sent = events.filter(e => e.event === 'generation_finished').map(e => e.properties);
    assert.equal(sent.length, 4);
    for (const key of [requestId, 'fallback', 'retry', other]) {
      const id = 'pilot:job:' + key;
      const event = sent.find(e => e.generation_id === id);
      assert.equal(event.event_id, deterministicV2EventId('generation_finished', id, 1));
      assert.equal(event.attempt_no, 1);
      assert.equal(event.outcome, 'failure');
      assert.equal(event.failure_code, 'invalid_input');
      assert.equal(event.duration_ms, 10);
      assert.ok(!('generationGap' in event || 'generation_gap' in event));
    }
  });

test('Pilot poll with only requestId reports missing identity, including a colliding valid job', () => {
  const job = { state: 'completed', kind: 'image', requestId: 'shared' };
  const [fallback] = pilot(job, 'poll');
  assert.equal(fallback.generationId, 'pilot:job:shared');
  assert.equal(fallback.generationGap, 'missing_id');
  const batch = extractPilotMediaGenerationEvents({
    tool: 'opendesign_job_read', callId: 'next', chatId: 'chat',
    output: { jobs: [job, { ...job, jobId: 'shared' }] },
    ok: true, durationMs: 10, boundProjects: [], activeArtifacts: [],
  });
  assert.equal(batch.length, 1);
  assert.equal(batch[0].generationId, fallback.generationId);
  assert.equal(batch[0].generationGap, undefined);
});

function capability(output) {
  const [event] = extractPilotMediaGenerationEvents({
    tool: 'opendesign_capability_run', chatId: 'chat', callId: 'submit', args: { kind: 'image' },
    output, ok: false, durationMs: 10, boundProjects: [], activeArtifacts: [],
  });
  return event;
}

for (const reverse of [false, true]) {
  test(`Pilot collisions retain first analytics result and observe trusted outcome (reverse=${reverse})`,
    { skip: !url }, async t => {
      const events = [];
      const { app, worker } = setup('success', events, url);
      t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
      const before = await total(generationAttempts);
      const successes = await total(generationAttempts, 'success');
      const gaps = await total(generationAttemptGaps, 'missing_id');
      const id = randomUUID();
      const rows = [
        { requestId: id, kind: 'image', state: 'failed', errorCode: 'invalid_request' },
        { id, kind: 'image', state: 'completed' },
      ];
      if (reverse) rows.reverse();
      const event = capability({ jobs: rows });
      assert.equal(event.outcome, reverse ? 'success' : 'failure');
      app.cloudTrackingHooks.onGenerationFinished(actor, event);
      await app.cloudTracking.shutdown();
      assert.equal(await total(generationAttemptGaps, 'missing_id') - gaps, 1);
      assert.equal(await total(generationAttempts) - before, 1);
      assert.equal(await total(generationAttempts, 'success') - successes, 1);
      const sent = events.filter(e => e.event === 'generation_finished').map(e => e.properties);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].outcome, event.outcome);
      assert.equal(sent[0].failure_code, reverse ? undefined : 'invalid_input');
      assert.ok(!('generationObservations' in sent[0]));
    });
}

for (const attemptNo of [null, 0, -1, 1.2, '1', Number.MAX_SAFE_INTEGER + 1, 2]) {
  test(`Pilot immediate failure uses explicit attempt ${attemptNo} only for monitoring`,
    { skip: !url }, async t => {
      const events = [];
      const { app, worker } = setup('failure', events, url);
      t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
      const before = await total(generationAttempts);
      const gaps = await total(generationAttemptGaps, 'invalid_attempt');
      const id = randomUUID();
      const event = capability({ jobId: id, attemptNo, errorCode: 'invalid_request' });
      assert.equal(event.attemptNo, 1);
      assert.equal(event.generationGap, attemptNo === 2 ? undefined : 'invalid_attempt');
      const failures = await total(generationAttempts, 'failure');
      app.cloudTrackingHooks.onGenerationFinished(actor, event);
      app.cloudTrackingHooks.onGenerationFinished(actor,
        pilot({ id, attemptNo: attemptNo === 2 ? 2 : 1, kind: 'image', state: 'completed' }, 'later')[0]);
      await app.cloudTracking.shutdown();
      assert.equal(await total(generationAttemptGaps, 'invalid_attempt') - gaps, attemptNo === 2 ? 0 : 1);
      assert.equal(await total(generationAttempts, 'failure') - failures, attemptNo === 2 ? 1 : 0);
      assert.equal(await total(generationAttempts) - before, 1);
      assert.deepEqual(events.filter(e => e.event === 'generation_finished')
        .map(e => e.properties.attempt_no).sort(), attemptNo === 2 ? [1, 2] : [1]);
    });
}

test('Pilot dispatch preserves per-turn analytics keys across fallback and trusted replays',
  { skip: !url }, async t => {
    const events = [];
    const { app, worker } = setup('success', events, url);
    t.after(() => Promise.all([app.cloudTracking.shutdown(), worker.cloudTracking.shutdown()]));
    const before = await total(generationAttempts);
    const successes = await total(generationAttempts, 'success');
    const gaps = await total(generationAttemptGaps, 'missing_id');
    const sent = t.mock.method(app.cloudTrackingHooks, 'onGenerationFinished');
    for (const reverse of [false, true]) {
      const id = randomUUID();
      const keys = new Set();
      const rows = [
        pilot({ requestId: id, kind: 'image', state: 'failed' }, 'fallback'),
        pilot({ id, kind: 'image', state: 'completed' }, 'trusted'),
      ];
      if (reverse) rows.reverse();
      for (const batch of rows) dispatchPilotGenerationEvents(app.cloudTrackingHooks, actor, batch, keys);
      assert.deepEqual([...keys], ['pilot:job:' + id + ':1']);
    }
    await app.cloudTracking.shutdown();
    assert.deepEqual(sent.mock.calls.map(c => c.arguments[1].outcome), ['failure', 'success']);
    assert.equal(await total(generationAttemptGaps, 'missing_id') - gaps, 2);
    assert.equal(await total(generationAttempts) - before, 2);
    assert.equal(await total(generationAttempts, 'success') - successes, 2);
    assert.equal(events.filter(e => e.event === 'generation_finished').length, 2);
  });

test('a throwing replay observer does not block the next analytics event', () => {
  const one = capability({ jobId: 'one' });
  const two = capability({ jobId: 'two' });
  const sent = [];
  dispatchPilotGenerationEvents({
    onGenerationReplay() { throw new Error('monitor unavailable'); },
    onGenerationFinished(_, event) { sent.push(event.generationId); },
  }, actor, [one, one, two], new Set());
  assert.deepEqual(sent, ['pilot:job:one', 'pilot:job:two']);
});

test('a healthy Redis counts all 500 synchronous observations on shutdown', { skip: !url }, async () => {
  const handle = createCloudTracking('1', { REDIS_URL: url });
  const before = await total(generationAttempts, 'success');
  const gaps = await total(generationAttemptGaps);
  for (let i = 0; i < 500; i++) {
    handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID() });
  }
  await handle.shutdown();
  assert.equal(await total(generationAttempts, 'success') - before, 500);
  assert.equal(await total(generationAttemptGaps), gaps);
});

test('stalled writes bound concurrency and backlog, preserve analytics and time out once',
  { skip: !url, timeout: 5000 }, async t => {
    const blocked = Promise.withResolvers();
    const writes = t.mock.method(Redis.prototype, 'eval', () => blocked.promise);
    const events = [];
    const handle = createCloudTracking('1', { ...trackingEnv, REDIS_URL: url }, { posthogFetch: capture(events) });
    const before = await total(generationAttempts);
    const storage = await total(generationAttemptGaps, 'storage');
    const overflow = await total(generationAttemptGaps, 'overflow');
    assert.equal(handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID() }), true);
    for (let i = 0; i < 1041; i++) {
      handle.trackGenerationFinished(actor, { ...props, generation_id: randomUUID() }, { monitorOnly: true });
    }
    assert.equal(writes.mock.calls.length, 16);
    assert.equal(await total(generationAttemptGaps, 'overflow') - overflow, 2);
    assert.equal(await total(generationAttemptGaps, 'storage'), storage);
    await handle.shutdown({ timeoutMs: 100 });
    assert.equal(events.length, 1);
    assert.equal(await total(generationAttemptGaps, 'storage') - storage, 1040);
    blocked.resolve(1);
    await new Promise(resolve => setImmediate(resolve));
    await handle.shutdown();
    assert.equal(writes.mock.calls.length, 16);
    assert.equal(await total(generationAttempts), before);
    assert.equal(await total(generationAttemptGaps, 'storage') - storage, 1040);
  });
