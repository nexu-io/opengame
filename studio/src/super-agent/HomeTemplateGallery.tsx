import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { Tab, TabPanel, Tabs, TabsList } from 'open-design-ui-tabs/tabs';
import type { GalleryTemplate } from '../../../shared/catalog';
import type { DesignTemplateSummary } from '../../../shared/design-project';
import type { GameCard } from '../../../shared/game-contract';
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
import { buildGptImageShowcaseCases } from '../motion/model-hubs/curatedCases';
import { HAPPYWAN_TEMPLATE_ENTRIES } from '../motion/model-hubs/happywanCases';
import nanoCatalog from '../motion/model-hubs/nano-banana-3/catalog.json';
import { MODEL_HUB_LATEST_MODELS, type ModelHubId } from '../motion/modelHubMeta';
import { aspectRatioLabel } from '../motion/showcaseAspectRatio';
import { mediaEditorDestination, type StudioDestination } from '../motion/studioDestinations';
import { useCoveredTemplates } from '../motion/useCoveredTemplates';
import { useLoadMoreOnScroll } from '../motion/useLoadMoreOnScroll';
import { useTemplatePlayback } from '../motion/useTemplatePlayback';
import { trackV2ElementClicked, trackV2ElementViewed, trackV2SearchFinished } from '../motion/trackingV2';
import { useV2RouteContext } from '../router/V2RouteContext';
import { generateRandomUuid, sanitizeSnakeEnum, sanitizeV2EntityId } from '../../../tracking/v2/contract';
import type { V2FilterCategory, V2WorkType } from '../../../tracking/v2/enums';
import { useCloudFeatureEnabled } from '../utils/cloudFeatures';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import { loadDesignTemplateSummaries } from './composerCatalog';
import { buildCinemaCardsByCategory, buildImageCardsByCategory } from './ModeResourceShowcase';
import eclipsePoster from './art/home-hw-v097.webp';
import dragonPoster from './art/home-hw-v107.webp';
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
const HOME_CARD_SELECTOR = '[data-home-template-id], [data-template-id], [data-design-template]';
const TEMPLATE_SEARCH_DEBOUNCE_MS = 450;
const TEMPLATE_IMPRESSION_DWELL_MS = 1000;

function categoryToWorkType(category: Category): V2WorkType {
  switch (category) {
    case 'game':
      return 'game';
    case 'video':
    case 'motion':
      return 'motion';
    case 'mobile-app':
    case 'prototype':
      return 'prototype';
    case 'deck':
      return 'ppt';
    case 'image':
    case 'document':
    case 'webgl':
      return 'design';
  }
}

function filterToCategory(filter: Filter): V2FilterCategory {
  switch (filter) {
    case 'mobile-app':
      return 'mobile_app';
    default:
      return filter;
  }
}

function categoryToNavTarget(category: Category): 'studio' | 'template_detail' {
  return category === 'game' || category === 'image' || category === 'video' ? 'studio' : 'template_detail';
}

// A fixed two-row selection from Explore's “Play Hot Games, Remix in 1 Click” rail.
// The live gallery is paginated and its first page does not contain all of these picks.
const featuredGames = [
  'plants-vs-zombies', 'fire-water-duo', 'big-hero-squad', 'dream-kitchen-chef',
  'hoop-dunk-master', 'gold-miner', 'fruit-slash-frenzy', 'billiards-3d-pro',
].flatMap(id => {
  const game = bundledGames.find(item => item.id === id);
  return game ? [{ ...game, cover: 'cover.webp' }] : [];
});

type MediaTemplate = ReturnType<typeof buildImageCardsByCategory>[number] & {
  community?: { hubId: ModelHubId; aspectRatio: number; video?: string; durationSec?: number };
};

// Alternate community collections so the four-, six- and eight-card layouts show both equally.
const featuredImages = [
  { id: 'gi-11' }, { id: 'nb3-059', posterPosition: '50% 12%' },
  { id: 'gi-16' }, { id: 'nb3-044', posterPosition: '50% 75%' },
  { id: 'gi-28' }, { id: 'nb3-211' },
  { id: 'gi-12', posterPosition: '50% 24%' }, { id: 'nb3-018' },
];

