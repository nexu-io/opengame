import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { preconnect } from 'react-dom';
import { findScrollContainer } from '../../utils/scrollActivity';
import { gamePreviewUrl } from './gamePreviewUrl';

export const VIEWPORT_AUTOPLAY_DELAY_MS = 180;
export const VIEWPORT_AFTER_SCROLL_DELAY_MS = 120;
export const VIEWPORT_STAGGER_STEP_MS = 60;
/** Snappier than the global 160ms scrollActivity settle so post-scroll preview waves start without feeling sluggish. */
export const VIEWPORT_PREVIEW_SCROLL_SETTLE_MS = 80;
export const HOVER_AUTOPLAY_DELAY_MS = 60;
export const MAX_CONCURRENT_PREVIEWS = 12;

const PREVIEW_CDN_ORIGIN = 'https://releases.open-design.ai';
let previewOriginWarmed = false;

function warmPreviewOrigin() {
  if (previewOriginWarmed || typeof document === 'undefined') return;
  previewOriginWarmed = true;
  try {
    preconnect(PREVIEW_CDN_ORIGIN, { crossOrigin: 'anonymous' });
  } catch {
    // Ignore in synthetic test environments without React DOM preconnect support.
  }
}

function gameCardAt(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-game-preview-id]') : null;
}

function reducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface UseGameCardPreviewsOptions {
  containerRef: RefObject<HTMLElement | null>;
  active?: boolean;
  observeKey: unknown;
  initialAutoplayDelayMs?: number;
  afterScrollDelayMs?: number;
  staggerStepMs?: number;
  scrollSettleMs?: number;
  hoverDelayMs?: number;
  maxConcurrent?: number;
}

/**
 * Coordinates silent, zero-spinner gameplay clip playback across visible game cards:
 * - Cascades visible cards along the user's scroll direction after a brief settle so clips play right away without scroll thrash.
 * - Immediately prioritizes the hovered card so hovering any playable template starts silently with minimal delay.
 * - Releases off-screen videos, pauses when the tab is hidden, and respects `prefers-reduced-motion`.
 */
