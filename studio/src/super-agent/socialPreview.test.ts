import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { readPreview } from '../../opsSocialPreview';
import { prepareSocialPreview } from './socialPreview';
import { buildHandoffDraftSeed } from './optimisticHandoff';

function fixture() {
  const recipe = {
    name: 'surprise-unboxing', version: 3,
    single_take: { camera: '{duration}秒9:16', approach: ' approach', reveal: ' reveal', continuity: ' end' },
    opening: ' {place} {truck} {ribbon} {landing}', opening_defaults: { truck: 'truck' }, cast: ' pets',
    worlds: [
      { title: 'Other', place: 'not selected' },
      { title: '暮色星星派对', place: 'street', ribbon: 'stars', landing: 'thud', surprise: ' yawn', performance: ' dance', sound: ' sound' },
    ],
  };
  const fence = String.fromCharCode(96).repeat(3);
  const skillMarkdown = ['private notes', fence + 'json', JSON.stringify(recipe), fence].join('\n');
  const env = {
    OPS_PREVIEW_PUBLICATION: 'test', OPS_PREVIEW_MEDIA: 'https://media.example',
    OPS_PREVIEW_RECIPE: createHash('sha256').update(skillMarkdown).digest('hex'),
    OPS_PREVIEW_MAIN: 'https://example.org/resources/unit/channels/default/main.json',
  };
  const item = {
    id: recipe.name, title: '意外开箱', kind: 'template', studio: 'video', isVisible: true,
    preview: { coverImageUrl: env.OPS_PREVIEW_MEDIA + '/files/' + 'a'.repeat(64), previewVideoUrl: env.OPS_PREVIEW_MEDIA + '/files/' + 'b'.repeat(64) },
    agentSpec: { skillMarkdown }, governance: { sourceUrl: 'private' },
  };
  const items = [{ ...item, id: 'other-draft' }, item];
  const main = { environment: 'dev', channel: 'default', publicationId: 'test', resourceId: 'unit', content: { 'zh-CN': { items } } };
  return { env, main, item, items };
}

it('selects only one reviewed scene and carries it into the unsent home composer', () => {
  const { env, main } = fixture();
  const preview = readPreview(main, env);
  expect(Object.keys(preview).sort()).toEqual(['brief', 'id', 'poster', 'previewVideo', 'title']);
  expect(preview.brief).toBe('9:16 street truck stars thud approach reveal pets yawn dance sound end');
  const { card, draft } = prepareSocialPreview(preview);
  expect(card).toMatchObject({ category: 'social', aspect: '9:16', previewVideo: preview.previewVideo });
  const payload = draft('  wave  ', true);
  expect(payload).toMatchObject({ newChat: false, autoSend: false, interactionTrack: 'direct' });
  expect(payload.mode).toBeUndefined();
  const seed = buildHandoffDraftSeed(1, payload);
  expect(seed.text.endsWith('wave')).toBe(true);
  expect(seed.storyboard?.text).toContain(preview.brief);
  expect(seed.storyboard?.text).toContain('不做首帧');
  expect(draft('', false).prompt).toContain('pet photo');
});

it('rejects production, mismatched publications, unexpected media, duplicate or hidden cards and modified recipes', () => {
  const { env, main, item, items } = fixture();
  for (const change of [{ environment: 'prod' }, { channel: 'canary' }, { publicationId: 'new' }, { resourceId: 'other' }]) {
    expect(() => readPreview({ ...main, ...change }, env)).toThrow();
  }
  items.push(item);
  expect(() => readPreview(main, env)).toThrow();
  items.pop();
  item.isVisible = false;
  expect(() => readPreview(main, env)).toThrow();
  item.isVisible = true;
  expect(() => readPreview(main, { ...env, OPS_PREVIEW_MEDIA: 'https://other.example' })).toThrow();
  item.agentSpec.skillMarkdown += 'modified';
  expect(() => readPreview(main, env)).toThrow();
});
