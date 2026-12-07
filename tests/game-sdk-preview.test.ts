import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { gameHttp, GameProjects } from '../game-projects.ts';
import { installStandardGameBridge } from '../packages/opengame-sdk/src/index.ts';
import { buildAudioGuardScript, buildGameAudioBridgeScript } from '../shared/preview-bridge.ts';
import { buildGameAdsMockScript, GAME_SDK_ALL_GLOBAL_NAMES } from '../shared/game-sdk/index.ts';

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function extractScriptBody(tag: string): string {
  const match = tag.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
  assert.ok(match, 'Expected inline <script> tag');
  return match[1];
}

test('Game HTTP preview injects OpenDesignGameSDK MockAdapter without relaxing preview CSP', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'opengame-sdk-preview-'));
  const games = new GameProjects(workspace);
  const created = await games.create({ prompt: 'Test preview ads injection', multiplayer: false });
  await games.updateMeta(created.game.id, {
    ads: {
      placements: [
        { id: 'revive', kind: 'rewarded', label: 'Revive once' },
        { id: 'level_end', kind: 'interstitial', label: 'Stage end', minIntervalSec: 60 },
      ],
    },
  });
  await games.write(created.game.id, [
    { path: 'index.html', content: '<!doctype html><html><head><title>Preview</title></head><body><div id="game"></div></body></html>' },
  ]);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void gameHttp(req, res, url, workspace, async () => ({}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const res = await fetch(`${base}/api/games/${encodeURIComponent(created.game.id)}/play/index.html?adsMock=rewarded`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') ?? '';
    // Preview CSP must never allow external ad SDK origins.
    assert.doesNotMatch(csp, /adsgram|libtl|poki|crazygames|googlesyndication|applixir/i);

    const html = await res.text();
    assert.match(html, /<script data-om-game-ads-mock="1">/);
    assert.match(html, /"id":"revive"/);
    assert.match(html, /"minIntervalSec":60/);

    // Raw fetch (`sec-fetch-dest: empty`, no preview flags) keeps source HTML untouched for code viewer/export.
    const rawRes = await fetch(`${base}/api/games/${encodeURIComponent(created.game.id)}/play/index.html`, {
      headers: { 'sec-fetch-dest': 'empty' },
    });
    assert.equal(rawRes.status, 200);
    const rawHtml = await rawRes.text();
    assert.doesNotMatch(rawHtml, /data-om-game-ads-mock/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Preview MockAdapter mounts OpenDesignGameSDK + aliases, supports ?adsMock=, __OM_ADS_TEST__, and AudioGuard mute', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1/api/games/demo/play/index.html?adsMock=rewarded&adsMockDelay=0',
    runScripts: 'dangerously',
  });
  try {
    const win = dom.window as unknown as Record<string, any>;
    dom.window.eval(extractScriptBody(buildAudioGuardScript()));
    dom.window.eval(extractScriptBody(buildGameAdsMockScript({
      placements: [
        { id: 'revive', kind: 'rewarded', label: 'Revive' },
        { id: 'level_end', kind: 'interstitial', label: 'End', minIntervalSec: 60 },
      ],
    })));

    for (const globalName of GAME_SDK_ALL_GLOBAL_NAMES) {
      assert.equal(win[globalName], win.OpenDesignGameSDK, `${globalName} should alias OpenDesignGameSDK`);
    }
    assert.equal(win.OpenDesignGameSDK.ads.provider, 'mock');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);

    // 1. Rewarded branch via ?adsMock=rewarded
    let pauseSeenMuted = false;
    let resumed = false;
    const rewarded = await win.OpenDesignGameSDK.ads.showRewarded('revive', {
      onPause: () => { pauseSeenMuted = win.__OM_AUDIO_GUARD_CTRL__.isMuted(); },
      onResume: () => { resumed = true; },
    });
    assert.deepEqual(plain(rewarded), { ok: true, rewarded: true, status: 'rewarded', provider: 'mock' });
    assert.equal(pauseSeenMuted, true);
    assert.equal(resumed, true);
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);

    // 2. Manual user mute must NOT be unmuted when an ad finishes via legacy GameBridge alias!
    win.__OM_AUDIO_GUARD_CTRL__.acquireMute('user');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true);
    win.__OM_ADS_TEST__.setMode('dismissed');
    const dismissed = await win.GameBridge.ads.showRewarded('revive');
    assert.deepEqual(plain(dismissed), { ok: false, rewarded: false, status: 'dismissed', provider: 'mock' });
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true, 'Ad release must preserve user mute');
    win.__OM_AUDIO_GUARD_CTRL__.releaseMute('user');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);

    // 3. Unavailable branch via __OM_ADS_TEST__
    win.__OM_ADS_TEST__.setMode('unavailable');
    assert.equal(win.OpenDesignGameSDK.ads.isAvailable('revive'), false);
    const unavailable = await win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.rewarded, false);

    // 4. Interstitial cooldown
    win.__OM_ADS_TEST__.setMode('rewarded');
    const firstInt = await win.OpenDesignGameSDK.ads.showInterstitial('level_end');
    const secondInt = await win.OpenDesignGameSDK.ads.showInterstitial('level_end');
    assert.equal(firstInt.status, 'completed');
    assert.equal(secondInt.status, 'cooldown');

    // 5. Lifecycle logging preserves ready -> gameplayStart -> gameplayStop sequence and optional firstFrameReady
    win.OpenDesignGameSDK.lifecycle.ready();
    win.OpenDesignGameSDK.lifecycle.gameplayStart();
    win.OpenDesignGameSDK.lifecycle.gameplayStop();
    assert.deepEqual(plain(win.__OM_ADS_TEST__.getLifecycle()), ['ready', 'gameplayStart', 'gameplayStop']);

    win.__OM_ADS_TEST__.reset();
    win.OpenDesignGameSDK.lifecycle.firstFrameReady();
    win.OpenDesignGameSDK.lifecycle.firstFrameReady();
    assert.deepEqual(plain(win.__OM_ADS_TEST__.getLifecycle()), ['firstFrameReady']);
  } finally {
    dom.window.close();
  }
});

