import { CategoryStrip } from '../motion/CategoryStrip';
import { stageFilterBar } from '../utils/stageFilterBar';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { Tab, TabPanel, Tabs, TabsList } from 'open-design-ui-tabs/tabs';
import type { GalleryTemplate } from '../../../shared/catalog';
import type { DesignTemplateSummary } from '../../../shared/design-project';
import type { GameCard } from '../../../shared/game-contract';
import { applyGameGalleryDisplayPolicy } from '../../../shared/template-display-policy';
import { sanitizeSnakeEnum, sanitizeV2EntityId } from '../../../tracking/v2/contract';
import { CoverPlaceholder } from '../components/ui/CoverPlaceholder';
import { SearchInput } from '../components/ui/SearchInput';
import { Skeleton } from '../components/ui/Skeleton';
import { HomeDesignCards } from '../design/scenes/HomeDesignShelf';
import { useNearViewport } from '../hooks/useNearViewport';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { AssetDraft } from '../motion/AssetComposer';
import { AssetHoverVideo } from '../motion/AssetHoverVideo';
import { HomeGameCard } from '../motion/HomeGameShelf';
import { TemplateGalleryCard } from '../motion/TemplateGalleryCard';
import { useWorkspaceChrome } from '../motion/WorkspaceChromeContext';
import { bundledGames, communityGames, gameApi, genreLabels, isMarketGame } from '../motion/game/gameCatalog';
import { localizedGameTitle } from '../motion/game/gameSuperAgent';
import { useGameGallery } from '../motion/game/useGameGallery';
import { aspectRatioLabel } from '../motion/showcaseAspectRatio';
import { mediaEditorDestination, type StudioDestination } from '../motion/studioDestinations';
import { useCoveredTemplates } from '../motion/useCoveredTemplates';
import { useLoadMoreOnScroll } from '../motion/useLoadMoreOnScroll';
import { useTemplatePlayback } from '../motion/useTemplatePlayback';
import { newTrackingId } from '../motion/reporting';
import { trackV2ElementClicked, trackV2ElementViewed, trackV2SearchFinished } from '../motion/trackingV2';
import { useCloudFeatureEnabled } from '../utils/cloudFeatures';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import { loadDesignTemplateSummaries } from './composerCatalog';
import type { HomeCommunityMediaTemplate } from './homeCommunityMedia';
import { getHomeRotationSlot, msUntilNextHomeRotation, selectHomeSpotlightGames } from './homeRecommendedRotation';
import { buildCinemaCardsByCategory, buildImageCardsByCategory } from './ModeResourceShowcase';
import '../motion/sceneDiscovery.css';
import './homeTemplateGallery.css';

