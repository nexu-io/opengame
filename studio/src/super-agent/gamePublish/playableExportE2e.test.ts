// @vitest-environment node
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { deflateSync } from 'node:zlib';
import { parse as parseAcorn } from 'acorn';
import { afterEach, describe, expect, it } from 'vitest';
import { gameHttp, GameProjects } from '../../../../game-projects.ts';
import { AssetLibrary } from '../../../../gateway/asset-library.ts';
import { clearPublishBundleCache } from '../../../../gateway/web-publish-bundle.ts';
import { WorkspaceStore } from '../../../../workspace.ts';
import { buildPlayablePackage, loadGameExport, unzipArchive } from './gamePackage';
import { PLAYABLE_NETWORKS } from './playableNetworks';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// Valid 1x1 lossy VP8 WebP
const TINY_WEBP = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64',
);

// Minimal 52-byte 1-channel 8kHz PCM WAV (8 samples of silence)
function makeTinyWav(): Buffer {
  const buf = Buffer.alloc(52);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(44, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(8, 40);
  return buf;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Deterministic incompressible RGB PNG of controllable size (valid signature + IHDR + IDAT + IEND). */
function createIncompressiblePng(width: number, height: number): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let seed = 0x12345678;
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    for (let x = 1; x < stride; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      raw[rowStart + x] = (seed >>> 16) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 0 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Extracts inline classic script bodies from HTML (excluding external-src tags). */
function inlineScriptBodies(html: string): string[] {
  const bodies: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase();
    if (type && !/^(?:text|application)\/javascript$/i.test(type)) continue;
    bodies.push(m[2] ?? '');
  }
  return bodies;
}

const tempWorkspaces: string[] = [];
const liveServers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  clearPublishBundleCache();
  await Promise.all(liveServers.splice(0).map(srv => new Promise<void>(resolve => srv.close(() => resolve()))));
  await Promise.all(tempWorkspaces.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function startLiveWorkspace() {
  const workspaceDir = await mkdtemp(path.join(tmpdir(), 'opengame-playable-e2e-'));
  tempWorkspaces.push(workspaceDir);
  const store = new WorkspaceStore(workspaceDir);
  const library = new AssetLibrary(store);
  const games = new GameProjects(workspaceDir);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await gameHttp(req, res, url, workspaceDir, async () => ({}));
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  liveServers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  clearPublishBundleCache();
  const apiFetch: typeof fetch = (input, init) => {
    const target = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : input;
    return fetch(target, init);
  };
  return { workspaceDir, store, library, games, origin, apiFetch };
}

describe('playableExportE2e', () => {
  it('bundles AI assets, ESM/importmap, dynamic paths & Mintegral/TikTok hooks across all 9 networks through live /export?bundle=classic', async () => {
    const { workspaceDir, store, library, games, apiFetch } = await startLiveWorkspace();

    const spriteSrc = path.join(workspaceDir, 'ai-sprite.png');
    await writeFile(spriteSrc, TINY_PNG);
    const preparedPng = await library.prepare(spriteSrc);
    const pngAsset = await store.lock(() => library.addLocked(preparedPng, {
      name: 'AI Hero Sprite',
      version: { source: 'generated', name: 'AI Hero Sprite' },
    }));
    const pngMediaUrl = `/motion-api/assets/${pngAsset.id}/versions/${pngAsset.versions[0]!.id}/media`;

    const bgmSrc = path.join(workspaceDir, 'ai-bgm.wav');
    await writeFile(bgmSrc, makeTinyWav());
    const preparedWav = await library.prepare(bgmSrc);
    const wavAsset = await store.lock(() => library.addLocked(preparedWav, {
      name: 'AI Theme BGM',
      version: { source: 'generated', name: 'AI Theme BGM' },
    }));
    const wavMediaUrl = `/motion-api/assets/${wavAsset.id}/versions/${wavAsset.versions[0]!.id}/media`;

    const created = await games.create({
      prompt: 'Slacking Playable E2E',
      orientation: 'landscape',
      playableAd: true,
      multiplayer: false,
    });
    const { dir: gameDir } = await games.locate(created.game.id, true);
    await mkdir(path.join(gameDir, 'assets'), { recursive: true });
    await writeFile(path.join(gameDir, 'assets/00.webp'), TINY_WEBP);
    await writeFile(path.join(gameDir, 'assets/01.webp'), TINY_WEBP);
    await writeFile(path.join(gameDir, 'assets/cover.png'), TINY_PNG);

    await games.write(created.game.id, [
      {
        path: 'index.html',
        content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Slacking Test</title>
  <link rel="stylesheet" href="./styles/game.css">
  <script type="importmap">
  {
    "imports": {
      "core-kit": "./src/core.js"
    },
    "scopes": {
      "./nested/": {
        "nested-helper": "./vendor/nested-lib.js"
      }
    }
  }
  </script>
</head>
<body>
  <img id="hero" src="${pngMediaUrl}" alt="hero">
  <audio id="bgm" src="${wavMediaUrl}"></audio>
  <a id="card-dl" href="#card" download="slacking-poster.png">Save</a>
  <button id="cta" onclick="window.__SL_TEST__.openStore()">Install</button>
  <script type="module" src="./src/main.js"></script>
  <script type="module" src="./nested/entry.js"></script>
</body>
</html>`,
      },
      {
        path: 'styles/game.css',
        content: `.hero-bg { background-image: url('${pngMediaUrl}'); color: #fff; }`,
      },
      {
        path: 'data/level.json',
        content: JSON.stringify({ rounds: 3, reward: 'gold' }),
      },
      {
        path: 'src/core.js',
        content: `import levelData from '../data/level.json';
export function bootCore() {
  const frames = [0, 1].map(n => './assets/' + String(n).padStart(2, '0') + '.webp');
  try { localStorage.setItem('slacking_best', String(levelData.rounds)); } catch {}
  const dl = document.createElement('a');
  dl.download = 'slacking-evolution-card.png';
  dl.setAttribute('download', 'slacking-badge.webp');
  window.gameReady?.();
  return frames;
}
export function openStore() {
  window.open('https://apps.apple.com/app/id1', '_blank');
}
export function finishGame() {
  window.gameEnd?.();
  openStore();
}
export function replayGame() {
  window.gameRetry?.();
}`,
      },
      {
        path: 'src/main.js',
        content: `import { bootCore, finishGame, openStore, replayGame } from 'core-kit';
const frames = bootCore();
window.__SL_TEST__ = { frames, finishGame, openStore, replayGame };
const bgm = new Audio('${wavMediaUrl}');
void bgm;`,
      },
      {
        path: 'vendor/nested-lib.js',
        content: `export const nestedTag = 'scoped-ok:' + String(import.meta.url || '');`,
      },
      {
        path: 'nested/entry.js',
        content: `import { nestedTag } from 'nested-helper';
window.__NESTED_TAG__ = nestedTag;`,
      },
    ]);

    // Verify default /export (without ?bundle=classic) preserves ESM/importmap for non-playable targets.
    const defaultExport = await loadGameExport(created.game.id, apiFetch);
    expect(defaultExport).not.toBeNull();
    expect(defaultExport!.html).toContain('type="importmap"');
    expect(defaultExport!.html).toContain('type="module"');

    const decoder = new TextDecoder('utf-8');
    for (const network of PLAYABLE_NETWORKS) {
      const pkg = await buildPlayablePackage(
        created.game.id,
        {
          orientation: 'landscape',
          ios: 'https://apps.apple.com/app/id1',
          android: 'https://play.google.com/store/apps/details?id=com.test',
          buttonText: 'Play Now',
          networkName: network.name,
          slug: 'slacking-test',
        },
        apiFetch,
      );

      expect({
        network: network.id,
        fails: pkg.checks.filter(c => c.tone === 'fail'),
      }).toEqual({ network: network.id, fails: [] });
      expect(pkg.checks.find(c => c.label === 'ES modules')).toMatchObject({ tone: 'ok' });
      expect(pkg.checks.find(c => c.label === 'Local files')).toMatchObject({ tone: 'ok' });
      expect(pkg.checks.find(c => c.label === 'External resources')).toMatchObject({ tone: 'ok' });
      expect(pkg.checks.find(c => c.label === 'localStorage')).toMatchObject({ tone: 'warn', notice: true });

      const raw = new Uint8Array(await pkg.blob.arrayBuffer());
      if (pkg.fileName.endsWith('.zip')) {
        const byName = await unzipArchive(raw);
        const indexHtml = decoder.decode(byName.get('index.html'));
        expect(indexHtml).not.toMatch(/type\s*=\s*["'](?:module|importmap)["']/i);
        expect(indexHtml).not.toContain('/motion-api/assets/');
        for (const [name, bytes] of byName) {
          if (/\.(?:html|css|js)$/i.test(name)) {
            expect(decoder.decode(bytes)).not.toContain('/motion-api/assets/');
          }
        }
        expect(byName.has('assets/00.webp')).toBe(true);
        expect(byName.has('assets/01.webp')).toBe(true);
        expect(byName.has('logic.js')).toBe(false);
        expect(byName.has('client.js')).toBe(false);
        for (const [name, bytes] of byName) {
          if (/\.(?:m?js|cjs)$/i.test(name)) {
            expect(() => parseAcorn(decoder.decode(bytes), { ecmaVersion: 'latest', sourceType: 'script' })).not.toThrow();
          }
        }
        for (const body of inlineScriptBodies(indexHtml)) {
          expect(() => parseAcorn(body, { ecmaVersion: 'latest', sourceType: 'script' })).not.toThrow();
        }
        if (network.id === 'google') {
          expect(indexHtml).toContain('name="ad.orientation" content="landscape"');
          expect(indexHtml).toContain('https://tpc.googlesyndication.com/pagead/gadgets/html5/api/exitapi.js');
          expect(indexHtml).toContain('ExitApi.exit(');
        }
        if (network.id === 'tiktok') {
          expect(indexHtml).toContain('https://sf16-muse-va.ibytedtos.com/obj/union-fe-nc-i18n/playable/sdk/playable-sdk.js');
          expect(indexHtml).toContain('window.openAppStore()');
          expect(JSON.parse(decoder.decode(byName.get('config.json')))).toEqual({
            playable_orientation: 2,
            playable_languages: ['zh', 'en'],
          });
        }
      } else {
        const html = decoder.decode(raw);
        expect(html).not.toMatch(/type\s*=\s*["'](?:module|importmap)["']/i);
        expect(html).not.toContain('/motion-api/assets/');
        expect(html).toContain('data:image/png;base64,');
        expect(html).toContain('data:audio/wav;base64,');
        expect(html).toContain('window.__OM_ASSETS__=');
        expect(html).toContain('"assets/00.webp"');
        expect(html).toContain('"assets/01.webp"');
        expect(html).not.toContain('"assets/cover.png"');
        expect(html).not.toContain('"logic.js"');
        expect(html).not.toContain('"client.js"');
        expect(html).toContain('scoped-ok:');
        expect(html).toContain('slacking_best');

        const scripts = inlineScriptBodies(html);
        expect(scripts.length).toBeGreaterThan(0);
        for (const body of scripts) {
          expect(() => parseAcorn(body, { ecmaVersion: 'latest', sourceType: 'script' })).not.toThrow();
        }

        // Verify the runtime window.__OM_ASSETS__ shim resolves dynamic sprite URLs with zero XHR.
        const assetMapScript = scripts.find(s => s.includes('window.__OM_ASSETS__='));
        expect(assetMapScript).toBeDefined();
        class FakeImg {
          private _src = '';
          get src() { return this._src; }
          set src(v: string) { this._src = v; }
          setAttribute(name: string, value: string) {
            if (name === 'src') this._src = value;
          }
        }
        const fakeWin: Record<string, unknown> = {
          fetch: async () => { throw new Error('unexpected real network fetch'); },
        };
        const ctx = vm.createContext({
          window: fakeWin,
          HTMLImageElement: FakeImg,
          HTMLMediaElement: undefined,
          HTMLSourceElement: undefined,
          atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
          Response: class {
            body: Uint8Array;
            status: number;
            headers: Record<string, string>;
            constructor(body: Uint8Array, init: { status: number; headers: Record<string, string> }) {
              this.body = body;
              this.status = init.status;
              this.headers = init.headers;
            }
          },
        });
        vm.runInContext(assetMapScript!, ctx);
        const img = new FakeImg();
        img.src = './assets/00.webp';
        expect(img.src.startsWith('data:image/webp;base64,')).toBe(true);
        const fetched = await (fakeWin.fetch as (u: string) => Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>)('./assets/01.webp');
        expect(fetched.status).toBe(200);
        expect(fetched.headers['Content-Type']).toBe('image/webp');
        expect(Buffer.from(fetched.body)).toEqual(TINY_WEBP);

        if (network.id === 'mintegral') {
          expect(pkg.checks.find(c => c.label === 'Mintegral hooks')).toMatchObject({ tone: 'ok' });
          expect(html).toContain('window.install');
        }
        if (network.id === 'moloco') {
          expect(pkg.checks.find(c => c.label === 'XMLHttpRequest')).toMatchObject({ tone: 'ok' });
          expect(html).toContain('FbPlayableAd.onCTAClick');
        }
      }
    }
  });

  it('switches Meta packages between 2 MB and 5 MB to ZIP automatically and fails above 5 MB', async () => {
    const { games, apiFetch } = await startLiveWorkspace();
    const created = await games.create({ prompt: 'Meta Auto Zip', orientation: 'portrait', playableAd: true, multiplayer: false });
    const { dir: gameDir } = await games.locate(created.game.id, true);
    await mkdir(path.join(gameDir, 'assets'), { recursive: true });

    // ~2.1 MB incompressible PNG -> base64 single-HTML > 2 MB, raw ZIP ~2.1 MB < 5 MB
    const midPng = createIncompressiblePng(1000, 720);
    expect(midPng.length).toBeGreaterThan(2 * 1024 * 1024);
    expect(midPng.length).toBeLessThan(3 * 1024 * 1024);
    await writeFile(path.join(gameDir, 'assets/big-sprite.png'), midPng);
    await games.write(created.game.id, [{
      path: 'index.html',
      content: '<!DOCTYPE html><html><head><title>Meta</title></head><body><img src="./assets/big-sprite.png"><button onclick="window.openStore()">Play</button></body></html>',
    }]);

    const midPkg = await buildPlayablePackage(created.game.id, {
      orientation: 'portrait',
      ios: 'https://apps.apple.com/app/id2',
      android: 'https://play.google.com/store/apps/details?id=com.meta',
      buttonText: 'Play',
      networkName: 'Meta (≤2 MB)',
      slug: 'meta-mid',
    }, apiFetch);

    expect(midPkg.fileName).toBe('meta-mid-meta.zip');
    expect(midPkg.limitBytes).toBe(5 * 1024 * 1024);
    expect(midPkg.checks.find(c => c.label === 'Package size')).toMatchObject({
      tone: 'ok',
      vars: expect.objectContaining({ limit: 5 }),
    });
    expect(midPkg.checks.filter(c => c.tone === 'fail')).toEqual([]);
    const midZip = await unzipArchive(new Uint8Array(await midPkg.blob.arrayBuffer()));
    const midSprite = midZip.get('assets/big-sprite.png');
    expect(midSprite).toBeDefined();
    expect(Buffer.from(midSprite!)).toEqual(midPng);

    // ~5.4 MB incompressible PNG -> exceeds Meta 5 MB ZIP cap
    clearPublishBundleCache();
    const overPng = createIncompressiblePng(1400, 1300);
    expect(overPng.length).toBeGreaterThan(5 * 1024 * 1024);
    await writeFile(path.join(gameDir, 'assets/big-sprite.png'), overPng);
    const overPkg = await buildPlayablePackage(created.game.id, {
      orientation: 'portrait',
      ios: 'https://apps.apple.com/app/id2',
      android: 'https://play.google.com/store/apps/details?id=com.meta',
      buttonText: 'Play',
      networkName: 'Meta (≤2 MB)',
      slug: 'meta-over',
    }, apiFetch);

    expect(overPkg.fileName).toBe('meta-over-meta.zip');
    expect(overPkg.limitBytes).toBe(5 * 1024 * 1024);
    expect(overPkg.checks.find(c => c.label === 'Package size')).toMatchObject({
      tone: 'fail',
      vars: expect.objectContaining({ limit: 5 }),
    });
  });

  it('reports honest failures for unbundled CDN ESM, missing assets, commented Mintegral hooks, Moloco XHR, and export errors', async () => {
    const { games, apiFetch } = await startLiveWorkspace();

    const badGame = await games.create({ prompt: 'Honest Failures', orientation: 'portrait', playableAd: true, multiplayer: false });
    await games.write(badGame.game.id, [{
      path: 'index.html',
      content: `<!DOCTYPE html>
<html><head><title>Bad</title></head><body>
  <img src="/motion-api/assets/missing-id/versions/v1/media">
  <script type="module">
    import confetti from 'https://cdn.example.com/confetti.mjs';
    void confetti;
  </script>
  <script>
    // window.gameReady(); window.gameEnd(); window.gameRetry();
    var req = new XMLHttpRequest();
    window.openStore();
  </script>
</body></html>`,
    }]);

    const mintegralPkg = await buildPlayablePackage(badGame.game.id, {
      orientation: 'portrait',
      ios: '',
      android: '',
      buttonText: 'Play',
      networkName: 'Mintegral',
      slug: 'bad-mtg',
    }, apiFetch);
    expect(mintegralPkg.checks.find(c => c.label === 'ES modules')).toMatchObject({ tone: 'fail' });
    expect(mintegralPkg.checks.find(c => c.label === 'External resources')).toMatchObject({ tone: 'fail' });
    expect(mintegralPkg.checks.find(c => c.label === 'Local files')).toMatchObject({ tone: 'fail' });
    expect(mintegralPkg.checks.find(c => c.label === 'Mintegral hooks')).toMatchObject({
      tone: 'warn',
      notice: true,
    });

    const molocoPkg = await buildPlayablePackage(badGame.game.id, {
      orientation: 'portrait',
      ios: '',
      android: '',
      buttonText: 'Play',
      networkName: 'Moloco',
      slug: 'bad-moloco',
    }, apiFetch);
    expect(molocoPkg.checks.find(c => c.label === 'XMLHttpRequest')).toMatchObject({ tone: 'fail' });

    await expect(
      buildPlayablePackage(
        badGame.game.id,
        {
          orientation: 'portrait',
          ios: '',
          android: '',
          buttonText: 'Play',
          networkName: 'AppLovin',
          slug: 'err-413',
        },
        async () => new Response(JSON.stringify({ error: 'Package too large' }), {
          status: 413,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    ).rejects.toThrow(/Package too large/);

    await expect(
      buildPlayablePackage(
        badGame.game.id,
        {
          orientation: 'portrait',
          ios: '',
          android: '',
          buttonText: 'Play',
          networkName: 'AppLovin',
          slug: 'err-500',
        },
        async () => new Response('Export boom', { status: 500 }),
      ),
    ).rejects.toThrow(/Could not export the game \(500\)/);
  });
});