function imageRecommendations(isZh: boolean): MediaTemplate[] {
  const gpt = buildGptImageShowcaseCases(mediaEditorDestination('text-to-image'));
  return featuredImages.flatMap(({ id, posterPosition }): MediaTemplate[] => {
    const item = gpt.find(example => example.id === id)
      ?? nanoCatalog.aestheticTemplates.find(example => example.id === id);
    if (!item) return [];
    const hubId = 'imageUrl' in item ? 'nano-banana-3' : 'gpt-image-2-6';
    return [{
      id, posterPosition,
      title: 'title' in item ? item.title : isZh ? item.titleZh : item.titleEn,
      poster: 'poster' in item ? item.poster : item.imageUrl,
      prompt: item.prompt,
      subtitle: [MODEL_HUB_LATEST_MODELS[hubId]],
      community: { hubId, aspectRatio: item.aspectRatio },
    }];
  });
}

// Match each card to the opening frame of its 4:3 preview. Remix uses the original media.
const featuredPosters = new Map([['hw-v107', dragonPoster], ['hw-v097', eclipsePoster]]);

// Keep each poster with its original preview and remix prompt. The first four
// or six picks also form the two-row gallery at narrower container widths.
const featuredVideoIds = [
  'hw-v107',
  'sd-lilac-ethereal-fantasy-couture-portrait',
  'hf-alien-ice-moon-astronaut-giant-eye-below',
  'sd-crimson-shades-editorial-fashion-film',
  'hw-v097',
  'hf-night-market-courier-animal-mask-thieves',
  'cc-waves-crashing-freezing-into-snow',
  'sd-4k-pixar-grade-fuzzy-monster-adventure',
];

// Silent, fast-start copies cropped to the cards' 4:3 viewport. Keep full-size clips for remix.
declare const __STUDIO_PREVIEW_URLS__: Record<string, string>;
const featuredVideoPreviews = new Map(featuredVideoIds.map(id => {
  const file = `home-${id}.mp4`;
  return [id, import.meta.env.DEV ? `/preview-media/${file}` : __STUDIO_PREVIEW_URLS__[file]];
}));

function videoRecommendations(videos: MediaTemplate[]) {
  const picks = featuredVideoIds.flatMap<MediaTemplate>(id => {
    const entry = HAPPYWAN_TEMPLATE_ENTRIES.find(item => item.id === id);
    if (!entry) return videos.find(item => item.cinemaTemplate?.id === id) ?? [];
    return {
      id, title: entry.title, poster: entry.poster, prompt: entry.prompt,
      subtitle: [MODEL_HUB_LATEST_MODELS.happywan],
      community: {
        hubId: 'happywan', aspectRatio: entry.aspectRatio,
        video: entry.videoHd ?? entry.video, durationSec: entry.durationSec,
      },
    };
  });
  // Backfill missing picks in catalog order.
  if (picks.length === featuredVideoIds.length) return picks;
  return [...picks, ...videos.filter(item => !picks.includes(item))].slice(0, featuredVideoIds.length);
}

type GalleryProps = {
  active: boolean;
  onOpenGame: (id: string) => void;
  onOpenProject: (id: string) => void;
  onNavigate: (target: StudioDestination, draft: AssetDraft) => void;
};

