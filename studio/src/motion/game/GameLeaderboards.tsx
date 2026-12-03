import { Button } from 'open-design-ui/button';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { isAllowedExternalCoverUrl } from '../../../../shared/external-playable-feed';
import type { GameCard, GameGenre } from '../../../../shared/game-contract';
import { Select, type SelectOption } from '../../components/ui/Select';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useCardImpressions } from '../useTemplateImpressions';
import {
  externalCoverProxyUrl,
  getExternalPlayableMetaById,
  isExternalEmbedRemixBlocked,
  reportExternalCoverOriginFailure,
  reportExternalCoverOriginSuccess,
  useExternalCoverOriginHealth,
  warmExternalGameOrigins,
} from './externalPlayableGames';
import { coverUrl, formatPlays, genreCovers, genreLabels, settingCovers } from './gameCatalog';
import {
  boardOrderForRegion,
  buildGameLeaderboards,
  buildOpportunityBoard,
  isRegionScopedBoard,
  leaderboardAuthor,
  type GameLeaderboard,
  type LeaderboardEntry,
  type LeaderboardId,
  type OpportunityEntry,
  type OpportunityLeaderboard,
} from './gameLeaderboardData';
import {
  bundledMarketTrendsSnapshot,
  detectDefaultTrendRegion,
  MARKET_TREND_REGIONS,
  MECHANIC_DESCRIPTORS,
  opportunityPromptForLocale,
  REGION_LABELS,
  type MarketTrendRegion,
  type MarketTrendsSnapshot,
  type MechanicId,
} from './gameMarketTrends';
import {
  reportLeaderboardChipClick,
  reportLeaderboardClick,
  reportLeaderboardOpportunityClick,
  reportLeaderboardRegionChange,
  reportLeaderboardRemix,
  reportLeaderboardShown,
  reportLeaderboardTabShown,
  type LeaderboardOrigin,
} from './gameTracking';
import guideHandUrl from './art/guide-hand.webp';
import './gameLeaderboards.css';

export interface OpportunitySelection {
  mechanicId: MechanicId;
  title: string;
  gameGenre: GameGenre;
  orientation: 'portrait' | 'landscape';
  prompt: string;
  seoKeywords: string[];
}

const PLAY_AND_REMIX_HINT = 'Click a game to play, or Remix to build your own';
const PLAY_ONLY_HINT = 'Click any H5 game to play instantly';
const OPPORTUNITY_HINT = 'Pick a high-demand mechanic to start an original game';

const boardCopy: Record<LeaderboardId, { title: string; icon: string; hint: string }> = {
  h5_playable: { title: 'Global H5 playable', icon: 'gamepad-line', hint: PLAY_ONLY_HINT },
  market_trends: { title: 'Regional gameplay trends', icon: 'bar-chart-box-line', hint: PLAY_AND_REMIX_HINT },
  opportunities: { title: 'Blue-ocean opportunities', icon: 'flashlight-line', hint: OPPORTUNITY_HINT },
  monetize: { title: 'WeChat Mini Game earners', icon: 'gamepad-line', hint: PLAY_AND_REMIX_HINT },
  new: { title: 'New games', icon: 'time-line', hint: PLAY_AND_REMIX_HINT },
  social: { title: 'Viral on social', icon: 'share-forward-line', hint: PLAY_AND_REMIX_HINT },
  origin_earn: { title: 'Original hits', icon: 'bar-chart-box-line', hint: PLAY_AND_REMIX_HINT },
  hot: { title: 'Trending', icon: 'fire-line', hint: PLAY_AND_REMIX_HINT },
  remix: { title: 'Most remixed', icon: 'file-copy-line', hint: PLAY_AND_REMIX_HINT },
};

/**
 * The Leaderboards tab of Discover templates:
 * 1. Board category tabs with a scoped regional trend selector (shown on region-aware boards).
 * 2. One focused board surface at a time displaying Ranks 1–10 in a two-column desktop grid
 *    (1–5 left, 6–10 right) so the full Top 10 fits comfortably above the floating composer
 *    without horizontal track scrolling.
 */
