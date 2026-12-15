import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createFakeHost } from '@opendesignai/contracts/testing';
import { ShellProvider } from '@opendesignai/shell-sdk/react';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { build } from 'vite';
import { resolveHost } from '../../../build/resolve-host.ts';
import { gameLocalePlugin } from '../../locales/plugin.ts';

test('mounted translations reuse Studio overrides, load by locale and include lazy Game panes', async t => {
  const root = resolve(import.meta.dirname, '../../..');
  const dir = mkdtempSync(resolve(root, '.game-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = resolve(dir, 'entry.ts');
  writeFileSync(entry, `
    export * from '../../../studio/src/i18n/I18n';
    export { isKnownMessage } from '../../../studio/src/i18n/messages';
    export { systemMessage } from '../../../studio/src/i18n/systemMessages';
    export { catalog } from '../src/locales/catalog';
  `);
  const [bundle] = await build({
    configFile: false, root, logLevel: 'silent',
    plugins: [await resolveHost(), gameLocalePlugin()],
    build: {
      outDir: resolve(dir, 'dist'), lib: { entry, formats: ['es'], fileName: () => 'locale.mjs' },
      rolldownOptions: { external: ['react', '@opendesignai/shell-sdk/react'] },
    },
  });
  const modules = bundle.output.flatMap(chunk => Object.keys(chunk.modules ?? {}));
  assert.ok(!modules.some(id => /studio\/src\/i18n\/(?!assetUploadMessages\.ts$)/.test(id)));
  assert.ok(!modules.some(id => id.includes('studioSaveDiagnostics')));
  assert.ok(bundle.output.some(chunk => chunk.isDynamicEntry));
  const ui = await import(pathToFileURL(resolve(dir, 'dist/locale.mjs')));
  assert.equal(ui.readLocale(), 'en');
  assert.equal(ui.translate('en', '{count} files', { count: 1 }), '1 file');
  assert.equal(ui.catalog.isLocaleLoaded('zh-CN'), false);
  await ui.catalog.ensureLocaleLoaded('zh-CN');
  assert.equal(ui.catalog.isLocaleLoaded('zh-CN'), true);
  assert.equal(ui.catalog.isLocaleLoaded('ja'), false);
  assert.equal(ui.translate('zh-CN', 'Game asset catalog'), '游戏素材库');
  for (const [key, expected] of [
    ['Changes pending', '有待发布更新'], ['Up to date', '已是最新'],
    ['Scan to play on phone', '手机扫码直接玩'],
    ['Scan with your phone camera to open directly', '打开手机相机扫一扫，立即在手机上试玩'],
    ['Publish new link', '发布新链接'], ['Live page stopped', '已停止分享在线页面'],
    ['Drag to orbit. Scroll or pinch to zoom.', '拖动可旋转视角，滚动或双指捏合可缩放。'],
    ['Playback speed', '播放速度'], ['Animation position', '动画进度'], ['{value}s', '2秒'],
  ]) {
    assert.equal(ui.translate('zh-CN', key, { value: 2 }), expected, key);
  }
  assert.equal(ui.sourceMessage('游戏素材库', 'zh-CN'), 'Game asset catalog');
  assert.equal(ui.systemMessage('Uploaded 2.', (key, vars) => ui.translate('zh-CN', key, vars)), '已上传 2 个。');
  const toast = message => ui.systemMessage(message, (key, vars) => ui.translate('zh-CN', key, vars));
  assert.equal(toast('2 files were not uploaded: example.png'), '有 2 个文件没有上传：example.png');
  assert.equal(toast('4 files were not uploaded: Game asset catalog, and more'), '有 4 个文件没有上传：Game asset catalog 等');
  assert.equal(toast('A message can carry 30 files; 2 more were not added'), '一条消息最多带 30 个文件，另有 2 个没有添加');
  assert.equal(toast('2 files were not uploaded:'), '2 files were not uploaded:');
  assert.equal(ui.systemMessage('Game asset catalog', key => ui.translate('zh-CN', key)), '游戏素材库');
  for (const { locale } of ui.languages) {
    if (locale === 'en') continue;
    await ui.catalog.ensureLocaleLoaded(locale);
    for (const [key, file] of [
      ['All games', 'game-studio-ui'], ['Game asset catalog', 'super-agent-ui/' + locale],
      ['Subscription & usage', 'settings-ui'], ['Asset removed', 'assets-ui'],
      ['Could not open project', locale],
      ['Upgrade to Plus to unlock AI game art, SFX & music', 'entitlement-ui'],
      ['Includes 20 concurrent tasks and hosted multimodal models.', 'entitlement-ui'],
    ]) {
      const original = JSON.parse(readFileSync(resolve(root, '../../studio/src/i18n', file + '.json')));
      const dictionary = file === locale || file.includes('/') ? original : original[locale];
      assert.equal(ui.translate(locale, key), dictionary[key] ?? key, locale + ' ' + key);
    }
  }
  const window = new Window({ url: 'https://game.invalid/studios/game' });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(async () => {
    await window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const host = createFakeHost({ product: 'game', state: { locale: 'en' } });
  const container = window.document.createElement('div');
  const view = createRoot(container);
  function CatalogLabel() {
    return ui.useI18n().t('Game asset catalog');
  }
  await act(async () => view.render(createElement(ShellProvider, { context: host.context() },
    createElement(ui.I18nProvider, null, createElement(CatalogLabel)))));
  assert.equal(container.textContent, 'Game asset catalog');
  await act(async () => host.emit('i18n@1', 'localeChanged', { locale: 'zh-CN' }));
  assert.equal(container.textContent, '游戏素材库');
  assert.equal(ui.readLocale(), 'zh-CN');
  await act(async () => view.unmount());
  assert.equal(ui.readLocale(), 'en');
});
