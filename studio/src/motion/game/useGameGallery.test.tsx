// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameGallery } from './useGameGallery';
import { setPrivateSwrIdentity } from '../swrCache';
import { gameApi } from './gameCatalog';
import { DEFAULT_READ_TIMEOUT_MS } from '../requestTimeout';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let originalFetch: typeof fetch;

function sampleGalleryPage(id = 'game-1') {
  return {
    games: [
      {
        id,
        title: 'Sky Drift',
        genre: 'Racing',
        summary: 'Fast neon drift.',
        source: 'template',
        updatedAt: '2026-12-09T00:00:00.000Z',
        cover: '/cover.png',
      },
    ],
    counts: { all: 1 },
    total: 1,
    nextOffset: null,
  };
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  setCachedCloudDisklessMode(true);
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = undefined;
  }
  document.body.innerHTML = '';
  globalThis.fetch = originalFetch;
  setCachedCloudDisklessMode(null);
  vi.useRealTimers();
});

describe('Game Studio gallery ownership', () => {
  afterEach(() => { setPrivateSwrIdentity(null); });

  it.each(['anonymous', 'first binding', 'workspace switch'])('loads the first page during %s', async transition => {
    vi.useFakeTimers();
    setPrivateSwrIdentity(transition === 'workspace switch' ? { userId: 'user', workspaceId: 'a' } : null);
    const first = Promise.withResolvers<Response>();
    const fetchPage = vi.fn().mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json(sampleGalleryPage('current')));
    globalThis.fetch = fetchPage;
    function Probe() {
      const gallery = useGameGallery(true, 'all', '', 'relevance', 'en');
      return <div>{gallery.error ? 'error' : gallery.page.games[0]?.id}</div>;
    }
    const host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root!.render(<Probe />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    const changed = transition !== 'anonymous';
    if (changed) {
      await act(async () => { setPrivateSwrIdentity({ userId: 'user', workspaceId: 'b' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    }
    await act(async () => { first.resolve(Response.json(sampleGalleryPage('first'))); });
    expect(host.textContent).toBe(changed ? 'current' : 'first');
    expect(fetchPage).toHaveBeenCalledTimes(changed ? 2 : 1);
  });
});

describe('Explore and Game Studio catalog timeouts (OPEND-6700)', () => {
  it('retries a stalled /games gallery request once and recovers instead of spinning forever', async () => {
    vi.useFakeTimers();
    let calls = 0;
    globalThis.fetch = vi.fn(() => {
      calls++;
      if (calls === 1) return new Promise(() => {});
      return Promise.resolve(Response.json(sampleGalleryPage()));
    });

    function Probe() {
      const gallery = useGameGallery(true, 'all', '', 'relevance', 'en');
      return (
        <div
          data-pending={String(gallery.pending)}
          data-error={String(gallery.error)}
          data-settled={String(gallery.settled)}
          data-count={String(gallery.page.games.length)}
        />
      );
    }

    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<Probe />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(calls).toBe(1);
    expect(host.firstElementChild?.getAttribute('data-pending')).toBe('true');

    await act(async () => { await vi.advanceTimersByTimeAsync(DEFAULT_READ_TIMEOUT_MS); });
    expect(calls).toBe(2);
    expect(host.firstElementChild?.getAttribute('data-pending')).toBe('false');
    expect(host.firstElementChild?.getAttribute('data-error')).toBe('false');
    expect(host.firstElementChild?.getAttribute('data-settled')).toBe('true');
    expect(host.firstElementChild?.getAttribute('data-count')).toBe('1');
  });

  it('exits loading with error=true after two stalled /games attempts and recovers on manual retry', async () => {
    vi.useFakeTimers();
    let calls = 0;
    globalThis.fetch = vi.fn(() => {
      calls++;
      if (calls <= 2) return new Promise(() => {});
      return Promise.resolve(Response.json(sampleGalleryPage('game-recovered')));
    });

    let triggerRetry: (() => Promise<void>) | undefined;
    function Probe() {
      const gallery = useGameGallery(true, 'all', '', 'relevance', 'en');
      triggerRetry = gallery.fetchPage;
      return (
        <div
          data-pending={String(gallery.pending)}
          data-error={String(gallery.error)}
          data-settled={String(gallery.settled)}
          data-count={String(gallery.page.games.length)}
        />
      );
    }

    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<Probe />));
    await act(async () => { await vi.advanceTimersByTimeAsync(DEFAULT_READ_TIMEOUT_MS * 2); });

    expect(calls).toBe(2);
    expect(host.firstElementChild?.getAttribute('data-pending')).toBe('false');
    expect(host.firstElementChild?.getAttribute('data-error')).toBe('true');
    expect(host.firstElementChild?.getAttribute('data-settled')).toBe('true');

    await act(async () => { await triggerRetry?.(); });
    expect(calls).toBe(3);
    expect(host.firstElementChild?.getAttribute('data-pending')).toBe('false');
    expect(host.firstElementChild?.getAttribute('data-error')).toBe('false');
    expect(host.firstElementChild?.getAttribute('data-count')).toBe('1');
  });

  it('bounds gameApi.catalog() with a timeout and retries once on stall', async () => {
    vi.useFakeTimers();
    let calls = 0;
    globalThis.fetch = vi.fn(() => {
      calls++;
      if (calls === 1) return new Promise(() => {});
      return Promise.resolve(Response.json({
        games: [
          {
            id: 'community-1',
            title: 'Neon Racer',
            genre: 'Racing',
            summary: 'Arcade drift.',
            source: 'community',
            updatedAt: '2026-12-09T00:00:00.000Z',
          },
        ],
      }));
    });

    const pending = gameApi.catalog('en');
    await vi.advanceTimersByTimeAsync(DEFAULT_READ_TIMEOUT_MS);
    const catalog = await pending;
    expect(calls).toBe(2);
    expect(catalog.games.map(game => game.id)).toEqual(['community-1']);
  });
});
