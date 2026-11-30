import { readWorkspacePage } from './workspacePageRouting';
import { resolveNavTrackingPage } from '../router/routeRegistry';
import { Suspense, lazy, useEffect, useState } from 'react';
import { cancelAuthPendingIntent } from './authRecoveryStore';
import {
  consumeExternalCheckoutPending,
  entitlementAttributionFields,
  subscribeEntitlementModal,
  type EntitlementModalRequest,
} from './entitlementModalBus';
import { gatewayRequest } from './gatewayClient';
import { notifyProvidersChanged } from './useProviderDirectory';

const LazyEntitlementPromoModal = lazy(() =>
  import('./EntitlementPromoModal').then(mod => ({ default: mod.EntitlementPromoModal })),
);

/**
 * Lightweight global host mounted in WorkspaceFrame:
 * 1. Lazily mounts U1 EntitlementPromoModal only when triggered (zero initial bundle overhead).
 * 2. Refreshes account billing & provider directory whenever the user returns to the window
 *    after clicking an external Pricing / Upgrade / Black Friday link.
 */
export function EntitlementModalHost() {
  const [request, setRequest] = useState<EntitlementModalRequest | null>(null);

  useEffect(() => {
    return subscribeEntitlementModal(next => setRequest(next));
  }, []);

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      const pending = consumeExternalCheckoutPending();
      if (!pending) return;
      void (async () => {
        const reportRefresh = (outcome: 'success' | 'failure', planAfter?: string) => {
          if (typeof window === 'undefined') return;
          const attr = entitlementAttributionFields(pending.attribution);
          const route = readWorkspacePage(location.search, location.hash, location.pathname);
          const pageName = resolveNavTrackingPage(route, { templatesPage: route.templates, standaloneMcp: route.settings === 'mcp' && !route.mcpInSettings });
          void import('./tracking').then(({ trackMotion }) => trackMotion('entitlement_refresh_result', {
            page_name: pageName,
            plan_changed: Boolean(attr.user_plan && planAfter && attr.user_plan !== planAfter),
            outcome,
            ...(pending.hookId ? { hook_id: pending.hookId } : {}),
            ...(pending.entryId ? { entry_id: pending.entryId } : {}),
            ...(attr.studio_id ? { studio_id: attr.studio_id } : {}),
            ...(attr.modality ? { modality: attr.modality } : {}),
          }));
        };
        try {
          const summary = await gatewayRequest<{
            plan?: string | null;
            billingUnavailable?: boolean;
            billing?: { plan?: string | null; unavailable?: boolean } | null;
          }>('account/summary?refresh=true');
          notifyProvidersChanged();
          window.dispatchEvent(new Event('motion:account-changed'));
          const unavailable = Boolean(summary?.billing?.unavailable || summary?.billingUnavailable);
          const rawPlan = summary?.plan ?? summary?.billing?.plan;
          const normalized = typeof rawPlan === 'string' && rawPlan.trim()
            ? rawPlan.trim().toLowerCase().replace(/\s+/g, '_')
            : undefined;
          const isPlaceholder = !normalized || normalized === 'cloud' || normalized === 'unknown';
          if (unavailable || isPlaceholder) {
            reportRefresh('failure');
          } else {
            reportRefresh('success', normalized);
          }
        } catch {
          reportRefresh('failure');
        }
      })();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, []);

  if (!request) return null;

  return (
    <Suspense fallback={null}>
      <LazyEntitlementPromoModal
        open
        mode={request.mode}
        hookId={request.hookId}
        entryId={request.entryId}
        attribution={request.attribution}
        returnTo={request.returnTo}
        onClose={() => {
          // Dismissing the guest sign-in prompt cancels the login intent saved by the click.
          if (request.mode === 'guest') cancelAuthPendingIntent();
          setRequest(null);
        }}
      />
    </Suspense>
  );
}
