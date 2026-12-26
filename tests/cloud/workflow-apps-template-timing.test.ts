import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commerceSampleScript, commerceSchedule, isTemplateExample, templateTimeline } from '../../shared/drama-ad-template.ts';
import { dramaSpeakerName, isDramaVoiceOnly } from '../../shared/drama-ad-timeline.ts';

// The second turn starts at exactly 6.625 seconds, a round-to-even case.
const tie = [
  '甲：' + '甲'.repeat(12) + '。' + '甲。'.repeat(10),
  '乙：乙乙乙乙乙。',
  ...Array(4).fill('甲：' + ('甲'.repeat(19) + '，').repeat(2)),
].join('\n');
const unicode = [
  '“【动作】',
  '甲对着乙说道：' + '𠮷'.repeat(23) + '🤣好，3秒！\\',
  '乙: ' + '好，好!?'.repeat(8),
  '画外甲：' + '甲'.repeat(26),
  '旁白：' + '乙，乙。'.repeat(6) + '”',
].join('\n');

describe('commerce dialogue offline estimate', () => {
  it('reserves the published cut for the exact example, ignoring only outer whitespace on each line', () => {
    const copy = commerceSampleScript.split('\n').map(line => '  ' + line + '  ').join('\r\n\r\n');
    assert.equal(isTemplateExample(copy, '  '), true);
    assert.equal(isTemplateExample(copy.replace('！', '。')), false);
    assert.equal(isTemplateExample(copy.replace('：', ':')), false);
    const plan = templateTimeline(copy);
    assert.ok(plan);
    assert.deepEqual(plan.roles, ['女孩', '外星人']);
    assert.equal(plan.turns, 14);
    assert.deepEqual(plan.shots.map(s => [s.durationSec, ...s.lines.map(l => l.startSec)]), [
      [9, 0.06, 2.12, 6.05], [9, 0.1, 4.38], [8, 0.08, 2.12, 3.94],
      [9, 0.1, 5.65], [10, 0.08, 4.65, 8.84], [10, 0.08, 6.02, 7.05],
    ]);
    assert.equal(plan.shots[3].lines[1].offscreen, true);
    assert.equal(plan.shots[4].lines[0].offscreen, true);
    assert.equal(plan.shots[4].lines[1].offscreen, undefined);
  });

  it('uses ordinary clause timing for adaptations, keeping every word across cuts', () => {
    assert.equal(isTemplateExample(commerceSampleScript, '改编'), false);
    const plan = templateTimeline(commerceSampleScript, '改编');
    assert.ok(plan);
    assert.deepEqual(plan.shots.map(s => s.durationSec), [8, 9, 10, 9, 9, 8]);
    assert.equal(plan.shots.flatMap(s => s.lines.map(l => l.text)).join(''),
      commerceSampleScript.split('\n').map(line => line.split('：')[1]).join(''));
    const edited = commerceSampleScript.replace('！', '。');
    assert.deepEqual(templateTimeline(edited)?.shots.map(s => s.durationSec), [8, 9, 10, 9, 9, 8]);
  });

  it('rounds exact ties to even and gives the first equally dense scene the extra second', () => {
    const plan = templateTimeline(tie);
    assert.ok(plan);
    assert.deepEqual(plan.shots.map(s => s.durationSec), [8, 10, 9, 9, 9]);
    assert.equal(plan.shots[0].lines[1].startSec, 6.62);
  });

  it('tracks actors, offscreen turns, trailing escapes and supplementary code points', () => {
    const plan = templateTimeline(unicode);
    assert.ok(plan);
    assert.equal(plan.turns, 4);
    assert.deepEqual(plan.roles, ['甲', '乙']);
    const lines = plan.shots.flatMap(s => s.lines);
    assert.equal(lines[0].text, '𠮷'.repeat(23) + '🤣');
    assert.ok(lines.some(l => l.offscreen && l.speaker === '甲'));
    assert.ok(lines.some(l => l.offscreen && l.speaker === '旁白'));
    assert.ok(lines.every(l => !l.text.includes('\\')));
  });

  it('leaves original timings, unsupported structures, languages and density to the regular planner', () => {
    for (const header of ['(1) 9s', '第2段：8秒', '预估时长：55秒', '（9秒）', '【总时长：55秒】', '说明']) {
      assert.equal(templateTimeline(header + '\n' + commerceSampleScript), undefined, header);
    }
    for (const script of [
      '甲：短。', '甲：' + '好'.repeat(72), '甲：' + '好'.repeat(312), '甲：' + '好。'.repeat(230),
      '甲：' + 'hello!'.repeat(20), '甲：' + '日本語です。'.repeat(15),
    ]) assert.equal(templateTimeline(script), undefined);
  });

  it('locks explicit timings or shorter Chinese scripts while keeping other languages and prose on the old path', () => {
    assert.equal(commerceSchedule(commerceSampleScript)?.templateId, 'commerce-dialogue/yam-v1');
    assert.equal(commerceSchedule(commerceSampleScript, 6, 'smart', '改编')?.templateId, 'commerce-dialogue');
    const short = commerceSampleScript.split('\n')[0];
    assert.equal(commerceSchedule(short)?.templateId, 'commerce-dialogue/locked');
    const timed = '(1) 8s\n' + short + '\n(2) 10s\n' + short;
    const schedule = commerceSchedule(timed);
    assert.equal(schedule?.templateId, 'commerce-dialogue/locked');
    assert.equal(schedule.timeline.timingMode, 'original');
    assert.deepEqual(schedule.timeline.shots.map(shot => shot.durationSec), [8, 10]);
    assert.equal(commerceSchedule(timed, 6, 'smart')?.timeline.timingMode, 'smart');
    assert.equal(commerceSchedule('甲：Hello!\n乙：Hello!'), undefined);
    assert.equal(commerceSchedule('甲：日本語です。日本語です。'), undefined);
    assert.equal(commerceSchedule('没有明确分行的自由文本。'), undefined);
  });

  it('matches the bundled Python director cue for cue', {
    skip: spawnSync('python3', ['-V']).status !== 0,
  }, () => {
    const scripts = [commerceSampleScript, commerceSampleScript, tie, unicode];
    const path = fileURLToPath(new URL('../../src/services/commerce-dialogue/director.py', import.meta.url));
    const actual = execFileSync('python3', ['-I', '-B', '-c', `
import json, runpy, sys
director = runpy.run_path(sys.argv[1])
sample, *others = json.load(sys.stdin)
print(json.dumps([director["example"](sample)["scenes"]] + [director["timeline"](s) for s in others]))
`, path], { encoding: 'utf8', input: JSON.stringify(scripts) });
    type Scene = { duration: number; lines: { speaker: string; start: number; text: string }[] };
    const scenes: Scene[][] = JSON.parse(actual);
    for (const [index, script] of scripts.entries()) {
      const preview = templateTimeline(script, index === 1 ? '改编' : undefined);
      assert.deepEqual(preview?.shots, scenes[index].map(s => ({
        durationSec: s.duration,
        lines: s.lines.map(l => ({
          speaker: dramaSpeakerName(l.speaker), text: l.text, startSec: l.start,
          ...(isDramaVoiceOnly(l.speaker) ? { offscreen: true } : {}),
        })),
      })));
    }
  });
});
