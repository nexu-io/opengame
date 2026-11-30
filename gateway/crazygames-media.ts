/**
 * Headless CrazyGames Store Media Kit generator.
 *
 * Produces all 5 mandatory Developer Portal media assets (Step 3 "Game details"):
 *  - cover-landscape-1920x1080.jpg (16:9)
 *  - cover-portrait-800x1200.jpg   (2:3)
 *  - cover-square-800x800.jpg      (1:1)
 *  - preview-landscape-16x9.mp4    (1920x1080, muted H.264, cover fade-in, no black bars)
 *  - preview-portrait-2x3.mp4      (800x1200, muted H.264, cover fade-in, no black bars)
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Browser, Page } from 'puppeteer-core';
import { browserAutomation, browserExecutable } from '../browser.ts';
import { verificationBinaries } from '../scripts/verify-export.ts';

const execFileAsync = promisify(execFile);

export type CrazyGamesMediaFileKind =
  | 'cover_landscape'
  | 'cover_portrait'
  | 'cover_square'
  | 'video_landscape'
  | 'video_portrait';

export interface CrazyGamesMediaFileEntry {
  kind: CrazyGamesMediaFileKind;
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  durationSec?: number;
}

export interface CrazyGamesMediaKitResult {
  directory: string;
  relativeDir: string;
  files: CrazyGamesMediaFileEntry[];
  at: string;
}

export const CRAZYGAMES_MEDIA_FILES: ReadonlyArray<{
  kind: CrazyGamesMediaFileKind;
  fileName: string;
  width: number;
  height: number;
  isVideo: boolean;
}> = [
  { kind: 'cover_landscape', fileName: 'cover-landscape-1920x1080.jpg', width: 1920, height: 1080, isVideo: false },
  { kind: 'cover_portrait', fileName: 'cover-portrait-800x1200.jpg', width: 800, height: 1200, isVideo: false },
  { kind: 'cover_square', fileName: 'cover-square-800x800.jpg', width: 800, height: 800, isVideo: false },
  { kind: 'video_landscape', fileName: 'preview-landscape-16x9.mp4', width: 1920, height: 1080, isVideo: true },
  { kind: 'video_portrait', fileName: 'preview-portrait-2x3.mp4', width: 800, height: 1200, isVideo: true },
];

const FPS = 30;
const CAPTURE_DURATION_SEC = 10;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function coverSubtitle(category: string): string {
  const clean = category.trim();
  if (!clean) return 'HTML5 ARCADE GAME';
  return `${clean.toUpperCase()} GAME`;
}

async function runFfmpeg(ffmpegBin: string, args: string[]): Promise<void> {
  try {
    await execFileAsync(ffmpegBin, args, {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    const err = error as Error & { code?: string; stderr?: string };
    if (err.code === 'ENOENT') {
      throw new Error('ffmpeg is required to encode CrazyGames preview videos. Install ffmpeg and try again.');
    }
    const detail = (err.stderr || err.message || String(error)).trim().slice(-600);
    throw new Error(`Could not encode CrazyGames preview video: ${detail}`);
  }
}

async function nudgeGameplay(page: Page, viewport: { width: number; height: number }): Promise<void> {
  // Try OpenGame's standard reference playtest pilot first (drives real gameplay cleanly).
  const piloted = await page.evaluate(() => {
    const om = (window as unknown as { __omGame?: { sendAction?: (a: Record<string, unknown>) => void } }).__omGame;
    if (om && typeof om.sendAction === 'function') {
      try {
        om.sendAction({ type: 'qa-drive', route: 'reference', ticks: 0 });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }).catch(() => false);

  if (piloted) return;

  // Fallback for games without a built-in pilot: click start/canvas and send gentle movement inputs.
  await page.mouse.click(Math.round(viewport.width / 2), Math.round(viewport.height * 0.55)).catch(() => {});
  await page.keyboard.press('Space').catch(() => {});
}

async function captureGameplayFrames(
  browser: Browser,
  playUrl: string,
  frameDir: string,
  orientation: 'portrait' | 'landscape',
  durationSec = CAPTURE_DURATION_SEC,
): Promise<{ frameCount: number; heroFramePath: string }> {
  await mkdir(frameDir, { recursive: true });
  const viewport = orientation === 'portrait'
    ? { width: 390, height: 844, deviceScaleFactor: 2 }
    : { width: 1280, height: 720, deviceScaleFactor: 1 };

  const page = await browser.newPage();
  try {
    await page.setViewport(viewport);
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => {}); });
    await page.goto(playUrl, { waitUntil: 'networkidle0', timeout: 25_000 }).catch(async () => {
      await page.goto(playUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    });

    await nudgeGameplay(page, viewport);
    await sleep(900);

    const cdp = await page.createCDPSession();
    const frames: Array<{ ts: number; data: string }> = [];
    let ackChain = Promise.resolve();

    cdp.on('Page.screencastFrame', event => {
      const ts = typeof event.metadata?.timestamp === 'number' ? event.metadata.timestamp : Date.now() / 1000;
      frames.push({ ts, data: event.data });
      ackChain = ackChain.then(() =>
        cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {}),
      );
    });

    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 90,
      everyNthFrame: 1,
    });

    // Gentle periodic input for non-pilot games so motion keeps flowing during the clip.
    const stepMs = 1800;
    const totalMs = Math.round(durationSec * 1000);
    let elapsed = 0;
    let stepIndex = 0;
    while (elapsed < totalMs) {
      const wait = Math.min(stepMs, totalMs - elapsed);
      await sleep(wait);
      elapsed += wait;
      stepIndex += 1;
      const isPlaying = await page.evaluate(() => {
        const om = (window as unknown as { __omGame?: { getState?: () => { phase?: string } } }).__omGame;
        const phase = om?.getState?.()?.phase;
        return phase === 'playing' || phase === 'running' || phase === 'active';
      }).catch(() => false);
      if (!isPlaying && stepIndex <= 3) {
        const x = Math.round(viewport.width * (0.35 + (stepIndex % 3) * 0.15));
        const y = Math.round(viewport.height * 0.6);
        await page.mouse.click(x, y).catch(() => {});
      }
    }

    await cdp.send('Page.stopScreencast').catch(() => {});
    await ackChain;

    // Fallback screenshot if CDP screencast returned zero frames (e.g., static canvas).
    if (frames.length === 0) {
      const single = await page.screenshot({ type: 'jpeg', quality: 90, encoding: 'base64' });
      frames.push({ ts: 0, data: String(single) });
    }

    const totalOut = Math.max(FPS * 3, Math.round(durationSec * FPS));
    const t0 = frames[0].ts;
    const tEnd = frames[frames.length - 1].ts;
    const span = Math.max(0.1, tEnd - t0);
    let cursor = 0;
    for (let i = 0; i < totalOut; i += 1) {
      const targetT = t0 + (i / totalOut) * span;
      while (cursor + 1 < frames.length && frames[cursor + 1].ts <= targetT) {
        cursor += 1;
      }
      const outFile = path.join(frameDir, `frame_${String(i).padStart(4, '0')}.jpg`);
      await writeFile(outFile, Buffer.from(frames[cursor].data, 'base64'));
    }

    const heroIndex = Math.min(totalOut - 1, Math.floor(totalOut * 0.6));
    return {
      frameCount: totalOut,
      heroFramePath: path.join(frameDir, `frame_${String(heroIndex).padStart(4, '0')}.jpg`),
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function renderCoverImages(
  browser: Browser,
  heroImagePath: string,
  outDir: string,
  title: string,
  category: string,
  orientation: 'portrait' | 'landscape',
): Promise<void> {
  const b64 = (await readFile(heroImagePath)).toString('base64');
  const mime = heroImagePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const dataUrl = `data:${mime};base64,${b64}`;
  const safeTitle = escapeHtml(title.trim() || 'HTML5 Game');
  const safeSub = escapeHtml(coverSubtitle(category));

  const coverSpecs = [
    { fileName: 'cover-landscape-1920x1080.jpg', width: 1920, height: 1080, mode: 'landscape' as const },
    { fileName: 'cover-portrait-800x1200.jpg', width: 800, height: 1200, mode: 'portrait' as const },
    { fileName: 'cover-square-800x800.jpg', width: 800, height: 800, mode: 'square' as const },
  ];

  for (const spec of coverSpecs) {
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: spec.width, height: spec.height, deviceScaleFactor: 1 });
      const titleLen = title.trim().length;
      const baseTitleSize = spec.mode === 'landscape' ? 92 : spec.mode === 'portrait' ? 66 : 64;
      const titleSize = titleLen > 18 ? Math.round(baseTitleSize * 0.78) : baseTitleSize;
      const subSize = spec.mode === 'landscape' ? 26 : 20;
      const bottomOffset = spec.mode === 'landscape' ? 68 : spec.mode === 'portrait' ? 76 : 54;
      const needsCenteredColumn = orientation === 'portrait' && spec.mode === 'landscape';
      const fgStyle = needsCenteredColumn
        ? 'position:absolute;left:50%;top:50%;height:106%;width:auto;transform:translate(-50%,-50%);filter:drop-shadow(0 0 56px rgba(80,220,255,0.4));'
        : 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 42%;';

      // Keep typography anchored along the bottom center so CrazyGames' top-left "Show label zone" stays unobstructed.
      const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${spec.width}px; height: ${spec.height}px; overflow: hidden; background: #07111f; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .bg-blur {
    position: absolute; inset: -40px; width: calc(100% + 80px); height: calc(100% + 80px);
    object-fit: cover; filter: blur(36px) saturate(1.3) brightness(0.55);
  }
  .vig {
    position: absolute; inset: 0;
    background:
      radial-gradient(ellipse at 50% 45%, rgba(255,255,255,0.04) 0%, rgba(4,10,20,0.22) 60%, rgba(2,6,14,0.68) 100%),
      linear-gradient(to top, rgba(2,8,18,0.88) 0%, rgba(2,8,18,0.34) 28%, rgba(2,8,18,0) 56%);
  }
  .title-wrap {
    position: absolute; left: 50%; bottom: ${bottomOffset}px; transform: translateX(-50%);
    text-align: center; width: 90%; z-index: 3;
  }
  .title {
    font-size: ${titleSize}px; font-weight: 900; letter-spacing: 0.08em; line-height: 1.04;
    color: #f6fdff;
    text-shadow: 0 6px 28px rgba(0,0,0,0.85), 0 0 32px rgba(101,232,253,0.65);
    text-transform: uppercase;
  }
  .sub {
    margin-top: 10px; font-size: ${subSize}px; font-weight: 700; letter-spacing: 0.22em;
    color: #9beeff; text-transform: uppercase;
    text-shadow: 0 3px 16px rgba(0,0,0,0.9);
  }
</style></head><body>
  <img class="bg-blur" src="${dataUrl}" />
  <img style="${fgStyle}" src="${dataUrl}" />
  <div class="vig"></div>
  <div class="title-wrap">
    <div class="title">${safeTitle}</div>
    <div class="sub">${safeSub}</div>
  </div>
</body></html>`;
      await page.setContent(html, { waitUntil: 'load' });
      await page.screenshot({
        path: path.join(outDir, spec.fileName),
        type: 'jpeg',
        quality: 92,
      });
    } finally {
      await page.close().catch(() => {});
    }
  }
}

async function encodePreviewVideos(
  ffmpegBin: string,
  frameDir: string,
  outDir: string,
  orientation: 'portrait' | 'landscape',
): Promise<void> {
  const framePattern = path.join(frameDir, 'frame_%04d.jpg');
  const landCover = path.join(outDir, 'cover-landscape-1920x1080.jpg');
  const portCover = path.join(outDir, 'cover-portrait-800x1200.jpg');

  // Landscape 16:9 (1920x1080), muted (-an), cover fade-in, zero black bars.
  const landFilter = orientation === 'portrait'
    ? '[1:v]split=2[bg][fg];'
      + '[bg]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,gblur=sigma=28,eq=brightness=-0.12:saturation=1.2[bgb];'
      + '[fg]scale=-2:1080[fgs];'
      + '[bgb][fgs]overlay=(W-w)/2:(H-h)/2,format=yuv420p[game];'
      + '[0:v]scale=1920:1080,format=yuv420p[cov];'
      + '[cov][game]xfade=transition=fade:duration=0.35:offset=0.25,format=yuv420p[v]'
    : '[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,format=yuv420p[game];'
      + '[0:v]scale=1920:1080,format=yuv420p[cov];'
      + '[cov][game]xfade=transition=fade:duration=0.35:offset=0.25,format=yuv420p[v]';

  await runFfmpeg(ffmpegBin, [
    '-y',
    '-loglevel', 'error',
    '-nostdin',
    '-loop', '1', '-t', '0.6', '-framerate', String(FPS), '-i', landCover,
    '-framerate', String(FPS), '-i', framePattern,
    '-filter_complex', landFilter,
    '-map', '[v]',
    '-an',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '22',
    '-movflags', '+faststart',
    path.join(outDir, 'preview-landscape-16x9.mp4'),
  ]);

  // Portrait 2:3 (800x1200), muted (-an), cover fade-in, zero black bars.
  const portFilter = orientation === 'portrait'
    ? '[1:v]scale=800:1200:force_original_aspect_ratio=increase,crop=800:1200:(iw-800)/2:(ih-1200)*0.42,format=yuv420p[game];'
      + '[0:v]scale=800:1200,format=yuv420p[cov];'
      + '[cov][game]xfade=transition=fade:duration=0.35:offset=0.25,format=yuv420p[v]'
    : '[1:v]split=2[bg][fg];'
      + '[bg]scale=800:1200:force_original_aspect_ratio=increase,crop=800:1200,gblur=sigma=24,eq=brightness=-0.14:saturation=1.18[bgb];'
      + '[fg]scale=800:-2[fgs];'
      + '[bgb][fgs]overlay=(W-w)/2:(H-h)/2,format=yuv420p[game];'
      + '[0:v]scale=800:1200,format=yuv420p[cov];'
      + '[cov][game]xfade=transition=fade:duration=0.35:offset=0.25,format=yuv420p[v]';

  await runFfmpeg(ffmpegBin, [
    '-y',
    '-loglevel', 'error',
    '-nostdin',
    '-loop', '1', '-t', '0.6', '-framerate', String(FPS), '-i', portCover,
    '-framerate', String(FPS), '-i', framePattern,
    '-filter_complex', portFilter,
    '-map', '[v]',
    '-an',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '22',
    '-movflags', '+faststart',
    path.join(outDir, 'preview-portrait-2x3.mp4'),
  ]);
}

/** Scans an existing `publish/crazygames/media/` directory and returns metadata when all 5 files exist. */
export async function scanCrazyGamesMediaDirectory(mediaDir: string, relativeDir: string): Promise<CrazyGamesMediaKitResult | null> {
  try {
    const names = new Set(await readdir(mediaDir));
    const files: CrazyGamesMediaFileEntry[] = [];
    let latestMtime = 0;
    for (const spec of CRAZYGAMES_MEDIA_FILES) {
      if (!names.has(spec.fileName)) return null;
      const info = await stat(path.join(mediaDir, spec.fileName));
      if (!info.isFile() || info.size <= 0) return null;
      latestMtime = Math.max(latestMtime, info.mtimeMs);
      files.push({
        kind: spec.kind,
        fileName: spec.fileName,
        bytes: info.size,
        width: spec.width,
        height: spec.height,
        ...(spec.isVideo ? { durationSec: CAPTURE_DURATION_SEC } : {}),
      });
    }
    return {
      directory: mediaDir,
      relativeDir,
      files,
      at: new Date(latestMtime || Date.now()).toISOString(),
    };
  } catch {
    return null;
  }
}

