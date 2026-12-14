import { getGameHost } from "../binding.ts";
import type { GameHost } from "../types.ts";
import { storageOwner } from "./keys.ts";

type Scope = "public" | "private";
type Cache = Map<string, { expires: number; data: unknown }>;
const caches = new WeakMap<GameHost["account"], Record<Scope, Cache>>();
// The catalogue and Super Agent subscribe once at module evaluation, across remounts.
const listeners = new Set<() => void>();
let epoch = 0;

function notifyInvalidation() {
  epoch++;
  const snapshot = Array.from(listeners);
  for (const listener of snapshot) {
    try { listener(); }
    catch (error) { console.error("Game cache invalidation listener failed", error); }
  }
}

export function installCache(account: GameHost["account"], signal: AbortSignal) {
  const cache = { public: new Map(), private: new Map() };
  caches.set(account, cache);
  notifyInvalidation();
  let owner = account.owner();
  const invalidate = () => {
    if (owner === account.owner()) return;
    owner = account.owner();
    cache.private.clear();
    notifyInvalidation();
  };
  const off = account.subscribe(invalidate);
  signal.addEventListener("abort", () => {
    off();
    caches.delete(account);
    notifyInvalidation();
  }, { once: true });
}

export const getPrivateCacheEpoch = () => epoch;
export const getPrivateSwrIdentity = () => storageOwner(getGameHost().account);
export const subscribePrivateAccountChanged = (listener: () => void) => getGameHost().account.subscribe(listener);

export function subscribePrivateCacheInvalidation(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function cacheFor(scope: Scope) {
  const { account } = getGameHost();
  if (scope === "private" && !account.owner()) return;
  return caches.get(account)?.[scope];
}

export function readSwrCache<T>(scope: Scope, key: string): T | null {
  const cache = cacheFor(scope);
  const entry = cache?.get(key);
  if (!entry) return null;
  if (entry.expires > Date.now()) return entry.data as T;
  cache?.delete(key);
  return null;
}

export function writeSwrCache<T>(scope: Scope, key: string, data: T, ttlMs = (scope === "public" ? 24 : 12) * 3600000) {
  cacheFor(scope)?.set(key, { data, expires: Date.now() + Math.max(1000, ttlMs) });
}
