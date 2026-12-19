// Run explicitly with node --test tests/game-task-resume/recovery.mjs (local Docker postgres:16).
import assert from 'node:assert/strict';
import test from 'node:test';
import { local } from './local.mjs';

async function ok(res) {
  const data = await res.json();
  assert.equal(res.status, 200, data.error || data.code);
  return data;
}

function checkHeaders(res) {
  assert.equal(res.headers.get('x-game-task-resume'), '1');
  assert.ok(res.headers.get('cache-control').toLowerCase().split(',').map(s => s.trim()).includes('no-store'));
}

async function* events(res) {
  assert.equal(res.status, 200);
  checkHeaders(res);
  let pending = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    const parts = pending.split('\n\n');
    pending = parts.pop();
    for (const frame of parts) {
      if (frame.startsWith(':')) continue;
      const [id, name, data] = frame.split('\n');
      assert.equal(name, 'event: task');
      const event = JSON.parse(data.slice(6));
      assert.equal(id, 'id: ' + event.seq);
      yield event;
    }
  }
  assert.equal(pending, '');
}

test('Game browser session resumes across API replicas behind a loopback proxy', { timeout: 240000 }, async t => {
  const { replica, send, pilot, query, member, owner, workspaceId } = await local(t);
  const [a, b] = await Promise.all([replica(), replica()]);
  a.select();
  const taskId = 'synthetic-01';
  const turn = { text: 'Build a game', requestId: taskId };
  const create = { intent: 'game', requestId: taskId, turn };
  const start = await ok(await send('?taskResume=1', create));
  const chat = '/' + start.conversation.id;
  assert.equal(start.taskId, taskId);
  const key = 'og-turn:' + start.conversation.id + ':' + taskId;
  const input = await pilot.waitForInput(key);
  const stream = (after, headers, id = taskId) => send(chat + '/events?taskId=' + id, null,
    { 'Last-Event-ID': String(after), Accept: 'text/event-stream', ...headers });
  const snapshot = (id = taskId) => send(chat + '?taskId=' + id);
  const first = events(await stream(0));
  const seen = [(await first.next()).value];
  assert.equal(seen[0].seq, 1);
  assert.equal(seen[0].terminal, false);
  await first.return();
  b.select();
  const concurrent = await Promise.all([send('?taskResume=1', create), send(chat + '/turn?taskResume=1', turn)]);
  for (const res of concurrent) assert.equal((await ok(res)).taskId, taskId);
  const otherStream = events(await stream(0));
  assert.equal((await otherStream.next()).value.seq, 1);
  await query('DELETE FROM workspace_members WHERE user_id=$1', [owner.userId]);
  for await (const frame of otherStream) assert.equal(frame.terminal, false);
  assert.equal((await stream(1)).status, 401);
  await query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'editor')", [workspaceId, owner.userId]);
  a.select();
  const toKill = events(await stream(1));
  seen.push((await toKill.next()).value);
  assert.equal(seen.at(-1).seq, 2);
  await a.stop(true);
  await assert.rejects(async () => { for await (const ignored of toKill) void ignored; }, /terminated|aborted/i);
  // Advance the dead holder's heartbeat instead of waiting for the production 45s TTL.
  await query("UPDATE agent_turns SET heartbeat_at = now() - interval '1 hour'");
  b.select();
  input.complete = true;
  for await (const event of events(await stream(seen.at(-1).seq))) seen.push(event);
  assert.deepEqual(seen.map(e => e.seq), seen.map((_, index) => index + 1));
  const last = seen.at(-1);
  assert.equal(last.terminal, true);
  assert.equal(last.conversation.state, 'idle', last.conversation.error);
  assert.equal(last.conversation.messages.at(-1).text, 'Synthetic final ✓');
  const response = await snapshot();
  checkHeaders(response);
  assert.deepEqual(await ok(response), last);
  assert.equal((await stream(last.seq)).status, 204);
  assert.ok(pilot.historyReads() > 0);
  t.diagnostic(JSON.stringify({ scenario: 'kill/reconnect', sequence: seen.map(e => e.seq),
    final: last.conversation.messages.at(-1).text, state: last.conversation.state, historyReads: pilot.historyReads() }));
  const duplicate = await ok(await send('?taskResume=1', create));
  assert.equal(duplicate.conversation.id, start.conversation.id);
  assert.equal(duplicate.taskId, taskId);
  const reordered = { requestId: taskId, text: turn.text };
  assert.equal((await ok(await send('?taskResume=1', { ...create, turn: reordered }))).taskId, taskId);
  assert.equal((await ok(await send(chat + '/turn?taskResume=1', reordered))).taskId, taskId);
  // Simulate the durable receipt of a writer that only knew the original JSON digest.
  const legacyHash = duplicate.conversation.requestReceipts.at(-1).inputHash;
  await query('UPDATE game_tasks SET input_hash=$1 WHERE task_id=$2', [legacyHash, taskId]);
  assert.equal((await ok(await send(chat + '/turn?taskResume=1', turn))).taskId, taskId);
  t.diagnostic('reordered create=200 reordered turn=200 legacy receipt=200 changed text=409');
  assert.equal((await send(chat + '/turn?taskResume=1', { ...turn, text: 'conflict' })).status, 409);
  assert.deepEqual(pilot.submitted, [key]);
  assert.deepEqual(pilot.charges, [{ requestId: key, units: 1 }]);
  t.diagnostic(JSON.stringify({ scenario: 'duplicate', submitted: pilot.submitted, charges: pilot.charges }));
  assert.equal((await stream('01')).status, 400);
  assert.equal((await stream(last.seq + 1)).status, 409);
  assert.equal((await stream(Number.MAX_SAFE_INTEGER)).status, 409);
  await query("UPDATE game_task_events SET created_at = now() - interval '25 hours' WHERE seq = 1");
  const expired = await stream(0);
  assert.equal(expired.status, 410);
  assert.equal((await expired.json()).code, 'CURSOR_EXPIRED');
  assert.deepEqual(await ok(await snapshot()), last);
  await query('DELETE FROM game_task_events WHERE seq = 3');
  assert.equal((await stream(1)).status, 409);
  const other = await member();
  assert.equal((await stream(0, { cookie: other.cookie })).status, 404);
  assert.equal((await send(chat + '?taskId=' + taskId, null, { cookie: other.cookie })).status, 404);
  assert.equal((await snapshot('unknown')).status, 404);
  await query('DELETE FROM workspace_members WHERE user_id=$1', [owner.userId]);
  assert.equal((await stream(1)).status, 401);
  await query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'editor')", [workspaceId, owner.userId]);
  await owner.logout();
  assert.equal((await stream(1)).status, 401);
  assert.equal((await snapshot()).status, 401);
  t.diagnostic('expired=410 gap=409 other=404 membership revoked=401 logout=401');
});