const categories = [
  { id: 'game', label: 'Game' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
  { id: 'motion', label: 'Motion' },
  { id: 'mobile-app', label: 'App prototype' },
  { id: 'prototype', label: 'Web page' },
  { id: 'deck', label: 'Slides' },
  { id: 'document', label: 'Document' },
  { id: 'webgl', label: 'WebGL' },
] as const;
type Category = typeof categories[number]['id'];
type Filter = 'recommended' | Category;
const extra = new Set<Category>(['document', 'webgl']);
const batch = 24;

// Fast-start 4:3 preview clips retained for cinema templates in the Video tab.
// Use literal keys so Rollup folds __STUDIO_PREVIEW_URLS__ down to these 6 URLs instead of inlining all 256.
declare const __STUDIO_PREVIEW_URLS__: Record<string, string>;
const compactCinemaPreviews = new Map<string, string>([
  ['sd-lilac-ethereal-fantasy-couture-portrait', import.meta.env.DEV ? '/preview-media/home-sd-lilac-ethereal-fantasy-couture-portrait.mp4' : __STUDIO_PREVIEW_URLS__['home-sd-lilac-ethereal-fantasy-couture-portrait.mp4']],
  ['hf-alien-ice-moon-astronaut-giant-eye-below', import.meta.env.DEV ? '/preview-media/home-hf-alien-ice-moon-astronaut-giant-eye-below.mp4' : __STUDIO_PREVIEW_URLS__['home-hf-alien-ice-moon-astronaut-giant-eye-below.mp4']],
  ['sd-crimson-shades-editorial-fashion-film', import.meta.env.DEV ? '/preview-media/home-sd-crimson-shades-editorial-fashion-film.mp4' : __STUDIO_PREVIEW_URLS__['home-sd-crimson-shades-editorial-fashion-film.mp4']],
  ['hf-night-market-courier-animal-mask-thieves', import.meta.env.DEV ? '/preview-media/home-hf-night-market-courier-animal-mask-thieves.mp4' : __STUDIO_PREVIEW_URLS__['home-hf-night-market-courier-animal-mask-thieves.mp4']],
  ['cc-waves-crashing-freezing-into-snow', import.meta.env.DEV ? '/preview-media/home-cc-waves-crashing-freezing-into-snow.mp4' : __STUDIO_PREVIEW_URLS__['home-cc-waves-crashing-freezing-into-snow.mp4']],
  ['sd-4k-pixar-grade-fuzzy-monster-adventure', import.meta.env.DEV ? '/preview-media/home-sd-4k-pixar-grade-fuzzy-monster-adventure.mp4' : __STUDIO_PREVIEW_URLS__['home-sd-4k-pixar-grade-fuzzy-monster-adventure.mp4']],
]);

type MediaTemplate = HomeCommunityMediaTemplate;
type HomeCommunityMediaModule = typeof import('./homeCommunityMedia');

let communityMediaModulePromise: Promise<HomeCommunityMediaModule> | null = null;
function loadHomeCommunityMediaModule(): Promise<HomeCommunityMediaModule> {
  if (!communityMediaModulePromise) {
    communityMediaModulePromise = import('./homeCommunityMedia').catch(error => {
      communityMediaModulePromise = null;
      throw error;
    });
  }
  return communityMediaModulePromise;
}

function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * Keep the live weekly rotation slot synchronized across Monday 00:00 UTC boundaries
 * while the Create home view remains mounted (e.g. desktop keep-alive tabs).
 */
function useWeeklyRotationSlot(active: boolean, override?: number): number {
  const [liveSlot, setLiveSlot] = useState(() => getHomeRotationSlot());

  useEffect(() => {
    if (override !== undefined || !active) return;
    let timerId: number | null = null;
    const syncAndSchedule = () => {
      const now = Date.now();
      setLiveSlot(getHomeRotationSlot(now));
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(syncAndSchedule, msUntilNextHomeRotation(now));
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncAndSchedule();
    };
    syncAndSchedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, override]);

  return override ?? liveSlot;
}

type GalleryProps = {
  active: boolean;
  /** Optional weekly rotation slot override for deterministic previews and tests. */
  rotationSlot?: number;
  onOpenGame: (id: string) => void;
  onOpenProject: (id: string) => void;
  onNavigate: (target: StudioDestination, draft: AssetDraft) => void;
};

const HOVER_INTENT_MS = 150;
const SEARCH_TRACK_DEBOUNCE_MS = 400;

function mapCategoryToStudio(category: Category): NonNullable<Parameters<typeof trackV2ElementClicked>[1]>['studio'] {
  if (category === 'game') return 'game';
  if (category === 'motion' || category === 'video') return 'motion';
  return 'design';
}

function mapFilterToV2Category(filter: Filter): Parameters<typeof trackV2SearchFinished>[0]['filter_category'] {
  switch (filter) {
    case 'recommended': return 'all';
    case 'game': return 'game';
    case 'motion': return 'motion';
    case 'video': return 'video';
    case 'prototype':
    case 'mobile-app': return 'prototype';
    case 'deck': return 'ppt';
    default: return 'design';
  }
}

function trackGalleryTemplateClick(category: Category, templateId: string | undefined, position: number) {
  const cleanId = sanitizeV2EntityId(templateId);
  trackV2ElementClicked(
    {
      page: 'home',
      area: 'template_library',
      element: 'open_template',
      option_value: sanitizeSnakeEnum(category) ?? 'other',
      ...(cleanId ? { template_id: cleanId } : {}),
      position,
    },
    { studio: mapCategoryToStudio(category) },
  );
}

function PromptCard({ active, item, kind, position, onNavigate }: {
  active: boolean; item: MediaTemplate; kind: 'image' | 'video'; position: number; onNavigate: GalleryProps['onNavigate'];
}) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [card, setCard] = useState<HTMLButtonElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  );
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  const title = t(item.title);
  const remix = t('Remix');
  // Curated templates list the model first, or the scene for model-independent prompts.
  const badge = item.subtitle[0];
  const cinema = item.cinemaTemplate;
  const community = item.community;
  const clip = cinema?.video ?? community?.video;
  const compactCinemaPreview = cinema?.id ? compactCinemaPreviews.get(cinema.id) : undefined;
  const hoverVideo = item.previewVideo ?? compactCinemaPreview ?? cinema?.video;
  const hoverFallback = compactCinemaPreview && cinema?.video ? cinema.video : undefined;
  const poster = item.poster;
  const near = useNearViewport(card, active && Boolean(hoverVideo) && playing, {
    rootSelector: '.om-sa-messages',
    rootMargin: '0px',
  });

  const cancelHover = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    cancelHover();
    setPlaying(false);
  }, [cancelHover]);

  useEffect(() => {
    if (!active) stopPlayback();
    return () => cancelHover();
  }, [active, cancelHover, stopPlayback]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(Boolean(query.matches));
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setPageVisible(document.visibilityState !== 'hidden');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  const applyPrompt = () => {
    stopPlayback();
    trackGalleryTemplateClick(kind, item.id, position);
    const options = item.optionsPatch;
    const model = kind === 'image' ? options?.imageModelId : options?.videoModelId;
    // A model hub denotes a family. Only concrete model IDs can be pinned in the editor URL.
    const modelId = model && !model.startsWith('hub:') ? model : undefined;
    const scene = kind === 'image' ? options?.imageScene ?? 'text-to-image'
      : cinema?.scene ?? item.videoScene ?? (item.referenceImage ? 'image-to-video' : 'text-to-video');
    const prompt = t(item.prompt);
    onNavigate({ ...mediaEditorDestination(scene, modelId), workspaceRail: true }, {
      modality: kind, prompt, preferredModel: community ? `hub:${community.hubId}` : modelId, references: [],
      source: community && { hubId: community.hubId, templateId: item.id, initialPrompt: prompt, promptEdited: false },
      shotPreferences: community ? { aspect: aspectRatioLabel(community.aspectRatio), duration: community.durationSec }
        : cinema && { aspect: cinema.aspect, duration: cinema.duration },
      guideExample: { title, prompt, poster: item.referenceImage?.url ?? item.poster, posterAspect: community?.aspectRatio, clip },
    });
  };
  const showVideo = Boolean(active && playing && hoverVideo && !reducedMotion && pageVisible && near);
  return (
    <Button
      ref={setCard}
      variant="plain" type="button" className="om-home-template-card om-hub-showcase-card"
      aria-label={`${remix} · ${title}`}
      onPointerEnter={event => {
        if (event.pointerType !== 'mouse' || !hoverVideo || !active) return;
        cancelHover();
        hoverTimerRef.current = setTimeout(() => {
          hoverTimerRef.current = null;
          setPlaying(true);
        }, HOVER_INTENT_MS);
      }}
      onPointerLeave={stopPlayback}
      onFocus={() => {
        if (!hoverVideo || !active) return;
        cancelHover();
        setPlaying(true);
      }}
      onBlur={stopPlayback}
      onClick={applyPrompt}
    >
      <span className="om-hub-showcase-media" aria-hidden="true">
        {poster && !failed ? (
          <img src={poster} alt="" loading="lazy" decoding="async" style={{ objectPosition: item.posterPosition }} onError={() => setFailed(true)} />
        ) : <CoverPlaceholder fill />}
        {showVideo && (
          <AssetHoverVideo
            className="om-hub-showcase-video"
            src={hoverVideo!}
            fallback={hoverFallback ? <AssetHoverVideo className="om-hub-showcase-video" src={hoverFallback} /> : undefined}
          />
        )}
        {badge && <span className="om-hub-showcase-model-tag">{t(badge)}</span>}
        <span className="om-hub-showcase-overlay">
          <strong className="om-hub-showcase-title" title={title}>{title}</strong>
          <span className="om-hub-showcase-cta">{remix}</span>
        </span>
      </span>
    </Button>
  );
}