export function useGameCardPreviews({
  containerRef,
  active = true,
  observeKey,
  initialAutoplayDelayMs = VIEWPORT_AUTOPLAY_DELAY_MS,
  afterScrollDelayMs = VIEWPORT_AFTER_SCROLL_DELAY_MS,
  staggerStepMs = VIEWPORT_STAGGER_STEP_MS,
  scrollSettleMs = VIEWPORT_PREVIEW_SCROLL_SETTLE_MS,
  hoverDelayMs = HOVER_AUTOPLAY_DELAY_MS,
  maxConcurrent = MAX_CONCURRENT_PREVIEWS,
}: UseGameCardPreviewsOptions) {
  const [hoveredPreviewId, setHoveredPreviewId] = useState<string>();
  const [viewportPreviewIds, setViewportPreviewIds] = useState<string[]>([]);
  const [observeGeneration, setObserveGeneration] = useState(0);

  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const hoveredId = useRef<string | undefined>(undefined);
  const hoverTimer = useRef<number | undefined>(undefined);
  const visibleRatios = useRef<Map<string, number>>(new Map());
  const visibleElements = useRef<Map<string, HTMLElement>>(new Map());
  const readyViewportIds = useRef<Set<string>>(new Set());
  const dwellTimers = useRef<Map<string, number>>(new Map());
  const dwellTargetTimes = useRef<Map<string, number>>(new Map());
  const scrollSettleTimer = useRef<number | undefined>(undefined);
  const scrollDirection = useRef<'down' | 'up'>('down');
  const lastScrollTop = useRef(0);

  useEffect(() => {
    if (active && !reducedMotion()) {
      warmPreviewOrigin();
    }
  }, [active]);

  const clearDwellTimer = useCallback((id: string) => {
    const timer = dwellTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      dwellTimers.current.delete(id);
    }
    dwellTargetTimes.current.delete(id);
  }, []);

  const clearPendingDwellTimers = useCallback(() => {
    for (const timer of dwellTimers.current.values()) window.clearTimeout(timer);
    dwellTimers.current.clear();
    dwellTargetTimes.current.clear();
  }, []);

  const clearAllViewportPreviews = useCallback(() => {
    window.clearTimeout(scrollSettleTimer.current);
    scrollSettleTimer.current = undefined;
    clearPendingDwellTimers();
    readyViewportIds.current.clear();
    visibleRatios.current.clear();
    visibleElements.current.clear();
    setViewportPreviewIds(prev => (prev.length ? [] : prev));
  }, [clearPendingDwellTimers]);

  const syncViewportPreviews = useCallback(() => {
    if (!active || document.hidden || reducedMotion()) {
      setViewportPreviewIds(prev => (prev.length ? [] : prev));
      return;
    }
    const ordered = [...readyViewportIds.current]
      .filter(id => (visibleRatios.current.get(id) ?? 0) >= 0.15 && Boolean(gamePreviewUrl(id)))
      .sort((a, b) => (visibleRatios.current.get(b) ?? 0) - (visibleRatios.current.get(a) ?? 0))
      .slice(0, maxConcurrent);
    setViewportPreviewIds(prev => (
      prev.length === ordered.length && prev.every((id, idx) => id === ordered[idx]) ? prev : ordered
    ));
  }, [active, maxConcurrent]);

  const stopPreview = useCallback(() => {
    hoveredId.current = undefined;
    window.clearTimeout(hoverTimer.current);
    setHoveredPreviewId(undefined);
  }, []);

  const resetHover = useCallback(() => {
    pointer.current = undefined;
    stopPreview();
  }, [stopPreview]);

  const syncHoveredCard = useCallback((card: HTMLElement | null) => {
    const id = card && containerRef.current?.contains(card) ? card.dataset.gamePreviewId : undefined;
    if (id === hoveredId.current) return;
    stopPreview();
    if (!active || !id || !gamePreviewUrl(id) || document.hidden || reducedMotion()) return;
    hoveredId.current = id;
    hoverTimer.current = window.setTimeout(() => {
      if (containerRef.current?.contains(card)) setHoveredPreviewId(id);
    }, hoverDelayMs);
  }, [active, containerRef, hoverDelayMs, stopPreview]);

  const rememberPointer = useCallback((event: PointerEvent) => {
    if (event.pointerType === 'touch') return false;
    pointer.current = { x: event.clientX, y: event.clientY };
    return true;
  }, []);

  useEffect(() => {
    if (!active) {
      resetHover();
      clearAllViewportPreviews();
      return;
    }
    let scrollFrame: number | undefined;
    const checkAfterScroll = () => {
      if (scrollFrame !== undefined || !pointer.current) return;
      // Scrolling can move cards under a stationary pointer without a pointer event.
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = undefined;
        const position = pointer.current;
        if (position) syncHoveredCard(gameCardAt(document.elementFromPoint(position.x, position.y)));
      });
    };
    const handleVisibility = () => {
      if (document.hidden) {
        resetHover();
        clearAllViewportPreviews();
      } else {
        setObserveGeneration(gen => gen + 1);
      }
    };
    const handleBlur = () => {
      resetHover();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('scroll', checkAfterScroll, true);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.clearTimeout(hoverTimer.current);
      if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('scroll', checkAfterScroll, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [active, clearAllViewportPreviews, resetHover, syncHoveredCard]);

  useEffect(() => {
    const container = containerRef.current;
    if (!active || !container || typeof IntersectionObserver === 'undefined') {
      clearAllViewportPreviews();
      return;
    }
    const scrollRoot = findScrollContainer(container);
    const readScrollTop = () => (scrollRoot ? scrollRoot.scrollTop : window.scrollY);
    lastScrollTop.current = readScrollTop();

    const scheduleCascade = (
      candidates: Array<{ id: string; top: number; left: number }>,
      baseDelayMs: number,
    ) => {
      if (!candidates.length || !active || document.hidden || reducedMotion()) return;
      const goingUp = scrollDirection.current === 'up';
      candidates.sort((a, b) => {
        const rowA = Math.round(a.top / 90);
        const rowB = Math.round(b.top / 90);
        if (rowA !== rowB) return goingUp ? rowB - rowA : rowA - rowB;
        return a.left - b.left;
      });

      const now = Date.now();
      let tailTime = 0;
      for (const t of dwellTargetTimes.current.values()) {
        if (t > tailTime) tailTime = t;
      }

      for (const { id } of candidates) {
        const minStart = now + baseDelayMs;
        const targetTime = tailTime > 0 ? Math.max(minStart, tailTime + staggerStepMs) : minStart;
        tailTime = targetTime;
        const delay = Math.max(0, targetTime - now);
        dwellTargetTimes.current.set(id, targetTime);
        const timer = window.setTimeout(() => {
          dwellTimers.current.delete(id);
          dwellTargetTimes.current.delete(id);
          if ((visibleRatios.current.get(id) ?? 0) >= 0.2 && !document.hidden && !reducedMotion()) {
            readyViewportIds.current.add(id);
            syncViewportPreviews();
          }
        }, delay);
        dwellTimers.current.set(id, timer);
      }
    };

    const trackScroll = () => {
      const next = readScrollTop();
      const delta = next - lastScrollTop.current;
      if (Math.abs(delta) >= 2) {
        scrollDirection.current = delta > 0 ? 'down' : 'up';
        lastScrollTop.current = next;
      }
      // Pause scheduling new cards while momentum-scrolling so fast scrolls never waste bandwidth;
      // once scrolling settles, cascade all resting unstarted cards cleanly in scroll direction.
      clearPendingDwellTimers();
      window.clearTimeout(scrollSettleTimer.current);
      scrollSettleTimer.current = window.setTimeout(() => {
        scrollSettleTimer.current = undefined;
        const resting: Array<{ id: string; top: number; left: number }> = [];
        for (const [id, ratio] of visibleRatios.current.entries()) {
          if (ratio < 0.2 || readyViewportIds.current.has(id) || dwellTimers.current.has(id)) continue;
          const el = visibleElements.current.get(id);
          if (!el || !container.contains(el)) continue;
          const rect = el.getBoundingClientRect();
          resting.push({ id, top: rect.top, left: rect.left });
        }
        scheduleCascade(resting, afterScrollDelayMs);
      }, scrollSettleMs);
    };
    const scrollTarget: EventTarget = scrollRoot ?? window;
    scrollTarget.addEventListener('scroll', trackScroll, { passive: true });

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-game-preview-id]'));
    const validIds = new Set(cards.map(el => el.dataset.gamePreviewId).filter((id): id is string => Boolean(id)));
    for (const id of [...dwellTimers.current.keys()]) {
      if (!validIds.has(id)) clearDwellTimer(id);
    }
    for (const id of [...readyViewportIds.current]) {
      if (!validIds.has(id)) readyViewportIds.current.delete(id);
    }
    for (const id of [...visibleRatios.current.keys()]) {
      if (!validIds.has(id)) {
        visibleRatios.current.delete(id);
        visibleElements.current.delete(id);
      }
    }

    const observer = new IntersectionObserver(entries => {
      if (!active || document.hidden || reducedMotion()) {
        clearAllViewportPreviews();
        return;
      }
      let dirty = false;
      const newlyEntered: Array<{ id: string; top: number; left: number }> = [];
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const id = el.dataset.gamePreviewId;
        if (!id || !gamePreviewUrl(id)) continue;
        const visible = entry.isIntersecting && entry.intersectionRatio >= 0.2;
        if (visible) {
          visibleRatios.current.set(id, entry.intersectionRatio);
          visibleElements.current.set(id, el);
          if (!readyViewportIds.current.has(id) && !dwellTimers.current.has(id)) {
            const rect = entry.boundingClientRect ?? el.getBoundingClientRect();
            newlyEntered.push({ id, top: rect.top, left: rect.left });
          } else if (readyViewportIds.current.has(id)) {
            dirty = true;
          }
        } else {
          visibleRatios.current.delete(id);
          visibleElements.current.delete(id);
          clearDwellTimer(id);
          if (readyViewportIds.current.delete(id)) dirty = true;
        }
      }

      // If the user is actively scrolling, defer to scrollSettleTimer so the resting viewport cascades cleanly as one wave.
      if (newlyEntered.length && scrollSettleTimer.current === undefined) {
        scheduleCascade(newlyEntered, initialAutoplayDelayMs);
      }

      if (dirty) syncViewportPreviews();
    }, { root: scrollRoot, threshold: [0, 0.2, 0.5] });

    for (const card of cards) {
      const id = card.dataset.gamePreviewId;
      if (id && gamePreviewUrl(id)) observer.observe(card);
    }

    return () => {
      observer.disconnect();
      scrollTarget.removeEventListener('scroll', trackScroll);
      window.clearTimeout(scrollSettleTimer.current);
      scrollSettleTimer.current = undefined;
    };
  }, [
    active,
    afterScrollDelayMs,
    clearAllViewportPreviews,
    clearDwellTimer,
    clearPendingDwellTimers,
    containerRef,
    initialAutoplayDelayMs,
    observeGeneration,
    observeKey,
    scrollSettleMs,
    staggerStepMs,
    syncViewportPreviews,
  ]);

  const activePreviewSet = useMemo(() => {
    const next = new Set<string>();
    if (hoveredPreviewId) next.add(hoveredPreviewId);
    for (const id of viewportPreviewIds) {
      if (next.size >= maxConcurrent) break;
      next.add(id);
    }
    return next;
  }, [hoveredPreviewId, maxConcurrent, viewportPreviewIds]);

  const pointerHandlers = useMemo(() => ({
    onPointerOver: (event: PointerEvent) => {
      if (rememberPointer(event)) syncHoveredCard(gameCardAt(event.target));
    },
    onPointerMove: rememberPointer,
    onPointerOut: (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) {
        syncHoveredCard(gameCardAt(next));
      } else {
        resetHover();
      }
    },
    onPointerCancel: resetHover,
    onClickCapture: resetHover,
  }), [rememberPointer, resetHover, syncHoveredCard]);

  return { activePreviewSet, pointerHandlers };
}
