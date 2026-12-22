import assert from 'node:assert/strict';
import { it } from 'node:test';
import { shootingShots } from './workflow.ts';
import { creativeRoute, parseCreativeResult, requestTimeoutMs, services } from './worker.ts';

it('extends the deadline for video reads without changing text or media calls', () => {
  assert.equal(requestTimeoutMs(true, true), 285_000);
  assert.equal(requestTimeoutMs(true, false), 210_000);
  assert.equal(requestTimeoutMs(false, false), 15_000);
});

it('sends video frames to the reader only and uses the configured text writer for story and script work', () => {
  const env = { OPENTV_ADAPT_MODEL: 'reader', OPENTV_ADAPT_TEXT_MODEL: 'writer' };
  const text = { model: 'writer', attachSheet: false };
  assert.deepEqual(creativeRoute(env, 'adapt_analyze', true), { model: 'reader', attachSheet: true });
  assert.deepEqual(creativeRoute(env, 'adapt_analyze', false), text);
  for (const kind of ['adapt_draft_script', 'adapt_regenerate_suggestions', 'adapt_replan', 'adapt_revise_shot'] as const) {
    assert.deepEqual(creativeRoute(env, kind, true), text);
    assert.deepEqual(creativeRoute(env, kind, false), text);
  }
});

it('keeps legacy deployments on their single configured multimodal route unless opted in', () => {
  assert.deepEqual(creativeRoute({ OPENTV_ADAPT_MODEL: 'configured' }, 'adapt_draft_script', true),
    { model: 'configured', attachSheet: true });
  assert.deepEqual(creativeRoute({}, 'adapt_analyze', true),
    { model: 'google/gemini-4-neon', attachSheet: true });
  assert.deepEqual(creativeRoute({}, 'adapt_analyze', false),
    { model: 'deepseek-v4.1-flash-1214', attachSheet: false });
});

it('keeps fractional timing in the draft and rounds up only for the priced video workflow', () => {
  const draft = [{ index: 1, durationSec: 3.5 }, { index: 2, durationSec: 4 }];
  const takes = shootingShots(draft);
  assert.equal(takes[0].durationSec, 4);
  assert.equal(takes[0].requestedDurationSec, 3.5);
  assert.equal(draft[0].durationSec, 3.5);
  assert.deepEqual(takes[1], draft[1]);
});

it('accepts a single JSON string wrapper from the reader but still requires an object', () => {
  const value = { suggestions: [{ title: '早餐' }] };
  const json = JSON.stringify(value);
  assert.deepEqual(parseCreativeResult(json), value);
  assert.deepEqual(parseCreativeResult(JSON.stringify(json)), value);
  for (const text of ['[1]', 'null', '"hello"', JSON.stringify(JSON.stringify(json))]) {
    assert.throws(() => parseCreativeResult(text));
  }
});

