// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NearScreenIntersectionObserver } from '../hooks/intersectionObserverTestUtils';
import { I18nProvider } from '../i18n/I18n';
import { buildGptImageShowcaseCases } from '../motion/model-hubs/curatedCases';
import { HAPPYWAN_TEMPLATE_ENTRIES } from '../motion/model-hubs/happywanCases';
import nanoCatalog from '../motion/model-hubs/nano-banana-3/catalog.json';
import { mediaEditorDestination } from '../motion/studioDestinations';
import { buildBrowserTrackingRuntimeConfig } from '../../../shared/tracking-runtime-config';
import { configureTrackingV2, flushTrackingV2, resetTrackingV2ForTests } from '../motion/trackingV2';
import { HomeTemplateGallery } from './HomeTemplateGallery';

const catalog = Array.from({ length: 12 }, (_, i) => ({
  id: 'motion-' + i, title: 'Film ' + i, tags: [], description: '', previewUrl: '/film-' + i + '.mp4',
}));
const game = { id: 'race', title: 'Race', genre: 'racing', cover: '/race.webp' };
const media = { id: 'leaf', title: 'Leaf', poster: '/leaf.webp', prompt: 'A leaf in sunlight' };
const openLibrary = vi.fn();
const onOpenGame = vi.fn();
const onOpenProject = vi.fn();
const onNavigate = vi.fn();

vi.mock('../motion/WorkspaceChromeContext', () => ({ useWorkspaceChrome: () => ({ openLibrary }) }));
vi.mock('../motion/useCoveredTemplates', () => ({ useCoveredTemplates: () => ({ catalog, failed: false }) }));
vi.mock('../motion/game/useGameGallery', () => ({
  useGameGallery: (_enabled: boolean, _category: string, query: string) => ({ page: { games: query ? [] : [game] } }),
}));
vi.mock('../utils/cloudRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/cloudRuntime')>(), useCloudDisklessMode: () => true,
}));
vi.mock('../utils/cloudFeatures', () => ({ useCloudFeatureEnabled: () => true }));
vi.mock('../motion/useIntegrationInfo', () => ({ useIntegrationInfo: () => ({ info: null }) }));
vi.mock('../design/ScaledPreviewThumb', () => ({ ScaledPreviewThumb: () => null }));
vi.mock('./composerCatalog', () => ({
  loadDesignTemplateSummaries: async () => ['mobile-app', 'prototype', 'web-clone', 'deck', 'document', 'webgl']
    .map(scenario => ({ id: scenario, title: scenario, scenario, tags: [], previewUrl: 'about:blank' })),
}));
vi.mock('./ModeResourceShowcase', () => ({
  buildImageCardsByCategory: () => [{ ...media, subtitle: ['GPT Image 2.6', 'Image'], optionsPatch: { imageModelId: 'image-model' } }],
  buildCinemaCardsByCategory: () => [{
    ...media, subtitle: ['Seedance 2.5', '9:16'], optionsPatch: { videoModelId: 'video-model' },
    cinemaTemplate: { scene: 'text-to-video', duration: 8, aspect: '9:16' },
  }, {
    id: 'cinema-hf-3d-animated-kitten-water-drop-sneeze', title: 'Kitten', poster: '/kitten.webp', prompt: 'A kitten sneezes',
    subtitle: ['Seedance 2.5', '16:9'], optionsPatch: { videoModelId: 'video-model' },
    cinemaTemplate: { id: 'hf-3d-animated-kitten-water-drop-sneeze', scene: 'text-to-video', video: '/kitten.mp4', duration: 8, aspect: '16:9' },
  }],
}));

