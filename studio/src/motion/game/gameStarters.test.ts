import { describe, expect, it } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { gameStarters, resolveStarters, starterPage } from './gameStarters';
import { bundledGames } from './gameCatalog';

const card = (id: string, extra: Partial<GameCard> = {}) => ({ id, source: 'template', multiplayer: false, ...extra }) as GameCard;

describe('game prompt starters', () => {
  it('every starter points at a bundled single-player template', () => {
    const resolved = resolveStarters(bundledGames);
    expect(resolved.map(item => item.templateId)).toEqual(gameStarters.map(item => item.templateId));
  });
  it('drops starters whose template is missing, multiplayer, external or not a template', () => {
    const games = [card('screw-puzzle'), card('catch-goose-3d', { multiplayer: true }), card('tile-stack', { source: 'mine' }), card('crowd-rush-3d', { external: true } as Partial<GameCard>)];
    expect(resolveStarters(games).map(item => item.templateId)).toEqual(['screw-puzzle']);
  });
  it('rotates pages of four and wraps around', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    expect(starterPage(items, 0)).toEqual([1, 2, 3, 4]);
    expect(starterPage(items, 1)).toEqual([5, 6, 7, 8]);
    expect(starterPage(items, 2)).toEqual([1, 2, 3, 4]);
    expect(starterPage([1, 2], 3)).toEqual([1, 2]);
  });
});
