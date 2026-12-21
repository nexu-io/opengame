import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { amr } from '../auth/amr.ts';
import { storage } from '../storage/index.ts';
import { cloudApp } from './index.ts';

const env = {
  APP_PUBLIC_ORIGIN: 'https://app.example.org',
  INTERACTIVE_PREVIEW_PUBLIC_ORIGIN: 'https://preview.example.org',
  OPENGAME_INTERNAL_BASE_URL: 'https://host.example.org',
  APP_SESSION_RESOLVE_TOKEN: 'test',
  AMR_API_INTERNAL_URL: 'https://amr.example.org',
  AMR_INTERNAL_TOKEN: 'test',
  S3_BUCKET: 'tv-assets',
};
const headers = { host: 'app.example.org' };

test('readiness checks PostgreSQL even without Redis', async t => {
  let available = true;
  const db = { async query() { if (!available) throw new Error('PG down'); } } as unknown as Pool;
  const store = storage(env);
  t.after(() => store.client.destroy());
  const app = cloudApp(db, amr(env), store, env);
  assert.equal((await app.request('/api/health/ready', { headers })).status, 200);
  available = false;
  assert.equal((await app.request('/api/health/ready', { headers })).status, 503);
});

test('configured Redis must reply PONG for readiness and never gates liveness', async t => {
  const db = { query: async () => ({ rows: [] }) } as unknown as Pool;
  const store = storage(env);
  t.after(() => store.client.destroy());
  const ping = t.mock.fn(async () => 'PONG');
  const app = cloudApp(db, amr(env), store, { ...env, REDIS_URL: 'redis://cache.example.org' }, undefined, { ping });
  assert.equal((await app.request('/api/health/ready', { headers })).status, 200);
  ping.mock.mockImplementation(async () => { throw new Error('Redis down'); });
  assert.equal((await app.request('/api/health/ready', { headers })).status, 503);
  assert.equal((await app.request('/api/health/live', { headers })).status, 200);
  assert.equal(ping.mock.callCount(), 2);
});