function directorFixture(respond: (key: string) => Response) {
  const env = { AMR_API_INTERNAL_URL: 'https://mock.invalid', AMR_INTERNAL_TOKEN: 'test', OPENTV_ADAPT_DIRECTOR: '0' };
  const actor = { appUserId: 'u', memberId: 'm', workspaceId: 'w', writable: true, role: 'owner' };
  const job = { jobId: 'j', workspaceId: 'w', sessionHash: 'session', kind: 'adapt_draft_script' as const, input: {} };
  const draft = { adaptedTitle: '雨过', logline: '雨停了。',
    characters: [{ id: 'a', name: '阿晴', visualPrompt: '卫衣' }],
    scenes: [{ id: 's', name: '天台', visualPrompt: '雨后' }],
    shots: [{ title: '放晴', characterIds: ['a'], durationSec: 5, sceneId: 's', camera: '近景',
      visualPrompt: '阿晴撑伞', motionPrompt: '阿晴收伞。', lines: [] }] };
  let active = true;
  const db = { query: async () => ({ rowCount: Number(active) }) } as unknown as import('pg').Pool;
  const calls: string[] = [];
  const api = services(db, env, async () => ({}), async (url, req) => {
    const reqHeaders = new Headers(req?.headers);
    if (String(url).endsWith('/models')) {
      assert.equal(reqHeaders.get('x-workspace-role'), 'owner');
      return Response.json({ models: [{ model: 'wan3.0-video-prime', kind: 'video',
        capabilities: { durations: { values: [5] }, ratios: { values: ['9:16'] }, resolutions: { values: ['720p'] } } }] });
    }
    assert.equal(reqHeaders.has('x-workspace-role'), false);
    const key = reqHeaders.get('idempotency-key')!;
    calls.push(key);
    const body = JSON.parse(String(req?.body));
    assert.equal(body.model, 'deepseek-v4.1-flash-1214');
    if (key.startsWith('j-director-')) {
      assert.equal(body.stream, undefined);
      assert.deepEqual(body.tools.map((t: { function: { name: string } }) => t.function.name), ['revise', 'approve']);
      return respond(key);
    }
    assert.equal(body.stream, true);
    assert.equal(body.max_tokens, 24576);
    const content = JSON.stringify(key === 'j' ? {} : key === 'j-repair' ? draft : { edits: [] });
    if (key === 'j-repair') {
      const frame = JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
      return new Response('data: ' + frame + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json({ choices: [{ message: { content } }] });
  });
  return { api, actor, job, env, calls, cancel() { active = false; } };
}

it('sends different request keys for writer, repair and director and stops when the job is cancelled', async () => {
  const { api, actor, job, env, calls, cancel } = directorFixture(() =>
    Response.json({ error: { code: 'unsupported_parameter', param: 'tools' } }, { status: 400 }));
  const result = await api.generate(job, actor, { analysis: {} });
  assert.deepEqual(calls, ['j', 'j-repair', 'j-review']);
  assert.equal(result.initialReview, 'passed');
  const selected = { ...job, input: { directorPass: true } };
  calls.length = 0;
  await api.generate(selected, actor, { analysis: {} });
  assert.deepEqual(calls, ['j', 'j-repair', 'j-review']);
  Reflect.deleteProperty(env, 'OPENTV_ADAPT_DIRECTOR');
  calls.length = 0;
  await api.generate(job, actor, { analysis: {} });
  assert.deepEqual(calls, ['j', 'j-repair', 'j-review']);
  calls.length = 0;
  await api.generate(selected, actor, { analysis: {} });
  assert.deepEqual(calls, ['j', 'j-repair', 'j-director-1', 'j-review']);
  env.OPENTV_ADAPT_DIRECTOR = '1';
  calls.length = 0;
  for (const input of [{}, { directorPass: false }]) {
    await api.generate({ ...job, input }, actor, { analysis: {} });
    assert.deepEqual(calls, ['j', 'j-repair', 'j-review']);
    calls.length = 0;
  }
  const fallback = await api.generate(selected, actor, { analysis: {} });
  assert.deepEqual(calls, ['j', 'j-repair', 'j-director-1', 'j-review']);
  assert.equal(fallback.directorStatus, 'unavailable');
  assert.equal(fallback.initialReview, 'passed');
  assert.deepEqual(fallback.shots, result.shots);
  cancel();
  calls.length = 0;
  await assert.rejects(api.generate(job, actor, { analysis: {} }), /cancelled/);
  assert.deepEqual(calls, ['j']);
});

it('stops before paid review on a failed director request in either turn', async () => {
  const revision = { id: '1', type: 'function', function: { name: 'revise',
    arguments: JSON.stringify({ changes: [{ index: 1, camera: '中景' }] }) } };
  for (const [status, message] of [
    [402, 'INSUFFICIENT_BALANCE'], [408, 'MODEL_TIMEOUT'], [504, 'MODEL_TIMEOUT'], [524, 'MODEL_TIMEOUT'],
    ['timeout', 'MODEL_TIMEOUT'], [400, 'Adapt generation rejected'], [500, 'Adapt generation rejected'],
    [200, 'Adapt generation rejected'],
  ] as const) {
    for (const turn of [1, 2]) {
      const { api, actor, job, env, calls } = directorFixture(key => {
        if (key !== 'j-director-' + turn) return Response.json({ choices: [{ message: { tool_calls: [revision] } }] });
        if (status === 'timeout') throw new DOMException('Deadline expired', 'TimeoutError');
        return Response.json({ error: { code: 'unsupported_parameter', param: 'model' } }, { status });
      });
      env.OPENTV_ADAPT_DIRECTOR = '1';
      const selected = { ...job, input: { directorPass: true } };
      await assert.rejects(api.generate(selected, actor, { analysis: {} }), { message });
      assert.deepEqual(calls, ['j', 'j-repair', 'j-director-1', 'j-director-2'].slice(0, 2 + turn));
    }
  }
});
