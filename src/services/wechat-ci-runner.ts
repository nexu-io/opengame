import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runWechatCiJob } from '../../gateway/wechat-ci-process.ts';
import {
  buildMiniGameBridgeScript,
  hasMiniGameBridgeRequire,
  MINIGAME_BRIDGE_SCRIPT_FILE,
} from '../../shared/game-sdk/minigame-bridge.ts';
import type { GameAdPlacement } from '../../shared/game-sdk/schema.ts';
import { keyRejection, PublishError, unknownUpload, type WechatProjectStatus } from '../../shared/wechat-publish.ts';
import type { GameBundleFiles, GameFileLocation } from './game-bundle-files.ts';

const prefix = 'wechat-minigame/';
const mainPackageLimitBytes = 4 * 1024 * 1024;

export type WechatMaterializeBridgeOptions = {
  gameId?: string;
  placements?: GameAdPlacement[];
  units?: Record<string, string>;
  defaultRewardedUnitId?: string;
  defaultInterstitialUnitId?: string;
  defaultBannerUnitId?: string;
};

export async function inspectWechatProject(files: GameBundleFiles, game: GameFileLocation) {
  const revision = files.shelf && game.shelfProjectId
    ? (await files.shelf.getRevision({ projectId: game.shelfProjectId })).revision : undefined;
  const entries = (await files.list(game, revision, 'wechat-minigame')).filter(entry =>
    entry.path.startsWith(prefix) && !entry.path.split('/').includes('node_modules'));
  const has = (name: string) => entries.some(entry => entry.path === prefix + name);
  const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const report = entries.find(entry => entry.path === prefix + 'port-report.json');
  let passed = false;
  if (report && report.bytes <= mainPackageLimitBytes) {
    const data = await files.read(game, report.path, revision, mainPackageLimitBytes);
    try { passed = JSON.parse(data.toString('utf8'))?.smokeTest === 'passed'; }
    catch { /* Invalid reports do not establish readiness. */ }
  }
  const hasGameJs = has('game.js'), hasGameJson = has('game.json');
  const status: WechatProjectStatus = { exists: entries.length > 0, hasGameJs, hasGameJson, totalBytes, mainPackageLimitBytes,
    portReady: hasGameJs && hasGameJson && passed && totalBytes <= mainPackageLimitBytes };
  return { revision, status, async materialize(dir: string, bridgeOptions?: WechatMaterializeBridgeOptions) {
    if (!hasGameJs || !hasGameJson) throw new PublishError(400, 'PROJECT_MISSING', 'WeChat project requires game.js and game.json.');
    if (totalBytes > mainPackageLimitBytes) throw new PublishError(413, 'PROJECT_TOO_LARGE', 'The WeChat package exceeds 4 MiB.');
    let remaining = mainPackageLimitBytes;
    let existingBridgeBytes = 0;
    for (const entry of entries) {
      const data = await files.read(game, entry.path, revision, remaining);
      remaining -= data.length;
      if (remaining < 0) throw new PublishError(413, 'PROJECT_TOO_LARGE', 'The WeChat package exceeds 4 MiB.');
      const relative = entry.path.slice(prefix.length);
      if (relative === MINIGAME_BRIDGE_SCRIPT_FILE) existingBridgeBytes = data.length;
      const target = path.join(dir, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, data, { flag: 'wx' });
    }
    let gameJs = '';
    try { gameJs = await readFile(path.join(dir, 'game.js'), 'utf8'); } catch { return; }
    if (!hasMiniGameBridgeRequire(gameJs)) return;
    const script = buildMiniGameBridgeScript({
      platform: 'wechat',
      gameId: bridgeOptions?.gameId ?? game.id,
      placements: bridgeOptions?.placements ?? [],
      units: bridgeOptions?.units,
      defaultRewardedUnitId: bridgeOptions?.defaultRewardedUnitId,
      defaultInterstitialUnitId: bridgeOptions?.defaultInterstitialUnitId,
      defaultBannerUnitId: bridgeOptions?.defaultBannerUnitId,
    });
    const scriptBytes = Buffer.byteLength(script, 'utf8');
    if (remaining + existingBridgeBytes - scriptBytes < 0) {
      throw new PublishError(413, 'PROJECT_TOO_LARGE', 'The WeChat package exceeds 4 MiB.');
    }
    await writeFile(path.join(dir, MINIGAME_BRIDGE_SCRIPT_FILE), script, 'utf8');
  } };
}

