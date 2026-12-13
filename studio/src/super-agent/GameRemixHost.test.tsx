// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../shared/game-contract';
import { I18nProvider } from '../i18n/I18n';
import { gameApi, resolveGameFrameUrl } from '../motion/game/gameCatalog';
import { defaultSelection, finishAgentEdit, getRemixState, remixTemplateFor, resetGameSkinsForTest, startAgentEdit } from '../motion/game/gameSkins';
import { setPrivateSwrIdentity } from '../motion/swrCache';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import * as heroDrawing from '../motion/game/heroDrawing';
import * as themeDrawing from '../motion/game/themeDrawing';
import { GameRemixFrame, GameRemixHost } from './GameRemixHost';

vi.mock('../motion/game/gameCatalog', async importOriginal => ({
  ...(await importOriginal<typeof import('../motion/game/gameCatalog')>()),
  resolveGameFrameUrl: vi.fn(async () => 'about:blank'),
}));
vi.mock('../motion/game/gameTracking', () => ({
  reportGameRemixShown: vi.fn(), reportGameRemixClick: vi.fn(), reportGameRemixResult: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card: GameCard = {
  id: 'owned-abc', title: 'My game', description: '', controls: '', source: 'mine', status: 'ready',
  genre: 'casual', style: null, setting: null, multiplayer: false, maxPlayers: 1, cover: null,
  playUrl: '/motion-api/games/owned-abc/play/index.html', plays: 0, likes: 0, dislikes: 0, favorite: false,
  reaction: 0, createdAt: '', updatedAt: '', remixOf: 'custom-template', remixOfPublicationId: 'published-version',
  shelfProjectId: 'shelf-abc', shelfRevision: 'creation',
  remix: {
    skins: [{ id: 'original', name: 'Classic', thumb: 'classic.png' }, { id: 'sea', name: 'Sea', thumb: 'sea.png' }],
    params: [{ id: 'time', label: 'Time', min: 10, max: 120, step: 10, default: 40 }],
    heroAsset: 'pilot',
  },
};
const savedGame = { ...card, shelfRevision: 'saved-1', remixState: { skinId: 'sea', params: { time: 80 }, hero: 'heroes/blue.png', heroAsset: 'pilot' } };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
function open(revision?: string, metadata: GameCard = card, reloadKey = 0, onNotify?: (message: string, tone?: 'info' | 'error') => void) {
  return act(async () => root.render(<I18nProvider initialLocale="en">
    <GameRemixHost
      artifact={{ kind: 'game-project', projectId: card.id, id: 'game:' + card.id, title: card.title, updatedAt: 0, createdAt: 0,
        url: card.playUrl + (revision ? '?revision=' + revision : '') }}
      gameMeta={metadata} isTrial={false} previewing canRemix={false} reloadKey={reloadKey} onNotify={onNotify}
    ><div data-testid="ordinary-preview" /></GameRemixHost>
  </I18nProvider>));
}

describe('editing an owned Shelf Remix', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ available: false })));
    localStorage.clear();
    sessionStorage.clear();
    setCachedCloudDisklessMode(true);
    setPrivateSwrIdentity({ userId: 'player', workspaceId: 'workspace' });
    setCloudAuthHint('authenticated');
    resetGameSkinsForTest();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setCloudAuthHint(null);
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
  });

  it('retries a pending public remix template grant after an account transition', async () => {
    const template = { ...card.remix!, id: 'custom-template', templatePublicationId: 'fixture-publication' };
    let retireFirst!: (reason: unknown) => void;
    const resolve = vi.mocked(resolveGameFrameUrl);
    resolve.mockClear();
    resolve.mockImplementationOnce(() => new Promise((_resolve, reject) => { retireFirst = reject; }));
    resolve.mockResolvedValueOnce('about:blank');
    await act(async () => root.render(<I18nProvider initialLocale="en">
      <GameRemixFrame gameId={template.id} title="Public template" template={template}
        selection={defaultSelection(template)} revision="fixture" reloadKey={0} />
    </I18nProvider>));
    expect(resolve).toHaveBeenCalledTimes(1);
    await act(async () => {
      setPrivateSwrIdentity({ userId: 'next-player', workspaceId: 'workspace' });
      retireFirst(new DOMException('Account changed', 'AbortError'));
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    const frame = container.querySelector('[data-testid="game-skin-frame"]');
    expect(frame).toBeTruthy();
    expect(container.textContent).not.toContain('Could not load this theme.');
    await act(async () => window.dispatchEvent(new Event('motion:account-changed')));
    expect(container.querySelector('[data-testid="game-skin-frame"]')).toBe(frame);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('plays the copy with its saved settings and shows no remix panel', async () => {
    const read = vi.spyOn(gameApi, 'remixState').mockResolvedValue(savedGame);
    const write = vi.spyOn(gameApi, 'saveRemixState');
    await open();
    expect(read).toHaveBeenCalledWith(card.id);
    // The panel belongs to the template trial: the copy plays full width with its look applied.
    expect(container.querySelector('[data-testid="game-remix-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="remix-stage-tag"]')).toBeNull();
    expect(container.querySelector('[data-testid="game-skin-frame"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="game-skin-frame"]')?.getAttribute('data-skin')).toBe('sea');
    expect(getRemixState().copies[card.id]).toMatchObject({ skinId: 'sea', params: { time: 80 }, hero: 'heroes/blue.png' });
    expect(resolveGameFrameUrl).toHaveBeenCalledWith(card.id, expect.stringContaining('omRemixHost=1'), expect.objectContaining({
      kind: 'project', revision: 'saved-1', templatePublicationId: undefined,
    }));
    expect(write).not.toHaveBeenCalled();
    const path = vi.mocked(resolveGameFrameUrl).mock.calls.at(-1)![1];
    expect(new URL(path, 'http://localhost').searchParams.get('skin')).toBe('sea');
    expect(new URL(path, 'http://localhost').searchParams.get('time')).toBe('80');
    await open('older-delivery');
    expect(container.querySelector('[data-testid="game-remix-panel"]')).toBeNull();
  });

  async function openTrial(onMakeMine: ReturnType<typeof vi.fn>) {
    // Use the built-in declaration as a public cloud template's remix metadata.
    const template: GameCard = { ...card, id: 'gold-miner', source: 'template',
      templatePublicationId: 'fixture-publication', remix: remixTemplateFor('gold-miner')! };
    await act(async () => root.render(<I18nProvider initialLocale="en">
      <GameRemixHost artifact={{ kind: 'game-project', id: 'game:gold-miner', projectId: 'gold-miner',
        title: 'Gold Miner', createdAt: 0, updatedAt: 0, url: '/motion-api/games/gold-miner/play/index.html' }}
        templateGame={template} isTrial previewing canRemix reloadKey={0} onMakeMine={onMakeMine}>
        <div data-testid="ordinary-preview" />
      </GameRemixHost>
    </I18nProvider>));
  }

  const click = (selector: string) => act(async () => {
    const button = document.querySelector<HTMLElement>(selector);
    expect(button).toBeTruthy();
    button!.click();
  });

  it('passes the currently selected trial theme and numbers to make-it-mine', async () => {
    const onMakeMine = vi.fn();
    await openTrial(onMakeMine);
    await click('[data-skin="sea"].om-remix-skin');
    const slider = container.querySelector('[data-param="time"] input[type="range"]')!;
    expect(slider).toBeTruthy();
    const previous = Number(slider.getAttribute('aria-valuenow'));
    await act(async () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const { selections } = getRemixState();
    expect(selections['gold-miner']).toMatchObject({ skinId: 'sea' });
    expect(selections['gold-miner'].params.time).toBe(previous + Number(slider.getAttribute('step')));
    await click('[data-testid="remix-make-mine"]');
    expect(onMakeMine).toHaveBeenCalledExactlyOnceWith({ skinId: 'sea', params: selections['gold-miner'].params }, undefined);
  });

  it.each([['theme', false], ['theme', true], ['hero', false], ['hero', true]] as const)(
    'passes trial %s AI firstPrompt to make-it-mine once (described=%s)', async (kind, described) => {
      const onMakeMine = vi.fn();
      await openTrial(onMakeMine);
      await click(`[data-testid="remix-${kind}-ai"]`);
      if (described) await click(`[data-testid="remix-${kind}-example"]`);
      const description = (document.querySelector(`[data-testid="remix-${kind}-prompt"]`) as HTMLTextAreaElement).value;
      await click(`[data-testid="remix-${kind}-generate"]`);
      expect(onMakeMine).toHaveBeenCalledExactlyOnceWith({ skinId: 'original' },
        `Draw a new ${kind} for this game with AI${described ? `: ${description}` : '.'}`);
    });

  it('starts a theme drawing from the template look but keeps the pick for a hero drawing', async () => {
    const onMakeMine = vi.fn();
    await openTrial(onMakeMine);
    await click('[data-skin="sea"].om-remix-skin');
    await click('[data-testid="remix-theme-ai"]');
    await click('[data-testid="remix-theme-generate"]');
    expect(onMakeMine).toHaveBeenLastCalledWith({ skinId: 'original' }, 'Draw a new theme for this game with AI.');
    await click('[data-testid="remix-hero-ai"]');
    await click('[data-testid="remix-hero-generate"]');
    expect(onMakeMine).toHaveBeenLastCalledWith({ skinId: 'sea' }, 'Draw a new hero for this game with AI.');
    expect(onMakeMine).toHaveBeenCalledTimes(2);
  });

  it.each(['theme', 'hero'] as const)('resumes a guest trial %s AI request once after sign-in with the same first prompt', async kind => {
    setPrivateSwrIdentity(null);
    setCloudAuthHint('guest');
    const onMakeMine = vi.fn();
    await openTrial(onMakeMine);
    await click(`[data-testid="remix-${kind}-ai"]`);
    await click(`[data-testid="remix-${kind}-example"]`);
    const description = (document.querySelector(`[data-testid="remix-${kind}-prompt"]`) as HTMLTextAreaElement).value;
    const prompt = `Draw a new ${kind} for this game with AI: ${description}`;
    await click(`[data-testid="remix-${kind}-generate"]`);
    expect(onMakeMine).not.toHaveBeenCalled();
    expect(getRemixState()).toMatchObject({ pendingMakeMine: 'gold-miner', pendingFirstPrompt: prompt, pendingDrawKind: kind });
    await act(async () => {
      setPrivateSwrIdentity({ userId: 'player', workspaceId: 'workspace' });
      setCloudAuthHint('authenticated');
      window.dispatchEvent(new Event('motion:account-changed'));
    });
    expect(onMakeMine).toHaveBeenCalledExactlyOnceWith({ skinId: 'original' }, prompt);
    expect(getRemixState()).toMatchObject({ pendingMakeMine: null, pendingFirstPrompt: null });
    await act(async () => window.dispatchEvent(new Event('motion:account-changed')));
    expect(onMakeMine).toHaveBeenCalledTimes(1);
  });

  it('draws a trial hero in the browser when cloud diskless mode is false', async () => {
    setCachedCloudDisklessMode(false);
    vi.spyOn(heroDrawing, 'heroDrawSetup').mockResolvedValue({ account: undefined,
      model: { id: 'fixture-model', provider: 'account', modelId: 'fixture', mode: 'text-to-image' } });
    const draw = vi.spyOn(heroDrawing, 'drawHero').mockResolvedValue({ hero: 'data:image/png;base64,HERO', model: 'fixture-model', jobId: 'job', durationMs: 1 });
    const onMakeMine = vi.fn();
    await openTrial(onMakeMine);
    await click('[data-testid="remix-hero-ai"]');
    await click('[data-testid="remix-hero-example"]');
    await click('[data-testid="remix-hero-generate"]');
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw.mock.calls[0][1]).toContain('A corgi driving a tiny excavator');
    expect(onMakeMine).not.toHaveBeenCalled();
    expect(getRemixState().selections['gold-miner'].hero).toBe('data:image/png;base64,HERO');
  });

  it('draws a trial theme in the browser when cloud diskless mode is false', async () => {
    setCachedCloudDisklessMode(false);
    vi.spyOn(heroDrawing, 'heroDrawSetup').mockResolvedValue({ account: undefined,
      model: { id: 'fixture-model', provider: 'account', modelId: 'fixture', mode: 'text-to-image' } });
    const draw = vi.spyOn(themeDrawing, 'drawTheme').mockResolvedValue({ assets: { bg: 'data:image/png;base64,SCENE' } });
    vi.spyOn(themeDrawing, 'composeThemeThumb').mockResolvedValue(null);
    const onMakeMine = vi.fn();
    await openTrial(onMakeMine);
    await click('[data-testid="remix-theme-ai"]');
    await click('[data-testid="remix-theme-example"]');
    await click('[data-testid="remix-theme-generate"]');
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw.mock.calls[0][2]).toBe('Cyberpunk night market');
    expect(onMakeMine).not.toHaveBeenCalled();
    const skinId = getRemixState().selections['gold-miner'].skinId;
    expect(getRemixState().aiThemes[skinId].assets).toEqual({ bg: 'data:image/png;base64,SCENE' });
  });

  it('drops a previous workspace response when the account changes while opening the editor', async () => {
    let finish!: (game: GameCard) => void;
    vi.spyOn(gameApi, 'remixState').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValue(new Error('Game not found'));
    await open();
    await act(async () => {
      setPrivateSwrIdentity({ userId: 'another-player', workspaceId: 'another-workspace' });
      window.dispatchEvent(new Event('motion:account-changed'));
      finish(savedGame);
    });
    expect(container.querySelector('[data-testid="game-remix-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="ordinary-preview"]')).not.toBeNull();
  });

  it('shows the drawing the Agent saved once its turn is over', async () => {
    const drawn = { ...savedGame, shelfRevision: 'drawn', remixState: { ...savedGame.remixState, skinId: 'ai-night' } };
    const read = vi.spyOn(gameApi, 'remixState').mockResolvedValueOnce(savedGame).mockResolvedValue(drawn);
    await open();
    const panel = () => container.querySelector('[data-testid="game-remix-panel"]');
    await act(async () => startAgentEdit(card.id, { prompt: 'Draw a new theme for this game with AI: night', kind: 'draw' }));
    expect(panel()).toBeNull();
    await act(async () => finishAgentEdit(card.id));
    expect(read).toHaveBeenCalledTimes(2);
    // The drawing reaches the game; the copy still has no panel.
    expect(panel()).toBeNull();
    expect(resolveGameFrameUrl).toHaveBeenLastCalledWith(card.id, expect.any(String), expect.objectContaining({ revision: 'drawn' }));
  });

  it('keeps a deliberately selected older delivery in its ordinary preview', async () => {
    vi.spyOn(gameApi, 'remixState').mockResolvedValue(savedGame);
    const write = vi.spyOn(gameApi, 'saveRemixState');
    await open('historical-delivery');
    expect(container.querySelector('[data-testid="ordinary-preview"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="game-remix-panel"]')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
});
