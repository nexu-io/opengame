import { useEffect, useRef } from 'react';
import { getV2ActivePageContext, trackV2ElementClicked, trackV2ElementViewed } from './trackingV2';
import { useV2RouteContext } from '../router/V2RouteContext';
import type { V2Studio } from '../../../tracking/v2/enums';

export function ResolutionBarExposure({
  entryId,
  viewKey,
  studio,
}: {
  entryId: string;
  viewKey: string;
  studio?: V2Studio;
}) {
  const routeCtx = useV2RouteContext();
  const reportedRef = useRef(false);

  useEffect(() => {
    if (routeCtx.suppressed || reportedRef.current) return;
    reportedRef.current = true;
    trackV2ElementViewed(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'plan_tier_gate',
        entry_id: entryId,
      },
      { ...(studio ? { studio } : {}), viewKey },
    );
  }, [entryId, routeCtx.page, routeCtx.scene, routeCtx.suppressed, studio, viewKey]);

  return null;
}

export function trackResolutionBarClick(entryId: string, studio?: V2Studio): void {
  const ctx = getV2ActivePageContext();
  trackV2ElementClicked(
    {
      page: ctx?.page ?? 'studio',
      ...(ctx?.scene ? { scene: ctx.scene } : {}),
      area: 'entitlement_gate',
      element: 'upgrade',
      hook_id: 'plan_tier_gate',
      entry_id: entryId,
    },
    studio ? { studio } : undefined,
  );
}