let host: HTMLDivElement;
let root: Root;
const group = (id: string) => host.querySelector<HTMLElement>(`[data-category="${id}"]`)!;
const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', NearScreenIntersectionObserver);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(
    <I18nProvider initialLocale="en">
      <HomeTemplateGallery active onOpenGame={onOpenGame} onOpenProject={onOpenProject} onNavigate={onNavigate} />
    </I18nProvider>,
  ));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test('rounded template tabs select one category and reveal its panel on arrow navigation', async () => {
  const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
  expect(list.dataset.variant).toBe('rounded');
  const selectedTab = () => list.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]');
  const recommended = selectedTab()[0]!;
  expect(recommended.dataset.tabId).toBe('recommended');
  await act(async () => {
    recommended.focus();
    recommended.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(selectedTab()).toHaveLength(1);
  const game = selectedTab()[0]!;
  expect(game.dataset.tabId).toBe('game');
  expect(host.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(game.id);
  expect(host.querySelectorAll('[data-category]')).toHaveLength(1);
  expect(group('game')).not.toBeNull();
});

test('More opens each group without a separate dropdown in the category row', async () => {
  expect(host.querySelector('.om-home-template-toolbar')?.textContent).not.toContain('More');
  for (const section of host.querySelectorAll('[data-category]')) {
    const action = section.querySelector('.om-home-template-group-heading button');
    expect(action?.textContent).toBe('More');
    expect(action?.querySelector('svg')).not.toBeNull();
  }
  for (const id of ['document', 'webgl']) {
    await click(`[data-category="${id}"] .om-home-template-group-heading button`);
    expect(host.querySelector('[aria-selected="true"]')?.getAttribute('data-tab-id')).toBe(id);
    await click('[data-tab-id="recommended"]');
    expect(host.querySelector(`[data-tab-id="${id}"]`)).toBeNull();
  }
});

test('Motion previews stop when a focused card leaves the message scroller', async () => {
  await click('[data-tab-id="game"]');
  host.classList.add('om-sa-messages');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const visibilityListeners: Array<(visible: boolean) => void> = [];
  const visibility = (visible: boolean) => {
    for (const notify of visibilityListeners) notify(visible);
  };
  let playbackRoot: IntersectionObserverInit['root'];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback, private options: IntersectionObserverInit) {}
    observe(target: Element) {
      if (target.getAttribute('data-template-id') !== 'motion-0') return;
      playbackRoot = this.options.root;
      visibilityListeners.push(visible => this.callback([{
        target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0,
      } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    unobserve() {}
    disconnect() {}
  });

  await click('[data-tab-id="motion"]');
  expect(playbackRoot).toBe(host);
  const card = group('motion').querySelector<HTMLElement>('[data-template-id="motion-0"]')!;
  await act(async () => {
    visibility(true);
    card.querySelector('button')!.focus();
  });
  expect(card.querySelector('video')?.getAttribute('src')).toBe('/film-0.mp4');
  await act(async () => visibility(false));
  expect(card.querySelector('video')?.hasAttribute('src')).toBe(false);
});

test('recommendations group previews in category order and More removes the two-row cap', async () => {
  expect([...host.querySelectorAll<HTMLElement>('[data-category]')].map(node => node.dataset.category))
    .toEqual(['game', 'image', 'video', 'motion', 'mobile-app', 'prototype', 'deck', 'document', 'webgl']);
  expect([...host.querySelectorAll<HTMLElement>('[role="tab"]')].map(node => node.dataset.tabId))
    .toEqual(['recommended', 'game', 'image', 'video', 'motion', 'mobile-app', 'prototype', 'deck']);
  expect(group('motion').querySelectorAll('article')).toHaveLength(8);
  expect(group('prototype').querySelectorAll('[data-design-template]')).toHaveLength(2);
  await click('[data-category="motion"] .om-home-template-group-heading button');
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('Motion');
  expect(host.querySelectorAll('[data-category]')).toHaveLength(1);
  expect(group('motion').querySelectorAll('article')).toHaveLength(12);
  await click('[data-tab-id="deck"]');
  expect(group('deck').querySelector('[data-design-template]')).not.toBeNull();
  expect(group('motion')).toBeNull();
  await click('[data-tab-id="recommended"]');
  expect(group('motion').querySelectorAll('article')).toHaveLength(8);
});

test.each([
  ['image', 'GPT Image 2.0', 'Luminous Translucent Koi Macro Art'],
  ['video', 'HappyWan', 'Frostfire Titan Dragon Ice-Dive Epic'],
])('%s templates show the model and remix action without a media type icon in both views', async (kind, model, featured) => {
  const checkCard = (title: string, expectedModel = model) => {
    const card = group(kind).querySelector('button.om-hub-showcase-card')!;
    expect(card.getAttribute('aria-label')).toBe(`Remix · ${title}`);
    expect(card.querySelector('.om-hub-showcase-model-tag')?.textContent).toBe(expectedModel);
    expect(group(kind).querySelector('.om-hub-showcase-kind')).toBeNull();
    expect(card.querySelector('.om-hub-showcase-overlay strong')?.textContent).toBe(title);
    expect(card.querySelector('.om-hub-showcase-cta')?.textContent).toBe('Remix');
    expect(card.querySelector('.om-hub-showcase-cta svg')).toBeNull();
  };
  checkCard(featured);
  await click(`[data-tab-id="${kind}"]`);
  if (kind === 'video') checkCard('Leaf', 'Seedance 2.5');
  else checkCard(featured);
  await click(`[data-category="${kind}"] [aria-label="Remix · Leaf"] .om-hub-showcase-cta`);
  expect(onNavigate).toHaveBeenCalledTimes(1);
  expect(onNavigate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ modality: kind, prompt: media.prompt }));
});

test('image picks balance both community collections and remix the original template behind each cover', async () => {
  const cards = [...group('image').querySelectorAll<HTMLButtonElement>('.om-home-template-card')];
  const gpt = buildGptImageShowcaseCases(mediaEditorDestination('text-to-image'));
  expect(cards).toHaveLength(8);
  expect(new Set(cards.map(card => card.querySelector('img')?.src)).size).toBe(8);
  for (const [i, card] of cards.entries()) {
    const poster = card.querySelector('img')!.getAttribute('src');
    const isGpt = i % 2 === 0;
    const item = isGpt ? gpt.find(example => example.poster === poster)
      : nanoCatalog.aestheticTemplates.find(example => example.imageUrl === poster);
    expect(item).toBeDefined();
    expect(card.querySelector('.om-hub-showcase-model-tag')?.textContent).toBe(isGpt ? 'GPT Image 2.0' : 'Nano Banana 3');
    await act(async () => card.click());
    const hubId = isGpt ? 'gpt-image-2-6' : 'nano-banana-3';
    expect(onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceRail: true, landing: true, model: null, scene: expect.objectContaining({ id: 'text-to-image' }) }),
      expect.objectContaining({
        prompt: item!.prompt, preferredModel: `hub:${hubId}`,
        source: expect.objectContaining({ hubId, templateId: item!.id }),
        guideExample: expect.objectContaining({ poster, posterAspect: item!.aspectRatio }),
      }),
    );
  }
});

