import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { pilotInputRequestId } from './cloud/pilot/turn-identity.ts';
import type { PilotTurnStore } from '../src/contracts/pilot-turns.ts';
import type { GameTaskPage, GameTaskStore } from '../src/contracts/agent-conversations.ts';
import { stripWorkflowSummaryForDisplay } from '../shared/workflow-summary.ts';
import { hasStreamingChoiceCardFence, isSuperAgentId, stripStreamingChoiceCardFence, type SuperAgentChat } from '../shared/super-agent.ts';

export function displaySnapshot(sanitize: (text: string) => string, snapshot: SuperAgentChat, isLiveTurn: boolean): SuperAgentChat {
  if (!snapshot.messages.some(msg => msg.role === 'assistant' && msg.text)) return snapshot;
  let mutated = false;
  const messages = snapshot.messages.map(msg => {
    if (msg.role !== 'assistant' || !msg.text) return msg;
    let sanitized = sanitize(msg.text);
    let streamingCard = false;
    const streaming = isLiveTurn || msg.status === 'streaming';
    if (streaming) {
      streamingCard = !msg.choiceCard && hasStreamingChoiceCardFence(sanitized);
      sanitized = stripStreamingChoiceCardFence(sanitized);
    }
    sanitized = stripWorkflowSummaryForDisplay(sanitized, streaming);
    if (sanitized === msg.text && !streamingCard) return msg;
    mutated = true;
    return { ...msg, text: sanitized, ...(streamingCard ? { choiceCardStreaming: true } : {}) };
  });
  return mutated ? { ...snapshot, messages } : snapshot;
}

export function isReplay(chat: SuperAgentChat, requestId: string, inputHash: string, taskHash?: string) {
  const previous = chat.requestReceipts?.find(receipt => receipt.requestId === requestId);
  if (!previous) return false;
  if (previous.inputHash !== inputHash && (!taskHash || (previous.taskInputHash ?? previous.inputHash) !== taskHash)) {
    throw new Error('REQUEST_ID_CONFLICT');
  }
  return true;
}

function ownsPilotInput(chat: SuperAgentChat, task: string) {
  const input = chat.remote?.activeInput;
  return (input?.originalRequestId ?? input?.requestId) === pilotInputRequestId(chat.id, task);
}

/** A cloud turn whose input Pilot may still be running: it is picked up again instead of being marked failed. */
export function pilotTurnResumable(chat: SuperAgentChat, checkTask = false): boolean {
  const receipt = checkTask && chat.intent === 'game' ? chat.requestReceipts?.at(-1) : undefined;
  if (receipt && !ownsPilotInput(chat, receipt.requestId)) return false;
  return Boolean(chat.remote?.activeInput) && (chat.state === 'running'
    || (chat.state === 'waiting' && chat.approvals?.some(item => item.singleUse)));
}

interface TaskContext {
  store(): GameTaskStore | undefined;
  read(id: string): Promise<SuperAgentChat>;
  turns(): PilotTurnStore;
  saveInterrupted(chat: SuperAgentChat, token: string): Promise<void>;
}

export class GameTaskStreams {
  private closed = false;
  private readonly streams = new Set<ServerResponse>();
  private readonly context: TaskContext;

  constructor(context: TaskContext) {
    this.context = context;
  }

  get enabled() {
    return Boolean(this.context.store());
  }

  async metadata(chatId: string, taskId: string) {
    return await this.context.store()?.receipt(chatId, taskId) ? { taskId } : {};
  }

  async serve(
    id: string, task: string, cursor: string | undefined, res: ServerResponse, resume: () => Promise<void>,
  ): Promise<boolean> {
    const tasks = this.context.store();
    if (!tasks) return false;
    if (!isSuperAgentId(id) || !/^[a-zA-Z0-9:._-]{1,200}$/.test(task)) throw new Error('CONVERSATION_NOT_FOUND');
    if (cursor === undefined) return this.readTask(tasks, id, task, cursor, res, resume);
    if (this.closed) {
      endSubscription(res);
      return true;
    }
    // Register before the first await so drain also covers the initial lookup and lease check.
    this.streams.add(res);
    try {
      return await this.readTask(tasks, id, task, cursor, res, resume);
    } finally {
      this.streams.delete(res);
    }
  }

