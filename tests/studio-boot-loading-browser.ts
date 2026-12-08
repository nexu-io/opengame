// Run after build:studio with node --test tests/studio-boot-loading-browser.ts.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import puppeteer from 'puppeteer-core';

const buildDir = new URL('../studio/build/', import.meta.url);

test('the built startup shell is themed and centered before the Studio JavaScript loads', { timeout: 60_000 }, async () => {
  const html = await readFile(new URL('index.html', buildDir), 'utf8');
  const browser = await puppeteer.launch({
    executablePath: process.env.HYPERFRAMES_BROWSER_PATH || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome'),
    headless: true,
  });
  try {
    const backgrounds: string[] = [];
    for (const theme of ['dark', 'light']) {
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: 1200, height: 800 });
        await page.evaluateOnNewDocument(preference => {
          localStorage.setItem('hf-studio-ui-preferences', JSON.stringify({ theme: preference }));
        }, theme);
        // Exercise only the compiled HTML and its initial stylesheet(s), without
        // any main JS/CSS chunks, remote hosts, account or project requests.
        await page.setRequestInterception(true);
        let requestError: unknown;
        page.on('request', request => void (async () => {
          const url = new URL(request.url());
          if (url.origin !== 'http://studio.test') return void await request.abort();
          if (url.pathname === '/') {
            return void await request.respond({ status: 200, contentType: 'text/html', body: html });
          }
          if (request.resourceType() === 'stylesheet' && /^\/editor-assets\/[\w.-]+\.css$/.test(url.pathname)) {
            const stylesheet = await readFile(new URL('.' + url.pathname, buildDir));
            return void await request.respond({ status: 200, contentType: 'text/css', body: stylesheet });
          }
          // Simulate a main chunk that has not yet arrived; the HTML boot mark
          // and its own CSS must not depend on the main entrypoint.
          await request.abort();
        })().catch(async error => {
          requestError = error;
          if (!request.isInterceptResolutionHandled()) await request.abort().catch(() => undefined);
        }));
        await page.goto('http://studio.test/', { waitUntil: 'domcontentloaded' });
        assert.equal(requestError, undefined, 'startup stylesheet requests should succeed');
        const state = await page.$eval('#root > .motion-loading', element => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const label = element.querySelector('.motion-loading-label')!.getBoundingClientRect();
          const mark = element.querySelector('.motion-loading-mark')!.getBoundingClientRect();
          return {
            theme: document.documentElement.dataset.theme,
            bgToken: style.getPropertyValue('--motion-bg').trim(),
            background: style.backgroundColor,
            height: box.height,
            labelCenter: label.top + label.height / 2,
            markHeight: mark.height,
          };
        });
        assert.equal(state.theme, theme === 'light' ? 'paper' : undefined);
        assert.ok(state.bgToken, `${theme}: startup stylesheet must define the shared background token`);
        assert.notEqual(state.background, 'rgba(0, 0, 0, 0)', theme);
        backgrounds.push(state.background);
        assert.ok(state.height > 780, `${theme}: startup shell must fill the viewport`);
        assert.ok(Math.abs(state.labelCenter - 400) < 80, `${theme}: loading label must be centered`);
        assert.ok(state.markHeight > 0, `${theme}: loading brand mark must be visible`);
      } finally {
        await page.close();
      }
    }
    assert.notEqual(backgrounds[0], backgrounds[1], 'light and dark startup backgrounds must differ');
  } finally {
    await browser.close();
  }
});
