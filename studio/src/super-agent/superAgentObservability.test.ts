// OPEND-6849: Super Agent failures reach Sentry with IDs and closed codes only, and a running turn that streams no
// change for a minute is reported once as stalled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  initBrowserObservability,
  resetBrowserObservabilityForTests,
  type SentryBrowserSdkLike,
} from '@openmotion/observability/browser';
import type { SuperAgentChat } from '../../../shared/super-agent';
import {
  describeSuperAgentError,
  latestSuperAgentTurnId,
  rememberSuperAgentTurn,
  reportSuperAgentFailure,
  resetSuperAgentObservabilityForTests,
  superAgentReportRecordCountForTests,
  SUPER_AGENT_STALL_THRESHOLD_MS,
  SuperAgentTurnWatch,
} from './superAgentObservability';

/** Text a user typed and a credential; neither may reach a report. */
const PROMPT = 'Build my secret tower defense game for Alice';
const FAKE_TOKEN = 'sk-live-0123456789abcdefFAKE';
const BEARER = `Bearer ${FAKE_TOKEN}`;

function recordingSdk() {
  const sdk = {
    init: vi.fn(),
    browserTracingIntegration: vi.fn(() => ({ name: 'BrowserTracing' })),
    captureException: vi.fn(() => 'evt'),
    captureReactException: vi.fn(() => 'react-evt'),
    reactErrorHandler: vi.fn(() => vi.fn()),
    setUser: vi.fn(),
    setTag: vi.fn(),
    setContext: vi.fn(),
    addBreadcrumb: vi.fn(),
    flush: vi.fn(async () => true),
    metrics: { count: vi.fn(), gauge: vi.fn(), distribution: vi.fn() },
  } as unknown as SentryBrowserSdkLike;
  initBrowserObservability({ sdk, config: { dsn: 'https://key@sentry.example.invalid/1', environment: 'test', tracesSampleRate: 0 } });
  return sdk;
}

type Captured = [Error, { tags: Record<string, string>; extra?: Record<string, unknown>; level?: string; fingerprint?: string[] }];

function captured(sdk: SentryBrowserSdkLike): Captured[] {
  return vi.mocked(sdk.captureException).mock.calls as unknown as Captured[];
}

function expectNoSecrets(value: unknown) {
  const serialized = JSON.stringify(value, (_key, item) => (item instanceof Error ? { name: item.name, message: item.message, stack: item.stack } : item));
  expect(serialized).not.toContain(PROMPT);
  expect(serialized).not.toContain('secret tower');
  expect(serialized).not.toContain(FAKE_TOKEN);
  expect(serialized).not.toContain('Bearer');
  expect(serialized).not.toMatch(/cookie/i);
}

function chat(overrides: Partial<SuperAgentChat> = {}): SuperAgentChat {
  return {
    id: 'chat-1',
    title: 'Tower defense',
    engine: 'pilot',
    permissionMode: 'auto',
    createdAt: 1,
    updatedAt: 10,
    state: 'running',
    threadId: 'pilot-session-1',
    artifacts: [],
    approvals: [],
    messages: [
      { id: 'u1', role: 'user', text: PROMPT, createdAt: 1, trackingTurnId: 'turn-1' },
      { id: 'a1', role: 'assistant', text: 'Working', createdAt: 2, status: 'streaming' },
    ],
    ...overrides,
  } as SuperAgentChat;
}

function progressed(base: SuperAgentChat, updatedAt: number, reply: string): SuperAgentChat {
  return {
    ...base,
    updatedAt,
    messages: [base.messages[0]!, { id: 'a1', role: 'assistant', text: reply, createdAt: 2, status: 'streaming' }],
  };
}

beforeEach(() => {
  resetBrowserObservabilityForTests();
  resetSuperAgentObservabilityForTests();
});

afterEach(() => {
  vi.useRealTimers();
  resetBrowserObservabilityForTests();
  resetSuperAgentObservabilityForTests();
});