type CiRequest = {
  kind: 'ip_check' | 'upload' | 'preview'; appid: string; version?: string; desc?: string;
  materialize(dir: string): Promise<void>; openKey(): Buffer;
};
export interface WechatCiRunner {
  run(request: CiRequest): Promise<{ png?: Buffer }>;
}

/** Provider diagnostics are used for classification only. SDK output can contain key material. */
export function classifyWechatFailure(error: unknown, egressIp?: string) {
  const code = (error as { code?: string | number } | null)?.code ?? '';
  const message = String(code) + ' ' + (error instanceof Error ? error.message : '');
  const seenIp = /invalid ip:\s*([0-9a-f:.]*[0-9a-f])/i.exec(message)?.[1];
  if (seenIp || /-10008|invalid ip|ip.*(?:allowlist|whitelist)/i.test(message)) {
    const ip = seenIp && isIP(seenIp) ? seenIp : egressIp;
    return { code: 'IP_BLOCKED', message: ip ? 'Add ' + ip + ' to the WeChat upload IP allowlist.' : 'Check the WeChat upload IP allowlist.', ip };
  }
  if (unknownUpload.test(message)) return { code: 'CI_DISCONNECTED', message: 'WeChat did not confirm the operation before the connection closed.' };
  if (keyRejection.test(message)) return { code: 'KEY_REJECTED', message: 'WeChat rejected the upload key for this AppID.' };
  return { code: 'WECHAT_CI_ERROR', message: 'WeChat could not complete the operation.' };
}

export class DefaultWechatCiRunner implements WechatCiRunner {
  private readonly worker: typeof runWechatCiJob;
  constructor(worker = runWechatCiJob) { this.worker = worker; }
  async run(request: CiRequest) {
    const temp = await mkdtemp(path.join(tmpdir(), 'opengame-wechat-'));
    try {
      const projectPath = path.join(temp, 'project');
      await mkdir(projectPath);
      if (request.kind === 'ip_check') {
        await writeFile(path.join(projectPath, 'game.js'), '// WeChat IP check\n');
        await writeFile(path.join(projectPath, 'game.json'), '{"deviceOrientation":"portrait"}');
      } else await request.materialize(projectPath);
      // CI owns the compilation root. A project config from a developer machine may refer outside it.
      await writeFile(path.join(projectPath, 'project.config.json'), JSON.stringify({
        appid: request.appid, compileType: 'game', miniprogramRoot: './',
      }));
      await rm(path.join(projectPath, 'project.private.config.json'), { force: true });
      const privateKeyPath = path.join(temp, 'upload.key');
      const pem = request.openKey();
      try { await writeFile(privateKeyPath, pem, { mode: 0o600, flag: 'wx' }); }
      finally { pem.fill(0); }
      const png = path.join(temp, 'qr.png');
      await this.worker({ kind: request.kind === 'upload' ? 'upload' : 'preview', appid: request.appid,
        projectPath, privateKeyPath, qrcodeOutputDest: png, version: request.version, desc: request.desc }, {
        cwd: temp, workerEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: temp, TMPDIR: temp,
          TEMP: temp, TMP: temp, USERPROFILE: temp, LOCALAPPDATA: temp, APPDATA: temp },
      });
      return request.kind === 'preview' ? { png: await readFile(png) } : {};
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
}
