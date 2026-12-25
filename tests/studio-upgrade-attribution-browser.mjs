// Run after build:studio with node --test tests/studio-upgrade-attribution-browser.mjs.
import assert from 'node:assert/strict';
import gameManifest from '../packages/game/open-design.json' with { type: 'json' };
import { runtimeProductTag } from '../shared/product-identity.ts';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { LEGACY_STORAGE_NAMESPACE } from '../shared/product-identity.ts';
import { PILOT_RUNTIME_ID } from '../shared/agent-runtimes.ts';

const build = new URL('../studio/build/', import.meta.url);
const designSystem = new URL('../packages/design-system/', import.meta.url);
const assetRedirectPath = '/cloud-api/templates/example/preview';
const incoming = new URLSearchParams({
  tracking_context: '22222222-2222-2222-2222-222222222222',
  od_campaign_id: 'qa_camp_02',
  utm_source: 'qa_test',
  utm_medium: 'social',
});
const contentTypes = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

function assertAttribution(href, origin) {
  const url = new URL(href, origin);
  for (const [key, value] of incoming) assert.equal(url.searchParams.get(key), value, key);
  assert.equal(url.searchParams.has('access_token'), false);
  assert.equal(url.searchParams.has('unknown'), false);
}

async function launchStudioBrowser() {
  const html = (await readFile(new URL('index.html', build), 'utf8')).replace('</head>',
    runtimeProductTag(gameManifest.od.tracking.product) + '<meta name="openmotion-runtime" content="cloud-diskless"><meta name="openmotion-auth" content="session" data-one-tap="0"><meta name="cloud-features" content="gameStudio"></head>');
  const browser = await chromium.launch({ executablePath: process.env.HYPERFRAMES_BROWSER_PATH || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome'), headless: true });
  return { html, browser };
}

test('signed-in Studio preserves landing attribution on upgrade links and API requests across a page reload', { timeout: 60_000 }, async () => {
  const { html, browser } = await launchStudioBrowser();
  const assetRequests = [];
  let origin, storageOrigin;
  // Playwright does not intercept the destination of a followed redirect.
  // Use two real loopback origins for the asset path so Chromium exercises CORS.
  const product = createServer((req, res) => {
    const pathname = new URL(req.url, origin).pathname;
    if (['/explore', '/settings/subscription', '/agent', '/'].includes(pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    if (pathname !== assetRedirectPath) { res.writeHead(404); res.end(); return; }
    assetRequests.push({ method: req.method, headers: req.headers });
    res.writeHead(302, { Location: storageOrigin + '/preview' });
    res.end();
  });
  const storage = createServer((req, res) => {
    assetRequests.push({ method: req.method, headers: req.headers });
    // The storage origin permits a simple GET, but not extra request headers.
    res.writeHead(200, { 'Access-Control-Allow-Origin': origin, 'Content-Type': 'text/plain' });
    res.end('asset');
  });
  try {
    product.listen(0, '127.0.0.1');
    storage.listen(0, '127.0.0.1');
    await Promise.all([once(product, 'listening'), once(storage, 'listening')]);
    origin = 'http://127.0.0.1:' + product.address().port;
    storageOrigin = 'http://127.0.0.1:' + storage.address().port;
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'en-US', serviceWorkers: 'block' });
    const apiRequests = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === storageOrigin) return route.continue();
      if (url.pathname.startsWith('/resources/f76fe5c9-8406-4024-95ed-2f512d4d11e7/channels/')) {
        return route.fulfill({
          status: 200,
          headers: { 'Access-Control-Allow-Origin': '*' },
          json: {
            locale: 'en',
            generation: 1,
            content: {
              topNotices: {
                rotationMs: 5000,
                items: [
                  {
                    id: 'year-end-2026',
                    enabled: true,
                    apps: ['opengame'],
                    contentHtml: '<span>Year-End Sale up to 60% off!</span>',
                    countdown: { enabled: true, label: 'Ends in' },
                    cta: { label: 'Claim now', href: 'https://open-design.ai/pricing/' },
                    tracking: { campaignId: 'year_end_2026', placementId: 'top_notice', spm: 'c12.d12' },
                  },
                ],
              },
              modals: { items: [] },
            },
          },
        });
      }
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname;
      if (pathname === '/explore' || pathname === '/settings/subscription' || pathname === '/agent' || pathname === '/') {
        return route.continue();
      }
      if (pathname.startsWith('/editor-assets/') || pathname.startsWith('/design-system/')) {
        const file = pathname.startsWith('/editor-assets/') ? new URL('.' + pathname, build)
          : new URL(pathname.slice('/design-system/'.length), designSystem);
        try {
          return route.fulfill({ contentType: contentTypes[path.extname(pathname)] || 'application/octet-stream', body: await readFile(file) });
        } catch { return route.fulfill({ status: 404 }); }
      }
      if (pathname === assetRedirectPath) return route.continue();
      if ((pathname.startsWith('/cloud-api/') || pathname.startsWith('/motion-api/'))
        && (request.resourceType() === 'fetch' || request.resourceType() === 'xhr')) {
        apiRequests.push({ pathname, headers: await request.allHeaders() });
      }
      const json = data => route.fulfill({ json: data });
      if (pathname === '/auth/upgrade-handoff') return route.fulfill({ body: 'Mock subscription handoff' });
      if (pathname === '/auth/session') return json({ authenticated: true });
      if (pathname.endsWith('/account/summary')) return json({ authenticated: true, authMode: 'oidc', user: { id: 'test-user', appUserId: 'usr_test' }, activeWorkspace: { id: 'test-workspace', externalWorkspaceId: 'ws_test' }, billing: { plan: 'free', signupGrantUsage: { enabled: true, defaultImageModelId: null, models: [], status: 'ineligible', balanceUsd: '0', expiresAt: null } } });
      if (pathname.includes('/template-catalog')) return json({ items: [], total: 0, next: null, catalogVersion: 'test' });
      if (pathname.endsWith('/agent-runtimes')) return json({ deploymentMode: 'cloud', defaultRuntimeId: PILOT_RUNTIME_ID, localDirectAvailable: false, runtimes: [] });
      if (pathname.endsWith('/projects')) return json({ projects: [], sessions: [] });
      if (pathname.endsWith('/settings/agents')) return json({ agents: [] });
      if (pathname.endsWith('/super-agent/chats')) return json({ conversations: [] });
      if (pathname.endsWith('/games') || pathname.includes('/games/')) return json({ games: [], items: [], counts: {}, total: 0 });
      return json({});
    });
    const page = await context.newPage();
    await context.addCookies([{ name: 'od_bf_yearend_modal_seen_cloud', value: '1', url: origin }]);
    await page.clock.setFixedTime(new Date('2026-12-11T12:00:00Z'));
    await page.goto(origin + '/explore?' + incoming + '&access_token=not-attribution&unknown=not-attribution');
    const grid = page.locator('a[href*="od_entry_source=explore_bf_grid"]').first();
    await grid.waitFor({ timeout: 15000 });
    assertAttribution(await grid.getAttribute('href'), origin);
    await page.goto(origin + '/agent');
    const pricing = page.locator('[data-testid="stage-topbar-monetization"] a[data-layout="header"]').first();
    const banner = page.locator('a[href*="od_entry_source=bf_banner"]').first();
    await pricing.waitFor({ timeout: 15000 });
    assertAttribution(await pricing.getAttribute('href'), origin);
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await banner.waitFor();
    assertAttribution(await banner.getAttribute('href'), origin);

    // A direct settings navigation removes the query and reloads the app.
    await page.goto(origin + '/settings/subscription');
    const upgrade = page.getByRole('button', { name: 'Go to upgrade' }).first();
    await upgrade.waitFor();
    const popupPromise = context.waitForEvent('page');
    await upgrade.click();
    const popup = await popupPromise;
    await popup.waitForURL(origin + '/auth/upgrade-handoff?**');
    assertAttribution(popup.url(), origin);
    await popup.close();

    // Both real startup requests and API calls following a reload use the same context.
    await page.evaluate(() => Promise.all([
      fetch('/cloud-api/settings/agents'),
      fetch('/motion-api/account/summary'),
    ]));
    assert.ok(apiRequests.some(row => row.pathname.startsWith('/cloud-api/')));
    assert.ok(apiRequests.some(row => row.pathname.startsWith('/motion-api/')));
    for (const request of apiRequests) assert.equal(request.headers['x-tracking-context'], incoming.get('tracking_context'), request.pathname);

    // An API asset redirect must keep its simple GET when it crosses origins.
    const asset = await page.evaluate(async path => (await fetch(path)).text(), assetRedirectPath);
    assert.equal(asset, 'asset');
    assert.equal(assetRequests.length, 2);
    for (const request of assetRequests) {
      assert.equal(request.method, 'GET');
      assert.equal(request.headers['x-tracking-context'], undefined);
    }
  } finally {
    await browser.close();
    product.closeAllConnections(); storage.closeAllConnections();
    product.close(); storage.close();
  }
});

