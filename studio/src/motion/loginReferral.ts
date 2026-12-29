import { LANDING_UTM_KEYS } from '../../../tracking/landing-attribution.ts';
import { sanitizeV2EntityId, sanitizeV2ShortText } from '../../../tracking/v2/contract.ts';
import type { V2FirstTouch } from './trackingV2';

export type LoginCampaign = Pick<V2FirstTouch, typeof LANDING_UTM_KEYS[number] | 'referral_code'>;

function hasCampaign(params: URLSearchParams) {
  return params.has('ref') || LANDING_UTM_KEYS.some(key => params.has(key));
}

// An empty campaign is a new, unattributed landing. Only a missing campaign continues the visit.
export function readLoginCampaign(source: unknown): LoginCampaign | undefined {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return;
  if (source instanceof URLSearchParams && !hasCampaign(source)) return;
  const field = (key: keyof LoginCampaign) => {
    if (source instanceof URLSearchParams) {
      const values = source.getAll(key === 'referral_code' ? 'ref' : key);
      return values.length === 1 ? values[0] : undefined;
    }
    const value = (source as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  };
  const clean: LoginCampaign = {};
  const raw = field('referral_code');
  const ref = raw && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(raw) && sanitizeV2EntityId(raw);
  if (ref) clean.referral_code = ref;
  for (const key of LANDING_UTM_KEYS) {
    const value = field(key);
    if (!value || /[\x00-\x1f\x7f?#]|\b(?:access[_-]token|id[_-]token|api[_-]key|password|secret)\s*=/i.test(value)) continue;
    const utm = sanitizeV2ShortText(value, 150);
    if (utm) clean[key] = utm;
  }
  return clean;
}

export function appendLoginCampaign(params: URLSearchParams, campaign?: LoginCampaign | URLSearchParams) {
  // An explicit handoff owns the entire group, including its missing fields.
  const source = readLoginCampaign(params) ?? readLoginCampaign(campaign);
  if (!source) return;
  if (source.referral_code) params.set('ref', source.referral_code);
  else params.delete('ref');
  for (const key of LANDING_UTM_KEYS) {
    const value = source[key];
    if (value) params.set(key, value);
    else params.delete(key);
  }
}
