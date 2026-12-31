import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptOrder,
  authorize,
  canOfferAuto,
  compareCosts,
  confirm,
  existing,
  finish,
  planOrder,
  preview,
  quote,
  sceneList,
  seedream,
  start,
  submit,
  type Job,
} from '../studio/assessment/return-to-task/fixtures/model.ts';
import { shouldShowReturnAssessment } from '../studio/assessment/return-to-task/enabled.ts';

test('preview requires a local image dock and explicit activation', () => {
  const state = { active: true, inImageDock: true, cloudWeb: false, closed: false },
    url = { hostname: 'localhost', search: '?previewGate=journey' };
  assert.equal(shouldShowReturnAssessment(url, state), true);
  for (const host of ['localhost.example.com', 'open-design.ai', '127.1'])
    assert.equal(shouldShowReturnAssessment({ ...url, hostname: host }, state), false);
  for (const data of [{ active: false }, { cloudWeb: true }, { inImageDock: false }, { closed: true }])
    assert.equal(shouldShowReturnAssessment(url, { ...state, ...data }), false);
  assert.equal(shouldShowReturnAssessment({ ...url, search: '?previewGate=balance' }, state), false);
});
test('first month, upgrade, month to year, renewal and wallet are different amounts', () => {
  assert.equal(planOrder('first').due, 16);
  assert.equal(planOrder('unlock').due, 15);
  assert.equal(planOrder('annual').due, 158);
  assert.equal(planOrder('annual').renewal, 240);
  assert.deepEqual(
    [0, 1, 2].map((i) => planOrder('browse', 4, true, i).due),
    [2400, 3600, 4800],
  );
  assert.equal(existing('once', 'topup', 200).deposit, 220);
});
test('reject wrong roles, insufficient plans, unsupported wallet offers and unlisted amounts', () => {
  const d = start('first').draft,
    s = { kind: 'subscribe', tier: 1, year: false, variant: 0, auto: true };
  assert.equal(acceptOrder('first', s, d)?.due, 16);
  assert.equal(acceptOrder('first', { ...s, tier: 0 }, d), null);
  assert.equal(acceptOrder('member', s, d), null);
  assert.equal(acceptOrder('first', { kind: 'topup', amount: 10 }, d), null);
  assert.equal(acceptOrder('once', { kind: 'topup', amount: 12 }, d), null);
  assert.equal(acceptOrder('ultra', { ...s, tier: 4, year: true }, d), null);
  assert.equal(acceptOrder('first', s, { ...d, count: 2 })?.auto, false);
  assert.equal(canOfferAuto('first', d, 'away'), false);
  assert.equal(canOfferAuto('first', d, 'inline'), true);
  assert.equal(canOfferAuto('first', { ...d, prompt: ' ' }, 'dialog'), false);
  assert.equal(acceptOrder('first', { ...s, auto: true }, d, 'away')?.auto, false);
  assert.equal(acceptOrder('first', { ...s, auto: true }, d, 'dialog')?.auto, true);
});
test('a return is a check, not automatic permission to spend', () => {
  const j = preview('first', 'return');
  assert.equal(j.seq, 0);
  for (const phase of ['pending', 'sync', 'unknown', 'updated', 'mismatch', 'before', 'payment'] as const)
    assert.equal(submit({ ...j, phase }).seq, 0);
  const block = { ...j, phase: 'sync', account: 'other' } as Job;
  assert.strictEqual(confirm(block), block);
  assert.equal(confirm({ ...j, phase: 'sync' }).phase, 'ready');
});
test('opt-in checks the exact draft, account, budget and submit sequence', () => {
  const j = preview('first', 'return');
  const ok: Job = { ...j, phase: 'sync', order: { ...j.order!, auto: true } };
  assert.equal(authorize(ok), true);
  assert.equal(authorize({ ...ok, pattern: 'away' }), false);
  assert.equal(confirm({ ...ok, pattern: 'away' }).seq, 0);
  assert.equal(authorize({ ...ok, seq: 1 }), false);
  assert.equal(authorize({ ...ok, account: 'other' }), false);
  assert.equal(authorize({ ...ok, order: { ...ok.order!, gift: 0, deposit: 10 } }), false);
  for (const diff of [{ count: 2 }, { model: 1 }, { ratio: '1:1' }, { prompt: 'changed' }, { ref: false }]) {
    const change = { ...ok, draft: { ...ok.draft, ...diff } };
    assert.equal(authorize(change), false);
    assert.equal(confirm(change).phase, 'updated');
  }
  const work = confirm(ok);
  assert.equal(work.seq, 1);
  assert.equal(work.phase, 'working');
  assert.strictEqual(confirm(work), work);
  assert.strictEqual(submit(work), work);
  const done = finish(work);
  assert.strictEqual(finish(done), done);
  assert.strictEqual(submit(done), done);
});
test('shared text, gift, wallet, trial and limited-time usage stay separate', () => {
  const cost = (id: Job['scene']) => {
    const j = preview(id, 'return');
    return quote(id, j.draft, j.order);
  };
  const first = preview('first', 'return');
  assert.equal(first.draft.model, seedream);
  assert.equal(cost('first').gift, 4.3);
  assert.equal(quote('first', { ...first.draft, ref: false }, first.order).gift, 3.5);
  assert.equal(quote('first', { ...first.draft, model: 0 }, first.order).gift, 12);
  const pro = preview('often', 'return');
  assert.equal(quote('often', { ...pro.draft, model: seedream }, pro.order).free, false);
  assert.equal(cost('once').walletBefore, 1000);
  assert.equal(cost('wallet').gift, 4);
  assert.equal(cost('wallet').wallet, 8);
  assert.equal(cost('text').total, 0);
  assert.equal(cost('trial').total, 0);
  assert.equal(cost('often').total, 0);
  assert.equal(cost('expiry').gift, 12);
  for (const id of ['first', 'unlock', 'once', 'ultra', 'text', 'member'] as const) {
    assert.equal(quote(id, start(id).draft, null).blocked, true);
  }
});
test('a single spike does not qualify and savings use spend rather than deposits', () => {
  assert.equal(compareCosts(88, 92).saving, 10);
  assert.equal(compareCosts(20, 170).recommend, false);
  assert.equal(compareCosts(80, 80).recommend, false);
  assert.equal(compareCosts(130, 130).saving, 20);
});
test('all review samples finish once or intentionally have no task', () => {
  for (const id of sceneList) {
    const job = preview(id, 'post');
    assert.equal(job.phase, 'result');
    assert.equal(job.seq, ['annual', 'browse'].includes(id) ? 0 : 1);
  }
});
