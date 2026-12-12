// A conversation view applies the patches the server streams while a turn runs, and subscribes again when it
// missed an event (OPEND-6160).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { chatStreamUpdate } from '../../../shared/super-agent-stream';
import { clearSuperAgentCache, peekCachedSuperAgentChat, subscribeSuperAgentChat } from './superAgentClient';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { setPrivateSwrIdentity } from '../motion/swrCache';
import { setClientCacheOverrideForTest } from '../utils/clientCacheMode';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  readyState = 0;
  onerror: (() => void) | null = null;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: string, lastEventId: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data, lastEventId } as MessageEvent);
  }
}

const chat = (reply: string, updatedAt: number) => ({
  id: 'chat-1', title: 'Snake', state: 'running', updatedAt, engine: 'pilot', artifacts: [], approvals: [],
  messages: [
    { id: 'm0', role: 'user', text: 'Make a snake game', createdAt: 0, status: 'completed' },
    { id: 'm1', role: 'assistant', text: reply, createdAt: 1, status: 'streaming' },
  ],
}) as unknown as SuperAgentChat;

describe('conversation stream', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('applies patches to the conversation and subscribes again after a missed event', () => {
    const shown: SuperAgentChat[] = [];
    const unsubscribe = subscribeSuperAgentChat('chat-1', next => shown.push(next));
    const source = FakeEventSource.instances[0];

    const one = chatStreamUpdate(undefined, chat('Buil', 1), '1');
    source.emit('chat', one.update.data, '1');
    const two = chatStreamUpdate(one.state, chat('Building', 2), '2');
    expect(two.update.event).toBe('chat-patch');
    source.emit('chat-patch', two.update.data, '2');
    expect(shown.at(-1)).toEqual(chat('Building', 2));

    // Event 3 never arrived; the patch for event 4 does not apply to what the view holds.
    const three = chatStreamUpdate(two.state, chat('Building the', 3), '3');
    const four = chatStreamUpdate(three.state, chat('Building the game', 4), '4');
    source.emit('chat-patch', four.update.data, '4');
    expect(shown).toHaveLength(2);
    expect(source.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);

    unsubscribe();
    expect(FakeEventSource.instances[1].closed).toBe(true);
  });

  it('retires the unscoped startup stream when the cache identity is established', () => {
    setCachedCloudDisklessMode(true);
    setPrivateSwrIdentity(null);
    setClientCacheOverrideForTest(true);
    clearSuperAgentCache();
    const shown = vi.fn();
    const onError = vi.fn();
    const unsubscribe = subscribeSuperAgentChat('chat-1', shown, onError);
    try {
      const source = FakeEventSource.instances[0];
      const initial = chatStreamUpdate(undefined, chat('Building', 1), '1');
      setPrivateSwrIdentity({ userId: 'test-user', workspaceId: 'test-workspace' });
      // The scope was unresolved when this same-account test subscription opened.
      // It must not seed a response into the newly established scope or reconnect.
      source.emit('chat', initial.update.data, '1');
      source.emit('chat-patch', chatStreamUpdate(initial.state, chat('Building the game', 2), '2').update.data, '2');
      source.onerror?.();
      expect(source.closed).toBe(true);
      expect(shown).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(peekCachedSuperAgentChat('chat-1')).toBeUndefined();
      expect(FakeEventSource.instances).toHaveLength(1);
    } finally {
      unsubscribe();
      setClientCacheOverrideForTest(null);
      setPrivateSwrIdentity(null);
      setCachedCloudDisklessMode(null);
      clearSuperAgentCache();
    }
  });

  describe('a stream the server ended with an error status (OPEND-6672)', () => {
    const conversationResponse = (status: number) =>
      new Response(JSON.stringify(status === 200 ? { conversation: chat('Building', 1) } : { error: 'nope' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const failClosed = (source: FakeEventSource) => {
      source.readyState = 2;
      source.onerror?.();
    };

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('subscribes again once the server answers, backing off while it does not', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(conversationResponse(503))
        .mockResolvedValueOnce(conversationResponse(200));
      vi.stubGlobal('fetch', fetchMock);
      const onError = vi.fn();
      const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), onError);

      failClosed(FakeEventSource.instances[0]);
      expect(onError).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(FakeEventSource.instances).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(FakeEventSource.instances).toHaveLength(2);
      expect(FakeEventSource.instances[1].url).toBe(FakeEventSource.instances[0].url);

      unsubscribe();
      expect(FakeEventSource.instances[1].closed).toBe(true);
    });

    it('does not subscribe again to a conversation that is gone or no longer readable', async () => {
      for (const status of [401, 403, 404]) {
        FakeEventSource.instances = [];
        const fetchMock = vi.fn().mockResolvedValue(conversationResponse(status));
        vi.stubGlobal('fetch', fetchMock);
        const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), vi.fn());

        failClosed(FakeEventSource.instances[0]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(FakeEventSource.instances).toHaveLength(1);
        unsubscribe();
      }
    });

    // OPEND-6849: reopening keeps going; the subscriber is only told once per outage.
    it('signals exhaustion once when reopening backs off to its slowest delay, and again after a recovery', async () => {
      const fetchMock = vi.fn().mockResolvedValue(conversationResponse(503));
      vi.stubGlobal('fetch', fetchMock);
      const onExhausted = vi.fn();
      const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), vi.fn(), onExhausted);

      failClosed(FakeEventSource.instances[0]);
      // Delays 1, 2, 4, 8 and 16 seconds stay under the 30-second cap.
      await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 8_000);
      expect(onExhausted).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(16_000);
      expect(onExhausted).toHaveBeenCalledTimes(1);
      expect(onExhausted).toHaveBeenCalledWith({ attempts: 6, reason: 'retry_budget' });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(onExhausted).toHaveBeenCalledTimes(1);
      // Retrying did not stop.
      expect(fetchMock.mock.calls.length).toBeGreaterThan(6);

      // A delivered event ends the outage; the next outage is told again.
      fetchMock.mockResolvedValue(conversationResponse(200));
      await vi.advanceTimersByTimeAsync(30_000);
      const reopened = FakeEventSource.instances.at(-1)!;
      reopened.emit('chat', chatStreamUpdate(undefined, chat('Building', 1), '1').update.data, '1');
      fetchMock.mockResolvedValue(conversationResponse(503));
      failClosed(reopened);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(onExhausted).toHaveBeenCalledTimes(2);
      unsubscribe();
    });

    it('signals exhaustion with the status when it stops reopening a conversation that is gone', async () => {
      const fetchMock = vi.fn().mockResolvedValue(conversationResponse(404));
      vi.stubGlobal('fetch', fetchMock);
      const onExhausted = vi.fn();
      const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), vi.fn(), onExhausted);
      failClosed(FakeEventSource.instances[0]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onExhausted).toHaveBeenCalledExactlyOnceWith({ attempts: 1, httpStatus: 404, reason: 'access_lost' });
      unsubscribe();
    });

    it('does not signal exhaustion for a stream the browser retries by itself', async () => {
      const onExhausted = vi.fn();
      const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), vi.fn(), onExhausted);
      for (let index = 0; index < 20; index += 1) FakeEventSource.instances[0].onerror?.();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(onExhausted).not.toHaveBeenCalled();
      unsubscribe();
    });

    it('leaves a stream the browser is still retrying alone, and stops retrying after unsubscribe', async () => {
      const fetchMock = vi.fn().mockResolvedValue(conversationResponse(200));
      vi.stubGlobal('fetch', fetchMock);
      const unsubscribe = subscribeSuperAgentChat('chat-1', vi.fn(), vi.fn());

      FakeEventSource.instances[0].onerror?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock).not.toHaveBeenCalled();

      failClosed(FakeEventSource.instances[0]);
      unsubscribe();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(FakeEventSource.instances).toHaveLength(1);
    });
  });
});