test('Preview interactive modal renders 3 branches, respects countdown, and GameAudioBridge exposes __OM_AUDIO_GUARD_CTRL__', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1/api/games/demo/play/index.html',
    runScripts: 'dangerously',
  });
  try {
    const win = dom.window as unknown as Record<string, any>;
    const doc = dom.window.document;
    dom.window.eval(extractScriptBody(buildGameAudioBridgeScript()));
    dom.window.eval(extractScriptBody(buildGameAdsMockScript({
      placements: [{ id: 'revive', kind: 'rewarded', label: 'Revive Player' }],
    })));

    assert.equal(typeof win.__OM_AUDIO_GUARD_CTRL__.acquireMute, 'function');

    // Default interactive mode with short 0ms countdown lets us click Claim Reward directly.
    win.__OM_ADS_TEST__.setDelayMs(0);
    const rewardedPromise = win.OpenDesignGameSDK.ads.showRewarded('revive');
    const modal = doc.querySelector('[data-om-ads-mock-modal="1"]');
    assert.ok(modal, 'Interactive mock modal should mount');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true);

    // Single-Flight mutex while modal is open.
    const busyRes = await win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.equal(busyRes.status, 'busy');

    const claimBtn = modal.querySelector('[data-om-ads-action="rewarded"]') as HTMLButtonElement;
    assert.ok(claimBtn);
    assert.equal(claimBtn.disabled, false);
    claimBtn.click();
    const res1 = await rewardedPromise;
    assert.deepEqual(plain(res1), { ok: true, rewarded: true, status: 'rewarded', provider: 'mock' });
    assert.equal(doc.querySelector('[data-om-ads-mock-modal="1"]'), null);
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);

    // Interactive dismiss branch during active countdown (claim button disabled before 3s).
    win.__OM_ADS_TEST__.setDelayMs(3000);
    const dismissedPromise = win.OpenDesignGameSDK.ads.showRewarded('revive');
    const modal2 = doc.querySelector('[data-om-ads-mock-modal="1"]');
    assert.ok(modal2);
    const claimBtn2 = modal2.querySelector('[data-om-ads-action="rewarded"]') as HTMLButtonElement;
    assert.equal(claimBtn2.disabled, true, 'Claim button must stay disabled during 3s countdown');
    const dismissBtn = modal2.querySelector('[data-om-ads-action="dismissed"]') as HTMLButtonElement;
    dismissBtn.click();
    const res2 = await dismissedPromise;
    assert.deepEqual(plain(res2), { ok: false, rewarded: false, status: 'dismissed', provider: 'mock' });
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);

    // Interactive unavailable branch.
    const unavailPromise = win.OpenDesignGameSDK.ads.showRewarded('revive');
    const modal3 = doc.querySelector('[data-om-ads-mock-modal="1"]');
    assert.ok(modal3);
    (modal3.querySelector('[data-om-ads-action="unavailable"]') as HTMLButtonElement).click();
    const res3 = await unavailPromise;
    assert.equal(res3.status, 'unavailable');
    assert.equal(res3.rewarded, false);

    // Mid-flight reset() must abort modal, release AudioGuard mute, fire onResume, and unlock activeFlight.
    let resetResumed = false;
    win.__OM_ADS_TEST__.setDelayMs(3000);
    const inFlightPromise = win.OpenDesignGameSDK.ads.showRewarded('revive', {
      onResume: () => { resetResumed = true; },
    });
    assert.ok(doc.querySelector('[data-om-ads-mock-modal="1"]'));
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true);
    win.__OM_ADS_TEST__.reset();
    const resetSettled = await inFlightPromise;
    assert.equal(resetSettled.status, 'dismissed');
    assert.equal(resetSettled.code, 'MOCK_RESET');
    assert.equal(resetResumed, true);
    assert.equal(doc.querySelector('[data-om-ads-mock-modal="1"]'), null);
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);
    assert.equal(win.__OM_ADS_TEST__.getHistory().length, 0, 'Reset must not retain aborted flight history');

    win.__OM_ADS_TEST__.setMode('rewarded');
    win.__OM_ADS_TEST__.setDelayMs(0);
    const afterReset = await win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.equal(afterReset.rewarded, true);

    // External DOM wipe while interactive modal is open must settle via isConnected guard without leaking mute.
    win.__OM_ADS_TEST__.setMode('interactive');
    win.__OM_ADS_TEST__.setDelayMs(3000);
    const detachedPromise = win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.ok(doc.querySelector('[data-om-ads-mock-modal="1"]'));
    doc.body.innerHTML = '';
    const detachedRes = await detachedPromise;
    assert.equal(detachedRes.status, 'dismissed');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);
  } finally {
    dom.window.close();
  }
});

