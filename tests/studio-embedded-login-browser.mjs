// Run after build:studio with node --test tests/studio-embedded-login-browser.mjs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { PILOT_RUNTIME_ID } from '../shared/agent-runtimes.ts';
import { buildStudioDocumentSecurityHeaders } from '../src/entrypoints/api.ts';

const build = new URL('../studio/build/', import.meta.url);
const designSystem = new URL('../packages/design-system/', import.meta.url);
const prompt = 'Build a canyon glider race.';
const agent = { id: 'pilot', label: 'Pilot', installed: true, auth: 'signed-in', models: [{ id: 'cloud-model', label: 'Cloud model', default: true }] };
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.json': 'application/json' };

test('Embedded email sign-in and registration preserve the document and drafts; hosted provider fallback returns without sending', { timeout: 120_000 }, async () => {
  const html = await readFile(new URL('index.html', build), 'utf8');
  const browser = await chromium.launch({ executablePath: process.env.HYPERFRAMES_BROWSER_PATH || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome'), headless: true });
  try {
    for (const [method, routePath, theme, viewport] of [
      ['password', '/explore', 'dark', { width: 1366, height: 768 }],
      ['register', '/studios/game', 'light', { width: 390, height: 844 }],
      ['github', '/studios/game', 'dark', { width: 1366, height: 768 }],
      ['apple', '/explore', 'light', { width: 1366, height: 768 }],
      ['google', '/explore', 'light', { width: 1366, height: 768 }],
      ['google', '/explore', 'dark', { width: 390, height: 844 }],
      ['restart', '/explore', 'dark', { width: 1366, height: 960 }],
      ['turnstile-missing', '/studios/game', 'light', { width: 390, height: 844 }],
      ['turnstile-password', '/studios/game', 'light', { width: 390, height: 844 }],
      ['turnstile-password', '/explore', 'dark', { width: 1366, height: 960 }],
      ['turnstile-register', '/explore', 'dark', { width: 1366, height: 960 }],
    ]) {
      const context = await browser.newContext({ viewport, locale: 'en-US', serviceWorkers: 'block', reducedMotion: 'reduce' });
      const protectedEmail = method === 'turnstile-password' || method === 'turnstile-register';
      const registration = method === 'register' || method === 'turnstile-register';
      const seenChallenges = new Set();
      let signedIn = false;
      const writes = [];
      let passwordAttempts = 0, otpAttempts = 0, beginAttempts = 0, startAttempts = 0;
      const cancelledAttempts = [];
      let returnTo = routePath;
      let origin, idp;
      const product = createServer((req, res) => {
        void (async () => {
          const url = new URL(req.url, origin);
          const pathname = url.pathname;
          const send = (body, type = 'text/plain', status = 200, headers = {}) => {
            res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
            res.end(body);
          };
          const json = (value, status = 200) => send(JSON.stringify(value), 'application/json', status);
          const redirect = location => { res.writeHead(302, { location }); res.end(); };
          if (pathname === '/explore' || pathname === '/studios/game' || pathname === '/') {
            return send(html.replace('</head>',
              '<script>window.__OM_SOURCE_PRODUCT__="opengame"</script><meta name="openmotion-runtime" content="cloud-diskless"><meta name="openmotion-auth" content="' + (signedIn ? 'session' : 'guest') + '" data-one-tap="0" data-embedded-auth="1"><meta name="cloud-features" content="gameStudio"></head>'),
              'text/html', 200, buildStudioDocumentSecurityHeaders({ enforce: true, appOrigin: origin, embeddedAuth: true }));
          }
          if (pathname.startsWith('/editor-assets/') || pathname.startsWith('/design-system/')) {
            try {
              const dir = pathname.startsWith('/editor-assets/') ? build : designSystem;
              const relative = pathname.startsWith('/editor-assets/') ? '.' + pathname : pathname.slice('/design-system/'.length);
              return send(await readFile(new URL(relative, dir)), types[path.extname(pathname)] || 'application/octet-stream');
            } catch { return send('', 'text/plain', 404); }
          }
          if (pathname === '/auth/embedded/begin') return json({
            providers: method === 'apple' ? ['email', 'github', 'apple'] : ['github', 'email', 'google'], attemptId: 'fixture-' + ++beginAttempts,
            embeddedEmailEnabled: method !== 'turnstile-missing', turnstile: { enabled: protectedEmail || method === 'turnstile-missing', ...(protectedEmail ? { siteKey: 'fixture-site' } : {}) },
          });
          if (protectedEmail && ['/auth/embedded/start', '/auth/embedded/password'].includes(pathname)) {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const { turnstileToken } = JSON.parse(Buffer.concat(chunks).toString());
            if (typeof turnstileToken !== 'string' || !turnstileToken.startsWith('fixture-challenge-') || seenChallenges.has(turnstileToken)) {
              return json({ code: 'TURNSTILE_FAILED' }, 403);
            }
            seenChallenges.add(turnstileToken);
          }
          if (pathname === '/auth/embedded/start') {
            startAttempts++;
            if (method === 'restart' && startAttempts === 1) return json({ code: 'EMAIL_FLOW_EXPIRED' }, 400);
            return json({ kind: registration ? 'register' : 'password' });
          }
          if (pathname === '/auth/embedded/resend') return json({ code: 'OTP_RATE_LIMITED', retryAfterSeconds: 60 }, 429);
          if (pathname === '/auth/embedded/verify') return ++otpAttempts === 1 ? json({ code: 'INVALID_OTP' }, 400) : json({ stage: 'profile', needsName: true });
          if (pathname === '/auth/embedded/password' && ++passwordAttempts === 1) return json({ code: 'INVALID_EMAIL_OR_PASSWORD' }, 401);
          if (pathname === '/auth/embedded/password' || pathname === '/auth/embedded/complete') {
            signedIn = true;
            return json({ authenticated: true });
          }
          if (pathname === '/auth/embedded/cancel') cancelledAttempts.push(req.headers['x-embedded-attempt']);
          if (['/auth/embedded/cancel', '/auth/embedded/finish', '/auth/one-tap/cancel', '/api/security/csp-report'].includes(pathname)) return send('', 'text/plain', 204);
          if (pathname === '/auth/login') {
            assert.equal(url.searchParams.get('returnTo'), returnTo);
            assert.equal(url.searchParams.has('popup'), false);
            return redirect(idp + '/login');
          }
          if (pathname === '/auth/callback') { signedIn = true; return redirect(origin + returnTo); }
          if (pathname === '/auth/session') return json({ authenticated: signedIn });
          if (pathname.includes('/template-catalog')) return json({ items: [], total: 0, next: null, catalogVersion: 'fixture' });
          if (req.method === 'POST' && /\/(?:games|super-agent\/chats)(?:\/.*)?$/.test(pathname)) {
            writes.push(pathname);
            return json({ error: 'Unexpected generation request' }, 409);
          }
          if (pathname.endsWith('/games') || pathname.includes('/games/')) return json({ games: [], items: [], counts: {}, total: 0, nextOffset: null });
          if (!signedIn) return json({ code: 'UNAUTHORIZED', errorCode: 'auth_required', sessionExpired: false, error: 'Authentication required' }, 401);
          if (pathname.endsWith('/account/summary')) return json({ authenticated: true, user: { id: 'fixture-user' }, activeWorkspace: { id: 'fixture-workspace' }, billing: { plan: 'free' } });
          if (pathname.endsWith('/settings/agents')) return json({ agents: [agent] });
          if (pathname.endsWith('/agent-runtimes')) return json({ deploymentMode: 'cloud', defaultRuntimeId: PILOT_RUNTIME_ID, localDirectAvailable: false, runtimes: [{ id: PILOT_RUNTIME_ID, kind: 'remote-service', name: 'Cloud', status: 'online', agents: [agent], runnableAgentIds: ['pilot'] }] });
          if (pathname.endsWith('/projects')) return json({ projects: [], sessions: [] });
          if (pathname.endsWith('/super-agent/chats')) return json({ conversations: [] });
          return json({});
        })().catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
      });
      const identity = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<a href="' + origin + '/auth/callback">Complete fixture login</a>');
      });
      try {
        product.listen(0, '127.0.0.1'); identity.listen(0, '127.0.0.1');
        await Promise.all([once(product, 'listening'), once(identity, 'listening')]);
        origin = 'http://127.0.0.1:' + product.address().port;
        idp = 'http://127.0.0.1:' + identity.address().port;
        await context.route('**/*', route => [origin, idp].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
        if (protectedEmail) {
          // Completely synthetic provider script; no real Turnstile traffic or token.
          await context.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.fulfill({
            contentType: 'application/javascript',
            body: `let count = 0;
              const widgets = new Map();
              window.turnstile = {
                render(node, options) {
                  if (options.sitekey !== 'fixture-site' || options.action !== 'embedded_email') throw Error('Wrong widget contract');
                  const id = String(++count);
                  const button = document.createElement('button');
                  button.type = 'button';
                  button.textContent = 'Complete fixture security check';
                  button.dataset.fixtureTheme = options.theme;
                  button.style.width = '100%';
                  button.style.height = '65px';
                  button.onclick = () => { button.disabled = true; options.callback('fixture-challenge-' + id); };
                  node.append(button);
                  widgets.set(id, button);
                  return id;
                },
                remove(id) { widgets.get(id)?.remove(); widgets.delete(id); }
              };`,
          }));
        }
        await context.addInitScript(preference => {
          window.__documentMarker = crypto.randomUUID();
          window.__cspViolations = [];
          document.addEventListener('securitypolicyviolation', event => window.__cspViolations.push(event.effectiveDirective));
          localStorage.setItem('hf-studio-ui-preferences', JSON.stringify({ theme: preference }));
        }, theme);
        const page = await context.newPage();
        await page.goto(origin + returnTo);
        const home = routePath === '/explore';
        const input = home ? page.getByRole('textbox', { name: 'Create anything' }) : page.locator('.om-sa-composer-editor');
        await input.fill(prompt);
        // Capture the canonical route before authentication starts.
        const current = new URL(page.url());
        returnTo = current.pathname + current.search + current.hash;
        const originalDocument = await page.evaluate(() => window.__documentMarker);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Page.enable');
        let navigations = 0;
        cdp.on('Page.frameNavigated', event => { if (!event.frame.parentId) navigations++; });
        await page.getByRole('button', { name: home ? 'Send' : 'Sign in to send', exact: true }).first().click();
        const modal = page.locator('dialog.om-embedded-auth');
        await modal.waitFor();
        await modal.locator('.amr-auth-surface').waitFor();
        if (protectedEmail) await modal.getByRole('button', { name: 'Complete fixture security check' }).waitFor();
        await page.waitForFunction(() => getComputedStyle(document.querySelector('dialog.om-embedded-auth')).opacity === '1');
        const geometry = await modal.evaluate(node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, background: getComputedStyle(node).backgroundColor };
        });
        assert.ok(Math.abs(geometry.x + geometry.width / 2 - geometry.viewportWidth / 2) < 2, 'modal is horizontally centered');
        assert.ok(Math.abs(geometry.y + geometry.height / 2 - geometry.viewportHeight / 2) < 2, 'modal is vertically centered');
        assert.match(geometry.background, /^rgb\(/, 'modal uses a solid theme surface');
        const wide = viewport.width >= 960;
        const showcase = modal.locator('.om-embedded-auth-showcase');
        assert.equal(await showcase.count(), wide ? 1 : 0, 'showcase only mounts on wide screens');
        if (wide) {
          await showcase.getByRole('heading', { name: 'Sign in to build games' }).waitFor();
          const art = await showcase.boundingBox();
          assert.ok(art.width > 400 && art.height > 500, 'showcase reserves a full-height pane');
          await page.waitForFunction(() => {
            const imgs = [...document.querySelectorAll('.om-embedded-auth-showcase img')];
            return imgs.length >= 16 && imgs.every(img => img.complete && img.naturalWidth > 0);
          });
          if (method === 'github') {
            await showcase.getByRole('button', { name: 'create it all' }).click();
            await showcase.getByRole('heading', { name: 'Sign in to create it all' }).waitFor();
            await showcase.getByRole('button', { name: 'access top AI models' }).click();
            await showcase.getByRole('heading', { name: 'Sign in to access top AI models' }).waitFor();
            await showcase.getByRole('button', { name: 'build games' }).click();
            await showcase.getByRole('heading', { name: 'Sign in to build games' }).waitFor();
          }
        }
        const overflow = await modal.evaluate(node => {
          const pane = node.querySelector('.om-embedded-auth-form-pane');
          return node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
            || pane.scrollWidth > pane.clientWidth + 1 || pane.scrollHeight > pane.clientHeight + 1;
        });
        assert.equal(overflow, false, 'initial layout has no clipped or scrolling content');
        const providerLayout = await modal.locator('.amr-auth-surface').evaluate(surface => {
          const bounds = surface.getBoundingClientRect();
          return Array.from(surface.querySelectorAll('.amr-auth-provider')).map(button => {
            const rect = button.getBoundingClientRect();
            const text = button.querySelector('span');
            return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
              && text.scrollWidth <= text.clientWidth + 1
              && text.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(text).lineHeight) + 1;
          });
        });
        assert.ok(providerLayout.every(Boolean), 'provider buttons and hosted redirect notices fit the form');
        assert.deepEqual(await modal.locator('[data-auth-provider]').evaluateAll(buttons => buttons.map(button => button.dataset.authProvider)),
          method === 'apple' ? ['github', 'apple'] : ['google', 'github']);
        if (method !== 'turnstile-missing') {
          if (!wide) assert.equal(await modal.getByLabel('Email address', { exact: true }).getAttribute('placeholder'), 'Enter your email address');
          const inputHeight = await modal.getByLabel('Email address', { exact: true }).evaluate(node => node.getBoundingClientRect().height);
          const actionHeight = await modal.getByRole('button', { name: 'Continue', exact: true }).evaluate(node => node.getBoundingClientRect().height);
          assert.equal(inputHeight, actionHeight, 'authentication input and primary action share the auth density');
          assert.equal(actionHeight, viewport.height <= 860 ? 44 : 48);
          const submit = modal.getByRole('button', { name: 'Continue', exact: true });
          if (!protectedEmail) {
            await submit.hover();
            assert.equal(await submit.evaluate(node => getComputedStyle(node).backgroundColor),
              theme === 'dark' ? 'rgb(223, 229, 220)' : 'rgb(51, 51, 51)', 'shared auth hover keeps its primary fill');
            await page.mouse.move(0, 0);
          }
        }
        const themeInk = await modal.locator('.amr-auth-surface').evaluate(node => getComputedStyle(node).getPropertyValue('--amr-auth-text').trim());
        assert.equal(themeInk, theme === 'dark' ? '#f2f4f0' : '#202020');

        if (process.env.EMBEDDED_AUTH_SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(process.env.EMBEDDED_AUTH_SCREENSHOT_DIR, `embedded-auth-${method}-${theme}-${viewport.width}.png`) });
        }

        if (method === 'github') {
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          await showcase.getByRole('heading', { name: 'Sign in to create it all' }).waitFor();
        }
        if (method === 'github' || method === 'apple' || method === 'google' || method === 'turnstile-missing') {
          const provider = { github: 'GitHub', apple: 'Apple', google: 'Google' }[method];
          assert.deepEqual(await page.evaluate(() => window.__cspViolations), [], 'initial document has no CSP violation');
          if (method === 'turnstile-missing') {
            assert.equal(await modal.getByLabel('Email address', { exact: true }).count(), 0);
            const headingBeforeNotice = await modal.locator('.amr-auth-surface').evaluate(surface => {
              const heading = surface.querySelector('h1');
              const notice = surface.querySelector('.amr-auth-notice');
              return Boolean(heading && notice && heading.getBoundingClientRect().bottom <= notice.getBoundingClientRect().top);
            });
            assert.equal(headingBeforeNotice, true, 'hosted-only guidance follows the shared heading');
            await modal.getByRole('button', { name: 'Continue on OpenDesign', exact: true }).click();
          } else {
            const button = modal.getByRole('button', { name: 'Continue with ' + provider, exact: true });
            assert.match(await button.getAttribute('aria-description'), /opens hosted sign-in/);
            await button.click();
          }
          assert.equal(startAttempts, 0);
          await page.waitForURL(idp + '/login');
          await page.getByRole('link', { name: 'Complete fixture login' }).click();
          await page.waitForURL(origin + returnTo);
          assert.equal(navigations, 2);
        } else {
          await modal.getByLabel('Email address', { exact: true }).fill('fixture@example.test');
          const challenge = modal.getByRole('button', { name: 'Complete fixture security check' });
          if (protectedEmail) {
            await challenge.waitFor();
            assert.equal(await challenge.getAttribute('data-fixture-theme'), theme);
            assert.equal(await modal.getByRole('button', { name: 'Continue', exact: true }).isDisabled(), true);
            assert.equal(startAttempts, 0);
            await challenge.click();
            const submit = modal.getByRole('button', { name: 'Continue', exact: true });
            await submit.hover();
            assert.equal(await submit.evaluate(node => getComputedStyle(node).backgroundColor),
              theme === 'dark' ? 'rgb(223, 229, 220)' : 'rgb(51, 51, 51)', 'challenge enables the same primary hover fill');
          }
          await modal.getByRole('button', { name: 'Continue', exact: true }).click();
          if (method === 'restart') {
            await modal.getByRole('alert').getByText('This code has expired. Send a new code.').waitFor();
            assert.equal(await modal.getByRole('button', { name: 'Continue', exact: true }).isDisabled(), true);
            await modal.getByRole('button', { name: 'Start again', exact: true }).click();
            await modal.getByLabel('Email address', { exact: true }).fill('fixture@example.test');
            assert.equal(beginAttempts, 2);
            assert.ok(cancelledAttempts.includes('fixture-1'));
            await modal.getByRole('button', { name: 'Continue', exact: true }).click();
          }
          if (registration) {
            assert.equal(await modal.getByRole('button', { name: /Resend in \d+s/ }).isDisabled(), true, 'registration starts with a resend cooldown');
            await modal.getByLabel('Verification code').fill('000000');
            await modal.getByRole('button', { name: 'Verify email', exact: true }).click();
            await modal.getByRole('alert').getByText('Incorrect verification code. Check the code and try again.').waitFor();
            await modal.getByLabel('Verification code').fill('123456');
            await modal.getByRole('button', { name: 'Verify email', exact: true }).click();
            await modal.getByLabel('Nickname', { exact: true }).fill('Fixture');
            await modal.getByLabel('Password', { exact: true }).fill('fixture-password');
            await modal.getByRole('button', { name: 'Create your account' }).click();
          } else {
            await modal.getByLabel('Password', { exact: true }).fill('fixture-password');
            if (protectedEmail) {
              await challenge.waitFor();
              assert.equal(await modal.getByRole('button', { name: 'Log in', exact: true }).isDisabled(), true);
              await challenge.click();
            }
            await modal.getByRole('button', { name: 'Log in', exact: true }).click();
            await modal.getByRole('alert').getByText('Incorrect password.').waitFor();
            await modal.getByLabel('Password', { exact: true }).fill('fixture-password');
            if (protectedEmail) {
              assert.equal(await modal.getByRole('button', { name: 'Log in', exact: true }).isDisabled(), true);
              await challenge.click();
            }
            await modal.getByRole('button', { name: 'Log in', exact: true }).click();
          }
          await modal.waitFor({ state: 'hidden' });
          if (protectedEmail) assert.equal(seenChallenges.size, registration ? 1 : 3);
          assert.equal(await page.evaluate(() => window.__documentMarker), originalDocument);
          assert.equal(navigations, 0);
        }
        await page.waitForFunction(({ home, prompt }) => {
          const input = document.querySelector(home ? '.om-home-agent-input' : '.om-sa-composer-editor');
          return (home ? input?.value : input?.textContent) === prompt;
        }, { home, prompt });
        assert.equal(page.url(), origin + returnTo);
        assert.equal(context.pages().length, 1);
        assert.equal(writes.length, 0);
        assert.deepEqual(await page.evaluate(() => window.__cspViolations), [], 'main fixture document has no CSP violation');
      } finally {
        await context.close();
        product.closeAllConnections(); identity.closeAllConnections();
        product.close(); identity.close();
      }
    }
  } finally { await browser.close(); }
});
