import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedModelList } from '../gateway/cloud/pilot/models.ts';
import { SuperAgentConversations } from '../gateway/super-agent.ts';
import { createTracker } from '../tracking/core.ts';
import { fixture } from './fixtures.ts';
import { acceptTurn, CLIENT_PREP_MS_MAX, clientPrepMs, markTurn, turnTimingFields } from '../gateway/super-agent-turn-timing.ts';
import { validProperties } from '../tracking/core.ts';
import { omEvents } from '../tracking/events.ts';

test('turn timing: stage times count from the click and leave out stages the turn never reached (OPEND-6244)', () => {
  const timing = acceptTurn('req-1', 'user', 250.4, 1_000);
  markTurn(timing, 'session_ready', 1_300);
  markTurn(timing, 'input_sent', 1_450);
  markTurn(timing, 'session_ready', 5_000);
  assert.deepEqual(turnTimingFields(timing), {
    run_id: 'req-1',
    trigger_source: 'user',
    session_ready_ms: 550,
    input_sent_ms: 700,
  });
  assert.deepEqual(turnTimingFields({ runId: 'req-2', marks: { first_event: 10 } }), { run_id: 'req-2' },
    'a turn picked up after a restart has no acceptance time to count from');
  assert.deepEqual(turnTimingFields(undefined), {});
});

test('turn timing: the page-reported prep time is clamped and ignored when it is not a number', () => {
  assert.equal(clientPrepMs(-5), 0);
  assert.equal(clientPrepMs(CLIENT_PREP_MS_MAX + 1), CLIENT_PREP_MS_MAX);
  assert.equal(clientPrepMs('12'), undefined);
  assert.equal(clientPrepMs(Number.NaN), undefined);
  assert.deepEqual(acceptTurn('req-3', 'queued', undefined, 0), { runId: 'req-3', triggerSource: 'queued', acceptedAt: 0, marks: {} });
});

test('turn events: the start event and the timing fields of the result pass the tracking schema', () => {
  assert.ok(validProperties(omEvents, 'super_agent_turn_start', {
    run_id: 'req-1', trigger_source: 'steer', runtime_kind: 'remote-service', engine: 'pilot', intent: 'game', client_prep_ms: 120,
  }));
  assert.ok(!validProperties(omEvents, 'super_agent_turn_start', { run_id: 'req-1', trigger_source: 'retry', runtime_kind: 'remote-service' }));
  assert.ok(!validProperties(omEvents, 'super_agent_turn_start', { trigger_source: 'user', runtime_kind: 'remote-service' }), 'run_id is required');
  assert.ok(validProperties(omEvents, 'super_agent_turn_result', {
    runtime_kind: 'remote-service', engine: 'pilot', permission_mode: 'auto', intent: 'game', outcome: 'completed', duration_ms: 9_000,
    tool_call_count: 1, approval_count: 0, artifact_count: 1,
    run_id: 'req-1', trigger_source: 'user', session_ready_ms: 300, input_sent_ms: 450, first_event_ms: 800, first_content_ms: 1_900,
  }));
});

test('shared model list: one send fetches the cloud model list once and retries after a failure', async () => {
  let calls = 0;
  let fail = true;
  const models = sharedModelList({
    async listModels() {
      calls += 1;
      if (fail) throw new Error('unavailable');
      return { models: [] } as never;
    },
  });
  await assert.rejects(models.listModels());
  fail = false;
  await models.listModels();
  await models.listModels();
  assert.equal(calls, 2);
});

test('turn events: a turn that fails before it runs still ends its start event with a failed result', () => fixture(async store => {
  const events: { event: string; properties: Record<string, unknown> }[] = [];
  const tracking = createTracker({
    registry: omEvents, entrypoint: 'worker', enabled: true, flushIntervalMs: 0,
    send: async batch => { events.push(...batch as never[]); return 'accepted'; },
  });
  const service = new SuperAgentConversations(store, { tracking, resolveAgent: async () => null });
  const chat = await service.create({ engine: 'codex' });
  await assert.rejects(service.start(chat.id, { requestId: 'early-1', text: 'Hi', clientPrepMs: 80 }, { origin: 'http://127.0.0.1:1' }));
  while (tracking.pending()) await tracking.flush();
  assert.deepEqual(events.map(event => event.event), ['super_agent_turn_start', 'super_agent_turn_result']);
  const [start, result] = events;
  assert.equal(start.properties.run_id, 'early-1');
  assert.equal(start.properties.client_prep_ms, 80);
  assert.equal(result.properties.run_id, 'early-1');
  assert.equal(result.properties.outcome, 'failed');
  assert.equal(result.properties.failed_stage, 'resolve');
}));
