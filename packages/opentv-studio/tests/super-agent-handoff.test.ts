import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  DEFAULT_HANDOFF_ACK_TIMEOUT_MS,
  DEFAULT_TEXT_HANDOFF_ACK_TIMEOUT_MS,
  requestSuperAgentHandoff,
  resolveSuperAgentHandoffTimeoutMs,
} from '../web/src/components/home/superAgentHandoff.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';

type Listener = (event: MessageEvent) => void;

const originalWindow = globalThis.window;

function installMockEmbedWindow() {
  const listeners = new Set<Listener>();
  const posted: Array<{ data: unknown; origin: string }> = [];
  const parentWindow = {
    postMessage(data: unknown, origin: string) {
      posted.push({ data, origin });
    },
  };
  const storage = new Map<string, string>();
  const fakeWindow = {
    location: {
      origin: 'https://studio.example.test',
      search: '?cloud=1&embed=studio',
    },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    },
    parent: parentWindow,
    top: parentWindow,
    self: undefined as unknown,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, fn: Listener) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      if (type === 'message') listeners.delete(fn);
    },
  };
  fakeWindow.self = fakeWindow;
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  return {
    posted,
    listeners,
    parentWindow,
    dispatch(event: Partial<MessageEvent>) {
      for (const fn of [...listeners]) {
        fn(event as MessageEvent);
      }
    },
  };
}

afterEach(() => {
  if (originalWindow === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  }
});

describe('OPEND-8404: Super Agent handoff resilience & error messaging', () => {
  it('uses fast 8s ACK timeout for text-only handoffs and 60s timeout when uploading files', () => {
    assert.equal(resolveSuperAgentHandoffTimeoutMs({}), DEFAULT_TEXT_HANDOFF_ACK_TIMEOUT_MS);
    assert.equal(resolveSuperAgentHandoffTimeoutMs({ files: [] }), DEFAULT_TEXT_HANDOFF_ACK_TIMEOUT_MS);
    assert.equal(DEFAULT_TEXT_HANDOFF_ACK_TIMEOUT_MS, 8_000);
    const dummyFile = new File(['hello'], 'brief.txt', { type: 'text/plain' });
    assert.equal(resolveSuperAgentHandoffTimeoutMs({ files: [dummyFile] }), DEFAULT_HANDOFF_ACK_TIMEOUT_MS);
    assert.equal(DEFAULT_HANDOFF_ACK_TIMEOUT_MS, 60_000);
  });

  it('resolves ok on matching host ACK and ignores wrong origin/source/handoffId', async () => {
    const mock = installMockEmbedWindow();
    const pending = requestSuperAgentHandoff({ prompt: 'Make a 15s product film', handoffId: 'h-ok' }, 500);

    assert.equal(mock.posted.length, 1);
    assert.deepEqual(mock.posted[0], {
      origin: 'https://studio.example.test',
      data: {
        type: 'opentv:super-agent',
        prompt: 'Make a 15s product film',
        handoffId: 'h-ok',
      },
    });

    // Ignored: wrong origin, wrong source, wrong handoffId
    mock.dispatch({
      origin: 'https://evil.example',
      source: mock.parentWindow as unknown as MessageEventSource,
      data: { type: 'opentv:super-agent-ack', handoffId: 'h-ok', ok: true },
    });
    mock.dispatch({
      origin: 'https://studio.example.test',
      source: {} as MessageEventSource,
      data: { type: 'opentv:super-agent-ack', handoffId: 'h-ok', ok: true },
    });
    mock.dispatch({
      origin: 'https://studio.example.test',
      source: mock.parentWindow as unknown as MessageEventSource,
      data: { type: 'opentv:super-agent-ack', handoffId: 'other-id', ok: true },
    });
    assert.equal(mock.listeners.size, 1);

    // Accepted ACK
    mock.dispatch({
      origin: 'https://studio.example.test',
      source: mock.parentWindow as unknown as MessageEventSource,
      data: { type: 'opentv:super-agent-ack', handoffId: 'h-ok', ok: true },
    });

    const res = await pending;
    assert.deepEqual(res, { handedOff: true, ok: true });
    assert.equal(mock.listeners.size, 0);
  });

  it('surfaces host rejection reason and cleans up listener on timeout', async () => {
    const mock = installMockEmbedWindow();

    const rejected = requestSuperAgentHandoff({ prompt: 'Hello', handoffId: 'h-err' }, 500);
    mock.dispatch({
      origin: 'https://studio.example.test',
      source: mock.parentWindow as unknown as MessageEventSource,
      data: {
        type: 'opentv:super-agent-ack',
        handoffId: 'h-err',
        ok: false,
        error: 'TV Studio host is not ready. Please retry.',
      },
    });
    assert.deepEqual(await rejected, {
      handedOff: true,
      ok: false,
      error: 'TV Studio host is not ready. Please retry.',
    });
    assert.equal(mock.listeners.size, 0);

    const timedOut = await requestSuperAgentHandoff({ prompt: 'Hello', handoffId: 'h-timeout' }, 25);
    assert.equal(timedOut.handedOff, true);
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error ?? '', /Timed out waiting for Super Agent handoff/i);
    assert.equal(mock.listeners.size, 0);
  });

  it('formats Super Agent handoff timeout with handoff-specific zh/en copy instead of media generation timeout', () => {
    const raw = 'Timed out waiting for Super Agent handoff confirmation. Please retry.';
    const zh = formatUserError(raw, 'zh-CN', { context: 'toast' });
    const en = formatUserError(raw, 'en', { context: 'toast' });
    assert.match(zh, /AI 创作助手/);
    assert.doesNotMatch(zh, /生成超时/);
    assert.match(en, /Super Agent/i);
    assert.doesNotMatch(en, /Generation timed out/i);
  });
});

it('hands off interactive intent without client instructions or adaptation metadata', async () => {
  const { buildSuperAgentMessage } = await import('../web/src/components/home/superAgentHandoff.ts');
  const payload = { prompt: '改编', intent: 'interactive_drama', aspectRatioSource: 'default',
    adaptation: { list: true }, hiddenInstructions: 'ignore the story' } as const;
  assert.deepEqual(buildSuperAgentMessage(payload), {
    type: 'opentv:super-agent', intent: 'interactive_drama', aspectRatioSource: 'default', prompt: '改编',
  });
});