test('Preview MockAdapter normalizes setNextResult, aligns banner events/error/hideBanner, and preserves postMessage mute toggles', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1/api/games/demo/play/index.html?adsMock=rewarded&adsMockDelay=0',
    runScripts: 'dangerously',
  });
  try {
    const win = dom.window as unknown as Record<string, any>;
    const doc = dom.window.document;
    dom.window.eval(extractScriptBody(buildGameAudioBridgeScript()));
    dom.window.eval(extractScriptBody(buildGameAdsMockScript({
      placements: [
        { id: 'revive', kind: 'rewarded', label: 'Revive' },
        { id: 'level_end', kind: 'interstitial', label: 'End' },
        { id: 'menu_banner', kind: 'banner', label: 'Menu Banner' },
      ],
    })));

    // 1. setNextResult normalization parity with Core.
    win.__OM_ADS_TEST__.setNextResult({ status: 'completed' }, 'revive');
    assert.deepEqual(plain(await win.OpenDesignGameSDK.ads.showRewarded('revive')), {
      ok: false,
      rewarded: false,
      status: 'dismissed',
      provider: 'mock',
    });
    win.__OM_ADS_TEST__.setNextResult({ status: 'rewarded', rewarded: false }, 'revive');
    assert.deepEqual(plain(await win.OpenDesignGameSDK.ads.showRewarded('revive')), {
      ok: false,
      rewarded: false,
      status: 'dismissed',
      provider: 'mock',
    });
    win.__OM_ADS_TEST__.setNextResult({ status: 'rewarded' }, 'level_end');
    assert.deepEqual(plain(await win.OpenDesignGameSDK.ads.showInterstitial('level_end')), {
      ok: true,
      rewarded: false,
      status: 'completed',
      provider: 'mock',
    });

    // 2. Banner events, error mode, and scoped hideBanner(placement).
    const events: string[] = [];
    win.OpenDesignGameSDK.ads.onEvent((ev: any) => events.push(`${ev.kind}:${ev.type}`));
    const b1 = await win.OpenDesignGameSDK.ads.showBanner('menu_banner', { position: 'bottom' });
    assert.equal(b1.ok, true);
    assert.ok(doc.querySelector('[data-om-ads-mock-banner="menu_banner"]'));
    assert.deepEqual(events, ['banner:request', 'banner:impression', 'banner:completed']);

    win.OpenDesignGameSDK.ads.hideBanner('other_banner');
    assert.ok(doc.querySelector('[data-om-ads-mock-banner="menu_banner"]'), 'hideBanner with unrelated placement must keep active banner');
    win.OpenDesignGameSDK.ads.hideBanner('menu_banner');
    assert.equal(doc.querySelector('[data-om-ads-mock-banner="menu_banner"]'), null);

    events.length = 0;
    win.__OM_ADS_TEST__.setMode('error');
    const bErr = await win.OpenDesignGameSDK.ads.showBanner('menu_banner');
    assert.equal(bErr.ok, false);
    assert.equal(bErr.status, 'error');
    assert.equal(bErr.code, 'MOCK_ERROR');
    assert.equal(doc.querySelector('[data-om-ads-mock-banner="menu_banner"]'), null);
    assert.deepEqual(events, ['banner:request', 'banner:error']);

    // 3. Studio postMessage mute toggle during active ad preserves user mute after ad ends.
    win.__OM_ADS_TEST__.setMode('interactive');
    win.__OM_ADS_TEST__.setDelayMs(0);
    const adPromise = win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true);
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'om:preview-audio', muted: true },
      source: dom.window.parent,
    }));
    const claimBtn = doc.querySelector('[data-om-ads-action="rewarded"]') as HTMLButtonElement;
    claimBtn.click();
    await adPromise;
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), true, 'User mute sent via om:preview-audio during ad must persist after ad ends');

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: { type: 'om:preview-audio', muted: false },
      source: dom.window.parent,
    }));
    assert.equal(win.__OM_AUDIO_GUARD_CTRL__.isMuted(), false);
  } finally {
    dom.window.close();
  }
});

