// `POST /motion-api/diagnostics/events` in the cloud (OPEND-6849): a browser batch is no longer dropped. It is
// logged once as a structured warning naming who sent it and the request's trace, crash kinds are counted, and an
// oversized or malformed batch is rejected with 400. Message and stack text never reach the log.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/index.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import { createApiApp, type ApiEventBusPort, type ApiQueuesPort } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { createCloudNodeLens, lensLogContextProvider } from '../../src/infra/node-lens.ts';
import { metricsRegistry, resetMetricsForTests } from '../../src/observability/metrics.ts';
import { redactedId } from '../../src/observability/safe-fields.ts';
import {
  DIAGNOSTIC_EVENTS_MAX_BATCH,
  diagnosticKindLabel,
  parseDiagnosticEvents,
} from '../../src/observability/diagnostics.ts';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const TRACEPARENT = `00-${TRACE_ID}-00f067aa0ba902b7-01`;
const REQUEST_ID = 'req_diagnostics_6849';
const PROMPT = 'PRIVATE-PROMPT-6849 make a secret boss level';
const TOKEN = `amr-grant-${'q'.repeat(43)}`;

async function crashCount(kind: string): Promise<number> {
  const family = (await metricsRegistry.getMetricsAsJSON()).find(entry => entry.name === 'opengame_browser_crash_events_total');
  return Number(family?.values.find(entry => entry.labels.kind === kind)?.value ?? 0);
}

