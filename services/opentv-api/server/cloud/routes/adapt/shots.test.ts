import assert from 'node:assert/strict';
import { it } from 'node:test';
import { orderedShots, planMissing, productionScript, videoOptions } from './shots.ts';

const script = productionScript.parse({
  projectId: 'p', canvasId: 'c', runId: 'r',
  characters: [{ id: 'a', name: 'Lin', visualPrompt: 'red coat' }, { id: 'b', name: 'Pat', visualPrompt: 'green coat' }],
  shots: [{ characterIds: ['a'] }, { characterIds: ['b'] }, { characterIds: ['a', 'b'] }],
});
const nodes = [3, 1, 2].map(i => ({
  id: 'shot-' + i, type: 'video',
  data: { model: 'legacy', prompt: 'action ' + i, aspectRatio: '9:16', durationSec: 5 },
}));
const model = { model: 'm', kind: 'video', capabilities: {
  durations: { values: [4, 5] }, ratios: { values: ['9:16'] },
  resolutions: { values: ['720p'] }, supports_audio_toggle: true,
} };
const [option] = videoOptions([model]);

it('plans existing shot IDs in script order with only the relevant cast', () => {
  const shots = orderedShots(script, { nodes });
  assert.deepEqual(shots.map(s => s.id), ['shot-1','shot-2','shot-3']);
  assert.match(shots[0].prompt, /red coat/);
  assert.doesNotMatch(shots[0].prompt, /green coat/);
  assert.match(shots[2].prompt, /red coat.*green coat/s);
  const steps = planMissing(shots, option, false);
  assert.deepEqual(steps.map(s => s.parents), [[], ['shot-1'], ['shot-2']]);
  assert.equal(JSON.parse(steps[0].body).generate_audio, true);
  assert.equal(JSON.parse(steps[0].body).model, 'm');
});

it('previews only one missing shot, resumes without rebilling outputs and refuses an empty batch', () => {
  const shots = orderedShots(script, { nodes: nodes.map(n => n.id !== 'shot-1' ? n : {
    ...n, data: { ...n.data, status: 'completed', outputAssets: [{ id: 'v', kind: 'video' }] },
  }) });
  assert.deepEqual(planMissing(shots, option, true).map(s => s.nodeId), ['shot-2']);
  assert.deepEqual(planMissing(shots, option, false).map(s => s.parents), [[], ['shot-2']]);
  assert.throws(() => planMissing(shots.map(s => ({ ...s, asset: 'v' })), option, false), /NO_MISSING_SHOTS/);
});

it('retakes one completed shot without buying missing neighbors or replaying its parents', () => {
  const shots = orderedShots(script, { nodes }).map((s, i) => i === 1 ? { ...s, asset: 'old' } : s);
  const retake = { nodeId: 'shot-2', asset: 'old' };
  const plan = planMissing(shots, option, false, retake);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].nodeId, 'shot-2');
  assert.deepEqual(plan[0].parents, []);
  assert.equal(JSON.parse(plan[0].body).prompt, shots[1].prompt);
  assert.throws(() => planMissing(shots, option, true, retake), /QUOTE_CHANGED/);
  assert.throws(() => planMissing(shots, option, false, { ...retake, nodeId: 'shot-1' }), /QUOTE_CHANGED/);
  assert.throws(() => planMissing(shots, option, false, { ...retake, asset: 'other' }), /QUOTE_CHANGED/);
  assert.throws(() => planMissing(shots, { ...option, durations: [6] }, false, retake), /UNSUPPORTED_PROFILE/);
});

it('fails closed on graph drift, disabled models, unsupported durations and aspect ratios', () => {
  assert.throws(() => orderedShots(script, { nodes: nodes.slice(1) }), /CANVAS_CHANGED/);
  assert.throws(() => orderedShots(script, { nodes: [nodes[0],nodes[0],nodes[2]] }), /CANVAS_CHANGED/);
  assert.deepEqual(videoOptions([{ ...model, enabled: false }, { kind: 'image' }]), []);
  const shots = orderedShots(script, { nodes });
  assert.throws(() => planMissing(shots, { ...option, durations: [4] }, false), /UNSUPPORTED_PROFILE/);
  assert.throws(() => planMissing(shots, { ...option, ratios: ['1:1'] }, false), /UNSUPPORTED_PROFILE/);
});

it('does not rebill stale, invalid or missing completed outputs', () => {
  for (const change of [
    { stale: true },
    { status: 'completed' },
    { status: 'completed', outputAssets: [{ id: 'photo', kind: 'image' }] },
    { status: 'failed', outputAssets: [{ id: 'previous', kind: 'video' }] },
  ]) {
    assert.throws(() => orderedShots(script, { nodes: nodes.map(n => ({ ...n, data: { ...n.data, ...change } })) }), /CANVAS_CHANGED/);
  }
});