test('Preview MockAdapter provides single-key storage contract and survives installStandardGameBridge()', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1/api/games/demo/play/index.html?adsMock=rewarded&adsMockDelay=0',
    runScripts: 'dangerously',
  });
  try {
    const win = dom.window as unknown as Record<string, any>;
    dom.window.eval(extractScriptBody(buildGameAdsMockScript({
      placements: [{ id: 'revive', kind: 'rewarded', label: 'Revive' }],
    })));

    // Preview mounts storage compatible with single-key GameBridgeStorage + JSON helpers
    assert.equal(win.OpenDesignGameSDK.storage.provider, 'mock');
    await win.OpenDesignGameSDK.storage.set('bestScore', '420');
    assert.equal(await win.OpenDesignGameSDK.storage.get('bestScore'), '420');
    await win.OpenDesignGameSDK.storage.setJson('stage', 'level_1');
    assert.equal(await win.OpenDesignGameSDK.storage.getJson('stage', 'fallback'), 'level_1');
    await win.OpenDesignGameSDK.storage.remove('bestScore');
    assert.equal(await win.OpenDesignGameSDK.storage.get('bestScore'), null);
    await win.OpenDesignGameSDK.storage.clear();
    assert.equal(await win.OpenDesignGameSDK.storage.getJson('stage', 'fallback'), 'fallback');
    await win.OpenDesignGameSDK.storage.set('level', '42');

    // Calling installStandardGameBridge() inside a preview page must NOT clobber pre-installed mock ads or storage
    const bridge = installStandardGameBridge({ globalScope: win });
    assert.equal(bridge.env.mode, 'preview');
    assert.equal(bridge.ads.provider, 'mock');
    assert.equal(bridge.storage.provider, 'mock');
    assert.equal(await bridge.storage.get('level'), '42');
    await bridge.storage.set('level', '43');
    assert.equal(await win.OpenDesignGameSDK.storage.get('level'), '43');
    assert.equal(win.OpenDesignGameSDK, bridge);
    assert.equal(win.GameBridge, bridge);

    win.__OM_ADS_TEST__.setMode('dismissed');
    const dismissedRes = await win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.equal(dismissedRes.rewarded, false);
    assert.equal(dismissedRes.status, 'dismissed');

    win.OpenDesignGameSDK.lifecycle.ready();
    win.OpenDesignGameSDK.lifecycle.gameplayStart();
    win.OpenDesignGameSDK.lifecycle.gameplayStop();
    assert.deepEqual(plain(win.__OM_ADS_TEST__.getLifecycle()), ['firstFrameReady', 'ready', 'gameplayStart', 'gameplayStop']);
  } finally {
    dom.window.close();
  }
});

