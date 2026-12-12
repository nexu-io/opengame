// @vitest-environment happy-dom
// OPEND-6849: the Super Agent page reports a failed send, a turn that ends failed and a stream that cannot reconnect
// to Sentry with conversation, turn and closed error codes, never the prompt, the server's text or a token.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  initBrowserObservability,
  resetBrowserObservabilityForTests,
  type SentryBrowserSdkLike,
} from '@openmotion/observability/browser';
import { NearScreenIntersectionObserver } from '../hooks/intersectionObserverTestUtils';
import { I18nProvider } from '../i18n/I18n';
import { SUPER_AGENT_API, type SuperAgentChat, type SuperAgentResourceCatalog } from '../../../shared/super-agent';
import { clearSuperAgentCache } from './superAgentClient';
import { resetSuperAgentObservabilityForTests } from './superAgentObservability';
import { setClientCacheOverrideForTest } from '../utils/clientCacheMode';
import { SuperAgentWorkspace } from './SuperAgentWorkspace';

const CHAT_ID = '68490000-0000-4000-8000-000000000001';
const PROMPT = 'Make my secret racing game for Bob';
const FAKE_TOKEN = 'sk-live-6849FAKE0123456789';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  readyState = 1;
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
  emit(type: string, data: unknown, lastEventId = '1') {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data), lastEventId } as MessageEvent);
    }
  }
}

const emptyResources: SuperAgentResourceCatalog = {
  counts: {
    assets: 0, brandKits: 0, officialBrandKits: 0, motionTemplates: 0, designTemplates: 0,
    skills: 0, designSkills: 0, designProjects: 0, motionProjects: 0, mediaProvidersAvailable: 0,
    workflows: 0, models: 0, games: 0,
  },
  items: [],
  generatedAt: Date.now(),
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function snapshot(overrides: Partial<SuperAgentChat>): SuperAgentChat {
  return {
    id: CHAT_ID,
    title: 'Racing',
    intent: 'game',
    engine: 'codex',
    model: 'default',
    reasoning: 'default',
    permissionMode: 'auto',
    createdAt: 1000,
    updatedAt: 2000,
    state: 'idle',
    artifacts: [],
    approvals: [],
    messages: [
      { id: 'm1', role: 'user', text: 'Earlier prompt', createdAt: 1000, status: 'completed', trackingTurnId: 'turn-1' },
      { id: 'm2', role: 'assistant', text: 'Earlier reply', createdAt: 1001, status: 'completed' },
    ],
    ...overrides,
  } as SuperAgentChat;
}

function recordingSdk() {
  const sdk = {
    init: vi.fn(), browserTracingIntegration: vi.fn(() => ({ name: 'BrowserTracing' })),
    captureException: vi.fn(() => 'evt'), captureReactException: vi.fn(() => 'react-evt'), reactErrorHandler: vi.fn(),
    setUser: vi.fn(), setTag: vi.fn(), setContext: vi.fn(), addBreadcrumb: vi.fn(), flush: vi.fn(async () => true),
    metrics: { count: vi.fn(), gauge: vi.fn(), distribution: vi.fn() },
  } as unknown as SentryBrowserSdkLike;
  initBrowserObservability({ sdk, config: { dsn: 'https://key@sentry.example.invalid/1', environment: 'test', tracesSampleRate: 0 } });
  return sdk;
}

type Capture = [Error, { tags: Record<string, string>; extra?: Record<string, unknown>; level?: string }];
const superAgentCaptures = (sdk: SentryBrowserSdkLike) =>
  (vi.mocked(sdk.captureException).mock.calls as unknown as Capture[]).filter(([, context]) => context?.tags?.area === 'super_agent');

function expectNoSecrets(value: unknown) {
  const serialized = JSON.stringify(value, (_key, item) => (item instanceof Error ? { name: item.name, message: item.message } : item));
  expect(serialized).not.toContain('secret racing');
  expect(serialized).not.toContain(FAKE_TOKEN);
  expect(serialized).not.toContain('Bearer');
}

let container: HTMLDivElement;
let root: Root;
const originalFetch = globalThis.fetch;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('IntersectionObserver', NearScreenIntersectionObserver);
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  setClientCacheOverrideForTest(true);
  clearSuperAgentCache();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  globalThis.fetch = originalFetch;
  clearSuperAgentCache();
  setClientCacheOverrideForTest(null);
  vi.unstubAllGlobals();
  resetBrowserObservabilityForTests();
  resetSuperAgentObservabilityForTests();
});