export function GameLeaderboards({
  games,
  externalGames,
  getTitle,
  onOpen,
  onRemix,
  remixingGameId = null,
  onCreateFromTrend,
  trendsSnapshot = bundledMarketTrendsSnapshot,
  defaultRegion,
}: {
  games: GameCard[];
  externalGames?: GameCard[];
  getTitle: (game: GameCard) => string;
  onOpen: (game: GameCard, origin?: LeaderboardOrigin) => void;
  onRemix?: (game: GameCard) => void;
  remixingGameId?: string | null;
  onCreateFromTrend?: (opportunity: OpportunitySelection) => void;
  trendsSnapshot?: MarketTrendsSnapshot;
  defaultRegion?: MarketTrendRegion;
}) {
  const { t, locale } = useI18n();
  const baseId = useId();
  const [manualRegion, setManualRegion] = useState<MarketTrendRegion | null>(null);
  const detectedRegion = useMemo(
    () => defaultRegion ?? detectDefaultTrendRegion(locale),
    [defaultRegion, locale],
  );
  const region = manualRegion ?? detectedRegion;
  const remixPendingRef = useRef(false);
  const remixCooldownTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!remixingGameId && remixCooldownTimerRef.current === null) {
      remixPendingRef.current = false;
    }
  }, [remixingGameId]);
  useEffect(() => () => {
    if (remixCooldownTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(remixCooldownTimerRef.current);
      remixCooldownTimerRef.current = null;
    }
  }, []);

  const gameBoards = useMemo(
    () => buildGameLeaderboards(games, { region, snapshot: trendsSnapshot, externalGames }),
    [externalGames, games, region, trendsSnapshot],
  );
  const rawOpportunityBoard = useMemo(
    () => buildOpportunityBoard(region, trendsSnapshot),
    [region, trendsSnapshot],
  );
  const fallbackTemplateFor = useMemo(() => {
    const byId = new Map(games.map(game => [game.id, game]));
    return (entry: OpportunityEntry) => entry.recommendedTemplateIds.map(id => byId.get(id)).find((game): game is GameCard => Boolean(game)) ?? null;
  }, [games]);
  const opportunityBoard = useMemo<OpportunityLeaderboard>(() => {
    if (onCreateFromTrend) return rawOpportunityBoard;
    const actionable = rawOpportunityBoard.entries
      .filter(entry => Boolean(fallbackTemplateFor(entry)))
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
    return { ...rawOpportunityBoard, entries: actionable };
  }, [fallbackTemplateFor, onCreateFromTrend, rawOpportunityBoard]);

  const visibleBoards = useMemo(() => {
    const byId = new Map<LeaderboardId, GameLeaderboard | OpportunityLeaderboard>();
    for (const board of gameBoards) {
      if (board.entries.length > 0) byId.set(board.id, board);
    }
    if (opportunityBoard.entries.length > 0) byId.set('opportunities', opportunityBoard);
    return boardOrderForRegion(region)
      .map(id => byId.get(id))
      .filter((board): board is GameLeaderboard | OpportunityLeaderboard => Boolean(board));
  }, [gameBoards, opportunityBoard, region]);

  const regionOptions = useMemo<SelectOption[]>(() => MARKET_TREND_REGIONS.map(id => ({
    value: id,
    label: t(REGION_LABELS[id]),
    icon: <RemixIcon name="global-line" size={13} />,
  })), [t]);

  const hasRegionSamples = (trendsSnapshot.regionSamples?.[region] ?? 0) > 0;

  const boardsRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Map<LeaderboardId, HTMLButtonElement | null>>(new Map());
  const [current, setCurrent] = useState<LeaderboardId | null>(null);
  const [guidedTarget, setGuidedTarget] = useState<{ boardId: LeaderboardId; itemKey: string } | null>(null);
  const guideTriggeredRef = useRef(false);
  const guideTimerRef = useRef<number | null>(null);
  const dismissGuide = () => {
    setGuidedTarget(null);
    if (guideTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(guideTimerRef.current);
      guideTimerRef.current = null;
    }
  };
  // The tab mounts this component, so mounting is one tab view.
  useEffect(() => { reportLeaderboardTabShown(); }, []);

  const activeBoard = useMemo(() => {
    if (!visibleBoards.length) return null;
    return (current && visibleBoards.find(board => board.id === current)) || visibleBoards[0];
  }, [current, visibleBoards]);

  // Spotlight a top-three action only after it is visible inside the active board.
  useEffect(() => {
    const node = boardsRef.current;
    if (!node || !activeBoard || guideTriggeredRef.current) return;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    if (typeof IntersectionObserver !== 'function') return;

    const observer = new IntersectionObserver(entries => {
      if (guideTriggeredRef.current) return;
      const candidates = entries.filter(entry => entry.isIntersecting && entry.intersectionRatio >= 1);
      if (!candidates.length) return;
      const action = candidates[Math.floor(Math.random() * candidates.length)].target;
      const boardId = action.closest('[data-board]')?.getAttribute('data-board');
      const board = visibleBoards.find(candidate => candidate.id === boardId);
      const row = action.closest('.om-game-board-row');
      const itemKey = row?.getAttribute('data-game-id') ?? row?.getAttribute('data-opportunity');
      if (!board || !itemKey) return;
      guideTriggeredRef.current = true;
      observer.disconnect();
      setGuidedTarget({ boardId: board.id, itemKey });
      guideTimerRef.current = window.setTimeout(() => {
        setGuidedTarget(null);
        guideTimerRef.current = null;
      }, 4800);
    }, { threshold: 1 });
    node.querySelectorAll('.om-game-board-row[data-top] .om-game-board-action').forEach(action => observer.observe(action));
    return () => observer.disconnect();
  }, [activeBoard, onRemix, visibleBoards]);

  useEffect(() => () => {
    if (guideTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(guideTimerRef.current);
    }
  }, []);

  // Warm DNS + TLS connections to external H5 hosts before the user clicks a row.
  useEffect(() => {
    for (const game of externalGames ?? []) {
      if (game.external?.embeddable) warmExternalGameOrigins(game.external.url);
    }
  }, [externalGames]);

  const selectBoard = (board: GameLeaderboard | OpportunityLeaderboard) => {
    dismissGuide();
    reportLeaderboardChipClick(board);
    setCurrent(board.id);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!visibleBoards.length) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % visibleBoards.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + visibleBoards.length) % visibleBoards.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = visibleBoards.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextBoard = visibleBoards[nextIndex];
    selectBoard(nextBoard);
    tabRefs.current.get(nextBoard.id)?.focus();
  };

  const handleSelectOpportunity = (entry: OpportunityEntry) => {
    const descriptor = MECHANIC_DESCRIPTORS[entry.mechanicId];
    if (!descriptor) return;
    const title = t(descriptor.title);
    if (onCreateFromTrend) {
      reportLeaderboardOpportunityClick(entry.mechanicId, entry.rank);
      onCreateFromTrend({
        mechanicId: entry.mechanicId,
        title,
        gameGenre: entry.gameGenre,
        orientation: entry.orientation,
        prompt: opportunityPromptForLocale(entry.mechanicId, locale, entry.seoKeywords),
        seoKeywords: entry.seoKeywords,
      });
      return;
    }
    const fallbackTemplate = fallbackTemplateFor(entry);
    if (!fallbackTemplate) return;
    reportLeaderboardClick(opportunityBoard, entry.rank, fallbackTemplate);
    onOpen(fallbackTemplate);
  };

  if (!activeBoard) return null;
  const active = activeBoard.id;
  const showRegionFilter = isRegionScopedBoard(active);
  const tabIdFor = (id: LeaderboardId) => `${baseId}-tab-${id}`;
  const panelId = `${baseId}-panel-${active}`;

  return <section ref={boardsRef} className="om-game-boards" aria-label={t('Leaderboards')}>
    <div className="om-game-boards-toolbar">
      <div className="om-game-boards-chips om-game-category-tabs" role="tablist" aria-label={t('Leaderboards')}>
        {visibleBoards.map((board, index) => {
          const isSelected = active === board.id;
          return (
            <Button
              key={board.id}
              ref={node => { tabRefs.current.set(board.id, node); }}
              id={tabIdFor(board.id)}
              variant="plain"
              type="button"
              role="tab"
              className="om-sa-showcase-tab"
              aria-selected={isSelected}
              aria-controls={panelId}
              tabIndex={isSelected ? 0 : -1}
              data-board-tab={board.id}
              data-active={isSelected || undefined}
              onKeyDown={event => handleTabKeyDown(event, index)}
              onClick={() => selectBoard(board)}
            >
              {t(boardCopy[board.id].title)}
            </Button>
          );
        })}
      </div>
      {showRegionFilter && (
        <div className="om-game-boards-region">
          <Select
            label={t('Trend region')}
            value={region}
            options={regionOptions}
            className="om-game-region-select"
            onCommit={(next) => {
              dismissGuide();
              const nextRegion = next as MarketTrendRegion;
              setManualRegion(nextRegion);
              reportLeaderboardRegionChange(nextRegion);
            }}
          />
        </div>
      )}
    </div>

    <div
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabIdFor(active)}
      className="om-game-boards-stage"
    >
      {activeBoard.id === 'opportunities'
        ? <OpportunityColumn
            key={activeBoard.id}
            board={activeBoard as OpportunityLeaderboard}
            createsOriginal={Boolean(onCreateFromTrend)}
            guidedItemKey={guidedTarget?.boardId === activeBoard.id ? guidedTarget.itemKey : null}
            onCreate={entry => {
              dismissGuide();
              handleSelectOpportunity(entry);
            }}
          />
        : <LeaderboardColumn
            key={activeBoard.id}
            board={activeBoard as GameLeaderboard}
            getTitle={getTitle}
            remixingGameId={remixingGameId}
            guidedItemKey={guidedTarget?.boardId === activeBoard.id ? guidedTarget.itemKey : null}
            onOpen={(entry) => {
              dismissGuide();
              reportLeaderboardClick(activeBoard, entry.rank, entry.game);
              onOpen(entry.game, { id: activeBoard.id, data: activeBoard.data });
            }}
            onRemix={onRemix
              ? (entry) => {
                  dismissGuide();
                  if (isExternalEmbedRemixBlocked(entry.game.id)) return;
                  if (remixingGameId || remixPendingRef.current) return;
                  remixPendingRef.current = true;
                  reportLeaderboardRemix(activeBoard, entry.rank, entry.game);
                  onRemix(entry.game);
                  if (typeof window !== 'undefined') {
                    if (remixCooldownTimerRef.current !== null) window.clearTimeout(remixCooldownTimerRef.current);
                    remixCooldownTimerRef.current = window.setTimeout(() => {
                      remixCooldownTimerRef.current = null;
                      remixPendingRef.current = false;
                    }, 700);
                  } else {
                    remixPendingRef.current = false;
                  }
                }
              : undefined}
          />}
    </div>
    {showRegionFilter && hasRegionSamples && (
      <p className="om-game-boards-footnote">{t('Based on public chart samples')}</p>
    )}
  </section>;
}

