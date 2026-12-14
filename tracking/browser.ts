import { createTracker } from './core.ts';
import type { Registry } from './core.ts';

const VISITOR_KEY = 'openmotion.tracking.visitor';
const visitorPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let memoryVisitor: string | undefined;
/** A random UUID kept in this browser's storage; it separates visitors who share one cloud server and carries no account data. */
export function browserVisitorId(): string {
  try {
    const stored = window.localStorage.getItem(VISITOR_KEY);
    if (stored && visitorPattern.test(stored)) return stored;
    const created = crypto.randomUUID();
    window.localStorage.setItem(VISITOR_KEY, created);
    return created;
  } catch {
    return memoryVisitor ??= crypto.randomUUID();
  }
}
export function createBrowserTracking<const R extends Registry>(options: { endpoint: string; registry: R; enabled: boolean; flushIntervalMs?: number; isEnabled?: () => boolean }) {
  const endpoint = new URL(options.endpoint, window.location.href);
  if (endpoint.origin !== window.location.origin || endpoint.username || endpoint.password) throw new Error('SAME_ORIGIN_REQUIRED');
  const context = new URLSearchParams(window.location.search).get('tracking_context');
  if (context && /^[0-9a-f-]{36}$/i.test(context)) endpoint.searchParams.set('context', context);
  const tracking = createTracker({ ...options, entrypoint: 'studio', send: async (events, signal) => {
    try {
      const response = await fetch(endpoint, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ events: events.map(event => ({ ...event, visitor_id: browserVisitorId() })) }), keepalive: true, signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) });
      if (!response.ok) return response.status >= 500 || response.status === 429 ? 'retry' : 'drop';
      const receipt = await response.json() as { enabled?: boolean };
      if (receipt.enabled === false) tracking.setEnabled(false);
      return 'accepted';
    } catch { return 'retry'; }
  } });
  return tracking;
}
