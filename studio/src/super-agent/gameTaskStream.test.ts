import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { followGameTask, taskRetryDelay } from './gameTaskStream';
import * as tasks from './gameTaskSubscription';
import {
  clearSuperAgentCache, createSuperAgentChat, getSuperAgentChat, startSuperAgentTurn, stopSuperAgentChat, subscribeSuperAgentChat,
} from './superAgentClient';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { setPrivateSwrIdentity } from '../motion/swrCache';

const chatId = 'chat-1';
const taskId = 'turn/1 +';
const headers = { 'X-Game-Task-Resume': '1', 'Cache-Control': 'no-store' };
const frame = (seq: number, terminal = false, id = taskId) => ({
  seq, terminal, taskId: id,
  conversation: {
    id: chatId, intent: 'game', engine: 'pilot', title: 'Race', updatedAt: seq,
    state: terminal ? 'idle' : 'running', artifacts: [], messages: [], requestReceipts: [{ requestId: id, inputHash: '' }],
  } as unknown as SuperAgentChat,
});
const event = (seq: number, terminal = false, id = taskId) =>
  `id: ${seq}\nevent: task\ndata: ${JSON.stringify(frame(seq, terminal, id))}\n\n`;
const stream = (data: string) => new Response(data, { headers });
const fetchMock = vi.fn<typeof fetch>();
const cursor = (index: number) => new Headers(fetchMock.mock.calls[index][1]?.headers).get('Last-Event-ID');
const shown = vi.fn<(next: SuperAgentChat) => void>();
const follow = (signal = new AbortController().signal) => followGameTask(chatId, taskId, signal, shown);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock.mockReset());
  shown.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearSuperAgentCache();
});