function PointingHandCue() {
  return (
    <span className="om-game-board-guide-hand" aria-hidden="true">
      <img src={guideHandUrl} alt="" width={31} height={40} decoding="async" />
    </span>
  );
}

function LeaderboardColumn({
  board,
  getTitle,
  remixingGameId,
  guidedItemKey,
  onOpen,
  onRemix,
}: {
  board: GameLeaderboard;
  getTitle: (game: GameCard) => string;
  remixingGameId: string | null;
  guidedItemKey: string | null;
  onOpen: (entry: LeaderboardEntry) => void;
  onRemix?: (entry: LeaderboardEntry) => void;
}) {
  const { t } = useI18n();
  const copy = boardCopy[board.id];
  const ref = useRef<HTMLElement>(null);
  const splitColumns = board.entries.length > 5;
  const rowsPerColumn = splitColumns ? Math.ceil(board.entries.length / 2) : board.entries.length;
  // Exposure uses the shared rule: the board header at least half visible, in a visible tab and not under a modal, for
  // one unbroken second; once per board per visit.
  useCardImpressions(ref, board.id, true, board.data, () => { reportLeaderboardShown(board); return true; }, 'data-leaderboard-id');
  return <section className="om-game-board" data-board={board.id} data-data={board.data} aria-label={t(copy.title)}>
    <header ref={ref} className="om-game-board-header" data-leaderboard-id={board.id}>
      <h3>{t(copy.title)}</h3>
      <p className="om-game-board-hint">{t(copy.hint)}</p>
    </header>
    <ol
      className="om-game-board-list"
      data-columns={splitColumns ? '2' : '1'}
      style={{ '--om-board-rows': rowsPerColumn } as CSSProperties}
    >
      {board.entries.map(entry => <li key={entry.game.id}>
        <LeaderboardRow
          entry={entry}
          title={getTitle(entry.game)}
          remixing={remixingGameId === entry.game.id}
          remixBusy={Boolean(remixingGameId)}
          guided={guidedItemKey === entry.game.id}
          onOpen={() => onOpen(entry)}
          onRemix={onRemix ? () => onRemix(entry) : undefined}
        />
      </li>)}
    </ol>
  </section>;
}

