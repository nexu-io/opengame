import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Pool } from 'pg';
import { digest } from '../../auth/amr.ts';
import { resolveSessionSecret, type CloudEnv } from '../../auth/session.ts';
import { runtime } from '../../runtime.ts';
import { InvalidGraph } from '../../workers/gen/plan.ts';
import { channel, jobView, transport, type JobView, type Transport } from '../../workers/gen/queue.ts';
import { cancel, start } from './runs.ts';

export function generation(db: Pool, connection?: Transport) {
  // The shared router mounts generation(db). Defer opening Redis until the first use.
  function bus() {
    if (!connection) {
      connection = transport(runtime(process).env);
      const opened = connection;
      process.once('SIGTERM', () => opened.close());
    }
    return connection;
  }
  const app = new Hono<CloudEnv>();
  const canvas = '/projects/:project/canvases/:canvas';
  app.on('POST', [canvas + '/run', canvas + '/nodes/:node/run'], async c => {
    const actor = c.get('actor');
    const cookie = resolveSessionSecret(c);
    if (!cookie || !actor.writable) return c.body(null, 403);
    try {
      const body = await c.req.json<{ quoteId?: string; quoteConfirmationId?: string; revision?: string }>();
      const quoteId = body?.quoteId ?? body?.quoteConfirmationId;
      if (typeof quoteId !== 'string' || !quoteId) return c.json({ error: 'Quote confirmation required' }, 402);
      const result = await start(db, bus(), actor, {
        project: c.req.param('project')!, canvas: c.req.param('canvas')!, node: c.req.param('node'),
        quoteId, revision: body.revision, sessionHash: digest(cookie),
      });
      if (!result.jobs) return c.json(result, result.code);
      const { id: jobId, runId } = result.jobs[0];
      return c.json({ jobId, runId, jobs: result.jobs }, 202);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof InvalidGraph) return c.json({ error: 'Invalid generation input' }, 422);
      throw error;
    }
  });
  app.get('/events', async c => {
    if (c.req.method === 'HEAD') return c.body(null);
    const prefix = channel(c.get('actor').workspaceId);
    const project = c.req.query('projectId');
    const subscriber = bus().client.duplicate();
    return streamSSE(c, async stream => {
      const { promise, resolve } = Promise.withResolvers<void>();
      stream.onAbort(resolve);
      subscriber.on('error', resolve);
      subscriber.on('pmessage', (_pattern, topic, message) => {
        if (topic.startsWith(prefix) && (!project || topic === prefix + 'proj:' + project)) {
          void stream.writeSSE({ data: message });
        }
      });
      // Bound membership lifetime even on idle streams. Reconnect rechecks the OIDC session.
      const expiry = setTimeout(resolve, 60000);
      const heartbeat = setInterval(() => void stream.write(': keepalive\n\n'), 15000);
      try {
        await subscriber.psubscribe(prefix + '*');
        await stream.write(': connected\n\n');
        await promise;
      } finally {
        clearTimeout(expiry);
        clearInterval(heartbeat);
        subscriber.disconnect();
      }
    });
  });
  app.get('/jobs', async c => {
    const { rows } = await db.query<JobView>(jobView + ` AND ($2::text IS NULL OR r.project_id=$2)
      AND ($3::text IS NULL OR j.run_id=$3) ORDER BY r.created_at DESC, j.job_id LIMIT 500`,
      [c.get('actor').workspaceId, c.req.query('projectId'), c.req.query('runId')]);
    return c.json(rows);
  });
  app.post('/jobs/:id/cancel', async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.body(null, 403);
    const job = await cancel(db, bus(), actor.workspaceId, c.req.param('id'));
    return job ? c.json(job) : c.notFound();
  });
  app.get('/jobs/:id', async c => {
    const { rows } = await db.query<JobView>(jobView + ' AND j.job_id=$2', [c.get('actor').workspaceId, c.req.param('id')]);
    return rows.length ? c.json(rows[0]) : c.notFound();
  });
  return app.get('/:id', async c => {
    const { rows } = await db.query(
      'SELECT job_id, run_id, status FROM tv_jobs WHERE workspace_id = $1 AND job_id = $2',
      [c.get('actor').workspaceId, c.req.param('id')]);
    return rows.length ? c.json(rows[0]) : c.notFound();
  });
}