describe('Game task replay', () => {
  it('jitters exponential delays with a thirty second cap', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    expect([0, 1, 2, 9].map(taskRetryDelay)).toEqual([500, 1000, 2000, 15000]);
    random.mockReturnValue(0.99999);
    expect([0, 1, 2, 9].map(taskRetryDelay)).toEqual([999, 1999, 3999, 29999]);
  });

  it('replays after interrupted UTF-8 chunks and ignores duplicate sequences across connections', async () => {
    const bytes = new TextEncoder().encode((': ping\n\n' + event(1) + event(2).slice(0, -1)).replace('Race', '峡谷').replaceAll('\n', '\r\n'));
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }), { headers })).mockResolvedValueOnce(stream(event(1) + event(2) + event(2) + event(3, true) + event(4)));
    const result = follow();
    await vi.runAllTimersAsync();
    expect(await result).toBe('terminal');
    expect(shown.mock.calls.map(([chat]) => chat.updatedAt)).toEqual([1, 2, 3]);
    expect(shown.mock.calls[0][0].title).toBe('峡谷');
    expect([cursor(0), cursor(1)]).toEqual(['0', '1']);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/cloud-api/super-agent/chats/chat-1/events?taskId=turn%2F1%20%2B'));
  });

  it('acknowledges a sequence only after application succeeds', async () => {
    shown.mockImplementationOnce(() => { throw new Error('interrupted apply'); });
    fetchMock.mockResolvedValueOnce(stream(event(1))).mockResolvedValueOnce(stream(event(1) + event(2, true)));
    const result = follow();
    await vi.runAllTimersAsync();
    expect(await result).toBe('terminal');
    expect([cursor(0), cursor(1)]).toEqual(['0', '0']);
  });

  it.each([204, 409, 410, 'reset', 'gap', 'wrong task', 'wrong chat', 'bad id'])('reads the snapshot before resuming after %s', async cause => {
    const reset = 'event: reset\ndata: {"code":"CURSOR_GAP"}\n\n';
    const first = typeof cause === 'number' ? new Response(null, { status: cause })
      : stream(cause === 'reset' ? reset : cause === 'gap' ? event(2) : cause === 'wrong task' ? event(1, false, 'other')
        : cause === 'wrong chat' ? event(1).replace(chatId, 'other') : event(1).replace('id: 1', 'id: 01'));
    fetchMock.mockResolvedValueOnce(first)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(frame(6), { headers }))
      .mockResolvedValueOnce(stream(event(6) + event(7, true)));
    const result = follow();
    await vi.runAllTimersAsync();
    expect(await result).toBe('terminal');
    expect(fetchMock.mock.calls.slice(1, 3).map(([url]) => url)).toEqual(Array(2).fill('/cloud-api/super-agent/chats/chat-1?taskId=turn%2F1%20%2B'));
    expect([cursor(0), cursor(1), cursor(2), cursor(3)]).toEqual(['0', null, null, '6']);
    expect(shown.mock.calls.map(([chat]) => chat.updatedAt)).toEqual([6, 7]);
  });

  it.each(['no-store, no-transform', 'private, no-store', 'private, NO-STORE '])('accepts gateway cache directives %s', async value => {
    const forwarded = { ...headers, 'Cache-Control': value };
    fetchMock.mockResolvedValueOnce(new Response(event(1) + event(3), { headers: forwarded }))
      .mockResolvedValueOnce(Response.json(frame(4, true), { headers: forwarded }));
    expect(await follow()).toBe('terminal');
    expect(shown.mock.calls.map(([chat]) => chat.updatedAt)).toEqual([1, 4]);
  });

  it('rejects similar cache directive names', async () => {
    fetchMock.mockResolvedValueOnce(new Response(event(1, true), { headers: { ...headers, 'Cache-Control': 'x-no-store' } }));
    expect(await follow()).toBe('legacy');
    expect(shown).not.toHaveBeenCalled();
  });

  it('retries the snapshot when its consumer throws and does not acknowledge the failed replacement', async () => {
    shown.mockImplementationOnce(() => { throw new Error('apply failed'); });
    fetchMock.mockResolvedValueOnce(stream(event(5)))
      .mockResolvedValueOnce(Response.json(frame(6), { headers }))
      .mockResolvedValueOnce(Response.json(frame(7, true), { headers }));
    const result = follow();
    await vi.runAllTimersAsync();
    expect(await result).toBe('terminal');
    expect([cursor(0), cursor(1), cursor(2)]).toEqual(['0', null, null]);
  });

  it('stops after a terminal snapshot', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 410 })).mockResolvedValueOnce(Response.json(frame(8, true), { headers }));
    expect(await follow()).toBe('terminal');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404])('does not retry after %i', async status => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status }));
    expect(await follow()).toBe('stop');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the unnegotiated response before falling back to the old stream', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    expect(await follow()).toBe('legacy');
    expect(cancel).toHaveBeenCalledOnce();
    expect(shown).not.toHaveBeenCalled();
  });
});

class ChatSource {
  static instances: ChatSource[] = [];
  close = vi.fn();
  constructor(readonly url: string) { ChatSource.instances.push(this); }
  listeners = new Map<string, (event: Partial<MessageEvent>) => void>();
  addEventListener(name: string, handler: (event: Partial<MessageEvent>) => void) { this.listeners.set(name, handler); }
  emit(chat: SuperAgentChat) { this.listeners.get('chat')?.({ data: JSON.stringify(chat), lastEventId: '91' }); }
}

