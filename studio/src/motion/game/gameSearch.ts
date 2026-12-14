import { rankSearchResults } from '../../../../shared/fuzzy-search';
import { compareGameCatalogOrder, type GameCard } from '../../../../shared/game-contract';
import type { Translate } from '../../i18n/messages';
import { buildGameSearchDoc, galleryGenreId } from '../../../../shared/game-gallery';
import { rankRelaxedGameMatches } from '../../../../shared/game-search';

export { buildGameSearchDoc };

export type GameSearchFallbackKind = 'none' | 'cross-category' | 'similar' | 'popular';

export interface GameSearchResult {
  /** Primary exact/synonym/fuzzy matches inside the current filtered scope. */
  readonly matches: GameCard[];
  /** Non-empty only when `matches` is empty and a search query was entered. */
  readonly fallbackKind: GameSearchFallbackKind;
  readonly fallbackGames: GameCard[];
}

export const GAME_POPULAR_SEARCH_TOPICS_ZH: readonly string[] = [
  '策略塔防',
  '3D 赛车',
  '肉鸽割草',
  '消除合成',
  '跑酷',
  '模拟经营',
];

export const GAME_POPULAR_SEARCH_TOPICS_EN: readonly string[] = [
  'Tower Defense',
  '3D Racing',
  'Roguelike',
  'Match & Merge',
  'Parkour',
  'Tycoon',
];

export function popularGameSearchTopics(locale: string): readonly string[] {
  return locale.startsWith('zh') ? GAME_POPULAR_SEARCH_TOPICS_ZH : GAME_POPULAR_SEARCH_TOPICS_EN;
}

/**
 * Picks diverse, curated popular games when a query has no direct or relaxed matches.
 */
function pickPopularFallbackGames(pool: readonly GameCard[], limit: number): GameCard[] {
  const ordered = [...pool].sort(compareGameCatalogOrder);
  const picked: GameCard[] = [];
  const genreCounts = new Map<string, number>();

  for (const game of ordered) {
    if (picked.length >= limit) break;
    const genre = galleryGenreId(game);
    const count = genreCounts.get(genre) ?? 0;
    if (count >= 2) continue;
    picked.push(game);
    genreCounts.set(genre, count + 1);
  }
  if (picked.length < limit) {
    const used = new Set(picked.map(g => g.id));
    for (const game of ordered) {
      if (picked.length >= limit) break;
      if (used.has(game.id)) continue;
      picked.push(game);
      used.add(game.id);
    }
  }
  return picked;
}

export function searchGamesWithFallback(
  scopedGames: readonly GameCard[],
  allPublishedGames: readonly GameCard[],
  query: string,
  options: {
    locale: string;
    t: Translate;
    isFilteredCategory: boolean;
    fallbackLimit?: number;
  },
): GameSearchResult {
  const needle = query.trim();
  const limit = options.fallbackLimit ?? 6;
  if (!needle) {
    return { matches: [...scopedGames], fallbackKind: 'none', fallbackGames: [] };
  }

  const toDoc = (game: GameCard) => buildGameSearchDoc(game, options.locale, options.t);
  const primary = rankSearchResults(scopedGames, needle, toDoc).map(r => r.item);
  if (primary.length > 0) {
    return { matches: primary, fallbackKind: 'none', fallbackGames: [] };
  }

  // Fallback 1: If user searched inside a single category tab, check all published games.
  if (options.isFilteredCategory && allPublishedGames.length > scopedGames.length) {
    const cross = rankSearchResults(allPublishedGames, needle, toDoc).map(r => r.item);
    if (cross.length > 0) {
      return {
        matches: [],
        fallbackKind: 'cross-category',
        fallbackGames: cross.slice(0, Math.max(limit, 8)),
      };
    }
  }

  // Fallback 2: Relaxed partial-term / character-similarity match across all published games.
  const searchPool = allPublishedGames.length > 0 ? allPublishedGames : scopedGames;
  const relaxed = rankRelaxedGameMatches(searchPool, needle, toDoc, { minScore: 0.45, limit });

  if (relaxed.length > 0) {
    return { matches: [], fallbackKind: 'similar', fallbackGames: relaxed };
  }

  // Fallback 3: Curated diverse popular games so the user never hits a dead blank wall.
  return {
    matches: [],
    fallbackKind: 'popular',
    fallbackGames: pickPopularFallbackGames(searchPool, limit),
  };
}

export function buildGameSearchCreatePrompt(query: string, locale: string): string {
  const q = query.trim();
  if (!q) return '';
  return locale.startsWith('zh')
    ? `帮我做一款「${q}」主题的可玩小游戏，玩法流畅、上手简单、画面精致。`
    : `Create a playable "${q}" game with crisp controls, clear goals, and polished visuals.`;
}