it('keeps shared lighting and location across cuts without importing a different scene', () => {
  const locations = productionScript.parse({
    ...script, visualStyle: 'warm dawn', scenes: [
      { id: 'stall', visualPrompt: 'steel counter', description: 'lamps on the left' }, { id: 'park', description: 'wooden bench' },
    ], shots: [{ sceneId: 'stall' }, { sceneId: 'stall' }, { sceneId: 'park' }],
  });
  const steps = planMissing(orderedShots(locations, { nodes }), option, false);
  const prompts = steps.map(s => JSON.parse(s.body).prompt);
  for (const prompt of prompts.slice(0, 2)) {
    assert.match(prompt, /warm dawn.*steel counter.*lamps on the left/s);
    assert.doesNotMatch(prompt, /wooden bench/);
  }
  assert.match(prompts[2], /warm dawn.*wooden bench/s);
  assert.doesNotMatch(prompts[2], /steel counter/);
});

it('prefers the lowest priced Kling tier when 720p is unavailable', () => {
  const [kling] = videoOptions([{ ...model, model: 'kling-4.5-preview', capabilities: {
    ...model.capabilities, resolutions: { values: ['1080p', '480p'] },
  } }]);
  assert.equal(kling.resolution, '480p');
});

it('retains normalized H3 and uppercase tiers and honors an explicit catalog default', () => {
  const options = (id: string, values: string[], preferred?: string) =>
    videoOptions([{ ...model, model: id, capabilities: {
      ...model.capabilities, resolutions: { values, default: preferred },
    } }])[0]?.resolution;
  assert.equal(options('minimax-h3', ['720p', '1080p']), '768p');
  assert.equal(options('minimax-h3', ['720P']), '768p');
  assert.equal(options('other', ['720P', '1080p']), '720p');
  assert.equal(options('other', ['4K', '2K'], '4K'), '4k');
});

it('accepts array resolution capabilities in Adapt without losing the catalog default', () => {
  const options = videoOptions([
    { ...model, model: 'kling-4.5-preview', capabilities: { ...model.capabilities, resolutions: ['1080p', '480p'] } },
    { ...model, model: 'minimax-h3', capabilities: {
      ...model.capabilities, resolutions: ['720p', '1080p'], defaultResolution: '1080p',
    } },
  ]);
  assert.deepEqual(options.map(option => option.resolution), ['480p', '1080p']);
});

it('honors the snake_case catalog default for adaptation quotes and orders', () => {
  const [choice] = videoOptions([{ ...model, capabilities: {
    ...model.capabilities, resolutions: ['1080p', '480p'], default_resolution: '1080p',
  } }]);
  assert.equal(choice.resolution, '1080p');
  assert.equal(JSON.parse(planMissing(orderedShots(script, { nodes }), choice, true)[0].body).resolution, '1080p');
});

it('prefers 1080p over 2K regardless of catalog order unless 2K is the declared default', () => {
  const option = (resolutions: string[], defaultResolution?: string) =>
    videoOptions([{ ...model, capabilities: { ...model.capabilities, resolutions, defaultResolution } }])[0];
  assert.equal(option(['2K', '1080p']).resolution, '1080p');
  assert.equal(option(['1080p', '2K']).resolution, '1080p');
  assert.equal(option(['1080p', '2K'], '2K').resolution, '2k');
});

it('keeps video rows with null resolution defaults and honors the next available default', () => {
  const [choice] = videoOptions([{ ...model, capabilities: {
    ...model.capabilities, resolutions: { values: ['480p', '1080p'], default: null },
    defaultResolution: null, default_resolution: null,
  } }]);
  assert.equal(choice?.resolution, '480p');
  const [snake] = videoOptions([{ ...model, capabilities: {
    ...model.capabilities, resolutions: ['480p', '1080p'], defaultResolution: null, default_resolution: '1080p',
  } }]);
  assert.equal(snake?.resolution, '1080p');
});

it('uses named portraits only for visible cast and opt-in multi-reference profiles', () => {
  const portraits = productionScript.parse({ ...script,
    characters: script.characters.map(c => ({ ...c, libraryItemId: 'cast-' + c.id })) });
  const shots = orderedShots(portraits, { nodes });
  const multi = { ...model, capabilities: { ...model.capabilities, max_input_images: 4 } };
  const [capable, frames, limited] = videoOptions([multi,
    { ...multi, capabilities: { ...model.capabilities, max_input_images: 2 } },
    { ...multi, input_schema: { properties: { images: { items: { properties: { role: { enum: ['first_frame'] } } } } } } }]);
  assert.equal(capable.castReferenceLimit, 4);
  for (const m of [option, frames, limited]) {
    assert.deepEqual(planMissing(shots, m, false, undefined, true), planMissing(shots, m, false));
  }
  assert.equal(planMissing(shots, capable, false)[0].staticAssets, undefined);
  const actual = planMissing(shots, capable, false, undefined, true);
  assert.deepEqual(actual.map(s => s.staticAssets?.map(a => a.assetId)), [['cast-a'], ['cast-b'], ['cast-a','cast-b']]);
  assert.equal(actual[2].modality, 'video');
  assert.deepEqual(actual[2].staticAssets?.map(a => a.role), ['reference', 'reference']);
  const body = JSON.parse(actual[2].body);
  assert.match(body.prompt, /图1为Lin.*图2为Pat/);
  assert.equal(body.model, 'm');
  assert.equal(body.ratio, '9:16');
  assert.equal(body.generate_audio, true);
});
