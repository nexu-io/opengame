// Super Agent turn metrics and failure reports (OPEND-6849): fixed label sets, and failure reports that carry IDs
// and closed codes but never the person's message or a credential.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  SUPER_AGENT_TURN_OUTCOMES,
  SUPER_AGENT_TURN_REASONS,
  SUPER_AGENT_TURN_STUDIOS,
  metricsRegistry,
  renderPrometheusMetrics,
  resetMetricsForTests,
} from '../../src/observability/metrics.ts';
import {
  bindSuperAgentObservability,
  classifySuperAgentTurnEnd,
  reportSuperAgentTurnEnd,
  reportSuperAgentTurnSaveFailure,
  type SuperAgentObservabilityBinding,
} from '../../src/observability/super-agent.ts';
import { redactedId } from '../../src/observability/safe-fields.ts';

type Captured = { error: Error; context: Record<string, any> };

function fakeBinding() {
  const captured: Captured[] = [];
  const logs: Array<{ message: string; fields: Record<string, any> }> = [];
  const spans: Array<{ name: string; attributes: Record<string, unknown>; status?: [number, string | undefined] }> = [];
  const binding: SuperAgentObservabilityBinding = {
    lens: {
      captureError: (error: unknown, context?: unknown) => {
        captured.push({ error: error as Error, context: context as Record<string, any> });
      },
      startSpan: ((name: string, fn: (span: any) => unknown) => {
        const span = { name, attributes: {} as Record<string, unknown>, status: undefined as [number, string | undefined] | undefined };
        spans.push(span);
        return fn({
          traceId: 't', spanId: 's',
          setAttribute: (key: string, value: unknown) => { span.attributes[key] = value; },
          setAttributes: (attrs: Record<string, unknown>) => Object.assign(span.attributes, attrs),
          addEvent: () => {},
          setStatus: (code: number, message?: string) => { span.status = [code, message]; },
        });
      }) as SuperAgentObservabilityBinding['lens']['startSpan'],
    },
    logger: { error: (message, fields) => { logs.push({ message, fields: fields ?? {} }); } },
  };
  return { binding, captured, logs, spans };
}

async function metricValues(name: string) {
  const family = (await metricsRegistry.getMetricsAsJSON()).find(entry => entry.name === name);
  return family?.values ?? [];
}

const PROMPT = 'PRIVATE-PROMPT-6849 build my secret level';
const TOKEN = `amr-grant-${'z'.repeat(43)}`;
const context = {
  chatId: 'chat-6849',
  turnId: 'turn-6849',
  pilotInputId: 'og-turn:chat-6849:req-1',
  pilotSessionId: 's-6849',
  trackingTraceId: 'trace-6849',
  runtime: 'remote-service',
  studio: 'game',
};

describe('Super Agent turn labels (OPEND-6849)', () => {
  it('classifies every way a turn ends into a fixed outcome and reason', () => {
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'idle', failed: false }), { outcome: 'completed', reason: 'none' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'cancelled', failed: false }), { outcome: 'cancelled', reason: 'none' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'failed', failed: false }), { outcome: 'failed', reason: 'other' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'cancelled', failed: true, errorCode: 'TIMEOUT', turnLimitReached: true }),
      { outcome: 'timeout', reason: 'turn_limit' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'failed', failed: true, errorCode: 'TURN_FAILED', queueTimeout: true }),
      { outcome: 'timeout', reason: 'queue_timeout' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'cancelled', failed: true, errorCode: 'TIMEOUT' }), { outcome: 'timeout', reason: 'timeout' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'failed', failed: true, errorCode: 'TURN_FAILED', turnLost: true }),
      { outcome: 'lost', reason: 'turn_lost' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'cancelled', failed: true, errorCode: 'INTERRUPTED' }), { outcome: 'lost', reason: 'interrupted' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'failed', failed: true, errorCode: 'RATE_LIMITED' }), { outcome: 'failed', reason: 'rate_limited' });
    assert.deepEqual(classifySuperAgentTurnEnd({ state: 'failed', failed: true, errorCode: 'SOMETHING_NEW' }), { outcome: 'failed', reason: 'other' });
    assert.ok(!(SUPER_AGENT_TURN_REASONS as readonly string[]).includes('end_not_saved'), 'an unsaved end is not a turn outcome');
  });
});

