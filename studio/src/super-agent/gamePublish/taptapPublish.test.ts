// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { validProperties } from '../../../../tracking/core.ts';
import { gamePublishPlatforms, studioEvents } from '../../../../tracking/events.ts';
import { buildPlatformPackage, taptapFolderName, unzipArchive, zipStore } from './gamePackage';
import { ENABLED_PUBLISH_PLATFORMS, GAME_PUBLISH_PLATFORMS, gamePublishPlatform } from './platforms';
import { buildTaptapStoreArt, classifyEdge, coverCrop, pickGameText, screenshotSize, taptapTitleProblem, type Rasterize } from './taptapStoreArt';

const handoffSpy = vi.fn();
vi.mock('../../motion/superAgentHandoff', () => ({
  queueSuperAgentHandoff: (payload: unknown) => handoffSpy(payload),
}));

const { gamePublishActions, resetGamePublishStore } = await import('./gamePublishStore');

const loaded = { html: '<!DOCTYPE html><html><head><title>t</title></head><body><canvas></canvas></body></html>', inlined: 1, missing: [] };

/** Entry names from a stored zip's central directory. */
async function zipNames(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const nameLength = view.getUint16(at + 28, true);
    names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

describe('TapTap publishing', () => {
  it('lists TapTap after the other China mini game platforms and keeps tracking ids in sync', () => {
    expect(ENABLED_PUBLISH_PLATFORMS.slice(0, 4)).toEqual(['wechat', 'douyin-minigame', 'qq', 'taptap']);
    expect([...gamePublishPlatforms].sort()).toEqual(GAME_PUBLISH_PLATFORMS.map(platform => platform.id).sort());
    const taptap = gamePublishPlatform('taptap')!;
    expect(taptap.steps.map(step => step.packageTarget ?? step.kind ?? 'guide')).toEqual(['guide', 'taptap', 'taptap-store', 'guide', 'guide']);
    expect(taptap.steps.flatMap(step => step.links ?? []).every(link => link.href.startsWith('https://developer.taptap.cn/'))).toBe(true);
  });

  it('never describes a running Agent in the TapTap steps, because the user may only be reading them', () => {
    const taptap = gamePublishPlatform('taptap')!;
    const copy = taptap.steps.flatMap(step => [step.title, step.why, ...step.todo]);
    const aboutAgent = copy.filter(line => /\bAgent\b/.test(line));
    expect(aboutAgent).toHaveLength(4);
    for (const line of aboutAgent) expect(line).toMatch(/[Ii]f the Agent is publishing for you|If publishing without the Agent/);
  });

  it('puts the whole game directory inside one top-level folder, as TapTap requires', async () => {
    const disk: Record<string, string> = {
      'index.html': '<!DOCTYPE html><html><head><title>t</title></head><body><script src="cocos-js/cc.js"></script></body></html>',
      'cocos-js/cc.js': 'x'.repeat(400),
      'assets/main/index.js': 'y',
      'game.json': '{}',
    };
    const fetchMock: typeof fetch = async input => {
      const url = String(input);
      if (url.endsWith('/files')) return new Response(JSON.stringify({ files: Object.keys(disk).map(path => ({ path })) }));
      const rel = decodeURIComponent(url.split('/play/')[1] ?? '');
      return rel in disk ? new Response(disk[rel]) : new Response('', { status: 404 });
    };
    const zip = await buildPlatformPackage('g1', 'taptap', 'sling-castle', fetchMock, { orientation: 'portrait' });
    expect(zip.fileName).toBe('sling-castle-taptap.zip');
    const names = await zipNames(zip.blob);
    expect(names[0]).toBe('sling-castle/');
    expect(names.slice(1).sort()).toEqual(['sling-castle/assets/main/index.js', 'sling-castle/cocos-js/cc.js', 'sling-castle/index.html']);
    expect(zip.limitBytes).toBeUndefined();
    expect(zip.checks.find(check => check.label === 'Entry')).toMatchObject({ vars: { folder: 'sling-castle' }, tone: 'ok' });
    expect(zip.checks.find(check => check.label === 'Screen orientation')).toMatchObject({ value: 'Portrait: choose portrait when uploading', tone: 'ok' });
    expect(zip.checks.some(check => check.tone === 'fail')).toBe(false);
    const unknown = await buildPlatformPackage('g1', 'taptap', 'g', fetchMock);
    expect(unknown.checks.find(check => check.label === 'Screen orientation')?.tone).toBe('warn');
    // Other platforms keep index.html at the root.
    expect((await zipNames((await buildPlatformPackage('g1', 'itch', 'g', fetchMock)).blob))).toContain('index.html');
  });

  it('prefers /export for TapTap zips so _shared-assets are bundled and offline helpers are stripped', async () => {
    const assetBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const exportZip = zipStore([
      { name: 'index.html', data: '<!DOCTYPE html><html><head><title>Neon</title></head><body><img src="./_shared-assets/hero-v1.png"></body></html>' },
      { name: '_shared-assets/hero-v1.png', data: assetBytes },
      { name: 'serve.mjs', data: "console.log('Game server running at ' + url);" },
      { name: 'Start-Mac.command', data: '#!/bin/bash\nnode serve.mjs --open\n' },
      { name: 'Start-Windows.bat', data: '@echo off\r\nnode serve.mjs --open\r\n' },
      { name: 'PLAY-README.txt', data: 'Play this game locally\n======================\nBrowsers block ES modules\n' },
    ]);
    const fetchMock: typeof fetch = async input => {
      const url = String(input);
      if (url.endsWith('/export')) return new Response(exportZip, { headers: { 'content-type': 'application/zip' } });
      if (url.endsWith('/files')) return new Response(JSON.stringify({ files: [{ path: 'index.html' }] }));
      throw new Error(`Unexpected raw fetch: ${url}`);
    };
    const pkg = await buildPlatformPackage('g-export', 'taptap', 'neon-hero', fetchMock, { orientation: 'portrait' });
    expect(pkg.checks.some(check => check.tone === 'fail')).toBe(false);
    expect(await zipNames(pkg.blob)).toEqual([
      'neon-hero/',
      'neon-hero/index.html',
      'neon-hero/_shared-assets/hero-v1.png',
    ]);
    const extracted = await unzipArchive(new Uint8Array(await pkg.blob.arrayBuffer()));
    expect(extracted.get('neon-hero/_shared-assets/hero-v1.png')).toEqual(assetBytes);
  });

  it('keeps the zip folder name ASCII', () => {
    expect(taptapFolderName('game-1a2b3c4d')).toBe('game-1a2b3c4d');
    expect(taptapFolderName('a.b c')).toBe('a-b-c');
    expect(taptapFolderName('---')).toBe('game');
  });

  it('flags symbols TapTap does not allow in a game name', () => {
    expect(taptapTitleProblem('弹弓城堡 · 守护者！')).toEqual([]);
    expect(taptapTitleProblem('Sling Castle: Rise (2)')).toEqual([':', '(', ')']);
  });

  it('centre-crops the cover into each size', () => {
    expect(coverCrop(1280, 720, 512, 512)).toEqual({ sx: 280, sy: 0, sw: 720, sh: 720 });
    expect(coverCrop(1280, 720, 1920, 1080)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
    expect(screenshotSize('portrait')).toEqual({ width: 720, height: 1280 });
    expect(screenshotSize(undefined)).toEqual({ width: 1280, height: 720 });
  });

  it('prefers the viewer locale, then Chinese, for the store text', () => {
    const card = { title: 'Sling Castle', description: 'Knock it down.', i18n: { 'zh-CN': { title: '弹弓城堡', description: '把城堡打下来。' } } };
    expect(pickGameText(card, 'ja', 'x')).toEqual({ title: '弹弓城堡', description: '把城堡打下来。' });
    expect(pickGameText({ description: '' }, 'en', 'Fallback')).toEqual({ title: 'Fallback', description: '' });
  });

  it('builds the icon, 16:9 image and store text from the game cover', async () => {
    let orientation = 'landscape';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/motion-api/games/g1') return new Response(JSON.stringify({ title: 'Sling Castle', description: '', cover: '/api/games/g1/play/assets/cover.png', orientation }));
      if (url === '/motion-api/games/g1/play/assets/cover.png') return new Response(new Blob(['png']));
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const sizes: string[] = [];
    const rasterize: Rasterize = async (_source, width, height, type) => { sizes.push(`${width}x${height} ${type}`); return new Blob([new Uint8Array(1000)], { type }); };
    const result = await buildTaptapStoreArt({
      gameId: 'g1', gameTitle: 'Studio title', slug: 'sling-castle', fetchImpl, rasterize,
      decode: async () => ({ width: 1280, height: 720, close() {} }) as ImageBitmap,
      iconEdges: async () => 'art',
    });
    expect(sizes).toEqual(['512x512 image/png', '1920x1080 image/jpeg']);
    expect(result.fileName).toBe('sling-castle-taptap-store-art.zip');
    expect(await zipNames(result.blob)).toEqual(['icon-512.png', 'promo-1920x1080.jpg', 'store-text.txt']);
    const tone = (label: string) => result.checks.find(check => check.label === label)?.tone;
    expect(tone('Icon')).toBe('ok');
    expect(tone('16:9 image')).toBe('ok');
    expect(result.checks.find(check => check.label === 'Name on the 16:9 image')).toMatchObject({
      value: 'Rendered “{title}” on the 1920 × 1080 image with no extra slogans',
      vars: { title: 'Sling Castle' },
      tone: 'ok',
    });
    expect(tone('Cover')).toBe('warn');
    expect(tone('Game name')).toBe('ok');
    expect(tone('Description')).toBe('warn');
    expect(result.checks.find(check => check.label === 'Screenshots')).toMatchObject({
      value: 'Missing {missing} of {count} gameplay screenshots; the Agent captures them in the conversation',
      vars: { missing: 3, count: 3 },
      tone: 'warn',
      notice: true,
    });
    expect(result.screenshots).toEqual({ required: 3, included: 0, missing: 3, files: [] });
    expect(result.gaps).toContainEqual({
      item: 'screenshots',
      missingCount: 3,
      reason: expect.stringContaining('1280×720'),
    });
    // Every reminder the user must act on is shown under the ready package.
    expect(result.checks.filter(check => check.tone === 'warn').every(check => check.notice)).toBe(true);

    // Portrait: missing screenshots report 720×1280 minimum size explicitly.
    orientation = 'portrait';
    const portrait = await buildTaptapStoreArt({
      gameId: 'g1', gameTitle: 'Studio title', slug: 'sling-castle', fetchImpl, rasterize,
      decode: async () => ({ width: 720, height: 1280, close() {} }) as ImageBitmap,
      iconEdges: async () => 'art',
    });
    expect(portrait.checks.find(check => check.label === 'Screenshots')).toMatchObject({
      value: 'Missing {missing} of {count} gameplay screenshots; the Agent captures them in the conversation',
      vars: { missing: 3, count: 3 },
      tone: 'warn',
      notice: true,
    });
    expect(portrait.gaps).toContainEqual({
      item: 'screenshots',
      missingCount: 3,
      reason: expect.stringContaining('720×1280'),
    });
  });

  it('draws only the localized game name on the 1920×1080 promo canvas and enforces < 2 MB JPEG compression', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/motion-api/games/g-canvas') {
        return new Response(JSON.stringify({
          title: 'Neon Castle',
          description: 'Defend the neon gate.',
          cover: '/api/games/g-canvas/play/assets/cover.png',
          orientation: 'landscape',
          i18n: { 'zh-CN': { title: '霓虹城堡', description: '守住霓虹城门。' } },
        }));
      }
      if (url === '/motion-api/games/g-canvas/play/assets/cover.png') return new Response(new Blob(['cover']));
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const canvases: Array<{ width: number; height: number; drawImageCalls: number; gradients: number; fillRectCalls: number; strokeTexts: string[]; fillTexts: string[]; qualities: number[] }> = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;

    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
      if (kind !== '2d') return origGetContext.call(this, kind);
      const record = { width: this.width, height: this.height, drawImageCalls: 0, gradients: 0, fillRectCalls: 0, strokeTexts: [] as string[], fillTexts: [] as string[], qualities: [] as number[] };
      canvases.push(record);
      return {
        imageSmoothingQuality: 'high',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        lineJoin: 'miter',
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        shadowColor: '',
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        save() {},
        restore() {},
        drawImage() { record.drawImageCalls += 1; },
        createLinearGradient() {
          record.gradients += 1;
          return { addColorStop() {} };
        },
        fillRect() { record.fillRectCalls += 1; },
        measureText(text: string) { return { width: text.length * 80 }; },
        strokeText(text: string) { record.strokeTexts.push(text); },
        fillText(text: string) { record.fillTexts.push(text); },
      } as unknown as CanvasRenderingContext2D;
    } as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, cb: BlobCallback, type?: string, quality?: number) {
      const target = canvases.findLast(c => c.width === this.width && c.height === this.height);
      if (target && typeof quality === 'number') target.qualities.push(quality);
      // Simulate JPEG > 2 MB at quality 0.9 so underLimit steps down to 0.8 (< 2 MB).
      const size = type === 'image/jpeg' && (quality ?? 1) >= 0.9 ? 2_300_000 : 120_000;
      cb(new Blob([new Uint8Array(size)], { type: type ?? 'image/png' }));
    };

    try {
      const result = await buildTaptapStoreArt({
        gameId: 'g-canvas',
        gameTitle: 'Fallback Title',
        slug: 'neon-castle',
        locale: 'zh-CN',
        fetchImpl,
        decode: async () => ({ width: 1920, height: 1080, close() {} }) as ImageBitmap,
        iconEdges: async () => 'art',
      });

      const iconCanvases = canvases.filter(c => c.width === 512 && c.height === 512);
      const promoCanvases = canvases.filter(c => c.width === 1920 && c.height === 1080);
      expect(iconCanvases).toHaveLength(1);
      expect(iconCanvases[0]!.fillTexts).toEqual([]);
      expect(promoCanvases).toHaveLength(2);
      expect(promoCanvases[0]!.gradients).toBe(1);
      expect(promoCanvases[0]!.fillRectCalls).toBeGreaterThanOrEqual(2);
      expect(promoCanvases[0]!.strokeTexts).toEqual(['霓虹城堡']);
      expect(promoCanvases[0]!.fillTexts).toEqual(['霓虹城堡']);
      expect(promoCanvases.flatMap(c => c.qualities)).toEqual([0.9, 0.8]);

      const extracted = await unzipArchive(new Uint8Array(await result.blob.arrayBuffer()));
      expect(extracted.get('icon-512.png')?.length).toBe(120_000);
      expect(extracted.get('promo-1920x1080.jpg')?.length).toBe(120_000);
      expect(result.checks.find(c => c.label === '16:9 image')).toMatchObject({ tone: 'ok' });
      expect(result.checks.find(c => c.label === 'Name on the 16:9 image')).toMatchObject({
        tone: 'ok',
        vars: { title: '霓虹城堡' },
      });
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it('packs valid gameplay screenshots from /files, skips contact sheets/duplicates/wrong orientation, compresses >2MB PNGs, and reports partial gaps', async () => {
    const startBytes = new Uint8Array([1, 2, 3, 4]);
    const bigMidBytes = new Uint8Array(2_200_000).fill(7);
    const bossBytes = new Uint8Array([9, 8, 7, 6]);
    const tinyBytes = new Uint8Array([5, 5, 5]);
    const portraitBytes = new Uint8Array([6, 6, 6]);
    const sheetBytes = new Uint8Array([4, 4, 4]);

    const filesPayload = {
      files: [
        { path: 'index.html', bytes: 100 },
        { path: 'assets/cover.png', bytes: 500 },
        { path: 'assets/playtests/room1-1-sheet-11112222.png', bytes: sheetBytes.length },
        { path: 'assets/playtests/room1-1-tiny-33334444.png', bytes: tinyBytes.length },
        { path: 'assets/playtests/room1-1-portrait-55556666.png', bytes: portraitBytes.length },
        { path: 'assets/playtests/room1-1-a_start-77778888.png', bytes: startBytes.length },
        { path: 'assets/playtests/room1-1-b_mid-9999aaaa.png', bytes: bigMidBytes.length },
        { path: 'assets/playtests/room1-1-c_dup-bbbbcccc.png', bytes: startBytes.length },
        { path: 'assets/playtests/room1-1-d_boss-ddddeeee.png', bytes: bossBytes.length },
      ],
    };

    const byUrl: Record<string, Uint8Array> = {
      '/motion-api/games/g-shots/play/assets/cover.png': new Uint8Array([10, 11]),
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-sheet-11112222.png': sheetBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-tiny-33334444.png': tinyBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-portrait-55556666.png': portraitBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-a_start-77778888.png': startBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-b_mid-9999aaaa.png': bigMidBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-c_dup-bbbbcccc.png': startBytes,
      '/motion-api/games/g-shots/play/assets/playtests/room1-1-d_boss-ddddeeee.png': bossBytes,
    };

    const fetchedUrls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      fetchedUrls.push(url);
      if (url === '/motion-api/games/g-shots') {
        return new Response(JSON.stringify({ title: 'Castle Dash', description: 'Fast action.', orientation: 'landscape' }));
      }
      if (url === '/motion-api/games/g-shots/files') {
        return new Response(JSON.stringify(filesPayload));
      }
      const payload = byUrl[url];
      return payload ? new Response(new Blob([payload], { type: 'image/png' })) : new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const decode = async (blob: Blob) => {
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (buf.length === tinyBytes.length && buf[0] === 5) return { width: 800, height: 600, close() {} } as ImageBitmap;
      if (buf.length === portraitBytes.length && buf[0] === 6) return { width: 720, height: 1280, close() {} } as ImageBitmap;
      if (buf.length === bossBytes.length && buf[0] === 9) return { width: 1920, height: 1080, close() {} } as ImageBitmap;
      return { width: 1280, height: 720, close() {} } as ImageBitmap;
    };
    const rasterize: Rasterize = async (_src, width, height, type, quality) => {
      const size = type === 'image/jpeg' && width === 1280 && (quality ?? 1) >= 0.9 ? 2_100_000 : 80_000;
      return new Blob([new Uint8Array(size)], { type });
    };

    const full = await buildTaptapStoreArt({
      gameId: 'g-shots',
      gameTitle: 'Castle Dash',
      orientation: 'landscape',
      slug: 'castle-dash',
      fetchImpl,
      decode,
      rasterize,
      iconEdges: async () => 'art',
    });

    expect(fetchedUrls.some(url => url.includes('-sheet-'))).toBe(false);
    expect(await zipNames(full.blob)).toEqual([
      'icon-512.png',
      'promo-1920x1080.jpg',
      'screenshot-1.png',
      'screenshot-2.jpg',
      'screenshot-3.png',
      'store-text.txt',
    ]);
    const extracted = await unzipArchive(new Uint8Array(await full.blob.arrayBuffer()));
    expect(extracted.get('screenshot-1.png')).toEqual(startBytes);
    expect(extracted.get('screenshot-2.jpg')?.length).toBe(80_000);
    expect(extracted.get('screenshot-3.png')).toEqual(bossBytes);
    expect(full.screenshots).toEqual({
      required: 3,
      included: 3,
      missing: 0,
      files: ['screenshot-1.png', 'screenshot-2.jpg', 'screenshot-3.png'],
    });
    expect(full.gaps).toEqual([]);
    expect(full.checks.find(c => c.label === 'Screenshots')).toMatchObject({
      tone: 'ok',
      vars: { included: 3, count: 3 },
    });
    const storeTxt = new TextDecoder().decode(extracted.get('store-text.txt')!);
    expect(storeTxt).toContain('screenshot-1.png');
    expect(storeTxt).toContain('screenshot-3.png');

    // Partial case: only 1 valid screenshot exists -> packs screenshot-1.png and flags 2 missing.
    filesPayload.files = [
      { path: 'assets/cover.png', bytes: 500 },
      { path: 'assets/playtests/room1-1-a_start-77778888.png', bytes: startBytes.length },
    ];
    const partial = await buildTaptapStoreArt({
      gameId: 'g-shots',
      gameTitle: 'Castle Dash',
      orientation: 'landscape',
      slug: 'castle-dash',
      fetchImpl,
      decode,
      rasterize,
      iconEdges: async () => 'art',
    });
    expect(await zipNames(partial.blob)).toEqual(['icon-512.png', 'promo-1920x1080.jpg', 'screenshot-1.png', 'store-text.txt']);
    expect(partial.screenshots).toEqual({ required: 3, included: 1, missing: 2, files: ['screenshot-1.png'] });
    expect(partial.gaps).toContainEqual({
      item: 'screenshots',
      missingCount: 2,
      reason: expect.stringContaining('Missing 2 of 3'),
    });
    expect(partial.checks.find(c => c.label === 'Screenshots')).toMatchObject({
      tone: 'warn',
      notice: true,
      vars: { included: 1, count: 3, missing: 2 },
    });
  });

  it('classifies white, black and transparent icon borders', () => {
    const fill = (rgba: number[], count = 10) => new Uint8ClampedArray(Array.from({ length: count }, () => rgba).flat());
    expect(classifyEdge(fill([255, 255, 255, 255]))).toBe('white');
    expect(classifyEdge(fill([0, 0, 0, 255]))).toBe('black');
    expect(classifyEdge(fill([0, 0, 0, 0]))).toBe('transparent');
    expect(classifyEdge(fill([40, 120, 60, 255]))).toBe('art');
  });

  it('reports a missing cover instead of building empty art', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    await expect(buildTaptapStoreArt({ gameId: 'g2', gameTitle: 'x', slug: 'x', fetchImpl, decode: vi.fn(), rasterize: vi.fn() })).rejects.toThrow('no cover');
  });

  it('calls fetchImpl unbound so browser window.fetch never throws Illegal invocation while collecting screenshots', async () => {
    const shotA = new Uint8Array([137, 80, 78, 71, 1, 1]);
    const shotB = new Uint8Array([137, 80, 78, 71, 2, 2]);
    const shotC = new Uint8Array([137, 80, 78, 71, 3, 3]);
    async function strictWindowFetch(this: unknown, input: RequestInfo | URL): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      const url = String(input);
      if (url.endsWith('/motion-api/games/g-strict')) {
        return new Response(JSON.stringify({ title: 'Strict', description: 'Demo', orientation: 'landscape' }), { status: 200 });
      }
      if (url.endsWith('/files')) {
        return new Response(JSON.stringify({
          files: [
            { path: 'screenshots/shot-1.png' },
            { path: 'screenshots/shot-2.png' },
            { path: 'screenshots/shot-3.png' },
          ],
        }), { status: 200 });
      }
      if (url.endsWith('shot-1.png')) return new Response(shotA, { status: 200, headers: { 'Content-Type': 'image/png' } });
      if (url.endsWith('shot-2.png')) return new Response(shotB, { status: 200, headers: { 'Content-Type': 'image/png' } });
      if (url.endsWith('shot-3.png')) return new Response(shotC, { status: 200, headers: { 'Content-Type': 'image/png' } });
      return new Response(new Uint8Array([137, 80, 78, 71, 9]), { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    const result = await buildTaptapStoreArt({
      gameId: 'g-strict',
      gameTitle: 'Strict',
      orientation: 'landscape',
      slug: 'strict',
      fetchImpl: strictWindowFetch as unknown as typeof fetch,
      decode: async () => ({ width: 1280, height: 720, close() {} }) as unknown as ImageBitmap,
      rasterize: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
      iconEdges: async () => 'art',
    });
    expect(result.screenshots).toEqual({
      required: 3,
      included: 3,
      missing: 0,
      files: ['screenshot-1.png', 'screenshot-2.png', 'screenshot-3.png'],
    });
  });

  it('accepts the publish wizard clicks in the tracking schema', () => {
    for (const element of ['choose_platform', 'download_package', 'open_platform_link']) {
      expect(validProperties(studioEvents, 'ui_click', { page_name: 'creative_studio', area: 'game_publish', element, studio_id: 'game', publish_platform: 'taptap' })).toBe(true);
    }
    expect(validProperties(studioEvents, 'ui_click', { page_name: 'creative_studio', area: 'game_publish', element: 'choose_platform', publish_platform: 'steam' })).toBe(false);
  });

  it('startTaptapAgent carries section="taptap", openmotion_game_trailer ≥15s video workflow, and two-path boundary', () => {
    resetGamePublishStore();
    handoffSpy.mockReset();
    gamePublishActions.open({
      artifactId: 'game:taptap-test',
      chatId: 'chat-taptap',
      gameId: 'tap12345',
      gameTitle: '弹弓城堡',
      orientation: 'landscape',
      link: { targetId: 'tap12345', filePath: 'index.html', title: '弹弓城堡' },
    });
    gamePublishActions.startTaptapAgent('game:taptap-test');
    expect(handoffSpy).toHaveBeenCalledTimes(1);
    const payload = handoffSpy.mock.calls[0]![0] as { hiddenInstructions: string; mode: string };
    expect(payload.mode).toBe('game');
    expect(payload.hiddenInstructions).toContain('openmotion_read_workflow(workflow="game", section="taptap")');
    expect(payload.hiddenInstructions).toContain('Two paths boundary');
    expect(payload.hiddenInstructions).toContain('do not need to download the right-hand panel ZIPs');
    expect(payload.hiddenInstructions).toContain('openmotion_game_trailer(id="tap12345", action="start")');
    expect(payload.hiddenInstructions).toContain('duration ≥ 15 s and short side ≥ 540 px');
    expect(payload.hiddenInstructions).toContain('taptap-cli upload-video');
    expect(payload.hiddenInstructions).toContain('--scene gameplay_demo_video');
    expect(payload.hiddenInstructions).toContain('gameplay_demo_video via app save-changes');
    expect(payload.hiddenInstructions).toContain('If openmotion_game_trailer fails');
    expect(payload.hiddenInstructions).toContain('guide the user to record a ≥ 15 s MP4/MOV manually');

    const skillDoc = readFileSync(path.resolve(__dirname, '../../../../skills/openmotion-game/references/taptap-h5-publish.md'), 'utf8');
    expect(skillDoc).toContain('openmotion_game_trailer');
    expect(skillDoc).toContain('taptap-cli upload-video');
    expect(skillDoc).toContain('--scene gameplay_demo_video');
    expect(skillDoc).toContain('package_slots.main.expected');
    expect(skillDoc).toContain('taptap-cli app create');
    expect(skillDoc).toContain('taptap-cli app get-module');
    expect(skillDoc).toContain('taptap-cli app analyze-status');
    expect(skillDoc).toContain('Two publish paths (do not duplicate work)');
  });
});
