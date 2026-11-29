// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { I18nProvider } from '../../i18n/I18n';
import { GameFeedStage } from './GameFeedStage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function sampleGame(overrides: Partial<GameCard> = {}): GameCard {
  return {
    id: 'feed-game-1',
    title: 'Feed Runner',
    description: 'Dash past obstacles in neon traffic.',
    genre: 'racing',
    style: 'pixel',
    setting: 'retro',
    multiplayer: false,
    maxPlayers: 1,
    orientation: 'portrait',
    status: 'published',
    tags: ['TOP赚钱'],
    cover: '/api/games/feed-game-1/play/cover.png',
    playUrl: '/api/games/feed-game-1/play/index.html',
    plays: 120,
    likes: 12,
    dislikes: 0,
    reaction: 0,
    favorite: false,
    source: 'community',
    external: {
      url: 'https://example.com/game',
      author: '@runner',
      postUrl: 'https://x.com/runner/status/1',
      model: 'Opus',
      embeddable: true,
    },
    remixOf: null,
    controls: 'Swipe left or right',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe('GameFeedStage', () => {
  it('switches Next and Previous via buttons, wheel on rail, and Alt+Arrow keys without hijacking bare arrows', async () => {
    const onNext = vi.fn();
    const onPrevious = vi.fn();
    const iframeRef = createRef<HTMLIFrameElement>();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame()}
            totalPoolCount={291}
            transitionDirection={null}
            iframeRef={iframeRef}
            canRemix
            onNext={onNext}
            onPrevious={onPrevious}
            onReplay={() => {}}
          >
            <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Next game"]')!.click();
    });
    expect(onNext).toHaveBeenCalledTimes(1);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Previous game"]')!.click();
    });
    expect(onPrevious).toHaveBeenCalledTimes(1);

    // Plain ArrowDown belongs to gameplay and must NOT advance the feed.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(onNext).toHaveBeenCalledTimes(1);

    // Alt+ArrowDown / Alt+ArrowUp switch feed safely.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    });
    expect(onNext).toHaveBeenCalledTimes(2);
    expect(onPrevious).toHaveBeenCalledTimes(2);

    // Wheel on rail switches with cooldown.
    const rail = container.querySelector('.om-gf-rail')!;
    await act(async () => {
      rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }));
    });
    expect(onNext).toHaveBeenCalledTimes(3);
    await act(async () => {
      rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }));
    });
    expect(onNext).toHaveBeenCalledTimes(3);
  });

  it('toggles Like persistence, opens More menu and Game Info card, and dispatches Remix/Share/Replay', async () => {
    const onReplay = vi.fn();
    const onRemix = vi.fn();
    const onShare = vi.fn();
    const iframeRef = createRef<HTMLIFrameElement>();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame()}
            totalPoolCount={291}
            transitionDirection="down"
            iframeRef={iframeRef}
            canRemix
            onNext={() => {}}
            onPrevious={() => {}}
            onReplay={onReplay}
            onRemix={onRemix}
            onShare={onShare}
          >
            <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const initialLabel = container.querySelector('.om-gf-rail-item[data-action="like"] .om-gf-rail-label')!.textContent!;
    expect(initialLabel).toMatch(/^\d[\d,]*$/);
    const initialCount = Number(initialLabel.replaceAll(',', ''));

    const likeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Like"]')!;
    await act(async () => {
      likeBtn.click();
    });
    const likedBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Liked"]')!;
    expect(likedBtn.getAttribute('aria-pressed')).toBe('true');

    const incrementedLabel = container.querySelector('.om-gf-rail-item[data-action="like"] .om-gf-rail-label')!.textContent!;
    expect(Number(incrementedLabel.replaceAll(',', ''))).toBe(initialCount + 1);
    const railBurst = likedBtn.querySelector('[data-game-like-burst]');
    expect(railBurst).not.toBeNull();
    expect(railBurst!.querySelector('.om-gf-like-ring')).not.toBeNull();
    expect(railBurst!.querySelector('.om-gf-like-plus')?.textContent).toBe('+1');
    expect(railBurst!.querySelectorAll('.om-gf-like-thumb-particle').length).toBe(4);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Remix"]')!.click();
      container.querySelector<HTMLButtonElement>('button[aria-label="Share"]')!.click();
    });
    expect(onRemix).toHaveBeenCalledTimes(1);
    expect(onShare).toHaveBeenCalledTimes(1);

    // Open More popover -> Game info & Replay
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    const menuItems = [...document.querySelectorAll<HTMLElement>('.om-gf-more-menu [role="menuitem"]')];
    expect(document.querySelector('.om-gf-more-menu')).not.toBeNull();
    const infoItem = menuItems.find(item => item.textContent?.includes('Game info'))!;
    expect(infoItem).toBeTruthy();

    await act(async () => {
      infoItem.click();
    });
    const infoRegion = container.querySelector<HTMLElement>('section[aria-label="Game info"]');
    expect(infoRegion).not.toBeNull();
    expect(infoRegion!.textContent).toContain('Swipe left or right');
    expect(infoRegion!.textContent).toContain('291 games in library');
    expect(infoRegion!.querySelector('.om-gf-info-pill-count')?.textContent).toBe(incrementedLabel);

    // Dislike clears Like cleanly, and clicking Info Like pill bursts inside the Info card without double counting
    const infoPills = [...infoRegion!.querySelectorAll<HTMLButtonElement>('button.om-gf-info-pill')];
    await act(async () => {
      infoPills[1].click();
    });
    expect(container.querySelector<HTMLButtonElement>('.om-gf-rail button[aria-label="Like"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(infoPills[1]?.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      infoPills[0].click();
    });
    expect(infoPills[0].querySelector('[data-game-like-burst]')).not.toBeNull();
    expect(infoRegion!.querySelector('.om-gf-info-pill-count')?.textContent).toBe(incrementedLabel);

    // Replay menu item
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    const replayItem = [...document.querySelectorAll<HTMLElement>('.om-gf-more-menu [role="menuitem"]')]
      .find(item => item.textContent?.includes('Replay'))!;
    await act(async () => {
      replayItem.click();
    });
    expect(onReplay).toHaveBeenCalledTimes(1);
  });

  it('displays seeded numeric likes even when server likes is 0 and avoids double-counting on onGameUpdated', async () => {
    const iframeRef = createRef<HTMLIFrameElement>();
    const initial = sampleGame({
      id: 'knit-yarn-unravel',
      source: 'template',
      external: undefined,
      likes: 0,
      reaction: 0,
      plays: 0,
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ...initial, likes: 1, reaction: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const renderWithGame = async (g: GameCard) => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameFeedStage
              game={g}
              totalPoolCount={291}
              transitionDirection={null}
              iframeRef={iframeRef}
              canRemix={false}
              onNext={() => {}}
              onPrevious={() => {}}
              onReplay={() => {}}
            >
              <iframe ref={iframeRef} title={g.title} src="about:blank" />
            </GameFeedStage>
          </I18nProvider>,
        );
        await Promise.resolve();
      });
    };

    try {
      await renderWithGame(initial);
      const startText = container.querySelector('.om-gf-rail-item[data-action="like"] .om-gf-rail-label')!.textContent!;
      expect(startText).toMatch(/^\d[\d,]*$/);
      const startCount = Number(startText.replaceAll(',', ''));

      await act(async () => {
        container.querySelector<HTMLButtonElement>('.om-gf-rail button[aria-label="Like"]')!.click();
      });
      const afterClickText = container.querySelector('.om-gf-rail-item[data-action="like"] .om-gf-rail-label')!.textContent!;
      expect(Number(afterClickText.replaceAll(',', ''))).toBe(startCount + 1);

      // Re-render with server-updated game (likes: 1, reaction: 1): count must NOT jump by +2.
      await renderWithGame({ ...initial, likes: 1, reaction: 1 });
      const afterSyncText = container.querySelector('.om-gf-rail-item[data-action="like"] .om-gf-rail-label')!.textContent!;
      expect(Number(afterSyncText.replaceAll(',', ''))).toBe(startCount + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hides rail on viewport fullscreen and rotates bottom-right system nudge carousel (Like + GitHub)', async () => {
    vi.useFakeTimers();
    const iframeRef = createRef<HTMLIFrameElement>();
    const originalFullscreenDesc = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');

    try {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameFeedStage
              game={sampleGame({ orientation: 'landscape', reaction: 0, likes: 0 })}
              totalPoolCount={295}
              transitionDirection={null}
              iframeRef={iframeRef}
              canRemix
              onNext={() => {}}
              onPrevious={() => {}}
              onReplay={() => {}}
            >
              <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
            </GameFeedStage>
          </I18nProvider>,
        );
        await Promise.resolve();
      });

      // Framed card matches landscape orientation inside wrapped stage area
      const frameCard = container.querySelector<HTMLElement>('.om-gf-stage-area .om-gf-frame-card');
      expect(frameCard?.getAttribute('data-orientation')).toBe('landscape');

      // Advance past 2200ms carousel reveal delay -> shows Like slide + 2 dots
      await act(async () => {
        vi.advanceTimersByTime(2300);
      });
      const carousel = container.querySelector<HTMLElement>('.om-gf-nudge-carousel');
      expect(carousel).not.toBeNull();
      expect(carousel?.getAttribute('data-tone')).toBe('like');
      expect(carousel?.textContent).toContain('Enjoying this game?');

      // Advance 5000ms -> rotates automatically to GitHub Star CTA
      await act(async () => {
        vi.advanceTimersByTime(5100);
      });
      expect(carousel?.getAttribute('data-tone')).toBe('github');
      const ghLink = carousel?.querySelector<HTMLAnchorElement>('a.om-gf-nudge-slide');
      expect(ghLink?.getAttribute('href')).toBe('https://github.com/nexu-io/openmotion');
      expect(ghLink?.textContent).toContain('Star us on GitHub');

      // Clicking Like dot switches back and clicking Like slide likes + collapses to GitHub only
      const dots = [...carousel!.querySelectorAll<HTMLButtonElement>('.om-gf-nudge-dot')];
      expect(dots).toHaveLength(2);
      await act(async () => {
        dots[0].click();
      });
      expect(carousel?.getAttribute('data-tone')).toBe('like');

      await act(async () => {
        carousel!.querySelector<HTMLButtonElement>('button.om-gf-nudge-slide')!.click();
      });
      expect(container.querySelector('.om-gf-rail button[aria-label="Liked"]')).not.toBeNull();
      expect(carousel?.getAttribute('data-tone')).toBe('github');
      expect(carousel!.querySelectorAll('.om-gf-nudge-dot')).toHaveLength(0);

      // Fullscreen requests `.om-gf-viewport` so the rail is outside fullscreen & shows Exit button
      const viewportEl = container.querySelector<HTMLElement>('.om-gf-viewport')!;
      const requestFullscreen = vi.fn(() => {
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          value: viewportEl,
        });
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      viewportEl.requestFullscreen = requestFullscreen;

      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
        await Promise.resolve();
      });
      const fsItem = [...document.querySelectorAll<HTMLElement>('.om-gf-more-menu [role="menuitem"]')]
        .find(item => item.textContent?.includes('Full screen'))!;
      await act(async () => {
        fsItem.click();
      });
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-game-feed-stage]')?.getAttribute('data-fullscreen')).toBe('true');
      expect(container.querySelector('.om-gf-fs-exit')).not.toBeNull();
    } finally {
      if (originalFullscreenDesc) {
        Object.defineProperty(document, 'fullscreenElement', originalFullscreenDesc);
      } else {
        delete (document as unknown as { fullscreenElement?: unknown }).fullscreenElement;
      }
      vi.useRealTimers();
    }
  });

  it('activates embedded WebView fallback fullscreen when native requestFullscreen rejects and exits on Escape or button', async () => {
    const iframeRef = createRef<HTMLIFrameElement>();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame()}
            totalPoolCount={295}
            transitionDirection={null}
            iframeRef={iframeRef}
            canRemix
            onNext={() => {}}
            onPrevious={() => {}}
            onReplay={() => {}}
          >
            <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const viewportEl = container.querySelector<HTMLElement>('.om-gf-viewport')!;
    viewportEl.requestFullscreen = vi.fn(() => Promise.reject(new Error('Disallowed in embedded webview')));

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    const fsItem = [...document.querySelectorAll<HTMLElement>('.om-gf-more-menu [role="menuitem"]')]
      .find(item => item.textContent?.includes('Full screen'))!;
    await act(async () => {
      fsItem.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-game-feed-stage]')?.getAttribute('data-fullscreen')).toBe('true');
    expect(container.querySelector('.om-gf-container')?.getAttribute('data-fallback-fullscreen')).toBe('true');
    const exitBtn = container.querySelector<HTMLButtonElement>('.om-gf-fs-exit');
    expect(exitBtn).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-game-feed-stage]')?.getAttribute('data-fullscreen')).toBeNull();
    expect(container.querySelector('.om-gf-container')?.getAttribute('data-fallback-fullscreen')).toBeNull();

    // Re-enter via rejected requestFullscreen and exit via Exit button click
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    const fsItem2 = [...document.querySelectorAll<HTMLElement>('.om-gf-more-menu [role="menuitem"]')]
      .find(item => item.textContent?.includes('Full screen'))!;
    await act(async () => {
      fsItem2.click();
      await Promise.resolve();
    });
    expect(container.querySelector('.om-gf-container')?.getAttribute('data-fallback-fullscreen')).toBe('true');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('.om-gf-fs-exit')!.click();
    });
    expect(container.querySelector('.om-gf-container')?.getAttribute('data-fallback-fullscreen')).toBeNull();
  });

  it('disables Previous button, Alt+ArrowUp, and wheel-up when canGoPrevious is false', async () => {
    const onNext = vi.fn();
    const onPrevious = vi.fn();
    const iframeRef = createRef<HTMLIFrameElement>();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame()}
            canGoPrevious={false}
            totalPoolCount={291}
            transitionDirection={null}
            iframeRef={iframeRef}
            canRemix
            onNext={onNext}
            onPrevious={onPrevious}
            onReplay={() => {}}
          >
            <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous game"]')!;
    expect(prevBtn.disabled).toBe(true);

    await act(async () => {
      prevBtn.click();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
      container.querySelector('.om-gf-rail')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }));
    });
    expect(onPrevious).not.toHaveBeenCalled();

    // Next still works normally.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Next game"]')!.click();
    });
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('shows external audio notice for cross-origin games and syncs controlled audioPref for local games', async () => {
    const iframeRef = createRef<HTMLIFrameElement>();
    const onChangeAudioPref = vi.fn();

    // External community game (cross-origin iframe cannot be muted via postMessage)
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame()}
            totalPoolCount={291}
            transitionDirection={null}
            iframeRef={iframeRef}
            canRemix
            audioPref={{ muted: false, volume: 0.7 }}
            onChangeAudioPref={onChangeAudioPref}
            onNext={() => {}}
            onPrevious={() => {}}
            onReplay={() => {}}
          >
            <iframe ref={iframeRef} title="Feed Runner" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    expect(document.querySelector('.om-gf-more-menu .om-gf-audio-external')).not.toBeNull();
    expect(document.querySelector('.om-gf-more-menu .om-gf-audio-row')).toBeNull();

    // Local game shows interactive volume row and forwards mute toggle to shared onChangeAudioPref
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameFeedStage
            game={sampleGame({ id: 'local-arcade', source: 'template', external: undefined })}
            totalPoolCount={291}
            transitionDirection={null}
            iframeRef={iframeRef}
            canRemix
            audioPref={{ muted: false, volume: 0.7 }}
            onChangeAudioPref={onChangeAudioPref}
            onNext={() => {}}
            onPrevious={() => {}}
            onReplay={() => {}}
          >
            <iframe ref={iframeRef} title="Local Arcade" src="about:blank" />
          </GameFeedStage>
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await Promise.resolve();
    });
    expect(document.querySelector('.om-gf-more-menu .om-gf-audio-row')).not.toBeNull();
    expect(document.querySelector('.om-gf-more-menu .om-gf-audio-external')).toBeNull();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.om-gf-more-menu button[aria-label="Mute"]')!.click();
    });
    expect(onChangeAudioPref).toHaveBeenCalledWith({ muted: true, volume: 0.7 });
  });

  it('keeps Enjoying nudge carousel hidden while warm-pool game is still loading and reveals it after load', async () => {
    vi.useFakeTimers();
    const happySettings = (window as Window & { happyDOM?: { settings?: { enableIframePageLoading?: boolean } } }).happyDOM?.settings;
    const prevIframeLoading = happySettings?.enableIframePageLoading;
    if (happySettings) happySettings.enableIframePageLoading = false;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ url: null }), { status: 200 })));

    try {
      const iframeRef = createRef<HTMLIFrameElement>();
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GameFeedStage
              game={sampleGame({ id: 'apex-drift-3d', source: 'template', external: undefined })}
              totalPoolCount={291}
              transitionDirection={null}
              iframeRef={iframeRef}
              canRemix
              useWarmFramePool
              onNext={() => {}}
              onPrevious={() => {}}
              onReplay={() => {}}
            />
          </I18nProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Even past 2200ms carousel delay, nudge must stay hidden while game has not finished loading.
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(container.querySelector('.om-gf-nudge-carousel')).toBeNull();

      // Once active iframe loads, nudge carousel reveals after the 2200ms settle delay.
      const iframe = container.querySelector<HTMLIFrameElement>('iframe')!;
      await act(async () => {
        iframe.dispatchEvent(new Event('load'));
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(2300);
      });
      expect(container.querySelector('.om-gf-nudge-carousel')?.textContent).toContain('Enjoying this game?');
    } finally {
      if (happySettings && prevIframeLoading !== undefined) {
        happySettings.enableIframePageLoading = prevIframeLoading;
      }
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
