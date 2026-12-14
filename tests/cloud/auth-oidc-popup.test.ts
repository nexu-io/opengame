import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import { SignJWT, createLocalJWKSet, exportJWK } from 'jose';
import {
  AUTH_POPUP_CHANNEL_NAME,
  AUTH_POPUP_MESSAGE_TYPE,
  AUTH_POPUP_STORAGE_KEY,
} from '../../shared/auth-popup.ts';
import {
  InMemoryAuthCache,
  InMemoryAuthStore,
  OidcService,
  SESSION_COOKIE_NAME,
  createAuthRoutes,
  type AuthEnv,
} from '../../src/auth/index.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';

function makeConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PUBLIC_ORIGIN: 'https://motion.example.test',
    AUTH_MODE: 'oidc',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'openmotion-cloud-client',
    OIDC_CLIENT_SECRET: 'ephemeral-test-client-secret',
    SESSION_SECRET: '0'.repeat(32),
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    ...overrides,
  });
}

async function createOidcHarness(options: { failTokenExchange?: boolean; configOverrides?: Record<string, string | undefined> } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = await exportJWK(publicKey);
  const kid = 'popup-test-kid-1';
  publicJwk.kid = kid;
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
  const jwks = createLocalJWKSet({ keys: [publicJwk] });

  let latestNonce = '';
  let latestIdToken = '';
  const config = makeConfig(options.configOverrides);
  const store = new InMemoryAuthStore();
  const cache = new InMemoryAuthCache();
  const oidc = new OidcService(
    {
      issuer: 'https://idp.example.test',
      clientId: 'openmotion-cloud-client',
      clientSecret: 'ephemeral-test-client-secret',
      callbackUrl: 'https://motion.example.test/auth/callback',
      scopes: 'openid profile email',
      claimSub: 'sub',
      claimEmail: 'email',
      claimName: 'name',
      discovery: {
        issuer: 'https://idp.example.test',
        authorization_endpoint: 'https://idp.example.test/authorize',
        token_endpoint: 'https://idp.example.test/token',
        jwks_uri: 'https://idp.example.test/jwks.json',
      },
      jwks,
      fetcher: async () => {
        if (options.failTokenExchange) {
          return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 500 });
        }
        latestIdToken = await new SignJWT({
          sub: 'popup-user-sub-1',
          email: 'player@example.test',
          name: 'Popup Player',
          nonce: latestNonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid })
          .setIssuedAt()
          .setIssuer('https://idp.example.test')
          .setAudience('openmotion-cloud-client')
          .setExpirationTime('1h')
          .sign(privateKey);
        return Response.json({ id_token: latestIdToken });
      },
    },
    cache,
  );

  const app = new Hono<AuthEnv>();
  app.route('/', createAuthRoutes({ config, store, cache, oidc }));

  async function startLogin(path: string) {
    const res = await app.request(path);
    assert.equal(res.status, 302);
    const location = res.headers.get('location')!;
    const authorize = new URL(location);
    latestNonce = authorize.searchParams.get('nonce') ?? '';
    const state = authorize.searchParams.get('state') ?? '';
    const txCookie = extractCookieValue(res.headers.getSetCookie(), 'om_oidc_tx');
    assert.ok(txCookie, 'om_oidc_tx cookie must be set');
    return { state, txCookie, authorize };
  }

  return { app, config, store, cache, startLogin, getLatestIdToken: () => latestIdToken };
}

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const match = new RegExp(`^${name}=([^;]*)`).exec(header.trim());
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

