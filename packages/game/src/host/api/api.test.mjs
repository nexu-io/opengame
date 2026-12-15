import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { bindGameHost } from '../binding.ts';
import { gameFetch, getGameFetch, gamePageHideHandler, gameResourceUrl, onGameApiDispose } from './boundary.ts';
import { createGameApi } from './index.ts';
import { apiRelativePath, apiUrl } from './paths.ts';
import { assetMediaUrl } from '../../../../../shared/asset-library.ts';
import { LEGACY_API_PREFIX } from '../../../../../shared/api-paths.ts';
import { productApiPrefix } from '@opendesignai/contracts';

const base = productApiPrefix('game');

function mount(t, fetch, origin = 'https://game.invalid', openStream) {
  const controller = new AbortController();
  const listeners = new Set();
  const account = {
    owner: () => 'owner',
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const signal = controller.signal;
  const api = createGameApi({ sdk: { fetch }, origin, account, signal, openStream });
  const unmount = () => controller.abort();
  const view = new EventTarget();
  const route = { current: () => new URL('/studios/game', origin) };
  bindGameHost({ api, signal, account, route, root: { ownerDocument: { defaultView: view } } });
  t.after(unmount);
  return { api, view, listeners, unmount, switchAccount: () => [...listeners].forEach(fn => fn()) };
}

test('pagehide stops silent work only for the live owner and reattaches after remount', t => {
  let stops = 0;
  let releases = 0;
  const install = gamePageHideHandler(() => stops++, () => releases++);
  const first = mount(t);
  install();
  install();
  first.view.dispatchEvent(new Event('pagehide'));
  assert.equal(stops, 1);
  first.switchAccount();
  first.view.dispatchEvent(new Event('pagehide'));
  assert.equal(stops, 1);
  install();
  first.unmount();
  first.view.dispatchEvent(new Event('pagehide'));
  assert.equal(stops, 1);
  assert.equal(releases, 2);
  const second = mount(t);
  install();
  second.view.dispatchEvent(new Event('pagehide'));
  assert.equal(stops, 2);
});

test('routes registered groups once and rejects account, project and unregistered APIs', async t => {
  const requests = [];
  const { api } = mount(t, async url => {
    requests.push(String(url));
    return new Response('ok');
  });
  for (const [service, path] of [
    ['game', 'games/a/play/index.html?rev=1&rev=2#anchor'],
    ['agent', 'super-agent/chats/a/events'], ['agent', 'settings/agents'],
    ['media', 'assets/a/versions/b/file'], ['media', 'brand-kits/catalog'],
    ['catalog', 'model-catalog/import'], ['catalog', 'models/status'],
    ['publish', 'publish/wechat/state'], ['publish', 'web-publish/game/a'],
  ]) {
    const expected = base + '/' + path;
    assert.equal(api.url(service, path).pathname, expected.split('?')[0]);
    assert.equal(apiRelativePath(expected), '/' + path);
    assert.equal(apiUrl(expected), expected);
    assert.equal(gameResourceUrl('/cloud-api/' + path), expected);
    await gameFetch(LEGACY_API_PREFIX + '/' + path);
    assert.equal(requests.pop(), 'https://game.invalid' + expected);
  }
  for (const path of ['settings/account', 'settings/account/login', 'settings/account/cancel',
    'projects', 'project/status', 'design', 'games-other', 'unknown']) {
    assert.equal(gameResourceUrl('/cloud-api/' + path), '');
    await assert.rejects(gameFetch('/cloud-api/' + path), /mapping/);
  }
  assert.throws(() => api.url('media', '/games/1'), /Wrong Game service/);
  assert.throws(() => apiUrl('games/%2e%2e/agent-runtimes'), /Invalid/);
  assert.equal(gameResourceUrl(LEGACY_API_PREFIX + '/games/%2e%2e/agent-runtimes'), '');
  assert.throws(() => apiUrl('//example.invalid/games'));
  const asset = assetMediaUrl('asset', 'version');
  assert.equal(gameResourceUrl(asset), base + '/assets/asset/versions/version/file');
  assert.equal(gameResourceUrl('https://game.invalid' + asset + '?download=1#v'),
    base + '/assets/asset/versions/version/file?download=1#v');
  assert.equal(gameResourceUrl('//game.invalid' + LEGACY_API_PREFIX + '/projects/one/cover.png'), '');
  assert.equal(gameResourceUrl(LEGACY_API_PREFIX + '/game/assets/a'), base + '/assets/a');
  assert.equal(gameResourceUrl('https://media.invalid/image.png'), 'https://media.invalid/image.png');
  assert.deepEqual(requests, []);
});

test('retains request payloads, caller cancellation, HTTP failures and the mounted transport', async t => {
  const calls = [];
  const { unmount, switchAccount, listeners } = mount(t, async (input, init) => {
    calls.push({ input, init });
    return new Response('conflict', { status: 409 });
  });
  const captured = getGameFetch();
  const file = new Blob(['abc']);
  const response = await gameFetch('/cloud-api/super-agent/uploads', {
    method: 'POST', keepalive: true, headers: { 'X-File-Name': 'a' }, body: file,
  });
  assert.equal(response.status, 409);
  assert.equal(calls[0].init.body, file);
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(calls[0].init.mode, 'same-origin');
  const caller = new AbortController();
  await gameFetch(new Request('https://game.invalid/motion-api/games/a', {
    method: 'PUT', body: 'x', signal: caller.signal, headers: { 'X-Revision': '1' },
  }));
  const { input, init } = calls[1];
  assert.equal(input.url, 'https://game.invalid/api/game/games/a');
  assert.equal(input.method, 'PUT');
  assert.equal(input.headers.get('X-Revision'), '1');
  assert.equal(await input.text(), 'x');
  caller.abort();
  assert.equal(init.signal.aborted, true);
  let released = 0;
  onGameApiDispose(() => released++);
  onGameApiDispose(() => released++, true);
  switchAccount();
  assert.equal(released, 1);
  assert.equal(calls[0].init.signal.aborted, true);
  await assert.rejects(captured(base + '/games'), { name: 'AbortError' });
  unmount();
  assert.equal(released, 2);
  assert.equal(listeners.size, 0);
  mount(t, () => assert.fail('must not reach the replacement mount'));
  await assert.rejects(captured(base + '/games'), { name: 'AbortError' });
});

test('ignores responses returned after account invalidation even if transport ignores cancellation', async t => {
  const { promise, resolve } = Promise.withResolvers();
  const { switchAccount } = mount(t, () => promise);
  const pending = gameFetch(base + '/super-agent/chats');
  switchAccount();
  resolve(new Response('stale'));
  await assert.rejects(pending, { name: 'AbortError' });
});

test('SDK fallback uses the product URL and external reads never forward host headers', async t => {
  const server = createServer((req, res) => res.end(JSON.stringify({ url: req.url, headers: req.headers })));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { unmount } = mount(t, undefined, origin);
  const result = await (await gameFetch(LEGACY_API_PREFIX + '/games/one?revision=active')).json();
  assert.equal(result.url, base + '/games/one?revision=active');
  unmount();
  mount(t, () => assert.fail('external media reached the shell transport'));
  const { headers } = await (await gameFetch(origin + '/media', {
    credentials: 'include', headers: { authorization: 'test-only', 'x-od-release': 'test-only' },
  })).json();
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['x-od-release'], undefined);
  await assert.rejects(gameFetch(origin + '/preview', { mode: 'same-origin', redirect: 'error' }), /Unsupported/);
  await assert.rejects(gameFetch(origin + '/media', { method: 'POST' }), /Unsupported/);
  await assert.rejects(gameFetch('javascript:void(0)'), /Unsupported/);
});

test('named Agent events close once when their account changes', t => {
  const source = new EventTarget();
  let closed = 0;
  source.close = () => closed++;
  const { api, switchAccount } = mount(t, undefined, 'https://game.invalid', url => {
    assert.equal(url.pathname, base + '/super-agent/chats/one/events');
    return source;
  });
  const events = [];
  const url = new URL('https://game.invalid/cloud-api/super-agent/chats/one/events');
  const off = api.events(url, event => events.push(event.type), assert.fail);
  source.dispatchEvent(new MessageEvent('chat'));
  source.dispatchEvent(new MessageEvent('chat-patch'));
  switchAccount();
  source.dispatchEvent(new MessageEvent('chat'));
  off();
  assert.deepEqual(events, ['chat', 'chat-patch']);
  assert.equal(closed, 1);
  assert.throws(() => api.events(new URL('https://other.invalid/api/game/games'), assert.fail, assert.fail));
});
