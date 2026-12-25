import { isTrackingV2OptedOut } from './trackingV2';

export const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid', 'twclid', 'fbclid'] as const;

function isDenied(flag: unknown): boolean {
  return flag === false || flag === 0 || (typeof flag === 'string' && /^(?:denied|false|0)$/i.test(flag.trim()));
}

function placementAdsDenied(cookies: string): boolean {
  if (isTrackingV2OptedOut()) return true;
  for (const cookie of cookies.split(';')) {
    const value = cookie.trim();
    if (/^(?:od_ads_opt_out=1|od_ads_consent=(?:denied|0|false))$/i.test(value)) return true;
    if (!value.startsWith('od_consent=')) continue;
    try {
      const consent = JSON.parse(decodeURIComponent(value.slice('od_consent='.length)));
      if (!consent || typeof consent !== 'object' || Array.isArray(consent)) return true;
      if ([consent.ad_user_data, consent.ads, consent.marketing, consent.purposes?.ads].some(isDenied)) return true;
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof URIError) return true;
      throw error;
    }
  }
  return false;
}

// Apply after CMS and fallback merging, and again at activation if consent has changed.
export function filterPlacementClickIds(href: string, currentUrl: string, cookies: string): string {
  if (!href || href === '#' || !placementAdsDenied(cookies)) return href;
  try {
    const target = new URL(href, currentUrl);
    if (!CLICK_ID_KEYS.some(key => target.searchParams.has(key))) return href;
    for (const key of CLICK_ID_KEYS) target.searchParams.delete(key);
    return target.href;
  } catch {
    return '#';
  }
}
