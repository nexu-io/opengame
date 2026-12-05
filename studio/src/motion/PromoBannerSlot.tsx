import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { BlackFridayTopBanner } from './BlackFridayTopBanner';
import type { CreativePage } from './exploreTracking';
import { usePromoBannerCollapsed } from './promoBannerCollapseStore';

const DEFAULT_BANNER_HEIGHT = 44;
const EXPAND_DURATION_MS = 240;
const COLLAPSE_DURATION_MS = 200;
const GLIDE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

function readTranslateY(el: HTMLElement): number {
  const transform = window.getComputedStyle(el).transform;
  if (!transform || transform === 'none') return 0;
  const match3d = transform.match(/^matrix3d\((.+)\)$/);
  if (match3d) {
    const value = Number.parseFloat(match3d[1].split(',')[13] ?? '0');
    return Number.isFinite(value) ? value : 0;
  }
  const match2d = transform.match(/^matrix\((.+)\)$/);
  if (match2d) {
    const value = Number.parseFloat(match2d[1].split(',')[5] ?? '0');
    return Number.isFinite(value) ? value : 0;
  }
  return 0;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Leaf host for the top campaign banner that subscribes locally to `promoBannerCollapseStore`
 * and drives expand/collapse via GPU-composited WAAPI transforms instead of layout-thrashing
 * `grid-template-rows` animations or root `WorkspaceFrame` re-renders.
 */
export const PromoBannerSlot = memo(function PromoBannerSlot({
  visible,
  stageRef,
  stageBodyRef,
  trackingPage,
  onClose,
  onExpire,
}: {
  visible: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  stageBodyRef: RefObject<HTMLDivElement | null>;
  trackingPage: CreativePage;
  onClose: () => void;
  onExpire: () => void;
}) {
  const collapsed = usePromoBannerCollapsed();
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const bannerHeightRef = useRef(DEFAULT_BANNER_HEIGHT);
  const prevVisibleRef = useRef<boolean | null>(null);
  const prevCollapsedRef = useRef<boolean | null>(null);
  const activeAnimsRef = useRef<Animation[]>([]);
  const animGenRef = useRef(0);

  const cancelActiveAnims = () => {
    for (const anim of activeAnimsRef.current) {
      anim.onfinish = null;
      anim.cancel();
    }
    activeAnimsRef.current = [];
  };

  const applySpacerOffset = (active: boolean, height: number) => {
    const spacer = spacerRef.current;
    if (!spacer) return;
    if (active) {
      spacer.style.height = `${height}px`;
      spacer.dataset.bannerOffset = 'true';
    } else {
      spacer.style.height = '0px';
      delete spacer.dataset.bannerOffset;
    }
  };

  // Keep the leaf spacer height synchronized with the banner's measured box without mutating attributes on `.om-app-stage`.
  useEffect(() => {
    const bannerEl = bannerRef.current;
    if (!visible || !bannerEl) return;
    const syncHeight = () => {
      const measured = Math.round(bannerEl.offsetHeight || bannerEl.getBoundingClientRect().height);
      if (measured > 0) {
        bannerHeightRef.current = measured;
        const spacer = spacerRef.current;
        if (spacer?.dataset.bannerOffset === 'true') {
          spacer.style.height = `${measured}px`;
        }
      }
    };
    syncHeight();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(bannerEl);
    return () => observer.disconnect();
  }, [visible]);

  useLayoutEffect(() => {
    const bannerEl = bannerRef.current;
    const spacer = spacerRef.current;
    const stage = stageRef.current ?? bannerEl?.closest<HTMLElement>('.om-app-stage') ?? null;
    const stageBody = stageBodyRef.current ?? stage?.querySelector<HTMLElement>('.om-app-stage-body') ?? null;
    const wasVisible = prevVisibleRef.current;
    const wasCollapsed = prevCollapsedRef.current;
    prevVisibleRef.current = visible;
    prevCollapsedRef.current = collapsed;

    if (!visible || !bannerEl || !spacer) {
      animGenRef.current += 1;
      cancelActiveAnims();
      applySpacerOffset(false, 0);
      return;
    }

    const height = bannerHeightRef.current || DEFAULT_BANNER_HEIGHT;

    const canAnimate = wasVisible === true
      && wasCollapsed !== null
      && wasCollapsed !== collapsed
      && !prefersReducedMotion()
      && typeof bannerEl.animate === 'function'
      && Boolean(stageBody && typeof stageBody.animate === 'function');

    if (!canAnimate || !stageBody) {
      animGenRef.current += 1;
      cancelActiveAnims();
      if (collapsed) {
        applySpacerOffset(false, height);
        bannerEl.dataset.collapsed = 'true';
      } else {
        applySpacerOffset(true, height);
        delete bannerEl.dataset.collapsed;
      }
      return;
    }

    // Read computed transforms ONLY when reversing an active in-flight animation to avoid forced synchronous layout after DOM writes.
    const hasInFlight = activeAnimsRef.current.length > 0;
    const hadOffset = spacer.dataset.bannerOffset === 'true';
    const bannerCurrentlyHidden = bannerEl.dataset.collapsed === 'true';
    const currentBodyY = (hadOffset ? height : 0) + (hasInFlight ? readTranslateY(stageBody) : 0);
    const currentBannerY = bannerCurrentlyHidden ? -height : (hasInFlight ? readTranslateY(bannerEl) : 0);
    const currentBannerOpacity = bannerCurrentlyHidden
      ? 0
      : (hasInFlight ? Number.parseFloat(window.getComputedStyle(bannerEl).opacity || '1') : 1);

    cancelActiveAnims();
    const gen = ++animGenRef.current;

    if (!collapsed) {
      // Expanding (scrolling up): keep stageBody at full 100% height during the GPU glide (zero layout at t=0, zero bottom gap).
      applySpacerOffset(false, height);
      delete bannerEl.dataset.collapsed;

      const startBodyY = Math.min(height, Math.max(0, currentBodyY));
      const startBannerY = Math.min(0, Math.max(-height, currentBannerY));
      const remainingRatio = Math.max(0.25, (height - startBodyY) / Math.max(1, height));
      const duration = Math.round(EXPAND_DURATION_MS * remainingRatio);

      const bannerAnim = bannerEl.animate(
        [
          { transform: `translate3d(0, ${startBannerY}px, 0)`, opacity: Number.isFinite(currentBannerOpacity) ? currentBannerOpacity : 0 },
          { transform: 'translate3d(0, 0, 0)', opacity: 1 },
        ],
        { duration, easing: GLIDE_EASING, fill: 'both' },
      );
      const bodyAnim = stageBody.animate(
        [
          { transform: `translate3d(0, ${startBodyY}px, 0)` },
          { transform: `translate3d(0, ${height}px, 0)` },
        ],
        { duration, easing: GLIDE_EASING, fill: 'both' },
      );
      activeAnimsRef.current = [bannerAnim, bodyAnim];
      bodyAnim.onfinish = () => {
        if (animGenRef.current !== gen) return;
        // Commit resting leaf spacer height and clear transform in the same turn so top stays at exact y=height with transform: none.
        applySpacerOffset(true, height);
        bannerAnim.cancel();
        bodyAnim.cancel();
        activeAnimsRef.current = [];
      };
      void bannerAnim.finished.catch(() => {});
      void bodyAnim.finished.catch(() => {});
      return;
    }

    // Collapsing (scrolling down): clear top spacer once so stageBody fills 100% height (zero bottom gap), then GPU-glide up.
    applySpacerOffset(false, height);
    delete bannerEl.dataset.collapsed;

    const startBodyY = Math.min(height, Math.max(0, currentBodyY));
    const startBannerY = Math.min(0, Math.max(-height, currentBannerY));
    const remainingRatio = Math.max(0.25, startBodyY / Math.max(1, height));
    const duration = Math.round(COLLAPSE_DURATION_MS * remainingRatio);

    const bannerAnim = bannerEl.animate(
      [
        { transform: `translate3d(0, ${startBannerY}px, 0)`, opacity: Number.isFinite(currentBannerOpacity) ? currentBannerOpacity : 1 },
        { transform: `translate3d(0, ${-height}px, 0)`, opacity: 0 },
      ],
      { duration, easing: GLIDE_EASING, fill: 'both' },
    );
    const bodyAnim = stageBody.animate(
      [
        { transform: `translate3d(0, ${startBodyY}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      { duration, easing: GLIDE_EASING, fill: 'both' },
    );
    activeAnimsRef.current = [bannerAnim, bodyAnim];
    bodyAnim.onfinish = () => {
      if (animGenRef.current !== gen) return;
      bannerEl.dataset.collapsed = 'true';
      bannerAnim.cancel();
      bodyAnim.cancel();
      activeAnimsRef.current = [];
    };
    void bannerAnim.finished.catch(() => {});
    void bodyAnim.finished.catch(() => {});
  }, [collapsed, stageBodyRef, stageRef, visible]);

  useEffect(() => () => {
    animGenRef.current += 1;
    cancelActiveAnims();
  }, []);

  if (!visible) return null;

  return (
    <>
      <div ref={spacerRef} className="om-bf-banner-spacer" aria-hidden="true" />
      <div
        ref={bannerRef}
        className="om-bf-banner-collapse"
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        <BlackFridayTopBanner trackingPage={trackingPage} onClose={onClose} onExpire={onExpire} />
      </div>
    </>
  );
});
