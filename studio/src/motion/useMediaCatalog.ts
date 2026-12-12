import { useCallback, useEffect, useRef, useState } from 'react';
import { gatewayRequest, invalidateGatewayCache, loadGateway } from './gatewayClient';
import { getFreshCachedGateway, peekCachedMediaGateway } from './gatewayCache';
import {
  getCachedCloudDisklessMode,
  isCloudDisklessModeProbePending,
  isKnownCloudGuest,
  resolvePendingCloudDisklessMode,
} from '../utils/cloudRuntime';

const ACCOUNT_PLAN_REFRESH_TIMEOUT_MS = 8_000;

let pendingAccountCatalog: ReturnType<typeof loadGateway> | undefined;
function resolveAccountCatalog() {
  // The navigation menu and the generation panel can open against the same cold account.
  pendingAccountCatalog ??= (async () => {
    const cloud = getCachedCloudDisklessMode()
      || (isCloudDisklessModeProbePending() && await resolvePendingCloudDisklessMode());
    if (cloud && isKnownCloudGuest()) {
      return loadGateway();
    }
    await gatewayRequest(
      cloud ? 'account/summary?refresh=true' : 'settings/account?refresh=true',
      'GET',
      undefined,
      {
        timeoutMs: ACCOUNT_PLAN_REFRESH_TIMEOUT_MS,
        ...(cloud ? { suppressAuthRecovery: true } : {}),
      },
    );
    invalidateGatewayCache();
    return loadGateway();
  })().finally(() => { pendingAccountCatalog = undefined; });
  return pendingAccountCatalog;
}

/** Both navigation and generation read the executable gateway catalog. */
export function useMediaCatalog(active: boolean, resolveAccountPlan = false) {
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadGateway>> | undefined>(() =>
    active ? peekCachedMediaGateway() : undefined,
  );
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);
  // Marks the single reload that follows `motion:account-changed`, so that reload also resolves
  // the new account's plan instead of publishing the catalog without it.
  const accountChanged = useRef(false);
  const refreshRequested = useRef(false);
  const retry = useCallback(() => {
    sequence.current++;
    refreshRequested.current = true;
    setCatalog(undefined);
    setFailed(false);
    setAttempt(value => value + 1);
  }, []);
  const reloadAccount = useCallback(() => {
    // A sign-in or in-place sign-out changes the account behind the same gateway catalog, so the
    // panel reloads instead of showing the guest or previous user's models, providers and billing.
    accountChanged.current = true;
    retry();
  }, [retry]);
  useEffect(() => {
    window.addEventListener('motion:gateway-changed', retry);
    window.addEventListener('motion:account-changed', reloadAccount);
    return () => {
      window.removeEventListener('motion:gateway-changed', retry);
      window.removeEventListener('motion:account-changed', reloadAccount);
    };
  }, [retry, reloadAccount]);
  useEffect(() => {
    setFailed(false);
    if (!active) {
      setCatalog(undefined);
      return;
    }
    const cached = attempt === 0 ? peekCachedMediaGateway() : undefined;
    if (cached) {
      setCatalog(cached);
    } else {
      setCatalog(undefined);
    }
    let refreshTimer: number | undefined;
    const request = ++sequence.current;
    const fetchCatalog = (allowFollowUp: boolean) => {
      void loadGateway(refreshRequested.current ? { refresh: true } : undefined).then(async value => {
        if (sequence.current !== request) return;
        // Resolve a restored sign-in before choosing a default provider. An account change must
        // never publish available account models with unknown billing either: that drops the
        // sign-in and upgrade guidance, which owns the plan resolution of the new account.
        // The gateway reports 'unknown' or omits the hint while billing has not been read yet.
        const resolvePlan = resolveAccountPlan || accountChanged.current;
        accountChanged.current = false;
        refreshRequested.current = false;
        const needsPlan = resolvePlan
          && !isKnownCloudGuest()
          && value.status.providers.some(provider =>
            provider.id === 'account' && provider.available
            && provider.mediaEntitlement !== 'included' && provider.mediaEntitlement !== 'not-included');
        // If billing is unreachable, the original catalog still offers the available providers.
        const resolved = needsPlan ? await resolveAccountCatalog().catch(() => value) : value;
        if (sequence.current !== request) return;
        setCatalog(resolved);
        setFailed(false);
        // If the backend returned cached rows while refreshing Cloud models in the background,
        // re-read once shortly after so open pickers pick up removed or added models without reloading.
        if (allowFollowUp && resolved.catalogRefreshing && typeof window !== 'undefined') {
          refreshTimer = window.setTimeout(() => {
            if (sequence.current !== request) return;
            invalidateGatewayCache();
            fetchCatalog(false);
          }, 1500);
        }
      })
        .catch(() => {
          if (sequence.current === request && !cached) setFailed(true);
        });
    };
    fetchCatalog(true);
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!getFreshCachedGateway()) {
        refreshRequested.current = true;
        fetchCatalog(true);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onResume);
      document.addEventListener('visibilitychange', onResume);
    }
    return () => {
      sequence.current++;
      if (refreshTimer !== undefined && typeof window !== 'undefined') window.clearTimeout(refreshTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onResume);
        document.removeEventListener('visibilitychange', onResume);
      }
    };
  }, [active, attempt, resolveAccountPlan]);
  return { catalog, failed, retry };
}
