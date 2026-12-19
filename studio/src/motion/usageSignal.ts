import { useEffect, useRef } from 'react';

/** Fired after an action that spends credits was accepted or finished, so the header quota can be read again. */
export const USAGE_CHANGED_EVENT = 'motion:usage-changed';
/** Bursts of usage signals (a batch of generations, a run that ends right after it starts) collapse into one read. */
export const USAGE_REFRESH_DELAY_MS = 800;

type JobState = { id: string; state: string };
const pending = (state: string | undefined) => state === 'queued' || state === 'running';

/** True when a generation that was queued or running in `previous` has now settled (completed, failed or cancelled). */
export function generationsSettled(previous: readonly JobState[], next: readonly JobState[]): boolean {
  const before = new Map(previous.map(job => [job.id, job.state]));
  return next.some(job => pending(before.get(job.id)) && !pending(job.state));
}

const SETTLE_WATCH_INTERVAL_MS = 3000;
const SETTLE_WATCH_LIMIT_MS = 30 * 60 * 1000;

/**
 * Keeps checking generations that are still queued or running after the view that polled them closed,
 * and signals usage as each one settles. A job missing from a read stays watched (lists are capped),
 * and the watch ends after 30 minutes at most.
 */
export function watchGenerationsUntilSettled(ids: readonly string[], readJobs: () => Promise<readonly JobState[]>): void {
  const watching = new Set(ids);
  if (!watching.size || typeof window === 'undefined') return;
  const started = Date.now();
  const tick = async () => {
    try {
      const listed = new Map((await readJobs()).map(job => [job.id, job.state]));
      let settled = false;
      for (const id of [...watching]) {
        const state = listed.get(id);
        if (state === undefined || pending(state)) continue;
        watching.delete(id);
        settled = true;
      }
      if (settled) notifyUsageChanged();
    } catch { /* try again on the next tick */ }
    if (watching.size && Date.now() - started < SETTLE_WATCH_LIMIT_MS) setTimeout(tick, SETTLE_WATCH_INTERVAL_MS);
  };
  setTimeout(tick, SETTLE_WATCH_INTERVAL_MS);
}

export function notifyUsageChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(USAGE_CHANGED_EVENT));
}

/**
 * Calls `refresh` once, shortly after the last usage signal, while `enabled`.
 * The caller decides what a refresh reads (the header asks for billing so quota and balance are current).
 */
export function useUsageRefresh(enabled: boolean, refresh: () => unknown, delayMs = USAGE_REFRESH_DELAY_MS): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onUsage = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void latest.current(); }, delayMs);
    };
    window.addEventListener(USAGE_CHANGED_EVENT, onUsage);
    return () => {
      window.removeEventListener(USAGE_CHANGED_EVENT, onUsage);
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, delayMs]);
}