test('featured videos load a lightweight clip on demand and fall back to the original on error', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const card = group('video').querySelector<HTMLButtonElement>('.om-home-template-card')!;
  expect(card.querySelector('video')).toBeNull();
  await act(async () => card.focus());
  const preview = card.querySelector('video')!;
  expect(preview.getAttribute('src')).toBe('/preview-media/home-hw-v107.mp4');
  expect(preview.muted).toBe(true);
  await act(async () => { preview.dispatchEvent(new Event('error')); });
  expect(card.querySelector('video')?.getAttribute('src')).toBe(HAPPYWAN_TEMPLATE_ENTRIES.find(item => item.id === 'hw-v107')!.video);
  await act(async () => card.blur());
  expect(card.querySelector('video')).toBeNull();
  expect(onNavigate).not.toHaveBeenCalled();
});

test('HappyWan recommendations remix the original community clips and keep catalog order in the Video tab', async () => {
  const cards = group('video').querySelectorAll<HTMLButtonElement>('.om-home-template-card');
  for (const [index, id] of ['hw-v107', 'hw-v097'].entries()) {
    const entry = HAPPYWAN_TEMPLATE_ENTRIES.find(item => item.id === id)!;
    const card = cards[index]!;
    expect(card.querySelector('img')?.getAttribute('src')).toContain(`home-${id}.webp`);
    expect(card.querySelector('.om-hub-showcase-title')?.textContent).toBe(entry.title);
    await act(async () => card.click());
    expect(onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceRail: true, landing: true, model: null, scene: expect.objectContaining({ id: 'text-to-video' }) }),
      expect.objectContaining({
        modality: 'video', preferredModel: 'hub:happywan', prompt: entry.prompt,
        source: expect.objectContaining({ hubId: 'happywan', templateId: id }),
        shotPreferences: { aspect: index === 0 ? '9:16' : '16:9', duration: entry.durationSec },
        guideExample: expect.objectContaining({ poster: entry.poster, clip: entry.video, posterAspect: entry.aspectRatio }),
      }),
    );
  }
  await click('[data-category="video"] .om-home-template-group-heading button');
  expect([...group('video').querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/leaf.webp', '/kitten.webp']);
});

