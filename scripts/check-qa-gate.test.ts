import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeDiffTexts, runQaGate } from './check-qa-gate.ts';

function initTempRepo(branch = 'main'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'qa-gate-test-'));
  execFileSync('git', ['init', '-b', branch], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(path.join(dir, 'README.md'), 'init\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('blocks hardcoded literal campaign IDs, tooltip queueTip fallback, zero-discount, and gpt- prefix', () => {
  const numstat = [
    '35\t5\tstudio/src/components/pricing/year-end-modal.tsx',
    '10\t2\tstudio/src/lib/pricing-copy.ts',
  ].join('\n');
  const diff = [
    '+++ b/studio/src/components/pricing/year-end-modal.tsx',
    '+const active = items.find((i) => i.campaignId === "pro_2026");',
    '+const tip = { tooltip: item.tooltip ?? plan?.campaignPerks?.queueTip };',
    '+const badge = pct !== undefined ? `${pct}%` : null;',
    '+const isSeries = modelId.startsWith("gpt-");',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff);
  assert.equal(res.ok, false);
  const kinds = new Set(res.staticRiskHits.map((h) => h.kind));
  assert.ok(kinds.has('hardcoded_campaign_or_id'));
  assert.ok(kinds.has('tooltip_fallback_overlap_risk'));
  assert.ok(kinds.has('zero_discount_display_risk'));
  assert.ok(kinds.has('gpt_image_series_prefix_risk'));
  assert.equal(res.majorUiFilesGt20.length, 1);
  assert.equal(res.requiresUiVisualGate, true);
  assert.equal(res.requiresCmsAntiHardcodeGate, true);
});

test('allows dynamic campaignId/placementId variable comparisons without false positives', () => {
  const numstat = '8\t2\tstudio/src/components/pricing/campaign.ts';
  const diff = [
    '+++ b/studio/src/components/pricing/campaign.ts',
    '+const matched = items.find((i) => i.campaignId === activeCampaignId && i.placementId === targetPlacement);',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff);
  assert.equal(res.ok, true);
  assert.equal(res.staticRiskHits.length, 0);
});

test('recognizes .test.mjs and .test.cjs files as tests rather than production code', () => {
  const numstat = [
    '25\t0\tpackages/game/src/host/billing/billing.test.mjs',
    '12\t0\tpackages/game/src/host/billing/legacy.spec.cjs',
  ].join('\n');
  const diff = [
    '+++ b/packages/game/src/host/billing/billing.test.mjs',
    '+const ok = item.campaignId === "pro_2026" && pct !== undefined;',
    '+++ b/packages/game/src/host/billing/legacy.spec.cjs',
    '+const flag = item.placementId === "banner_1";',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff);
  assert.equal(res.ok, true);
  assert.equal(res.prodFiles, 0);
  assert.equal(res.testFiles, 2);
  assert.equal(res.staticRiskHits.length, 0);
});

test('treats stubbed test lines referencing runtime names as stubs only (never real runtime calls)', () => {
  const numstat = [
    '20\t2\tsrc/workers/render-export.ts',
    '40\t0\tsrc/workers/render-export.test.ts',
  ].join('\n');
  const diff = [
    '+++ b/src/workers/render-export.ts',
    '+const child = spawn("ffmpeg", ["-version"]);',
    '+++ b/src/workers/render-export.test.ts',
    '+vi.mock("ffmpeg", () => ({ spawnSync: () => ({ status: 0 }) }));',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff, 'origin/main', { strictRuntime: true });
  assert.equal(res.ok, false);
  assert.equal(res.stubOnlyTestWarning, true);
  assert.equal(res.stubTestAudit.stubHits, 1);
  assert.equal(res.stubTestAudit.realRuntimeHits, 0);
  assert.equal(res.stubTestAudit.reason, 'stub_only_no_real_runtime_call');
});

