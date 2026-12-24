import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TransientAmrError, type Amr } from '../auth/amr.ts';
import type { CloudEnv } from '../auth/session.ts';
import { classifyCloudRouteError, handleCloudRouteError } from './error-handler.ts';
import { projects } from './projects/index.ts';

function authedApp(handler: (app: Hono<CloudEnv>) => void) {
  const app = new Hono<CloudEnv>();
  const logs: Array<{ level: 'warn' | 'error'; args: unknown[] }> = [];
  app.onError((err, c) =>
    handleCloudRouteError(err, c, {
      warn: (...args) => logs.push({ level: 'warn', args }),
      error: (...args) => logs.push({ level: 'error', args }),
    }),
  );
  app.use('*', async (c, next) => {
    c.set('actor', {
      workspaceId: 'ws-1',
      appUserId: 'u-1',
      memberId: 'm-1',
      role: 'owner',
      writable: true,
    });
    await next();
  });
  handler(app);
  return { app, logs };
}

test('OPEND-8431: classifyCloudRouteError & handleCloudRouteError log structured sanitized errors and preserve 4xx/500/503 status codes', async () => {
  assert.equal(classifyCloudRouteError(new HTTPException(409, { message: 'Conflict' })).status, 409);
  assert.equal(classifyCloudRouteError(new SyntaxError('Unexpected token')).status, 400);
  const zodErr = z.string().safeParse(123);
  assert.equal(zodErr.success, false);
  if (!zodErr.success) {
    assert.equal(classifyCloudRouteError(zodErr.error).status, 400);
  }
  assert.equal(classifyCloudRouteError(new TransientAmrError('AMR 503', 503)).status, 503);
  assert.equal(classifyCloudRouteError(Object.assign(new Error('conn refused'), { code: 'ECONNREFUSED' })).status, 503);
  assert.equal(classifyCloudRouteError(new TypeError('Cannot read properties of undefined')).status, 500);

  const { app, logs } = authedApp(a => {
    a.get('/boom-500', () => {
      throw new TypeError('Null pointer with secret https://s3.example/x?X-Amz-Signature=deadbeef');
    });
    a.get('/boom-400', () => {
      throw new SyntaxError('Bad JSON');
    });
    a.get('/boom-503', () => {
      throw Object.assign(new Error('DB down'), { code: '57P01' });
    });
  });

  const r500 = await app.request('/boom-500', { headers: { 'x-request-id': 'req-123' } });
  assert.equal(r500.status, 500);
  assert.deepEqual(await r500.json(), { error: 'Internal server error', code: 'INTERNAL_ERROR' });

  const r400 = await app.request('/boom-400');
  assert.equal(r400.status, 400);
  assert.deepEqual(await r400.json(), { error: 'invalid_request', code: 'INVALID_JSON' });

  const r503 = await app.request('/boom-503');
  assert.equal(r503.status, 503);
  assert.deepEqual(await r503.json(), { error: 'Service unavailable', code: 'SERVICE_UNAVAILABLE' });

  assert.equal(logs.length, 3);
  assert.equal(logs[0].level, 'error');
  const logged500 = String(logs[0].args[1]);
  assert.match(logged500, /"requestId":"req-123"/);
  assert.match(logged500, /"workspaceId":"ws-1"/);
  assert.doesNotMatch(logged500, /deadbeef/);
  assert.equal(logs[1].level, 'warn');
});

test('OPEND-8424: POST /projects/:id/video-orders/:orderId/recover reconciles submitting order via AMR receipt and handles saved/not-found', async () => {
  const executedSql: string[] = [];
  let currentOrder = {
    workspaceId: 'ws-1',
    jobId: 'job-1',
    projectId: 'proj-1',
    canvasId: 'can-1',
    nodeId: 'vid-1',
    modality: 'video',
    idempotencyKey: 'idem-1',
    requestBodySha256: 'a'.repeat(64),
    taskId: null as string | null,
    orderStatus: 'submitting',
    jobStatus: 'submitting',
  };

  const fakeDb = {
    async query(sql: string, params?: unknown[]) {
      executedSql.push(sql);
      if (sql.includes('SELECT p.owner_member_id, p.visibility FROM tv_projects p')) {
        return { rows: [{ owner_member_id: 'm-1', visibility: 'team' }], rowCount: 1 };
      }
      if (sql.includes('FROM tv_video_orders o')) {
        if (params?.[2] === 'missing') return { rows: [], rowCount: 0 };
        return { rows: [currentOrder], rowCount: 1 };
      }
      if (sql.includes('FROM tv_canvases')) {
        return { rows: [{ graph: { nodes: [], edges: [] }, nodePositions: {}, revision: '5' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  } as unknown as Pool;

  let receiptCalled = 0;
  const fakeAmr = {
    async receipt() {
      receiptCalled += 1;
      return new Response(JSON.stringify({ task_id: 'amr-task-77', status: 'running' }), { status: 200 });
    },
    async inspect() {
      return new Response(JSON.stringify({ task_id: 'amr-task-77', status: 'succeeded' }), { status: 200 });
    },
  } as unknown as Amr;

  const { app } = authedApp(a => {
    a.route('/projects', projects(fakeDb, fetch, undefined, { amr: fakeAmr }));
  });

  // 1. Unknown order -> 404
  const notFoundRes = await app.request('/projects/proj-1/video-orders/missing/recover', { method: 'POST', body: '{}' });
  assert.equal(notFoundRes.status, 404);

  currentOrder.modality = 'text';
  const chat = await app.request('/projects/proj-1/video-orders/idem-1/recover', { method: 'POST', body: '{}' });
  assert.equal(chat.status, 400);
  assert.equal(receiptCalled, 0);
  assert.ok(!executedSql.some(sql => sql.includes('UPDATE tv_video_orders')));
  currentOrder.modality = 'video';

  // 2. Submitting order reconciled via AMR receipt -> 200 running + task_id bound
  const recRes = await app.request('/projects/proj-1/video-orders/idem-1/recover', { method: 'POST', body: '{}' });
  assert.equal(recRes.status, 200);
  const recJson = (await recRes.json()) as { status: string; waitTimedOut: boolean };
  assert.equal(recJson.status, 'running');
  assert.equal(recJson.waitTimedOut, false);
  assert.equal(receiptCalled, 1);
  assert.ok(executedSql.some(s => s.includes('SET task_id = COALESCE(task_id, $3)')));

  // 3. Already succeeded order -> 200 saved with canvas snapshot
  currentOrder = { ...currentOrder, orderStatus: 'succeeded', jobStatus: 'succeeded', taskId: 'amr-task-77' };
  const savedRes = await app.request('/projects/proj-1/video-orders/job-1/recover', { method: 'POST', body: '{}' });
  assert.equal(savedRes.status, 200);
  const savedJson = (await savedRes.json()) as { status: string; canvas?: { id: string } };
  assert.equal(savedJson.status, 'saved');
  assert.equal(savedJson.canvas?.id, 'can-1');
});