test('resolving the plan preserves the account menu hit target across banner layouts', { timeout: 90_000 },
  () => checkAccountMenu(false));
test('a failed summary keeps the menu stable with the banner dismissed', { timeout: 90_000 },
  () => checkAccountMenu(true));

async function checkAccountMenu(unavailable) {
  const { html, browser } = await launchStudioBrowser();
  const origin = 'https://studio.invalid';
  try {
    for (const locale of ['en-US', 'zh-CN']) {
      for (const width of [390, 1440]) {
        const mobile = width === 390;
        const context = await browser.newContext({
          timezoneId: 'UTC',
          storageState: unavailable ? { cookies: [], origins: [{ origin, localStorage: [
            { name: `${LEGACY_STORAGE_NAMESPACE}.black-friday-banner.dismissed-on`, value: '2026-12-15' },
          ] }] } : undefined,
          locale, viewport: { width, height: mobile ? 844 : 940 }, hasTouch: mobile, serviceWorkers: 'block',
        });
        const summary = Promise.withResolvers();
        try {
          await context.addCookies([{ name: 'od_bf_yearend_modal_seen_cloud', value: '1', url: origin }]);
          await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            const pathname = url.pathname;
            if (pathname === '/motion') return route.fulfill({ contentType: 'text/html', body: html });
            if (pathname.startsWith('/editor-assets/') || pathname.startsWith('/design-system/')) {
              const file = pathname.startsWith('/editor-assets/') ? new URL('.' + pathname, build)
                : new URL(pathname.slice('/design-system/'.length), designSystem);
              return route.fulfill({ path: fileURLToPath(file) }).catch(() => route.abort());
            }
            if (pathname.endsWith('/account/summary')) return route.fulfill({ status: unavailable ? 503 : 200, json: await summary.promise });
            return route.fulfill({ json: pathname === '/auth/session' ? { authenticated: true } : {
              items: [], games: [], projects: [], sessions: [], agents: [], conversations: [], total: 0,
            } });
          });
          const page = await context.newPage();
          await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
          await page.goto(origin + '/motion', { waitUntil: 'domcontentloaded' });
          const trigger = page.locator('button.om-account-trigger:visible').last();
          const banner = page.locator('[data-bf-top-banner]');
          await trigger.waitFor();
          if (!unavailable) await banner.locator('[role=timer]').waitFor({ state: 'attached' });
          await page.evaluate(() => document.fonts.ready);
          if (!unavailable) assert.equal(await banner.evaluate(node => node.inert && getComputedStyle(node).visibility === 'hidden'), true);
          const height = unavailable ? 0 : await banner.evaluate(node => node.getBoundingClientRect().height);
          if (unavailable) assert.equal(await banner.count(), 0);
          else assert.ok(height > 0);
          const before = await trigger.boundingBox();
          const x = before.x + before.width / 2;
          const y = before.y + before.height / 2;
          const hitsMenu = () => trigger.evaluate((node, point) =>
            node.contains(document.elementFromPoint(point.x, point.y)), { x, y });
          assert.ok(await hitsMenu());
          const failed = unavailable && page.waitForResponse(res => res.url().includes('/account/summary') && res.status() === 503);
          summary.resolve({
            authenticated: true, authMode: 'oidc', user: { id: 'test', appUserId: 'usr_test' },
            activeWorkspace: { id: 'workspace', externalWorkspaceId: 'ws_test' },
            billing: { plan: 'pro', billingInterval: 'year' },
          });
          if (failed) {
            await (await failed).finished();
            await page.waitForLoadState('networkidle');
          } else {
            await banner.locator('a').waitFor();
            assert.equal(await banner.evaluate(node => node.getBoundingClientRect().height), height);
          }
          // Ignore fractional transform rounding while comparing the actual hit box.
          const after = await trigger.boundingBox();
          for (const key of ['x', 'y', 'width', 'height']) {
            assert.ok(Math.abs(before[key] - after[key]) < 0.5, `${locale} ${width} menu ${key}`);
          }
          assert.ok(await hitsMenu());
          if (mobile) await page.touchscreen.tap(x, y);
          else await page.mouse.click(x, y);
          await page.locator('.om-account-menu').waitFor({ timeout: 5000 });
        } finally {
          summary.resolve({ authenticated: false });
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}