function installFetch(chat: SuperAgentChat, onPost: (url: string, body: Record<string, unknown>) => Response | undefined) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'POST') {
      const handled = onPost(url, init?.body ? JSON.parse(String(init.body)) : {});
      if (handled) return handled;
    }
    if (url.startsWith('/cloud-api/settings/agents')) {
      return json({ agents: [{ id: 'codex', label: 'Codex', installed: true, auth: 'signed-in', models: [] }] });
    }
    if (url.startsWith('/motion-api/settings/agent-runtimes')) {
      return json({
        localDirectAvailable: true,
        defaultRuntimeId: 'local:direct',
        runtimes: [{
          id: 'local:direct', kind: 'local-direct', name: 'This computer', status: 'online',
          agents: [{ id: 'codex', label: 'Codex', installed: true, auth: 'signed-in', models: [] }],
          runnableAgentIds: ['codex'],
        }],
      });
    }
    if (url.startsWith(`${SUPER_AGENT_API}/resources`)) return json(emptyResources);
    if (url === `${SUPER_AGENT_API}/preferences` && method === 'GET') return json({ preferences: {} });
    if (url === `${SUPER_AGENT_API}/chats` && method === 'GET') {
      return json({ conversations: [{
        id: chat.id, title: chat.title, intent: chat.intent, engine: chat.engine, state: chat.state,
        artifactCount: 0, messageCount: chat.messages.length, createdAt: chat.createdAt, updatedAt: chat.updatedAt,
      }] });
    }
    if (url.startsWith(`${SUPER_AGENT_API}/chats/${CHAT_ID}`) && method === 'GET') return json({ conversation: chat });
    return json({});
  }) as typeof fetch;
}

async function renderWorkspace() {
  await act(async () => {
    root.render(
      <I18nProvider initialLocale="en">
        <SuperAgentWorkspace
          active
          chatId={CHAT_ID}
          onChatIdChange={vi.fn()}
          onOpenDesignProject={vi.fn()}
          onOpenMotionProject={vi.fn()}
          onOpenAsset={vi.fn()}
          onOpenBrandKit={vi.fn()}
          onOpenAgentSettings={vi.fn()}
          onOpenMcp={vi.fn()}
        />
      </I18nProvider>,
    );
  });
  await flush();
}

async function typeInComposer(text: string) {
  const editor = container.querySelector<HTMLElement>('.om-sa-composer .om-sa-composer-editor')!;
  await act(async () => {
    editor.focus();
    await Promise.resolve();
    const doc = editor.ownerDocument;
    const selection = doc.getSelection();
    if (selection) {
      const walker = doc.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let lastText: Node | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) lastText = node;
      const paragraph = editor.querySelector('p:last-of-type') ?? editor;
      const range = doc.createRange();
      if (lastText) {
        const previous = lastText.textContent ?? '';
        lastText.textContent = `${previous}${text}`;
        range.setStart(lastText, previous.length + text.length);
      } else {
        range.setStart(paragraph, paragraph.childNodes.length);
      }
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      doc.dispatchEvent(new Event('selectionchange'));
    }
    editor.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }));
    await Promise.resolve();
  });
}

it('reports a failed send with the conversation, its request ID and the error code, never the prompt or token', async () => {
  const sdk = recordingSdk();
  const turnBodies: Array<Record<string, unknown>> = [];
  installFetch(snapshot({}), (url, body) => {
    if (url !== `${SUPER_AGENT_API}/chats/${CHAT_ID}/turn`) return undefined;
    turnBodies.push(body);
    // An upstream that echoes the prompt and a credential back in its error text.
    return json({ error: `Rejected "${String(body.text)}" (Bearer ${FAKE_TOKEN})`, code: 'PILOT_UNAVAILABLE' }, 502);
  });
  await renderWorkspace();
  await typeInComposer(`${PROMPT} Bearer ${FAKE_TOKEN}`);
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  await flush();

  expect(turnBodies).toHaveLength(1);
  expect(String(turnBodies[0]!.text)).toContain(PROMPT);
  const captures = superAgentCaptures(sdk);
  expect(captures).toHaveLength(1);
  const [error, context] = captures[0]!;
  expect(error.message).toBe('Super Agent send failed');
  expect(context.tags).toMatchObject({
    super_agent_failure: 'send_failed',
    super_agent_error_code: 'PILOT_UNAVAILABLE',
    super_agent_stage: 'turn',
    http_status: '502',
    conversation_id: CHAT_ID,
    turn_id: turnBodies[0]!.requestId,
  });
  expect(context.extra).toMatchObject({ request_id: turnBodies[0]!.requestId });
  expect(context.level).toBe('error');
  expectNoSecrets(captures);
});