describe('Popup OIDC Login & Callback Flow', () => {
  it('preserves the same-origin subscription handoff after fresh full-page sign-in', async () => {
    const { app, startLogin } = await createOidcHarness();
    const returnTo = '/auth/upgrade-handoff?targetPath=%2Fdashboard&requireAuth=1&od_entry_source=header_pricing&prompt=login';
    const { state, txCookie, authorize } = await startLogin(
      `/auth/login?prompt=login&returnTo=${encodeURIComponent(returnTo)}`,
    );
    assert.equal(authorize.searchParams.get('prompt'), 'login');
    const response = await app.request(`/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` },
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), returnTo);
    assert.ok(extractCookieValue(response.headers.getSetCookie(), SESSION_COOKIE_NAME));

    const cancelledAttempt = await startLogin(
      `/auth/login?prompt=login&returnTo=${encodeURIComponent(returnTo)}`,
    );
    const cancelled = await app.request(
      `/auth/callback?error=access_denied&state=${encodeURIComponent(cancelledAttempt.state)}`,
      { headers: { Cookie: `om_oidc_tx=${encodeURIComponent(cancelledAttempt.txCookie)}` } },
    );
    assert.equal(cancelled.status, 302);
    assert.equal(cancelled.headers.get('location'), `${returnTo}&auth_cancelled=1`);
    assert.equal(extractCookieValue(cancelled.headers.getSetCookie(), SESSION_COOKIE_NAME), null);
  });

  it('returns hardened CSP-nonce popup completion HTML with HttpOnly session cookie, attemptId correlation, unsafe-none COOP, and zero token leaks', async () => {
    const { app, startLogin, getLatestIdToken } = await createOidcHarness();
    const attemptId = 'attempt_abc12345';
    const { state, txCookie, authorize } = await startLogin(
      `/auth/login?prompt=login&popup=1&popup_id=${attemptId}&returnTo=%2Fgame%3Fgame%3Dcomet-guard`,
    );
    assert.equal(authorize.searchParams.get('prompt'), 'login');

    const res = await app.request(`/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` },
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    // Must stay unsafe-none so returning from an unsafe-none cross-origin IdP preserves window.opener.
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'unsafe-none');

    const csp = res.headers.get('content-security-policy') ?? '';
    const nonceMatch = /script-src 'nonce-([^']+)'/.exec(csp);
    assert.ok(nonceMatch, `expected CSP script nonce, got: ${csp}`);

    const setCookies = res.headers.getSetCookie();
    const sessionToken = extractCookieValue(setCookies, SESSION_COOKIE_NAME);
    assert.ok(sessionToken && sessionToken.length > 16, 'session cookie must be issued');
    assert.ok(setCookies.some((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`) && /HttpOnly/i.test(cookie)));
    assert.equal(extractCookieValue(setCookies, 'om_oidc_tx'), '');

    const html = await res.text();
    assert.ok(html.includes(`<script nonce="${nonceMatch[1]}">`));
    assert.ok(html.includes(AUTH_POPUP_MESSAGE_TYPE));
    assert.ok(html.includes(AUTH_POPUP_CHANNEL_NAME));
    assert.ok(html.includes(AUTH_POPUP_STORAGE_KEY));
    assert.ok(html.includes('"status": "success"') || html.includes('status: "success"'));
    assert.ok(html.includes(`attemptId: "${attemptId}"`));
    assert.ok(html.includes('"https://motion.example.test"'));
    assert.ok(html.includes('href="/game?game=comet-guard"'));
    // Never leak credentials or tokens in the popup document.
    assert.equal(html.includes(sessionToken), false);
    assert.equal(html.includes(getLatestIdToken()), false);
  });

  it('renders cancelled popup HTML only for verified popup transactions and preserves redirect fallback for forged ones', async () => {
    const { app, startLogin } = await createOidcHarness();
    const { state, txCookie, authorize } = await startLogin('/auth/login?prompt=login&popup=1&returnTo=%2Fgame%3Fgame%3Dcomet-guard');
    assert.equal(authorize.searchParams.get('prompt'), 'login');

    const cancelled = await app.request(
      `/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` } },
    );
    assert.equal(cancelled.status, 200);
    const html = await cancelled.text();
    assert.ok(html.includes('status: "cancelled"'));
    assert.equal(extractCookieValue(cancelled.headers.getSetCookie(), SESSION_COOKIE_NAME), null);

    // Forged / replayed cancellation without valid state cookie must NOT render popup HTML.
    const forged = await app.request(
      `/auth/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    );
    assert.equal(forged.status, 302);
    assert.equal(forged.headers.get('location'), '/?auth_cancelled=1');
  });

  it('renders popup error HTML when downstream token exchange fails on a verified popup tx, but keeps JSON 401 on invalid state', async () => {
    const { app, startLogin } = await createOidcHarness({ failTokenExchange: true });
    const { state, txCookie } = await startLogin('/auth/login?popup=1&returnTo=%2Fgame%3Fgame%3Dcomet-guard');

    const failed = await app.request(`/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` },
    });
    assert.equal(failed.status, 401);
    assert.match(failed.headers.get('content-type') ?? '', /text\/html/i);
    const html = await failed.text();
    assert.ok(html.includes('status: "error"'));

    // Unverified/forged callback stays JSON 401 and must NOT clear a victim's om_oidc_tx cookie.
    const invalid = await app.request('/auth/callback?code=auth-code-123&state=forged-state', {
      headers: { Cookie: 'om_oidc_tx=bad-cookie' },
    });
    assert.equal(invalid.status, 401);
    assert.match(invalid.headers.get('content-type') ?? '', /application\/json/i);
    assert.equal(extractCookieValue(invalid.headers.getSetCookie(), 'om_oidc_tx'), null);
  });

  it('renders popup error HTML when IdP returns a non-cancellation error (server_error) on a verified popup tx', async () => {
    const { app, startLogin } = await createOidcHarness();
    const attemptId = 'attempt_err98765';
    const { state, txCookie } = await startLogin(
      `/auth/login?popup=1&popup_id=${attemptId}&returnTo=%2Fgame%3Fgame%3Dcomet-guard`,
    );

    const res = await app.request(
      `/auth/callback?error=server_error&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` } },
    );
    assert.equal(res.status, 401);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/i);
    const html = await res.text();
    assert.ok(html.includes('status: "error"'));
    assert.ok(html.includes(`attemptId: "${attemptId}"`));
  });

  it('supports AUTH_MODE=dev popup completion and neutralizes unsafe returnTo payloads', async () => {
    const config = makeConfig({
      APP_PUBLIC_ORIGIN: 'http://127.0.0.1:4173',
      AUTH_MODE: 'dev',
    });
    const app = new Hono<AuthEnv>();
    app.route('/', createAuthRoutes({ config, store: new InMemoryAuthStore(), cache: new InMemoryAuthCache() }));

    const malicious = encodeURIComponent('//evil.test/"</script><img src=x onerror=alert(1)>');
    const res = await app.request(`http://127.0.0.1:51234/auth/login?popup=1&returnTo=${malicious}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('status: "success"'));
    assert.ok(html.includes('"http://127.0.0.1:51234"'));
    assert.ok(html.includes('href="/"'));
    assert.equal(html.includes('evil.test'), false);
    assert.equal(html.includes('onerror=alert'), false);
  });

  it('ignores popup=1 for desktop handoff returnTo paths so desktop auth redirects stay intact', async () => {
    const { app, startLogin } = await createOidcHarness();
    const desktopReturn = '/auth/desktop/start?redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&code_challenge=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&code_challenge_method=S256';
    const { state, txCookie } = await startLogin(
      `/auth/login?popup=1&returnTo=${encodeURIComponent(desktopReturn)}`,
    );

    const res = await app.request(`/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` },
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), desktopReturn);
  });

  it('serves GET /auth/session as HTTP 200 for guests, stale cookies, active sessions, post-logout, and dev mode', async () => {
    const { app, startLogin } = await createOidcHarness();

    // Guest without cookie: HTTP 200 (never 401) with strict private cache headers.
    const guestRes = await app.request('/auth/session');
    assert.equal(guestRes.status, 200);
    assert.equal(guestRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(guestRes.headers.get('vary'), 'Cookie, Authorization');
    assert.deepEqual(await guestRes.json(), { authenticated: false, authMode: 'oidc' });

    // Stale/forged cookie still resolves cleanly to authenticated: false with HTTP 200.
    const staleRes = await app.request('/auth/session', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=stale-revoked-token-value-1234567890` },
    });
    assert.equal(staleRes.status, 200);
    assert.deepEqual(await staleRes.json(), { authenticated: false, authMode: 'oidc' });

    // Complete popup login to obtain a valid session cookie.
    const { state, txCookie } = await startLogin('/auth/login?popup=1&returnTo=%2Fstudios%2Fgame');
    const cb = await app.request(`/auth/callback?code=auth-code-123&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `om_oidc_tx=${encodeURIComponent(txCookie)}` },
    });
    assert.equal(cb.status, 200);
    const sessionCookie = extractCookieValue(cb.headers.getSetCookie(), SESSION_COOKIE_NAME);
    assert.ok(sessionCookie);

    const activeRes = await app.request('/auth/session', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` },
    });
    assert.equal(activeRes.status, 200);
    assert.deepEqual(await activeRes.json(), { authenticated: true, authMode: 'oidc' });

    // After logout, the same cookie resolves back to authenticated: false without 401.
    const logoutRes = await app.request('/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://motion.example.test',
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}`,
      },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutRes = await app.request('/auth/session', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` },
    });
    assert.equal(afterLogoutRes.status, 200);
    assert.deepEqual(await afterLogoutRes.json(), { authenticated: false, authMode: 'oidc' });

    // Dev mode always reports authenticated: true.
    const devApp = new Hono<AuthEnv>();
    devApp.route('/', createAuthRoutes({
      config: makeConfig({ APP_PUBLIC_ORIGIN: 'http://127.0.0.1:4173', AUTH_MODE: 'dev' }),
      store: new InMemoryAuthStore(),
      cache: new InMemoryAuthCache(),
    }));
    const devRes = await devApp.request('/auth/session');
    assert.equal(devRes.status, 200);
    assert.deepEqual(await devRes.json(), { authenticated: true, authMode: 'dev' });
  });
});
