import { expect, it } from 'vitest';
import type { Model } from '../../../shared/gateway';
import { DRAMA_AD_MODEL_PRESETS } from '../../../shared/workflow-apps';
import {
  analyzeDraft, estimateDraftBatch, pickPreferredCatalogModel, PREFERRED_VIDEO_MODEL_IDS,
} from './dramaAdHelpers';
import { incompatibleDramaClip } from '../../../shared/drama-ad-video';

const short: Model = {
  id: 'opendesign:magi-2', modelId: 'magi-2', label: 'Magi 2', provider: 'opendesign',
  source: 'live', modality: 'video', mode: 'text-to-video', maxInputImages: 4, nativeOptions: { durations: [4, 5] },
};
const long: Model = {
  ...short, id: 'opendesign:seedance', modelId: 'doubao-seedance-2-6-261215', label: 'Seedance 2.6',
  nativeOptions: { durations: [4, 5, 6, 7, 8, 9, 10] },
};

it('keeps the six original scenes and their timing when a short model cannot render them', () => {
  const seconds = [9, 9, 8, 9, 10, 10];
  const script = seconds.map((sec, i) =>
    '(' + (i + 1) + ') ' + sec + 's\n店主（画外）：拿起这只杯子，看看背面的花纹。\n客人：我看到了。',
  ).join('\n');
  const draft = analyzeDraft({ id: 'draft', title: '杯子', script, selected: true });
  const { shots } = draft.plan;
  const pick = (id: string | null) => pickPreferredCatalogModel([short, long], [], PREFERRED_VIDEO_MODEL_IDS, id, shots);
  expect(pick(null)).toBe(long);
  expect(incompatibleDramaClip(pick(short.id), shots)).toBe(9);
  expect(shots.map(clip => clip.durationSec)).toEqual(seconds);
  expect(shots.every(clip => clip.lines[0].offscreen && !clip.lines[1].offscreen)).toBe(true);
  expect(draft.sec).toBe(55);
  const preset = DRAMA_AD_MODEL_PRESETS.find(p => p.modelId === long.modelId)!;
  expect(estimateDraftBatch(preset, [shots.length], 'auto').totalUsd).toBeCloseTo(preset.castUsd + 6 * preset.shotUsd);
});
