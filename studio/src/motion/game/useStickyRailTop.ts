import { useEffect, type RefObject } from 'react';

const DEFAULT_TOP_OFFSET = 64;
const DEFAULT_BOTTOM_GAP = 24;

export function findScrollContainer(node: HTMLElement): HTMLElement | null {
  let parent = node.parentElement;
  while (parent && parent !== document.documentElement) {
    const overflowY = getComputedStyle(parent).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

/**
 * Bidirectional sticky rail positioning (X / Twitter style).
 *
 * When the side rail is shorter than the scroll viewport, it sticks at `topOffset`.
 * When it is taller than the viewport, scrolling down lets the rail scroll naturally
 * until its bottom reaches `bottomGap` above the viewport edge, then pins there;
 * scrolling back up glides the rail down with the page until its top reaches `topOffset`.
 */
export function useStickyRailTop(
  railRef: RefObject<HTMLElement | null>,
  { topOffset = DEFAULT_TOP_OFFSET, bottomGap = DEFAULT_BOTTOM_GAP, rebindKey }: {
    topOffset?: number;
    bottomGap?: number;
    rebindKey?: unknown;
  } = {},
): void {
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof window === 'undefined') return;

    const scrollContainer = findScrollContainer(rail);
    const readViewportHeight = () => (scrollContainer ? scrollContainer.clientHeight : window.innerHeight);
    const readScrollTop = () => {
      const raw = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
      const scrollHeight = scrollContainer
        ? scrollContainer.scrollHeight
        : document.documentElement.scrollHeight;
      const viewportHeight = readViewportHeight();
      const maxScroll = scrollHeight > viewportHeight ? scrollHeight - viewportHeight : Number.POSITIVE_INFINITY;
      return Math.min(maxScroll, Math.max(0, raw));
    };

    let lastScrollTop = readScrollTop();
    let currentTop = topOffset;
    let appliedValue = '';

    const apply = (value: number) => {
      const next = `${Math.round(value)}px`;
      if (next !== appliedValue) {
        appliedValue = next;
        rail.style.setProperty('--community-rail-top', next);
      }
    };

    const bounds = () => {
      const viewportHeight = readViewportHeight();
      const railHeight = rail.offsetHeight;
      if (viewportHeight <= 0 || railHeight <= 0) return null;
      const maxTop = topOffset;
      const minTop = Math.min(maxTop, viewportHeight - railHeight - bottomGap);
      return { minTop, maxTop };
    };

    const syncBounds = () => {
      const range = bounds();
      if (!range) {
        if (appliedValue) {
          appliedValue = '';
          rail.style.removeProperty('--community-rail-top');
        }
        return;
      }
      currentTop = Math.min(range.maxTop, Math.max(range.minTop, currentTop));
      apply(currentTop);
    };

    const onScroll = () => {
      const nextScrollTop = readScrollTop();
      const dy = nextScrollTop - lastScrollTop;
      if (dy === 0) return;
      lastScrollTop = nextScrollTop;
      const range = bounds();
      if (!range) return;
      if (range.minTop === range.maxTop) {
        currentTop = range.maxTop;
      } else {
        currentTop = Math.min(range.maxTop, Math.max(range.minTop, currentTop - dy));
      }
      apply(currentTop);
    };

    syncBounds();

    const scrollTarget: HTMLElement | Window = scrollContainer ?? window;
    scrollTarget.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', syncBounds, { passive: true });

    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncBounds);
    resizeObserver?.observe(rail);
    if (scrollContainer) resizeObserver?.observe(scrollContainer);

    return () => {
      scrollTarget.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', syncBounds);
      resizeObserver?.disconnect();
      rail.style.removeProperty('--community-rail-top');
    };
  }, [railRef, topOffset, bottomGap, rebindKey]);
}
