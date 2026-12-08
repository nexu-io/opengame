import { Button } from 'open-design-ui/button';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { GameCard } from '../../../shared/game-contract';
import { gameBadge, gameTag, gameTagLabel } from '../../../shared/game-tags';
import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { useI18n } from '../i18n/I18n';
import { Skeleton } from '../components/ui/Skeleton';
import { RemixIcon } from '../icons/RemixIcons';
import { AssetHoverVideo } from './AssetHoverVideo';
import { ExploreShelf } from './ExploreShelf';
import {
  bundledGames,
  communityGames,
  communityPostViews,
  coverUrl,
  gameApi,
  genreLabels,
  isMarketGame,
  isTopEarningGame,
  styleLabels,
} from './game/gameCatalog';
import { LEADERBOARD_IP_EXCLUDED } from './game/gameLeaderboardData';
import { bundledMarketTrendsSnapshot, detectDefaultTrendRegion, type MarketTrendRegion } from './game/gameMarketTrends';
import { gamePreviewUrl } from './game/gamePreviewUrl';
import { localizedGameTitle } from './game/gameSuperAgent';
import { send, slugField } from './reporting';
import './homeLanding.css';

/** One screen on home: two rows of the four-column grid (CSS trims to two rows on narrower grids). */
const PAGE = 8;
const HOT_COMMUNITY_VIEWS_THRESHOLD = 300_000;
const MAX_HOT_BADGES = 4;
const HOVER_VIDEO_DELAY_MS = 150;

export type HomeGameCategoryId = 'all' | string;

export type HomeGameTag = {
  key: string;
  label: string;
  tone?: 'hot';
};

/** Resolve the fine-grained catalog genre id when available, falling back to the legacy genre. */
export function resolveGameGenreId(game: Pick<GameCard, 'genre' | 'genreId'>): string {
  if (game.genreId && gameTag(`genre-${game.genreId}`)) return game.genreId;
  return game.genre;
}

/** Interleave primary and secondary lists at a fixed stride so viral community hits mix into official templates. */
function interleaveLists<T>(primary: readonly T[], secondary: readonly T[], stride: number): T[] {
  if (!primary.length) return [...secondary];
  if (!secondary.length) return [...primary];
  const merged: T[] = [];
  let secondIndex = 0;
  for (let i = 0; i < primary.length; i += 1) {
    merged.push(primary[i]);
    if ((i + 1) % stride === 0 && secondIndex < secondary.length) {
      merged.push(secondary[secondIndex]);
      secondIndex += 1;
    }
  }
  while (secondIndex < secondary.length) {
    merged.push(secondary[secondIndex]);
    secondIndex += 1;
  }
  return merged;
}

/** Build a rank map from curated regional market trend templates (without arbitrary fallback entries). */
function buildTrendRankMap(region: MarketTrendRegion): Map<string, number> {
  const regionalTrends = [
    ...(bundledMarketTrendsSnapshot.regions[region] ?? []),
    ...bundledMarketTrendsSnapshot.regions.global.filter(
      globalTrend => !(bundledMarketTrendsSnapshot.regions[region] ?? []).some(
        localTrend => localTrend.mechanicId === globalTrend.mechanicId,
      ),
    ),
  ];
  const rank = new Map<string, number>();
  let nextRank = 1;
  for (let pass = 0; pass < 4; pass += 1) {
    for (const trend of regionalTrends) {
      const id = trend.recommendedTemplateIds[pass];
      if (!id || rank.has(id)) continue;
      rank.set(id, nextRank);
      nextRank += 1;
    }
  }
  return rank;
}

/**
 * Rank Explore home games by popularity so the first screen surfaces trending official templates
 * interleaved with viral, embeddable community hits rather than dumping all community links first.
 * Only the top few headliners receive a visible Hot badge to avoid repetitive badge clutter.
 */