test('cards open the corresponding game, Motion preview, Design preview or populated media draft', async () => {
  await click('.om-home-game-card button');
  expect(onOpenGame).toHaveBeenCalledWith('plants-vs-zombies');
  await click('[data-template-id="motion-0"] button');
  expect(openLibrary).toHaveBeenCalledWith(expect.any(HTMLButtonElement), catalog[0]);
  for (const kind of ['image', 'video']) {
    await click(`[data-tab-id="${kind}"]`);
    await click(`[data-category="${kind}"] .om-home-template-card[aria-label="Remix · Leaf"]`);
    expect(onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceRail: true, landing: true, model: kind + '-model', scene: expect.objectContaining({ id: 'text-to-' + kind }) }),
      expect.objectContaining({ modality: kind, prompt: media.prompt }),
    );
  }
  expect(onNavigate).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
    shotPreferences: { aspect: '9:16', duration: 8 },
  }));
  await click('[data-tab-id="recommended"]');
  await click('[data-design-template="prototype"] button');
  expect(document.querySelector('.om-design-tpl-detail-popup')?.textContent).toContain('Remix');
  expect(onOpenProject).not.toHaveBeenCalled();
});

test('game recommendations use the eight spotlight covers while the Game tab browses the live catalog', async () => {
  const covers = [...group('game').querySelectorAll<HTMLImageElement>('.om-home-game-cover')];
  expect(covers.map(img => img.getAttribute('src'))).toEqual([
    'plants-vs-zombies', 'fire-water-duo', 'big-hero-squad', 'dream-kitchen-chef',
    'hoop-dunk-master', 'gold-miner', 'fruit-slash-frenzy', 'billiards-3d-pro',
  ].map(id => '/motion-api/games/' + id + '/play/cover.webp'));
  await click('[data-tab-id="game"]');
  expect(group('game').querySelectorAll('article')).toHaveLength(1);
  await click('.om-home-game-card button');
  expect(onOpenGame).toHaveBeenCalledWith('race');
});

test('search narrows recommendations and Escape restores the groups', async () => {
  const input = host.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Film 11');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelectorAll('[data-category]')).toHaveLength(1);
  expect(group('motion').querySelectorAll('article')).toHaveLength(1);
  expect(group('motion').textContent).toContain('Film 11');
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(group('motion').querySelectorAll('article')).toHaveLength(8);
  expect(group('deck')).not.toBeNull();
});

