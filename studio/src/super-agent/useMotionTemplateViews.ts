import { useEffect, type RefObject } from 'react';
import { sanitizeV2EntityId } from '../../../tracking/v2/contract';
import { trackV2ElementViewed } from '../motion/trackingV2';
import type { ResolvedV2RouteContext } from '../router/V2RouteContext';
import type { ShowcaseResource } from './motionShowcaseResources';

export function useMotionTemplateViews(
  showcaseSectionRef: RefObject<HTMLElement | null>,
  routeCtx: ResolvedV2RouteContext,
  enabled: boolean,
  resourceItems: readonly ShowcaseResource[],
  visibleCount: number,
) {
  useEffect(() => {
    const root = showcaseSectionRef.current;
    if (!root || !enabled || routeCtx.suppressed
      || typeof IntersectionObserver === 'undefined') return;
    let observer: IntersectionObserver | undefined;
    const refresh = () => {
      observer?.disconnect();
      observer = undefined;
      if (document.hidden) return;
      observer = new IntersectionObserver((entries, source) => {
        if (observer !== source || document.hidden) return;
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
          const templateId = sanitizeV2EntityId(entry.target.getAttribute('data-motion-template'));
          if (!templateId) continue;
          trackV2ElementViewed({
            page: routeCtx.page, scene: routeCtx.scene, area: 'motion_composer', element: 'template',
            template_id: templateId, position: Number(entry.target.getAttribute('data-motion-position')),
          }, { studio: routeCtx.studio });
        }
      }, { threshold: 0.5 });
      for (const card of root.querySelectorAll('[data-motion-template]')) observer.observe(card);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      observer?.disconnect();
      observer = undefined;
    };
  }, [enabled, showcaseSectionRef, resourceItems, visibleCount,
    routeCtx.suppressed, routeCtx.page, routeCtx.scene, routeCtx.studio]);
}
