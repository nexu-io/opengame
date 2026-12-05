import { useSyncExternalStore } from 'react';

let promoBannerCollapsed = false;
const listeners = new Set<() => void>();

export function getPromoBannerCollapsed(): boolean {
  return promoBannerCollapsed;
}

export function setPromoBannerCollapsed(collapsed: boolean): void {
  const next = Boolean(collapsed);
  if (promoBannerCollapsed === next) return;
  promoBannerCollapsed = next;
  for (const listener of listeners) listener();
}

export function subscribePromoBannerCollapsed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePromoBannerCollapsed(): boolean {
  return useSyncExternalStore(
    subscribePromoBannerCollapsed,
    getPromoBannerCollapsed,
    getPromoBannerCollapsed,
  );
}

/** Test helper: reset module-level collapse state between test runs. */
export function resetPromoBannerCollapsedForTests(): void {
  promoBannerCollapsed = false;
}
