// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { defaultGamePersona } from '../../../../shared/game-persona-contract';
import { I18nProvider } from '../../i18n/I18n';
import { GameForYouHub } from './GameForYouHub';
import { resetGamePersonaForTests, useGamePersona } from './gamePersonaStore';
import { HOVER_AUTOPLAY_DELAY_MS, VIEWPORT_AUTOPLAY_DELAY_MS } from './useGameCardPreviews';

vi.mock('../tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));

const sampleGames: GameCard[] = [
  {
    id: 'fy-game-1',
    title: 'Sky Slime Jump',
    description: 'Bounce through cloud platforms',
    genre: 'casual',
    style: 'pixel',
    setting: 'fantasy',
    multiplayer: false,
    maxPlayers: 1,
    orientation: 'portrait',
    status: 'published',
    cover: '/cover.webp',
    playUrl: '/play',
    plays: 540,
    likes: 42,
    dislikes: 0,
    reaction: 0,
    favorite: false,
    source: 'template',
    remixOf: null,
    controls: 'Tap',
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
  },
];

function HubHarness({ configured, onFillPrompt }: { configured: boolean; onFillPrompt: ReturnType<typeof vi.fn> }) {
  const personaState = useGamePersona();
  const persona = configured
    ? {
        ...personaState.persona,
        displayName: 'SlimeForge',
        genres: ['casual' as const],
        regions: ['global' as const],
        audiences: ['casual' as const],
        onboardingCompletedAt: '2026-12-01T00:00:00Z',
        creditRewardClaimedAt: '2026-12-01T00:00:00Z',
        creditRewardUsd: 0.1,
      }
    : defaultGamePersona();

  return (
    <GameForYouHub
      games={sampleGames}
      myGames={[]}
      persona={persona}
      personaConfigured={configured}
      actions={personaState.actions}
      notInterestedIds={personaState.notInterestedIds}
      accountPlan="free"
      signedIn
      getGameTitle={g => g.title}
      onOpenOnboarding={vi.fn()}
      onOpenProfile={vi.fn()}
      onUpgradeMax={vi.fn()}
      onPlayGame={vi.fn()}
      onRemixGame={vi.fn()}
      onShareGame={vi.fn()}
      onFillPrompt={onFillPrompt}
      onNavigateTab={vi.fn()}
    />
  );
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  resetGamePersonaForTests();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

describe('GameForYouHub', () => {
  it('shows Customize game persona when unconfigured and quick-action pills + dismissal when configured', async () => {
    const onFillPrompt = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <HubHarness configured={false} onFillPrompt={onFillPrompt} />
        </I18nProvider>,
      );
    });
    expect(document.body.textContent).toContain('Customize game persona');

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <HubHarness configured onFillPrompt={onFillPrompt} />
        </I18nProvider>,
      );
    });

    expect(document.body.textContent).toContain('SlimeForge');
    expect(document.body.textContent).toContain('Remix a matched template');
    expect(document.body.textContent).toContain('Random idea to build');
    expect(document.body.textContent).toContain('Play matched games');

    const randomIdeaBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Random idea to build'))!;
    await act(async () => { randomIdeaBtn.click(); });
    expect(onFillPrompt).toHaveBeenCalledTimes(1);

    // Differentiated badges and concrete personalized recommendation reasons appear across games, posts, and opportunities
    const gameCard = container.querySelector('[data-fy-game="fy-game-1"]')!;
    expect(gameCard).toBeTruthy();
    expect(gameCard.querySelector('.om-fy-kind-badge')?.textContent).toContain('Game template');
    const gameReason = gameCard.querySelector('[data-fy-reason]')?.textContent?.trim();
    expect(gameReason).toBeTruthy();
    expect(gameReason).toContain('Casual');

    const oppCards = container.querySelectorAll('.om-fy-opp-card');
    expect(oppCards.length).toBeGreaterThan(0);
    for (const oppCard of oppCards) {
      expect(oppCard.querySelector('.om-fy-kind-badge')?.textContent).toContain('Leaderboard');
      expect(oppCard.querySelector('[data-fy-reason]')?.textContent?.trim()).toBeTruthy();
      expect(oppCard.querySelector('.om-fy-opp-summary')?.textContent?.trim()).toBeTruthy();
      expect(oppCard.querySelector('.om-fy-opp-metrics')?.textContent?.trim()).toBeTruthy();
    }

    const postCards = container.querySelectorAll('[data-fy-post]');
    expect(postCards.length).toBeGreaterThan(0);
    for (const postCard of postCards) {
      expect(postCard.querySelector('.om-fy-kind-badge')?.textContent).toContain('Community news');
      expect(postCard.querySelector('[data-fy-reason]')?.textContent?.trim()).toBeTruthy();
    }
    const topicTag = container.querySelector('.om-fy-post-topic');
    expect(topicTag?.textContent).toContain('#');
    expect(container.querySelector('.om-fy-post-card .om-fy-persona-tag')).toBeNull();

    // Dismissing a game removes it immediately and offers Undo toast
    const dismissBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Not interested: Sky Slime Jump"]')!;
    await act(async () => { dismissBtn.click(); });
    expect(container.querySelector('[data-fy-game="fy-game-1"]')).toBeNull();
  });

  it('autoplays visible template preview clips and starts hovered clips silently over the retained cover', async () => {
    const playableGames: GameCard[] = [
      {
        ...sampleGames[0],
        id: 'tank-drift-ace',
        title: 'Tank Drift Ace',
        genre: 'shooter',
        orientation: 'landscape',
      },
      {
        ...sampleGames[0],
        id: 'my-local-game',
        title: 'My Local Game',
        source: 'mine',
      },
    ];

    let ioCallback: ((entries: IntersectionObserverEntry[]) => void) | null = null;
    const originalIO = globalThis.IntersectionObserver;
    class FakeIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = entries => cb(entries, this as unknown as IntersectionObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    }
    globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;

    vi.useFakeTimers();
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const motion = vi.spyOn(window, 'matchMedia');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const matches = vi.spyOn(reduced, 'matches', 'get').mockReturnValue(false);
    motion.mockReturnValue(reduced);

    try {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameForYouHub
              active
              games={[playableGames[0]]}
              myGames={[playableGames[1]]}
              persona={{
                ...defaultGamePersona(),
                displayName: 'Pilot',
                genres: ['shooter'],
                regions: ['global'],
                audiences: ['core'],
                onboardingCompletedAt: '2026-12-01T00:00:00Z',
              }}
              personaConfigured
              actions={[]}
              notInterestedIds={new Set()}
              signedIn
              getGameTitle={g => g.title}
              onOpenOnboarding={vi.fn()}
              onOpenProfile={vi.fn()}
              onUpgradeMax={vi.fn()}
              onPlayGame={vi.fn()}
              onRemixGame={vi.fn()}
              onShareGame={vi.fn()}
              onFillPrompt={vi.fn()}
              onNavigateTab={vi.fn()}
            />
          </I18nProvider>,
        );
      });

      const templateCard = container.querySelector<HTMLElement>('[data-fy-game="tank-drift-ace"]')!;
      const myCard = container.querySelector<HTMLElement>('[data-fy-game="my-local-game"]')!;
      expect(templateCard.dataset.gamePreviewId).toBe('tank-drift-ace');
      expect(myCard.dataset.gamePreviewId).toBeUndefined();

      // Hover starts silent preview smoothly over the retained cover image
      await act(async () => {
        templateCard.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
        vi.advanceTimersByTime(HOVER_AUTOPLAY_DELAY_MS + 20);
      });
      const hoverVideo = templateCard.querySelector('video');
      expect(hoverVideo).not.toBeNull();
      expect(hoverVideo?.muted && hoverVideo?.loop && hoverVideo?.hasAttribute('playsinline')).toBe(true);
      expect(templateCard.querySelector('img')).not.toBeNull();

      // Leaving stops hover preview, then viewport entry auto-starts it silently
      await act(async () => {
        templateCard.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }));
      });
      expect(templateCard.querySelector('video')).toBeNull();

      await act(async () => {
        ioCallback?.([
          {
            target: templateCard,
            isIntersecting: true,
            intersectionRatio: 0.8,
            boundingClientRect: { top: 80, left: 0 },
          } as unknown as IntersectionObserverEntry,
        ]);
        vi.advanceTimersByTime(VIEWPORT_AUTOPLAY_DELAY_MS + 20);
      });
      expect(templateCard.querySelector('video')).not.toBeNull();
    } finally {
      globalThis.IntersectionObserver = originalIO;
      for (const spy of [play, pause, load, hidden, motion, matches]) spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('shows $0.10 credit chip only for confirmed Free accounts and adapts header badges for Paid, Top-tier, and unknown plans', async () => {
    const claimedPersona = {
      ...defaultGamePersona('TomMaker'),
      genres: ['shooter' as const],
      regions: ['us' as const],
      audiences: ['core' as const],
      onboardingCompletedAt: '2026-12-01T00:00:00Z',
      creditRewardClaimedAt: '2026-12-01T00:00:00Z',
      creditRewardUsd: 0.1,
    };

    const renderWithAccount = async (account: { state: 'signed-in'; plan?: string; billingUnavailable?: boolean; consoleUrl: string } | null) => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameForYouHub
              games={sampleGames}
              myGames={[]}
              persona={claimedPersona}
              personaConfigured
              actions={[]}
              notInterestedIds={new Set()}
              account={account}
              accountPlan={account?.plan}
              signedIn={Boolean(account)}
              getGameTitle={g => g.title}
              onOpenOnboarding={vi.fn()}
              onOpenProfile={vi.fn()}
              onUpgradeMax={vi.fn()}
              onPlayGame={vi.fn()}
              onRemixGame={vi.fn()}
              onShareGame={vi.fn()}
              onFillPrompt={vi.fn()}
              onNavigateTab={vi.fn()}
            />
          </I18nProvider>,
        );
      });
    };

    // Confirmed Free plan shows the claimed $0.10 credit chip + Upgrade to Max
    await renderWithAccount({ state: 'signed-in', plan: 'free', consoleUrl: 'https://open-design.ai' });
    expect(container.querySelector('[data-testid="for-you-credit-chip"]')?.textContent).toContain('$0.10 credit');
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')).toBeNull();
    expect(container.textContent).toContain('Upgrade to Max');

    // Paid Plus plan shows Plus plan chip and NEVER shows $0.10 credit
    await renderWithAccount({ state: 'signed-in', plan: 'plus', consoleUrl: 'https://open-design.ai' });
    expect(container.querySelector('[data-testid="for-you-credit-chip"]')).toBeNull();
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')?.getAttribute('data-tier')).toBe('paid');
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')?.textContent).toContain('Plus plan');
    expect(container.textContent).not.toContain('$0.10');
    expect(container.textContent).toContain('Upgrade to Max');

    // Top-tier Max / Ultra plan shows plan chip, NEVER shows $0.10 credit, and hides Upgrade to Max
    await renderWithAccount({ state: 'signed-in', plan: 'ultra', consoleUrl: 'https://open-design.ai' });
    expect(container.querySelector('[data-testid="for-you-credit-chip"]')).toBeNull();
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')?.getAttribute('data-tier')).toBe('max');
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')?.textContent).toContain('Ultra plan');
    expect(container.textContent).not.toContain('$0.10');
    expect(container.textContent).not.toContain('Upgrade to Max');

    // Unknown/loading billing fails closed and hides $0.10 credit chip
    await renderWithAccount({ state: 'signed-in', consoleUrl: 'https://open-design.ai' });
    expect(container.querySelector('[data-testid="for-you-credit-chip"]')).toBeNull();
    expect(container.querySelector('[data-testid="for-you-plan-chip"]')).toBeNull();
    expect(container.textContent).not.toContain('$0.10');
  });

  it('unlocks full catalog beyond 12 games, deduplicates unrenamed remixes, and loads more blocks on scroll intersection', async () => {
    const templatePool: GameCard[] = Array.from({ length: 24 }, (_, idx) => ({
      ...sampleGames[0],
      id: `tpl-full-${idx}`,
      title: `Arcade Discovery ${idx}`,
      genre: (['casual', 'shooter', 'racing', 'platformer', 'horror', 'strategy'] as const)[idx % 6],
      plays: 1000 - idx * 10,
      likes: 80 - idx,
      createdAt: `2026-11-${String(1 + (idx % 28)).padStart(2, '0')}T00:00:00Z`,
    }));
    const duplicateRemixAndOriginal: GameCard[] = [
      {
        ...templatePool[0],
        id: 'mine-dup-remix-1',
        source: 'mine',
        remixOf: templatePool[0].id,
        status: 'published',
        createdAt: '2026-12-03T00:00:00Z',
        updatedAt: '2026-12-03T00:00:00Z',
      },
      {
        ...sampleGames[0],
        id: 'mine-unique-original',
        title: 'Unique Homemade Game',
        source: 'mine',
        remixOf: null,
        status: 'published',
        createdAt: '2026-12-03T00:00:00Z',
        updatedAt: '2026-12-03T00:00:00Z',
      },
    ];

    const observedSentinels = new Map<Element, IntersectionObserverCallback>();
    const originalIO = globalThis.IntersectionObserver;
    class MultiIntersectionObserver {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        observedSentinels.set(target, this.cb);
      }
      unobserve(target: Element) {
        observedSentinels.delete(target);
      }
      disconnect() {}
      takeRecords() { return []; }
    }
    globalThis.IntersectionObserver = MultiIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameForYouHub
              active
              games={templatePool}
              myGames={duplicateRemixAndOriginal}
              persona={{
                ...defaultGamePersona('Explorer'),
                genres: ['casual'],
                regions: ['global'],
                audiences: ['casual'],
                onboardingCompletedAt: '2026-12-01T00:00:00Z',
              }}
              personaConfigured
              actions={[]}
              notInterestedIds={new Set()}
              signedIn
              getGameTitle={g => g.title}
              onOpenOnboarding={vi.fn()}
              onOpenProfile={vi.fn()}
              onUpgradeMax={vi.fn()}
              onPlayGame={vi.fn()}
              onRemixGame={vi.fn()}
              onShareGame={vi.fn()}
              onFillPrompt={vi.fn()}
              onNavigateTab={vi.fn()}
            />
          </I18nProvider>,
        );
      });

      // Unrenamed remix copy is collapsed into its template; unique local game stays eligible.
      expect(container.querySelector('[data-fy-game="mine-dup-remix-1"]')).toBeNull();
      const initialGameCount = container.querySelectorAll('[data-fy-game]').length;
      expect(initialGameCount).toBeGreaterThan(12);

      // Intersecting the bottom sentinel appends additional games & posts beyond the initial page.
      for (let round = 0; round < 3; round += 1) {
        const sentinel = container.querySelector('[data-fy-load-more]');
        if (!sentinel) break;
        const cb = observedSentinels.get(sentinel);
        await act(async () => {
          cb?.(
            [{ target: sentinel, isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        });
      }
      expect(container.querySelectorAll('[data-fy-game]').length).toBe(25);
      expect(container.querySelector('[data-fy-game="mine-unique-original"]')).not.toBeNull();

      // Switching to Playable games resets pagination and loads all 25 games in two batches.
      const gamesChip = [...container.querySelectorAll('.om-fy-mode-chip')].find(b =>
        b.textContent?.includes('Playable games'),
      ) as HTMLButtonElement;
      await act(async () => {
        gamesChip.click();
      });
      expect(container.querySelectorAll('[data-fy-game]').length).toBe(24);
      const gamesSentinel = container.querySelector('[data-fy-load-more]')!;
      expect(gamesSentinel).not.toBeNull();
      await act(async () => {
        observedSentinels.get(gamesSentinel)?.(
          [{ target: gamesSentinel, isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(container.querySelectorAll('[data-fy-game]').length).toBe(25);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  });
});
