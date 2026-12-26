import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { commerceSchedule, commerceSampleScript } from '../../shared/drama-ad-template.ts';
import { compileDramaAdVideoPrompt, verifyDramaSourceTimeline } from '../../src/services/workflow-app-drama-director.ts';
import { commercePlanner } from '../../src/services/workflow-app-drama-template.ts';
import { buildDramaAdTurnaroundPrompt, DEFAULT_DRAMA_AD_CONFIG as config } from '../../src/services/workflow-app-runner-helpers.ts';

const script = '(1) 8s\n店主：这是我原来用的。\n客人：换这只试试！\n(2) 5s\n店主（画外）：看，水滴落在桌上。';
const output = {
  title: '换杯', cast: '店主与客人三视图和两个杯子。',
  continuity: '店主站在客人左侧。窗边的榆木桌，右侧自然光。',
  keywords: ['水滴', '赠品'], shots: [
    { name: '换杯', camera: '0–4秒 店主放下旧杯。4–8秒 客人把新杯递过来，杯底轻响。' },
    { name: '水滴', camera: '0–2秒 同一张榆木桌上的手指近景。2–5秒 侧逆光，水滴沿着杯壁落到桌面，滴答声。' },
  ],
};

async function prepare(source: string, adaptationNote?: string) {
  return commercePlanner({
    title: '测试', requestId: 'test', config, script: source, adaptationNote,
    commerce: commerceSchedule(source, 6, undefined, adaptationNote),
  });
}

describe('Commerce director contract', () => {
  it('uses the complete packaged Skill, locked dialogue and original camera schema even for short timed scripts', async () => {
    const planner = (await prepare(script))!;
    const skill = readFileSync(new URL('../../src/services/commerce-dialogue/skills/commerce-dialogue/SKILL.md', import.meta.url), 'utf8');
    assert.equal(planner.instructions, skill.split('---').slice(2).join('---'));
    assert.equal(planner.model, 'deepseek-v4-flash');
    const payload = JSON.parse(planner.text);
    assert.deepEqual(Object.keys(payload), ['source', 'scenes', 'direction', 'roster']);
    assert.deepEqual(payload.roster.map((r: { name: string }) => r.name), ['店主', '客人']);
    assert.equal(payload.scenes[1].lines[0].speaker, '画外店主');
    const plan = await planner.complete(output, planner.model);
    assert.equal(plan.templateId, 'commerce-dialogue/locked');
    assert.equal(buildDramaAdTurnaroundPrompt({ plan, config }), output.cast);
    assert.deepEqual(plan.lockedKeywords, ['水滴']);
    verifyDramaSourceTimeline(script, 6, plan.beats, 'original', plan.templateId);
    assert.deepEqual(plan.beats.map(scene => scene.durationSec), [8, 5]);
    const [a, b] = plan.beats.map(shot => compileDramaAdVideoPrompt({ shot, plan, hasProductReference: true }));
    assert.equal(a.split('\n')[2], output.shots[0].camera);
    assert.match(b, /榆木桌/);
    assert.match(b, /画外店主/);
    assert.doesNotMatch(b, /图2|山药片|旧杯/);
    assert.match(plan.srt, /水滴落在桌上/);
  });

  it('sends variants and other eligible scripts to the original general planner and validates every directed scene', async () => {
    const planner = (await prepare(commerceSampleScript, '改成郊外露营'))!;
    const payload = JSON.parse(planner.text);
    assert.equal(payload.direction, '改成郊外露营');
    assert.deepEqual(payload.scenes.map((s: { duration: number }) => s.duration), [8, 9, 10, 9, 9, 8]);
    const shots = payload.scenes.map((_: unknown, i: number) => ({ name: String(i), camera: '0秒 户外露营，切手部近景。' }));
    const response = { ...output, cast: '女孩和外星人三视图', continuity: '女孩和外星人在营地。', shots };
    const plan = await planner.complete(response, planner.model);
    verifyDramaSourceTimeline(commerceSampleScript, 6, plan.beats, 'smart', plan.templateId);
    assert.equal(plan.templateId, 'commerce-dialogue');
    assert.doesNotMatch(plan.beats[0].visualPrompt, /胡桃木|牛皮纸/);
    await assert.rejects(planner.complete({ ...response, cast: '女孩' }, planner.model), /缺少角色名/);
    await assert.rejects(planner.complete({ ...response, shots: shots.slice(1) }, planner.model), /分镜 JSON/);
    await assert.rejects(planner.complete({ ...response, shots: shots.map(() => ({ camera: '' })) }, planner.model), /分镜 JSON/);
    assert.equal(await prepare('Host: Welcome!'), undefined);
    assert.equal(await prepare('晨曦中的玻璃杯。'), undefined);
  });
});