export function sortHomeGames(
  games: readonly GameCard[],
  region: MarketTrendRegion,
): { ordered: GameCard[]; hotBadgeIds: Set<string> } {
  const trendRank = buildTrendRankMap(region);

  const isViralEmbeddableCommunity = (game: GameCard) =>
    game.source === 'community'
    && Boolean(game.external?.embeddable)
    && (communityPostViews.get(game.id) ?? 0) >= HOT_COMMUNITY_VIEWS_THRESHOLD;

  const isHotTemplate = (game: GameCard) =>
    game.source !== 'community' && (trendRank.has(game.id) || Boolean(game.badges?.includes('hot')));

  const hotTemplates: GameCard[] = [];
  const hotCommunity: GameCard[] = [];
  const topEarningTemplates: GameCard[] = [];
  const otherCommunity: GameCard[] = [];
  const restTemplates: GameCard[] = [];

  for (const game of games) {
    if (isHotTemplate(game)) {
      hotTemplates.push(game);
    } else if (isViralEmbeddableCommunity(game)) {
      hotCommunity.push(game);
    } else if (game.source !== 'community' && isTopEarningGame(game)) {
      topEarningTemplates.push(game);
    } else if (game.source === 'community') {
      otherCommunity.push(game);
    } else {
      restTemplates.push(game);
    }
  }

  hotTemplates.sort((a, b) => {
    const rankA = trendRank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const rankB = trendRank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    const previewDiff = Number(Boolean(gamePreviewUrl(b.id))) - Number(Boolean(gamePreviewUrl(a.id)));
    if (previewDiff !== 0) return previewDiff;
    const earnDiff = Number(isTopEarningGame(b)) - Number(isTopEarningGame(a));
    if (earnDiff !== 0) return earnDiff;
    return b.createdAt.localeCompare(a.createdAt);
  });

  hotCommunity.sort((a, b) => (communityPostViews.get(b.id) ?? 0) - (communityPostViews.get(a.id) ?? 0));
  otherCommunity.sort((a, b) => {
    const embedDiff = Number(Boolean(b.external?.embeddable)) - Number(Boolean(a.external?.embeddable));
    if (embedDiff !== 0) return embedDiff;
    return (communityPostViews.get(b.id) ?? 0) - (communityPostViews.get(a.id) ?? 0);
  });

  const tier1 = interleaveLists(hotTemplates, hotCommunity, 3);
  const hotBadgeIds = new Set<string>(tier1.slice(0, MAX_HOT_BADGES).map(game => game.id));
  const tier2 = interleaveLists(topEarningTemplates, otherCommunity.filter(game => (communityPostViews.get(game.id) ?? 0) > 0), 4);
  const seenTier2 = new Set(tier2.map(game => game.id));
  const remainingCommunity = otherCommunity.filter(game => !seenTier2.has(game.id));
  const ordered = [...tier1, ...tier2, ...restTemplates, ...remainingCommunity];
  return { ordered, hotBadgeIds };
}

/** Build concise, localized card tags (optional headliner Hot badge + genre + mechanic/style/orientation). */
export function buildHomeGameTags(
  game: GameCard,
  locale: string,
  hotBadgeIds: ReadonlySet<string>,
  t: (key: string, params?: Record<string, string | number>, context?: string) => string,
): HomeGameTag[] {
  const tags: HomeGameTag[] = [];
  const seenLabels = new Set<string>();
  const push = (key: string, label: string | undefined, tone?: 'hot') => {
    const clean = label?.trim();
    if (!clean) return;
    const norm = clean.toLowerCase();
    if (seenLabels.has(norm)) return;
    seenLabels.add(norm);
    tags.push({ key, label: clean, tone });
  };

  if (hotBadgeIds.has(game.id)) {
    const badge = gameBadge('hot');
    if (badge) push('badge-hot', gameTagLabel(badge, locale), 'hot');
  }

  const genreId = resolveGameGenreId(game);
  const genreTag = gameTag(`genre-${genreId}`);
  push(
    `genre-${genreId}`,
    genreTag ? gameTagLabel(genreTag, locale) : t(genreLabels[game.genre], undefined, 'game genre'),
  );

  const mechanicId = game.tagIds?.find(id => id.startsWith('mechanic-'));
  const mechanicTag = mechanicId ? gameTag(mechanicId) : undefined;
  if (mechanicTag) {
    push(mechanicTag.id, gameTagLabel(mechanicTag, locale));
  } else if (game.style) {
    push(`style-${game.style}`, t(styleLabels[game.style]));
  } else if (game.orientation === 'portrait') {
    push('format-portrait', t('Portrait'));
  }

  return tags.slice(0, 3);
}

