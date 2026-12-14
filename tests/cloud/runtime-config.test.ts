import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MOTION_RUNTIME_CONFIG_ROUTE } from '../../shared/spa-routes.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import { createApiApp, type ApiEventBusPort, type ApiQueuesPort } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';

const runtimeRoot = fileURLToPath(new URL('../../', import.meta.url));

function createApp(previewOrigin?: string) {
  const config = parseConfig({
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    AUTH_MODE: 'dev',
    MODEL_GATEWAY_MODE: 'mock',
    APP_PUBLIC_ORIGIN: 'https://motion.example.test',
    PREVIEW_PUBLIC_ORIGIN: previewOrigin,
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
  const eventBus = {
    publish: async () => {},
    subscribe: () => () => {},
    checkHealth: async () => true,
  } as unknown as ApiEventBusPort;
  return createApiApp({
    config,
    db: {} as unknown as Database,
    storage: {} as unknown as StoragePort,
    queues: {} as unknown as ApiQueuesPort,
    eventBus,
    runtimeRoot,
    disableWelcomeBootstrap: true,
  }).app;
}

describe('Studio runtime descriptor', () => {
  for (const [setting, previewOrigin, expected] of [
    ['no preview host', undefined, null],
    ['a preview host equal to the application host', 'https://motion.example.test', null],
    ['an isolated preview host', 'https://preview.example.test', 'https://preview.example.test'],
  ] as const) {
    it(`serves the same descriptor on both routes with ${setting}`, async () => {
      const app = createApp(previewOrigin);
      const bodies: string[] = [];
      for (const route of ['/__hyperframes_config', MOTION_RUNTIME_CONFIG_ROUTE]) {
        for (const query of ['', '?projectId=11111111-1111-4111-8111-111111111111']) {
          const response = await app.request(route + query);
          assert.equal(response.status, 200, route);
          assert.match(response.headers.get('content-type') ?? '', /^application\/json/, route);
          const text = await response.text();
          const body = JSON.parse(text) as { diskless?: unknown; mode?: unknown; previewOrigin?: unknown };
          assert.equal(body.diskless, true, route);
          assert.equal(body.mode, 'cloud-diskless', route);
          assert.equal(body.previewOrigin, expected, route);
          bodies.push(text);
        }
      }
      assert.equal(bodies[2], bodies[0]);
      assert.equal(bodies[3], bodies[1]);
      assert.notEqual(bodies[1], bodies[0]);
    });
  }

  it('serves the descriptor under the Motion API path', () => {
    assert.match(MOTION_RUNTIME_CONFIG_ROUTE, /^\/api\/motion\/[^/]+$/);
  });
});