function MotionCards({ active, items }: { active: boolean; items: GalleryTemplate[] }) {
  const { openLibrary } = useWorkspaceChrome();
  const root = useRef<HTMLElement | null>(null);
  const setGrid = useCallback((grid: HTMLDivElement | null) => {
    root.current = grid?.closest<HTMLElement>('.om-sa-messages') ?? grid;
  }, []);
  const [priority, setPriority] = useState<string | null>(null);
  const playing = useTemplatePlayback(root, items.map(item => item.id).join('|'), active, true, priority, true);
  return <div ref={setGrid} className="om-home-template-grid">
    {items.map((item, index) => (
      <TemplateGalleryCard key={item.id} template={item} active={playing.has(item.id)} onPriority={setPriority}
        onSelect={(template, trigger) => {
          trackGalleryTemplateClick('motion', template.id, index + 1);
          openLibrary(trigger, template);
        }} />
    ))}
  </div>;
}

type Group = {
  count: number;
  grid: ReactNode;
  pending?: boolean;
  retry?: () => void;
  loadMore?: () => void;
};

function useTemplateGroups({ active, rotationSlot, onOpenGame, onOpenProject, onNavigate }: GalleryProps,
  enabled: boolean, filter: Filter, query: string, limit: number) {
  const { t, locale } = useI18n();
  const cloud = useCloudDisklessMode();
  const gamesEnabled = useCloudFeatureEnabled('gameStudio');
  const designEnabled = useCloudFeatureEnabled('designStudio');
  const effectiveRotationSlot = useWeeklyRotationSlot(active, rotationSlot);
  const browseGames = filter === 'game' || (filter === 'recommended' && Boolean(query));
  const games = useGameGallery(enabled && gamesEnabled && cloud && browseGames, 'all', query, 'relevance', locale);
  const [localGames, setLocalGames] = useState<GameCard[]>(bundledGames);
  const motion = useCoveredTemplates(locale, enabled, {
    showFirstPage: true, covered: false, firstPageSize: batch,
    firstPageOnly: filter !== 'motion' && !(filter === 'recommended' && query),
  });
  const [designs, setDesigns] = useState<DesignTemplateSummary[] | null>(null);
  const [designError, setDesignError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [communityModule, setCommunityModule] = useState<HomeCommunityMediaModule | null>(null);
  const [communityError, setCommunityError] = useState(false);
  const [communityAttempt, setCommunityAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !gamesEnabled || cloud || !browseGames) return;
    let disposed = false;
    void gameApi.catalog().then(result => {
      if (!disposed && (result.games.length || result.templateSource === 'prism')) setLocalGames(result.games.filter(isMarketGame));
    }).catch(() => { /* Offline Studio has its bundled templates. */ });
    return () => { disposed = true; };
  }, [enabled, gamesEnabled, cloud, browseGames]);

  useEffect(() => {
    if (!enabled || !designEnabled || designs) return;
    let disposed = false;
    setDesignError(false);
    void loadDesignTemplateSummaries().then(items => {
      if (!disposed) setDesigns(items);
    }).catch(() => { if (!disposed) setDesignError(true); });
    return () => { disposed = true; };
  }, [enabled, designEnabled, designs, attempt]);

  useEffect(() => {
    if (!enabled || communityModule) return;
    let disposed = false;
    setCommunityError(false);
    void loadHomeCommunityMediaModule().then(mod => {
      if (!disposed) setCommunityModule(mod);
    }).catch(() => { if (!disposed) setCommunityError(true); });
    return () => { disposed = true; };
  }, [enabled, communityModule, communityAttempt]);

  const spotlightGames = useMemo(
    () => selectHomeSpotlightGames(bundledGames, communityGames, locale, { rotationSlot: effectiveRotationSlot }),
    [locale, effectiveRotationSlot],
  );

  const communitySpotlights = useMemo(
    () => communityModule?.buildHomeCommunitySpotlights(locale === 'zh-CN', effectiveRotationSlot) ?? null,
    [communityModule, locale, effectiveRotationSlot],
  );

  const media = useMemo(() => {
    const isZh = locale === 'zh-CN';
    const baseImage = buildImageCardsByCategory('all-image', isZh);
    const baseVideo = buildCinemaCardsByCategory('all-media', isZh, 'motion');
    const featuredImage = communitySpotlights?.images ?? [];
    const featuredVideo = communitySpotlights?.videos ?? [];
    return {
      featuredImage,
      image: dedupeById<MediaTemplate>([...featuredImage, ...baseImage]),
      featuredVideo,
      video: baseVideo,
      searchableVideo: dedupeById<MediaTemplate>([...featuredVideo, ...baseVideo]),
    };
  }, [locale, communitySpotlights]);

  const available = categories.filter(({ id }) => id === 'game' ? gamesEnabled
    : id === 'motion' || id === 'image' || id === 'video' || designEnabled);
  const needle = query.toLocaleLowerCase();
  const matches = (...fields: (string | undefined)[]) => !needle || fields.some(field => field?.toLocaleLowerCase().includes(needle));
  const size = filter === 'recommended' ? 8 : limit;

  function group(id: Category): Group {
    if (id === 'game') {
      const list = !browseGames ? spotlightGames : cloud ? games.page.games
        : (needle ? [...communityGames, ...localGames] : applyGameGalleryDisplayPolicy([...communityGames, ...localGames], locale)).filter(game =>
            matches(localizedGameTitle(game, locale), game.external?.author, t(genreLabels[game.genre])));
      return {
        count: list.length, pending: games.pending,
        retry: games.error ? games.fetchPage : undefined,
        loadMore: cloud && games.page.nextOffset != null ? games.fetchPage : undefined,
        grid: <div className="om-home-template-grid">
          {list.slice(0, size).map((game, index) => (
            <HomeGameCard key={game.id} game={game} locale={locale} onOpen={() => {
              trackGalleryTemplateClick('game', game.id, index + 1);
              onOpenGame(game.id);
            }} />
          ))}
        </div>,
      };
    }
    if (id === 'image' || id === 'video') {
      const needsCommunity = filter === 'recommended' && !needle;
      const communityPending = (needsCommunity || Boolean(needle)) && !communitySpotlights && !communityError;
      const source = needle
        ? (id === 'video' ? media.searchableVideo : media.image)
        : needsCommunity
          ? (id === 'image' ? media.featuredImage : media.featuredVideo)
          : (id === 'image' ? media.image : media.video);
      const list = needle ? source.filter(item => matches(t(item.title), ...item.subtitle.map(label => t(label)))) : source;
      return {
        count: list.length,
        pending: communityPending,
        retry: needsCommunity && communityError ? () => setCommunityAttempt(n => n + 1) : undefined,
        grid: <div className="om-home-template-grid">
          {list.slice(0, size).map((item, index) => <PromptCard key={item.id} active={active} item={item} kind={id} position={index + 1} onNavigate={onNavigate} />)}
        </div>,
      };
    }
    if (id === 'motion') {
      const templates = motion.catalog ?? motion.firstPage?.items;
      const list = (templates ?? []).filter(item => matches(item.title, item.authorName, item.author, item.brand));
      return {
        count: list.length, pending: !templates && !motion.failed, retry: motion.failed ? motion.retry : undefined,
        grid: <MotionCards active={enabled} items={list.slice(0, size)} />,
      };
    }
    const list = (designs ?? []).filter(item =>
      (item.scenario === id || (id === 'prototype' && item.scenario === 'web-clone')) && matches(item.title, ...item.tags));
    return {
      count: list.length, pending: !designs && !designError,
      retry: designError ? () => setAttempt(n => n + 1) : undefined,
      grid: <div className="om-home-template-grid">
        <HomeDesignCards active={active} items={list.slice(0, size)}
          onPreview={(template, index) => trackGalleryTemplateClick(id, template.id, index + 1)}
          onOpenProject={onOpenProject} />
      </div>,
    };
  }
  return { available, group };
}

