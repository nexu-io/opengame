import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
import { GameTaskStreams } from '../../gateway/game-task-stream.ts';
import type { GameTaskStore } from '../../src/contracts/agent-conversations.ts';
import type { SuperAgentChat } from '../../shared/super-agent.ts';

const id = '11111111-1111-4111-8111-111111111111';
const task = 'next';
const expected = 'og-turn:' + id + ':' + task;

class ResponseStub extends EventEmitter {
  status = 0;
  headers: Record<string, string> = {};
  headersSent = false;
  writableEnded = false;
  writeHead(status: number, headers: Record<string, string>) {
    assert.equal(this.headersSent, false);
    this.status = status;
    this.headers = headers;
    this.headersSent = true;
    return this;
  }
  end() {
    assert.equal(this.writableEnded, false);
    this.writableEnded = true;
    this.emit('finish');
  }
}

function fixture(requestId: string, originalRequestId?: string) {
  const conversation = {
    id, title: 'Synthetic', state: 'running', engine: 'pilot', permissionMode: 'auto', createdAt: 1, updatedAt: 1,
    messages: [], approvals: [], artifacts: [], requestReceipts: [{ requestId: task, inputHash: 'hash' }],
    remote: { activeInput: { requestId, originalRequestId, sessionId: 'fixture', startedAt: 1 } },
  } satisfies SuperAgentChat;
  const store: GameTaskStore = {
    snapshot: async () => ({ taskId: task, conversation, seq: 1, terminal: false }),
    receipt: async () => 'hash',
    page: async () => ({ first: 1, seq: 1, terminal: true, events: [] }),
  };
  let resumes = 0;
  const streams = new GameTaskStreams({
    store: () => store,
    read: async () => conversation,
    turns: () => assert.fail('a live turn must keep its lease'),
    saveInterrupted: async () => assert.fail('a live turn must not be interrupted'),
  });
  const serve = (res: ResponseStub) => streams.serve(id, task, '1', res as unknown as ServerResponse, async () => { resumes++; });
  return { serve, store, streams, resumes: () => resumes };
}

test('reconciliation resumes only the current Pilot request or its policy replacement', async () => {
  for (const [request, original, count] of [
    [expected, undefined, 1], ['replacement', expected, 1], ['og-turn:' + id + ':previous', undefined, 0],
    ['replacement', 'og-turn:' + id + ':previous', 0],
  ] as const) {
    const f = fixture(request, original);
    const res = new ResponseStub();
    assert.equal(await f.serve(res), true);
    assert.equal(f.resumes(), count);
    assert.equal(res.status, 204);
  }
});

test('drain during a task read and subsequent subscriptions return a negotiated retry', async () => {
  for (const stage of ['snapshot', 'page']) {
    const f = fixture(expected);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const block = async () => { started.resolve(); await release.promise; };
    if (stage === 'page') {
      const page = f.store.page;
      f.store.page = async (...args) => { await block(); return page(...args); };
    } else {
      const snapshot = f.store.snapshot;
      f.store.snapshot = async (...args) => { await block(); return snapshot(...args); };
    }
    const pending = new ResponseStub();
    const first = f.serve(pending);
    await started.promise;
    f.streams.close();
    release.resolve();
    assert.equal(await first, true);
    const after = new ResponseStub();
    assert.equal(await f.serve(after), true);
    for (const res of [pending, after]) {
      assert.equal(res.status, 503);
      assert.equal(res.headers['X-Game-Task-Resume'], '1');
      assert.ok(res.headers['Cache-Control'].split(',').some(item => item.trim() === 'no-store'));
      assert.ok(res.writableEnded);
    }
    assert.equal(f.resumes(), stage === 'snapshot' ? 0 : 1);
  }
});