export async function generateCrazyGamesMediaKit(input: {
  playUrl: string;
  outDir: string;
  relativeDir: string;
  title: string;
  category: string;
  orientation: 'portrait' | 'landscape';
  runtimeRoot: string;
}): Promise<CrazyGamesMediaKitResult> {
  const { ffmpeg } = verificationBinaries();
  const executablePath = await browserExecutable();
  const puppeteer = await browserAutomation(input.runtimeRoot);

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opengame-cg-media-'));
  const frameDir = path.join(tempRoot, 'frames');
  const stagingDir = path.join(path.dirname(input.outDir), `.media-${randomUUID()}`);

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    timeout: 25_000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });

  try {
    await mkdir(stagingDir, { mode: 0o700, recursive: true });
    const url = new URL(input.playUrl);
    url.searchParams.set('lang', 'en');
    url.searchParams.set('autostart', '1');

    const captured = await captureGameplayFrames(browser, url.toString(), frameDir, input.orientation, CAPTURE_DURATION_SEC);
    await renderCoverImages(browser, captured.heroFramePath, stagingDir, input.title, input.category, input.orientation);
    await encodePreviewVideos(ffmpeg, frameDir, stagingDir, input.orientation);

    await mkdir(path.dirname(input.outDir), { mode: 0o700, recursive: true });
    await rm(input.outDir, { recursive: true, force: true });
    await rename(stagingDir, input.outDir);

    const result = await scanCrazyGamesMediaDirectory(input.outDir, input.relativeDir);
    if (!result) throw new Error('Generated media files were incomplete.');
    return result;
  } finally {
    await browser.close().catch(() => {});
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
