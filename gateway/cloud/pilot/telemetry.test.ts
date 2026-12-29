import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { AmrPilotAuthClient } from '../../../src/auth/amr-pilot-auth.ts';
import { createLogger } from '../../../src/infra/logger.ts';
import { createCloudNodeLens, lensLogContextProvider } from '../../../src/infra/node-lens.ts';
import { createPilotAuthorization } from './authorization.ts';
import { createPilotClient } from './client.ts';
import { pilotAuthFetch, pilotFetch, pilotLogger, withPilotTelemetry } from './telemetry.ts';

const sdk = import.meta.resolve('@powerformer-internal/pilot-sdk');
const version = JSON.parse(readFileSync(new URL('../package.json', sdk), 'utf8')).version;
const marker = 'synthetic-private-data';

test(`Pilot gateway correlation with SDK ${version}`, async t => {
  const requests: { request?: string; parent?: string; auth: boolean }[] = [];
  const server = createServer((req, res) => {
    const auth = req.url!.startsWith('/api/internal/');
    requests.push({
      request: req.headers['x-request-id'] as string,
      parent: req.headers.traceparent as string,
      auth,
    });
    if (auth) {
      if (req.method === 'DELETE') return res.writeHead(204).end();
      return res.writeHead(201).end(JSON.stringify({
        actor: 'actor', workspace: 'workspace', id: marker,
        expires: new Date(Date.now() + 600_000).toISOString(),
        token: 'amr-grant-' + 'x'.repeat(43),
      }));
    }
    if (req.url!.endsWith('/inputs')) return res.end(JSON.stringify({ commandId: 'command' }));
    if (req.url!.includes('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end('event: progress\ndata: {"v":1,"offset":0,"tools":[],"text":"synthetic-private-data"}\n\n');
    }
    res.end(JSON.stringify({ models: [] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const env = { PILOT_URLS: baseUrl, PILOT_TICKET: marker };
  const auth = new AmrPilotAuthClient({ baseUrl, serviceToken: marker, fetch: pilotAuthFetch });
  const authorization = createPilotAuthorization(auth, env);
  const client = createPilotClient(env)!;
  const spans: { traceId: string; spanId: string; parentSpanId: string; kind: number; name: string; status: { code: number } }[] = [];
  const logs: string[] = [];
  const lens = createCloudNodeLens({
    role: 'api', version: 'test',
    config: { NODE_ENV: 'test', OTEL_TRACES_SAMPLE_RATE: 1 },
    otlpOverrides: {
      tracesEndpoint: baseUrl + '/collector', flushIntervalMs: 0,
      fetchImpl: async (_, init) => {
        for (const resource of JSON.parse(String(init?.body)).resourceSpans) {
          for (const scope of resource.scopeSpans) spans.push(...scope.spans);
        }
        return new Response(null, { status: 200 });
      },
    },
  });
  const logger = createLogger({ contextProvider: lensLogContextProvider(lens), sink: (_, line) => logs.push(line) });
  const contexts = ['a', 'b'].map(id => ({ traceId: id.repeat(32), spanId: id.repeat(16), requestId: 'req-' + id }));
  await Promise.all(contexts.map(context => lens.withContext(context, () => withPilotTelemetry(lens, logger, async () => {
    const lease = await authorization.access({
      key: context.requestId, readIdentity: async () => ({ actor: 'actor', workspace: 'workspace' }),
    }).open();
    try {
      pilotLogger()!.warn('Request active');
      await client.listModels();
      await lease.client.sendInput(marker, marker).execute();
      const events = lease.client.events(marker, { after: marker, signal: AbortSignal.timeout(3000) });
      assert.equal((await events.next()).value?.kind, 'draft');
      await events.return(undefined);
      const failure = new Error(marker);
      await assert.rejects(pilotFetch(baseUrl + '?' + marker, { signal: AbortSignal.abort(failure) }), e => e === failure);
    } finally {
      await lease.revoke();
    }
  }))));
  await lens.shutdown(3000);
  assert.equal(pilotLogger(), undefined);
  assert.equal(requests.length, 10);
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify({ spans, logs }).includes(marker));
  const locked = version === '0.8.1';
  for (const context of contexts) {
    assert.ok(logs.some(line => JSON.parse(line).traceId === context.traceId && JSON.parse(line).trace_id === context.traceId));
    const observed = requests.filter(req => req.request === context.requestId);
    assert.equal(observed.length, locked ? 2 : 5);
    assert.equal(new Set(observed.map(req => req.parent)).size, observed.length);
    for (const req of observed) {
      const span = spans.find(s => req.parent === `00-${context.traceId}-${s.spanId}-01`);
      assert.equal(span?.traceId, context.traceId);
      assert.equal(span?.parentSpanId, context.spanId);
      assert.equal(span?.kind, 3);
      assert.equal(span?.name, req.auth ? 'amr-pilot-auth' : 'amr-pilot');
    }
    assert.ok(spans.some(s => s.traceId === context.traceId && s.status?.code === 2));
  }
});
