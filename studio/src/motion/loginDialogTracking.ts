import { normalizeHookId } from '../../../tracking/v2/contract.ts';
import type { ResolvedV2RouteContext } from '../router/V2RouteContext';
import { templateTrackingIds } from './entitlementAttribution';
import type { EntitlementAttributionContext, EntitlementHookId } from './entitlementModalBus';
import { trackV2ElementClicked, trackV2ElementViewed } from './trackingV2';

export type LoginDialogClick =
  | ['signin_method', 'google' | 'github' | 'apple' | 'email']
  | ['dismiss', 'close_button' | 'escape_key']
  | ['signin_page'];
export type LoginDialogView = 'signin_password' | 'signin_code' | 'signin_profile' | 'signin_page_handoff';

/**
 * Report progress inside the sign-in dialog. The shared entry_id joins these steps to
 * the dialog exposure and to `signin_finished`. Never pass form values here.
 */
export function loginDialogTracking(
  hookId: EntitlementHookId, entryId: string | undefined,
  attribution: EntitlementAttributionContext | undefined, routeCtx: ResolvedV2RouteContext,
) {
  const props = {
    page: routeCtx.page,
    ...(routeCtx.scene && { scene: routeCtx.scene }),
    area: 'entitlement_gate',
    hook_id: normalizeHookId(hookId),
    ...(entryId && { entry_id: entryId }),
    ...templateTrackingIds(attribution),
  };
  const context = {
    studio: attribution?.studioId ?? routeCtx.studio,
    ...(attribution?.workType && { workType: attribution.workType }),
  };
  return {
    clicked(...[element, option]: LoginDialogClick) {
      trackV2ElementClicked({ ...props, element, ...(option && { option_value: option }) }, context);
    },
    viewed(element: LoginDialogView) {
      trackV2ElementViewed({ ...props, element }, { ...context, viewKey: `login_dialog:${entryId}:${element}` });
    },
  };
}
