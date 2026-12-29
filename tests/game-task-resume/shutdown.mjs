import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { Redis } from 'ioredis';
import { amrPilotSessionCacheKey } from '../../src/auth/session.ts';
import { local, startContainer } from './local.mjs';

async function fullApi(t, fixture, redis, label, resume, timeline) {
  const { port, dir, pilotUrl } = fixture;
  const child = fork(new URL('./api-replica.mjs', import.meta.url), [port, join(dir, label), redis, pilotUrl, String(resume)], {
    env: { TMPDIR: dir, HOME: dir, PILOT_URLS: pilotUrl }, execArgv: [], silent: true,
  });
  const trace = [];
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  child.stdout.resume();
  child.on('message', entry => {
    if (!entry.event) return;
    timeline.push({ at: Date.now(), label, ...entry });
    trace.push(entry);
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGKILL');
    await exit;
    t.diagnostic(JSON.stringify({ label, pid: child.pid, trace, duplicateHeaders: errors.includes('ERR_HTTP_HEADERS_SENT') }));
  });
  const ready = await Promise.race([once(child, 'message'), exit]);
  if (!ready[0]?.port) throw new Error('API startup failed');
  return { select: () => fixture.select(ready[0].port), child, exit, trace, duplicateHeaders: () => errors.includes('ERR_HTTP_HEADERS_SENT') };
}