describe('Super Agent turn metrics and failure reports (OPEND-6849)', () => {
  beforeEach(() => resetMetricsForTests());

  it('counts turns with fixed labels only and exposes them on /metrics', async () => {
    reportSuperAgentTurnEnd({ end: { state: 'idle', failed: false }, context, durationMs: 1_500 });
    reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true, errorCode: 'NETWORK_ERROR' }, context: { ...context, studio: 'chat-6849' }, durationMs: 3_000 });
    reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true, errorCode: `${PROMPT}` }, context: { ...context, studio: undefined }, durationMs: Number.NaN });

    const turns = await metricValues('opengame_super_agent_turns_total');
    assert.deepEqual(turns.map(entry => entry.labels).sort((a, b) => `${a.outcome}:${a.reason}`.localeCompare(`${b.outcome}:${b.reason}`)), [
      { studio: 'game', outcome: 'completed', reason: 'none' },
      { studio: 'none', outcome: 'failed', reason: 'network_error' },
      { studio: 'none', outcome: 'failed', reason: 'other' },
    ]);
    for (const { labels } of [...turns, ...await metricValues('opengame_super_agent_turn_duration_seconds')]) {
      if (labels.studio !== undefined) assert.ok((SUPER_AGENT_TURN_STUDIOS as readonly string[]).includes(String(labels.studio)));
      if (labels.outcome !== undefined) assert.ok((SUPER_AGENT_TURN_OUTCOMES as readonly string[]).includes(String(labels.outcome)));
      if (labels.reason !== undefined) assert.ok((SUPER_AGENT_TURN_REASONS as readonly string[]).includes(String(labels.reason)));
    }
    const body = await renderPrometheusMetrics();
    assert.match(body, /opengame_super_agent_turns_total\{studio="game",outcome="completed",reason="none"\} 1/);
    assert.match(body, /opengame_super_agent_turn_duration_seconds_count\{studio="game",outcome="completed"\} 1/);
    assert.ok(!body.includes('chat-6849') && !body.includes('PRIVATE-PROMPT'), 'no ID or text becomes a label');
  });

  it('captures and logs only turns that did not complete, with IDs and codes but no message text or token', () => {
    const { binding, captured, logs, spans } = fakeBinding();
    const unbind = bindSuperAgentObservability(binding);
    try {
      reportSuperAgentTurnEnd({ end: { state: 'idle', failed: false }, context, durationMs: 10 });
      reportSuperAgentTurnEnd({ end: { state: 'cancelled', failed: false }, context, durationMs: 10 });
      assert.equal(captured.length, 0, 'completed and cancelled turns are not captured');

      const cause = new Error(`upstream said ${PROMPT}`);
      reportSuperAgentTurnEnd({
        end: { state: 'failed', failed: true, errorCode: 'MODEL_ERROR' },
        context,
        durationMs: 2_500,
        detail: { errorCode: 'MODEL_ERROR', errorDomain: 'external_upstream', errorDetail: 'unknown', errorSignature: 'http_502', cause },
      });
      reportSuperAgentTurnEnd({ end: { state: 'cancelled', failed: true, errorCode: 'TIMEOUT', turnLimitReached: true }, context, durationMs: 9_000 });
      assert.equal(captured.length, 2);
      const [failed, timedOut] = captured;
      assert.equal(failed.error.name, 'SuperAgentTurnFailure');
      assert.equal(failed.error.message, 'Super Agent turn failed: model_error', 'the message is fixed by what failed and why');
      assert.equal(timedOut.error.message, 'Super Agent turn timeout: turn_limit');
      assert.ok(failed.error.stack?.includes('    at '), 'the original stack frames are kept');
      assert.ok(!failed.error.stack?.includes('PRIVATE-PROMPT'), 'the original message is not');
      assert.equal(failed.context.extra.causeName, 'Error');
      assert.deepEqual(failed.context.tags, { outcome: 'failed', reason: 'model_error', studio: 'game', runtime: 'remote-service' });
      assert.deepEqual(
        { feature: failed.context.feature, area: failed.context.area, level: failed.context.level },
        { feature: 'super_agent', area: 'super_agent_turn_failed', level: 'error' },
      );
      for (const key of ['chatId', 'turnId', 'pilotInputId', 'pilotSessionId', 'trackingTraceId'] as const) {
        assert.equal(failed.context.extra[key], context[key]);
      }
      assert.equal(failed.context.extra.errorSignature, 'http_502');
      assert.deepEqual(timedOut.context.tags, { outcome: 'timeout', reason: 'turn_limit', studio: 'game', runtime: 'remote-service' });
      assert.deepEqual(spans.map(span => [span.name, span.status]), [
        ['super_agent.super_agent_turn_failed', [2, 'model_error']],
        ['super_agent.super_agent_turn_failed', [2, 'turn_limit']],
      ]);

      assert.equal(logs.length, 2);
      assert.equal(logs[0].message, 'Super Agent turn failed');
      assert.deepEqual(
        { chatId: logs[0].fields.chatId, turnId: logs[0].fields.turnId, pilotSessionId: logs[0].fields.pilotSessionId, trackingTraceId: logs[0].fields.trackingTraceId },
        { chatId: context.chatId, turnId: context.turnId, pilotSessionId: context.pilotSessionId, trackingTraceId: context.trackingTraceId },
      );
      assert.equal(logs[0].fields.durationMs, 2_500);
      assert.equal(logs[0].fields.errorMessage, 'Super Agent turn failed: model_error');
      const everything = JSON.stringify({ captured: captured.map(entry => ({ message: entry.error.message, stack: entry.error.stack, context: entry.context })), logs });
      assert.ok(!everything.includes('PRIVATE-PROMPT'), 'the cause message is not carried');
    } finally {
      unbind();
    }
  });

  it('redacts IDs that hold a credential or are not IDs, drops codes that are not codes, and never throws when Lens fails', () => {
    const { binding, captured, logs } = fakeBinding();
    const unbind = bindSuperAgentObservability(binding);
    try {
      reportSuperAgentTurnEnd({
        end: { state: 'failed', failed: true, errorCode: 'TURN_FAILED' },
        context: {
          ...context,
          chatId: `chat with ${TOKEN} and spaces`,
          turnId: TOKEN,
          pilotInputId: `og-turn:chat-6849:${TOKEN}`,
          trackingTraceId: 'someone@example.com',
          pilotSessionId: undefined,
        },
        durationMs: 1,
        detail: { errorSignature: `not a code ${TOKEN}`, errorDetail: TOKEN.replaceAll('-', '_') },
      });
      const { extra } = captured[0].context;
      assert.deepEqual(
        [extra.chatId, extra.turnId, extra.pilotInputId, extra.trackingTraceId],
        [`chat with ${TOKEN} and spaces`, TOKEN, `og-turn:chat-6849:${TOKEN}`, 'someone@example.com'].map(redactedId),
        'an ID that holds a credential or address, or is not an ID, is reported as redacted:<sha256 16>',
      );
      assert.equal(extra.pilotSessionId, undefined, 'a missing ID stays missing');
      assert.equal(extra.errorSignature, undefined, 'a malformed code is left out');
      assert.equal(extra.errorDetail, undefined, 'a code that is a credential is left out');
      assert.ok(!JSON.stringify({ captured: captured.map(entry => ({ stack: entry.error.stack, context: entry.context })), logs }).includes('z'.repeat(20)));
    } finally {
      unbind();
    }

    const unbindBroken = bindSuperAgentObservability({
      lens: { captureError: () => { throw new Error('lens down'); }, startSpan: ((_: string, fn: (span: any) => unknown) => fn({ setAttributes() {}, setStatus() {} })) as any },
      logger: { error: () => { throw new Error('logger down'); } },
    });
    try {
      assert.doesNotThrow(() => reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true }, context, durationMs: 1 }));
      assert.doesNotThrow(() => reportSuperAgentTurnSaveFailure({ context, conflict: false, attempts: 4 }));
    } finally {
      unbindBroken();
    }
  });

  it('counts and captures a failed save, and leaves a turn whose end was not saved to the request that picks it up', async () => {
    const { binding, captured, logs } = fakeBinding();
    const unbind = bindSuperAgentObservability(binding);
    try {
      reportSuperAgentTurnSaveFailure({ context, conflict: false, attempts: 4, detail: { cause: Object.assign(new Error('connection terminated'), { code: '57P01' }) } });
      reportSuperAgentTurnSaveFailure({ context, conflict: true, attempts: 1 });
      reportSuperAgentTurnEnd({ end: { state: 'idle', failed: false, endNotSaved: true }, context, durationMs: 50 });
      reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true, errorCode: 'MODEL_ERROR', endNotSaved: true }, context, durationMs: 50 });
      assert.equal(captured.length, 2, 'only the failed saves are captured');
      assert.equal(captured[0].error.name, 'SuperAgentTurnSaveFailure');
      assert.equal(captured[0].context.area, 'super_agent_turn_save_failed');
      assert.deepEqual(captured.map(entry => entry.context.tags.reason), ['save_failed', 'save_conflict']);
      assert.equal(captured[0].context.extra.pilotSessionId, context.pilotSessionId);
      assert.deepEqual({ conflict: logs[0].fields.conflict, attempts: logs[0].fields.attempts }, { conflict: false, attempts: 4 });
      assert.deepEqual(
        [captured[0].error.message, captured[0].context.extra.causeName, captured[0].context.extra.causeCode, logs[0].fields.causeCode],
        ['Super Agent conversation save failed: save_failed', 'Error', '57p01', '57p01'],
        'a failed save is reported by its kind and the error\'s name and code',
      );
      assert.deepEqual(await metricValues('opengame_super_agent_turns_total'), [], 'the unsaved turn end is not counted');
      const saves = await metricValues('opengame_super_agent_conversation_save_failures_total');
      assert.deepEqual(saves.map(entry => [entry.labels, entry.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [
        [{ studio: 'game', kind: 'conflict' }, 1],
        [{ studio: 'game', kind: 'store' }, 1],
      ]);
    } finally {
      unbind();
    }
  });

  it('builds its context and detail inside its own guard, so a failing caller still gets counted and never throws', async () => {
    const { binding, captured, logs } = fakeBinding();
    const unbind = bindSuperAgentObservability(binding);
    try {
      const broken = () => { throw new Error(`context failed ${TOKEN}`); };
      assert.doesNotThrow(() => reportSuperAgentTurnEnd({
        end: { state: 'failed', failed: true, errorCode: 'MODEL_ERROR' },
        context: broken,
        durationMs: 1,
        detail: broken,
      }));
      assert.doesNotThrow(() => reportSuperAgentTurnSaveFailure({ context: broken, conflict: false, attempts: 4, detail: broken }));
      reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true, errorCode: 'NETWORK_ERROR' }, context: () => context, durationMs: 1, detail: () => ({ errorSignature: 'errno_econnreset' }) });
      const turns = await metricValues('opengame_super_agent_turns_total');
      assert.deepEqual(turns.map(entry => [entry.labels, entry.value]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [
        [{ studio: 'game', outcome: 'failed', reason: 'network_error' }, 1],
        [{ studio: 'none', outcome: 'failed', reason: 'model_error' }, 1],
      ]);
      assert.equal(captured.length, 3, 'reports whose context failed are still captured, without IDs');
      assert.equal(captured[0].context.extra.chatId, undefined);
      assert.equal(captured[2].context.extra.chatId, context.chatId);
      assert.equal(captured[2].context.extra.errorSignature, 'errno_econnreset');
      assert.ok(!JSON.stringify(logs).includes(TOKEN));
    } finally {
      unbind();
    }
  });

  it('counts turns but reports nothing when no api app is bound (local Studio)', async () => {
    assert.doesNotThrow(() => reportSuperAgentTurnEnd({ end: { state: 'failed', failed: true, errorCode: 'MODEL_ERROR' }, context, durationMs: 1 }));
    assert.doesNotThrow(() => reportSuperAgentTurnSaveFailure({ context: () => context, conflict: false, attempts: 4 }));
    const turns = await metricValues('opengame_super_agent_turns_total');
    assert.equal(turns.length, 1);
    const saves = await metricValues('opengame_super_agent_conversation_save_failures_total');
    assert.deepEqual(saves.map(entry => [entry.labels, entry.value]), [[{ studio: 'game', kind: 'store' }, 1]]);
  });
});