test('emits V2 module and card exposures, debounced template search, tab/More clicks, and unified open_template clicks', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => {
        this.callback(
          [{ isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      });
    }
    unobserve() {}
    disconnect() {}
  });
  resetTrackingV2ForTests();
  const captured: Array<{ event_name: string; studio: string; work_type: string; properties: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && init.body) {
      const parsed = JSON.parse(String(init.body)) as { events?: typeof captured };
      if (Array.isArray(parsed.events)) captured.push(...parsed.events);
    }
    return Response.json({ accepted: true });
  }));
  configureTrackingV2(buildBrowserTrackingRuntimeConfig({
    protocol: 'v2',
    posthogEnabled: true,
    allowlistEnabled: true,
    locked: false,
    reason: null,
    tracert: null,
    env: 'test',
    surface: 'cloud_web',
  }));

  // Mount fresh under fake timers with V2 tracking active so 1s dwell impressions fire cleanly.
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(
      <I18nProvider initialLocale="en">
        <HomeTemplateGallery active onOpenGame={onOpenGame} onOpenProject={onOpenProject} onNavigate={onNavigate} />
      </I18nProvider>,
    );
  });

  // Trigger 1s dwell timers for module + visible cards observed by NearScreenIntersectionObserver.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100);
  });

  // Click 1 card from each category family (game, image, video, motion, design).
  await click('.om-home-game-card button');
  await click('[data-category="image"] .om-home-template-card');
  await click('[data-category="video"] .om-home-template-card');
  await click('[data-template-id="motion-0"] button');
  await click('[data-design-template="prototype"] button');
  // Click More > on motion (must emit view_all and NOT double-emit category_select).
  await click('[data-category="motion"] .om-home-template-group-heading button');
  // Click Video tab (must emit category_select).
  await click('[data-tab-id="video"]');
  // Search and wait for debounce.
  const input = host.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Leaf');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(500);
  });

  await flushTrackingV2();
  vi.useRealTimers();

  const views = captured.filter(e => e.event_name === 'element_viewed');
  expect(views.some(e => e.properties.area === 'home_template_gallery' && e.properties.element === 'gallery')).toBe(true);
  expect(views.some(e =>
    e.properties.area === 'home_template_gallery'
    && e.properties.element === 'card'
    && e.properties.template_id === 'plants-vs-zombies'
    && e.work_type === 'game'
    && e.properties.position === 1,
  )).toBe(true);

  const clicks = captured.filter(e => e.event_name === 'element_clicked' && e.properties.area === 'home_template_gallery');
  expect(clicks).toEqual(expect.arrayContaining([
    expect.objectContaining({ work_type: 'game', properties: expect.objectContaining({ element: 'open_template', template_id: 'plants-vs-zombies', position: 1, option_value: 'recommended_game', nav_target: 'studio' }) }),
    expect.objectContaining({ work_type: 'design', properties: expect.objectContaining({ element: 'open_template', template_id: 'gi-11', position: 1, option_value: 'recommended_image', nav_target: 'studio' }) }),
    expect.objectContaining({ work_type: 'motion', properties: expect.objectContaining({ element: 'open_template', template_id: 'hw-v107', position: 1, option_value: 'recommended_video', nav_target: 'studio' }) }),
    expect.objectContaining({ work_type: 'motion', properties: expect.objectContaining({ element: 'open_template', template_id: 'motion-0', position: 1, option_value: 'recommended_motion', nav_target: 'template_detail' }) }),
    expect.objectContaining({ work_type: 'prototype', properties: expect.objectContaining({ element: 'open_template', template_id: 'prototype', position: 1, option_value: 'recommended_prototype', nav_target: 'template_detail' }) }),
    expect.objectContaining({ work_type: 'motion', properties: expect.objectContaining({ element: 'view_all', option_value: 'motion' }) }),
    expect.objectContaining({ work_type: 'motion', properties: expect.objectContaining({ element: 'category_select', option_value: 'video' }) }),
  ]));
  expect(clicks.filter(e => e.properties.element === 'category_select')).toHaveLength(1);

  const searches = captured.filter(e => e.event_name === 'search_finished');
  expect(searches).toHaveLength(1);
  expect(searches[0]).toMatchObject({
    studio: 'super_agent',
    work_type: 'motion',
    properties: {
      search_scope: 'template',
      query_text: 'Leaf',
      filter_category: 'video',
      result_count: 1,
    },
  });
  resetTrackingV2ForTests();
});
