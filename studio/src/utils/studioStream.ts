import { studioTraceInit } from '../../../packages/observability/studioTrace';

let tracingEnabled: (() => boolean) | undefined;

export function installStudioTrace(enabled: () => boolean) {
  const original = window.fetch;
  tracingEnabled = enabled;
  const wrapped: typeof fetch = (input, init) =>
    original.call(window, input, enabled() ? studioTraceInit(input, init) : init);
  window.fetch = wrapped;
  return () => {
    tracingEnabled = undefined;
    if (window.fetch === wrapped) window.fetch = original;
  };
}

export type StudioStream = Pick<EventSource, 'close' | 'readyState'> & {
  onerror: (() => void) | null | EventSource['onerror'];
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
};

export interface StudioStreamOptions {
  fetch?: typeof fetch;
  createEventSource?: (url: string) => EventSource;
}

// The chat owner reopens CLOSED streams with a fresh snapshot and auth check.
// The render owner marks a dropped stream unknown until the job is rechecked.
export function openStudioStream(url: string, options?: StudioStreamOptions): StudioStream {
  const opts = typeof options === 'object' && options !== null ? options : undefined;
  const createEventSource = opts?.createEventSource ?? ((target: string) => new EventSource(target));
  if (!tracingEnabled?.() || typeof ReadableStream === 'undefined' || typeof TextDecoderStream === 'undefined') {
    return createEventSource(url);
  }
  const fetchFn = opts?.fetch ?? fetch;
  const controller = new AbortController();
  const events = new EventTarget();
  let state = 0;
  const stream: StudioStream = {
    get readyState() { return state; },
    addEventListener(type, listener) { events.addEventListener(type, event => listener(event as MessageEvent)); },
    onerror: null,
    close() {
      state = 2;
      controller.abort();
    },
  };
  async function read() {
    const response = await fetchFn(url, {
      signal: controller.signal, headers: { Accept: 'text/event-stream' },
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    });
    if (controller.signal.aborted || response.status !== 200 || !response.body ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') return;
    state = 1;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '', event = '', lastEventId = '';
    let data: string[] = [];
    try {
      while (!controller.signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done || controller.signal.aborted) return;
        pending += chunk.value;
        // Retain a trailing CR until we know whether the LF is split across chunks.
        const lines = pending.split(/\r\n|\n|\r(?!$)/);
        pending = lines.pop()!;
        for (const line of lines) {
          if (!line) {
            if (data.length && ['chat', 'chat-patch', 'progress'].includes(event)) {
              events.dispatchEvent(new MessageEvent(event, { data: data.join('\n'), lastEventId }));
              if (controller.signal.aborted) return;
            }
            data = [];
            event = '';
            continue;
          }
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
          if (field === 'event') event = value;
          if (field === 'data') data.push(value);
          if (field === 'id' && !value.includes('\0')) lastEventId = value;
        }
      }
    } finally {
      await reader.cancel();
    }
  }
  function disconnected() {
    if (controller.signal.aborted) return;
    stream.close();
    stream.onerror?.call(stream as EventSource, new Event('error'));
  }
  void read().then(disconnected, disconnected);
  return stream;
}
