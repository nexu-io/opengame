// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { USAGE_CHANGED_EVENT } from '../motion/usageSignal';
import { startSuperAgentTurn, subscribeSuperAgentChat } from './superAgentClient';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, (event: MessageEvent) => void>();
  onerror: (() => void) | null = null;
  constructor(public url: string) { FakeEventSource.last = this; }
  addEventListener(type: string, listener: (event: MessageEvent) => void) { this.listeners.set(type, listener); }
  close() {}
  emit(state: string) { this.listeners.get('chat')?.({ data: JSON.stringify({ id: 'chat-1', state, messages: [], artifacts: [], approvals: [] }) } as MessageEvent); }
}

let signals = 0;
const onUsage = () => { signals++; };
beforeEach(() => {
  signals = 0;
  window.addEventListener(USAGE_CHANGED_EVENT, onUsage);
  vi.stubGlobal('EventSource', FakeEventSource);
});
afterEach(() => {
  window.removeEventListener(USAGE_CHANGED_EVENT, onUsage);
  vi.unstubAllGlobals();
});

it('signals usage once when a streamed run stops running, not on every frame', () => {
  const unsubscribe = subscribeSuperAgentChat('chat-1', () => {});
  const source = FakeEventSource.last!;
  source.emit('idle');
  source.emit('running');
  source.emit('running');
  source.emit('running');
  expect(signals).toBe(0);
  source.emit('idle');
  expect(signals).toBe(1);
  source.emit('idle');
  expect(signals).toBe(1);
  source.emit('running');
  source.emit('failed');
  expect(signals).toBe(2);
  unsubscribe();
});

it('signals usage after a turn is accepted', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ conversation: { id: 'chat-1', state: 'running', messages: [], artifacts: [], approvals: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  await startSuperAgentTurn('chat-1', { prompt: 'make a game' } as Parameters<typeof startSuperAgentTurn>[1]);
  expect(signals).toBe(1);
});
