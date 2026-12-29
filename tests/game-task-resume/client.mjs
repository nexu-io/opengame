// Run with node tests/game-task-resume/client.mjs <client-checkout>. Bundles its real Studio transport.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { local } from './local.mjs';

test('Studio transport reopens the original turn and recovers a trimmed cursor', { timeout: 180000 }, async t => {
  const out = await mkdtemp(join(tmpdir(), 'game-client-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const outfile = join(out, 'client.mjs');
  await build({
    entryPoints: [resolve(process.argv[2] ?? '.', 'studio/src/super-agent/gameTaskStream.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile,
  });
  const { followGameTask } = await import(outfile);
  const { replica, owner, send, pilot, query, origin } = await local(t);
  const [a, b] = await Promise.all([replica(), replica()]);
  a.select();
  const task = 'synthetic:client';
  const { conversation, taskId } = await (await send('?taskResume=1',
    { requestId: task, intent: 'game', turn: { requestId: task, text: 'Build a game' } })).json();
  assert.equal(taskId, task);
  const input = await pilot.waitForInput('og-turn:' + conversation.id + ':' + task);
  const browser = globalThis.fetch;
  t.after(() => { globalThis.fetch = browser; });
  const calls = [];
  let restart;
  globalThis.fetch = async (path, options) => {
    assert.equal(options.method ?? 'GET', 'GET');
    assert.ok(path.startsWith('/cloud-api/super-agent/chats/' + conversation.id));
    assert.ok(path.endsWith('?taskId=synthetic%3Aclient'));
    const cursor = options.headers['Last-Event-ID'];
    if (restart) await restart;
    const response = await browser(origin + path, { ...options, headers: { ...options.headers, cookie: owner.cookie } });
    calls.push([cursor ?? 'snapshot', response.status]);
    return response;
  };
  const applied = [];
  const result = await followGameTask(conversation.id, task, AbortSignal.timeout(120000), chat => {
    applied.push(chat);
    if (!restart) restart = (async () => {
      await a.stop(true);
      // Reconnect before the real lease expires. The open reader must retry takeover on a heartbeat.
      input.complete = true;
      b.select();
    })();
  });
  assert.equal(result, 'terminal');
  assert.equal(calls[0][0], '0');
  assert.ok(Number(calls[1][0]) > 0);
  assert.equal(applied.at(-1).messages.at(-1).text, 'Synthetic final ✓');
  assert.equal(applied.filter(chat => chat.state === 'idle').length, 1);
  const count = applied.length;
  await query("UPDATE game_task_events SET created_at = now() - interval '25 hours'");
  assert.equal(await followGameTask(conversation.id, task, AbortSignal.timeout(30000), chat => applied.push(chat)), 'terminal');
  assert.deepEqual(calls.slice(-2), [['0', 410], ['snapshot', 200]]);
  assert.deepEqual(applied.at(-1), applied.at(-2));
  await owner.logout();
  assert.equal(await followGameTask(conversation.id, task, AbortSignal.timeout(30000), () => assert.fail()), 'stop');
  assert.equal(calls.at(-1)[1], 401);
  assert.equal(pilot.charges.length, 1);
  t.diagnostic(JSON.stringify({ calls, framesApplied: count, final: applied.at(-1).messages.at(-1).text, charges: pilot.charges }));
});
