import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import { amr } from './auth/amr.ts';
import { metrics } from './metrics.ts';
import { cloudApp } from './routes/index.ts';
import { runtime } from './runtime.ts';
import { storage } from './storage/index.ts';

const { env, connectionString } = runtime(process);
const db = new Pool({ connectionString });
const store = storage(env);
const app = cloudApp(db, amr(env), store, env);
const monitor = metrics(env);
db.on('error', monitor.error);
const server = serve({
  fetch: app.fetch,
  hostname: env.BIND_HOST || env.HOST || '0.0.0.0',
  port: Number(env.PORT || 4173),
});
process.once('SIGTERM', () => server.close(async () => {
  store.client.destroy();
  await Promise.all([db.end(), monitor.close()]);
}));