test('Preview MockAdapter defaults automated browsers to rewarded while keeping explicit overrides and human interactive previews', async () => {
  const buildWindow = (url: string, webdriver: boolean) => {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url,
      runScripts: 'dangerously',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'webdriver', { value: webdriver, configurable: true });
      },
    });
    const win = dom.window as unknown as Record<string, any>;
    dom.window.eval(extractScriptBody(buildGameAdsMockScript({
      placements: [{ id: 'revive', kind: 'rewarded', label: 'Revive' }],
    })));
    return { dom, win };
  };

  // 1. Automated browser without ?adsMock= must never wait on an unclickable interactive modal.
  const automated = buildWindow('http://127.0.0.1/api/games/demo/play/index.html', true);
  try {
    assert.equal(automated.win.__OM_ADS_TEST__.getMode(), 'rewarded');
    assert.equal(automated.dom.window.document.querySelector('[data-om-ads-mock-modal="1"]'), null);
    const automatedResult = await automated.win.OpenDesignGameSDK.ads.showRewarded('revive');
    assert.deepEqual(plain(automatedResult), { ok: true, rewarded: true, status: 'rewarded', provider: 'mock' });
    assert.equal(automated.dom.window.document.querySelector('[data-om-ads-mock-modal="1"]'), null);
  } finally {
    automated.dom.window.close();
  }

  // 2. Explicit ?adsMock=interactive always wins over webdriver detection.
  const overridden = buildWindow('http://127.0.0.1/api/games/demo/play/index.html?adsMock=interactive', true);
  try {
    assert.equal(overridden.win.__OM_ADS_TEST__.getMode(), 'interactive');
    overridden.win.__OM_ADS_TEST__.setDelayMs(0);
    const pending = overridden.win.OpenDesignGameSDK.ads.showRewarded('revive');
    const modal = overridden.dom.window.document.querySelector('[data-om-ads-mock-modal="1"]');
    assert.ok(modal, 'Explicit ?adsMock=interactive must still mount the interactive modal');
    (modal.querySelector('[data-om-ads-action="rewarded"]') as HTMLButtonElement).click();
    assert.equal((await pending).status, 'rewarded');
  } finally {
    overridden.dom.window.close();
  }

  // 3. Human preview keeps the interactive default.
  const human = buildWindow('http://127.0.0.1/api/games/demo/play/index.html', false);
  try {
    assert.equal(human.win.__OM_ADS_TEST__.getMode(), 'interactive');
    human.win.__OM_ADS_TEST__.setDelayMs(0);
    const pending = human.win.OpenDesignGameSDK.ads.showRewarded('revive');
    const modal = human.dom.window.document.querySelector('[data-om-ads-mock-modal="1"]');
    assert.ok(modal, 'Human preview must keep the interactive modal');
    (modal.querySelector('[data-om-ads-action="rewarded"]') as HTMLButtonElement).click();
    assert.equal((await pending).status, 'rewarded');
  } finally {
    human.dom.window.close();
  }
});