function LeaderboardRow({
  entry,
  title,
  remixing,
  remixBusy,
  guided,
  onOpen,
  onRemix,
}: {
  entry: LeaderboardEntry;
  title: string;
  remixing: boolean;
  remixBusy: boolean;
  guided: boolean;
  onOpen: () => void;
  onRemix?: () => void;
}) {
  const { t, locale } = useI18n();
  const externalMeta = getExternalPlayableMetaById(entry.game.id);
  const isExternal = Boolean(externalMeta || entry.game.external);
  const genreCover = genreCovers[entry.game.genre];
  const fallbackCover = isExternal ? null : genreCover;
  const resolvedCover = isExternal && entry.game.cover === genreCover ? null : coverUrl(entry.game);
  const directRemoteCover =
    externalMeta && isAllowedExternalCoverUrl(externalMeta.coverUrl, externalMeta.provider)
      ? externalMeta.coverUrl
      : resolvedCover && /^https:\/\//i.test(resolvedCover)
        ? resolvedCover
        : null;
  const coverKey = directRemoteCover ?? resolvedCover;
  const { directDegraded, proxyDegraded } = useExternalCoverOriginHealth(directRemoteCover);
  const proxyCover =
    externalMeta && isAllowedExternalCoverUrl(externalMeta.coverUrl, externalMeta.provider)
      ? externalCoverProxyUrl(entry.game.id)
      : null;
  const coverCandidates = useMemo(() => {
    const list: string[] = [];
    if (directRemoteCover && !directDegraded) list.push(directRemoteCover);
    if (proxyCover && !proxyDegraded) list.push(proxyCover);
    if (!directRemoteCover && !proxyCover && resolvedCover) list.push(resolvedCover);
    if (fallbackCover && !list.includes(fallbackCover)) list.push(fallbackCover);
    return list;
  }, [directDegraded, directRemoteCover, fallbackCover, proxyCover, proxyDegraded, resolvedCover]);
  const [coverFailures, setCoverFailures] = useState<{ key: string | null; failed: string[] }>({
    key: coverKey,
    failed: [],
  });
  const failedCovers = coverFailures.key === coverKey ? coverFailures.failed : [];
  const cover = coverCandidates.find(candidate => !failedCovers.includes(candidate)) ?? null;
  const isRemoteCover = Boolean(cover && directRemoteCover && cover === directRemoteCover);
  const isProxyCover = Boolean(cover && proxyCover && cover === proxyCover);
  const highPriorityThumb = entry.rank <= 5;
  const metric = formatMetric(entry.metric, locale, t, entry.trendMeta);
  const remixBlocked = isExternalEmbedRemixBlocked(entry.game.id);
  const subtitle = entry.trendMeta
    ? `${t(MECHANIC_DESCRIPTORS[entry.trendMeta.mechanicId]?.title ?? entry.trendMeta.mechanicId)} · ${t('{value} chart hits', { value: entry.trendMeta.marketHits })}`
    : externalMeta
      ? externalMeta.providerLabel
      : leaderboardAuthor(entry.game).handle;
  const warmExternalOrigin = () => {
    if (entry.game.external?.embeddable) warmExternalGameOrigins(entry.game.external.url);
  };

  return <div
    className="om-game-board-row"
    data-top={entry.rank <= 3 || undefined}
    data-guided-row={guided || undefined}
    data-game-id={entry.game.id}
    data-provider={externalMeta?.provider}
    onPointerEnter={warmExternalOrigin}
  >
    <Button
      variant="plain"
      type="button"
      className="om-game-board-main"
      aria-label={`${t('Rank {rank}', { rank: entry.rank })} · ${t('Play {title}', { title })} · ${metric}`}
      onFocus={warmExternalOrigin}
      onClick={onOpen}
    >
      <span className="om-game-board-rank" data-rank={entry.rank} aria-hidden="true">{entry.rank}</span>
      <span className="om-game-board-thumb" data-external={isExternal || undefined} aria-hidden="true">
        {cover ? (
          <img
            src={cover}
            alt=""
            width={56}
            height={56}
            loading="eager"
            fetchPriority={highPriorityThumb ? 'high' : undefined}
            decoding="async"
            referrerPolicy={isRemoteCover ? 'no-referrer' : undefined}
            onLoad={() => {
              if (isRemoteCover) reportExternalCoverOriginSuccess(directRemoteCover, 'direct');
              else if (isProxyCover) reportExternalCoverOriginSuccess(directRemoteCover, 'proxy');
            }}
            onError={() => {
              if (isRemoteCover) reportExternalCoverOriginFailure(directRemoteCover, 'direct');
              else if (isProxyCover) reportExternalCoverOriginFailure(directRemoteCover, 'proxy');
              if (cover) {
                setCoverFailures(prev => {
                  const base = prev.key === coverKey ? prev.failed : [];
                  return base.includes(cover) ? prev : { key: coverKey, failed: [...base, cover] };
                });
              }
            }}
          />
        ) : isExternal ? <span className="om-game-board-thumb-placeholder" /> : null}
        <span className="om-game-board-thumb-play">
          <RemixIcon name="play-fill" size={16} />
        </span>
      </span>
      <span className="om-game-board-name">
        <strong>{title}</strong>
        <span className="om-game-board-meta" aria-hidden="true">
          <span className="om-game-board-metric" title={metric}>{metric}</span>
          <span className="om-game-board-sub" title={subtitle}>{subtitle}</span>
        </span>
      </span>
    </Button>
    {remixBlocked ? (
      <span className="om-game-board-action-wrap">
        <Button
          variant="plain"
          type="button"
          className="om-game-board-action"
          data-action="play"
          data-guided={guided || undefined}
          title={t('Play {title}', { title })}
          aria-label={t('Play {title}', { title })}
          onClick={onOpen}
        >
          <span>{t('Play', {}, 'game')}</span>
        </Button>
        {guided && <PointingHandCue />}
      </span>
    ) : onRemix && !entry.game.multiplayer && (
      <span className="om-game-board-action-wrap">
        <Button
          variant="plain"
          type="button"
          className="om-game-board-action"
          data-action="remix"
          data-composer-source
          aria-busy={remixing || undefined}
          data-guided={guided || undefined}
          disabled={remixBusy}
          title={`${t('Remix')}: ${title}`}
          aria-label={`${t('Remix')}: ${title}`}
          onClick={onRemix}
        >
          <span>{t('Remix')}</span>
        </Button>
        {guided && <PointingHandCue />}
      </span>
    )}
  </div>;
}