/** Build Explore game shelf categories: All, followed by fine-grained genres sorted by catalog volume. */
export function buildHomeGameCategories(
  games: readonly GameCard[],
  locale: string,
  t: (key: string, params?: Record<string, string | number>, context?: string) => string,
): readonly (readonly [HomeGameCategoryId, string])[] {
  const counts = new Map<string, number>();
  for (const game of games) {
    const genreId = resolveGameGenreId(game);
    counts.set(genreId, (counts.get(genreId) ?? 0) + 1);
  }
  const genreIds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);

  const categories: Array<readonly [HomeGameCategoryId, string]> = [['all', 'All']];
  for (const id of genreIds) {
    const entry = gameTag(`genre-${id}`);
    const fallback = genreLabels[id as keyof typeof genreLabels] ?? id;
    categories.push([id, entry ? gameTagLabel(entry, locale) : t(fallback, undefined, 'game genre')]);
  }
  return categories;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function HomeGameCard({
  game,
  index,
  locale,
  tags,
  onOpen,
}: {
  game: GameCard;
  index: number;
  locale: string;
  tags: readonly HomeGameTag[];
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLElement>(null);
  const playCue = useRef<HTMLSpanElement>(null);
  const cueTilt = useRef<Animation | null>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const [hoverPreviewActive, setHoverPreviewActive] = useState(false);
  const previewSrc = game.source !== 'mine' ? gamePreviewUrl(game.id) : undefined;

  useEffect(() => () => window.clearTimeout(previewTimer.current), []);

  function startHoverPreview(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'mouse' || !previewSrc || prefersReducedMotion()) return;
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => setHoverPreviewActive(true), HOVER_VIDEO_DELAY_MS);
  }

  function stopHoverPreview() {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
    setHoverPreviewActive(false);
  }

  function followPointer(event: PointerEvent<HTMLButtonElement>) {
    const cue = playCue.current;
    const card = cardRef.current;
    if (event.pointerType !== 'mouse' || !cue || !card) return;
    const bounds = card.getBoundingClientRect();
    const offset = 12;
    const isMoving = event.type === 'pointermove';
    cue.toggleAttribute('data-following', isMoving);
    cue.style.translate = `${event.clientX - bounds.left + offset}px ${event.clientY - bounds.top + offset}px`;
    if (!isMoving) {
      cueTilt.current?.cancel();
      return;
    }
    const angle = Math.max(-5, Math.min(5, event.movementX * 0.14 + event.movementY * 0.18));
    if (
      Math.abs(angle) >= 1
      && cueTilt.current?.playState !== 'running'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: no-preference)').matches
    ) {
      cueTilt.current = cue.animate(
        [{ rotate: '0deg' }, { rotate: `${angle}deg`, offset: 0.22 }, { rotate: '0deg' }],
        { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' },
      );
    }
  }

  return (
    <article ref={cardRef} className="om-gallery-card om-home-game-card">
      <div className="om-gallery-card-media">
        <Button
          variant="plain"
          className="motion-gallery-card-cover om-gallery-cover"
          style={{ aspectRatio: '16 / 10' }}
          aria-label={localizedGameTitle(game, locale)}
          onPointerEnter={event => {
            followPointer(event);
            startHoverPreview(event);
          }}
          onPointerMove={followPointer}
          onPointerLeave={stopHoverPreview}
          onPointerCancel={stopHoverPreview}
          onClick={() => {
            stopHoverPreview();
            send('ui_click', {
              page_name: 'explore',
              area: 'explore_featured',
              element: 'open_game',
              position: index + 1,
              ...slugField('game_id', game.id),
            });
            onOpen();
          }}
        >
          <img src={coverUrl(game)!} alt="" loading="lazy" className="om-home-game-cover" />
          {hoverPreviewActive && previewSrc && (
            <AssetHoverVideo src={previewSrc} className="om-home-game-preview-video" />
          )}
          <span className="om-gallery-card-shade" />
          <span className="om-gallery-card-bottom">
            <span className="om-gallery-card-caption"><strong>{localizedGameTitle(game, locale)}</strong></span>
          </span>
        </Button>
      </div>
      <span className="om-home-game-play-cue" ref={playCue} aria-hidden="true">
        <RemixIcon name="gamepad-line" size={15} />
        {t('Play now', undefined, 'Explore game')}
      </span>
      <div className="om-motion-template-tags">
        {tags.map(tag => (
          <span
            key={tag.key}
            className={tag.tone === 'hot' ? 'om-badge om-home-game-badge-hot' : 'om-badge'}
          >
            {tag.label}
          </span>
        ))}
      </div>
    </article>
  );
}

