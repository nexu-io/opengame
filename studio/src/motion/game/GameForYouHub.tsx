import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameCard } from '../../../../shared/game-contract';
import {
  blendForYouStream,
  hydrateForYouSignals,
  scoreAndRankGames,
  scoreAndRankOpportunities,
  scoreAndRankPosts,
  type ForYouFeedFilterMode,
  type ForYouReasonKey,
} from '../../../../shared/game-for-you-mixer';
import {
  isGamePersonaConfigured,
  personaRegionsToTrendRegion,
  type GameActionEvent,
  type GameCreatorPersona,
} from '../../../../shared/game-persona-contract';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { Tooltip } from '../../components/ui/Tooltip';
import { useToast } from '../../hooks/useToast';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { preloadWorkspacePage } from '../../router/lazyPages';
import type { ModeComposerOptions } from '../../super-agent/ModeComposerControls';
import { coverUrl, genreCovers, genreLabels, settingCovers } from './gameCatalog';
import { displayGameLikes, displayGamePlays } from './gameFeedEngine';
import {
  communityGamePlatformLabels,
  communityHeat,
  communityItems,
  communityRegionLabels,
  communityTopics,
  formatCommunityCount,
  formatCommunityDate,
  readCommunitySeenIds,
  readFollowedCommunities,
  readFollowedTopics,
  readLikedCommunityItems,
  writeLikedCommunityItems,
  type CommunityFeedItem,
} from './gameCommunityFeedData';
import { GameCommunityDetail } from './GameCommunityDetail';
import { CardCover, LikeCount, SourceAvatar } from './GameCommunityFeed';
import { GameCommunityReactions } from './GameCommunityReactions';
import { loadCommunityServer, saveLike, useCommunityServer } from './gameCommunityServer';
import { useCommunityText } from './gameCommunityText';
import { buildOpportunityBoard, leaderboardAuthor, type OpportunityEntry } from './gameLeaderboardData';
import {
  MECHANIC_DESCRIPTORS,
  REGION_LABELS,
  bundledMarketTrendsSnapshot,
  mechanicSummaryForLocale,
  opportunityPromptForLocale,
} from './gameMarketTrends';
import { generatePersonaGamePrompt } from './gamePersonaPromptGenerator';
import {
  isStarterCreditEligible,
  recordGameForYouAction,
  resolveGamePersonaPlanTier,
  undoNotInterestedAction,
} from './gamePersonaStore';
import { GamePixelAvatar, avatarForCreatorHandle } from './gamePixelAvatars';
import { AssetHoverVideo } from '../AssetHoverVideo';
import { planLabel } from '../BalanceEntry';
import type { AccountSummary } from '../../../../shared/provider-directory';
import { gamePreviewUrl } from './gamePreviewUrl';
import { useGameCardPreviews } from './useGameCardPreviews';
import './gameForYou.css';

const PERSONA_AUDIENCE_LABELS: Record<GameCreatorPersona['audiences'][number], string> = {
  casual: 'Quick casual players',
  core: 'Core & indie gamers',
  social: 'Friends & party players',
  monetize: 'Ad & revenue focused',
};

const INITIAL_VISIBLE_BLOCKS: Record<ForYouFeedFilterMode, number> = {
  all: 12,
  games: 2,
  community: 12,
};

const PAGE_VISIBLE_BLOCKS: Record<ForYouFeedFilterMode, number> = {
  all: 9,
  games: 2,
  community: 12,
};

const POST_TYPE_BADGES: Record<CommunityFeedItem['type'], { label: string; icon: 'money-cny-circle-fill' | 'gamepad-fill' | 'book-open-fill' | 'fire-line' }> = {
  earnings: { label: 'Who earned what', icon: 'money-cny-circle-fill' },
  platform: { label: 'Platform programs', icon: 'gamepad-fill' },
  howto: { label: 'Publishing how-tos', icon: 'book-open-fill' },
  trend: { label: 'Trending now', icon: 'fire-line' },
};