describe('Game task negotiation', () => {
  beforeEach(() => {
    ChatSource.instances = [];
    vi.stubGlobal('EventSource', ChatSource);
    setCachedCloudDisklessMode(true);
    setPrivateSwrIdentity({ userId: 'user', workspaceId: 'space' });
  });
  afterEach(() => {
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
  });
  const turn = { text: 'Build', requestId: taskId };
  const conversation = frame(1).conversation;

  it('keeps the original POST and EventSource with the default flag', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ conversation, turnStarted: true }));
    await createSuperAgentChat({ intent: 'game', turn });
    const close = subscribeSuperAgentChat(chatId, shown);
    ChatSource.instances[0].emit(conversation);
    expect(fetchMock.mock.calls).toEqual([['/cloud-api/super-agent/chats', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intent: 'game', turn }),
    }]]);
    expect(ChatSource.instances[0].url).toBe('/cloud-api/super-agent/chats/chat-1/events');
    expect(shown).toHaveBeenCalledWith(conversation);
    close();
  });

  it('negotiates the initial turn once and stays on the original stream when taskId is absent', async () => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(Response.json({ conversation, turnStarted: true }));
    await createSuperAgentChat({ intent: 'game', turn });
    const close = subscribeSuperAgentChat(chatId, shown);
    ChatSource.instances[0].emit(conversation);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('/cloud-api/super-agent/chats?taskResume=1');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ intent: 'game', turn, requestId: taskId });
    expect(shown).toHaveBeenCalledWith(conversation);
    close();
  });

  it('uses the chat read to discover a running task and stops retrying on a fresh terminal read', async () => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(Response.json({ conversation }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ conversation: frame(3, true).conversation }));
    const close = subscribeSuperAgentChat(chatId, shown);
    await getSuperAgentChat(chatId, { fresh: true });
    expect(cursor(1)).toBe('0');
    expect(ChatSource.instances[0].close).toHaveBeenCalledOnce();
    await getSuperAgentChat(chatId, { fresh: true });
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    close();
  });

  it('returns to legacy delivery once without reinterpreting its IDs during a rollout', async () => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(new Response('event: chat\n\n'));
    const close = subscribeSuperAgentChat(chatId, shown);
    ChatSource.instances[0].emit(conversation);
    await vi.advanceTimersByTimeAsync(0);
    ChatSource.instances[1].emit(conversation);
    ChatSource.instances[1].emit(frame(2, true).conversation);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(shown.mock.calls.map(([chat]) => chat.updatedAt)).toEqual([1, 2]);
    close();
  });

  it('discovers queued turns on the same chat and starts each cursor at zero', async () => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(stream(event(1) + event(2, true)))
      .mockResolvedValueOnce(stream(event(1, true, 'second').replace('"updatedAt":1', '"updatedAt":4')));
    const close = subscribeSuperAgentChat(chatId, shown);
    ChatSource.instances[0].emit(conversation);
    await vi.advanceTimersByTimeAsync(0);
    ChatSource.instances[1].emit(frame(3, false, 'second').conversation);
    await vi.advanceTimersByTimeAsync(0);
    expect([cursor(0), cursor(1)]).toEqual(['0', '0']);
    expect(shown.mock.calls.map(([chat]) => chat.updatedAt)).toEqual([1, 2, 4]);
    close();
  });

  it.each(['pending read', 'backoff'])('aborts on logout during %s', async phase => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(phase === 'backoff' ? new Response(null, { status: 502 })
      : new Response(new ReadableStream({ cancel }), { headers }));
    const close = subscribeSuperAgentChat(chatId, shown);
    ChatSource.instances[0].emit(conversation);
    await vi.advanceTimersByTimeAsync(0);
    setPrivateSwrIdentity(null);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    if (phase === 'pending read') expect(cancel).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(shown).not.toHaveBeenCalled();
    close();
  });

  it('sends stop once and cancels a pending retry without resubmitting the turn', async () => {
    vi.spyOn(tasks, 'gameTaskResumeEnabled').mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(Response.json({ conversation, taskId }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json({ conversation: { ...conversation, state: 'cancelled', updatedAt: 2 } }));
    const close = subscribeSuperAgentChat(chatId, shown);
    await startSuperAgentTurn(chatId, turn);
    await vi.advanceTimersByTimeAsync(0);
    await stopSuperAgentChat(chatId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
      ['/cloud-api/super-agent/chats/chat-1/turn?taskResume=1', 'POST'],
      ['/cloud-api/super-agent/chats/chat-1/events?taskId=turn%2F1%20%2B', 'GET'],
      ['/cloud-api/super-agent/chats/chat-1/stop', 'POST'],
    ]);
    close();
  });
});
