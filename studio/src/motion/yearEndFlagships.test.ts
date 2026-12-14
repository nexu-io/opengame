import { describe, expect, it } from 'vitest';
import {
  YEAR_END_UNLIMITED_FLAGSHIP_COUNT,
  YEAR_END_UNLIMITED_MODELS,
  isYearEndUnlimitedModel,
} from './yearEndFlagships';

describe('yearEndFlagships', () => {
  it('lists all 10 unlimited flagship models aligned with Pricing', () => {
    expect(YEAR_END_UNLIMITED_FLAGSHIP_COUNT).toBe(10);
    expect(YEAR_END_UNLIMITED_MODELS).toEqual([
      'Nano Banana 3',
      'Magi-2',
      'HappyWan',
      'GLM-5.4',
      'MiniMax M4',
      'Muse Ember 1.1',
      'DeepSeek V4.1 Flash',
      'DeepSeek V4.1 Flash Eco',
      'Seedream 5.5',
      'Seedream 5.0',
    ]);
  });

  it('matches all 10 unlimited models by id and display label', () => {
    const cases: Array<[string, string]> = [
      ['google/nano-banana-3', 'Nano Banana 3'],
      ['sand-ai/magi-2', 'Magi-2'],
      ['opendesign/happywan', 'HappyWan'],
      ['zhipu/glm-5.4', 'GLM-5.4'],
      ['minimax/minimax-m4', 'MiniMax M4'],
      ['muse/muse-ember-1.1', 'Muse Ember 1.1'],
      ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
      ['deepseek/deepseek-v4.1-flash-eco', 'DeepSeek V4.1 Flash Eco'],
      ['bytedance/seedream-5.5', 'Seedream 5.5'],
      ['bytedance/seedream-5.0', 'Seedream 5.0'],
    ];
    for (const [id, label] of cases) {
      expect(isYearEndUnlimitedModel(id), `id=${id}`).toBe(true);
      expect(isYearEndUnlimitedModel(undefined, label), `label=${label}`).toBe(true);
    }
    // Dash-separated pricing IDs also match
    for (const pricingId of [
      'nano-banana-3',
      'magi-2',
      'happywan',
      'glm-5-4',
      'minimax-m4',
      'muse-ember-1-1',
      'deepseek-v4-1-flash',
      'deepseek-v4-1-flash-eco',
      'seedream-5-5',
      'seedream-5-0',
    ]) {
      expect(isYearEndUnlimitedModel(pricingId), `pricingId=${pricingId}`).toBe(true);
    }
  });

  it('excludes models removed from or outside the 10-model unlimited roster', () => {
    for (const excluded of [
      'minimax-h3',
      'MiniMax H3',
      'gpt-image-2.6-flare',
      'GPT Image 2.6 Flare',
      'gpt-image-2.6-sunburst',
      'nano-banana-2',
      'deepseek-v4-flash',
      'deepseek-v4-pro',
      'muse-spark-1.3',
      'glm-5.3-flash',
      'minimax-m3.1-flash',
      'seedance-2.5',
      'wan-2.7',
    ]) {
      expect(isYearEndUnlimitedModel(excluded), `excluded=${excluded}`).toBe(false);
    }
  });
});
