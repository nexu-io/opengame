import { SUPER_AGENT_API } from '../../../shared/super-agent-shell';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { applyChatPatch, type SuperAgentChatPatch } from '../../../shared/super-agent-stream';
import { createGameEventSource, onGameApiDispose } from '../gameHostBoundary/api';

/** `EventSource.CLOSED`: the browser will not reconnect this stream by itself. */
const EVENT_SOURCE_CLOSED = 2;
const STREAM_REOPEN_BASE_MS = 1_000;
const STREAM_REOPEN_MAX_MS = 30_000;

export function subscribeLegacyChat(
  id: string,
  onChat: (chat: SuperAgentChat) => void,
  onError: (() => void) | undefined,
  isOwner: () => boolean,
  subscribeOwner: (listener: () => void) => () => void,
  probe: () => Promise<unknown>,
): () => void {
  let source: EventSource;
  let current: SuperAgentChat | null = null;
  /** The SSE ID of the event `current` came from; a patch applies only to that state. */
  let currentEventId = '';
  let closed = false;
  let reopenTimer: ReturnType<typeof setTimeout> | null = null;
  let reopenAttempt = 0;
  let unsubscribeOwner = () => {};
  let unsubscribeDispose = () => {};
  const close = () => {
    if (closed) return;
    closed = true;
    if (reopenTimer !== null) clearTimeout(reopenTimer);
    reopenTimer = null;
    source.close();
    unsubscribeOwner();
    unsubscribeDispose();
  };
  const isCurrent = () => {
    if (closed) return false;
    if (isOwner()) return true;
    close();
    return false;
  };
  const show = (next: SuperAgentChat) => {
    current = next;
    onChat(next);
  };
  const open = () => {
    current = null;
    currentEventId = '';
    source = createGameEventSource(`${SUPER_AGENT_API}/chats/${encodeURIComponent(id)}/events`);
    source.addEventListener('chat', event => {
      if (!isCurrent()) return;
      reopenAttempt = 0;
      try {
        show(JSON.parse((event as MessageEvent).data) as SuperAgentChat);
        currentEventId = (event as MessageEvent).lastEventId;
      } catch {
        // fail-open: Keep the last valid state until another full frame or a patch mismatch.
      }
    });
    // While a turn runs the server sends only what changed since its previous event.
    source.addEventListener('chat-patch', event => {
      if (!isCurrent()) return;
      let next: SuperAgentChat | null = null;
      try {
        const patch = JSON.parse((event as MessageEvent).data) as SuperAgentChatPatch;
        if (current && patch.base === currentEventId) next = applyChatPatch(current, patch);
      } catch {
        // fail-open: Reopen below for a complete conversation.
      }
      if (next) {
        show(next);
        currentEventId = (event as MessageEvent).lastEventId;
        return;
      }
      // This view missed an event: subscribe again for the whole conversation.
      source.close();
      if (!closed) open();
    });
    source.onerror = () => {
      if (!isCurrent()) return;
      onError?.();
      // The browser retries a dropped stream by itself, but a stream answered with an error status (a 503
      // during a rolling deploy) stays closed for good.
      if (source.readyState === EVENT_SOURCE_CLOSED) reopenAfterClose();
    };
  };
  const reopenAfterClose = () => {
    if (closed || reopenTimer !== null) return;
    const delay = Math.min(STREAM_REOPEN_MAX_MS, STREAM_REOPEN_BASE_MS * 2 ** reopenAttempt);
    reopenAttempt += 1;
    reopenTimer = setTimeout(() => {
      reopenTimer = null;
      if (!isCurrent()) return;
      // EventSource hides the status that closed it. The conversation request tells a conversation that is
      // gone or no longer readable apart from a restarting or briefly unavailable server.
      void probe().then(
        () => {
          if (isCurrent()) open();
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          const status = (error as { status?: unknown } | null)?.status;
          if (status === 401 || status === 403 || status === 404) return;
          if ((error as { name?: unknown } | null)?.name === 'AbortError') return;
          reopenAfterClose();
        },
      );
    }, delay);
  };
  open();
  unsubscribeDispose = onGameApiDispose(close);
  unsubscribeOwner = subscribeOwner(() => { isCurrent(); });
  return close;
}
