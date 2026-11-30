import { useEffect, useState } from 'react';
import { isIntegrationInfo, type IntegrationInfo } from '../../../shared/integration';
import { resolvePendingCloudDisklessMode } from '../utils/cloudRuntime';
import { isClientCacheEnabled } from '../utils/clientCacheMode';

const INTEGRATION_CACHE_TTL_MS = 30_000;

let cachedIntegration: { value: IntegrationInfo; expiresAt: number } | null = null;
let inflightIntegration: { promise: Promise<IntegrationInfo>; controller: AbortController; subscribers: number } | null = null;

export function clearIntegrationInfoCache(): void {
  inflightIntegration?.controller.abort();
  inflightIntegration = null;
  cachedIntegration = null;
}

export function prefetchIntegrationInfo(): void {
  if (!isClientCacheEnabled()) return;
  if (cachedIntegration && cachedIntegration.expiresAt > Date.now()) return;
  void subscribeIntegration(false).promise.catch(() => {});
}

async function fetchIntegration(signal: AbortSignal): Promise<IntegrationInfo> {
  const cloud = await resolvePendingCloudDisklessMode();
  const endpoints = cloud
    ? ['/motion-api/account/integration', '/motion-api/integration', '/connect/integration']
    : ['/motion-api/integration', '/connect/integration'];
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, { signal: requestSignal });
      if (!response.ok) continue;
      const value = await response.json() as IntegrationInfo;
      if (isIntegrationInfo(value)) return value;
    } catch {
      requestSignal.throwIfAborted();
    }
  }
  throw new Error('Unavailable');
}

function subscribeIntegration(forceRefresh: boolean): { promise: Promise<IntegrationInfo>; cancel: () => void } {
  const cacheEnabled = isClientCacheEnabled();
  if (!cacheEnabled) {
    const controller = new AbortController();
    return { promise: fetchIntegration(controller.signal), cancel: () => controller.abort() };
  }
  if (!forceRefresh && cachedIntegration && cachedIntegration.expiresAt > Date.now()) {
    return { promise: Promise.resolve(cachedIntegration.value), cancel: () => {} };
  }
  if (forceRefresh || !inflightIntegration) {
    const controller = new AbortController();
    const entry = {
      controller,
      subscribers: 0,
      promise: fetchIntegration(controller.signal).then(value => {
        if (inflightIntegration?.controller === controller && isClientCacheEnabled()) {
          cachedIntegration = { value, expiresAt: Date.now() + INTEGRATION_CACHE_TTL_MS };
        }
        return value;
      }).finally(() => {
        if (inflightIntegration?.controller === controller) inflightIntegration = null;
      }),
    };
    inflightIntegration = entry;
  }
  const active = inflightIntegration!;
  active.subscribers++;
  let cancelled = false;
  return {
    promise: active.promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      active.subscribers = Math.max(0, active.subscribers - 1);
      if (active.subscribers === 0 && inflightIntegration === active) {
        inflightIntegration = null;
        active.controller.abort();
      }
    },
  };
}

export function useIntegrationInfo() {
  const [info, setInfo] = useState<IntegrationInfo | null>(() =>
    isClientCacheEnabled() && cachedIntegration
      ? cachedIntegration.value
      : null,
  );
  const [failed, setFailed] = useState(false), [attempt, retry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const forceRefresh = attempt > 0;
    const staleCached = !forceRefresh && isClientCacheEnabled() ? cachedIntegration?.value ?? null : null;
    if (staleCached) {
      setInfo(staleCached);
    } else if (forceRefresh || !isClientCacheEnabled()) {
      setInfo(null);
    }
    setFailed(false);
    const sub = subscribeIntegration(forceRefresh);
    void sub.promise
      .then(value => { if (!cancelled) setInfo(value); })
      .catch(() => { if (!cancelled && !staleCached) setFailed(true); });
    return () => {
      cancelled = true;
      sub.cancel();
    };
  }, [attempt]);
  return { info, failed, retry: () => retry(value => value + 1) };
}
