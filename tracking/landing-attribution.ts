/** Explicit incoming marketing fields allowed on upgrade and subscription links. */
export const LANDING_UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
] as const;

export const LANDING_UTM_FIELDS = {
  utm_source: 'utmSource',
  utm_medium: 'utmMedium',
  utm_campaign: 'utmCampaign',
  utm_content: 'utmContent',
  utm_term: 'utmTerm',
} as const;

export type LandingUtmValues = Partial<Record<(typeof LANDING_UTM_FIELDS)[keyof typeof LANDING_UTM_FIELDS], string>>;

export const FIRST_ATTRIBUTION_COOKIE = 'od_first_attribution';
export const REGISTRATION_UTM_COOKIE = 'od_registration_utm';

export function parseAttributionCookieRecord(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    const record: unknown = JSON.parse(value);
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      return record as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed cookie JSON.
  }
  return undefined;
}

export function parseFirstAttributionCookie(value: string | undefined): Record<string, unknown> | undefined {
  const record = parseAttributionCookieRecord(value);
  return record?.v === 1 ? record : undefined;
}

export const LANDING_ATTRIBUTION_KEYS = [
  'od_campaign_id',
  ...LANDING_UTM_KEYS,
  'tracking_context',
] as const;

type LandingAttributionKey = typeof LANDING_ATTRIBUTION_KEYS[number];
export type LandingAttribution = Partial<Record<LandingAttributionKey, string>>;

export function sanitizeLandingAttributionValue(key: LandingAttributionKey, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (key === 'tracking_context') return /^[0-9a-f-]{36}$/i.test(raw) ? raw : undefined;
  const value = raw.trim();
  return value && value.length <= 128 && !/[\x00-\x1f\x7f]/.test(value) ? value : undefined;
}

export function parseLandingAttribution(params: URLSearchParams): LandingAttribution {
  const result: LandingAttribution = {};
  for (const key of LANDING_ATTRIBUTION_KEYS) {
    const value = sanitizeLandingAttributionValue(key, params.get(key));
    if (value) result[key] = value;
  }
  return result;
}
