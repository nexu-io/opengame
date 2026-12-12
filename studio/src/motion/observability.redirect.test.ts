// @vitest-environment happy-dom
/**
 * OPEND-6849 F1: a request that redirects to presigned storage must not carry `traceparent` on either hop, while a
 * plain API request on the same origin does. Runs the real `@sentry/react` fetch instrumentation against two local
 * servers: the app origin answers 302 to a second, cross-origin "storage" server, as the export routes do.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Sentry from '@sentry/react';
import { createTransport } from '@sentry/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  initBrowserObservability,
  resetBrowserObservabilityForTests,
  type SentryBrowserSdkLike,
} from '@openmotion/observability/browser';

type Hop = { path: string; headers: IncomingHttpHeaders };
const appHops: Hop[] = [];
const storageHops: Hop[] = [];
let app: Server;
let storage: Server;
let appOrigin = '';
let storageOrigin = '';

const REDIRECT_PATH = /\/(?:exports|render)\/[^/]+\/(?:file|view|download)(?:[?#]|$)|\/assets\/[^/]+\/versions\/[^/]+\/file/;

function listen(server: Server): Promise<string> {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  }));
}

function close(server: Server | undefined): Promise<void> {
  return new Promise(resolve => (server ? server.close(() => resolve()) : resolve()));
}

beforeAll(async () => {
  storage = createServer((request, response) => {
    storageHops.push({ path: request.url ?? '', headers: request.headers });
    response.writeHead(request.method === 'OPTIONS' ? 204 : 200, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET',
    });
    response.end(request.method === 'OPTIONS' ? undefined : 'object');
  });
  storageOrigin = await listen(storage);
  app = createServer((request, response) => {
    const path = request.url ?? '';
    appHops.push({ path, headers: request.headers });
    if (REDIRECT_PATH.test(path)) {
      response.writeHead(302, { location: `${storageOrigin}/bucket/object.mp4?X-Amz-Signature=fake` });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  appOrigin = await listen(app);
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`${appOrigin}/agent`);

  resetBrowserObservabilityForTests();
  const sdk = {
    ...Sentry,
    init: (options: Parameters<typeof Sentry.init>[0]) => Sentry.init({
      ...options,
      transport: transportOptions => createTransport(transportOptions, async () => ({ statusCode: 200 })),
    }),
  } as unknown as SentryBrowserSdkLike;
  expect(initBrowserObservability({
    sdk,
    config: { dsn: 'https://publickey@sentry.example.invalid/42', environment: 'test', tracesSampleRate: 1 },
  })).toBe(true);
});

afterAll(async () => {
  resetBrowserObservabilityForTests();
  await close(app);
  await close(storage);
});

async function fetchHops(path: string): Promise<{ first: Hop | undefined; second: Hop | undefined }> {
  appHops.length = 0;
  storageHops.length = 0;
  const response = await fetch(path);
  await response.text();
  return { first: appHops.find(hop => hop.path === path), second: storageHops.find(hop => hop.path.startsWith('/bucket/')) };
}

it.each([
  '/api/exports/job-6849/file',
  '/motion-api/exports/job-6849/file',
  '/motion-api/render/job-6849/file?download=1',
  '/cloud-api/exports/job-6849/file?download=1',
  '/cloud-api/render/job-6849/file',
  '/cloud-api/exports/job-6849/view',
  '/api/render/job-6849/download?frame=1',
  '/cloud-api/assets/asset-1/versions/v1/file',
])('sends %s and its storage redirect without trace headers', async path => {
  const { first, second } = await fetchHops(path);
  expect(first, 'first hop reached the app origin').toBeDefined();
  expect(second, 'redirect reached the storage origin').toBeDefined();
  for (const hop of [first!, second!]) {
    expect(hop.headers.traceparent).toBeUndefined();
    expect(hop.headers['sentry-trace']).toBeUndefined();
    expect(hop.headers.baggage).toBeUndefined();
  }
});

it.each([
  '/cloud-api/super-agent/chats',
  '/cloud-api/super-agent/chats/chat-6849/turn?fresh=1',
  '/cloud-api/games/game-6849/preview-url?revision=r1',
  '/motion-api/render/job-6849/progress',
])('still traces %s', async path => {
  const { first } = await fetchHops(path);
  expect(first?.headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
});

it('does not trace a direct cross-origin request', async () => {
  storageHops.length = 0;
  await (await fetch(`${storageOrigin}/bucket/direct.mp4`)).text();
  expect(storageHops[0]?.headers.traceparent).toBeUndefined();
});
