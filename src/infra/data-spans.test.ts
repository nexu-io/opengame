import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import { createDbHandle } from '../db/client.ts';
import { createLogger } from './logger.ts';
import { createCloudNodeLens, lensLogContextProvider } from './node-lens.ts';
import { createRedisClient } from './redis.ts';

const marker = 'D9_PRIVATE_PAYLOAD';
const traceId = '0123456789abcdef0123456789abcdef';
const carrier = { traceparent: `00-${traceId}-123456789abcdef0-01` };
const config = { NODE_ENV: 'test', OTEL_TRACES_SAMPLE_RATE: 1 } as const;

test('Node reports only bounded metadata and keeps render isolated', async t => {
  const received: string[] = [];
  const complete = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push(req.url + ' ' + body);
    res.writeHead(503).end(marker);
    if (received.length === 2) complete.resolve();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const options = {
    ...config,
    SENTRY_NODE_DSN: `http://public@127.0.0.1:${address.port}/prefix/123`,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${address.port}/v1/traces`,
  };
  const logs: string[] = [];
  const logger = createLogger({ sink: (_, line) => logs.push(line) });
  for (const role of ['worker-render', 'worker-media'] as const) {
    const lens = createCloudNodeLens({ role, config: options, version: 'test', logger });
    await assert.rejects(lens.withCarrier(carrier, async () => {
      const worker = createLogger({
        contextProvider: lensLogContextProvider(lens),
        sink: (_, line) => logs.push(line),
        onError: () => lens.captureError(new Error(marker), { area: marker }),
      });
      worker.child({}).error('Job failure', { error: new Error(marker), prompt: marker, stdout: marker, stderr: marker, tool_input: marker, toolOutput: marker, modelOutput: marker, authorization: marker, url: `https://example.invalid/?q=${marker}` });
      throw new Error(marker);
    }), /D9_PRIVATE_PAYLOAD/);
    await lens.shutdown();
  }
  await Promise.race([
    complete.promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Missing envelope')), 2000).unref()),
  ]);
  assert.equal(received.length, 2);
  const sentry = received.find(s => s.startsWith('/prefix/api/123/envelope/ '));
  assert.ok(sentry);
  const event = JSON.parse(sentry.split('\n')[2]);
  assert.equal(event.contexts.trace.trace_id, traceId);
  assert.equal(event.tags.service, 'opengame-worker-media');
  assert.ok(received.some(s => s.startsWith('/v1/traces ') && s.includes(traceId)));
  assert.ok(logs.some(line => line.includes('OTLP trace export failed')));
  assert.equal(JSON.stringify({ logs, received }).includes(marker), false);
  const disabled = createCloudNodeLens({ role: 'api', config, version: 'test' });
  disabled.captureError(new Error(marker));
  await disabled.shutdown();
});

const { PG_TEST_URL, REDIS_TEST_URL } = process.env;
test('Drizzle, pooled PG and Redis preserve concurrent parents and report sanitized failures', {
  skip: !PG_TEST_URL || !REDIS_TEST_URL,
}, async t => {
  const db = createDbHandle({ connectionString: PG_TEST_URL!, max: 1 });
  const redis = createRedisClient(REDIS_TEST_URL!);
  t.after(async () => { redis.disconnect(); await db.close(); });
  await redis.ping();
  const spans: Array<{ name: string; traceId: string; parentSpanId: string; kind: number; status: {code: number} }> = [];
  const lens = createCloudNodeLens({
    role: 'api', version: 'test', config,
    otlpOverrides: {
      tracesEndpoint: 'http://127.0.0.1/v1/traces',
      fetchImpl: async (_, init) => {
        for (const resource of JSON.parse(String(init?.body)).resourceSpans) {
          for (const scope of resource.scopeSpans) spans.push(...scope.spans);
        }
        return new Response('{}');
      },
    },
  });
  const parents = new Map<string, string>();
  await Promise.all([traceId, 'f'.repeat(32)].map(id =>
    lens.honoMiddleware()({
      req: { method: 'POST', path: '/test', header: key => key.toLowerCase() === 'traceparent'
        ? carrier.traceparent.replace(traceId, id) : undefined },
      header: () => {},
    }, async () => {
      assert.equal(lens.getContext().traceId, id);
      parents.set(id, lens.getContext().spanId!);
      await db.db.execute(sql`select ${marker}::text`);
      await assert.rejects(db.db.execute(sql`select ${marker}::int`).execute());
      assert.equal(await redis.set(marker + id, marker, 'EX', 5), 'OK');
      assert.equal(await redis.get(marker + id), marker);
      await assert.rejects(redis.eval("return redis.error_reply(ARGV[1])", 0, marker), /D9_PRIVATE_PAYLOAD/);
    }),
  ));
  await lens.shutdown();
  assert.equal(JSON.stringify(spans).includes(marker), false);
  for (const [id, parent] of parents) {
    const children = spans.filter(s => s.traceId === id && s.parentSpanId === parent && s.kind === 3);
    assert.deepEqual(children.map(s => s.name + ':' + s.status.code).sort(), [
      'postgresql.select:1', 'postgresql.select:2', 'redis.eval:2', 'redis.get:1', 'redis.set:1',
    ]);
  }
});
