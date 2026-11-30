import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { dispatchGameTool, gameProjectsFor } from '../game-projects.ts';
import { CRAZYGAMES_MEDIA_FILES } from '../gateway/crazygames-media.ts';
import {
  CRAZYGAMES_BASIC_MAX_BYTES,
  CRAZYGAMES_BRIDGE_FILE,
  CRAZYGAMES_FULL_MAX_BYTES,
  CRAZYGAMES_SDK_V3_URL,
  CRAZYGAMES_SUBMIT_URL,
  CrazyGamesPublish,
  crazygamesPublishFor,
  injectCrazyGamesBridge,
  inspectCrazyGamesBundle,
} from '../gateway/crazygames-publish.ts';
import { buildPublishBundle, clearPublishBundleCache } from '../gateway/web-publish-bundle.ts';
import { gameToolAnnotations, gameTools } from '../shared/game-tools.ts';

const BASE_GAME = {
  id: 'star-drift',
  title: 'Star Drift',
  description: 'Dodge asteroids and collect plasma orbs across neon sectors.',
  controls: 'Arrow keys or WASD to steer, Space to boost.',
  genre: 'arcade' as const,
  style: '2d' as const,
  setting: 'space' as const,
  orientation: 'landscape' as const,
  source: 'mine' as const,
  cover: 'assets/cover.png',
  multiplayer: false,
};