describe('reportSuperAgentFailure', () => {
  it('sends a synthetic error with conversation, turn and closed codes, never the original message', () => {
    const sdk = recordingSdk();
    // A server error that echoes the prompt and a token, as a misbehaving upstream could.
    const thrown = Object.assign(new Error(`Upstream rejected "${PROMPT}" with ${BEARER}`), { status: 502, code: 'PILOT_UNAVAILABLE' });
    reportSuperAgentFailure('send_failed', {
      conversationId: 'chat-1',
      turnId: 'req-1',
      requestId: 'req-1',
      stage: 'turn',
      engine: 'pilot',
      ...describeSuperAgentError(thrown),
    });
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    const [error, context] = captured(sdk)[0]!;
    expect(error.message).toBe('Super Agent send failed');
    expect(error.name).toBe('SuperAgentFailure');
    expect(context.tags).toEqual({
      area: 'super_agent',
      // No route resolver is registered in this file; the app registers Studio's routes.
      route: '(unresolved)',
      super_agent_failure: 'send_failed',
      super_agent_error_code: 'PILOT_UNAVAILABLE',
      super_agent_stage: 'turn',
      super_agent_engine: 'pilot',
      http_status: '502',
      conversation_id: 'chat-1',
      turn_id: 'req-1',
    });
    expect(context.extra).toEqual({ request_id: 'req-1', error_name: 'Error' });
    expect(context.fingerprint).toEqual(['super-agent', 'send_failed', 'PILOT_UNAVAILABLE']);
    expect(context.level).toBe('error');
    expectNoSecrets(captured(sdk));
  });

  it('drops free text placed in identifier and code fields', () => {
    const sdk = recordingSdk();
    reportSuperAgentFailure('preview_load_failed', {
      conversationId: PROMPT,
      turnId: BEARER,
      projectId: `p ${FAKE_TOKEN}`,
      errorCode: `${PROMPT} ${FAKE_TOKEN}`,
      stage: 'game startup',
      errorName: BEARER,
      waitedSeconds: Number.NaN,
    });
    const [, context] = captured(sdk)[0]!;
    expect(context.tags.super_agent_error_code).toBe('unrecognized');
    expect(context.tags.super_agent_stage).toBe('invalid');
    expect(context.tags.conversation_id).toBeUndefined();
    expect(context.tags.turn_id).toBeUndefined();
    expect(context.extra).toBeUndefined();
    expect(context.fingerprint).toEqual(['super-agent', 'preview_load_failed', 'unrecognized']);
    expectNoSecrets(captured(sdk));
  });

  it('passes only known error codes and drops credential-shaped identifiers', () => {
    const sdk = recordingSdk();
    const ticket = 'amr-tmp-5f3c9e1d2b7a4c6e8f0a1b2c3d4e5f60';
    const codes = ['MODEL_ERROR', 'MODEL_LOCKED', 'http_503', 'turn_limit', 'SOMETHING_NEW', ticket, 'http_999'];
    for (const errorCode of codes) reportSuperAgentFailure('send_failed', { conversationId: 'chat-1', errorCode });
    expect(captured(sdk).map(([, context]) => context.tags.super_agent_error_code)).toEqual([
      'MODEL_ERROR', 'MODEL_LOCKED', 'http_503', 'turn_limit', 'unrecognized', 'unrecognized', 'unrecognized',
    ]);
    vi.mocked(sdk.captureException).mockClear();
    reportSuperAgentFailure('turn_failed', {
      conversationId: ticket,
      turnId: 'amr-grant-0123456789abcdef',
      requestId: 'sk-live-0123456789abcdef',
      threadId: 'pilot-session-1',
      projectId: 'secret_token_value',
      engine: ticket,
      stage: 'running',
    });
    const [, context] = captured(sdk)[0]!;
    expect(context.tags.conversation_id).toBeUndefined();
    expect(context.tags.turn_id).toBeUndefined();
    expect(context.tags.super_agent_engine).toBe('invalid');
    expect(context.tags.super_agent_stage).toBe('running');
    expect(context.extra).toEqual({ thread_id: 'pilot-session-1' });
    expect(JSON.stringify(captured(sdk))).not.toMatch(/amr-tmp|amr-grant|sk-live|secret_token/);
  });

  it('derives closed error codes from status, network failures and names', () => {
    expect(describeSuperAgentError(Object.assign(new Error(PROMPT), { status: 429 }))).toEqual({
      errorCode: 'http_429', httpStatus: 429, errorName: 'Error',
    });
    expect(describeSuperAgentError(new TypeError('Failed to fetch'))).toEqual({ errorCode: 'network_error', errorName: 'TypeError' });
    expect(describeSuperAgentError(Object.assign(new Error('x'), { code: PROMPT }))).toEqual({ errorCode: 'unrecognized', errorName: 'Error' });
    expect(describeSuperAgentError(Object.assign(new Error('x'), { code: 'MODEL_LOCKED', status: 409, name: BEARER }))).toEqual({
      errorCode: 'MODEL_LOCKED', httpStatus: 409,
    });
    expect(describeSuperAgentError('plain string')).toEqual({ errorCode: 'unknown' });
  });

  it('names the latest watched turn when a failure is reported without one', () => {
    const sdk = recordingSdk();
    rememberSuperAgentTurn('chat-1', 'turn-7');
    reportSuperAgentFailure('preview_load_failed', { conversationId: 'chat-1', errorCode: 'startup_timeout' });
    expect(captured(sdk)[0]![1].tags.turn_id).toBe('turn-7');
  });

  it('never falls back to a remembered turn ID that quotes text, nor to the turn before it', () => {
    const sdk = recordingSdk();
    rememberSuperAgentTurn('chat-1', 'turn-7');
    rememberSuperAgentTurn('chat-1', `turn ${PROMPT}`);
    reportSuperAgentFailure('preview_load_failed', { conversationId: 'chat-1', errorCode: 'startup_timeout' });
    // A snapshot whose tracking turn ID quotes the prompt, seen by the watch, then a preview failure without a turn.
    const watch = new SuperAgentTurnWatch({ report: vi.fn() });
    watch.observe(chat({ id: 'chat-2', messages: [{ id: 'u1', role: 'user', text: PROMPT, createdAt: 1, trackingTurnId: `${PROMPT} ${BEARER}` }] }));
    reportSuperAgentFailure('preview_load_failed', { conversationId: 'chat-2', errorCode: 'startup_failed' });
    watch.dispose();
    expect(captured(sdk).map(([, context]) => context.tags.turn_id)).toEqual([undefined, undefined]);
    expectNoSecrets(captured(sdk));
  });

  it('is a no-op when browser observability is off', () => {
    expect(reportSuperAgentFailure('turn_failed', { conversationId: 'chat-1' })).toBeUndefined();
  });

  it('finds the latest user turn, preferring the tracking turn ID', () => {
    expect(latestSuperAgentTurnId(chat())).toBe('turn-1');
    expect(latestSuperAgentTurnId(chat({ messages: [{ id: 'u9', role: 'user', text: 'x', createdAt: 1 }] }))).toBe('u9');
    expect(latestSuperAgentTurnId(null)).toBeNull();
  });
});