test('graceful drain, rolling fallback, cancellation and terminal snapshot isolation', { timeout: 180000 }, async t => {
  const { replica, send, pilot, query } = await local(t);
  const [a, b] = await Promise.all([replica(), replica()]);
  a.select();
  const taskId = 'drain:01';
  const create = { requestId: taskId, intent: 'game', turn: { requestId: taskId, text: 'Make a game' } };
  const { conversation: chat } = await ok(await send('?taskResume=1', create));
  const path = '/' + chat.id;
  const key = (id) => 'og-turn:' + chat.id + ':' + id;
  const input = await pilot.waitForInput(key(taskId));
  const subscribe = (id, after) => send(path + '/events?taskId=' + encodeURIComponent(id), null, { 'Last-Event-ID': String(after) });
  const before = events(await subscribe(taskId, 0));
  const first = (await before.next()).value;
  const draining = a.stop();
  const seen = [first];
  for await (const item of before) seen.push(item);
  await draining;
  b.select();
  input.complete = true;
  for await (const item of events(await subscribe(taskId, seen.at(-1).seq))) seen.push(item);
  assert.deepEqual(seen.map(e => e.seq), seen.map((_, index) => index + 1));
  assert.equal(seen.at(-1).conversation.state, 'idle');
  const second = { requestId: 'cancel-02', text: 'Make a game', metadata: [{ a: 1, b: 2 }, { a: 3 }] };
  const started = await ok(await send(path + '/turn?taskResume=1', second));
  assert.equal(started.taskId, second.requestId);
  await pilot.waitForInput(key(second.requestId));
  const stopped = await ok(await send(path + '/stop', {}));
  assert.equal(stopped.conversation.state, 'cancelled');
  const cancelFrames = await Array.fromAsync(events(await subscribe(second.requestId, 0)));
  assert.equal(cancelFrames.at(-1).conversation.state, 'cancelled');
  assert.equal(cancelFrames.at(-1).terminal, true);
  const original = await ok(await send(path + '?taskId=drain%3A01'));
  assert.deepEqual(original, seen.at(-1));
  const retry = metadata => send(path + '/turn?taskResume=1', { ...second, metadata });
  assert.equal((await ok(await retry([{ b: 2, a: 1 }, { a: 3 }]))).taskId, second.requestId);
  assert.equal((await retry([...second.metadata].reverse())).status, 409);
  assert.equal((await retry([{ a: 1, b: '2' }, { a: 3 }])).status, 409);
  t.diagnostic('nested reordered=200 reversed array=409 changed value type=409');
  assert.deepEqual(pilot.submitted, [key(taskId), key(second.requestId)]);
  const legacy = await replica(false);
  const old = await send(path + '/events?taskId=drain%3A01');
  assert.equal(old.headers.has('x-game-task-resume'), false);
  await old.body.cancel();
  legacy.select();
  const expected = await (await send(path)).text();
  const response = await send(path + '?taskId=drain%3A01');
  assert.equal(response.headers.has('x-game-task-resume'), false);
  assert.equal(await response.text(), expected);
  const fallback = await subscribe(taskId, 0);
  assert.equal(fallback.headers.has('x-game-task-resume'), false);
  await fallback.body.cancel();
  const replay = await ok(await send('?taskResume=1', create));
  assert.equal(replay.taskId, undefined);
  assert.equal(pilot.charges.length, 2);
  t.diagnostic(JSON.stringify({ scenario: 'drain', sequence: seen.map(e => e.seq), cancelled: cancelFrames.map(e => e.seq),
    charges: pilot.charges, disabled: 'legacy bytes match' }));
  await query('DELETE FROM agent_chats');
  assert.equal((await query('SELECT * FROM game_tasks')).rowCount, 0);
  assert.equal((await query('SELECT * FROM game_task_events')).rowCount, 0);
});