function PromptCard({ item, kind, onNavigate, onSelect }: {
  item: MediaTemplate; kind: 'image' | 'video'; onNavigate: GalleryProps['onNavigate']; onSelect?: () => void;
}) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const title = t(item.title);
  const remix = t('Remix');
  // Curated templates list the model first, or the scene for model-independent prompts.
  const badge = item.subtitle[0];
  const cinema = item.cinemaTemplate;
  const community = item.community;
  const video = cinema?.video ?? community?.video;
  const poster = featuredPosters.get(item.id) ?? item.poster;
  const preview = featuredVideoPreviews.get(cinema?.id ?? item.id);
  const applyPrompt = () => {
    onSelect?.();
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
      guideExample: { title, prompt, poster: item.referenceImage?.url ?? item.poster, posterAspect: community?.aspectRatio, clip: video },
    });
  };
  return (
    <Button
      variant="plain" type="button" className="om-home-template-card om-hub-showcase-card"
      data-home-template-id={item.id}
      aria-label={`${remix} · ${title}`}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setPlaying(true); }}
      onPointerLeave={() => setPlaying(false)}
      onFocus={() => setPlaying(true)} onBlur={() => setPlaying(false)}
      onClick={applyPrompt}
    >
      <span className="om-hub-showcase-media" aria-hidden="true">
        {poster && !failed ? (
          <img src={poster} alt="" loading="lazy" decoding="async" style={{ objectPosition: item.posterPosition }} onError={() => setFailed(true)} />
        ) : <CoverPlaceholder fill />}
        {playing && video && (
          <AssetHoverVideo
            className="om-hub-showcase-video"
            src={preview ?? video}
            fallback={preview && <AssetHoverVideo className="om-hub-showcase-video" src={video} />}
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

function MotionCards({ active, items, onSelectTemplate }: {
  active: boolean;
  items: GalleryTemplate[];
  onSelectTemplate?: (template: GalleryTemplate, position: number) => void;
}) {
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
          onSelectTemplate?.(template, index + 1);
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

function useTemplateGroups({ active, onOpenGame, onOpenProject, onNavigate }: GalleryProps,
  enabled: boolean, filter: Filter, query: string, limit: number,
  onTrackTemplateClick: (category: Category, templateId: string, position: number) => void) {
  const { t, locale } = useI18n();
  const cloud = useCloudDisklessMode();
  const gamesEnabled = useCloudFeatureEnabled('gameStudio');
  const designEnabled = useCloudFeatureEnabled('designStudio');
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

  const media = useMemo(() => {
    const video = buildCinemaCardsByCategory('all-media', locale === 'zh-CN', 'motion');
    return {
      image: [...imageRecommendations(locale === 'zh-CN'), ...buildImageCardsByCategory('all-image', locale === 'zh-CN')],
      video,
      featuredVideo: videoRecommendations(video),
    };
  }, [locale]);

  const available = categories.filter(({ id }) => id === 'game' ? gamesEnabled
    : id === 'motion' || id === 'image' || id === 'video' || designEnabled);
  const needle = query.toLocaleLowerCase();
  const matches = (...fields: (string | undefined)[]) => !needle || fields.some(field => field?.toLocaleLowerCase().includes(needle));
  const size = filter === 'recommended' ? 8 : limit;

  function group(id: Category): Group {
    if (id === 'game') {
      const list = !browseGames ? featuredGames : cloud ? games.page.games : [...communityGames, ...localGames].filter(game =>
        matches(localizedGameTitle(game, locale), game.external?.author, t(genreLabels[game.genre])));
      return {
        count: list.length, pending: games.pending,
        retry: games.error ? games.fetchPage : undefined,
        loadMore: cloud && games.page.nextOffset != null ? games.fetchPage : undefined,
        grid: <div className="om-home-template-grid">
          {list.slice(0, size).map((game, index) => (
            <HomeGameCard key={game.id} game={game} locale={locale} onOpen={() => {
              onTrackTemplateClick('game', game.id, index + 1);
              onOpenGame(game.id);
            }} />
          ))}
        </div>,
      };
    }
    if (id === 'image' || id === 'video') {
      const list = needle ? media[id].filter(item => matches(t(item.title), ...item.subtitle.map(label => t(label))))
        : id === 'video' && filter === 'recommended' ? media.featuredVideo : media[id];
      return {
        count: list.length,
        grid: <div className="om-home-template-grid">
          {list.slice(0, size).map((item, index) => (
            <PromptCard key={item.id} item={item} kind={id} onNavigate={onNavigate}
              onSelect={() => onTrackTemplateClick(id, item.id, index + 1)} />
          ))}
        </div>,
      };
    }
    if (id === 'motion') {
      const templates = motion.catalog ?? motion.firstPage?.items;
      const list = (templates ?? []).filter(item => matches(item.title, item.authorName, item.author, item.brand));
      return {
        count: list.length, pending: !templates && !motion.failed, retry: motion.failed ? motion.retry : undefined,
        grid: <MotionCards active={enabled} items={list.slice(0, size)}
          onSelectTemplate={(template, position) => onTrackTemplateClick('motion', template.id, position)} />,
      };
    }
    const list = (designs ?? []).filter(item =>
      (item.scenario === id || (id === 'prototype' && item.scenario === 'web-clone')) && matches(item.title, ...item.tags));
    return {
      count: list.length, pending: !designs && !designError,
      retry: designError ? () => setAttempt(n => n + 1) : undefined,
      grid: <div className="om-home-template-grid">
        <HomeDesignCards active={active} items={list.slice(0, size)} onOpenProject={onOpenProject}
          onPreview={(template, index) => onTrackTemplateClick(id, template.id, index + 1)} />
      </div>,
    };
  }
  return { available, group };
}

export function HomeTemplateGallery(props: GalleryProps) {
  const { active } = props;
  const { t } = useI18n();
  const routeCtx = useV2RouteContext({ page: 'home', scene: 'composer', studio: 'super_agent' });
  const studio = routeCtx.studio === 'none' ? 'super_agent' : routeCtx.studio;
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
  const selectedRef = useRef<Filter>('recommended');
  const trackTemplateClick = useCallback((category: Category, rawId: string, position: number) => {
    const templateId = sanitizeV2EntityId(rawId);
    const viewPrefix = selectedRef.current === 'recommended' ? 'recommended' : 'tab';
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'home_template_gallery',
        element: 'open_template',
        ...(templateId ? { template_id: templateId } : {}),
        position,
        option_value: sanitizeSnakeEnum(`${viewPrefix}_${category}`) ?? 'other',
        nav_target: categoryToNavTarget(category),
      },
      { studio, workType: categoryToWorkType(category) },
    );
  }, [routeCtx.page, routeCtx.scene, studio]);
  const trimmedSearch = search.trim();
  const { available, group } = useTemplateGroups(props, active && started, filter, trimmedSearch, limit, trackTemplateClick);
  const selected = available.some(item => item.id === filter) ? filter : 'recommended';
  selectedRef.current = selected;
  const recommended = selected === 'recommended';
  const title = (item: typeof categories[number]) => item.id === 'motion' ? item.label : t(item.label);
  const tabs = useRef<HTMLDivElement>(null);
  const searchStartedAtRef = useRef<number>(0);
  const lastReportedSearchRef = useRef<string>('');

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

  const anyGroupPending = groups.some(item => item.pending);
  const totalResultCount = groups.reduce((sum, item) => sum + item.count, 0);

  // Module-level exposure once the gallery enters the scroll viewport and stays visible for 1s.
  useEffect(() => {
    if (!section || !active || routeCtx.suppressed || typeof IntersectionObserver === 'undefined') return;
    const scrollRoot = section.closest<HTMLElement>('.om-sa-messages') ?? null;
    let inView = false;
    let reported = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      if (reported || !inView || document.hidden || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        if (reported || !inView || document.hidden) return;
        reported = true;
        trackV2ElementViewed(
          {
            page: routeCtx.page,
            ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
            area: 'home_template_gallery',
            element: 'gallery',
          },
          {
            viewKey: `home_template_gallery_module:${routeCtx.page}:${routeCtx.scene ?? 'none'}`,
            studio,
          },
        );
      }, TEMPLATE_IMPRESSION_DWELL_MS);
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          inView = true;
          schedule();
        } else {
          inView = false;
          clearTimer();
        }
      }
    }, { root: scrollRoot, threshold: 0.01 });
    observer.observe(section);
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimer();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [section, active, routeCtx.suppressed, routeCtx.page, routeCtx.scene, studio]);

  // Card-level visibility impressions: 50% visible in a foreground tab for 1s, deduplicated per visit & filter.
  useEffect(() => {
    if (!section || !active || routeCtx.suppressed || typeof IntersectionObserver === 'undefined') return;
    const scrollRoot = section.closest<HTMLElement>('.om-sa-messages') ?? null;
    const observed = new WeakSet<Element>();
    const inView = new Map<string, Element>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const done = new Set<string>();

    const cardKeyFor = (el: Element): { key: string; rawId: string; category: Category } | null => {
      const rawId = el.getAttribute('data-home-template-id')
        ?? el.getAttribute('data-template-id')
        ?? el.getAttribute('data-design-template');
      if (!rawId) return null;
      const rawCategory = el.closest('[data-category]')?.getAttribute('data-category') as Category | null;
      const category: Category = rawCategory ?? (selected === 'recommended' ? 'game' : selected);
      return { key: `${category}:${rawId}`, rawId, category };
    };

    const stopTimer = (key: string) => {
      const handle = timers.get(key);
      if (handle !== undefined) {
        clearTimeout(handle);
        timers.delete(key);
      }
    };

    const startTimer = (key: string, el: Element, rawId: string, category: Category) => {
      if (done.has(key) || !inView.has(key) || document.hidden || timers.has(key)) return;
      timers.set(key, setTimeout(() => {
        timers.delete(key);
        if (done.has(key) || !inView.has(key) || document.hidden || !el.isConnected) return;
        const grid = el.closest('.om-home-template-grid');
        const position = grid
          ? Array.from(grid.querySelectorAll(HOME_CARD_SELECTOR)).indexOf(el) + 1
          : 0;
        const templateId = sanitizeV2EntityId(rawId);
        done.add(key);
        trackV2ElementViewed(
          {
            page: routeCtx.page,
            ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
            area: 'home_template_gallery',
            element: 'card',
            ...(templateId ? { template_id: templateId } : {}),
            ...(position > 0 ? { position } : {}),
          },
          {
            viewKey: `home_tpl_card:${selected}:${category}:${templateId ?? rawId}`,
            studio,
            workType: categoryToWorkType(category),
          },
        );
      }, TEMPLATE_IMPRESSION_DWELL_MS));
    };

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const meta = cardKeyFor(entry.target);
        if (!meta) continue;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          inView.set(meta.key, entry.target);
          startTimer(meta.key, entry.target, meta.rawId, meta.category);
        } else {
          inView.delete(meta.key);
          stopTimer(meta.key);
        }
      }
    }, { root: scrollRoot, threshold: 0.5 });

    const observeCards = () => {
      section.querySelectorAll(HOME_CARD_SELECTOR).forEach(el => {
        if (observed.has(el)) return;
        observed.add(el);
        observer.observe(el);
      });
    };
    observeCards();

    const mutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => observeCards())
      : null;
    mutationObserver?.observe(section, { childList: true, subtree: true });

    const onVisibility = () => {
      for (const [key, el] of inView) {
        if (document.hidden) {
          stopTimer(key);
        } else {
          const meta = cardKeyFor(el);
          if (meta) startTimer(key, el, meta.rawId, meta.category);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      for (const key of [...timers.keys()]) stopTimer(key);
      observer.disconnect();
      mutationObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [section, active, routeCtx.suppressed, routeCtx.page, routeCtx.scene, studio, selected]);

  // Debounced template search tracking once async category groups finish loading.
  useEffect(() => {
    if (!trimmedSearch) {
      lastReportedSearchRef.current = '';
      return;
    }
    if (!active || routeCtx.suppressed || anyGroupPending) return;
    const signature = `${selected}|${trimmedSearch}|${totalResultCount}`;
    if (lastReportedSearchRef.current === signature) return;
    const timer = setTimeout(() => {
      lastReportedSearchRef.current = signature;
      const startedAt = searchStartedAtRef.current || Date.now();
      trackV2SearchFinished(
        {
          search_id: generateRandomUuid(),
          search_scope: 'template',
          query_text: trimmedSearch,
          result_count: totalResultCount,
          filter_category: filterToCategory(selected),
          duration_ms: Math.max(0, Date.now() - startedAt),
        },
        {
          studio,
          workType: selected === 'recommended' ? 'none' : categoryToWorkType(selected),
        },
      );
    }, TEMPLATE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, routeCtx.suppressed, trimmedSearch, selected, anyGroupPending, totalResultCount, studio]);

  const current = recommended ? undefined : groups[0];
  const hasMore = current && !current.pending && !current.retry && (limit < current.count || Boolean(current.loadMore));
  const loadNext = () => {
    if (!current || !hasMore) return;
    if (limit >= current.count) void current.loadMore?.();
    setLimit(n => n + batch);
  };
  const handleManualLoadMore = () => {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'home_template_gallery',
        element: 'load_more',
        option_value: filterToCategory(selected),
      },
      { studio, workType: selected === 'recommended' ? 'none' : categoryToWorkType(selected) },
    );
    loadNext();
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
        trackV2ElementClicked(
          {
            page: routeCtx.page,
            ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
            area: 'home_template_gallery',
            element: 'category_select',
            option_value: filterToCategory(nextFilter),
          },
          { studio, workType: nextFilter === 'recommended' ? 'none' : categoryToWorkType(nextFilter) },
        );
        choose(nextFilter);
      }}>
        <div className="om-home-template-toolbar" data-stuck={!headingVisible || undefined}>
          <TabsList className="om-home-template-tabs" aria-labelledby={titleId} activateOnFocus>
            <Tab value="recommended" data-tab-id="recommended">{t('Recommended')}</Tab>
            {available.filter(item => !extra.has(item.id) || item.id === selected).map(item => (
              <Tab key={item.id} value={item.id} data-tab-id={item.id}>{title(item)}</Tab>
            ))}
          </TabsList>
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
                        page: routeCtx.page,
                        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
                        area: 'home_template_gallery',
                        element: 'view_all',
                        option_value: filterToCategory(id),
                      },
                      { studio, workType: categoryToWorkType(id) },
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
                <Button variant="plain" type="button" className="om-home-template-more" onClick={handleManualLoadMore}>{t('Load more')}</Button>
              </div>}
            </section>
          ))}
          {!groups.length && <p className="om-muted">{t('No matching templates. Try another name or category.')}</p>}
        </TabPanel>
      </Tabs>
    </section>
  );
}
