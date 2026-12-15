import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'vite';
import { productApiPrefix } from '@opendesignai/contracts';
import { LEGACY_API_PREFIX } from '../../../../../shared/api-paths.ts';
import { webPublishRoutes } from '../../../../../shared/web-publish.ts';
import { resolveHost } from '../../../build/resolve-host.ts';
import { mount } from '../account/fixture.mjs';

test('mounted clients route account operations to the host and isolate late tuning commits', async t => {
  const root = resolve(import.meta.dirname, '../../..');
  const dir = mkdtempSync(resolve(root, '.game-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = resolve(dir, 'entry.ts');
  writeFileSync(entry, `
    export { bindGameHost } from '../src/host/binding';
    export { gatewayRequest } from '../../../studio/src/motion/gatewayClient';
    export { assetRequest } from '../../../studio/src/motion/assetClient';
    export { motionApi } from '../../../studio/src/motion/useWorkspace';
    export { useMediaCatalog } from '../../../studio/src/motion/useMediaCatalog';
    export { studioApiFetch, studioProjectUrl } from '../../../studio/src/utils/studioApiFetch';
    export { readPreviewBytes } from '../../../studio/src/motion/gameAssetPreview/formats';
    export { supportsHostedWebPublish, WebPublishApiError, webPublishClient, webPublishErrorKind } from '../../../studio/src/components/webPublishClient';
    export { gameTuningActions, gameTuningSession } from '../../../studio/src/super-agent/gameTuningStore';
    export { createPublishLifetime } from '../../../studio/src/super-agent/gamePublish/gamePublishLifecycle';
    export { resolveMotionExportPlayUrl, resolveMotionExportDownloadUrl } from '../../../studio/src/super-agent/motionExportUrls';
  `);
  const [bundle] = await build({
    configFile: false, root, logLevel: 'silent',
    plugins: [await resolveHost()],
    build: {
      outDir: resolve(dir, 'dist'), lib: { entry, formats: ['es'], fileName: () => 'client.mjs' },
      rolldownOptions: { external: ['react'] },
    },
  });
  const modules = bundle.output.flatMap(chunk => Object.keys(chunk.modules ?? {}));
  assert.ok(modules.some(id => id.endsWith('/host/account/boundary.ts')));
  assert.ok(!modules.some(id => id.endsWith('/gameHostBoundary/account.ts')));
  assert.ok(!modules.some(id => /motion\/(useWorkspace|gatewayClient|assetClient|useMediaCatalog|gatewayCache|diagnosticRequests)\.ts$/.test(id)));
  const ui = await import(pathToFileURL(resolve(dir, 'dist/client.mjs')));
  const accountMount = await mount(t);
  const detachAccount = ui.bindGameHost(accountMount.host);
  try {
    assert.equal((await ui.gatewayRequest('settings/account?refresh=true')).state, 'signed-out');
    const login = await ui.gatewayRequest('settings/account/login', 'POST', { hookId: 'game_publish_signin' });
    assert.equal(login.state, 'authorizing');
    assert.equal(accountMount.state.calls.at(-1)[0], 'login');
    assert.equal((await ui.gatewayRequest('settings/account/cancel', 'POST')).state, 'signed-out');
  } finally {
    detachAccount();
    accountMount.abort();
  }
  const controller = new AbortController();
  const subscribers = new Set();
  const change = () => [...subscribers].forEach(fn => fn());
  const pending = [];
  const draft = Promise.withResolvers();
  const readingDraft = Promise.withResolvers();
  const state = { available: true, values: [{ id: 'speed', value: 1 }], liveValues: { speed: 1 }, savedValues: { speed: 1 } };
  const calls = [];
  const base = productApiPrefix('game');
  const release = ui.bindGameHost({
    signal: controller.signal,
    route: { current: () => new URL('https://game.invalid/studios/game') },
    account: { subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); } },
    api: {
      url(service, path) {
        assert.equal(service, 'media');
        return new URL(base + path, 'https://game.invalid');
      },
      request(url, init) {
        calls.push({ url, init });
        if (url.endsWith('/tuning')) return Promise.resolve(Response.json(state));
        if (url.endsWith('/tuning/draft')) {
          return Promise.resolve({ ok: true, json() { readingDraft.resolve(); return draft.promise; } });
        }
        if (url.endsWith('/tuning/commit')) {
          const task = Promise.withResolvers();
          pending.push(task);
          return task.promise;
        }
        if (url.includes('web-publish')) return Promise.resolve(Response.json({ code: 'STALE' }, { status: 409 }));
        return Promise.resolve(Response.json({ ok: true }));
      },
    },
  });
  t.after(release);
  const clip = { kind: 'motion-export', url: LEGACY_API_PREFIX + '/exports/one/file' };
  assert.equal(ui.resolveMotionExportPlayUrl(clip, true), base + '/exports/one/view');
  assert.equal(ui.resolveMotionExportDownloadUrl(clip, true), base + '/exports/one/download');
  assert.equal(ui.resolveMotionExportPlayUrl(clip, false), base + '/exports/one/file');
  assert.equal(ui.resolveMotionExportDownloadUrl(clip, false), base + '/exports/one/file');
  assert.deepEqual(calls, []);
  await assert.rejects(ui.studioApiFetch('/__hyperframes_config'), /mapping/);
  await assert.rejects(ui.studioApiFetch('https://other.invalid/api/games'), /mapping/);
  await ui.studioApiFetch(ui.studioProjectUrl(LEGACY_API_PREFIX + '/games/a', 'b'));
  assert.equal(calls.at(-1).url, base + '/games/a?projectId=b');
  await assert.rejects(ui.readPreviewBytes(base + '/assets/a', controller.signal, 1), /File too large/);
  assert.equal(calls.at(-1).init.mode, 'same-origin');
  assert.equal(calls.at(-1).init.redirect, 'error');
  await ui.assetRequest({ action: 'list' });
  assert.equal(calls.at(-1).url, base + '/phase1/call');
  assert.equal(JSON.parse(calls.at(-1).init.body).arguments.action, 'list');
  await ui.motionApi('/games?limit=3', {}, 'one two');
  assert.equal(calls.at(-1).url, base + '/games?limit=3&projectId=one%20two');
  await assert.rejects(ui.webPublishClient.list(), ui.WebPublishApiError);
  assert.deepEqual(calls.at(-1), { url: webPublishRoutes.list, init: { method: 'GET' } });
  await assert.rejects(ui.webPublishClient.getStatus('game', 'a', { revision: 'one', refresh: true }),
    error => ui.webPublishErrorKind(error) === 'conflict');
  assert.match(calls.at(-1).url, /revision=one/);
  assert.deepEqual(calls.at(-1).init, { method: 'GET' });
  assert.equal(ui.supportsHostedWebPublish('html'), false);
  for (const kind of ['game', 'motion', 'design']) {
    assert.equal(ui.supportsHostedWebPublish(kind), true);
    await assert.rejects(ui.webPublishClient.publish(kind, 'a'), ui.WebPublishApiError);
    assert.equal(calls.at(-1).init.method, 'POST');
    await assert.rejects(ui.webPublishClient.unpublish(kind, 'a', { filePath: 'index.html' }), ui.WebPublishApiError);
    assert.equal(calls.at(-1).url, webPublishRoutes.target(kind, 'a'));
    assert.equal(calls.at(-1).init.method, 'DELETE');
    assert.equal(JSON.parse(calls.at(-1).init.body).filePath, 'index.html');
  }
  const { gameTuningActions: tuning, gameTuningSession: session } = ui;
  await tuning.load('draft');
  tuning.animatePatch('draft', { speed: 2 }, { persistDraft: true });
  await readingDraft.promise;
  change();
  draft.resolve(state);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session('draft'), null, 'a late draft body cannot recreate the previous account session');
  const old = tuning.commit('same');
  change();
  pending.shift().reject(new Error('old account'));
  await old;
  assert.equal(session('same'), null, 'late failure cannot recreate a session');
  const previous = tuning.commit('same');
  change();
  const current = tuning.commit('same');
  pending.shift().reject(new Error('previous generation'));
  await previous;
  assert.equal(session('same').saving, true, 'old save token is never reused');
  assert.equal(session('same').error, undefined);
  pending.shift().reject(new Error('current generation'));
  await current;
  assert.equal(session('same').error, 'current generation');
  const sessions = new Map([['artifact', {}]]);
  const runs = new Map([['artifact', 1]]);
  const detached = [];
  const publishing = ui.createPublishLifetime(sessions, runs, () => detached.push('released'));
  publishing.activate();
  publishing.activate();
  publishing.autoFixCleanups.set('artifact', detachOnly => detached.push(detachOnly));
  const poll = setInterval(() => assert.fail('detached polling continued'), 10000);
  t.after(() => clearInterval(poll));
  publishing.wechatPolls.set('artifact', poll);
  controller.abort();
  assert.deepEqual(detached, [true, 'released']);
  assert.equal(publishing.generation, 1);
  assert.equal(publishing.wechatPolls.size + publishing.autoFixCleanups.size + runs.size + sessions.size, 0);
  assert.equal(session('same'), null);
  assert.equal(subscribers.size, 0);
});
