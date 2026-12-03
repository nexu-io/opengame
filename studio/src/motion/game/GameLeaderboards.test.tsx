// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import rawExternalFeed from '../../../../shared/external-playable-games.json';
import type { GameCard } from '../../../../shared/game-contract';
import { validProperties } from '../../../../tracking/core';
import { studioEvents } from '../../../../tracking/events';
import { loadReportingTransport } from '../reporting';
import { trackMotion } from '../tracking';
import {
  getExternalPlayableGamesSnapshot,
  parseExternalPlayableCatalog,
  resetExternalCoverOriginHealthForTest,
  seedExternalPlayableCatalogForTest,
} from './externalPlayableGames';
import { bundledGames, communityGames, isMarketGame } from './gameCatalog';
import { GameLeaderboards, type OpportunitySelection } from './GameLeaderboards';
import { bundledMarketTrendsSnapshot } from './gameMarketTrends';

vi.mock('../tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('../../i18n/I18n', () => ({
  useI18n: () => ({
    t: (text: string, values?: Record<string, string | number>) =>
      values
        ? text.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match))
        : text,
    locale: 'en',
  }),
}));

const parsedExternalFeed = parseExternalPlayableCatalog(rawExternalFeed)!;
const observed = new Map<Element, (ratio: number) => void>();
let hidden = false;
const packets = () => vi.mocked(trackMotion).mock.calls.map(([event, properties]) => ({ event, properties: properties as Record<string, unknown> }));
const boardViews = () => packets().filter(row => row.event === 'surface_view' && row.properties.element === 'leaderboard');
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const header = (id: string) => document.querySelector(`[data-leaderboard-id="${id}"]`)!;
const intersect = (id: string, ratio: number) => act(() => { observed.get(header(id))!(ratio); });
const boardTab = (id: string) => document.querySelector<HTMLButtonElement>(`.om-game-boards-chips [role="tab"][data-board-tab="${id}"]`)!;
const selectBoardTab = async (id: string) => {
  await act(async () => boardTab(id).click());
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const openedGames: GameCard[] = [];
const openedOrigins: Array<{ id: string; data: string } | undefined> = [];
const remixedGames: GameCard[] = [];
const createdOpportunities: OpportunitySelection[] = [];

beforeEach(async () => {
  resetExternalCoverOriginHealthForTest();
  seedExternalPlayableCatalogForTest(parsedExternalFeed);
  observed.clear();
  hidden = false;
  openedGames.length = 0;
  openedOrigins.length = 0;
  remixedGames.length = 0;
  createdOpportunities.length = 0;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) { observed.set(target, ratio => this.callback([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }])); }
    disconnect() {}
  });
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.useFakeTimers();
  await loadReportingTransport();
  vi.mocked(trackMotion).mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const games = [...communityGames, ...bundledGames].filter(isMarketGame);
  const externalGames = getExternalPlayableGamesSnapshot();
  await act(async () => root.render(
    <GameLeaderboards
      games={games}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={(game, origin) => { openedGames.push(game); openedOrigins.push(origin); }}
      onRemix={game => remixedGames.push(game)}
      onCreateFromTrend={opp => createdOpportunities.push(opp)}
      defaultRegion="global"
    />,
  ));
});