function OpportunityColumn({
  board,
  createsOriginal,
  guidedItemKey,
  onCreate,
}: {
  board: OpportunityLeaderboard;
  createsOriginal: boolean;
  guidedItemKey: string | null;
  onCreate: (entry: OpportunityEntry) => void;
}) {
  const { t } = useI18n();
  const copy = boardCopy.opportunities;
  const ref = useRef<HTMLElement>(null);
  const splitColumns = board.entries.length > 5;
  const rowsPerColumn = splitColumns ? Math.ceil(board.entries.length / 2) : board.entries.length;
  useCardImpressions(ref, board.id, true, board.data, () => { reportLeaderboardShown(board); return true; }, 'data-leaderboard-id');

  return <section className="om-game-board" data-board={board.id} data-data={board.data} aria-label={t(copy.title)}>
    <header ref={ref} className="om-game-board-header" data-leaderboard-id={board.id}>
      <h3>{t(copy.title)}</h3>
      <p className="om-game-board-hint">{t(copy.hint)}</p>
    </header>
    <ol
      className="om-game-board-list"
      data-columns={splitColumns ? '2' : '1'}
      style={{ '--om-board-rows': rowsPerColumn } as CSSProperties}
    >
      {board.entries.map(entry => {
        const descriptor = MECHANIC_DESCRIPTORS[entry.mechanicId];
        if (!descriptor) return null;
        const title = t(descriptor.title);
        const cover = descriptor.coverKind.kind === 'genre'
          ? genreCovers[descriptor.coverKind.key]
          : settingCovers[descriptor.coverKind.key];
        const gapText = t('{hits} market hits · {count} templates', {
          hits: entry.marketHits,
          count: entry.templateCount,
        });
        const keywords = entry.seoKeywords.slice(0, 2).join(' · ');
        const ctaLabel = createsOriginal ? t('Create a game') : t('Play', {}, 'game');
        return <li key={entry.mechanicId}>
          <div className="om-game-board-row" data-top={entry.rank <= 3 || undefined} data-guided-row={guidedItemKey === entry.mechanicId || undefined} data-opportunity={entry.mechanicId}>
            <Button
              variant="plain"
              type="button"
              className="om-game-board-main"
              aria-label={`${t('Rank {rank}', { rank: entry.rank })} · ${title} · ${gapText}`}
              onClick={() => onCreate(entry)}
            >
              <span className="om-game-board-rank" data-rank={entry.rank} aria-hidden="true">{entry.rank}</span>
              <span className="om-game-board-thumb" aria-hidden="true">
                {cover && <img src={cover} alt="" width={56} height={56} loading="eager" decoding="async" />}
              </span>
              <span className="om-game-board-name">
                <strong>{title}</strong>
                <span className="om-game-board-meta" aria-hidden="true">
                  <span className="om-game-board-metric" title={gapText}>{gapText}</span>
                  {keywords && <span className="om-game-board-sub" title={keywords}>{keywords}</span>}
                </span>
              </span>
            </Button>
            <span className="om-game-board-action-wrap">
              <Button
                variant="plain"
                type="button"
                className="om-game-board-action"
                data-action={createsOriginal ? undefined : 'play'}
                data-guided={guidedItemKey === entry.mechanicId || undefined}
                title={`${ctaLabel}: ${title}`}
                aria-label={`${ctaLabel}: ${title}`}
                onClick={() => onCreate(entry)}
              >
                <span>{ctaLabel}</span>
              </Button>
              {guidedItemKey === entry.mechanicId && <PointingHandCue />}
            </span>
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

export function formatMetric(
  metric: LeaderboardEntry['metric'],
  locale: string,
  t: (key: string, values?: Record<string, string | number>) => string,
  trendMeta?: LeaderboardEntry['trendMeta'],
) {
  switch (metric.unit) {
    case 'h5_source': return t(genreLabels[metric.value as keyof typeof genreLabels] ?? String(metric.value));
    case 'trend_heat': {
      const regionName = trendMeta ? t(REGION_LABELS[trendMeta.region]) : t('All regions');
      return t('{region} heat {value}', { region: regionName, value: metric.value });
    }
    case 'opportunity_gap': return t('Opportunity {value}', { value: metric.value });
    case 'genre': return t('Portrait · {genre}', { genre: t(genreLabels[metric.value as keyof typeof genreLabels] ?? String(metric.value)) });
    case 'date': {
      const date = new Date(String(metric.value));
      const label = Number.isNaN(date.getTime()) ? String(metric.value)
        : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
      return t('Added {date}', { date: label });
    }
    case 'views': return t('{value} views', { value: formatPlays(Number(metric.value), locale) });
    case 'chart_rank': return t('Chart #{value}', { value: metric.value });
    case 'remixers': return t('{value} remixers', { value: formatPlays(Number(metric.value), locale) });
    case 'remixes': return t('{value} remixes', { value: formatPlays(Number(metric.value), locale) });
  }
}