test('injectCrazyGamesBridge adds SDK v3 script, bridge, and viewport meta without mutating native games', () => {
  const plainFiles = [
    { file: 'index.html', data: Buffer.from('<!doctype html><html><head><title>Plain</title></head><body><canvas></canvas></body></html>') },
    { file: 'main.js', data: Buffer.from('console.log("ok");') },
  ];
  const injected = injectCrazyGamesBridge(plainFiles, { mode: 'full', includeBridge: true });
  assert.equal(injected.bridgeInjected, true);
  assert.equal(injected.sdkScriptInjected, true);
  assert.equal(injected.viewportInjected, true);
  assert.ok(injected.files.some(file => file.file === CRAZYGAMES_BRIDGE_FILE));
  const entryHtml = injected.files.find(file => file.file === 'index.html')!.data.toString('utf8');
  assert.ok(entryHtml.includes(CRAZYGAMES_SDK_V3_URL));
  assert.ok(entryHtml.includes(`./${CRAZYGAMES_BRIDGE_FILE}`));
  assert.ok(entryHtml.includes('name="viewport"'));

  const audit = inspectCrazyGamesBundle({
    files: injected.files,
    zipBytes: 24_000,
    mode: 'full',
    bridgeInjected: injected.bridgeInjected,
    game: BASE_GAME,
  });
  assert.equal(audit.readyForUpload, true);
  assert.equal(audit.failedCount, 0);
  assert.equal(audit.checks.find(check => check.id === 'sdk-v3')?.tone, 'ok');
  assert.equal(audit.checks.find(check => check.id === 'viewport-keys')?.tone, 'ok');
  assert.equal(audit.listingDraft.suggestedCategory, 'Arcade');

  // Native SDK integration is preserved without injecting a duplicate bridge.
  const nativeFiles = [
    {
      file: 'index.html',
      data: Buffer.from(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><script src="${CRAZYGAMES_SDK_V3_URL}"></script></head><body><script>async function boot(){await window.CrazyGames.SDK.init();window.CrazyGames.SDK.game.gameplayStart();window.CrazyGames.SDK.game.gameplayStop();const m=window.CrazyGames.SDK.game.settings.muteAudio;window.CrazyGames.SDK.game.addSettingsChangeListener(()=>{});window.addEventListener('keydown',e=>{if(e.key==='ArrowUp')e.preventDefault();});}</script></body></html>`),
    },
  ];
  const nativeResult = injectCrazyGamesBridge(nativeFiles, { mode: 'full', includeBridge: true });
  assert.equal(nativeResult.bridgeInjected, false);
  assert.equal(nativeResult.files.some(file => file.file === CRAZYGAMES_BRIDGE_FILE), false);
});

test('inspectCrazyGamesBundle enforces size, file count, SDK v3, third-party ad, external link, and originality checks', () => {
  const dirtyFiles = [
    {
      file: 'index.html',
      data: Buffer.from('<!doctype html><html><head><script src="mraid.js"></script><script src="https://cdn.example.com/lib.js"></script></head><body><a href="https://rival-portal.example/play">More games</a><img src="/motion-api/assets/a1/versions/v1/media"></body></html>'),
    },
  ];

  const fullAudit = inspectCrazyGamesBundle({
    files: dirtyFiles,
    zipBytes: CRAZYGAMES_FULL_MAX_BYTES + 1024,
    mode: 'full',
    bridgeInjected: false,
    game: { ...BASE_GAME, remixOf: 'built-in-template' },
  });

  assert.equal(fullAudit.readyForUpload, false);
  assert.equal(fullAudit.checks.find(check => check.id === 'size')?.tone, 'fail');
  assert.equal(fullAudit.checks.find(check => check.id === 'sdk-v3')?.tone, 'fail');
  assert.equal(fullAudit.checks.find(check => check.id === 'third-party-ads')?.tone, 'fail');
  assert.equal(fullAudit.checks.find(check => check.id === 'external-resources')?.tone, 'fail');
  assert.equal(fullAudit.checks.find(check => check.id === 'outbound-links')?.tone, 'warn');
  assert.equal(fullAudit.checks.find(check => check.id === 'rights')?.tone, 'warn');
  assert.ok(fullAudit.forbiddenSdks.includes('mraid.js'));
  assert.ok(fullAudit.outboundLinks.includes('rival-portal.example'));

  // Basic Launch makes SDK v3 optional (warn) and enforces the 50 MB limit.
  const basicOver = inspectCrazyGamesBundle({
    files: [{ file: 'index.html', data: Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>') }],
    zipBytes: CRAZYGAMES_BASIC_MAX_BYTES + 1,
    mode: 'basic',
    bridgeInjected: false,
    game: BASE_GAME,
  });
  assert.equal(basicOver.checks.find(check => check.id === 'size')?.tone, 'fail');
  assert.equal(basicOver.checks.find(check => check.id === 'sdk-v3')?.tone, 'warn');

  // File count exceeding 1,500 files fails compliance.
  const manyFiles = Array.from({ length: 1501 }, (_, idx) => ({
    file: idx === 0 ? 'index.html' : `assets/tile-${idx}.txt`,
    data: Buffer.from(idx === 0 ? '<!doctype html><html><head></head><body></body></html>' : 'x'),
  }));
  const countAudit = inspectCrazyGamesBundle({
    files: manyFiles,
    zipBytes: 100_000,
    mode: 'basic',
    bridgeInjected: false,
    game: BASE_GAME,
  });
  assert.equal(countAudit.checks.find(check => check.id === 'file-count')?.tone, 'fail');
});

test('CrazyGamesPublish service, MCP tool dispatch, HTTP handler, and validator allow sdk.crazygames.com', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'opengame-crazygames-'));
  try {
    const games = gameProjectsFor(workspace);
    const created = await games.create({ prompt: 'A neon arcade dodger', multiplayer: false });
    const gameId = created.game.id;
    await games.write(gameId, [
      {
        path: 'index.html',
        content: `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Neon Dodger</title>
  <script src="${CRAZYGAMES_SDK_V3_URL}"></script>
</head>
<body>
  <canvas id="c"></canvas>
  <script type="module" src="./src/main.js"></script>
</body>
</html>`,
      },
      {
        path: 'src/main.js',
        content: 'window.__omGame = { getState: () => ({ phase: "playing" }), getStats: () => ({}), sendAction: () => {}, runSelfTests: () => ({ ok: true }) };',
      },
      {
        path: 'design/plan.md',
        content: '# Internal design doc that must never enter the CrazyGames ZIP',
      },
    ]);

    // Validator must allow official CrazyGames SDK v3 script host on regular single-player games.
    const validation = await games.validate(gameId);
    assert.equal(validation.passed, true, JSON.stringify(validation));

    // Initial status starts at step 1 (track — no CrazyGames login required up front) without creating publish/crazygames.json.
    const initialStatus = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'status' }, workspace);
    assert.equal(initialStatus.current, 'track');
    assert.equal(initialStatus.steps.length, 5);
    const { dir } = await games.locate(gameId);
    await assert.rejects(stat(path.join(dir, 'publish', 'crazygames.json')));

    // Read-only inspect does not create publish/crazygames.json.
    const inspectReport = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'inspect', mode: 'full' }, workspace);
    assert.equal(inspectReport.readyForUpload, true);
    assert.equal(inspectReport.bridgeInjected, true);
    assert.ok(inspectReport.fileName.endsWith('-crazygames.zip'));
    await assert.rejects(stat(path.join(dir, 'publish', 'crazygames.json')));

    // Step 1 -> Step 2 (set_mode advances directly to adapt without needing a CrazyGames login).
    const afterMode = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'set_mode', mode: 'full' }, workspace);
    assert.equal(afterMode.current, 'adapt');
    assert.equal(afterMode.mode, 'full');

    // Export writes a clean deflated multi-file ZIP without design/, game.json, or offline serve.mjs launchers,
    // advancing steps adapt + package to done and moving current to qa_tool.
    const exported = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'export', mode: 'full' }, workspace);
    assert.equal(exported.readyForUpload, true);
    assert.equal(exported.current, 'qa_tool');
    assert.ok(exported.savedPath.startsWith('publish/crazygames/'));
    const zipBuffer = await readFile(path.join(dir, exported.savedPath));
    assert.equal(zipBuffer.readUInt32LE(0), 0x04034b50);
    const zipText = zipBuffer.toString('latin1');
    assert.ok(zipText.includes('index.html'));
    assert.ok(zipText.includes('src/main.js'));
    assert.ok(zipText.includes(CRAZYGAMES_BRIDGE_FILE));
    assert.equal(zipText.includes('serve.mjs'), false);
    assert.equal(zipText.includes('design/plan.md'), false);
    assert.equal(zipText.includes('game.json'), false);

    // Confirm qa_tool -> submit -> all done (current === null).
    const afterQa = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'confirm', step: 'qa_tool' }, workspace);
    assert.equal(afterQa.current, 'submit');
    const afterSubmit = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'confirm', step: 'submit' }, workspace);
    assert.equal(afterSubmit.current, null);

    // Changing mode clears build-scoped progress (qa_tool, submit, lastExport) while keeping track confirmed.
    const switchedMode = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'set_mode', mode: 'basic' }, workspace);
    assert.equal(switchedMode.current, 'adapt');
    assert.equal(switchedMode.steps.find((s: { key: string }) => s.key === 'track')?.status, 'done');
    assert.equal(switchedMode.lastExport, null);

    // HTTP adapter serves state, inspect, export, and download ZIP.
    const service = crazygamesPublishFor(workspace);
    const httpState = await service.handle('GET', `/api/publish/crazygames/state/${gameId}`, new URLSearchParams(), async () => ({}));
    assert.equal(httpState.status, 200);
    assert.equal((httpState.data as { current: string }).current, 'adapt');

    const httpInspect = await service.handle('GET', `/api/publish/crazygames/inspect/${gameId}`, new URLSearchParams('mode=full&bridge=1'), async () => ({}));
    assert.equal(httpInspect.status, 200);
    assert.equal((httpInspect.data as { readyForUpload: boolean }).readyForUpload, true);

    const httpDownload = await service.handle('GET', `/api/publish/crazygames/download/${gameId}`, new URLSearchParams(), async () => ({}));
    assert.equal(httpDownload.status, 200);
    assert.equal(httpDownload.contentType, 'application/zip');
    assert.ok(Buffer.isBuffer(httpDownload.data));
    assert.equal((httpDownload.data as Buffer).readUInt32LE(0), 0x04034b50);

    // Tool registration & readOnlyHint annotations match contract.
    const tool = gameTools.find(item => item.name === 'openmotion_game_crazygames');
    assert.ok(tool);
    assert.equal(gameToolAnnotations('openmotion_game_crazygames', { action: 'status' })?.readOnlyHint, true);
    assert.equal(gameToolAnnotations('openmotion_game_crazygames', { action: 'inspect' })?.readOnlyHint, true);
    assert.equal(gameToolAnnotations('openmotion_game_crazygames', { action: 'set_mode' })?.readOnlyHint, false);
    assert.equal(gameToolAnnotations('openmotion_game_crazygames', { action: 'export' })?.readOnlyHint, false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('CrazyGames skips VFS .ompack packing on >40-file games, avoids Cloud bundleCache collision, and catches hidden ad SDKs', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'openmotion-cg-vfs-'));
  clearPublishBundleCache();
  try {
    const games = gameProjectsFor(workspace);
    const created = await games.create({ prompt: 'Multi Asset Arcade', multiplayer: false });
    const gameId = created.game.id;
    const files: Array<{ path: string; content: string }> = [
      {
        path: 'index.html',
        content: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script src="./levels/level-44.js"></script></body></html>',
      },
    ];
    for (let i = 1; i <= 44; i++) {
      files.push({
        path: `levels/level-${i}.js`,
        content: i === 44
          ? 'const adUrl = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"; window.__level44 = adUrl;'
          : `window.__level${i} = ${i};`,
      });
    }
    await games.write(gameId, files);
    const { dir } = await games.locate(gameId);

    // 1. Prime bundleCache with OpenDesign Cloud's default VFS-optimized bundle (optimizeGameBundle: true).
    const cloudBundle = await buildPublishBundle({
      dataDirectory: workspace,
      kind: 'game',
      targetId: gameId,
      sourcePath: dir,
      entryPath: 'index.html',
    });
    assert.ok(cloudBundle.files.some(f => f.file === '_om_packs/vfs.js'), 'Cloud bundle should VFS-pack >40 files');

    // 2. Immediately inspect & export for CrazyGames on the same game: must not reuse VFS bundle and must catch ad SDK in level-44.js.
    const inspectReport = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'inspect', mode: 'full' }, workspace);
    assert.equal(inspectReport.readyForUpload, false);
    assert.ok(inspectReport.checks.some((c: { id: string; tone: string }) => c.id === 'third-party-ads' && c.tone === 'fail'));

    const exported = await dispatchGameTool('openmotion_game_crazygames', { id: gameId, action: 'export', mode: 'full' }, workspace);
    const zipBuffer = await readFile(path.join(dir, exported.savedPath));
    const zipText = zipBuffer.toString('latin1');
    assert.equal(zipText.includes('_om_packs/vfs.js'), false, 'CrazyGames ZIP must not inject _om_packs/vfs.js');
    assert.equal(zipText.includes('.ompack'), false, 'CrazyGames ZIP must not pack .ompack blobs');
    assert.ok(zipText.includes('levels/level-44.js'), 'CrazyGames ZIP must preserve standard multi-file paths');
  } finally {
    clearPublishBundleCache();
    await rm(workspace, { recursive: true, force: true });
  }
});

test('crazygames-bridge.js mutes and restores detached new Audio() instances and AudioContext on CrazyGames muteAudio', async () => {
  const prepared = injectCrazyGamesBridge(
    [{ file: 'index.html', data: Buffer.from('<!doctype html><html><head></head><body></body></html>', 'utf8') }],
    { mode: 'full', includeBridge: true },
  );
  const bridgeFile = prepared.files.find(f => f.file === CRAZYGAMES_BRIDGE_FILE);
  assert.ok(bridgeFile);

  let settingsListener: ((settings: { muteAudio: boolean }) => void) | null = null;
  class FakeAudioElement {
    src: string;
    muted = false;
    constructor(src = '') {
      this.src = src;
    }
    play() {
      return Promise.resolve();
    }
  }
  class FakeAudioContext {
    state: 'running' | 'suspended' = 'running';
    suspend() {
      this.state = 'suspended';
      return Promise.resolve();
    }
    resume() {
      this.state = 'running';
      return Promise.resolve();
    }
  }

  const sandbox: Record<string, unknown> = {
    HTMLMediaElement: FakeAudioElement,
    Audio: FakeAudioElement,
    AudioContext: FakeAudioContext,
    CustomEvent: class {
      type: string;
      init?: unknown;
      constructor(type: string, init?: unknown) {
        this.type = type;
        this.init = init;
      }
    },
    document: {
      hidden: false,
      readyState: 'complete',
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    CrazyGames: {
      SDK: {
        init: () => Promise.resolve(),
        game: {
          settings: { muteAudio: false },
          addSettingsChangeListener: (fn: (settings: { muteAudio: boolean }) => void) => {
            settingsListener = fn;
          },
          loadingStart: () => {},
          loadingStop: () => {},
          gameplayStart: () => {},
          gameplayStop: () => {},
        },
      },
    },
    addEventListener: () => {},
    dispatchEvent: () => {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(bridgeFile.data.toString('utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(settingsListener, 'bridge should register CrazyGames settings change listener');

  const AudioCtor = sandbox.Audio as typeof FakeAudioElement;
  const CtxCtor = sandbox.AudioContext as typeof FakeAudioContext;
  const detachedSfx = new AudioCtor('laser.mp3');
  const ctx = new CtxCtor();
  assert.equal(detachedSfx.muted, false);
  assert.equal(ctx.state, 'running');

  // CrazyGames triggers muteAudio = true: detached Audio + AudioContext must silence, and new Audio created while muted starts muted.
  settingsListener!({ muteAudio: true });
  assert.equal(detachedSfx.muted, true);
  assert.equal(ctx.state, 'suspended');
  const duringMuteSfx = new AudioCtor('boom.mp3');
  assert.equal(duringMuteSfx.muted, true);

  // CrazyGames triggers muteAudio = false: both restore cleanly.
  settingsListener!({ muteAudio: false });
  assert.equal(detachedSfx.muted, false);
  assert.equal(duringMuteSfx.muted, false);
  assert.equal(ctx.state, 'running');
});

test('CrazyGames HTTP POST mode/export endpoints persist progress and omit OpenGame share metadata', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'openmotion-cg-http-'));
  try {
    const games = gameProjectsFor(workspace);
    const created = await games.create({
      prompt: 'Neon Drift Racer — fast arcade racing',
      genre: 'racing',
      orientation: 'landscape',
      multiplayer: false,
    });
    const gameId = created.game.id;
    await games.write(gameId, [
      {
        path: 'index.html',
        content: '<!doctype html><html><head><title>Neon Drift Racer</title></head><body><canvas id="c"></canvas></body></html>',
      },
    ]);

    const service = crazygamesPublishFor(workspace);

    // 1. POST /api/publish/crazygames/mode/:id switches to basic track
    const modeRes = await service.handle('POST', `/api/publish/crazygames/mode/${encodeURIComponent(gameId)}`, new URLSearchParams(), async () => ({ mode: 'basic' }));
    assert.equal(modeRes.status, 200);
    assert.equal((modeRes.data as { mode: string }).mode, 'basic');

    // 2. POST /api/publish/crazygames/export/:id builds & persists ZIP + audit + status
    const exportRes = await service.handle('POST', `/api/publish/crazygames/export/${encodeURIComponent(gameId)}`, new URLSearchParams(), async () => ({ mode: 'full' }));
    assert.equal(exportRes.status, 200);
    const exportData = exportRes.data as { mode: string; readyForUpload: boolean; savedPath: string; lastExport: { fileName: string; failedChecks: number } };
    assert.equal(exportData.mode, 'full');
    assert.equal(exportData.readyForUpload, true);
    assert.equal(exportData.lastExport.failedChecks, 0);

    // 3. Verify exported index.html does NOT contain injected OpenGame OG / portal attribution metadata
    const prepared = await service.preparePackage(gameId, { mode: 'full' });
    assert.equal(prepared.report.readyForUpload, true);
    const zipEntriesText = prepared.data.toString('latin1');
    assert.equal(zipEntriesText.includes('og:site_name'), false, 'CrazyGames ZIP must not inject OpenGame OG tags');
    assert.equal(zipEntriesText.includes('made with OpenGame'), false, 'CrazyGames ZIP must not inject OpenGame branding copy');
  } finally {
    clearPublishBundleCache();
    await rm(workspace, { recursive: true, force: true });
  }
});

test('CrazyGames stages unzipped upload folder, prioritizes i18n.en metadata, detects portal answers, reveals folders safely, and zips media kit', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'openmotion-cg-stage-'));
  const openedDirs: string[] = [];
  try {
    const games = gameProjectsFor(workspace);
    const created = await games.create({
      prompt: '轨道防线 竖屏射击',
      genre: 'shooter',
      orientation: 'portrait',
      multiplayer: false,
    });
    const gameId = created.game.id;
    const { dir } = await games.locate(gameId);

    // Write Chinese default title/html with English i18n metadata + localStorage + touch controls.
    const metaPath = path.join(dir, 'game.json');
    const meta = JSON.parse(await readFile(metaPath, 'utf8'));
    meta.title = '轨道防线';
    meta.description = '中文简介';
    meta.controls = '中文操作';
    meta.i18n = {
      en: {
        title: 'Orbital Guard',
        description: 'Defend the orbital station against three escalating waves.',
        controls: 'Hold and drag to move and fire.',
      },
    };
    await writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');

    await games.write(gameId, [
      {
        path: 'index.html',
        content: '<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>轨道防线</title></head><body><canvas id="c"></canvas><script type="module" src="./main.js"></script></body></html>',
      },
      {
        path: 'main.js',
        content: 'localStorage.setItem("best", "10"); window.addEventListener("pointerdown", () => {});',
      },
    ]);

    const service = new CrazyGamesPublish(workspace, { openDirectory: d => openedDirs.push(d) });
    const exported = await service.exportToWorkspace(gameId, { mode: 'full' });

    // Slug and English listing copy prioritize i18n.en over Chinese title
    assert.equal(exported.fileName, 'orbital-guard-crazygames.zip');
    assert.equal(exported.listingDraft.title, 'Orbital Guard');
    assert.equal(exported.listingDraft.suggestedCategory, 'Shooting');
    assert.ok(exported.listingDraft.suggestedTags.length <= 5, 'CrazyGames enforces max 5 tags');
    assert.equal(exported.portalUrls.submitPortal, CRAZYGAMES_SUBMIT_URL);

    // Portal answers & default-language warning detected accurately
    assert.equal(exported.portalAnswers.progressSave, 'local_storage');
    assert.equal(exported.portalAnswers.supportsMobile, true);
    assert.equal(exported.portalAnswers.onlineMultiplayer, false);
    assert.equal(exported.portalAnswers.defaultLanguage, 'zh-CN');
    assert.equal(exported.portalAnswers.defaultLanguageIsEnglish, false);
    assert.equal(exported.checks.find(c => c.id === 'default-language')?.tone, 'warn');

    // Unzipped upload/ directory staged cleanly with index.html and crazygames-bridge.js at root
    assert.equal(exported.lastExport?.uploadDirRelativePath, 'publish/crazygames/upload');
    const stagedIndex = await readFile(path.join(dir, 'publish', 'crazygames', 'upload', 'index.html'), 'utf8');
    const stagedBridge = await readFile(path.join(dir, 'publish', 'crazygames', 'upload', CRAZYGAMES_BRIDGE_FILE), 'utf8');
    assert.ok(stagedIndex.includes(CRAZYGAMES_BRIDGE_FILE));
    assert.ok(stagedBridge.includes('__omCrazyGamesBridgeLoaded'));

    // Reveal upload folder calls injected OS opener with resolved publish/crazygames/upload path
    const revealRes = await service.handle('POST', `/api/publish/crazygames/reveal/${encodeURIComponent(gameId)}`, new URLSearchParams(), async () => ({ target: 'upload' }));
    assert.equal(revealRes.status, 200);
    assert.equal(openedDirs.length, 1);
    assert.equal(openedDirs[0], path.join(dir, 'publish', 'crazygames', 'upload'));

    // Invalid reveal target is rejected safely
    const badReveal = await service.handle('POST', `/api/publish/crazygames/reveal/${encodeURIComponent(gameId)}`, new URLSearchParams(), async () => ({ target: '../escape' }));
    assert.equal(badReveal.status, 400);

    // Populate all 5 media files -> status detects mediaKit and media-zip downloads all 5 + listing-copy-en.txt
    const mediaDir = path.join(dir, 'publish', 'crazygames', 'media');
    await mkdir(mediaDir, { recursive: true });
    for (const spec of CRAZYGAMES_MEDIA_FILES) {
      await writeFile(path.join(mediaDir, spec.fileName), Buffer.from(`fake-${spec.kind}`));
    }
    const statusWithMedia = await service.status(gameId);
    assert.equal(statusWithMedia.mediaKit?.files.length, 5);

    const mediaZipRes = await service.handle('GET', `/api/publish/crazygames/media-zip/${encodeURIComponent(gameId)}`, new URLSearchParams(), async () => ({}));
    assert.equal(mediaZipRes.status, 200);
    assert.equal(mediaZipRes.contentType, 'application/zip');
    assert.equal(mediaZipRes.filename, 'orbital-guard-crazygames-media.zip');
    const mediaZipText = (mediaZipRes.data as Buffer).toString('latin1');
    for (const spec of CRAZYGAMES_MEDIA_FILES) {
      assert.ok(mediaZipText.includes(spec.fileName), `media zip should contain ${spec.fileName}`);
    }
    assert.ok(mediaZipText.includes('listing-copy-en.txt'));
  } finally {
    clearPublishBundleCache();
    await rm(workspace, { recursive: true, force: true });
  }
});
