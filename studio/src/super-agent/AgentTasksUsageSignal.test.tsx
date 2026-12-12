// @vitest-environment happy-dom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanupMounted, mountHost } from '../components/ui/mountHost.testHelpers';
import { USAGE_CHANGED_EVENT } from '../motion/usageSignal';
import { AgentTasksProvider } from './AgentTasksContext';

const chat = (state: string, updatedAt: number) => ({ id: 'background', title: 'Background run', engine: 'codex', permissionMode: 'default', createdAt: 1, updatedAt, state, messages: [], artifacts: [], approvals: [] });
const client = vi.hoisted(() => ({ state: 'running', updatedAt: 2 }));
vi.mock('./superAgentClient', async importOriginal => ({
  ...(await importOriginal<typeof import('./superAgentClient')>()),
  deleteSuperAgentChat: vi.fn(),
  dismissExternalSuperAgentTask: vi.fn(),
  getSuperAgentChat: vi.fn(async () => ({ conversation: chat(client.state, client.updatedAt) })),
  listSuperAgentChats: vi.fn(async () => ({ conversations: [{ ...chat('running', 1), messages: undefined, artifacts: undefined, approvals: undefined }], externalTasks: [] })),
  peekCachedSuperAgentChatList: () => undefined,
  peekCachedSuperAgentExternalTasks: () => undefined,
  prefetchSuperAgentChat: vi.fn(),
  updateSuperAgentChat: vi.fn(),
}));

let signals = 0;
const onUsage = () => { signals++; };
beforeEach(() => {
  vi.useFakeTimers();
  signals = 0;
  window.addEventListener(USAGE_CHANGED_EVENT, onUsage);
});
afterEach(() => {
  cleanupMounted();
  window.removeEventListener(USAGE_CHANGED_EVENT, onUsage);
  vi.useRealTimers();
});

it('signals usage when a run in another conversation ends, without the conversation open', async () => {
  mountHost(<AgentTasksProvider activeChatId={null}><div /></AgentTasksProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  client.state = 'running'; client.updatedAt = 2;
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(signals).toBe(0);
  client.state = 'idle'; client.updatedAt = 3;
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(signals).toBe(1);
});
