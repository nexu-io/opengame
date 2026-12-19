import { PRICING_CLICK_KEYS, pricingClickId, LANDING_ATTRIBUTION_KEYS, LANDING_UTM_KEYS, parseLandingAttribution, sanitizeLandingAttributionValue, type LandingAttribution } from './landing-attribution.ts';

const STORAGE_KEY = 'openmotion:tracking:landing_attribution';
let memory: LandingAttribution = {};
let pendingStorageWrite = false;

function readStoredAttribution(): LandingAttribution {
  // A failed write leaves the most recent (possibly newer than storage) state in memory.
  if (pendingStorageWrite) return memory;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const record = raw ? JSON.parse(raw) : null;
    const stored: LandingAttribution = {};
    for (const key of LANDING_ATTRIBUTION_KEYS) {
      const value = sanitizeLandingAttributionValue(key, record?.[key]);
      if (value) stored[key] = value;
    }
    return stored;
  } catch {
    return memory;
  }
}

/**
 * Keep explicit landing parameters within this browser tab, across SPA navigation
 * and same-tab authentication redirects. A new UTM touch replaces the UTM group;
 * campaign and context are independently retained until a new value arrives.
 */
export function captureLandingAttribution(): LandingAttribution {
  if (typeof window === 'undefined' || !window.location) return {};
  const incoming = parseLandingAttribution(new URLSearchParams(window.location.search));
  const stored = readStoredAttribution();
  const result = { ...stored, ...incoming };
  if (LANDING_UTM_KEYS.some(key => incoming[key] !== undefined)) {
    for (const key of LANDING_UTM_KEYS) {
      if (incoming[key] === undefined) delete result[key];
    }
  }
  memory = result;
  if (pendingStorageWrite || LANDING_ATTRIBUTION_KEYS.some(key => result[key] !== stored[key])) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(result));
      pendingStorageWrite = false;
    } catch {
      pendingStorageWrite = true;
    }
  }
  return result;
}

export function appendLandingAttribution(
  params: URLSearchParams,
  attribution = captureLandingAttribution(),
): void {
  for (const key of LANDING_ATTRIBUTION_KEYS) {
    const value = sanitizeLandingAttributionValue(key, attribution[key]);
    if (value) params.set(key, value);
  }
}

export function currentTrackingContext(): string | undefined {
  return captureLandingAttribution().tracking_context;
}

function pricingAdsDenied(cookies: string): boolean {
  if (typeof navigator !== 'undefined' && (navigator.doNotTrack === '1' ||
      (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl)) return true;
  if (/(?:^|;\s*)(?:od_ads_opt_out=1|od_ads_consent=(?:denied|0|false))(?:;|$)/.test(cookies)) return true;
  const consent = cookies.match(/(?:^|;\s*)od_consent=([^;]+)/)?.[1];
  if (!consent) return false;
  try {
    const record = JSON.parse(decodeURIComponent(consent));
    const ads = record.ad_user_data ?? record.ads ?? record.marketing;
    return ads === false || ads === 'denied';
  } catch {
    return true;
  }
}

export function applyPricingClickIds(
  target: URLSearchParams,
  incoming: URLSearchParams,
  cookies: string,
): void {
  const denied = pricingAdsDenied(cookies);
  for (const key of PRICING_CLICK_KEYS) {
    const value = !denied && pricingClickId(key, incoming.get(key) ?? target.get(key));
    if (value) target.set(key, value);
    else target.delete(key);
  }
}
