import { serve } from '@hono/node-server';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { amr } from './auth/amr.ts';
import { metrics } from './metrics.ts';
import { cloudApp } from './routes/index.ts';
import { redis, runtime } from './runtime.ts';
import { storage } from './storage/index.ts';

const { env, connectionString } = runtime(process);
const db = new Pool({ connectionString });
const store = storage(env);
const connection = env.REDIS_URL ? redis(env) : undefined;
const probe = connection && new Redis(connection.url, {
  password: connection.password,
  enableOfflineQueue: false,
  commandTimeout: 1000,
  maxRetriesPerRequest: 0,
});
const app = cloudApp(db, amr(env), store, env, undefined, probe);
const monitor = metrics(env);
probe?.on('error', monitor.error);
db.on('error', monitor.error);
const server = serve({
  fetch: app.fetch,
  hostname: env.BIND_HOST || env.HOST || '0.0.0.0',
  port: Number(env.PORT || 4173),
});
process.once('SIGTERM', () => server.close(async () => {
  probe?.disconnect();
  store.client.destroy();
  await Promise.all([db.end(), monitor.close()]);
}));
