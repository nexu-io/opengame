import { useEffect, useMemo, useState } from 'react';
import type { WebPublicationRecord, WebPublishListResponse } from '../../../shared/web-publish';
import { webPublishClient } from '../components/webPublishClient';

/** Last-7-day plays of the creator's shared games, for the top-bar assets entry. */
export type RecentGamePlays = {
  last7dPlays: number;
  /** The game with the most plays in the last 7 days, when any game was played. */
  mostPlayed: { id: string; title: string; last7dPlays: number } | null;
};

/** The list only returns cached stats; an older snapshot's "last 7 days" no longer describes the last 7 days. */
export const RECENT_STATS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Adds up the share stats the gateway caches per game share link (`GET /motion-api/web-publish`).
 * Only games count: their plays are the "Plays" figure of the single-game data page. Other shared works are left out,
 * and so are stats fetched more than a day ago.
 */
export function summarizeRecentGamePlays(publications: readonly WebPublicationRecord[], now = Date.now()): RecentGamePlays {
  const byGame = new Map<string, { title: string; last7dPlays: number; live: boolean }>();
  for (const record of publications) {
    if (record.targetKind !== 'game') continue;
    const game = byGame.get(record.targetId) ?? { title: record.name || record.targetId, last7dPlays: 0, live: false };
    if (record.status === 'published' && !game.live) {
      game.title = record.name || game.title;
      game.live = true;
    }
    const fresh = typeof record.statsFetchedAt === 'number' && now - record.statsFetchedAt <= RECENT_STATS_MAX_AGE_MS;
    if (fresh) game.last7dPlays += record.stats?.last7dPlays ?? 0;
    byGame.set(record.targetId, game);
  }
  let last7dPlays = 0;
  let mostPlayed: RecentGamePlays['mostPlayed'] = null;
  for (const [id, game] of byGame) {
    last7dPlays += game.last7dPlays;
    if (game.last7dPlays > 0 && (!mostPlayed || game.last7dPlays > mostPlayed.last7dPlays)) {
      mostPlayed = { id, title: game.title, last7dPlays: game.last7dPlays };
    }
  }
  return { last7dPlays, mostPlayed };
}

let cached: WebPublishListResponse | null = null;
let inflight: Promise<WebPublishListResponse> | null = null;
const listeners = new Set<(list: WebPublishListResponse) => void>();

function loadList(): Promise<WebPublishListResponse> {
  inflight ??= webPublishClient.list().then(list => {
    cached = list;
    for (const listener of listeners) listener(list);
    return list;
  }).finally(() => { inflight = null; });
  return inflight;
}

/** Reads the cached share list once per mount and again when the window regains focus; failures leave the entry without a number. */
export function useRecentGamePlays(): RecentGamePlays | null {
  const [list, setList] = useState<WebPublishListResponse | null>(cached);
  useEffect(() => {
    listeners.add(setList);
    const load = () => {
      if (document.visibilityState !== 'hidden') loadList().catch(() => undefined);
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      listeners.delete(setList);
      window.removeEventListener('focus', load);
    };
  }, []);
  return useMemo(() => (list ? summarizeRecentGamePlays(list.publications) : null), [list]);
}

/** Test hook: forget the shared list between tests. */
export function resetRecentGamePlaysCache() {
  cached = null;
  inflight = null;
  listeners.clear();
}