/**
 * Game templates on home, in the same shelf as Motion templates: title + "All templates",
 * fine-grained genre chips, a count, and a four-column grid sorted by popularity with hover video previews.
 */
export function HomeGameShelf({ onOpenGame, onOpenAll }: { onOpenGame: (id: string) => void; onOpenAll: () => void }) {
  const { t, locale, formatNumber } = useI18n();
  const [catalog, setCatalog] = useState<GameCard[] | null>(null);
  const [category, setCategory] = useState<HomeGameCategoryId>('all');
  const [limit, setLimit] = useState(PAGE);
  void setLimit;
  useEffect(() => {
    let active = true;
    const fallback = getCachedCloudDisklessMode() ? communityGames : [...communityGames, ...bundledGames];
    const updateCatalog = (entries: GameCard[]) => {
      if (!active) return;
      const byId = new Map<string, GameCard>();
      for (const game of entries) {
        if (!byId.has(game.id)) byId.set(game.id, game);
      }
      setCatalog([...byId.values()]);
    };
    void gameApi.catalog().then(({ games, templateSource }) => {
      updateCatalog(games.length || templateSource === 'prism' ? [...communityGames, ...games] : fallback);
    })
      .catch(() => updateCatalog(fallback));
    return () => { active = false; };
  }, [locale]);

  const region = useMemo(() => detectDefaultTrendRegion(locale), [locale]);
  const eligible = useMemo(
    () => (catalog ?? []).filter(game => isMarketGame(game) && coverUrl(game) && !LEADERBOARD_IP_EXCLUDED.has(game.id)),
    [catalog],
  );
  const { ordered: games, hotBadgeIds } = useMemo(() => sortHomeGames(eligible, region), [eligible, region]);
  const categories = useMemo(
    () => buildHomeGameCategories(games, locale, t),
    [games, locale, t],
  );
  const matches = useMemo(() => {
    if (category === 'all') return games;
    return games.filter(game => resolveGameGenreId(game) === category);
  }, [games, category]);

  return <ExploreShelf<HomeGameCategoryId> title="Game templates" categoriesLabel="Game genres" categories={categories} selected={category}
    renderCategory={value => value === 'all' && catalog ? <>{t('All')}<span className="om-filter-pill-count" aria-hidden="true">{formatNumber(games.length)}</span></> : undefined}
    onCategory={next => { setCategory(next); setLimit(PAGE); send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'category_select', filter_group: 'uses', ...slugField('filter_value', next) }); }}
    action="All templates" onOpen={() => { send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', studio_id: 'game' }); onOpenAll(); }}>
    {catalog && <span className="sr-only" role="status">{t('{count} games', { count: matches.length })}</span>}
    <div className="om-studio-template-grid">
      {!catalog && Array.from({ length: 8 }, (_, index) => <Skeleton key={index} />)}
      {matches.slice(0, limit).map((game, index) => (
        <HomeGameCard
          key={game.id}
          game={game}
          index={index}
          locale={locale}
          tags={buildHomeGameTags(game, locale, hotBadgeIds, t)}
          onOpen={() => onOpenGame(game.id)}
        />
      ))}
    </div>
    {catalog && matches.length > PAGE && <Button variant="ghost" className="om-button h-auto om-home-more" onClick={() => { send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', studio_id: 'game' }); onOpenAll(); }}>{t('View all')}<RemixIcon name="arrow-right-line" size={16} /></Button>}
  </ExploreShelf>;
}