for (const mode of ['control', 'SIGTERM', 'legacy']) test('full API ' + mode, { timeout: 170000 }, async t => {
  const browser = globalThis.fetch;
  t.after(() => { globalThis.fetch = browser; });
  const drain = mode !== 'control';
  const resume = mode !== 'legacy';
  // One logical upstream pool. Switching replicas affects only new TCP connections.
  const agent = new Agent({ keepAlive: true, scheduling: 'lifo' });
  agent.getName = () => 'loopback';
  t.after(() => agent.destroy());
  const timeline = [];
  const f = await local(t, globalThis.fetch, agent, resume);
  if (!resume) {
    const tables = await f.query("SELECT to_regclass('game_tasks') AS tasks, to_regclass('game_task_events') AS events");
    assert.deepEqual(tables.rows, [{ tasks: null, events: null }]);
  }
  const name = 'game-redis-' + randomUUID();
  const redis = await startContainer(name, 6379, ['redis:7-alpine']);
  t.after(() => execFileSync('docker', ['rm', '-f', name]));
  const cache = new Redis(Number(redis), '127.0.0.1');
  await cache.set(amrPilotSessionCacheKey(f.owner.tokenHash), JSON.stringify({ actor: 'synthetic', workspace: 'test' }));
  await cache.quit();
  await f.query("UPDATE workspaces SET external_workspace_id='test' WHERE id=$1", [f.workspaceId]);
  const [a, b] = await Promise.all(['A', 'B'].map(label => fullApi(t, f, redis, label, resume, timeline)));
  t.after(() => {
    const zero = timeline.find(item => item.event === 'SIGTERM')?.at ?? timeline[0]?.at;
    t.diagnostic(JSON.stringify({ mode, timeline: timeline.map(({ at, ...event }) => ({ ms: at - zero, ...event })) }));
    const reads = timeline.filter(item => item.event === 'request' && item.request.startsWith('events-'));
    assert.deepEqual(reads.map(item => item.label), drain ? ['A', 'B'] : ['A']);
    for (const api of [a, b]) {
      assert.ok(api.trace.some(item => item.event === 'RESPONSE_ALREADY_SENT' && item.sent));
      assert.equal(api.duplicateHeaders(), false);
      assert.ok(api.trace.every(item => !['writeHead', 'Connection'].includes(item.event) || !item.sent));
    }
  });
  a.select();
  const task = 'shutdown';
  const data = { intent: 'game', requestId: task, turn: { requestId: task, text: 'Build a game' } };
  const query = resume ? '?taskResume=1' : '';
  const create = await f.send(query, data, { 'x-synthetic-id': 'create', connection: 'close' });
  const start = await create.json();
  assert.equal(create.status, 200, start.code || start.error);
  assert.equal(start.taskId, resume ? task : undefined);
  const id = start.conversation.id;
  const input = await f.pilot.waitForInput('og-turn:' + id + ':' + task);
  const body = JSON.stringify(data);
  const post = request(f.origin + '/cloud-api/super-agent/chats' + query, { method: 'POST', headers: {
    origin: 'http://game.invalid', cookie: f.owner.cookie, 'content-type': 'application/json',
    'content-length': Buffer.byteLength(body), 'x-synthetic-id': 'duplicate',
  } });
  const response = once(post, 'response');
  const started = new Promise(resolve => a.child.on('message', m => { if (m.request === 'duplicate') resolve(); }));
  post.write(body.slice(0, -1));
  await started;
  let signalAt;
  const finishPost = async first => {
    if (drain) {
      b.select();
      signalAt = Date.now();
      a.child.kill('SIGTERM');
      await first;
    }
    post.end(body.slice(-1));
    const [reply] = await response;
    let bodyText = '';
    for await (const chunk of reply) bodyText += chunk;
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.headers.connection, drain ? 'close' : 'keep-alive');
    assert.equal(JSON.parse(bodyText).conversation.id, id);
    timeline.push({ at: Date.now(), event: 'post-complete', status: reply.statusCode, connection: reply.headers.connection });
    if (drain) assert.equal((await a.exit)[0], 0);
    input.complete = true;
  };
  const reconnectAt = async () => {
    if (signalAt) await delay(Math.max(0, signalAt + 986 - Date.now()));
  };
  if (!resume) {
    const subscribe = n => f.send('/' + id + '/events', null, { 'x-synthetic-id': 'events-' + n });
    const first = await subscribe(0);
    const done = finishPost(first.text().then(text => assert.ok(text.endsWith('\n\n'))));
    await reconnectAt();
    const next = await subscribe(1);
    assert.equal(next.status, 200);
    assert.equal(next.headers.has('x-game-task-resume'), false);
    await next.body.cancel();
    await done;
    const latest = async () => (await f.send('/' + id, null, { 'x-synthetic-id': 'snapshot' })).json();
    let chat = (await latest()).conversation;
    for (let i = 0; i < 60 && chat.state !== 'idle'; i++) {
      await delay(250);
      chat = (await latest()).conversation;
    }
    assert.equal(chat.messages.at(-1).text, 'Synthetic final ✓');
    assert.equal(chat.state, 'idle');
    assert.equal(f.pilot.submitted.length, 1);
    assert.equal(f.pilot.charges.length, 1);
    assert.ok(!input.cancelled);
    t.diagnostic(JSON.stringify({ mode, state: chat.state, charges: f.pilot.charges.length }));
    return;
  }
  const outfile = join(f.dir, 'transport.mjs');
  await build({ entryPoints: ['studio/src/super-agent/gameTaskStream.ts'], bundle: true, format: 'esm', platform: 'node', outfile });
  const { followGameTask } = await import(outfile);
  const calls = [];
  const raw = [];
  globalThis.fetch = async (path, options) => {
    if (calls.length === 1) await reconnectAt();
    const cursor = options.headers['Last-Event-ID'];
    const r = await browser(f.origin + path, { ...options, headers: { ...options.headers, cookie: f.owner.cookie,
      'x-synthetic-id': 'events-' + calls.length } });
    calls.push([cursor, r.status]);
    raw.push(r.clone().text().catch(() => 'aborted'));
    return r;
  };
  let duplicate;
  const applied = [];
  const result = await followGameTask(id, task, AbortSignal.timeout(90000), chat => {
    applied.push(chat);
    if (duplicate) return;
    duplicate = finishPost(raw[0]);
  });
  await duplicate;
  const chunks = await Promise.all(raw);
  assert.equal(result, 'terminal');
  t.diagnostic(JSON.stringify({ mode, calls, blocks: chunks.map(chunk => Array.from(chunk.matchAll(/^id: (\d+)/gm), m => m[1])),
    state: applied.at(-1)?.state, charges: f.pilot.charges.length }));
  assert.ok(chunks.every(chunk => chunk.endsWith('\n\n')));
  const frames = chunks.map(chunk => chunk.split('\n\n').filter(part => part.startsWith('id:')).map(part =>
    JSON.parse(part.split('\ndata: ')[1])));
  assert.equal(frames[0].at(-1).terminal, !drain);
  const seen = frames.flat();
  assert.deepEqual(seen.map(e => e.seq), seen.map((_, i) => i + 1));
  assert.equal(seen.at(-1).terminal, true);
  assert.equal(applied.at(-1).messages.at(-1).text, 'Synthetic final ✓');
  assert.equal(applied.filter(chat => chat.state === 'idle').length, 1);
  assert.deepEqual(calls, drain ? [['0', 200], [String(frames[0].at(-1).seq), 200]] : [['0', 200]]);
  if (!drain) agent.destroy(); // Read the independent control snapshot from the other replica.
  b.select();
  const snapshot = await f.send('/' + id + '?taskId=' + task, null, { 'x-synthetic-id': 'snapshot' });
  assert.deepEqual(await snapshot.json(), seen.at(-1));
  assert.equal(f.pilot.submitted.length, 1);
  assert.equal(f.pilot.charges.length, 1);
  assert.ok(!input.cancelled);
  t.diagnostic(JSON.stringify({ drain, calls, frames: frames.map(events => events.map(e => e.seq)),
    terminal: frames.map(events => events.at(-1).terminal), state: applied.at(-1).state, charges: f.pilot.charges }));
});