export function GameForYouHub({
  active = true,
  games,
  externalGames,
  myGames,
  persona,
  personaConfigured,
  actions,
  notInterestedIds,
  account,
  accountPlan,
  signedIn,
  getGameTitle,
  onOpenOnboarding,
  onOpenProfile,
  onUpgradeMax,
  onPlayGame,
  onRemixGame,
  onShareGame,
  onFillPrompt,
  onNavigateTab,
  onRequireSignIn,
}: {
  active?: boolean;
  games: GameCard[];
  externalGames?: GameCard[];
  myGames: GameCard[];
  persona: GameCreatorPersona;
  personaConfigured: boolean;
  actions: GameActionEvent[];
  notInterestedIds: ReadonlySet<string>;
  account?: AccountSummary | null;
  accountPlan?: string;
  signedIn?: boolean;
  getGameTitle: (game: GameCard) => string;
  onOpenOnboarding: (mode: 'onboarding' | 'edit') => void;
  onOpenProfile: () => void;
  onUpgradeMax: () => void;
  onPlayGame: (game: GameCard) => void;
  onRemixGame: (game: GameCard) => void;
  onShareGame: (game: GameCard) => void;
  onFillPrompt: (prompt: string, optionsPatch?: Partial<ModeComposerOptions>) => void;
  onNavigateTab: (tab: 'all' | 'community' | 'leaderboard') => void;
  onRequireSignIn?: () => void;
}) {
  const { t: translate, locale } = useI18n();
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars, 'game for you');
  const tComm = (key: string, vars?: Record<string, string | number>) => translate(key, vars, 'game community');
  const text = useCommunityText(locale);
  const toast = useToast();
  const communityServer = useCommunityServer();
  useEffect(() => {
    void loadCommunityServer();
  }, []);

  const [filterMode, setFilterMode] = useState<ForYouFeedFilterMode>('all');
  const [visibleBlockCount, setVisibleBlockCount] = useState(() => INITIAL_VISIBLE_BLOCKS.all);
  const [promptSeed, setPromptSeed] = useState(0);
  const [openPostId, setOpenPostId] = useState<string | null>(null);
  const [likedPosts, setLikedPosts] = useState(() => readLikedCommunityItems());
  const quickRailRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const [quickRailOverflow, setQuickRailOverflow] = useState<{ start: boolean; end: boolean }>({
    start: false,
    end: false,
  });

  useEffect(() => {
    const rail = quickRailRef.current;
    if (!rail || typeof window === 'undefined') return;
    const syncOverflow = () => {
      const maxScroll = rail.scrollWidth - rail.clientWidth;
      const start = rail.scrollLeft > 4;
      const end = maxScroll - rail.scrollLeft > 4;
      setQuickRailOverflow(prev => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    syncOverflow();
    rail.addEventListener('scroll', syncOverflow, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(syncOverflow) : null;
    observer?.observe(rail);
    return () => {
      rail.removeEventListener('scroll', syncOverflow);
      observer?.disconnect();
    };
  }, [openPostId, locale]);

  const scrollQuickRail = (direction: -1 | 1) => {
    const rail = quickRailRef.current;
    if (!rail) return;
    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = Math.max(140, Math.round(rail.clientWidth * 0.72));
    if (typeof rail.scrollBy === 'function') {
      rail.scrollBy({ left: direction * step, behavior: reducedMotion ? 'auto' : 'smooth' });
    } else {
      rail.scrollLeft += direction * step;
    }
  };

  const trendRegion = useMemo(
    () => personaRegionsToTrendRegion(persona.regions, locale),
    [persona.regions, locale],
  );

  const signals = useMemo(() => {
    const follows = {
      communities: readFollowedCommunities(),
      topics: readFollowedTopics(),
    };
    const seen = readCommunitySeenIds() ?? [];
    return hydrateForYouSignals({
      persona: personaConfigured || isGamePersonaConfigured(persona) ? persona : null,
      follows,
      actions,
      seenIds: seen,
    });
  }, [persona, personaConfigured, actions]);

  const getGameTitleRef = useRef(getGameTitle);
  getGameTitleRef.current = getGameTitle;

  const rankedGames = useMemo(() => {
    const readyMineGames = myGames.filter(game => game.status === 'ready' || game.status === 'published');
    const pool = [...readyMineGames, ...games, ...(externalGames ?? [])];
    return scoreAndRankGames(
      pool.map(game => ({
        ...game,
        displayTitle: getGameTitleRef.current(game),
        creatorKey: game.source === 'mine' ? persona.displayName : leaderboardAuthor(game).handle,
      })),
      signals,
    );
  }, [myGames, games, externalGames, persona.displayName, signals, locale]);

  const liveCommunityItems = useMemo(() => communityItems(), [communityServer.version]);

  const rankedPosts = useMemo(() => {
    const candidates = liveCommunityItems.map(item => ({
      ...item,
      heat: communityHeat(item),
    }));
    return scoreAndRankPosts(candidates, signals);
  }, [liveCommunityItems, signals]);

  const rankedOpportunities = useMemo(() => {
    const board = buildOpportunityBoard(trendRegion, bundledMarketTrendsSnapshot);
    return scoreAndRankOpportunities(board.entries, signals);
  }, [trendRegion, signals]);

  const streamBlocks = useMemo(
    () =>
      blendForYouStream({
        games: rankedGames,
        posts: rankedPosts,
        opportunities: rankedOpportunities,
        filterMode,
      }),
    [rankedGames, rankedPosts, rankedOpportunities, filterMode],
  );

  const visibleBlocks = useMemo(
    () => streamBlocks.slice(0, visibleBlockCount),
    [streamBlocks, visibleBlockCount],
  );
  const hasMoreBlocks = visibleBlockCount < streamBlocks.length;

  const openPostItem = useMemo(
    () => (openPostId ? liveCommunityItems.find(item => item.id === openPostId) ?? null : null),
    [openPostId, liveCommunityItems],
  );

  // Register the scroll sentinel observer before card-preview observation so tests mocking
  // IntersectionObserver with a single latest-callback slot continue observing card visibility.
  useEffect(() => {
    const node = loadMoreRef.current;
    if (!active || !node || !hasMoreBlocks || openPostItem || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.target === node && entry.isIntersecting)) {
          setVisibleBlockCount(count =>
            Math.min(streamBlocks.length, count + PAGE_VISIBLE_BLOCKS[filterMode]),
          );
        }
      },
      { rootMargin: '800px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, hasMoreBlocks, filterMode, openPostItem, streamBlocks.length]);

  const hubRef = useRef<HTMLElement>(null);
  const previewsActive = active && !openPostItem;
  const { activePreviewSet, pointerHandlers: previewPointerHandlers } = useGameCardPreviews({
    containerRef: hubRef,
    active: previewsActive,
    observeKey: visibleBlocks,
  });

  const effectiveAccount = account ?? (accountPlan
    ? {
        state: signedIn === false ? ('signed-out' as const) : ('signed-in' as const),
        plan: accountPlan,
        billingUnavailable: false,
      }
    : null);
  const planTier = resolveGamePersonaPlanTier(effectiveAccount);
  const starterCreditEligible = isStarterCreditEligible(effectiveAccount);
  const isMaxPlan = planTier === 'max';
  const isPaidPlan = planTier === 'paid';
  const rawPlanName = effectiveAccount?.state === 'signed-in'
    && !effectiveAccount.billingUnavailable
    && effectiveAccount.plan?.trim()
    ? effectiveAccount.plan.trim()
    : '';
  const displayPlanName = rawPlanName ? planLabel(rawPlanName, translate) : '';
  const primaryGenre = persona.genres[0] ?? 'casual';
  const primaryGenreLabel = translate(genreLabels[primaryGenre]);
  const primaryAudience = persona.audiences[0] ?? 'casual';
  const primaryAudienceLabel = t(PERSONA_AUDIENCE_LABELS[primaryAudience]);
  const targetRegionLabel = translate(REGION_LABELS[trendRegion]);

  const formatGameReason = (game: GameCard, reasonKey: ForYouReasonKey, playCount: number): string => {
    const genreLabel = translate(genreLabels[game.genre]);
    if (reasonKey === 'Matches your genre') {
      return t('Matches your {genre} focus', { genre: genreLabel });
    }
    if (reasonKey === 'Matches your audience') {
      return t('Built for {audience}', { audience: primaryAudienceLabel });
    }
    if (reasonKey === 'Matches your target region') {
      return t('Trending in your {region} market', { region: targetRegionLabel });
    }
    if (reasonKey === 'Based on your activity') {
      return t('Similar to games you played');
    }
    if (reasonKey === 'Fresh pick') {
      return t('New {genre} template to remix', { genre: genreLabel });
    }
    return t('Trending in {genre} · {plays} plays', {
      genre: genreLabel,
      plays: formatCommunityCount(playCount, locale),
    });
  };

  const formatPostReason = (post: CommunityFeedItem, reasonKey: ForYouReasonKey): string => {
    const platformLabel = tComm(communityGamePlatformLabels[post.gamePlatform] ?? post.gamePlatform);
    const regionLabel = tComm(communityRegionLabels[post.region] ?? post.region);
    if (reasonKey === 'From a followed community') {
      return t('From {platform} you follow', { platform: platformLabel });
    }
    if (reasonKey === 'Matches your genre') {
      return t('Covers {genre} on {platform}', { genre: primaryGenreLabel, platform: platformLabel });
    }
    if (reasonKey === 'Matches your target region') {
      return t('Trending in your {region} market', { region: regionLabel });
    }
    if (reasonKey === 'Matches your audience') {
      return t('Relevant for {audience}', { audience: primaryAudienceLabel });
    }
    if (reasonKey === 'Based on your activity') {
      return t('Related to topics you explored');
    }
    return t('Hot discussion on {platform}', { platform: platformLabel });
  };

  const formatOpportunityReason = (opp: OpportunityEntry, reasonKey: ForYouReasonKey): string => {
    const genreLabel = translate(genreLabels[opp.gameGenre]);
    const orientationLabel = translate(opp.orientation === 'landscape' ? 'Landscape' : 'Portrait');
    if (reasonKey === 'Matches your genre') {
      return t('High demand in your {genre} genre', { genre: genreLabel });
    }
    if (reasonKey === 'Matches your target region') {
      return t('Blue-ocean gap in {region}', { region: targetRegionLabel });
    }
    if (reasonKey === 'Matches your audience') {
      return t('Fits {orientation} · {audience}', {
        orientation: orientationLabel,
        audience: primaryAudienceLabel,
      });
    }
    if (reasonKey === 'Based on your activity') {
      return t('Matches mechanics you explored');
    }
    return opp.crowdingLevel === 'opportunity'
      ? t('Blue-ocean gap in {region}', { region: targetRegionLabel })
      : t('Trending mechanic in {region}', { region: targetRegionLabel });
  };

  const handleDismissItem = (
    itemId: string,
    kind: 'game' | 'community_post' | 'opportunity',
    tags: GameActionEvent['tags'],
  ) => {
    recordGameForYouAction({
      itemId,
      kind,
      action: 'not_interested',
      tags,
    });
    toast.showToast(
      t('Got it — we will show fewer like this'),
      'info',
      'feedback',
      {
        key: `undo-${itemId}`,
        label: t('Undo'),
        onClick: () => undoNotInterestedAction(itemId),
      },
    );
  };

  const handleTogglePostLike = (item: CommunityFeedItem) => {
    if (signedIn === false && onRequireSignIn) {
      onRequireSignIn();
      return;
    }
    const next = readLikedCommunityItems();
    const like = !likedPosts.has(item.id);
    if (like) next.add(item.id);
    else next.delete(item.id);
    setLikedPosts(next);
    writeLikedCommunityItems(next);
    void saveLike(item.id, like);
    if (like) {
      recordGameForYouAction({
        itemId: item.id,
        kind: 'community_post',
        action: 'like',
        tags: {
          platforms: [item.gamePlatform],
          regions: [item.region],
          ...(item.topicId ? { topics: [item.topicId] } : {}),
          ...(item.genre ? { genres: [item.genre] } : {}),
        },
      });
    }
  };

  const handleMakeFromPost = (item: CommunityFeedItem) => {
    recordGameForYouAction({
      itemId: item.id,
      kind: 'community_post',
      action: 'make_like_this',
      tags: {
        platforms: [item.gamePlatform],
        regions: [item.region],
        ...(item.topicId ? { topics: [item.topicId] } : {}),
      },
    });
    const title = text.title(item);
    const platform = tComm(communityGamePlatformLabels[item.gamePlatform] ?? item.gamePlatform);
    const prompt = item.type === 'platform' || item.type === 'howto'
      ? tComm('Make an original mini game that is ready to publish on {platform}. Context I just read: {title}', { platform, title })
      : tComm('Make an original mini game inspired by this: {title}. Use your own art, names and levels.', { title });
    onFillPrompt(`${prompt}\n${tComm('Original post: {url}', { url: item.sourceUrl })}`, {
      gameTemplate: null,
    });
  };

  const handleQuickRemix = () => {
    const candidate = rankedGames.find(entry => !entry.item.multiplayer)?.item ?? rankedGames[0]?.item;
    if (!candidate) return;
    recordGameForYouAction({
      itemId: candidate.id,
      kind: 'game',
      action: 'remix',
      tags: { genres: [candidate.genre] },
    });
    onRemixGame(candidate);
  };

  const handleQuickRandomPrompt = () => {
    const nextSeed = promptSeed + 1;
    setPromptSeed(nextSeed);
    const generated = generatePersonaGamePrompt(persona, locale, nextSeed);
    onFillPrompt(generated.prompt, generated.optionsPatch);
    toast.showToast(t('Generated a game idea in your prompt box'), 'info', 'feedback');
  };

  const handleQuickPlay = () => {
    const top = rankedGames[0]?.item;
    if (!top) return;
    onPlayGame(top);
  };

  if (openPostItem) {
    return (
      <section className="om-fy-hub" aria-label={t('For you')}>
        <GameCommunityDetail
          key={openPostItem.id}
          item={openPostItem}
          items={liveCommunityItems}
          games={games}
          getGameTitle={getGameTitle}
          liked={likedPosts.has(openPostItem.id)}
          onBack={() => setOpenPostId(null)}
          onOpenPost={post => setOpenPostId(post.id)}
          onToggleLike={() => handleTogglePostLike(openPostItem)}
          onCreate={() => handleMakeFromPost(openPostItem)}
          onPlayGame={game => onPlayGame(game)}
          signedIn={signedIn}
          onRequireSignIn={onRequireSignIn}
        />
        <StudioToastViewport {...toast} />
      </section>
    );
  }

  return (
    <section
      ref={hubRef}
      className="om-fy-hub"
      aria-label={t('For you')}
      data-game-for-you
      {...previewPointerHandlers}
    >
      {/* Top Persona Header Bar */}
      <header className="om-fy-persona-bar">
        <div className="om-fy-persona-identity">
          <GamePixelAvatar
            avatarId={persona.avatarId}
            backdrop={persona.avatarBackdrop}
            size={44}
          />
          <div className="om-fy-persona-copy">
            <div className="om-fy-persona-title-row">
              <strong>
                {personaConfigured
                  ? persona.displayName
                  : t('Customize your game persona')}
              </strong>
              {personaConfigured && persona.username && (
                <span className="om-fy-persona-tag">@{persona.username}</span>
              )}
              {(isMaxPlan || isPaidPlan) && displayPlanName ? (
                <span className="om-fy-persona-plan-chip" data-tier={planTier} data-testid="for-you-plan-chip">
                  <RemixIcon name={isMaxPlan ? 'shield-check-fill' : 'flashlight-fill'} size={12} />
                  <span>{displayPlanName}</span>
                </span>
              ) : starterCreditEligible && persona.creditRewardClaimedAt ? (
                <span className="om-fy-persona-credit-chip" data-testid="for-you-credit-chip">
                  <RemixIcon name="sparkling-fill" size={12} />
                  <span>{t('$0.10 credit')}</span>
                </span>
              ) : null}
            </div>
            {personaConfigured ? (
              <div className="om-fy-persona-tags">
                {persona.genres.map(genre => (
                  <span key={genre} className="om-fy-persona-tag">{translate(genreLabels[genre])}</span>
                ))}
                {persona.regions.map(region => (
                  <span key={region} className="om-fy-persona-tag">{region.toUpperCase()}</span>
                ))}
              </div>
            ) : (
              <span className="om-fy-persona-sub">
                {starterCreditEligible
                  ? t('Pick a pixel avatar, genres & target market to get a $0.10 starter credit and tailored game picks.')
                  : t('Pick a pixel avatar, genres & target market to tailor your game templates, trends, and AI prompts.')}
              </span>
            )}
          </div>
        </div>

        <div className="om-fy-persona-actions">
          {personaConfigured ? (
            <>
              <Button
                variant="plain"
                type="button"
                className="om-fy-btn-tonal"
                onClick={onOpenProfile}
              >
                <RemixIcon name="user-3-line" size={15} />
                <span>{t('Creator profile')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-fy-btn-tonal"
                onPointerEnter={() => preloadWorkspacePage('gamePersonaModal')}
                onFocus={() => preloadWorkspacePage('gamePersonaModal')}
                onClick={() => onOpenOnboarding('edit')}
              >
                <RemixIcon name="edit-line" size={15} />
                <span>{t('Edit persona')}</span>
              </Button>
              {!isMaxPlan && (
                <Button
                  variant="plain"
                  type="button"
                  className="om-fy-btn-accent-soft"
                  onClick={onUpgradeMax}
                >
                  <RemixIcon name="sparkling-line" size={15} />
                  <span>{t('Upgrade to Max')}</span>
                </Button>
              )}
            </>
          ) : (
            <Button
              variant="plain"
              type="button"
              className="om-fy-btn-primary"
              onPointerEnter={() => preloadWorkspacePage('gamePersonaModal')}
              onFocus={() => preloadWorkspacePage('gamePersonaModal')}
              onClick={() => onOpenOnboarding('onboarding')}
            >
              <RemixIcon name="sparkling-fill" size={15} />
              <span>{t('Customize game persona')}</span>
            </Button>
          )}
        </div>
      </header>

      {/* Persistent Quick-Action Strip + Stream Scope Filter */}
      <div className="om-fy-quick-bar">
        <div className="om-fy-quick-rail-wrap">
          {quickRailOverflow.start && (
            <Tooltip label={translate('Scroll left')}>
              <IconButton
                variant="plain"
                type="button"
                className="om-fy-rail-arrow"
                aria-label={translate('Scroll left')}
                onClick={() => scrollQuickRail(-1)}
                icon={<RemixIcon name="arrow-left-s-line" size={14} />}
              />
            </Tooltip>
          )}
          <div
            ref={quickRailRef}
            className="om-fy-quick-rail"
            role="toolbar"
            aria-label={t('Quick start actions')}
            data-overflow-start={quickRailOverflow.start || undefined}
            data-overflow-end={quickRailOverflow.end || undefined}
            onWheel={event => {
              const rail = quickRailRef.current;
              if (!rail || rail.scrollWidth <= rail.clientWidth + 4) return;
              if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
              event.preventDefault();
              rail.scrollLeft += event.deltaY;
            }}
          >
            <Button
              variant="plain"
              type="button"
              className="om-fy-quick-pill"
              data-tone="accent"
              onClick={handleQuickRemix}
            >
              <RemixIcon name="layout-grid-line" size={14} />
              <span>{t('Remix a matched template')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-fy-quick-pill"
              onClick={handleQuickRandomPrompt}
            >
              <RemixIcon name="sparkling-line" size={14} />
              <span>{t('Random idea to build')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-fy-quick-pill"
              onClick={handleQuickPlay}
            >
              <RemixIcon name="play-fill" size={14} />
              <span>{t('Play matched games')}</span>
            </Button>
          </div>
          {quickRailOverflow.end && (
            <Tooltip label={translate('Scroll right')}>
              <IconButton
                variant="plain"
                type="button"
                className="om-fy-rail-arrow"
                aria-label={translate('Scroll right')}
                onClick={() => scrollQuickRail(1)}
                icon={<RemixIcon name="arrow-right-s-line" size={14} />}
              />
            </Tooltip>
          )}
        </div>

        <div className="om-fy-mode-chips" role="group" aria-label={t('Feed view')}>
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'games', label: 'Playable games' },
              { id: 'community', label: 'News & Trends' },
            ] as const
          ).map(chip => (
            <Button
              key={chip.id}
              variant="plain"
              type="button"
              aria-pressed={filterMode === chip.id}
              className="om-fy-mode-chip"
              onClick={() => {
                setFilterMode(chip.id);
                setVisibleBlockCount(INITIAL_VISIBLE_BLOCKS[chip.id]);
              }}
            >
              {t(chip.label)}
            </Button>
          ))}
        </div>
      </div>

      {/* Blended X-Algorithm Stream */}
      {visibleBlocks.map(block => {
        if (block.kind === 'games_row') {
          return (
            <section key={block.id} className="om-fy-section" aria-label={t('Recommended games & templates')}>
              {block.id === 'games-0' || block.id === 'games-all' ? (
                <div className="om-fy-section-head">
                  <div className="om-fy-section-title-group">
                    <div className="om-fy-section-badge-row">
                      <span className="om-fy-kind-badge" data-kind="game">
                        <RemixIcon name="gamepad-fill" size={12} />
                        <span>{t('Game template')}</span>
                      </span>
                      <h3>{t('Picked for your game style')}</h3>
                    </div>
                  </div>
                  <Button variant="plain" type="button" className="om-fy-btn-tonal" onClick={() => onNavigateTab('all')}>
                    <span>{t('All games')}</span>
                    <RemixIcon name="arrow-right-up-line" size={14} />
                  </Button>
                </div>
              ) : null}
              <div className="om-fy-games-grid">
                {block.items.map(({ item: game, reasonKey }) => {
                  const title = getGameTitle(game);
                  const cover = coverUrl(game) ?? genreCovers[game.genre];
                  const isMine = game.source === 'mine';
                  const authorHandle = isMine ? persona.displayName : leaderboardAuthor(game).handle;
                  const avatar = isMine
                    ? { avatarId: persona.avatarId, backdrop: persona.avatarBackdrop }
                    : avatarForCreatorHandle(authorHandle);
                  const playCount = displayGamePlays(game);
                  const likeCount = displayGameLikes(game);
                  const fallbackCover = genreCovers[game.genre];
                  const gameKindLabel = isMine
                    ? t('My game')
                    : game.external
                      ? t('Playable game')
                      : t('Game template');
                  const orientationLabel = translate(game.orientation === 'landscape' ? 'Landscape' : 'Portrait');
                  const previewId = !isMine ? game.id : undefined;
                  const previewSrc = previewsActive && previewId && activePreviewSet.has(previewId)
                    ? gamePreviewUrl(previewId)
                    : undefined;
                  return (
                    <article
                      key={game.id}
                      className="om-fy-game-card"
                      data-fy-game={game.id}
                      data-game-preview-id={previewId}
                    >
                      <div className="om-fy-game-media">
                        <Button
                          variant="plain"
                          type="button"
                          className="om-fy-game-cover-btn"
                          aria-label={`${t('Play')}: ${title}`}
                          onClick={() => {
                            recordGameForYouAction({
                              itemId: game.id,
                              kind: 'game',
                              action: 'open_detail',
                              tags: { genres: [game.genre] },
                            });
                            onPlayGame(game);
                          }}
                        >
                          {cover && (
                            <img
                              src={cover}
                              alt=""
                              loading="lazy"
                              onError={event => {
                                const img = event.currentTarget;
                                if (fallbackCover && img.dataset.fallbackApplied !== '1' && img.src !== fallbackCover) {
                                  img.dataset.fallbackApplied = '1';
                                  img.src = fallbackCover;
                                }
                              }}
                            />
                          )}
                          {previewSrc && (
                            <AssetHoverVideo
                              src={previewSrc}
                              className="om-fy-game-preview-video"
                            />
                          )}
                        </Button>
                        <div className="om-fy-game-badges">
                          <span className="om-fy-game-pill">{translate(genreLabels[game.genre])}</span>
                          <span className="om-fy-game-pill">{orientationLabel}</span>
                        </div>
                        <div className="om-fy-game-hover-actions">
                          <Tooltip label={t('Share')}>
                            <IconButton
                              variant="plain"
                              type="button"
                              className="om-fy-game-icon-action"
                              aria-label={`${t('Share')}: ${title}`}
                              onClick={() => onShareGame(game)}
                              icon={<RemixIcon name="share-forward-line" size={14} />}
                            />
                          </Tooltip>
                          {!game.multiplayer && (
                            <Tooltip label={translate('Remix')}>
                              <IconButton
                                variant="plain"
                                type="button"
                                className="om-fy-game-icon-action"
                                aria-label={`${translate('Remix')}: ${title}`}
                                onClick={() => {
                                  recordGameForYouAction({
                                    itemId: game.id,
                                    kind: 'game',
                                    action: 'remix',
                                    tags: { genres: [game.genre] },
                                  });
                                  onRemixGame(game);
                                }}
                                icon={<RemixIcon name="sparkling-line" size={14} />}
                              />
                            </Tooltip>
                          )}
                          <Tooltip label={t('Not interested')}>
                            <IconButton
                              variant="plain"
                              type="button"
                              className="om-fy-game-icon-action"
                              aria-label={`${t('Not interested')}: ${title}`}
                              onClick={() =>
                                handleDismissItem(game.id, 'game', { genres: [game.genre] })
                              }
                              icon={<RemixIcon name="eye-off-line" size={14} />}
                            />
                          </Tooltip>
                        </div>
                      </div>

                      <div className="om-fy-game-body">
                        <div className="om-fy-card-tags">
                          <span className="om-fy-kind-badge" data-kind="game">
                            <RemixIcon name="gamepad-fill" size={11} />
                            <span>{gameKindLabel}</span>
                          </span>
                          <span className="om-fy-reason-pill" data-kind="game" data-fy-reason>
                            <RemixIcon name="sparkling-fill" size={11} />
                            <span>{formatGameReason(game, reasonKey, playCount)}</span>
                          </span>
                        </div>
                        <h4 className="om-fy-game-title">{title}</h4>
                        <p className="om-fy-game-desc">{game.description}</p>
                      </div>

                      <div className="om-fy-game-foot">
                        <Button
                          variant="plain"
                          type="button"
                          className="om-fy-game-creator"
                          onClick={isMine ? onOpenProfile : () => onPlayGame(game)}
                        >
                          <GamePixelAvatar
                            avatarId={avatar.avatarId}
                            backdrop={avatar.backdrop}
                            size={18}
                          />
                          <span>{authorHandle}</span>
                        </Button>
                        <div className="om-fy-game-metrics">
                          <span>
                            <RemixIcon name="gamepad-line" size={13} />
                            {formatCommunityCount(playCount, locale)}
                          </span>
                          <span>
                            <RemixIcon name="thumb-up-line" size={13} />
                            {formatCommunityCount(likeCount, locale)}
                          </span>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        }

        if (block.kind === 'opportunities_strip') {
          return (
            <section key={block.id} className="om-fy-opps-panel" aria-label={t('Target market trends')}>
              <div className="om-fy-section-head">
                <div className="om-fy-section-title-group">
                  <div className="om-fy-section-badge-row">
                    <span className="om-fy-kind-badge" data-kind="leaderboard">
                      <RemixIcon name="bar-chart-fill" size={12} />
                      <span>{t('Market leaderboard')}</span>
                    </span>
                    <h3>
                      {t('Opportunities in {region}', {
                        region: translate(REGION_LABELS[trendRegion]),
                      })}
                    </h3>
                  </div>
                  <p className="om-fy-section-sub">
                    {t('Top market opportunities ranked for your target region')}
                  </p>
                </div>
                <Button variant="plain" type="button" className="om-fy-btn-tonal" onClick={() => onNavigateTab('leaderboard')}>
                  <span>{t('All leaderboards')}</span>
                  <RemixIcon name="arrow-right-up-line" size={14} />
                </Button>
              </div>
              <div className="om-fy-opps-grid">
                {block.items.map(({ item: opp, reasonKey }) => {
                  const descriptor = MECHANIC_DESCRIPTORS[opp.mechanicId];
                  if (!descriptor) return null;
                  const oppCover = (
                    descriptor.coverKind.kind === 'genre'
                      ? genreCovers[descriptor.coverKind.key]
                      : settingCovers[descriptor.coverKind.key]
                  ) ?? genreCovers[opp.gameGenre];
                  const crowdingText = opp.crowdingLevel === 'opportunity'
                    ? t('Blue ocean')
                    : opp.crowdingLevel === 'balanced'
                      ? t('Rising trend')
                      : t('Competitive');
                  const oppOrientationLabel = translate(opp.orientation === 'landscape' ? 'Landscape' : 'Portrait');
                  return (
                    <article key={opp.mechanicId} className="om-fy-opp-card" data-fy-opp={opp.mechanicId}>
                      <div className="om-fy-opp-top">
                        <div className="om-fy-opp-badges">
                          <span
                            className="om-fy-kind-badge"
                            data-kind="leaderboard"
                            data-rank={opp.rank <= 3 ? opp.rank : undefined}
                          >
                            <RemixIcon name="bar-chart-fill" size={11} />
                            <span>{t('Leaderboard')}</span>
                            <span className="om-fy-opp-rank-num">#{opp.rank}</span>
                          </span>
                          <span className="om-fy-opp-crowding" data-crowding={opp.crowdingLevel}>
                            {crowdingText}
                          </span>
                        </div>
                        <span className="om-fy-opp-heat" title={t('Market leaderboard')}>
                          <RemixIcon name="fire-line" size={12} />
                          <span>{opp.opportunityScore}</span>
                        </span>
                      </div>

                      <div className="om-fy-opp-identity">
                        {oppCover && (
                          <img className="om-fy-opp-cover" src={oppCover} alt="" loading="lazy" />
                        )}
                        <div className="om-fy-opp-title-col">
                          <strong>{translate(descriptor.title)}</strong>
                          <span className="om-fy-opp-submeta">
                            {translate(genreLabels[opp.gameGenre])} · {oppOrientationLabel}
                          </span>
                        </div>
                      </div>

                      <span className="om-fy-reason-pill" data-kind="leaderboard" data-fy-reason>
                        <RemixIcon name="sparkling-fill" size={11} />
                        <span>{formatOpportunityReason(opp, reasonKey)}</span>
                      </span>

                      <p className="om-fy-opp-summary">
                        {mechanicSummaryForLocale(opp.mechanicId, locale)}
                      </p>

                      <div className="om-fy-opp-metrics">
                        <span>
                          <RemixIcon name="global-line" size={12} />
                          {t('{hits} hits', { hits: formatCommunityCount(opp.marketHits, locale) })}
                        </span>
                        <span>
                          <RemixIcon name="gamepad-line" size={12} />
                          {translate('{count} templates', { count: opp.templateCount })}
                        </span>
                        <span>
                          <RemixIcon name="bar-chart-fill" size={12} />
                          {t('{count} platforms', { count: opp.platformCount })}
                        </span>
                      </div>

                      <div className="om-fy-opp-keywords">
                        {opp.seoKeywords.slice(0, 3).map(kw => (
                          <span key={kw} className="om-fy-opp-kw">{kw}</span>
                        ))}
                      </div>
                      <Button
                        variant="plain"
                        type="button"
                        className="om-fy-btn-accent-soft om-fy-opp-cta"
                        onClick={() => {
                          recordGameForYouAction({
                            itemId: opp.mechanicId,
                            kind: 'opportunity',
                            action: 'make_like_this',
                            tags: {
                              genres: [opp.gameGenre],
                              mechanics: [opp.mechanicId],
                            },
                          });
                          onFillPrompt(opportunityPromptForLocale(opp.mechanicId, locale, opp.seoKeywords), {
                            gameGenre: opp.gameGenre,
                            gameOrientation: opp.orientation,
                            gameTemplate: null,
                          });
                        }}
                      >
                        <RemixIcon name="sparkling-line" size={14} />
                        <span>{tComm('Make one like this')}</span>
                      </Button>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        }

        const { item: post, reasonKey } = block.item;
        if (notInterestedIds.has(post.id)) return null;
        const postTypeMeta = POST_TYPE_BADGES[post.type];
        return (
          <article key={block.id} className="om-fy-post-card" data-fy-post={post.id}>
            <div className="om-fy-post-head">
              <div className="om-game-community-byline">
                <span className="om-fy-kind-badge" data-kind="news">
                  <RemixIcon name="book-open-fill" size={11} />
                  <span>{t('Community news')}</span>
                </span>
                <span className="om-fy-post-type-chip">
                  <RemixIcon name={postTypeMeta.icon} size={11} />
                  <span>{tComm(postTypeMeta.label)}</span>
                </span>
                <SourceAvatar item={post} />
                <span className="om-game-community-author">{post.sourceName}</span>
                <time className="om-game-community-date" dateTime={post.publishedAt}>
                  {formatCommunityDate(post.publishedAt, locale)}
                </time>
              </div>
              <Tooltip label={t('Not interested')}>
                <IconButton
                  variant="plain"
                  type="button"
                  className="om-fy-post-dismiss"
                  aria-label={`${t('Not interested')}: ${text.title(post)}`}
                  onClick={() =>
                    handleDismissItem(post.id, 'community_post', {
                      platforms: [post.gamePlatform],
                      regions: [post.region],
                      ...(post.topicId ? { topics: [post.topicId] } : {}),
                    })
                  }
                  icon={<RemixIcon name="eye-off-line" size={15} />}
                />
              </Tooltip>
            </div>

            <div className="om-fy-post-reason-row">
              <span className="om-fy-reason-pill" data-kind="news" data-fy-reason>
                <RemixIcon name="sparkling-fill" size={11} />
                <span>{formatPostReason(post, reasonKey)}</span>
              </span>
            </div>

            <div className="om-game-community-body" data-has-picture={post.images?.length ? true : undefined}>
              <div className="om-game-community-text">
                <h3 className="om-game-community-title">
                  <a
                    className="om-game-community-open"
                    href={post.sourceUrl}
                    onClick={event => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                      event.preventDefault();
                      recordGameForYouAction({
                        itemId: post.id,
                        kind: 'community_post',
                        action: 'open_detail',
                        tags: {
                          platforms: [post.gamePlatform],
                          regions: [post.region],
                          ...(post.topicId ? { topics: [post.topicId] } : {}),
                        },
                      });
                      setOpenPostId(post.id);
                    }}
                  >
                    {text.title(post)}
                  </a>
                </h3>
                <p className="om-game-community-summary">{text.summary(post)}</p>
                {post.topicId && communityTopics[post.topicId] && (
                  <span className="om-fy-post-topic">#{text.topic(post.topicId)}</span>
                )}
              </div>
              {post.images && post.images.length > 0 && (
                <a
                  className="om-game-community-thumb"
                  href={post.sourceUrl}
                  aria-label={tComm('Open the post')}
                  onClick={event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                    event.preventDefault();
                    setOpenPostId(post.id);
                  }}
                >
                  <CardCover item={post} />
                </a>
              )}
            </div>

            <div className="om-game-community-actions">
              <span className="om-game-community-tag">
                {tComm(communityGamePlatformLabels[post.gamePlatform] ?? post.gamePlatform)}
              </span>
              <span className="om-game-community-tag">
                {tComm(communityRegionLabels[post.region] ?? post.region)}
              </span>
              <span className="om-game-community-card-reacts">
                <GameCommunityReactions
                  item={post}
                  t={tComm}
                  locale={locale}
                  signedIn={signedIn}
                  onRequireSignIn={onRequireSignIn}
                  compact
                />
                <Button
                  variant="plain"
                  type="button"
                  className="om-game-community-action om-game-community-like"
                  aria-pressed={likedPosts.has(post.id)}
                  aria-label={likedPosts.has(post.id) ? tComm('Liked') : tComm('Like')}
                  onClick={() => handleTogglePostLike(post)}
                >
                  <RemixIcon name="thumb-up-line" weight={likedPosts.has(post.id) ? 'fill' : undefined} size={14} />
                  <LikeCount item={post} liked={likedPosts.has(post.id)} locale={locale} t={tComm} />
                </Button>
              </span>
              <Button
                variant="plain"
                type="button"
                className="om-game-community-action"
                data-tone="accent"
                onClick={() => handleMakeFromPost(post)}
              >
                <RemixIcon name="sparkling-line" size={13} />
                <span>{tComm('Make one like this')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-game-community-action"
                onClick={() => onNavigateTab('community')}
              >
                <span>{t('More in Community')}</span>
                <RemixIcon name="arrow-right-up-line" size={12} />
              </Button>
            </div>
          </article>
        );
      })}

      {hasMoreBlocks && (
        <div ref={loadMoreRef} className="om-fy-load-more" data-fy-load-more>
          {typeof IntersectionObserver === 'undefined' && (
            <Button
              variant="plain"
              type="button"
              className="om-fy-btn-tonal"
              onClick={() =>
                setVisibleBlockCount(count =>
                  Math.min(streamBlocks.length, count + PAGE_VISIBLE_BLOCKS[filterMode]),
                )
              }
            >
              {tComm('Show more ({count})', { count: streamBlocks.length - visibleBlocks.length })}
            </Button>
          )}
        </div>
      )}

      <StudioToastViewport {...toast} />
    </section>
  );
}