describe('SuperAgentTurnWatch', () => {
  it('reports a turn that fails while watched once, with its error code and no message text', () => {
    const sdk = recordingSdk();
    const watch = new SuperAgentTurnWatch();
    watch.observe(chat());
    watch.noteStreamError('chat-1');
    const failed = chat({ state: 'failed', updatedAt: 20, errorCode: 'MODEL_ERROR', error: `Model said ${BEARER} about ${PROMPT}` });
    watch.observe(failed);
    watch.observe({ ...failed, updatedAt: 21 });
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    const [error, context] = captured(sdk)[0]!;
    expect(error.message).toBe('Super Agent turn failed');
    expect(context.tags).toMatchObject({
      super_agent_failure: 'turn_failed',
      super_agent_error_code: 'MODEL_ERROR',
      conversation_id: 'chat-1',
      turn_id: 'turn-1',
      super_agent_engine: 'pilot',
    });
    expect(context.extra).toMatchObject({ thread_id: 'pilot-session-1', reconnects: 1 });
    expectNoSecrets(captured(sdk));
    watch.dispose();
  });

  it('does not report a conversation that was already failed when it appeared, but reports its next failed turn', () => {
    const report = vi.fn();
    const watch = new SuperAgentTurnWatch({ report });
    watch.observe(chat({ state: 'failed', errorCode: 'TURN_FAILED' }));
    expect(report).not.toHaveBeenCalled();
    const retry = chat({
      updatedAt: 30,
      messages: [...chat().messages, { id: 'u2', role: 'user', text: 'again', createdAt: 3, trackingTurnId: 'turn-2' }],
    });
    watch.observe(retry);
    watch.observe({ ...retry, state: 'failed', updatedAt: 31 });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('turn_failed', expect.objectContaining({ conversationId: 'chat-1', turnId: 'turn-2', errorCode: 'unknown' }));
    watch.dispose();
  });

  it('reports a turn limit without an error code as turn_limit', () => {
    const report = vi.fn();
    const watch = new SuperAgentTurnWatch({ report });
    watch.observe(chat());
    watch.observe(chat({ state: 'failed', updatedAt: 20, turnLimitReached: true }));
    expect(report).toHaveBeenCalledWith('turn_failed', expect.objectContaining({ errorCode: 'turn_limit' }));
    watch.dispose();
  });

  it('reports stream exhaustion once per turn for the watched conversation only', () => {
    const sdk = recordingSdk();
    const watch = new SuperAgentTurnWatch();
    watch.observe(chat());
    watch.noteStreamExhausted('other-chat', { attempts: 6, reason: 'retry_budget' });
    expect(sdk.captureException).not.toHaveBeenCalled();
    for (let index = 0; index < 6; index += 1) watch.noteStreamError('chat-1');
    watch.noteStreamExhausted('chat-1', { attempts: 6, reason: 'retry_budget' });
    watch.noteStreamExhausted('chat-1', { attempts: 7, httpStatus: 404, reason: 'access_lost' });
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    const [error, context] = captured(sdk)[0]!;
    expect(error.message).toBe('Super Agent stream reconnect exhausted');
    expect(context.tags).toMatchObject({
      super_agent_failure: 'stream_reconnect_exhausted',
      super_agent_error_code: 'retry_budget',
      super_agent_stage: 'running',
      conversation_id: 'chat-1',
      turn_id: 'turn-1',
    });
    expect(context.extra).toMatchObject({ reconnects: 6 });
    expectNoSecrets(captured(sdk));
    watch.dispose();
  });

  describe('stall heartbeat (fake clock)', () => {
    let now = 0;
    beforeEach(() => {
      vi.useFakeTimers();
      now = 1_000_000;
    });
    const advance = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };

    it('reports once after 60 seconds without streamed progress, with waited seconds and reconnects', () => {
      const sdk = recordingSdk();
      const watch = new SuperAgentTurnWatch({ now: () => now });
      watch.observe(chat());
      watch.noteStreamError('chat-1');
      watch.noteStreamError('chat-1');
      advance(SUPER_AGENT_STALL_THRESHOLD_MS - 1);
      expect(sdk.captureException).not.toHaveBeenCalled();
      advance(1);
      expect(sdk.captureException).toHaveBeenCalledTimes(1);
      const [error, context] = captured(sdk)[0]!;
      expect(error.message).toBe('Super Agent stream stalled');
      expect(context.level).toBe('warning');
      expect(context.tags).toMatchObject({
        super_agent_failure: 'stream_stalled',
        super_agent_error_code: 'no_progress',
        conversation_id: 'chat-1',
        turn_id: 'turn-1',
      });
      expect(context.extra).toMatchObject({ waited_seconds: 60, reconnects: 2, thread_id: 'pilot-session-1' });
      expectNoSecrets(captured(sdk));

      // The same turn never reports again, even after progress resumes and stops again.
      watch.observe(progressed(chat(), 11, 'Working more'));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 3);
      expect(sdk.captureException).toHaveBeenCalledTimes(1);
      watch.dispose();
    });

    it('restarts the minute whenever the streamed state changes', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      let current = chat();
      watch.observe(current);
      for (let step = 1; step <= 5; step += 1) {
        advance(SUPER_AGENT_STALL_THRESHOLD_MS - 1_000);
        current = progressed(current, 10 + step, `Working ${step}`);
        watch.observe(current);
      }
      // A repeated identical snapshot (a resent full state after a reconnect) is not progress.
      advance(30_000);
      watch.observe({ ...current });
      expect(report).not.toHaveBeenCalled();
      advance(30_000);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith('stream_stalled', expect.objectContaining({ waitedSeconds: 60 }));
      watch.dispose();
    });

    it('does not report after the turn ends, while waiting for approval, or once nothing is watched', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(30_000);
      watch.observe(chat({ state: 'idle', updatedAt: 40 }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).not.toHaveBeenCalled();

      const approval = chat({
        updatedAt: 50,
        turnActivity: { phase: 'waiting_approval', startedAt: 1, updatedAt: 50 },
        messages: [...chat().messages, { id: 'u2', role: 'user', text: 'next', createdAt: 3, trackingTurnId: 'turn-2' }],
      });
      watch.observe(approval);
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).not.toHaveBeenCalled();

      watch.observe({ ...approval, turnActivity: { phase: 'tool', startedAt: 1, updatedAt: 60 } });
      advance(30_000);
      watch.observe(null);
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).not.toHaveBeenCalled();
      watch.dispose();
    });

    it('reports each new turn at most once and starts its count from zero', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      watch.noteStreamError('chat-1');
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ turnId: 'turn-1', reconnects: 1 }));

      const next = chat({
        updatedAt: 100,
        messages: [...chat().messages, { id: 'u2', role: 'user', text: 'next', createdAt: 3, trackingTurnId: 'turn-2' }],
      });
      watch.observe(next);
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ turnId: 'turn-2', reconnects: 0 }));
      watch.dispose();
    });

    it('stops its timer when disposed or when another conversation is shown', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(30_000);
      watch.observe(chat({ id: 'chat-2', state: 'idle' }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      watch.observe(chat({ id: 'chat-3' }));
      watch.dispose();
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).not.toHaveBeenCalled();
    });

    it('does not report the same turn again after switching away and back (A to B to A)', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(1);
      watch.observe(chat({ id: 'chat-2', state: 'idle' }));
      advance(1_000);
      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 3);
      expect(report).toHaveBeenCalledTimes(1);

      // The next turn of the same conversation still reports.
      watch.observe(chat({
        updatedAt: 100,
        messages: [...chat().messages, { id: 'u2', role: 'user', text: 'next', createdAt: 3, trackingTurnId: 'turn-2' }],
      }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ conversationId: 'chat-1', turnId: 'turn-2' }));
      watch.dispose();
    });

    it('does not report the same turn again after the workspace remounts', () => {
      const report = vi.fn();
      const first = new SuperAgentTurnWatch({ report, now: () => now });
      first.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      first.noteStreamExhausted('chat-1', { attempts: 6, reason: 'retry_budget' });
      first.observe(chat({ state: 'failed', updatedAt: 20, errorCode: 'MODEL_ERROR' }));
      first.dispose();
      expect(report.mock.calls.map(([point]) => point)).toEqual(['stream_stalled', 'stream_reconnect_exhausted', 'turn_failed']);

      const second = new SuperAgentTurnWatch({ report, now: () => now });
      second.observe(chat({ updatedAt: 21 }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      second.noteStreamExhausted('chat-1', { attempts: 6, reason: 'retry_budget' });
      second.observe(chat({ state: 'failed', updatedAt: 22, errorCode: 'MODEL_ERROR' }));
      expect(report).toHaveBeenCalledTimes(3);

      // A later turn reports again.
      second.observe(chat({
        updatedAt: 200,
        messages: [...chat().messages, { id: 'u2', role: 'user', text: 'next', createdAt: 3, trackingTurnId: 'turn-2' }],
      }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(4);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ turnId: 'turn-2' }));
      second.dispose();
    });

    const nextTurn = (updatedAt: number) => chat({
      updatedAt,
      messages: [...chat().messages, { id: 'u2', role: 'user', text: 'next', createdAt: 3, trackingTurnId: 'turn-2' }],
    });

    it('keeps a running turn deduplicated after hundreds of other conversations fail or report (capacity)', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(1);

      // Conversations that had already failed when they appeared record nothing.
      for (let index = 0; index < 600; index += 1) {
        watch.observe(chat({ id: `failed-${index}`, state: 'failed', updatedAt: 1, errorCode: 'MODEL_ERROR' }));
      }
      // Conversations that fail while watched each report once and fill the records past their limit.
      for (let index = 0; index < 600; index += 1) {
        const id = `finished-${index}`;
        watch.observe(chat({ id }));
        watch.observe(chat({ id, state: 'failed', updatedAt: 20, errorCode: 'MODEL_ERROR' }));
      }
      expect(report).toHaveBeenCalledTimes(601);
      reportSuperAgentFailure('preview_load_failed', { conversationId: 'chat-9', stage: 'project_preview_url', errorCode: 'http_503' });

      // Back to the conversation whose turn kept running: its record outlived the finished ones.
      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 3);
      expect(report).toHaveBeenCalledTimes(601);

      // Its next turn still reports.
      watch.observe(nextTurn(100));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(602);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ conversationId: 'chat-1', turnId: 'turn-2' }));
      watch.dispose();
    });

    it('keeps a running turn deduplicated after switching away while hundreds of running conversations report', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(1);

      // Every other record is a running turn too, and there are more of them than the limit.
      for (let index = 0; index < 600; index += 1) {
        const id = `running-${index}`;
        watch.observe(chat({ id }));
        watch.noteStreamExhausted(id, { attempts: 6, reason: 'retry_budget' });
      }
      expect(report).toHaveBeenCalledTimes(601);
      expect(superAgentReportRecordCountForTests()).toBe(601);

      watch.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).toHaveBeenCalledTimes(601);

      watch.observe(nextTurn(100));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(602);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ conversationId: 'chat-1', turnId: 'turn-2' }));
      watch.dispose();
    });

    it('lets records of running turns go once they have been out of sight longer than a turn can run', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      for (let index = 0; index < 600; index += 1) {
        const id = `running-${index}`;
        watch.observe(chat({ id }));
        watch.noteStreamExhausted(id, { attempts: 6, reason: 'retry_budget' });
      }
      watch.observe(null);
      expect(superAgentReportRecordCountForTests()).toBe(600);

      // Within 24 hours of last being seen running, nothing is pruned.
      advance(23 * 60 * 60_000);
      watch.observe(chat({ id: 'later-1' }));
      watch.noteStreamExhausted('later-1', { attempts: 6, reason: 'retry_budget' });
      expect(superAgentReportRecordCountForTests()).toBe(601);

      // After that the turns have ended (the server's limit is at most 24 hours), so the oldest records go.
      advance(2 * 60 * 60_000);
      watch.observe(chat({ id: 'later-2' }));
      watch.noteStreamExhausted('later-2', { attempts: 6, reason: 'retry_budget' });
      expect(superAgentReportRecordCountForTests()).toBe(512);
      watch.dispose();
    });

    it('never prunes the record of a conversation on screen, even when every record has a running turn', () => {
      const report = vi.fn();
      const shown = new SuperAgentTurnWatch({ report, now: () => now });
      shown.observe(chat());
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(1);
      // The page stays open on it without a new snapshot for longer than a turn can run.
      advance(25 * 60 * 60_000);

      // Another watch sees 600 conversations each stall while running and leaves them running.
      const other = new SuperAgentTurnWatch({ report, now: () => now });
      for (let index = 0; index < 600; index += 1) {
        other.observe(chat({ id: `running-${index}` }));
        advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      }
      other.dispose();
      expect(report).toHaveBeenCalledTimes(601);

      // The conversation still on screen keeps its record across a remount of its watch.
      shown.observe(chat({ updatedAt: 11 }));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      const remounted = new SuperAgentTurnWatch({ report, now: () => now });
      remounted.observe(chat({ updatedAt: 12 }));
      shown.dispose();
      advance(SUPER_AGENT_STALL_THRESHOLD_MS * 2);
      expect(report).toHaveBeenCalledTimes(601);

      remounted.observe(nextTurn(100));
      advance(SUPER_AGENT_STALL_THRESHOLD_MS);
      expect(report).toHaveBeenCalledTimes(602);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ conversationId: 'chat-1', turnId: 'turn-2' }));
      remounted.dispose();
    });

    it('waits a full minute again when a reconnect brings new progress, and reports once at 60 seconds otherwise', () => {
      const report = vi.fn();
      const watch = new SuperAgentTurnWatch({ report, now: () => now });
      watch.observe(chat());
      advance(59_000);
      watch.noteStreamError('chat-1');
      watch.observe(chat());
      advance(1_000);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenLastCalledWith('stream_stalled', expect.objectContaining({ waitedSeconds: 60, reconnects: 1 }));

      const next = chat({
        updatedAt: 300,
        messages: [...chat().messages, { id: 'u3', role: 'user', text: 'next', createdAt: 4, trackingTurnId: 'turn-3' }],
      });
      watch.observe(next);
      advance(59_000);
      watch.noteStreamError('chat-1');
      watch.observe({
        ...next,
        updatedAt: 301,
        messages: [...next.messages, { id: 'a3', role: 'assistant', text: 'Reconnected with news', createdAt: 5, status: 'streaming' }],
      });
      advance(59_000);
      expect(report).toHaveBeenCalledTimes(1);
      advance(1_000);
      expect(report).toHaveBeenCalledTimes(2);
      watch.dispose();
    });
  });
});