  private async readTask(
    tasks: GameTaskStore, id: string, task: string, cursor: string | undefined, res: ServerResponse, resume: () => Promise<void>,
  ) {
    const head = await tasks.snapshot(id, task);
    if (res.destroyed || res.writableEnded) return true;
    if (head === 'legacy') return false;
    if (!head) {
      // An older writer or a receipt just before its first commit. Never downgrade an unknown ID.
      const current = await this.context.read(id);
      if (res.destroyed || res.writableEnded) return true;
      if (current.requestReceipts?.at(-1)?.requestId === task) return false;
      json(res, 404, { code: 'TASK_NOT_FOUND' });
      return true;
    }
    const reconcile = async () => {
      // The first snapshot may still contain a previous input. Recheck the current receipt
      // on each heartbeat because the writer may have recorded the new input since then.
      const chat = await this.context.read(id);
      if (res.destroyed || res.writableEnded || chat.requestReceipts?.at(-1)?.requestId !== task) return;
      if (ownsPilotInput(chat, task)) return resume();
      if (chat.errorCode !== 'INTERRUPTED' || chat.state !== 'failed') return;
      // The process died before recording a Pilot input. Persist the existing interruption state
      // under a fresh fence and the version read above. Never submit a replacement input.
      const turns = this.context.turns();
      const token = randomUUID();
      if (!await turns.hold(id, token)) return;
      try {
        await this.context.saveInterrupted(chat, token);
      } finally {
        await turns.release(id, token);
      }
    };
    if (!head.terminal) await reconcile();
    if (res.destroyed || res.writableEnded) return true;
    return serveGameTask(tasks, id, task, cursor, res, reconcile);
  }

  close() {
    this.closed = true;
    for (const res of this.streams) endSubscription(res);
    this.streams.clear();
  }
}

const headers = { 'X-Game-Task-Resume': '1', 'Cache-Control': 'no-store' };
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};

function endSubscription(res: ServerResponse) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) res.end();
  else json(res, 503, { code: 'TASK_UNAVAILABLE' });
}

export function cursorError(page: GameTaskPage, after: number) {
  if (after < page.first - 1) return 'CURSOR_EXPIRED';
  if (after > page.seq || (after < page.seq && !page.events.length)
    || page.events.some((event, index) => event.seq !== after + index + 1)) return 'CURSOR_GAP';
}

/** Returns false only for a chat written by a legacy replica, before any headers were sent. */
export async function serveGameTask(
  store: GameTaskStore, chat: string, task: string, cursor: string | undefined, res: ServerResponse,
  reconcile?: () => Promise<void>,
): Promise<boolean> {
  if (cursor === undefined) {
    const snapshot = await store.snapshot(chat, task);
    if (snapshot === 'legacy') return false;
    json(res, snapshot ? 200 : 404, snapshot ?? { code: 'TASK_NOT_FOUND' });
    return true;
  }
  let after = Number(cursor);
  if (!/^(0|[1-9][0-9]*)$/.test(cursor) || !Number.isSafeInteger(after)) {
    json(res, 400, { code: 'INVALID_CURSOR' });
    return true;
  }
  const abort = new AbortController();
  const close = () => abort.abort();
  res.once('close', close);
  res.once('finish', close);
  try {
    let heartbeat = Date.now();
    while (!res.destroyed && !res.writableEnded) {
      const page = await store.page(chat, task, after);
      if (res.destroyed || res.writableEnded) break;
      if (!page || page === 'legacy') {
        if (res.headersSent) res.end();
        else if (page === 'legacy') return false;
        else json(res, 404, { code: 'TASK_NOT_FOUND' });
        break;
      }
      const code = cursorError(page, after);
      if (code) {
        if (res.headersSent) res.end(`event: reset\ndata: ${JSON.stringify({ code })}\n\n`);
        else json(res, code === 'CURSOR_EXPIRED' ? 410 : 409, { code });
        break;
      }
      if (!res.headersSent) {
        if (page.terminal && after === page.seq) {
          res.writeHead(204, headers).end();
          break;
        }
        res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
      }
      for (const event of page.events) {
        if (res.destroyed || res.writableEnded) return true;
        if (!res.write(`id: ${event.seq}\nevent: task\ndata: ${JSON.stringify(event)}\n\n`)) {
          await once(res, 'drain', { signal: abort.signal });
        }
        after = event.seq;
        heartbeat = Date.now();
      }
      if (after < page.seq) continue;
      if (page.terminal) {
        res.end();
        break;
      }
      if (Date.now() - heartbeat >= 15_000) {
        await reconcile?.();
        if (res.destroyed || res.writableEnded) break;
        res.write(': keepalive\n\n');
        heartbeat = Date.now();
      }
      await delay(250, undefined, { signal: abort.signal });
    }
  } catch (error) {
    if (!res.headersSent && !abort.signal.aborted) throw error;
    if (!res.destroyed && !res.writableEnded) res.end();
  } finally {
    res.off('close', close);
    res.off('finish', close);
  }
  return true;
}