test('blocks Linux Unix socket path length risk and emits anti-stub warning (anti-#1415)', () => {
  const numstat = [
    '42\t8\tsrc/workers/render-scratch.ts',
    '60\t0\tsrc/workers/render-scratch.test.ts',
  ].join('\n');
  const diff = [
    '+++ b/src/workers/render-scratch.ts',
    '+const scratchDir = mkdtemp(path.join(tmpdir(), `openmotion-render-attempt-${randomUUID()}`));',
    '+++ b/src/workers/render-scratch.test.ts',
    '+const fakeRenderer = vi.mock("./render", () => ({ exportVideo: async () => ({ ok: true }) }));',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff);
  assert.equal(res.ok, false);
  assert.equal(res.requiresRealRuntimeGate, true);
  assert.equal(res.stubOnlyTestWarning, true);
  assert.ok(res.staticRiskHits.some((h) => h.kind === 'unix_socket_path_length_risk'));
});

test('passes when runtime boundary uses short socket path and real runtime test', () => {
  const numstat = [
    '12\t4\tsrc/workers/render-scratch.ts',
    '30\t0\tsrc/workers/render-scratch.test.ts',
  ].join('\n');
  const diff = [
    '+++ b/src/workers/render-scratch.ts',
    '+const userDataDir = mkdtemp("/tmp/og-");',
    '+++ b/src/workers/render-scratch.test.ts',
    '+const browser = await chromium.launch({ executablePath: findChrome(), args: ["--headless"] });',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff, 'origin/main', { strictRuntime: true });
  assert.equal(res.ok, true);
  assert.equal(res.requiresRealRuntimeGate, true);
  assert.equal(res.stubOnlyTestWarning, false);
  assert.ok(res.stubTestAudit.realRuntimeHits >= 1);
});

test('ignores comment lines and explicit qa-gate-ignore directives', () => {
  const numstat = '6\t0\tstudio/src/components/pricing/banner.tsx';
  const diff = [
    '+++ b/studio/src/components/pricing/banner.tsx',
    '+// example: campaignId === "year_end_2026"',
    '+const legacy = id === "year_end_2026"; // qa-gate-ignore: migration cleanup',
  ].join('\n');

  const res = analyzeDiffTexts(numstat, diff);
  assert.equal(res.ok, true);
  assert.equal(res.staticRiskHits.length, 0);
});

test('scans untracked new files and ignores user diff.noprefix / diff.mnemonicPrefix config', () => {
  const dir = initTempRepo('main');
  try {
    execFileSync('git', ['checkout', '-b', 'feat/test'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'diff.noprefix', 'true'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'diff.mnemonicPrefix', 'true'], { cwd: dir, stdio: 'ignore' });

    // 1. Tracked change under diff.noprefix=true
    mkdirSync(path.join(dir, 'studio/src/components'), { recursive: true });
    const trackedFile = path.join(dir, 'studio/src/components/modal.tsx');
    writeFileSync(trackedFile, 'export const a = 1;\n');
    execFileSync('git', ['add', trackedFile], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add modal'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(trackedFile, 'export const a = items.find((i) => i.campaignId === "winter_2026");\n');

    const trackedRes = runQaGate(dir);
    assert.equal(trackedRes.ok, false);
    assert.ok(trackedRes.staticRiskHits.some((h) => h.kind === 'hardcoded_campaign_or_id'));

    // Reset tracked file and add an UNTRACKED file with hazard
    writeFileSync(trackedFile, 'export const a = 1;\n');
    const untrackedFile = path.join(dir, 'studio/src/components/new-card.tsx');
    writeFileSync(untrackedFile, 'export const isSeries = modelId.startsWith("gpt-");\n');

    const untrackedRes = runQaGate(dir);
    assert.equal(untrackedRes.ok, false);
    assert.ok(untrackedRes.staticRiskHits.some((h) => h.kind === 'gpt_image_series_prefix_risk'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skips cleanly with ok=true when no merge-base exists instead of falling back to HEAD~1', () => {
  const dir = initTempRepo('shallow-feature');
  try {
    writeFileSync(path.join(dir, 'app.ts'), 'export const bad = items.find((i) => i.campaignId === "winter_2026");\n');
    execFileSync('git', ['add', 'app.ts'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'second commit'], { cwd: dir, stdio: 'ignore' });

    const res = runQaGate(dir);
    assert.equal(res.skipped, true);
    assert.equal(res.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
