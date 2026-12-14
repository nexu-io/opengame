import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRemoteAuthState,
  extractCloudShellTags,
  expiredDevSessionCookies,
  isLocalStudioRequest,
  hasCloudSessionCookie,
  mergeCookieHeader,
  normalizeExtraCookie,
  parseEnvFile,
  parseRemoteOrigin,
  rewriteSetCookieForLocalhost,
} from '../../studio/remoteDevProxy.ts';

test('parseRemoteOrigin accepts clean HTTP/HTTPS origins and rejects credentials or paths', () => {
  assert.equal(parseRemoteOrigin('https://staging.example.com').origin, 'https://staging.example.com');
  assert.equal(parseRemoteOrigin('https://staging.example.com/').origin, 'https://staging.example.com');
  assert.equal(parseRemoteOrigin('http://127.0.0.1:4174').origin, 'http://127.0.0.1:4174');

  assert.throws(() => parseRemoteOrigin(''), /empty/);
  assert.throws(() => parseRemoteOrigin('ftp://staging.example.com'), /http: or https:/);
  assert.throws(() => parseRemoteOrigin('https://user:pass@staging.example.com'), /credentials/);
  assert.throws(() => parseRemoteOrigin('https://staging.example.com/explore'), /origin only/);
  assert.throws(() => parseRemoteOrigin('https://staging.example.com?a=1'), /origin only/);
});

test('extractCloudShellTags pulls only allow-listed cloud meta and boot scripts', () => {
  const html = `<!doctype html><html><head>
    <title>Test</title>
    <meta name="description" content="ignore me">
    <script>window.__OM_IP_COUNTRY__="US";</script>
    <script>window.__OM_SOURCE_PRODUCT__="opengame";</script>
    <script>alert("untrusted");</script>
    <meta name="openmotion-runtime" content="cloud-diskless" data-editor-open="1" data-file-source="query">
    <meta name="openmotion-auth" content="guest" data-one-tap="1" data-embedded-auth="0">
    <meta name="cloud-features" content="gameStudio,designStudio">
    <meta name="openmotion-preview-origin" content="https://preview.example.com">
  </head><body></body></html>`;

  const tags = extractCloudShellTags(html);
  assert.equal(tags.length, 6);
  assert.ok(tags.some(t => t.includes('name="openmotion-runtime"')));
  assert.ok(tags.some(t => t.includes('name="openmotion-auth"')));
  assert.ok(tags.some(t => t.includes('name="cloud-features"')));
  assert.ok(tags.some(t => t.includes('name="openmotion-preview-origin"')));
  assert.ok(tags.some(t => t.includes('window.__OM_SOURCE_PRODUCT__="opengame"')));
  assert.ok(tags.some(t => t.includes('window.__OM_IP_COUNTRY__="US"')));
  assert.equal(tags.some(t => t.includes('untrusted')), false);
  assert.equal(tags.some(t => t.includes('description')), false);

  const signedIn = applyRemoteAuthState(tags, true);
  assert.ok(signedIn.some(t => t.includes('name="openmotion-auth" content="session"')));
  assert.equal(signedIn.some(t => t.includes('name="openmotion-auth" content="guest"')), false);
});

test('rewriteSetCookieForLocalhost strips Domain, Secure, and downgrades SameSite=None', () => {
  const rewritten = rewriteSetCookieForLocalhost([
    'om_session=abc123; Path=/; Domain=.example.com; HttpOnly; Secure; SameSite=None',
    'prefs=dark; Path=/; Secure; SameSite=Lax',
  ]);
  assert.deepEqual(rewritten, [
    'om_session=abc123; Path=/; HttpOnly; SameSite=Lax',
    'prefs=dark; Path=/; SameSite=Lax',
  ]);
  assert.equal(rewriteSetCookieForLocalhost(undefined), undefined);
});

test('cookie normalization, detection, and merging preserve browser prefs while overriding session', () => {
  assert.equal(normalizeExtraCookie('Cookie: om_session=abc; theme=light'), 'om_session=abc; theme=light');
  assert.equal(normalizeExtraCookie('"cOoKiE: om_session=abc"'), 'om_session=abc');
  assert.equal(normalizeExtraCookie('tok123'), 'om_session=tok123');
  assert.equal(normalizeExtraCookie('om_session=tok123'), 'om_session=tok123');
  assert.equal(hasCloudSessionCookie('theme=dark; om_session=abc'), true);
  assert.equal(hasCloudSessionCookie('theme=dark'), false);

  const merged = mergeCookieHeader('theme=dark; om_session=old', 'newtok');
  assert.equal(merged, 'theme=dark; om_session=newtok');
});

test('parseEnvFile parses local env lines with quotes and optional export', () => {
  const parsed = parseEnvFile(`
    # comment
    APP_REMOTE_STUDIO_ORIGIN="https://staging.example.com"
    export APP_REMOTE_STUDIO_COOKIE='om_session=abc123'
    APP_DEV_VITE_PORT=5175
  `);
  assert.deepEqual(parsed, {
    APP_REMOTE_STUDIO_ORIGIN: 'https://staging.example.com',
    APP_REMOTE_STUDIO_COOKIE: 'om_session=abc123',
    APP_DEV_VITE_PORT: '5175',
  });
});

test('guest mode expires every session variant and intent while preserving preferences', () => {
  const silent = 'om_sso_session_' + 'a'.repeat(32);
  const names = expiredDevSessionCookies(`theme=dark; om_session=x; om_sso_session=y; ${silent}=z; om_oidc_intent=i`);
  assert.deepEqual(names, ['om_session', 'om_oidc_intent', 'om_sso_session', silent]
    .map(name => `${name}=; Path=/; Max-Age=0`));
});

test('Studio proxy checks request provenance against the actual loopback listener', () => {
  const host = '127.0.0.1:5173';
  const origin = `http://${host}`;
  assert.equal(isLocalStudioRequest({ host, origin }, 5173), true);
  assert.equal(isLocalStudioRequest({ host, referer: origin + '/explore' }, 5173), true);
  assert.equal(isLocalStudioRequest({ host, 'sec-fetch-site': 'same-origin' }, 5173), true);
  assert.equal(isLocalStudioRequest({ host }, 5173), false);
  assert.equal(isLocalStudioRequest({ host, origin }, 5174), false);
  assert.equal(isLocalStudioRequest({ host, origin, 'sec-fetch-site': 'cross-site' }, 5173), false);
  assert.equal(isLocalStudioRequest({ host, origin: 'null' }, 5173), false);
  assert.equal(isLocalStudioRequest({ host, origin, referer: 'http://example.invalid/' }, 5173), false);
});
