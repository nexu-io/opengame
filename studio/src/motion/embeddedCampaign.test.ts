// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://apps.open-design.ai/agent"}
import { afterEach, expect, it, vi } from 'vitest';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { parseTrackingRuntimeConfigResponse } from '../../../shared/tracking-runtime-config';
import { captureV2AttributionFromLocation, configureTrackingV2, resetTrackingV2ForTests } from './trackingV2';
import { collectOneTapAttribution, persistOneTapLandingAttribution } from './googleOneTap';
import { buildLoginUrl } from './accountLogin';
import { beginStudioLogin } from './hostedPopupLogin';
import { directEmail } from '../api/directEmail';
import { signInAttribution, hostedPopupClient } from '../api/hostedPopup';

vi.mock('../utils/hostedPopup', async original => ({
  ...await original<typeof import('../utils/hostedPopup')>(), hostedPopupApi: 'https://accounts.example.test',
}));

afterEach(() => {
  history.replaceState(null, '', '/agent');
  safeSessionStorage()?.clear();
  safeLocalStorage()?.clear();
  resetTrackingV2ForTests();
  vi.unstubAllGlobals();
  for (const cookie of document.cookie.split(';')) {
    const key = cookie.split('=')[0].trim();
    document.cookie = key + '=; Max-Age=0; Path=/';
    document.cookie = key + '=; Max-Age=0; Domain=.open-design.ai; Path=/';
  }
});

const campaign = { ref: 'invite_b', utm_source: 'stream', utm_medium: 'creator', utm_campaign: 'launch', utm_content: 'clip', utm_term: 'test' };

it.each(['/agent', '/studio/agent'])('keeps one campaign on hosted email and social requests after cleanup at %s', async path => {
  history.replaceState(null, '', path + '?' + new URLSearchParams(campaign));
  captureV2AttributionFromLocation();
  history.replaceState(null, '', path);
  const attempt = beginStudioLogin({
    returnTo: path, hookId: 'studio_generate', entryId: 'trigger',
    complete: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), beforeRedirect: vi.fn(),
  });
  const queries: URLSearchParams[] = [];
  const fetcher: typeof fetch = async input => {
    queries.push(new URL(String(input)).searchParams);
    return Response.json({ kind: 'password', url: 'https://github.com/' });
  };
  try {
    const login = new URL(buildLoginUrl(path, { hookId: 'studio_generate', entryId: 'trigger', popup: true }), location.origin);
    await hostedPopupClient(attempt.signal, fetcher).authorization('github', login, 'attempt');
    const { transport } = directEmail(attempt, fetcher);
    const address = { email: 'fixture', turnstileToken: 'fixture' };
    await transport.start({ ...address, locale: 'en', resend: false });
    await transport.password({ ...address, password: 'fixture' });
    expect(queries).toHaveLength(3);
    for (const query of queries) {
      expect(Object.fromEntries(query)).toEqual({
        surface: 'cloud_web', ...campaign, entry_id: 'trigger', hook_id: 'onboarding_signin', attempt_id: expect.any(String),
      });
    }
    expect(queries[1].get('attempt_id')).toBe(queries[2].get('attempt_id'));
    expect(collectOneTapAttribution()).toMatchObject({
      referralCode: campaign.ref, attribution: {
        utmSource: campaign.utm_source, utmMedium: campaign.utm_medium, utmCampaign: campaign.utm_campaign,
        utmContent: campaign.utm_content, utmTerm: campaign.utm_term,
      },
    });
  } finally {
    attempt.abort();
  }
});

it('rejects duplicate and malformed hosted fields and honors suppression', () => {
  const params = new URLSearchParams('ref=a&ref=b&utm_source=ok&utm_term=x&utm_term=y&utm_content=bad%40value&returnTo=/agent');
  expect(Object.fromEntries(signInAttribution(params))).toEqual({ surface: 'cloud_web', utm_source: 'ok' });
  params.set('tracking', 'off');
  expect(Object.fromEntries(signInAttribution(params))).toEqual({ surface: 'cloud_web' });
});

it('uses only the current FedCM campaign before capture and after URL cleanup', () => {
  safeLocalStorage()?.setItem('od_attr', JSON.stringify({ ref: 'old', utm_medium: 'creator' }));
  history.replaceState(null, '', '/agent?utm_source=next&utm_term=bad%40value');
  for (const cleaned of [false, true]) {
    if (cleaned) {
      persistOneTapLandingAttribution();
      history.replaceState(null, '', '/agent');
    }
    const result = collectOneTapAttribution();
    expect(result.referralCode).toBeUndefined();
    expect(result.attribution).toEqual({ utmSource: 'next', landingPath: '/agent' });
  }
});

it('keeps FedCM invitations tab-local and expires them with the visit', () => {
  history.replaceState(null, '', '/agent?' + new URLSearchParams(campaign));
  persistOneTapLandingAttribution();
  history.replaceState(null, '', '/agent');
  expect(collectOneTapAttribution().referralCode).toBe(campaign.ref);
  expect(safeLocalStorage()?.getItem('om_onetap_attribution_v1') ?? '').not.toContain(campaign.ref);
  safeSessionStorage()?.setItem('od_v2_visit_ts', '1');
  expect(collectOneTapAttribution().referralCode).toBeUndefined();
});

it('skips One Tap storage and login handoff when the runtime disables tracking', () => {
  configureTrackingV2(parseTrackingRuntimeConfigResponse({ protocol: 'v2', enabled: false })!);
  history.replaceState(null, '', '/agent?' + new URLSearchParams(campaign));
  persistOneTapLandingAttribution();
  expect(safeSessionStorage()?.getItem('od_v2_visit_utm')).toBeNull();
  expect(safeLocalStorage()?.getItem('om_onetap_attribution_v1')).toBeNull();
  expect(collectOneTapAttribution().referralCode).toBeUndefined();
  const params = new URL(buildLoginUrl('/agent'), location.origin).searchParams;
  expect(params.get('tracking')).toBe('off');
  expect(params.has('ref')).toBe(false);
});

it('suppresses FedCM campaign fields when the browser opts out', () => {
  vi.stubGlobal('navigator', { globalPrivacyControl: true });
  history.replaceState(null, '', '/agent?' + new URLSearchParams(campaign));
  persistOneTapLandingAttribution();
  const result = collectOneTapAttribution();
  expect(result.referralCode).toBeUndefined();
  expect(result.attribution.utmSource).toBeUndefined();
});
