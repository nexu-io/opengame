import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SuperAgentConversations } from '../gateway/super-agent.ts';
import { fixture } from './fixtures.ts';

type Internals = {
  active: Map<string, unknown>;
  starting: Set<string>;
  turns: { heldElsewhere: (id: string) => Promise<boolean> };
  createChat: (...args: unknown[]) => Promise<unknown>;
};

const runtime = { origin: 'http://127.0.0.1:4173', phase1: () => { throw new Error('not used'); } } as never;

function firstTurn(requestId: string) {
  return { requestId, text: 'Make a platformer', attachments: [] };
}

describe('creating a conversation together with its first message (OPEND-6641)', () => {
  it('keeps no conversation when the first message is refused by the running-conversation limit', () => fixture(async store => {
    const service = new SuperAgentConversations(store);
    const internals = service as unknown as Internals;
    for (let index = 0; index < 5; index += 1) internals.active.set(`busy-${index}`, {});

    await assert.rejects(
      service.createAndStart({ engine: 'codex', requestId: 'first-send-limit' }, firstTurn('first-send-limit'), runtime),
      /Finish an active conversation before starting another/,
    );

    assert.deepEqual(await service.list(), [], 'the refused send leaves no empty conversation');
  }));

  it('deletes the conversation when its first message is rejected before it starts', () => fixture(async store => {
    const service = new SuperAgentConversations(store);

    await assert.rejects(
      service.createAndStart({ engine: 'codex' }, { requestId: 'first-send-empty', text: '   ', attachments: [] }, runtime),
      /message/,
    );

    assert.deepEqual(await service.list(), []);
  }));

  it('writes no conversation for a malformed first message', () => fixture(async store => {
    const service = new SuperAgentConversations(store);
    const internals = service as unknown as Internals;
    let writes = 0;
    const createChat = internals.createChat.bind(service);
    internals.createChat = (...args) => { writes += 1; return createChat(...args); };

    await assert.rejects(
      service.createAndStart({ engine: 'codex' }, { requestId: 'first-send-bad', text: '' } as never, runtime),
      /message/,
    );

    assert.equal(writes, 0);
  }));

  it('keeps the conversation when another process may be starting its turn', () => fixture(async store => {
    const service = new SuperAgentConversations(store);
    const internals = service as unknown as Internals;
    internals.turns.heldElsewhere = async () => true;

    await assert.rejects(
      service.createAndStart({ engine: 'codex', requestId: 'first-send-elsewhere' }, firstTurn('first-send-elsewhere'), runtime),
      /running in another window/,
    );

    assert.equal((await service.list()).length, 1, 'a turn held by another process is not deleted under it');
  }));

  it('leaves the conversation alone while an earlier attempt of the same request is still starting it', () => fixture(async store => {
    const service = new SuperAgentConversations(store);
    const internals = service as unknown as Internals;
    const created = await service.create({ engine: 'codex', requestId: 'first-send-retry' });
    internals.starting.add(created.id);

    await assert.rejects(
      service.createAndStart({ engine: 'codex', requestId: 'first-send-retry' }, firstTurn('first-send-retry'), runtime),
      /already working/,
    );

    internals.starting.delete(created.id);
    const kept = await service.get(created.id);
    assert.equal(kept.id, created.id, 'the retry does not delete the conversation the first attempt is starting');
  }));

  it('keeps a conversation that already holds messages when a later first-send attempt fails', () => fixture(async store => {
    const service = new SuperAgentConversations(store);
    const internals = service as unknown as Internals;
    const created = await service.create({ engine: 'codex', requestId: 'first-send-kept' });
    const chat = await service.get(created.id);
    chat.messages.push({ id: 'user-1', role: 'user', text: 'Earlier message', createdAt: Date.now(), status: 'completed' });
    await (service as unknown as { changeChat: (id: string, change: (chat: typeof created) => void) => Promise<unknown> })
      .changeChat(created.id, current => { current.messages = chat.messages; });
    for (let index = 0; index < 5; index += 1) internals.active.set(`busy-${index}`, {});

    await assert.rejects(
      service.createAndStart({ engine: 'codex', requestId: 'first-send-kept' }, firstTurn('first-send-other'), runtime),
      /Finish an active conversation/,
    );

    const kept = await service.get(created.id);
    assert.equal(kept.messages.length, 1);
  }));
});
