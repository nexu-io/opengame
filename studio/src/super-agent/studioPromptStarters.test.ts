import { describe, expect, it } from 'vitest';
import { bundledGames } from '../motion/game/gameCatalog';
import {
  getStudioPromptStarters,
  getStudioRandomInspirations,
  pickNextRandomInspiration,
  resolvePromptStarterStudio,
  type PromptStarterStudio,
} from './studioPromptStarters';

const ALL_STUDIOS: PromptStarterStudio[] = [
  'default',
  'game',
  'motion',
  'design',
  'image',
  'video',
  'music',
  'sfx',
  'speech',
];

describe('studioPromptStarters', () => {
  it('provides curated visual cards and a 10-item non-overlapping random inspiration pool per studio', () => {
    for (const studio of ALL_STUDIOS) {
      for (const locale of ['en', 'zh-CN']) {
        const cards = getStudioPromptStarters(studio, locale);
        const pool = getStudioRandomInspirations(studio, locale);

        expect(cards.length).toBeGreaterThanOrEqual(3);
        expect(pool).toHaveLength(10);

        const cardPrompts = new Set(cards.map(card => card.prompt.trim()));
        for (const card of cards) {
          expect(card.label.trim().length).toBeGreaterThan(0);
          expect(card.hint.trim().length).toBeGreaterThan(0);
          expect(card.prompt.trim().length).toBeGreaterThan(10);
          expect(card.coverUrl.length).toBeGreaterThan(0);
        }
        for (const prompt of pool) {
          expect(prompt.trim().length).toBeGreaterThan(10);
          expect(cardPrompts.has(prompt.trim())).toBe(false);
        }
      }
    }
  });

  it('picks a different random inspiration without repeating current text or last pick', () => {
    const pool = ['Prompt A', 'Prompt B', 'Prompt C'];
    for (let i = 0; i < 12; i += 1) {
      const picked = pickNextRandomInspiration(pool, 'Prompt A', 'Prompt B');
      expect(picked).toBe('Prompt C');
    }
  });

  it('maps Super Agent mode ids accurately and returns null for non-studio modes', () => {
    expect(resolvePromptStarterStudio(undefined)).toBe('default');
    expect(resolvePromptStarterStudio('game')).toBe('game');
    expect(resolvePromptStarterStudio('motion')).toBe('motion');
    expect(resolvePromptStarterStudio('design')).toBe('design');
    expect(resolvePromptStarterStudio('media')).toBe('video');
    expect(resolvePromptStarterStudio('audio')).toBe('music');
    expect(resolvePromptStarterStudio('audio', 'sfx')).toBe('sfx');
    expect(resolvePromptStarterStudio('audio', 'voiceover')).toBe('speech');
    expect(resolvePromptStarterStudio('audio', 'speech')).toBe('speech');
    expect(resolvePromptStarterStudio('coding')).toBeNull();
    expect(resolvePromptStarterStudio('research')).toBeNull();
  });

  it('backs every Game Studio starter card with a real bundled playable game template', () => {
    const bundledIds = new Set(bundledGames.map(game => game.id));
    const gameCards = getStudioPromptStarters('game', 'zh-CN');
    expect(gameCards).toHaveLength(4);
    for (const card of gameCards) {
      expect(card.gameTemplateId).toBeTruthy();
      expect(bundledIds.has(card.gameTemplateId!)).toBe(true);
    }
    const defaultCards = getStudioPromptStarters('default', 'en');
    expect(defaultCards).toHaveLength(4);
    for (const card of defaultCards) {
      const hasTemplate = Boolean(card.gameTemplateId || card.motionTemplateId || card.designTemplate?.id);
      expect(hasTemplate).toBe(true);
      if (card.gameTemplateId) {
        expect(bundledIds.has(card.gameTemplateId)).toBe(true);
      }
    }
  });
});