test('a failed journal write rolls back the chat, and trimming preserves an interrupted task', async t => {
  const { createPgConversationStores } = await import('../../src/services/agent-conversations.ts');
  const { db, query, replica, send, owner, workspaceId, pilot } = await local(t);
  const { chats } = createPgConversationStores(db.db, { resume: true }).forOwner({ workspaceId, userId: owner.userId });
  const id = '11111111-1111-4111-8111-111111111111';
  const taskId = 'presend';
  const inputHash = 'fixture';
  const chat = { id, title: 'Fixture', messages: [], artifacts: [], state: 'running', intent: 'game',
    engine: 'pilot', approvals: [], createdAt: 1, updatedAt: 1, requestReceipts: [{ requestId: taskId, inputHash }] };
  const save = version => chats.save(chat, { version, task: { taskId, inputHash, display: chat } });
  let version = await save(null);
  await query('ALTER TABLE game_task_events ADD CONSTRAINT fault CHECK (seq <> 2)');
  await assert.rejects(save(version));
  assert.equal((await chats.read(id)).version, version);
  assert.equal((await chats.tasks.snapshot(id, taskId)).seq, 1);
  await query('ALTER TABLE game_task_events DROP CONSTRAINT fault');
  for (let i = 0; i < 256; i++) version = await save(version);
  assert.equal((await chats.tasks.page(id, taskId, 0)).first, 2);
  assert.equal((await query('SELECT count(*)::int AS n FROM game_task_events')).rows[0].n, 256);
  (await replica()).select();
  const end = await ok(await send('/' + id + '?taskId=presend'));
  assert.equal(end.terminal, true);
  assert.equal(end.conversation.errorCode, 'INTERRUPTED');
  assert.equal(end.seq, 258);
  assert.equal(pilot.charges.length, 0);
  // A crash before replacing a previous turn's Pilot input must never adopt that input.
  const next = 'after-cancel';
  chat.requestReceipts.push({ requestId: next, inputHash });
  chat.remote = { activeInput: { sessionId: 'previous', requestId: 'og-turn:' + id + ':previous', startedAt: 1 } };
  await chats.save(chat, { version: (await chats.read(id)).version, task: { taskId: next, inputHash, display: chat } });
  const interrupted = await ok(await send('/' + id + '?taskId=' + next));
  assert.equal(interrupted.terminal, true);
  assert.equal(interrupted.conversation.errorCode, 'INTERRUPTED');
  assert.equal(interrupted.seq, 2);
  assert.equal(pilot.submitted.length, 0);
  assert.equal(pilot.charges.length, 0);
  t.diagnostic('retained previous input: INTERRUPTED, submissions=0 charges=0');
  await query('ALTER TABLE game_tasks RENAME TO unavailable');
  const outage = await send('/' + id + '?taskId=presend');
  assert.equal(outage.status, 503);
  assert.deepEqual(await outage.json(), { code: 'TASK_UNAVAILABLE' });
  t.diagnostic('rollback=atomic window=256 final=258 pre-send interruption=failed synthetic charges=0');
});