it.each([
  ['an unknown code', 'NEW_UPSTREAM_CODE'],
  ['a bare short-lived ticket as the code', 'amr-tmp-5f3c9e1d2b7a4c6e8f0a1b2c3d4e5f60'],
  ['the prompt as the code', PROMPT],
])('reports a failed send whose response carries %s as unrecognized, in the tag and the grouping key', async (_label, code) => {
  const sdk = recordingSdk();
  installFetch(snapshot({}), url => (url === `${SUPER_AGENT_API}/chats/${CHAT_ID}/turn` ? json({ error: 'Rejected', code }, 502) : undefined));
  await renderWorkspace();
  await typeInComposer(PROMPT);
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  await flush();

  const captures = superAgentCaptures(sdk);
  expect(captures).toHaveLength(1);
  const [, context] = captures[0]!;
  expect(context.tags).toMatchObject({ super_agent_error_code: 'unrecognized', http_status: '502' });
  expect(context.fingerprint).toEqual(['super-agent', 'send_failed', 'unrecognized']);
  expect(JSON.stringify(captures)).not.toContain(code);
  expectNoSecrets(captures);
});

it('reports a turn that ends failed on the open stream once, without its error text', async () => {
  const sdk = recordingSdk();
  const running = snapshot({
    state: 'running',
    updatedAt: 3000,
    messages: [
      { id: 'm1', role: 'user', text: PROMPT, createdAt: 1000, status: 'completed', trackingTurnId: 'turn-6849' },
      { id: 'm2', role: 'assistant', text: 'Working', createdAt: 1001, status: 'streaming' },
    ],
  });
  installFetch(running, () => undefined);
  await renderWorkspace();
  const stream = FakeEventSource.instances.at(-1)!;
  await act(async () => { stream.emit('chat', running, '1'); });
  await flush();
  expect(superAgentCaptures(sdk)).toHaveLength(0);

  const failed = {
    ...running,
    state: 'failed' as const,
    updatedAt: 4000,
    errorCode: 'MODEL_ERROR',
    error: `Model echoed ${PROMPT} with Bearer ${FAKE_TOKEN}`,
    messages: [running.messages[0]!, { ...running.messages[1]!, status: 'completed' as const }],
  } as SuperAgentChat;
  await act(async () => { stream.emit('chat', failed, '2'); });
  await act(async () => { stream.emit('chat', { ...failed, updatedAt: 4001 }, '3'); });
  await flush();

  const captures = superAgentCaptures(sdk);
  expect(captures).toHaveLength(1);
  expect(captures[0]![0].message).toBe('Super Agent turn failed');
  expect(captures[0]![1].tags).toMatchObject({
    super_agent_failure: 'turn_failed',
    super_agent_error_code: 'MODEL_ERROR',
    conversation_id: CHAT_ID,
    turn_id: 'turn-6849',
  });
  expectNoSecrets(captures);
});

it('reports a stream that stops reconnecting to a conversation that is no longer readable', async () => {
  const sdk = recordingSdk();
  const running = snapshot({
    state: 'running',
    updatedAt: 3000,
    messages: [
      { id: 'm1', role: 'user', text: PROMPT, createdAt: 1000, status: 'completed', trackingTurnId: 'turn-6849' },
      { id: 'm2', role: 'assistant', text: `Calling the API with Bearer ${FAKE_TOKEN}`, createdAt: 1001, status: 'streaming' },
    ],
  });
  installFetch(running, () => undefined);
  await renderWorkspace();
  const stream = FakeEventSource.instances.at(-1)!;
  await act(async () => { stream.emit('chat', running, '1'); });
  await flush();

  // The server ends the stream with an error status and the conversation is no longer readable.
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === `${SUPER_AGENT_API}/chats/${CHAT_ID}`) return json({ error: 'Forbidden' }, 403);
    return fetchBefore(input, init);
  }) as typeof fetch;
  await act(async () => {
    stream.readyState = 2;
    stream.onerror?.();
  });
  await vi.waitFor(() => expect(superAgentCaptures(sdk)).toHaveLength(1), { timeout: 3_000 });

  const [error, context] = superAgentCaptures(sdk)[0]!;
  expect(error.message).toBe('Super Agent stream reconnect exhausted');
  expect(context.tags).toMatchObject({
    super_agent_failure: 'stream_reconnect_exhausted',
    super_agent_error_code: 'access_lost',
    http_status: '403',
    conversation_id: CHAT_ID,
    turn_id: 'turn-6849',
  });
  expect(context.extra).toMatchObject({ reconnects: 1 });
  expectNoSecrets(superAgentCaptures(sdk));
});
