import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { usesHostedStudioAccount } from '../utils/cloudFeatures';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { followGameTask } from './gameTaskStream';

export function gameTaskResumeEnabled() {
  return import.meta.env?.VITE_GAME_TASK_RESUME_ENABLED === '1'
    && usesHostedStudioAccount(getCachedCloudDisklessMode());
}

type Receipt = { id: string; supported: boolean; updatedAt: number };
const receipts = new Map<string, Receipt>();
const watchers = new Set<(chat: SuperAgentChat) => void>();

export function clearTaskReceipts() {
  receipts.clear();
}

// A create may finish before the conversation mounts. Retain only negotiation metadata,
// never messages or a cursor detached from the view that successfully applied it.
export function recordTaskReceipt(chat: SuperAgentChat, requestId: string, taskId?: string) {
  if ((receipts.get(chat.id)?.updatedAt ?? 0) > chat.updatedAt) return;
  receipts.delete(chat.id);
  receipts.set(chat.id, { id: requestId, supported: taskId === requestId, updatedAt: chat.updatedAt });
  if (receipts.size > 24) receipts.delete(receipts.keys().next().value!);
  notifyTaskSnapshot(chat);
}

export function notifyTaskSnapshot(chat: SuperAgentChat) {
  watchers.forEach(watch => watch(chat));
}

export function watchGameTasks(
  chatId: string,
  observeChat: (receive: (chat: SuperAgentChat) => void) => () => void,
  apply: (chat: SuperAgentChat) => void,
  initial?: SuperAgentChat,
) {
  let active: AbortController | undefined;
  let observing: (() => void) | undefined;
  let closed = false;
  let lastTask: string | undefined;
  let latest = 0;

  function close() {
    closed = true;
    watchers.delete(discover);
    active?.abort();
    observing?.();
  }

  function observe() {
    if (closed || observing || active) return;
    observing = observeChat(chat => {
      if (!closed && !active && chat.id === chatId && chat.updatedAt >= latest) {
        discover(chat);
        if (!active) apply(chat);
      }
    });
  }

  function discover(chat: SuperAgentChat) {
    if (closed || chat.id !== chatId || chat.updatedAt < latest) return;
    latest = chat.updatedAt;
    const receipt = receipts.get(chatId);
    const task = chat.requestReceipts?.at(-1)?.requestId ?? receipt?.id;
    const unsupported = receipt && receipt.id === task && !receipt.supported;
    if (unsupported || (chat.state !== 'running' && chat.state !== 'waiting')) {
      if (active && (!task || task === lastTask)) {
        active.abort();
        active = undefined;
        observe();
      }
      return;
    }
    if (!task || task === lastTask || (receipt?.id !== task && chat.intent !== 'game')) return;
    lastTask = task;
    observing?.();
    observing = undefined;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    void followGameTask(chatId, task, controller.signal, next => {
      if (closed || active !== controller) return;
      apply(next);
      latest = Math.max(latest, next.updatedAt ?? 0);
    }).then(result => {
      if (closed || active !== controller) return;
      active = undefined;
      if (result === 'stop') close();
      else observe(); // An idle chat can receive another turn, including a queued message.
    });
  }

  watchers.add(discover);
  if (initial) discover(initial);
  observe();
  return close;
}
