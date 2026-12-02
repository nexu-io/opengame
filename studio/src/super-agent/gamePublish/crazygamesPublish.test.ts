// @vitest-environment node
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gameHttp, GameProjects } from '../../../../game-projects.ts';
import { AssetLibrary } from '../../../../gateway/asset-library.ts';
import { clearPublishBundleCache } from '../../../../gateway/web-publish-bundle.ts';
import { WorkspaceStore } from '../../../../workspace.ts';
import { buildPlatformPackage, unzipArchive } from './gamePackage';
import {
  buildCrazyGamesPackageFromLoaded,
  evaluateCrazyGamesChecks,
  findCrazyGamesLeadingSlashPaths,
  inspectCrazyGamesSdk,
} from './crazygamesPackage';

async function zipEntryNames(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names: string[] = [];
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < count; i += 1) {
    const nameLength = view.getUint16(at + 28, true);
    names.push(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

const FULL_SDK_WRAPPER = `
export async function bootCrazyGames(setMuted, setPaused) {
  const sdk = window.CrazyGames?.SDK;
  if (!sdk || sdk.environment === 'disabled') return false;
  sdk.game.loadingStart();
  await sdk.init();
  sdk.game.loadingStop();
  setMuted(Boolean(sdk.game?.settings?.muteAudio));
  sdk.game?.addSettingsChangeListener?.((s) => setMuted(Boolean(s?.muteAudio)));
  return true;
}
export function startRound() {
  window.CrazyGames?.SDK?.game?.gameplayStart();
}
export function endRound() {
  window.CrazyGames?.SDK?.game?.gameplayStop();
}
export function playRewarded(onReward, setMuted, setPaused) {
  const sdk = window.CrazyGames?.SDK;
  if (!sdk || sdk.environment === 'disabled') return;
  sdk.ad.requestAd('rewarded', {
    adStarted: () => { setPaused(true); setMuted(true); },
    adFinished: () => { setPaused(false); setMuted(Boolean(sdk.game?.settings?.muteAudio)); onReward(); },
    adError: () => { setPaused(false); setMuted(Boolean(sdk.game?.settings?.muteAudio)); },
  });
}
export async function hasAdblock() {
  return Boolean(await window.CrazyGames?.SDK?.ad?.hasAdblock?.());
}
`;

describe('CrazyGames /export end-to-end packaging & SDK v3 checks', () => {
  it('bundles real AssetLibrary AI image/audio media via live HTTP /export into a root-index.html zip and exercises red->green compliance checks', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'opengame-crazygames-e2e-'));
    const store = new WorkspaceStore(workspace);
    const library = new AssetLibrary(store);
    const games = new GameProjects(workspace);
    const server = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const handled = await gameHttp(req, res, url, workspace, async () => ({}));
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    clearPublishBundleCache();

    try {
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      );
      const wavBytes = Buffer.from('RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00D\xac\x00\x00\x88X\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00', 'binary');
      const heroPath = path.join(workspace, 'hero.png');
      const bgmPath = path.join(workspace, 'bgm.wav');
      await writeFile(heroPath, pngBytes);
      await writeFile(bgmPath, wavBytes);

      const heroPrepared = await library.prepare(heroPath);
      const heroAsset = await store.lock(() => library.addLocked(heroPrepared, {
        name: 'AI Hero Sprite',
        version: { source: 'generated', name: 'AI Hero Sprite' },
      }));
      const bgmPrepared = await library.prepare(bgmPath);
      const bgmAsset = await store.lock(() => library.addLocked(bgmPrepared, {
        name: 'AI BGM Loop',
        version: { source: 'generated', name: 'AI BGM Loop' },
      }));
      const heroUrl = `/motion-api/assets/${heroAsset.id}/versions/${heroAsset.versions[0].id}/media`;
      const bgmUrl = `/motion-api/assets/${bgmAsset.id}/versions/${bgmAsset.versions[0].id}/media`;

      const { game } = await games.create({
        prompt: 'Skyward Dash',
        genre: 'casual',
        multiplayer: false,
      });
      await games.write(game.id, [
        {
          path: 'index.html',
          content: `<!DOCTYPE html><html><head><title>Skyward Dash</title></head><body><img id="hero" src="${heroUrl}"><script type="module" src="./game.js"></script></body></html>`,
        },
        {
          path: 'game.js',
          content: `// Commented out SDK must not trigger SDK detection: window.CrazyGames.SDK.init();\nwindow.HERO="${heroUrl}";window.BGM="${bgmUrl}";window.CFG="/motion-api/games/${game.id}/play/assets/cfg.json";`,
        },
        {
          path: 'assets/cfg.json',
          content: '{"speed":420}',
        },
      ]);

      const requests: string[] = [];
      const realHttpFetch: typeof fetch = (input, init) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        requests.push(raw);
        return fetch(raw.startsWith('/') ? `${origin}${raw}` : raw, init);
      };

      // 1. Basic Launch build (no SDK): root index.html, _shared-assets bundled, launchers stripped, zero Studio URLs.
      const basicPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch, { orientation: 'landscape' });
      expect(basicPkg.fileName).toBe('skyward-dash-crazygames.zip');
      expect(basicPkg.checks.some(c => c.tone === 'fail')).toBe(false);
      expect(requests).toEqual([
        `/motion-api/games/${encodeURIComponent(game.id)}/export`,
        `/motion-api/games/${encodeURIComponent(game.id)}/files`,
      ]);

      const entryNames = await zipEntryNames(basicPkg.blob);
      expect(entryNames).toContain('index.html');
      expect(entryNames.every(name => !name.startsWith('skyward-dash/'))).toBe(true);

      const extracted = await unzipArchive(new Uint8Array(await basicPkg.blob.arrayBuffer()));
      const expectedHero = `_shared-assets/${heroAsset.id}-${heroAsset.versions[0].id}.png`;
      const expectedBgm = `_shared-assets/${bgmAsset.id}-${bgmAsset.versions[0].id}.wav`;
      expect(extracted.has(expectedHero)).toBe(true);
      expect(extracted.has(expectedBgm)).toBe(true);
      expect(Buffer.from(extracted.get(expectedHero)!)).toEqual(pngBytes);
      expect(Buffer.from(extracted.get(expectedBgm)!)).toEqual(wavBytes);
      for (const launcher of ['serve.mjs', 'Start-Mac.command', 'Start-Windows.bat', 'PLAY-README.txt', 'game.json']) {
        expect(extracted.has(launcher)).toBe(false);
      }

      const decoder = new TextDecoder('utf-8');
      const basicHtml = decoder.decode(extracted.get('index.html')!);
      const basicJs = decoder.decode(extracted.get('game.js')!);
      expect(basicHtml).toContain(`./${expectedHero}`);
      expect(basicHtml).not.toContain('/motion-api/');
      expect(basicJs).toContain(`./${expectedBgm}`);
      expect(basicJs).toContain('./assets/cfg.json');
      expect(basicJs).not.toContain('/motion-api/');
      expect(basicPkg.checks.find(c => c.label === 'CrazyGames SDK v3')).toMatchObject({
        tone: 'ok',
        notice: true,
        value: expect.stringContaining('Basic Launch'),
      });

      // 2. Red -> Green: leading-slash absolute path fails CrazyGames Relative paths check, fixing turns green.
      await games.write(game.id, [
        {
          path: 'index.html',
          content: `<!DOCTYPE html><html><head><title>Skyward Dash</title></head><body><img src="/assets/logo.png"><img src="${heroUrl}"><script type="module" src="./game.js"></script></body></html>`,
        },
      ]);
      clearPublishBundleCache();
      const absPathPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      expect(absPathPkg.checks.find(c => c.label === 'Relative paths')).toMatchObject({
        tone: 'fail',
        vars: { paths: '/assets/logo.png' },
      });

      // Restore relative path + inject PARTIAL SDK v3 -> Relative paths turns green, SDK v3 reports missing hooks (warn).
      await games.write(game.id, [
        {
          path: 'index.html',
          content: `<!DOCTYPE html><html><head><title>Skyward Dash</title><script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script></head><body><img src="${heroUrl}"><script type="module" src="./game.js"></script></body></html>`,
        },
        {
          path: 'game.js',
          content: `window.HERO="${heroUrl}";async function start(){await window.CrazyGames.SDK.init();window.CrazyGames.SDK.ad.requestAd('midgame',{adStarted:()=>{}});}start();`,
        },
      ]);
      clearPublishBundleCache();
      const partialSdkPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      expect(partialSdkPkg.checks.find(c => c.label === 'Relative paths')?.tone).toBe('ok');
      expect(partialSdkPkg.checks.find(c => c.label === 'External resources')).toMatchObject({
        tone: 'ok',
        value: 'None besides CrazyGames SDK v3',
      });
      const partialCheck = partialSdkPkg.checks.find(c => c.label === 'CrazyGames SDK v3');
      expect(partialCheck?.tone).toBe('warn');
      expect(String(partialCheck?.vars?.hooks)).toContain('gameplayStart()');
      expect(String(partialCheck?.vars?.hooks)).toContain('adFinished');
      expect(String(partialCheck?.vars?.hooks)).toContain('settings.muteAudio');

      // 3. Red -> Green: complete Full Launch SDK v3 integration turns SDK check ok (with zero missing hooks),
      // AND verify unresolved Studio URL fails -> fixing turns green.
      const missingMediaUrl = '/motion-api/assets/missing_cg/versions/v2/media';
      await games.write(game.id, [
        { path: 'cgSdk.js', content: FULL_SDK_WRAPPER },
        {
          path: 'game.js',
          content: `import { bootCrazyGames, startRound, endRound, playRewarded, hasAdblock } from './cgSdk.js';window.BROKEN="${missingMediaUrl}";window.__cg={bootCrazyGames,startRound,endRound,playRewarded,hasAdblock};bootCrazyGames(()=>{},()=>{}).then(()=>startRound());`,
        },
      ]);
      clearPublishBundleCache();
      const brokenUrlPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      expect(brokenUrlPkg.checks.find(c => c.label === 'Local files')).toMatchObject({
        tone: 'fail',
        vars: { count: 1, files: missingMediaUrl },
      });

      // Fix unresolved Studio URL -> full green Full Launch package!
      await games.write(game.id, [
        {
          path: 'game.js',
          content: `import { bootCrazyGames, startRound, endRound, playRewarded, hasAdblock } from './cgSdk.js';window.HERO="${heroUrl}";window.__cg={bootCrazyGames,startRound,endRound,playRewarded,hasAdblock};bootCrazyGames(()=>{},()=>{}).then(()=>{startRound();playRewarded(()=>{},()=>{},()=>{});endRound();void hasAdblock();});`,
        },
      ]);
      clearPublishBundleCache();
      const fullGreenPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      expect(fullGreenPkg.checks.some(c => c.tone === 'fail')).toBe(false);
      const fullSdkCheck = fullGreenPkg.checks.find(c => c.label === 'CrazyGames SDK v3');
      expect(fullSdkCheck?.vars).toBeUndefined();
      expect(fullSdkCheck).toMatchObject({
        tone: 'ok',
        notice: true,
        value: 'Full Launch SDK v3 integrated (init, gameplay, ads, muteAudio, AdBlock fallback)',
      });

      // 4. VFS >40 files via real /export: SDK module inside `_om_packs/p0.ompack` still validates cleanly,
      // while unresolved Studio URL inside VFS JSON fails -> fixing turns green.
      const vfsMissingUrl = '/motion-api/assets/vfs_missing_cg/versions/v9/media';
      const levels = Array.from({ length: 42 }, (_, idx) => ({
        path: `levels/l-${String(idx + 1).padStart(2, '0')}.json`,
        content: idx === 41 ? JSON.stringify({ sprite: vfsMissingUrl }) : JSON.stringify({ sprite: heroUrl }),
      }));
      await games.write(game.id, levels);
      clearPublishBundleCache();
      const vfsRedPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      const vfsRedFiles = await unzipArchive(new Uint8Array(await vfsRedPkg.blob.arrayBuffer()));
      expect(vfsRedFiles.has('_om_packs/vfs.js')).toBe(true);
      expect(vfsRedPkg.checks.find(c => c.label === 'Local files')).toMatchObject({
        tone: 'fail',
        vars: { count: 1, files: vfsMissingUrl },
      });

      await games.write(game.id, [
        { path: 'levels/l-42.json', content: JSON.stringify({ sprite: heroUrl }) },
      ]);
      clearPublishBundleCache();
      const vfsGreenPkg = await buildPlatformPackage(game.id, 'crazygames', 'skyward-dash', realHttpFetch);
      expect(vfsGreenPkg.checks.some(c => c.tone === 'fail')).toBe(false);
      expect(vfsGreenPkg.checks.find(c => c.label === 'CrazyGames SDK v3')?.tone).toBe('ok');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('enforces 1,500 file limit and 50 MB warn / 250 MB fail size gates with red->green verification', async () => {
    const html = '<!DOCTYPE html><html><head><title>Limits</title></head><body><canvas></canvas></body></html>';
    const manyFiles = new Map<string, Uint8Array>([['index.html', new TextEncoder().encode(html)]]);
    for (let i = 0; i < 1505; i += 1) {
      manyFiles.set(`tiles/t-${i}.txt`, new Uint8Array([49]));
    }
    const tooManyPkg = await buildCrazyGamesPackageFromLoaded('many-files', {
      files: manyFiles,
      html,
      fileCount: manyFiles.size,
      missing: [],
    });
    expect(tooManyPkg.checks.find(c => c.label === 'File count')).toMatchObject({
      tone: 'fail',
      vars: { count: 1506, limit: 1500 },
    });

    const trimmedFiles = new Map<string, Uint8Array>([...manyFiles.entries()].slice(0, 1400));
    const okCountPkg = await buildCrazyGamesPackageFromLoaded('many-files', {
      files: trimmedFiles,
      html,
      fileCount: trimmedFiles.size,
      missing: [],
    });
    expect(okCountPkg.checks.find(c => c.label === 'File count')).toMatchObject({
      tone: 'ok',
      vars: { count: 1400, limit: 1500 },
    });

    const over50MbBasic = evaluateCrazyGamesChecks({
      bytes: 55 * 1024 * 1024,
      fileCount: 10,
      html,
      missingFiles: [],
      entries: [{ name: 'index.html', data: html }],
    });
    expect(over50MbBasic.checks.find(c => c.label === 'Package size')).toMatchObject({
      tone: 'warn',
      notice: true,
    });

    const over250Mb = evaluateCrazyGamesChecks({
      bytes: 260 * 1024 * 1024,
      fileCount: 10,
      html,
      missingFiles: [],
      entries: [{ name: 'index.html', data: html }],
    });
    expect(over250Mb.checks.find(c => c.label === 'Package size')).toMatchObject({
      tone: 'fail',
      vars: { limit: 250 },
    });

    const under50Mb = evaluateCrazyGamesChecks({
      bytes: 12 * 1024 * 1024,
      fileCount: 10,
      html,
      missingFiles: [],
      entries: [{ name: 'index.html', data: html }],
    });
    expect(under50Mb.checks.find(c => c.label === 'Package size')?.tone).toBe('ok');

    // Verify comment ignoring and relative path detection helpers directly.
    const commentOnly = inspectCrazyGamesSdk([
      { name: 'index.html', data: '<!DOCTYPE html><html><body><!-- <script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script> --></body></html>' },
      { name: 'game.js', data: '// CrazyGames.SDK.init();\nconst a = 1;' },
    ]);
    expect(commentOnly.mode).toBe('basic');

    expect(findCrazyGamesLeadingSlashPaths(
      '<img src="/images/a.png"><img src="//cdn.example.com/b.png"><img src="/motion-api/assets/x/versions/y/media">',
      [{ name: 'game.js', text: 'const p = "/assets/sprite.png"; const ok = "./assets/sprite.png";' }],
    )).toEqual(['/images/a.png', '/assets/sprite.png']);
  });
});
