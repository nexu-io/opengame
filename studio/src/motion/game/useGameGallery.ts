import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { GameGalleryPage, GameHeroCover } from '../../../../shared/game-gallery';
import { DEFAULT_READ_TIMEOUT_MS, retryOnTimeout, runWithRequestTimeout } from '../requestTimeout';
import { getPrivateSwrIdentity, subscribePrivateCacheInvalidation } from '../swrCache';
import { motionApi } from '../useWorkspace';
import { communityGames } from './gameCatalog';

const covers = new Map(communityGames.map(game => [game.id, game.cover]));
const empty: GameGalleryPage = { games: [], counts: {}, total: 0, nextOffset: null };

export function useGameGallery(enabled: boolean, category: string, query: string, sort: string, locale: string) {
  // Even the All page includes viewer state and private counts. Restart it when the owner binds or changes.
  const owner = useSyncExternalStore(subscribePrivateCacheInvalidation, getPrivateSwrIdentity, () => null);
  const key = new URLSearchParams({ category, query: query.trim(), sort, locale, limit: '24' }).toString();
  const [state, setState] = useState({ owner, key: '', page: empty, pending: false, error: false, settled: false });
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [hero, setHero] = useState<GameHeroCover[]>([]);
  const current = useRef<{ controller: AbortController; busy: boolean; next: number | null; page: GameGalleryPage } | null>(null);
  const fetchPage = useCallback(async (): Promise<void> => {
    const session = current.current;
    if (!session || session.busy || session.next === null) return;
    const offset = session.next;
    session.busy = true;
    setState(s => ({ ...s, pending: true, error: false }));
    try {
      const result = await retryOnTimeout(
        () => runWithRequestTimeout(
          signal => motionApi<GameGalleryPage>(`/games?${key}&offset=${offset}`, { signal }),
          DEFAULT_READ_TIMEOUT_MS,
          session.controller.signal,
        ),
        { retries: 1, signal: session.controller.signal },
      );
      if (session.controller.signal.aborted) return;
      // A release may change between scrolls. Restart from its first page rather than mixing offsets.
      if (offset > 0 && session.page.publicationId !== result.publicationId) {
        session.next = 0;
        session.busy = false;
        return await fetchPage();
      }
      setCounts(prev => {
        const next = result.counts;
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every(k => prev[k] === next[k])) {
          return prev;
        }
        return next;
      });
      if (result.hero) setHero(result.hero.map(card => ({ ...card, cover: covers.get(card.id) ?? card.cover })));
      const previous = offset === 0 ? [] : session.page.games;
      const seen = new Set(previous.map(game => game.id));
      const added = result.games.filter(game => !seen.has(game.id)).map(game => game.source === 'community'
        ? { ...game, cover: covers.get(game.id) ?? null } : game);
      session.page = { ...result, games: [...previous, ...added] };
      session.next = result.nextOffset;
      setState({ owner, key, page: session.page, pending: false, error: false, settled: true });
    } catch {
      if (!session.controller.signal.aborted) setState(s => ({ ...s, pending: false, error: true, settled: true }));
    } finally {
      session.busy = false;
    }
  }, [key, owner]);
  useEffect(() => {
    setCounts({});
    setHero([]);
  }, [owner]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    current.current = { controller, busy: false, next: 0, page: empty };
    setState({ owner, key, page: empty, pending: true, error: false, settled: false });
    const timer = window.setTimeout(() => { void fetchPage(); }, query.trim() ? 160 : 0);
    return () => { clearTimeout(timer); controller.abort(); current.current = null; };
  }, [enabled, key, fetchPage, query, owner]);
  const sameOwner = state.owner === owner;
  const matches = enabled && sameOwner && state.key === key;
  return {
    counts: sameOwner ? counts : empty.counts,
    hero: sameOwner ? hero : [],
    fetchPage,
    page: matches ? state.page : empty,
    pending: enabled && (!matches || state.pending),
    error: matches && state.error,
    settled: matches && state.settled,
  };
}