export function HomeTemplateGallery(props: GalleryProps) {
  const { active } = props;
  const { t } = useI18n();
  const titleId = useId();
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [heading, setHeading] = useState<HTMLDivElement | null>(null);
  // scrollIntoView rounds fractional offsets. A sliver of the heading must not unpin the next tab.
  const headingVisible = useNearViewport(heading, active, { rootSelector: '.om-sa-messages', rootMargin: '-1px 0px 0px' });
  const [filter, setFilter] = useState<Filter>('recommended');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(batch);
  const near = useNearViewport(section, active, { rootMargin: '360px' });
  const [started, setStarted] = useState(false);
  useEffect(() => { if (near && section) setStarted(true); }, [near, section]);
  useEffect(() => {
    if (!active || !started) return;
    trackV2ElementViewed(
      { page: 'home', area: 'template_library', element: 'card' },
      { viewKey: 'home_template_gallery', studio: 'super_agent' },
    );
  }, [active, started]);
  const { available, group } = useTemplateGroups(props, active && started, filter, search.trim(), limit);
  const selected = available.some(item => item.id === filter) ? filter : 'recommended';
  const recommended = selected === 'recommended';
  const title = (item: typeof categories[number]) => item.id === 'motion' ? item.label : t(item.label);
  const tabs = useRef<HTMLDivElement>(null);

  const choose = (next: Filter) => {
    setLimit(batch);
    setFilter(next);
    // While pinned, reset the results without scrolling the heading back above the tabs.
    (headingVisible ? section : tabs.current)?.scrollIntoView?.({ block: 'start' });
    requestAnimationFrame(() => {
      tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  };

  const groups = (recommended ? available : available.filter(item => item.id === selected))
    .map(item => ({ id: item.id, label: title(item), ...group(item.id) }))
    .filter(item => item.count || item.pending || item.retry);

  const trimmedSearch = search.trim();
  const searchPending = groups.some(item => item.pending);
  const searchResultCount = groups.reduce((total, item) => total + item.count, 0);
  const searchStartedAtRef = useRef<number>(Date.now());
  const lastTrackedSearchRef = useRef<string>('');
  useEffect(() => {
    if (!active || !started || !trimmedSearch || searchPending) return;
    const key = `${selected}::${trimmedSearch}::${searchResultCount}`;
    if (lastTrackedSearchRef.current === key) return;
    const timer = window.setTimeout(() => {
      lastTrackedSearchRef.current = key;
      trackV2SearchFinished(
        {
          search_id: newTrackingId(),
          search_scope: 'template',
          query_text: trimmedSearch,
          result_count: searchResultCount,
          filter_category: mapFilterToV2Category(selected),
          duration_ms: Math.max(0, Date.now() - searchStartedAtRef.current),
        },
        { studio: 'super_agent' },
      );
    }, SEARCH_TRACK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [active, started, trimmedSearch, searchPending, searchResultCount, selected]);

  const current = recommended ? undefined : groups[0];
  const hasMore = current && !current.pending && !current.retry && (limit < current.count || Boolean(current.loadMore));
  const loadNext = () => {
    if (!current || !hasMore) return;
    if (limit >= current.count) void current.loadMore?.();
    setLimit(n => n + batch);
  };
  const root = useRef<HTMLElement | null>(null);
  useEffect(() => { root.current = section?.closest<HTMLElement>('.om-sa-messages') ?? null; }, [section]);
  const sentinel = useLoadMoreOnScroll(root, active && Boolean(hasMore), loadNext, [selected, search, limit, current?.count].join('/'));

  return (
    <section ref={setSection} className="om-sa-home-templates" aria-labelledby={titleId}>
      <div className="om-home-template-heading" ref={setHeading}>
        <h3 id={titleId}>{t('Discover templates')}</h3>
        <SearchInput className="om-home-template-search" aria-label={t('Search templates')} placeholder={t('Search templates')}
          value={search} onChange={event => { searchStartedAtRef.current = Date.now(); setSearch(event.target.value); setLimit(batch); }}
          onKeyDown={event => { if (event.key === 'Escape') setSearch(''); }} />
      </div>
      <Tabs ref={tabs} variant="rounded" className="gap-0" value={selected} onValueChange={next => {
        const nextFilter = next as Filter;
        if (nextFilter !== selected) {
          trackV2ElementClicked(
            {
              page: 'home',
              area: 'template_library',
              element: 'category_select',
              option_value: sanitizeSnakeEnum(nextFilter) ?? 'other',
            },
            { studio: 'super_agent' },
          );
        }
        choose(nextFilter);
      }}>
        <div ref={stageFilterBar} className="om-home-template-toolbar" data-stuck={!headingVisible || undefined}>
          <CategoryStrip label="Template filters" selection={selected} plainArrows>
            <TabsList className="om-home-template-tabs" aria-labelledby={titleId} activateOnFocus>
              <Tab value="recommended" data-tab-id="recommended">{t('Recommended')}</Tab>
              {available.filter(item => !extra.has(item.id) || item.id === selected).map(item => (
                <Tab key={item.id} value={item.id} data-tab-id={item.id}>{title(item)}</Tab>
              ))}
            </TabsList>
          </CategoryStrip>
        </div>
        <TabPanel value={selected} className="om-home-template-panel">
          {groups.map(({ id, label, grid, count, pending, retry }) => (
            <section className="om-home-template-group" aria-label={label} key={id} data-category={id} data-recommended={recommended || undefined}>
              {recommended && (
                <div className="om-home-template-group-heading">
                  <h4>{label}</h4>
                  <Button type="button" variant="plain" className="om-home-template-more" onClick={() => {
                    trackV2ElementClicked(
                      {
                        page: 'home',
                        area: 'template_library',
                        element: 'view_all',
                        option_value: sanitizeSnakeEnum(id) ?? 'other',
                      },
                      { studio: 'super_agent' },
                    );
                    choose(id);
                  }}>
                    {t('More')}<RemixIcon name="arrow-right-s-line" size={16} />
                  </Button>
                </div>
              )}
              {pending && count === 0 ? (
                <div className="om-home-template-grid">
                  {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="om-home-template-skeleton" />)}
                </div>
              ) : grid}
              {retry && <Button type="button" variant="plain" className="om-home-template-more" onClick={retry}>{t('Try again')}</Button>}
              {hasMore && <div ref={sentinel}>
                <Button variant="plain" type="button" className="om-home-template-more" onClick={loadNext}>{t('Load more')}</Button>
              </div>}
            </section>
          ))}
          {!groups.length && <p className="om-muted">{t('No matching templates. Try another name or category.')}</p>}
        </TabPanel>
      </Tabs>
    </section>
  );
}
