import { Button } from 'open-design-ui/button';
import { useEffect, useMemo, useState } from 'react';
import type { GameCard, GameGenre } from '../../../shared/game-contract';
import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { useI18n } from '../i18n/I18n';
import { Skeleton } from '../components/ui/Skeleton';
import { RemixIcon } from '../icons/RemixIcons';
import { ExploreShelf } from './ExploreShelf';
import { bundledGames, communityGames, coverUrl, gameApi, genreLabels, isMarketGame } from './game/gameCatalog';
import { LEADERBOARD_IP_EXCLUDED } from './game/gameLeaderboardData';
import { localizedGameTitle } from './game/gameSuperAgent';
import { send, slugField } from './reporting';
import './homeLanding.css';

/** One screen on home: two rows of the four-column grid (CSS trims to two rows on narrower grids). */
const PAGE = 8;

/**
 * Game templates on home, in the same shelf as Motion templates: title + "All templates", genre chips, a count,
 * a four-column grid with tags under each card.
 */
export function HomeGameShelf({ onOpenGame, onOpenAll }: { onOpenGame: (id: string) => void; onOpenAll: () => void }) {
  const { t, locale, formatNumber } = useI18n();
  const [catalog, setCatalog] = useState<GameCard[] | null>(null);
  const [genre, setGenre] = useState<GameGenre | 'all'>('all');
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
  const games = useMemo(() => (catalog ?? []).filter(game => isMarketGame(game) && coverUrl(game) && !LEADERBOARD_IP_EXCLUDED.has(game.id)), [catalog]);
  const genres = useMemo(() => [...new Set(games.map(game => game.genre))], [games]);
  const matches = genre === 'all' ? games : games.filter(game => game.genre === genre);
  const categories: readonly (readonly [GameGenre | 'all', string])[] = [['all', 'All'], ...genres.map(id => [id, t(genreLabels[id], undefined, 'game genre')] as const)];

  return <ExploreShelf<GameGenre | 'all'> title="Game templates" categoriesLabel="Game genres" categories={categories} selected={genre}
    renderCategory={value => value === 'all' && catalog ? <>{t('All')}<span className="om-filter-pill-count" aria-hidden="true">{formatNumber(games.length)}</span></> : undefined}
    onCategory={next => { setGenre(next); send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'category_select', filter_group: 'uses', ...slugField('filter_value', next) }); }}
    action="All templates" onOpen={() => { send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', studio_id: 'game' }); onOpenAll(); }}>
    {catalog && <span className="sr-only" role="status">{t('{count} games', { count: matches.length })}</span>}
    <div className="om-studio-template-grid">
      {!catalog && Array.from({ length: 8 }, (_, index) => <Skeleton key={index} />)}
      {matches.slice(0, PAGE).map((game, index) => (
        <article key={game.id} className="om-gallery-card">
          <div className="om-gallery-card-media">
            <Button variant="plain" className="motion-gallery-card-cover om-gallery-cover" style={{ aspectRatio: '16 / 10' }}
              aria-label={localizedGameTitle(game, locale)}
              onClick={() => { send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_game', position: index + 1, ...slugField('game_id', game.id) }); onOpenGame(game.id); }}>
              <img src={coverUrl(game)!} alt="" loading="lazy" className="om-home-game-cover" />
              <span className="om-gallery-card-shade" />
              <span className="om-gallery-card-bottom">
                <span className="om-gallery-card-caption"><strong>{localizedGameTitle(game, locale)}</strong></span>
              </span>
            </Button>
          </div>
          <div className="om-motion-template-tags">
            <span className="om-badge">{t(genreLabels[game.genre], undefined, 'game genre')}</span>
            {game.source === 'community' && <span className="om-badge">{t('Community', undefined, 'home nav')}</span>}
          </div>
        </article>
      ))}
    </div>
    {catalog && matches.length > PAGE && <Button variant="ghost" className="om-button h-auto om-home-more" onClick={() => { send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', studio_id: 'game' }); onOpenAll(); }}>{t('View all')}<RemixIcon name="arrow-right-line" size={16} /></Button>}
  </ExploreShelf>;
}