afterEach(async () => {
  await act(async () => root.render(null));
  container.remove();
  seedExternalPlayableCatalogForTest(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('reports the tab view once, renders a single focused board in a 2-column Top 10 layout, and orders tabs by region', async () => {
  expect(packets().filter(row => row.properties.element === 'library')).toHaveLength(1);
  expect(document.querySelector('.om-game-portals')).toBeNull();
  expect([...document.querySelectorAll('.om-game-boards-chips [role="tab"]')].map(node => node.getAttribute('data-board-tab')))
    .toEqual(['market_trends', 'opportunities', 'h5_playable', 'social', 'new', 'monetize']);
  // Only the active board renders inside the tabpanel, splitting Top 10 into 2 columns (5 per column).
  expect([...document.querySelectorAll('[data-leaderboard-id]')].map(node => node.getAttribute('data-leaderboard-id')))
    .toEqual(['market_trends']);
  const list = document.querySelector<HTMLOListElement>('[data-board="market_trends"] .om-game-board-list')!;
  expect(list.getAttribute('data-columns')).toBe('2');
  expect(list.style.getPropertyValue('--om-board-rows')).toBe('5');

  const games = [...communityGames, ...bundledGames].filter(isMarketGame);
  const externalGames = getExternalPlayableGamesSnapshot();
  await act(async () => root.render(
    <GameLeaderboards
      games={games}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={(game, origin) => { openedGames.push(game); openedOrigins.push(origin); }}
      onRemix={game => remixedGames.push(game)}
      onCreateFromTrend={opp => createdOpportunities.push(opp)}
      defaultRegion="cn"
    />,
  ));
  expect([...document.querySelectorAll('.om-game-boards-chips [role="tab"]')].map(node => node.getAttribute('data-board-tab')))
    .toEqual(['market_trends', 'monetize', 'opportunities', 'h5_playable', 'social', 'new']);
});

it('supports keyboard ArrowRight, ArrowLeft, End, and Home tab navigation', async () => {
  const firstTab = boardTab('market_trends');
  expect(firstTab.getAttribute('aria-selected')).toBe('true');

  await act(async () => {
    firstTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(boardTab('opportunities').getAttribute('aria-selected')).toBe('true');
  expect(document.querySelector('[data-board="opportunities"]')).not.toBeNull();

  await act(async () => {
    boardTab('opportunities').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(boardTab('monetize').getAttribute('aria-selected')).toBe('true');
  expect(document.querySelector('[data-board="monetize"]')).not.toBeNull();

  await act(async () => {
    boardTab('monetize').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  });
  expect(boardTab('market_trends').getAttribute('aria-selected')).toBe('true');

  await act(async () => {
    boardTab('market_trends').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(boardTab('monetize').getAttribute('aria-selected')).toBe('true');
});

it('counts a board only after its header stays at least half visible for one second', async () => {
  await selectBoardTab('social');
  intersect('social', 0.49); advance(1500);
  expect(boardViews()).toHaveLength(0);
  intersect('social', 0.5); advance(999);
  expect(boardViews()).toHaveLength(0);
  advance(1);
  expect(boardViews()).toEqual([{ event: 'surface_view', properties: expect.objectContaining({ area: 'game_leaderboard', leaderboard_id: 'social', leaderboard_data: 'live' }) }]);
  intersect('social', 0); intersect('social', 1); advance(2000);
  expect(boardViews()).toHaveLength(1);
});

it('does not count a board while the page is hidden', async () => {
  await selectBoardTab('h5_playable');
  hidden = true;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  intersect('h5_playable', 1); advance(1500);
  expect(boardViews()).toHaveLength(0);
  hidden = false;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  advance(1000);
  expect(boardViews()).toEqual([{ event: 'surface_view', properties: expect.objectContaining({ leaderboard_id: 'h5_playable', leaderboard_data: 'live' }) }]);
});

it('opens verified single external H5 games directly in frame and never exposes Remix on any H5 row', async () => {
  await selectBoardTab('h5_playable');
  vi.mocked(trackMotion).mockClear();

  const h5Actions = [...document.querySelectorAll<HTMLButtonElement>('[data-board="h5_playable"] .om-game-board-action')];
  expect(h5Actions.length).toBeGreaterThanOrEqual(5);
  for (const btn of h5Actions) {
    expect(btn.getAttribute('data-action')).toBe('play');
    expect(btn.textContent).toBe('Play');
    expect(btn.querySelector('svg')).toBeNull();
  }
  expect(document.querySelector('[data-board="h5_playable"] .om-game-board-action[data-action="remix"]')).toBeNull();

  const playgamaRow = document.querySelector('[data-board="h5_playable"] .om-game-board-row[data-provider="playgama"]')!;
  expect(playgamaRow).toBeTruthy();
  const actionBtn = playgamaRow.querySelector<HTMLButtonElement>('.om-game-board-action')!;
  await act(async () => actionBtn.click());
  expect(openedGames).toHaveLength(1);
  expect(openedGames[0].external?.embeddable).toBe(true);
  expect(remixedGames).toHaveLength(0);
  const clicks = packets().filter(row => row.event === 'ui_click');
  expect(clicks).toEqual([
    { event: 'ui_click', properties: expect.objectContaining({ area: 'game_leaderboard', element: 'open_game', leaderboard_id: 'h5_playable' }) },
  ]);
  for (const row of packets()) expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
});

it('shows the same OpenDesign mark when external covers fail', async () => {
  await selectBoardTab('h5_playable');
  const rows = [...document.querySelectorAll('[data-board="h5_playable"] .om-game-board-row')];
  const covers = ['High School Popular Girls', 'Mahjong Classic'].map(title => {
    const row = rows.find(candidate => candidate.querySelector('strong')?.textContent === title)!;
    return row.querySelector('.om-game-board-thumb')!;
  });
  const images = covers.map(cover => cover.querySelector('img')!);
  expect(images[0].src).not.toBe(images[1].src);
  await act(async () => images.forEach(image => image.dispatchEvent(new Event('error'))));
  const proxyImages = covers.map(cover => cover.querySelector('img')!);
  expect(proxyImages.every(img => img.getAttribute('src')?.startsWith('/motion-api/games/external-cover/'))).toBe(true);
  await act(async () => proxyImages.forEach(image => image.dispatchEvent(new Event('error'))));
  for (const cover of covers) {
    expect(cover.querySelector('.om-game-board-thumb-placeholder')).not.toBeNull();
    expect(cover.querySelector('img')).toBeNull();
  }
});

it('reports chip presses, game opens, inline Remix, and original opportunity creation within the tracking contract', async () => {
  const firstRemix = document.querySelectorAll<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-action')[0];
  await act(async () => firstRemix.click());
  expect(remixedGames).toHaveLength(1);
  expect(openedGames).toHaveLength(0);

  await selectBoardTab('social');
  const secondPlay = document.querySelectorAll<HTMLButtonElement>('[data-board="social"] .om-game-board-main')[1];
  await act(async () => secondPlay.click());
  expect(openedGames).toHaveLength(1);
  expect(openedOrigins[0]).toEqual({ id: 'social', data: 'live' });

  await selectBoardTab('opportunities');
  const firstOppCta = document.querySelectorAll<HTMLButtonElement>('[data-board="opportunities"] .om-game-board-action')[0];
  await act(async () => firstOppCta.click());
  expect(createdOpportunities).toHaveLength(1);
  expect(createdOpportunities[0].mechanicId).toBe('stone-gacha');
  expect(createdOpportunities[0].prompt).toContain('original');

  const clicks = packets().filter(row => row.event === 'ui_click');
  expect(clicks).toEqual([
    { event: 'ui_click', properties: expect.objectContaining({ element: 'remix_game', leaderboard_id: 'market_trends', position: 1 }) },
    { event: 'ui_click', properties: expect.objectContaining({ element: 'collection_tab', leaderboard_id: 'social' }) },
    { event: 'ui_click', properties: expect.objectContaining({ element: 'open_game', leaderboard_id: 'social', position: 2 }) },
    { event: 'ui_click', properties: expect.objectContaining({ element: 'collection_tab', leaderboard_id: 'opportunities' }) },
    { event: 'ui_click', properties: expect.objectContaining({ element: 'try_prompt', leaderboard_id: 'opportunities', position: 1, filter_value: 'stone-gacha' }) },
  ]);
  for (const row of packets()) expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
});

it('prevents duplicate Remix triggers on rapid double clicks and avoids dead opportunity CTAs when onCreateFromTrend is omitted', async () => {
  const firstRemix = document.querySelectorAll<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-action')[0];
  await act(async () => {
    firstRemix.click();
    firstRemix.click();
  });
  expect(remixedGames).toHaveLength(1);
  expect(packets().filter(row => row.event === 'ui_click' && row.properties.element === 'remix_game')).toHaveLength(1);

  const games = [...communityGames, ...bundledGames].filter(isMarketGame);
  const externalGames = getExternalPlayableGamesSnapshot();
  vi.mocked(trackMotion).mockClear();
  await act(async () => root.render(
    <GameLeaderboards games={games} externalGames={externalGames} getTitle={game => game.title} onOpen={game => openedGames.push(game)} defaultRegion="global" />,
  ));
  await selectBoardTab('opportunities');
  vi.mocked(trackMotion).mockClear();
  expect(document.querySelector('[data-opportunity="stone-gacha"]')).toBeNull();
  const oppAction = document.querySelector<HTMLButtonElement>('[data-board="opportunities"] .om-game-board-action')!;
  expect(oppAction.textContent).toBe('Play');
  await act(async () => oppAction.click());
  expect(openedGames).toHaveLength(1);
  expect(packets().filter(row => row.event === 'ui_click')).toEqual([
    { event: 'ui_click', properties: expect.objectContaining({ element: 'open_game', leaderboard_id: 'opportunities', position: 1 }) },
  ]);
  for (const row of packets()) expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
});

it('shows one pointing-hand cue only on a fully visible top-three action and dismisses automatically', () => {
  expect(document.querySelector('.om-game-board-guide-hand')).toBeNull();
  const actions = [...document.querySelectorAll('[data-board="market_trends"] .om-game-board-row[data-top] .om-game-board-action')];
  expect(actions).toHaveLength(3);
  act(() => { observed.get(actions[1])!(0.35); });
  expect(document.querySelector('.om-game-board-guide-hand')).toBeNull();
  act(() => { observed.get(actions[0])!(1); });
  const hands = document.querySelectorAll('.om-game-board-guide-hand');
  expect(hands).toHaveLength(1);
  expect(hands[0].querySelector('img')?.getAttribute('src')).toBeTruthy();
  expect(hands[0].previousElementSibling).toBe(actions[0]);
  const guidedRow = hands[0].closest('.om-game-board-row')!;
  expect(guidedRow.getAttribute('data-top')).toBe('true');
  advance(5000);
  expect(document.querySelector('.om-game-board-guide-hand')).toBeNull();
});

it('loads external H5 covers directly with no-referrer, then uses the proxy and OpenDesign placeholder', async () => {
  // Non-leaderboard surfaces read card.cover and stay on the resilient same-origin proxy URL.
  const externalCards = getExternalPlayableGamesSnapshot();
  expect(externalCards.length).toBeGreaterThanOrEqual(5);
  for (const card of externalCards) {
    expect(card.cover).toMatch(/^\/motion-api\/games\/external-cover\/ext-/);
  }
  await selectBoardTab('h5_playable');
  const imgs = [...document.querySelectorAll<HTMLImageElement>('[data-board="h5_playable"] .om-game-board-thumb img')];
  expect(imgs.length).toBeGreaterThanOrEqual(5);
  for (const img of imgs) {
    expect(img.getAttribute('src')).toMatch(/^https:\/\/static\.playgama\.com\//);
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.getAttribute('width')).toBe('56');
    expect(img.getAttribute('height')).toBe('56');
    expect(img.getAttribute('loading')).toBe('eager');
  }

  // Three distinct direct failures trip the direct circuit breaker so all rows on that CDN move to the cover proxy immediately.
  act(() => {
    imgs[0].dispatchEvent(new Event('error'));
    imgs[1].dispatchEvent(new Event('error'));
    imgs[2].dispatchEvent(new Event('error'));
  });
  for (const img of imgs) {
    expect(img.getAttribute('src')).toMatch(/^\/motion-api\/games\/external-cover\/ext-/);
  }

  // Three distinct proxy failures open the proxy circuit and switch the board to OpenDesign placeholders.
  act(() => {
    imgs[0].dispatchEvent(new Event('error'));
    imgs[1].dispatchEvent(new Event('error'));
    imgs[2].dispatchEvent(new Event('error'));
  });
  expect(document.querySelectorAll('[data-board="h5_playable"] .om-game-board-thumb img')).toHaveLength(0);
  expect(document.querySelectorAll('[data-board="h5_playable"] .om-game-board-thumb-placeholder')).toHaveLength(imgs.length);
});

it('scopes the region selector and public-sample footnote to regional boards only', async () => {
  const trigger = document.querySelector<HTMLButtonElement>('.om-game-region-select')!;
  expect(trigger).toBeTruthy();
  expect(trigger.textContent?.trim()).toBe('All regions');
  expect(trigger.textContent).not.toMatch(/\(\d/);

  await act(async () => trigger.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map(option => option.textContent?.trim())).toEqual([
    'All regions',
    'China',
    'United States',
    'Japan & Korea',
    'Global H5',
  ]);
  for (const option of options) {
    expect(option.textContent).not.toMatch(/\(\d/);
  }

  const stage = document.querySelector('.om-game-boards-stage')!;
  expect(document.querySelectorAll('.om-game-board-formula')).toHaveLength(0);
  const globalFootnote = document.querySelector('.om-game-boards-footnote')!;
  expect(globalFootnote).toBeTruthy();
  expect(stage.nextElementSibling).toBe(globalFootnote);
  expect(globalFootnote.textContent).toBe('Based on public chart samples');

  // Switch to China via the dropdown and verify clean trigger copy and footnote.
  const chinaOption = options.find(option => option.textContent?.trim() === 'China')!;
  await act(async () => chinaOption.click());
  expect(trigger.textContent?.trim()).toBe('China');
  expect(trigger.textContent).not.toContain('(394)');
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');

  // Non-regional boards hide the region selector and public-sample footnote.
  await selectBoardTab('h5_playable');
  expect(document.querySelector('.om-game-region-select')).toBeNull();
  expect(document.querySelector('.om-game-boards-footnote')).toBeNull();

  // Blue-ocean opportunities is region-scoped and restores the selector and footnote.
  await selectBoardTab('opportunities');
  expect(document.querySelector('.om-game-region-select')?.textContent?.trim()).toBe('China');
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');

  const games = [...communityGames, ...bundledGames].filter(isMarketGame);
  const externalGames = getExternalPlayableGamesSnapshot();

  // Zero samples for the active region omits the footnote entirely.
  await act(async () => root.render(
    <GameLeaderboards
      key="zero-samples"
      games={games}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={(game, origin) => { openedGames.push(game); openedOrigins.push(origin); }}
      trendsSnapshot={{
        ...bundledMarketTrendsSnapshot,
        regionSamples: { ...bundledMarketTrendsSnapshot.regionSamples, cn: 0 },
      }}
      defaultRegion="cn"
    />,
  ));
  expect(document.querySelector('.om-game-boards-footnote')).toBeNull();
});
