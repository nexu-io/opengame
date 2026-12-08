// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { bundledGames } from '../motion/game/gameCatalog';
import { clearCommunityTabRequest, requestCommunityFeed } from '../motion/game/gameCommunityFeedData';
import { setCloudFeatureOverridesForTest } from '../utils/cloudFeatures';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { ModeResourceShowcase, SUPER_AGENT_MODES } from './ModeResourceShowcase';

it('retains loaded and failed game covers while appending a delayed hosted page', async () => {
  const games = bundledGames.slice(0, 3).map(game => ({ ...game, cover: `/covers/${game.id}.webp` }));
  const nextPage = Promise.withResolvers<Response>();
  const page = (offset: number) => Response.json({
    games: offset ? games.slice(2) : games.slice(0, 2), total: 3, counts: { all: 3, 'genre:puzzle': 2 },
    nextOffset: offset ? null : 2, publicationId: 'release-1',
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, location.origin);
    if (url.pathname !== '/cloud-api/games') return Response.json({ items: [] });
    return url.searchParams.get('offset') === '2' ? nextPage.promise : page(0);
  }));
  vi.useFakeTimers();
  setCachedCloudDisklessMode(true);
  const host = document.createElement('div');
  host.className = 'om-sa-messages';
  document.body.append(host);
  const root = createRoot(host);
  const onPlayGame = vi.fn();
  const cardFor = (id: string) => host.querySelector<HTMLElement>(`[data-game-preview-id="${id}"]`)!;
  const coverFor = (card: HTMLElement) => card.querySelector<HTMLButtonElement>('.om-sa-game-tile-cover')!;
  try {
    await act(async () => root.render(
      <I18nProvider initialLocale="fr">
        <ModeResourceShowcase mode={SUPER_AGENT_MODES.find(mode => mode.id === 'game')!}
          attachments={[]} composer={null} onToggleAttachment={vi.fn()} onApplyTemplate={vi.fn()}
          onPickPrompt={vi.fn()} onOpenAllResources={vi.fn()} onClose={vi.fn()} onPlayGame={onPlayGame} />
      </I18nProvider>,
    ));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    const first = cardFor(games[0].id);
    const second = cardFor(games[1].id);
    expect(coverFor(first).querySelector('.om-gallery-poster-skeleton')).toBeTruthy();
    expect(coverFor(first).querySelector('img')?.getAttribute('loading')).toBe('lazy');
    await act(async () => {
      coverFor(first).querySelector('img')!.dispatchEvent(new Event('load'));
      coverFor(second).querySelector('img')!.dispatchEvent(new Event('error'));
      host.querySelector<HTMLButtonElement>('.om-sa-load-more-btn')!.click();
    });
    expect(coverFor(first).querySelector('.om-gallery-poster-skeleton')).toBeNull();
    expect(coverFor(first).querySelector('img')?.getAttribute('src')).toBe(games[0].cover);
    expect(coverFor(second).querySelector('.om-sa-game-tile-placeholder')?.textContent).toContain(second.querySelector('strong')?.textContent);
    expect(coverFor(second).querySelector('img, .om-gallery-poster-skeleton')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.om-sa-load-more-btn')?.disabled).toBe(true);
    await act(async () => nextPage.resolve(page(2)));
    expect(cardFor(games[0].id)).toBe(first);
    expect(cardFor(games[1].id)).toBe(second);
    expect(coverFor(cardFor(games[2].id)).querySelector('.om-gallery-poster-skeleton')).toBeTruthy();
    await act(async () => coverFor(second).click());
    expect(onPlayGame).toHaveBeenCalledWith(expect.objectContaining({ id: games[1].id }));
    const puzzle = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Réflexion2');
    expect(puzzle).toBeTruthy();
    await act(async () => puzzle!.click());
    await act(async () => vi.advanceTimersByTimeAsync(1));
    const requests = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), location.origin));
    expect(requests.some(url => url.searchParams.get('category') === 'genre:puzzle'
      && url.searchParams.get('locale') === 'fr' && url.searchParams.get('offset') === '0')).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setCachedCloudDisklessMode(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  { browseGameNews: true, gameStudio: true, expectedTab: 'Community' },
  { browseGameNews: false, gameStudio: true, expectedTab: 'Community' },
  { browseGameNews: true, gameStudio: false, expectedTab: 'Templates' },
])('opens $expectedTab and scrolls to the requested game news', async ({ browseGameNews, gameStudio, expectedTab }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [], games: [] })));
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  setCloudFeatureOverridesForTest({ gameStudio });
  if (!browseGameNews) requestCommunityFeed();
  try {
    await act(async () => root.render(
      <I18nProvider initialLocale="en">
        <ModeResourceShowcase mode={SUPER_AGENT_MODES.find(mode => mode.id === 'game')!}
          browseGameNews={browseGameNews} attachments={[]} composer={null} onToggleAttachment={vi.fn()}
          onApplyTemplate={vi.fn()} onPickPrompt={vi.fn()} onOpenAllResources={vi.fn()} onClose={vi.fn()} />
      </I18nProvider>,
    ));
    expect(host.querySelector('.om-sa-game-showcase-tabs [aria-selected="true"]')?.textContent).toBe(expectedTab);
    expect(host.querySelector('[data-game-community]')).not.toBeNull();
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    clearCommunityTabRequest();
    setCloudFeatureOverridesForTest(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
