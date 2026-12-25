import { SUPER_AGENT_API } from '../../../shared/super-agent-shell';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { gameFetch } from '../gameHostBoundary/api';

function negotiated(response: Response) {
  return response.headers.get('X-Game-Task-Resume') === '1'
    && response.headers.get('Cache-Control')?.split(',').some(value => value.trim().toLowerCase() === 'no-store');
}

type TaskFrame = { taskId: string; seq: number; terminal: boolean; conversation: SuperAgentChat };
type Outcome = 'terminal' | 'stop' | 'legacy';

export function taskRetryDelay(attempt: number) {
  const ceiling = Math.min(30_000, 1_000 * 2 ** attempt);
  return Math.floor(ceiling * (0.5 + Math.random() / 2));
}

function backoff(attempt: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(finish, taskRetryDelay(attempt));
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

// v1 uses one JSON data line. An incomplete block at EOF must be replayed, never acknowledged.
async function* taskEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const event = /^event: ?(.*)$/m.exec(block)?.[1];
        if (event === 'reset') { yield null; return; }
        if (event !== 'task') continue;
        const data = /^data: ?(.*)$/m.exec(block)?.[1];
        let frame: TaskFrame | undefined;
        try {
          if (data) frame = JSON.parse(data);
        } catch {
          yield null; // A damaged frame requires a consistent snapshot.
          return;
        }
        yield frame && /^id: ?(.*)$/m.exec(block)?.[1] === String(frame.seq) ? frame : null;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function validFrame(frame: TaskFrame | null, chatId: string, taskId: string): frame is TaskFrame {
  const chat = frame?.conversation;
  return !!frame && frame.taskId === taskId && Number.isSafeInteger(frame.seq) && frame.seq > 0
    && chat?.id === chatId && Array.isArray(chat.messages)
    && (frame.terminal === true ? ['idle', 'failed', 'cancelled'].includes(chat.state)
      : frame.terminal === false && (chat.state === 'running' || chat.state === 'waiting'));
}

/** A single subscription owns one account, conversation and turn. Only reads are retried. */
export async function followGameTask(
  chatId: string, taskId: string, signal: AbortSignal, apply: (chat: SuperAgentChat) => void,
): Promise<Outcome> {
  const path = `${SUPER_AGENT_API}/chats/${encodeURIComponent(chatId)}`;
  const query = `?taskId=${encodeURIComponent(taskId)}`;
  let cursor = 0;
  let snapshot = false;
  let attempt = 0;
  const commit = (frame: TaskFrame) => {
    apply(frame.conversation);
    cursor = frame.seq;
    attempt = 0;
  };
  while (!signal.aborted) {
    try {
      const response = await gameFetch(path + (snapshot ? '' : '/events') + query, {
        signal, cache: 'no-store',
        headers: snapshot ? { Accept: 'application/json' } : { Accept: 'text/event-stream', 'Last-Event-ID': String(cursor) },
      });
      if (signal.aborted || !response.ok) void response.body?.cancel().catch(() => {});
      if (signal.aborted || [400, 401, 403, 404].includes(response.status)) return 'stop';
      if (!snapshot && [204, 409, 410].includes(response.status)) {
        snapshot = true;
        continue;
      }
      if (response.ok && !negotiated(response)) {
        void response.body?.cancel().catch(() => {});
        return 'legacy';
      }
      if (response.ok && snapshot) {
        const frame: TaskFrame = await response.json();
        if (signal.aborted) return 'stop';
        if (validFrame(frame, chatId, taskId)) {
          if (frame.seq !== cursor) {
            commit(frame);
            if (frame.terminal) return 'terminal';
            snapshot = false;
            continue;
          }
          // A reset can race a snapshot at the same version. Avoid a tight reset loop.
          snapshot = false;
        }
      } else if (response.ok && response.body) {
        for await (const frame of taskEvents(response.body, signal)) {
          if (signal.aborted) return 'stop';
          if (!validFrame(frame, chatId, taskId) || frame.seq > cursor + 1) {
            snapshot = true;
            break;
          }
          if (frame.seq <= cursor) continue;
          commit(frame);
          if (frame.terminal) return 'terminal';
        }
        if (snapshot) continue;
      }
    } catch (error) {
      if (signal.aborted || (error as Error)?.name === 'AbortError') return 'stop';
      // A failed read or application leaves the last committed cursor and recovery mode intact.
    }
    if (!signal.aborted) await backoff(attempt++, signal);
  }
  return 'stop';
}
