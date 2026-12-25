import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
import { cursorError, serveGameTask } from '../../gateway/game-task-stream.ts';
import type { GameTaskPage, GameTaskStore } from '../../src/contracts/agent-conversations.ts';
import { parseConfig } from '../../src/infra/config.ts';

function page(first: number, head: number, ...ids: number[]): GameTaskPage {
  return {
    first, seq: head, terminal: false,
    events: ids.map(seq => ({ taskId: 't', seq, terminal: false, conversation: { id: 'c', messages: [] } })),
  };
}

test('resume is off by default and enabled only by explicit cloud configuration', () => {
  const config = { AUTH_MODE: 'dev', NODE_ENV: 'test', DATABASE_URL: 'postgres://localhost/test', REDIS_URL: 'redis://localhost', MODEL_GATEWAY_MODE: 'mock' };
  assert.equal(parseConfig(config).APP_GAME_TASK_RESUME_ENABLED, false);
  assert.equal(parseConfig({ ...config, APP_GAME_TASK_RESUME_ENABLED: '1' }).APP_GAME_TASK_RESUME_ENABLED, true);
});

test('the cursor just before the retained window can resume, but a hole, expired or future cursor cannot', () => {
  assert.equal(cursorError(page(4, 6, 4, 5), 3), undefined);
  assert.equal(cursorError(page(4, 6, 4, 5), 2), 'CURSOR_EXPIRED');
  assert.equal(cursorError(page(4, 6, 4, 6), 3), 'CURSOR_GAP');
  assert.equal(cursorError(page(4, 6), 5), 'CURSOR_GAP');
  assert.equal(cursorError(page(7, 6), 6), undefined);
  assert.equal(cursorError(page(7, 6), 7), 'CURSOR_GAP');
});

class ResponseStub extends EventEmitter {
  status = 0;
  body = '';
  headersSent = false;
  writeHead(status: number) { this.status = status; this.headersSent = true; return this; }
  flushHeaders() {}
  write(data: string) { this.body += data; return true; }
  end(data = '') { this.body += data; this.emit('finish'); }
}

test('malformed Last-Event-ID is rejected before reading the journal', async () => {
  for (const cursor of ['-1', '01', '1e2', '1.2', '2,3', '9007199254740992', '']) {
    const res = new ResponseStub();
    await serveGameTask({} as GameTaskStore, 'c', 't', cursor, res as unknown as ServerResponse);
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).code, 'INVALID_CURSOR');
  }
});

test('a gap discovered after opening emits an unnumbered reset and releases the stream', async () => {
  const res = new ResponseStub();
  const store = { page: async (_chat: string, _task: string, after: number) => after ? page(1, 3, 3) : page(1, 3, 1) };
  await serveGameTask(store as GameTaskStore, 'c', 't', '0', res as unknown as ServerResponse);
  assert.equal(res.status, 200);
  assert.match(res.body, /^id: 1\nevent: task\n/);
  assert.ok(res.body.endsWith('\n\nevent: reset\ndata: {"code":"CURSOR_GAP"}\n\n'));
  assert.equal(res.listenerCount('finish'), 0);
  assert.equal(res.listenerCount('close'), 0);
});