describe('cloud browser diagnostics intake (OPEND-6849)', () => {
  const dirs: string[] = [];
  after(async () => { await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))); });
  beforeEach(() => resetMetricsForTests());

  async function api() {
    const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'og-6849b-diagnostics-'));
    dirs.push(runtimeRoot);
    const config = parseConfig({
      NODE_ENV: 'test',
      WORKER_ROLE: 'api',
      APP_PRODUCT: 'opengame',
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'openmotion',
    });
    const lens = createCloudNodeLens({ role: 'api', config, version: 'test' });
    const lines: Array<Record<string, any>> = [];
    const logger = createLogger({
      level: 'debug',
      contextProvider: lensLogContextProvider(lens),
      sink: (_level, line) => { lines.push(JSON.parse(line)); },
    });
    const { app } = createApiApp({
      config,
      db: {} as unknown as Database,
      storage: {} as unknown as StoragePort,
      queues: {} as unknown as ApiQueuesPort,
      eventBus: { publish: async () => 0, subscribe: async () => async () => {}, checkHealth: async () => true } as unknown as ApiEventBusPort,
      authStore: new InMemoryAuthStore(),
      authCache: new InMemoryAuthCache(),
      runtimeRoot,
      disableWelcomeBootstrap: true,
      lens,
      logger,
    });
    const post = (body: string, headers: Record<string, string> = {}) => app.request('http://127.0.0.1:4173/motion-api/diagnostics/events', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', traceparent: TRACEPARENT, 'x-request-id': REQUEST_ID, ...headers },
    });
    const diagnostics = () => lines.filter(line => line.msg === 'Browser diagnostic events');
    return { app, config, post, lines, diagnostics };
  }

  it('accepts a batch with 202, logs it once with who and which trace sent it, and counts crashes', async () => {
    const { post, config, diagnostics, lines } = await api();
    const batch = {
      errors: [
        { time: '2026-12-10T11:00:00.000Z', kind: 'react_crash', message: `Render failed while showing ${PROMPT}`, stack: `at Composer (${TOKEN})` },
        { time: '2026-12-10T11:00:01.000Z', kind: 'request_failed', message: `POST /cloud-api/super-agent failed: Bearer ${TOKEN}`, stack: '' },
        { time: 'not a time', kind: 'activity_request', message: 'GET /motion-api/whatever 200', stack: '' },
        { kind: '<script>custom kind</script>', message: PROMPT },
      ],
    };
    const response = await post(JSON.stringify(batch));
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true, accepted: 4 });

    const logged = diagnostics();
    assert.equal(logged.length, 1, 'one structured warning per batch');
    const [entry] = logged;
    assert.equal(entry.level, 'warn');
    assert.equal(entry.event, 'browser_diagnostic_events');
    assert.equal(entry.userId, config.DEV_USER_ID);
    assert.equal(entry.workspaceId, config.DEV_WORKSPACE_ID);
    assert.equal(entry.trace_id, TRACE_ID, 'the browser trace is carried into the log');
    assert.equal(entry.request_id, REQUEST_ID);
    assert.equal(entry.eventCount, 4);
    assert.equal(entry.crashCount, 1);
    assert.deepEqual(entry.kinds, { react_crash: 1, request_failed: 1, activity: 1, other: 1 });
    assert.deepEqual(entry.events.map((event: Record<string, unknown>) => Object.keys(event).sort()), [
      ['fingerprint', 'kind', 'time'], ['fingerprint', 'kind', 'time'], ['fingerprint', 'kind'], ['fingerprint', 'kind'],
    ]);
    assert.match(entry.events[0].fingerprint, /^[0-9a-f]{16}$/);
    const everything = JSON.stringify(lines);
    assert.ok(!everything.includes('PRIVATE-PROMPT'), 'message text is not logged');
    assert.ok(!everything.includes(TOKEN) && !everything.includes('amr-grant-'), 'tokens are not logged');
    assert.ok(!everything.includes('Render failed') && !everything.includes('Composer'), 'message and stack text are not logged');
    assert.ok(!everything.includes('<script>'), 'unknown kinds are reduced to a fixed label');
    assert.equal(await crashCount('react_crash'), 1);
  });

  it('logs a request or session ID header that is not a plain ID (a credential, a Cookie line) only as a hash, and plain ones as they are', async () => {
    const { post, diagnostics, lines } = await api();
    const crash = JSON.stringify({ errors: [{ time: '2026-12-10T11:00:00.000Z', kind: 'react_crash', message: 'boom', stack: '' }] });
    const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`;

    assert.equal((await post(crash, { 'x-request-id': TOKEN, 'x-tracert-session-id': jwt })).status, 202);
    const [redacted] = diagnostics();
    assert.equal(redacted.request_id, redactedId(TOKEN), 'a grant in x-request-id is logged as redacted:<sha256 16>');
    assert.match(redacted.request_id, /^redacted:[0-9a-f]{16}$/);
    assert.equal(redacted.session_id, redactedId(jwt));
    assert.equal(redacted.trace_id, TRACE_ID, 'the trace still correlates');
    assert.ok(!JSON.stringify(lines).includes(TOKEN) && !JSON.stringify(lines).includes(jwt), 'no log line of the request carries them');

    const plain = 'og-turn:7d1c2a90-4a0e-4b7c-9f1e-2c3d4e5f6a7b:req-1';
    assert.equal((await post(crash, { 'x-request-id': plain, 'x-tracert-session-id': 'sess_6849' })).status, 202);
    const [, kept] = diagnostics();
    assert.deepEqual([kept.request_id, kept.session_id], [plain, 'sess_6849'], 'plain IDs, with colons, are kept as they are');

    const cookie = 'Cookie: session=QA_SESSION_MARKER';
    assert.equal((await post(crash, { 'x-request-id': cookie, 'x-tracert-session-id': cookie })).status, 202);
    const [, , pasted] = diagnostics();
    assert.deepEqual([pasted.request_id, pasted.session_id], [redactedId(cookie), redactedId(cookie)], 'a Cookie line is only a hash');
    assert.equal(pasted.trace_id, TRACE_ID);
    const everything = JSON.stringify(lines);
    for (const secret of ['QA_SESSION_MARKER', 'Cookie:']) assert.ok(!everything.includes(secret), `${secret} reaches a log line`);
  });

  it('rejects an oversized batch with 400 without logging or counting it', async () => {
    const { post, diagnostics } = await api();
    const big = JSON.stringify({ errors: [{ kind: 'react_crash', message: 'x'.repeat(4096), stack: 'y'.repeat(4096) }].concat(
      Array.from({ length: 4 }, () => ({ kind: 'react_crash', message: 'x'.repeat(4096), stack: 'y'.repeat(4096) })),
    ) });
    assert.ok(Buffer.byteLength(big) > 32 * 1024);
    const response = await post(big);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'INVALID_ARGUMENT');
    assert.equal(diagnostics().length, 0);
    assert.equal(await crashCount('react_crash'), 0);
  });

  it('rejects malformed and cross-site batches, and keeps activity-only batches out of the warning log', async () => {
    const { post, diagnostics } = await api();
    const tooMany = { errors: Array.from({ length: DIAGNOSTIC_EVENTS_MAX_BATCH + 1 }, () => ({ kind: 'failure', message: 'x' })) };
    for (const body of [
      'not json',
      JSON.stringify([]),
      JSON.stringify({ errors: [], extra: true }),
      JSON.stringify({ errors: [{ kind: 'failure', message: 1 }] }),
      JSON.stringify({ errors: [{ kind: 'failure', url: 'https://example.test' }] }),
      JSON.stringify({ errors: [{ kind: 'failure', message: 'x'.repeat(4097) }] }),
      JSON.stringify(tooMany),
    ]) {
      assert.equal((await post(body)).status, 400, body.slice(0, 60));
    }
    assert.equal((await post(JSON.stringify({ errors: [{ kind: 'react_crash', message: 'x' }] }), { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post(JSON.stringify({ errors: [{ kind: 'activity_session', message: 'session=x' }] }))).status, 202);
    assert.equal(diagnostics().length, 0);
    assert.equal(await crashCount('react_crash'), 0);
  });

  it('limits how many batches one person can send in a minute', async () => {
    const { post } = await api();
    const body = JSON.stringify({ errors: [{ kind: 'failure', message: 'x' }] });
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await post(body)).status);
    assert.deepEqual(statuses.slice(0, 30), Array(30).fill(202));
    assert.equal(statuses[30], 429);
  });

  it('exposes the crash and turn metrics on /metrics', async () => {
    const { app, post } = await api();
    assert.equal((await post(JSON.stringify({ errors: [{ kind: 'unhandled_rejection', message: 'x' }] }))).status, 202);
    const body = await (await app.request('http://127.0.0.1:4173/metrics')).text();
    assert.match(body, /opengame_browser_crash_events_total\{kind="unhandled_rejection"\} 1/);
    assert.match(body, /# TYPE opengame_super_agent_turns_total counter/);
    assert.match(body, /# TYPE opengame_super_agent_turn_duration_seconds histogram/);
    assert.match(body, /# TYPE opengame_super_agent_conversation_save_failures_total counter/);
  });

  it('parses only the local server batch shape and reduces kinds to a fixed set', () => {
    assert.deepEqual(parseDiagnosticEvents({ errors: [{ time: 't', kind: 'k', message: 'm', stack: 's' }] }), [{ time: 't', kind: 'k', message: 'm', stack: 's' }]);
    assert.equal(parseDiagnosticEvents(null), null);
    assert.equal(parseDiagnosticEvents({ errors: [null] }), null);
    assert.equal(parseDiagnosticEvents({ errors: [[]] }), null);
    assert.equal(diagnosticKindLabel('route_error'), 'route_error');
    assert.equal(diagnosticKindLabel('activity_whatever'), 'activity');
    assert.equal(diagnosticKindLabel('user typed this'), 'other');
    assert.equal(diagnosticKindLabel(undefined), 'other');
  });
});
