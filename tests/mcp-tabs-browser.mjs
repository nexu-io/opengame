// Run with node tests/mcp-tabs-browser.mjs [local Studio origin].
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';

test('MCP sliding indicators track the selected tab across widths and themes', async t => {
  const browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const url = new URL('/mcp-setup?entry=workspace&host=codex', process.argv[2] ?? 'http://127.0.0.1:5173');
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const dock = page.locator('.om-mcp-client-dock');
  await dock.waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, theme] of [[1280, 'dark'], [640, 'paper']]) {
    await page.setViewportSize({ width, height: 850 });
    await page.locator('html').evaluate((root, value) => root.dataset.theme = value, theme);
    const tabs = dock.getByRole('tab');
    const count = await tabs.count();
    assert.ok(count >= 3);
    if (width === 640) {
      const rail = page.locator('.om-mcp-client-subbar');
      const next = rail.locator('[data-edge="right"]');
      const previous = rail.locator('[data-edge="left"]');
      const viewport = rail.locator('.om-mcp-client-viewport');
      await next.waitFor();
      assert.equal(await next.getAttribute('data-odui-component'), 'button');
      await next.click();
      await previous.waitFor();
      assert.ok(await viewport.evaluate(el => el.scrollLeft > 0));
      await previous.click();
      await previous.waitFor({ state: 'hidden' });
      assert.equal(await viewport.evaluate(el => el.scrollLeft), 0);
    }
    for (const i of [0, Math.floor(count / 2), count - 1]) {
      const tab = tabs.nth(i);
      await tab.click();
      await verifyAlignment(dock, tab);
    }
    await tabs.last().press('ArrowLeft');
    await verifyAlignment(dock, tabs.nth(count - 2));
  }
});

async function verifyAlignment(list, tab) {
  await tab.page().waitForFunction(element => element.getAttribute('aria-selected') === 'true', await tab.elementHandle(), { timeout: 3000 });
  await list.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(element.getAnimations({ subtree: true }).filter(animation =>
      animation.effect?.getTiming().iterations !== Infinity
    ).map(animation => animation.finished));
  });
  const indicator = list.locator('[data-slot="tabs-indicator"]');
  await indicator.waitFor({ state: 'visible' });
  assert.equal(await indicator.count(), 1);
  const target = await tab.boundingBox();
  const actual = await indicator.boundingBox();
  assert.ok(target && actual && target.width > 0 && target.height > 0);
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(actual[key] - target[key]) <= 1, `${key}: indicator ${actual[key]}, tab ${target[key]}`);
  }
}

test('MCP carousel navigation clears the previews and guest sign-in stays inline', async t => {
  const browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? undefined : 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
  const url = new URL('/mcp-setup', process.argv[2] ?? 'http://127.0.0.1:5173');
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const rows = page.locator('.om-mcp-carousel-viewport');
  await rows.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1672, 1024, 981]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await rows.evaluateAll(viewports => viewports.map(row => {
      const rect = name => row.querySelector('.om-mcp-carousel-' + name).getBoundingClientRect();
      const prev = rect('nav-prev'), next = rect('nav-next'), card = rect('card');
      return [prev.left - Math.max(0, rect('peek-prev').right), card.left - prev.right,
        next.left - card.right, Math.min(innerWidth, rect('peek-next').left) - next.right];
    }));
    assert.equal(bounds.length, 3);
    for (const gaps of bounds) assert.ok(gaps.every(gap => gap > 0), width + 'px carousel gaps ' + gaps);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const strip = page.locator('.om-mcp-entitlement-strip');
  if (await strip.isVisible()) {
    const gap = await strip.locator('button').evaluate(el => getComputedStyle(el).columnGap);
    assert.equal(gap, '4px');
    const centers = await strip.evaluate(el => [...el.children].map(child => {
      const { top, height } = child.getBoundingClientRect();
      return top + height / 2;
    }));
    assert.ok(Math.max(...centers) - Math.min(...centers) < 1);
  }
});
