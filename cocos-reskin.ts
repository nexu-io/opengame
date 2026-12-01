/**
 * Lossless in-place asset inspection and visual reskinning engine for compiled
 * Cocos Creator 2.x / 3.x game bundles.
 *
 * Preserves the original engine runtime, compiled gameplay logic, Box2D/physics
 * colliders, and handcrafted level prefabs 100% untouched while inspecting,
 * replacing, or batch-stylizing native image and audio assets at exact original
 * dimensions, formats, and alpha silhouettes.
 */
import { randomUUID } from 'node:crypto';
import { access, copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { GameReskinPresetId } from './shared/game-reskin.ts';
import { execute, pluginRoot } from './hyperframes.ts';
import { verificationBinaries } from './scripts/verify-export.ts';

const BASE64_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_VALUES = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_KEYS.length; i++) {
  BASE64_VALUES[BASE64_KEYS.charCodeAt(i)] = i;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const AUDIO_EXTS = new Set(['.mp3', '.ogg', '.wav', '.m4a']);
const STANDARD_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SVG_BYTES = 512 * 1024;
const MAX_REPLACE_BATCH = 40;

export type CocosAssetRole =
  | 'background'
  | 'shape_mask'
  | 'ui_button'
  | 'logo_or_text'
  | 'prop_or_sprite'
  | 'sprite_sheet'
  | 'tiny_utility'
  | 'audio';

export type CocosAssetEntry = {
  path: string;
  bundle: string;
  kind: 'image' | 'audio';
  uuid: string;
  semanticName: string;
  role: CocosAssetRole;
  format: string;
  bytes: number;
  width?: number;
  height?: number;
  hasAlpha?: boolean;
  opaqueRatio?: number;
  isGrayscaleTintable?: boolean;
  isSpriteSheet?: boolean;
  spriteFrameNames?: string[];
  durationSec?: number;
};

export type CocosInspectResult = {
  isCocos: boolean;
  engine: 'cocos-3' | 'cocos-2' | 'unknown';
  bundles: string[];
  prefabCount: number;
  totalImages: number;
  totalAudio: number;
  tintableCount: number;
  spriteSheetCount: number;
  contactSheetPath: string | null;
  contactSheetRelativePath: string | null;
  assets: CocosAssetEntry[];
  guidance: string;
};

export type CocosReplaceItem = {
  targetPath: string;
  svg?: string;
  assetId?: string;
  versionId?: string;
  preserveAlphaMask?: boolean;
  outlineColor?: string;
  outlineWidth?: number;
  fit?: 'fill' | 'cover' | 'contain';
};

export type CocosReplaceResult = {
  replaced: Array<{
    targetPath: string;
    kind: 'image' | 'audio';
    width?: number;
    height?: number;
    format: string;
    bytes: number;
    preservedAlphaMask?: boolean;
    usedPristineReference?: boolean;
  }>;
  totalReplaced: number;
};

export type CocosStylizeOptions = {
  stylePreset?: GameReskinPresetId;
  targetPaths?: string[];
  roles?: CocosAssetRole[];
  excludePaths?: string[];
  outlineColor?: string;
  outlineWidth?: number;
  tintHex?: string;
  tintStrength?: number;
  saturation?: number;
  brightness?: number;
  pixelSize?: number;
  grain?: number;
};

export type CocosStylizeResult = {
  stylePreset: string;
  stylized: Array<{
    targetPath: string;
    semanticName: string;
    role: CocosAssetRole;
    width: number;
    height: number;
    isGrayscaleTintable: boolean;
    bytes: number;
  }>;
  skippedCount: number;
  totalStylized: number;
};

// Minimal runtime interface for sharp loaded dynamically via createRequire so
// packaged builds and strict backend tsc never require @types/sharp.
type SharpInstance = {
  metadata: () => Promise<{ width?: number; height?: number; format?: string; channels?: number; hasAlpha?: boolean }>;
  resize: (width: number, height?: number, options?: Record<string, unknown>) => SharpInstance;
  ensureAlpha: () => SharpInstance;
  raw: () => SharpInstance;
  png: (options?: Record<string, unknown>) => SharpInstance;
  jpeg: (options?: Record<string, unknown>) => SharpInstance;
  webp: (options?: Record<string, unknown>) => SharpInstance;
  composite: (inputs: Array<{ input: Buffer | string; left?: number; top?: number; blend?: string }>) => SharpInstance;
  toBuffer: ((options: { resolveWithObject: true }) => Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }>)
    & ((options?: { resolveWithObject?: false }) => Promise<Buffer>);
};
type SharpFn = (input: Buffer | string | { create: { width: number; height: number; channels: number; background: { r: number; g: number; b: number; alpha: number } } }, options?: Record<string, unknown>) => SharpInstance;

let cachedSharp: SharpFn | null = null;
function loadSharp(runtimeRoot?: string): SharpFn {
  if (cachedSharp) return cachedSharp;
  const roots = [runtimeRoot, pluginRoot].filter((value): value is string => Boolean(value));
  for (const root of roots) {
    try {
      const req = createRequire(path.join(root, 'package.json'));
      const mod = req('sharp');
      cachedSharp = (mod?.default ?? mod) as SharpFn;
      return cachedSharp;
    } catch {
      // Try next root.
    }
  }
  const req = createRequire(import.meta.url);
  const mod = req('sharp');
  cachedSharp = (mod?.default ?? mod) as SharpFn;
  return cachedSharp;
}

/**
 * Decode a Cocos Creator 2.x (22/23-char) or 3.x (22-char + optional @suffix)
 * compressed Base64 UUID into its canonical 36-char hyphenated lowercase UUID.
 */
export function decodeCocosUuid(raw: string): string {
  const base = String(raw || '').split('@')[0].trim();
  if (!base) return '';
  if (STANDARD_UUID_RE.test(base)) return base.toLowerCase();
  if (base.length !== 22 && base.length !== 23) return base.toLowerCase();
  const hexPrefixLen = base.length === 22 ? 2 : 5;
  let hex = base.slice(0, hexPrefixLen);
  for (let i = hexPrefixLen; i < base.length; i += 2) {
    const c1 = base.charCodeAt(i);
    const c2 = base.charCodeAt(i + 1);
    const lhs = c1 < 128 ? BASE64_VALUES[c1] : -1;
    const rhs = c2 < 128 ? BASE64_VALUES[c2] : -1;
    if (lhs < 0 || rhs < 0) return base.toLowerCase();
    hex += (lhs >> 2).toString(16);
    hex += (((lhs & 3) << 2) | (rhs >> 4)).toString(16);
    hex += (rhs & 0xf).toString(16);
  }
  if (hex.length !== 32) return base.toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toLowerCase();
}

function cleanRelPath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 260 || /[\\\x00-\x1f]/.test(value)) {
    throw new Error(`Unsafe Cocos asset path: ${String(value)}`);
  }
  const normalized = path.posix.normalize(value.trim());
  if (normalized.startsWith('/') || normalized.startsWith('..') || normalized.split('/').some(p => !p || p.startsWith('.') || p.includes(':'))) {
    throw new Error(`Unsafe Cocos asset path: ${value}`);
  }
  return normalized;
}

async function safeGameFile(root: string, relative: string, writing = false): Promise<string> {
  const clean = cleanRelPath(relative);
  const parts = clean.split('/');
  let current = root;
  for (const part of ['', ...parts]) {
    if (part) current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error('Symlinks are not allowed in game files');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !writing) throw error;
    }
  }
  const realRoot = await realpath(root);
  const parentReal = await realpath(path.dirname(root));
  if ((await lstat(path.dirname(root))).isSymbolicLink() || realRoot !== path.join(parentReal, path.basename(root))) {
    throw new Error('Symlink game root');
  }
  return current;
}

function assertEditableNativeAssetPath(relative: string): { clean: string; ext: string; kind: 'image' | 'audio' } {
  const clean = cleanRelPath(relative);
  const lower = clean.toLowerCase();
  if (!lower.startsWith('assets/') && !lower.startsWith('res/')) {
    throw new Error(`Target must be inside assets/ native media directory: ${clean}`);
  }
  if (lower.startsWith('assets/internal/')) {
    throw new Error(`Refusing to modify Cocos internal engine asset: ${clean}`);
  }
  if (lower.startsWith('assets/playtests/') || lower === 'assets/cover.png') {
    throw new Error(`Target is not a Cocos bundle asset: ${clean}`);
  }
  const ext = path.extname(lower);
  if (IMAGE_EXTS.has(ext)) return { clean, ext, kind: 'image' };
  if (AUDIO_EXTS.has(ext)) return { clean, ext, kind: 'audio' };
  throw new Error(`Unsupported Cocos asset file type (${ext || 'none'}): ${clean}. Only PNG/JPG/WebP and MP3/OGG/WAV/M4A native assets may be modified.`);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(dir: string, baseDir: string, out: string[], maxFiles = 6000): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, baseDir, out, maxFiles);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replaceAll(path.sep, '/'));
      if (out.length >= maxFiles) return;
    }
  }
}

async function detectCocosEngine(gameDir: string): Promise<{ isCocos: boolean; engine: 'cocos-3' | 'cocos-2' | 'unknown' }> {
  const [hasCocosJs, hasAppJs, hasCocos2d, hasCocos2dPart0, hasSettingsJs, hasSettingsJson] = await Promise.all([
    exists(path.join(gameDir, 'cocos-js')),
    exists(path.join(gameDir, 'application.js')),
    exists(path.join(gameDir, 'cocos2d-js-min.js')),
    exists(path.join(gameDir, 'cocos2d-js-min.part0.js')),
    exists(path.join(gameDir, 'src/settings.js')),
    exists(path.join(gameDir, 'src/settings.json')),
  ]);
  if (hasCocosJs || hasAppJs || hasSettingsJson) return { isCocos: true, engine: 'cocos-3' };
  if (hasCocos2d || hasCocos2dPart0 || hasSettingsJs) return { isCocos: true, engine: 'cocos-2' };
  return { isCocos: false, engine: 'unknown' };
}

type BundleSemanticIndex = {
  namesByUuid: Map<string, string>;
  spriteFramesByTextureUuid: Map<string, Set<string>>;
  audioMetaByUuid: Map<string, { name: string; durationSec?: number }>;
  prefabCount: number;
};

function normalizeSemanticPath(raw: string): string {
  return raw
    .replace(/\/(?:texture|spriteFrame)$/i, '')
    .replace(/^db:\/assets\//i, '')
    .trim();
}

function addSpriteFrameMapping(map: Map<string, Set<string>>, textureUuid: string, frameName: string) {
  if (!textureUuid || !frameName) return;
  let set = map.get(textureUuid);
  if (!set) {
    set = new Set();
    map.set(textureUuid, set);
  }
  set.add(frameName);
}

/**
 * Extract SpriteFrame names & AudioClip metadata from Cocos 2.x/3.x import JSONs
 * so even bundles with empty `config.json.paths` (such as Cocos 2.x main packs)
 * get meaningful semantic labels and accurate sprite-sheet detection.
 */
async function scanBundleImportMetadata(bundleDir: string, index: BundleSemanticIndex): Promise<void> {
  const importDir = path.join(bundleDir, 'import');
  if (!(await lstat(importDir).catch(() => null))?.isDirectory()) return;
  const jsonFiles: string[] = [];
  await walkFiles(importDir, importDir, jsonFiles, 3000);

  for (const rel of jsonFiles) {
    if (!rel.endsWith('.json')) continue;
    const full = path.join(importDir, rel);
    const stem = decodeCocosUuid(path.basename(rel, '.json'));
    const stat = await lstat(full).catch(() => null);
    if (!stat || !stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
    let rawText: string;
    try {
      rawText = await readFile(full, 'utf8');
    } catch {
      continue;
    }

    // Fast path for individual AudioClip import files (`<uuid>.json`)
    if (rawText.includes('cc.AudioClip') && STANDARD_UUID_RE.test(stem)) {
      try {
        const parsed = JSON.parse(rawText);
        // Cocos 3.x / 2.4 compressed array: [1,0,0,[["cc.AudioClip",["_name","_native","_duration"],0]],...,[[0,"duang",".mp3",0.384],-1],...]
        if (Array.isArray(parsed) && Array.isArray(parsed[5])) {
          const entry = parsed[5][0];
          if (Array.isArray(entry) && typeof entry[1] === 'string' && entry[1].trim()) {
            const duration = typeof entry[3] === 'number' && Number.isFinite(entry[3]) ? Math.round(entry[3] * 1000) / 1000 : undefined;
            index.audioMetaByUuid.set(stem, { name: entry[1].trim(), ...(duration !== undefined ? { durationSec: duration } : {}) });
            if (!index.namesByUuid.has(stem)) index.namesByUuid.set(stem, `audio/${entry[1].trim()}`);
            continue;
          }
        } else if (parsed && typeof parsed === 'object' && typeof parsed._name === 'string') {
          index.audioMetaByUuid.set(stem, { name: parsed._name.trim() });
          if (!index.namesByUuid.has(stem)) index.namesByUuid.set(stem, `audio/${parsed._name.trim()}`);
          continue;
        }
      } catch {
        // Ignore malformed JSON.
      }
    }

    // SpriteFrame & packed atlas extraction
    if (!rawText.includes('"rect"') && !rawText.includes('cc.SpriteFrame')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;

    // Cocos 2.x/3.x serialized format:
    // Single SpriteFrame: [1, ["<depUuid>"], ["_textureSetter"], ["cc.SpriteFrame"], 0, { name, rect, ... }, [0], 0, [0], [0], [0]]
    // Packed multi-asset: [1, ["<depUuid0>", ...], [...propNames], [...classes], ..., [ item0, item1, ... ]]
    const depUuids = Array.isArray(parsed[1])
      ? (parsed[1] as unknown[]).map(u => (typeof u === 'string' ? decodeCocosUuid(u) : ''))
      : [];

    // Single SpriteFrame JSON
    if (parsed[5] && typeof parsed[5] === 'object' && !Array.isArray(parsed[5])) {
      const sf = parsed[5] as { name?: unknown; texture?: unknown };
      const frameName = typeof sf.name === 'string' ? sf.name.trim() : '';
      const texUuid = typeof sf.texture === 'string' ? decodeCocosUuid(sf.texture) : (depUuids[0] || '');
      if (frameName && STANDARD_UUID_RE.test(texUuid)) {
        addSpriteFrameMapping(index.spriteFramesByTextureUuid, texUuid, frameName);
      }
      continue;
    }

    // Packed JSON entries array at parsed[5]
    if (Array.isArray(parsed[5])) {
      for (const item of parsed[5]) {
        if (!Array.isArray(item) || !Array.isArray(item[0])) continue;
        const firstObj = item[0][0];
        if (!firstObj || typeof firstObj !== 'object' || Array.isArray(firstObj)) continue;
        const sf = firstObj as { name?: unknown; rect?: unknown; originalSize?: unknown; texture?: unknown };
        if (typeof sf.name !== 'string' || !sf.name.trim() || !Array.isArray(sf.rect)) continue;
        const frameName = sf.name.trim();
        let texUuid = typeof sf.texture === 'string' ? decodeCocosUuid(sf.texture) : '';
        if (!STANDARD_UUID_RE.test(texUuid) && Array.isArray(item[5]) && typeof item[5][0] === 'number') {
          texUuid = depUuids[item[5][0]] || '';
        }
        if (STANDARD_UUID_RE.test(texUuid)) {
          addSpriteFrameMapping(index.spriteFramesByTextureUuid, texUuid, frameName);
        }
      }
    }
  }
}

async function buildBundleSemanticIndex(bundleDir: string): Promise<BundleSemanticIndex> {
  const index: BundleSemanticIndex = {
    namesByUuid: new Map(),
    spriteFramesByTextureUuid: new Map(),
    audioMetaByUuid: new Map(),
    prefabCount: 0,
  };
  const configPath = path.join(bundleDir, 'config.json');
  if ((await lstat(configPath).catch(() => null))?.isFile()) {
    try {
      const cfg = JSON.parse(await readFile(configPath, 'utf8')) as {
        uuids?: string[];
        paths?: Record<string, [string, ...unknown[]]>;
      };
      const uuids = Array.isArray(cfg.uuids) ? cfg.uuids : [];
      if (cfg.paths && typeof cfg.paths === 'object') {
        for (const [key, entry] of Object.entries(cfg.paths)) {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
          const semanticRaw = entry[0];
          if (/prefab/i.test(semanticRaw)) index.prefabCount++;
          const rawUuid = /^\d+$/.test(key) ? uuids[Number(key)] : key;
          if (!rawUuid) continue;
          const decoded = decodeCocosUuid(rawUuid);
          if (!decoded) continue;
          const cleanName = normalizeSemanticPath(semanticRaw);
          if (!cleanName) continue;
          const prev = index.namesByUuid.get(decoded);
          // Prefer non-subasset paths or shorter clean names
          if (!prev || cleanName.length < prev.length) {
            index.namesByUuid.set(decoded, cleanName);
          }
        }
      }
    } catch {
      // Malformed config.json; fall back to import scan.
    }
  }
  await scanBundleImportMetadata(bundleDir, index);
  return index;
}

type ImagePixelAnalysis = {
  width: number;
  height: number;
  format: string;
  hasAlpha: boolean;
  opaqueRatio: number;
  meanLuminance: number;
  meanChroma: number;
  chroma95: number;
  isGrayscaleTintable: boolean;
};

async function analyzeImageFile(filePath: string, sharp: SharpFn): Promise<ImagePixelAnalysis> {
  const meta = await sharp(filePath).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const format = meta.format ?? path.extname(filePath).slice(1).toLowerCase();
  const hasAlpha = Boolean(meta.hasAlpha || (meta.channels ?? 3) >= 4);
  if (width <= 0 || height <= 0) {
    return {
      width,
      height,
      format,
      hasAlpha,
      opaqueRatio: 0,
      meanLuminance: 0,
      meanChroma: 0,
      chroma95: 0,
      isGrayscaleTintable: false,
    };
  }
  const sampleW = Math.min(width, 128);
  const sampleH = Math.min(height, 128);
  const { data, info } = await sharp(filePath)
    .resize(sampleW, sampleH, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const totalPixels = Math.max(1, info.width * info.height);
  let opaqueCount = 0;
  let lumSum = 0;
  let chromaSum = 0;
  const chromaHist = new Uint32Array(256);

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 24) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const chroma = maxC - minC;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    opaqueCount++;
    lumSum += lum;
    chromaSum += chroma;
    chromaHist[chroma]++;
  }

  const opaqueRatio = opaqueCount / totalPixels;
  const meanLuminance = opaqueCount > 0 ? lumSum / opaqueCount : 0;
  const meanChroma = opaqueCount > 0 ? chromaSum / opaqueCount : 0;

  let chroma95 = 0;
  if (opaqueCount > 0) {
    const target95 = Math.ceil(opaqueCount * 0.95);
    let acc = 0;
    for (let c = 0; c < 256; c++) {
      acc += chromaHist[c];
      if (acc >= target95) {
        chroma95 = c;
        break;
      }
    }
  }

  // Runtime-tinted sprites in Cocos (plates, screws, boxes, neutral particles)
  // are neutral white/light-gray shapes multiplied by node.color at runtime.
  const isGrayscaleTintable =
    width >= 10
    && height >= 10
    && opaqueRatio >= 0.03
    && meanChroma <= 16
    && chroma95 <= 28
    && meanLuminance >= 145;

  return {
    width,
    height,
    format,
    hasAlpha,
    opaqueRatio: Math.round(opaqueRatio * 1000) / 1000,
    meanLuminance: Math.round(meanLuminance * 10) / 10,
    meanChroma: Math.round(meanChroma * 10) / 10,
    chroma95,
    isGrayscaleTintable,
  };
}

function isLikelyBitmapTextSprite(semanticName: string, width: number, height: number, hasAlpha: boolean, opaqueRatio: number): boolean {
  const leaf = semanticName.split('/').slice(-1)[0].toLowerCase();
  if (/(?:_label|_text|_word|font|start_game|go_home|next_lvl|histroy_lvl|history_lvl|logo_name|^get$|^box$|pin_label|hole_label|add_label|color_label)/i.test(leaf)) {
    return true;
  }
  // Wide thin banner with sparse alpha (typical pre-rendered text label like 170x70 or 564x317 with <25% fill)
  if (hasAlpha && height <= 110 && width >= height * 1.6 && opaqueRatio > 0.03 && opaqueRatio < 0.42) {
    return true;
  }
  return false;
}

function inferImageRole(
  semanticName: string,
  analysis: ImagePixelAnalysis,
  isSpriteSheet: boolean,
): CocosAssetRole {
  if (analysis.width < 10 || analysis.height < 10) return 'tiny_utility';
  if (isSpriteSheet) return 'sprite_sheet';
  const name = semanticName.toLowerCase();
  if (isLikelyBitmapTextSprite(semanticName, analysis.width, analysis.height, analysis.hasAlpha, analysis.opaqueRatio)) {
    return 'logo_or_text';
  }
  const isBgName = /(?:^|\/|_|-)(?:bg|loadbg|background|level_bg|splash|sky|backdrop|wall|floor|board_bg|map_bg)(?:\d|_|-|\/|$)/i.test(name);
  if (isBgName && !analysis.isGrayscaleTintable && (analysis.opaqueRatio >= 0.72 || Math.max(analysis.width, analysis.height) >= 480)) {
    return 'background';
  }
  if ((!analysis.hasAlpha || analysis.opaqueRatio >= 0.96) && Math.max(analysis.width, analysis.height) >= 480 && !analysis.isGrayscaleTintable) {
    return 'background';
  }
  if (/(?:^|\/|_|-)(?:logo|title|name|font|text|tip|guide|banner|label|word|win|lose|over|victory|fail)(?:\d|_|-|\/|$)/i.test(name) && !analysis.isGrayscaleTintable) {
    return 'logo_or_text';
  }
  if (analysis.isGrayscaleTintable) {
    return 'shape_mask';
  }
  if (/(?:^|\/|_|-)(?:btn|button|start|play|menu|pause|close|retry|shop|store|dialog|popup|panel|frame|bar|progress|icon|coin|gem|star|heart|lock|unlock|ad|video|share|rank|setting|sound|music|home|next|back|ok|yes|no|buy|get|free|revive|hint|tool|prop|drill|hammer|magnet|box|ui)(?:\d|_|-|\/|$)/i.test(name)) {
    return 'ui_button';
  }
  return 'prop_or_sprite';
}

function escapeSvgText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function prioritizeForContactSheet(images: CocosAssetEntry[], limit: number): CocosAssetEntry[] {
  const roleOrder: Record<CocosAssetRole, number> = {
    background: 0,
    logo_or_text: 1,
    shape_mask: 2,
    ui_button: 3,
    prop_or_sprite: 4,
    sprite_sheet: 5,
    tiny_utility: 6,
    audio: 7,
  };
  const candidates = images.filter(item => item.role !== 'tiny_utility');
  const buckets = new Map<CocosAssetRole, CocosAssetEntry[]>();
  for (const item of candidates) {
    const arr = buckets.get(item.role) ?? [];
    arr.push(item);
    buckets.set(item.role, arr);
  }
  for (const arr of buckets.values()) {
    arr.sort((a, b) => ((b.width ?? 0) * (b.height ?? 0)) - ((a.width ?? 0) * (a.height ?? 0)));
  }

  // Reserve balanced representation so backgrounds, logos, tintable shapes, and UI all appear.
  const picked: CocosAssetEntry[] = [];
  const pickedSet = new Set<string>();
  const quotas: Array<[CocosAssetRole, number]> = [
    ['background', 8],
    ['logo_or_text', 6],
    ['shape_mask', 14],
    ['ui_button', 12],
    ['prop_or_sprite', 8],
    ['sprite_sheet', 6],
  ];
  for (const [role, quota] of quotas) {
    for (const item of (buckets.get(role) ?? []).slice(0, quota)) {
      if (picked.length >= limit) break;
      if (!pickedSet.has(item.path)) {
        picked.push(item);
        pickedSet.add(item.path);
      }
    }
  }
  if (picked.length < limit) {
    const rest = candidates
      .filter(item => !pickedSet.has(item.path))
      .sort((a, b) => (roleOrder[a.role] - roleOrder[b.role]) || ((b.width ?? 0) * (b.height ?? 0)) - ((a.width ?? 0) * (a.height ?? 0)));
    for (const item of rest) {
      if (picked.length >= limit) break;
      picked.push(item);
    }
  }
  return picked;
}

async function generateContactSheet(
  gameDir: string,
  images: CocosAssetEntry[],
  sharp: SharpFn,
  maxItems = 48,
): Promise<{ absPath: string; relPath: string } | null> {
  const picked = prioritizeForContactSheet(images, Math.max(1, Math.min(maxItems, 60)));
  if (!picked.length) return null;

  const cols = Math.min(6, picked.length);
  const rows = Math.ceil(picked.length / cols);
  const cellW = 200;
  const cellH = 216;
  const thumbW = 176;
  const thumbH = 148;
  const pad = 12;
  const headerH = 44;
  const sheetW = cols * cellW + pad * 2;
  const sheetH = headerH + rows * cellH + pad * 2;

  const badgeColors: Record<CocosAssetRole, { bg: string; label: string }> = {
    background: { bg: '#2563eb', label: 'BG' },
    shape_mask: { bg: '#9333ea', label: 'TINT' },
    ui_button: { bg: '#059669', label: 'UI' },
    logo_or_text: { bg: '#d97706', label: 'LOGO' },
    prop_or_sprite: { bg: '#0891b2', label: 'SPR' },
    sprite_sheet: { bg: '#dc2626', label: 'ATLAS' },
    tiny_utility: { bg: '#52525b', label: 'TINY' },
    audio: { bg: '#52525b', label: 'AUD' },
  };

  // Build SVG backdrop with dark neutral checkerboard so pure-white tintable masks pop clearly!
  const cellSvgs: string[] = [];
  for (let idx = 0; idx < picked.length; idx++) {
    const item = picked[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * cellW;
    const y = headerH + pad + row * cellH;
    const badge = item.isGrayscaleTintable ? badgeColors.shape_mask : badgeColors[item.role];
    const shortName = item.semanticName.split('/').slice(-1)[0].slice(0, 20);
    const dims = `${item.width ?? 0}x${item.height ?? 0}`;
    cellSvgs.push(`
      <g transform="translate(${x},${y})">
        <rect x="4" y="4" width="${cellW - 8}" height="${cellH - 8}" rx="8" fill="#1f2430" stroke="#343c4e" stroke-width="1"/>
        <rect x="12" y="12" width="${thumbW}" height="${thumbH}" rx="5" fill="url(#checker)"/>
        <rect x="12" y="12" width="44" height="18" rx="4" fill="${badge.bg}"/>
        <text x="34" y="24" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="#ffffff">${badge.label}</text>
        <text x="${cellW - 14}" y="24" text-anchor="end" font-family="monospace" font-size="10" fill="#cbd5e1">#${String(idx + 1).padStart(2, '0')}</text>
        <text x="12" y="178" font-family="monospace" font-size="11" font-weight="700" fill="#f8fafc">${escapeSvgText(shortName)}</text>
        <text x="12" y="196" font-family="monospace" font-size="10" fill="#94a3b8">${escapeSvgText(dims)} · ${escapeSvgText(item.format)}</text>
      </g>
    `);
  }

  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}">
    <defs>
      <pattern id="checker" width="16" height="16" patternUnits="userSpaceOnUse">
        <rect width="16" height="16" fill="#2c3344"/>
        <rect width="8" height="8" fill="#3a4358"/>
        <rect x="8" y="8" width="8" height="8" fill="#3a4358"/>
      </pattern>
    </defs>
    <rect width="${sheetW}" height="${sheetH}" fill="#131720"/>
    <text x="${pad + 4}" y="29" font-family="sans-serif" font-size="15" font-weight="700" fill="#f8fafc">Cocos Native Assets Contact Sheet (${picked.length}/${images.length} images · [TINT]=Runtime-tinted white mask)</text>
    ${cellSvgs.join('\n')}
  </svg>`;

  const composites: Array<{ input: Buffer; left: number; top: number }> = [];
  for (let idx = 0; idx < picked.length; idx++) {
    const item = picked[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * cellW;
    const y = headerH + pad + row * cellH;
    const filePath = path.join(gameDir, item.path);
    try {
      const { data, info } = await sharp(filePath)
        .resize(thumbW - 8, thumbH - 22, { fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true });
      const left = x + 12 + Math.floor((thumbW - info.width) / 2);
      const top = y + 30 + Math.floor((thumbH - 20 - info.height) / 2);
      composites.push({ input: data, left, top });
    } catch {
      // Skip unreadable thumbnail without breaking sheet.
    }
  }

  const relPath = 'design/cocos-assets-sheet.png';
  const absPath = await safeGameFile(gameDir, relPath, true);
  await mkdir(path.dirname(absPath), { recursive: true });
  const sheetBuf = await sharp(Buffer.from(baseSvg))
    .composite(composites)
    .png({ compressionLevel: 7 })
    .toBuffer();
  const tmp = `${absPath}.${randomUUID()}.tmp`;
  await writeFile(tmp, sheetBuf);
  await rename(tmp, absPath);
  return { absPath, relPath };
}

export async function inspectCocosGameAssets(options: {
  gameDir: string;
  templateDir?: string | null;
  runtimeRoot?: string;
  generateContactSheet?: boolean;
  maxContactSheetItems?: number;
}): Promise<CocosInspectResult> {
  const sharp = loadSharp(options.runtimeRoot);
  const detected = await detectCocosEngine(options.gameDir);
  const assetsRoot = path.join(options.gameDir, 'assets');
  const sources: { bundle: string; bundleDir: string; nativeDir: string }[] = [];
  if ((await lstat(assetsRoot).catch(() => null))?.isDirectory()) {
    const entries = await readdir(assetsRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.toLowerCase() === 'internal' || entry.name.toLowerCase() === 'playtests') continue;
      const bundleDir = path.join(assetsRoot, entry.name);
      sources.push({ bundle: entry.name, bundleDir, nativeDir: path.join(bundleDir, 'native') });
    }
  }
  sources.sort((a, b) => a.bundle.localeCompare(b.bundle));
  if (detected.engine === 'cocos-2') {
    const bundleDir = path.join(options.gameDir, 'res');
    const nativeDir = path.join(bundleDir, 'raw-assets');
    if ((await lstat(bundleDir).catch(() => null))?.isDirectory()) {
      sources.push({ bundle: 'res', bundleDir, nativeDir });
    }
  }
  const bundles = sources.map(source => source.bundle);

  const assets: CocosAssetEntry[] = [];
  let prefabCount = 0;

  for (const { bundle, bundleDir, nativeDir } of sources) {
    const index = await buildBundleSemanticIndex(bundleDir);
    prefabCount += index.prefabCount;
    if (!(await lstat(nativeDir).catch(() => null))?.isDirectory()) continue;
    const files: string[] = [];
    await walkFiles(nativeDir, options.gameDir, files, 4000);
    files.sort();

    for (const rel of files) {
      const ext = path.extname(rel).toLowerCase();
      const isImg = IMAGE_EXTS.has(ext);
      const isAud = AUDIO_EXTS.has(ext);
      if (!isImg && !isAud) continue;
      const fullPath = path.join(options.gameDir, rel);
      const stat = await lstat(fullPath).catch(() => null);
      if (!stat || !stat.isFile()) continue;
      const fileStem = path.parse(rel).name;
      const decoded = decodeCocosUuid(fileStem);
      const uuid = STANDARD_UUID_RE.test(decoded) ? decoded : fileStem.toLowerCase();
      const framesSet = index.spriteFramesByTextureUuid.get(uuid);
      const spriteFrameNames = framesSet ? [...framesSet].sort() : undefined;
      const isSpriteSheet = Boolean(spriteFrameNames && spriteFrameNames.length > 1);
      const audioMeta = index.audioMetaByUuid.get(uuid);

      let semanticName = index.namesByUuid.get(uuid) || '';
      if (!semanticName && audioMeta?.name) semanticName = `audio/${audioMeta.name}`;
      if (!semanticName && spriteFrameNames?.length === 1) semanticName = spriteFrameNames[0];
      if (!semanticName && spriteFrameNames && spriteFrameNames.length > 1) {
        const preview = spriteFrameNames.slice(0, 3).join(', ');
        semanticName = `atlas(${preview}${spriteFrameNames.length > 3 ? `, +${spriteFrameNames.length - 3}` : ''})`;
      }
      if (!semanticName) semanticName = `${bundle}/${uuid.slice(0, 8)}`;

      if (isAud) {
        assets.push({
          path: rel,
          bundle,
          kind: 'audio',
          uuid,
          semanticName,
          role: 'audio',
          format: ext.slice(1),
          bytes: stat.size,
          ...(audioMeta?.durationSec !== undefined ? { durationSec: audioMeta.durationSec } : {}),
        });
      } else {
        // Analyze pristine template version if present so tintable detection stays accurate across repeated reskins!
        const pristineCandidate = options.templateDir ? path.join(options.templateDir, rel) : null;
        const analysisSource = pristineCandidate && await exists(pristineCandidate) ? pristineCandidate : fullPath;
        const analysis = await analyzeImageFile(analysisSource, sharp);
        const role = inferImageRole(semanticName, analysis, isSpriteSheet);
        assets.push({
          path: rel,
          bundle,
          kind: 'image',
          uuid,
          semanticName,
          role,
          format: analysis.format,
          bytes: stat.size,
          width: analysis.width,
          height: analysis.height,
          hasAlpha: analysis.hasAlpha,
          opaqueRatio: analysis.opaqueRatio,
          isGrayscaleTintable: analysis.isGrayscaleTintable,
          isSpriteSheet,
          ...(spriteFrameNames?.length ? { spriteFrameNames: spriteFrameNames.slice(0, 24) } : {}),
        });
      }
    }
  }

  const imageAssets = assets.filter(a => a.kind === 'image');
  const audioAssets = assets.filter(a => a.kind === 'audio');
  const tintableCount = imageAssets.filter(a => a.isGrayscaleTintable).length;
  const spriteSheetCount = imageAssets.filter(a => a.isSpriteSheet).length;

  let contactSheetPath: string | null = null;
  let contactSheetRelativePath: string | null = null;
  if (options.generateContactSheet !== false && imageAssets.length > 0) {
    const sheet = await generateContactSheet(options.gameDir, imageAssets, sharp, options.maxContactSheetItems ?? 48);
    if (sheet) {
      contactSheetPath = sheet.absPath;
      contactSheetRelativePath = sheet.relPath;
    }
  }

  const guidance = [
    `Found ${imageAssets.length} native images (${tintableCount} runtime-tinted white masks, ${spriteSheetCount} packed sprite sheets) and ${audioAssets.length} audio clips across bundles [${bundles.join(', ')}] (${prefabCount} prefabs preserved).`,
    'CRITICAL RULES FOR LOSSLESS COCOS RESKINNING:',
    '1. NEVER modify or delete index.html, application.js, cocos-js/, src/, assets/*/import/, or config.json — gameplay code, Box2D physics, and all handcrafted levels stay 100% intact.',
    '2. For hero backgrounds (role="background"), key logos/buttons (role="logo_or_text"/"ui_button"), and focal icons, call action="replace" with bespoke SVGs (authored at exact target width x height) or workspace Asset Library images (assetId).',
    '3. For sprites marked isGrayscaleTintable=true ([TINT] badge — plates, screws, boxes tinted by node.color at runtime): keep interior bright neutral white (#f5f5f5-#ffffff) with stylized dark/contrasting outlines or surface craft strictly inside the original alpha mask so runtime colors stay vivid and Box2D colliders stay 0.00px aligned.',
    '4. NEVER replace a packed sprite sheet (isSpriteSheet=true, [ATLAS] badge) with a single flat illustration — use action="stylize_batch" on sprite sheets so every sub-frame stays at exact atlas coordinates.',
    '5. Call action="stylize_batch" with stylePreset and excludePaths=[...already custom-replaced hero paths...] to cohesively restyle all remaining plates, tintable shapes, buttons, and props in one fast pass.',
  ].join('\n');

  return {
    isCocos: detected.isCocos,
    engine: detected.engine,
    bundles,
    prefabCount,
    totalImages: imageAssets.length,
    totalAudio: audioAssets.length,
    tintableCount,
    spriteSheetCount,
    contactSheetPath,
    contactSheetRelativePath,
    assets,
    guidance,
  };
}

function parseHexRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return fallback;
}

function clampByte(value: number): number {
  return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

/**
 * Compute exact 8-connected inward distance (in pixels, capped at maxDist) from
 * transparent pixels (alpha < 128) for every opaque pixel. Runs in O(W * H)
 * using a fast flat circular BFS queue with zero heap churn.
 */
function computeInwardDistance(
  alpha: Uint8Array,
  width: number,
  height: number,
  maxDist: number,
  treatBorderAsEdge = false,
): Uint8Array {
  const n = width * height;
  const dist = new Uint8Array(n);
  dist.fill(255);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const isTransparent = alpha[idx] < 128;
      const isBorder = treatBorderAsEdge && (x === 0 || y === 0 || x === width - 1 || y === height - 1);
      if (isTransparent) {
        dist[idx] = 0;
        queue[tail++] = idx;
      } else if (isBorder) {
        dist[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }

  if (tail === 0) {
    dist.fill(maxDist + 1);
    return dist;
  }

  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    if (d >= maxDist) continue;
    const nd = d + 1;
    const x = idx % width;
    const y = (idx - x) / width;

    // 4-neighbors + diagonals for smooth rounded contours
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      const nrow = ny * width;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const nidx = nrow + nx;
        if (dist[nidx] > nd) {
          dist[nidx] = nd;
          queue[tail++] = nidx;
        }
      }
    }
  }
  return dist;
}

function hashNoise2D(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return ((h >>> 0) / 4294967295) * 2 - 1; // [-1, 1]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, h) * 255),
    clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

type PresetStyleRecipe = {
  outlineRgb: [number, number, number];
  outlineAlpha: number; // 0..1 blend weight for outline
  outlineWidthRatio: number; // fraction of min(w,h)
  minOutlinePx: number;
  maxOutlinePx: number;
  wobbleAmp: number; // organic hand-drawn stroke modulation
  tintableInteriorMode: 'doodle-cel' | 'gloss-acrylic' | 'clay-soft' | 'paper-gouache' | 'ink-wash' | 'gothic-vignette' | 'comic-halftone' | 'pixel-block' | 'anime-cel' | 'cyber-neon';
  // Full-color grading parameters
  hueShiftDeg: number;
  saturationMul: number;
  brightnessMul: number;
  contrastMul: number;
  tintRgb: [number, number, number];
  tintStrength: number; // 0..1 blend toward tintRgb
  bgDarkenMul: number; // extra brightness multiplier on backgrounds
  posterizeLevels: number; // 0 = off
  pixelBlockRatio: number; // 0 = off
  grainAmount: number; // 0..25
  halftoneStrength: number; // 0..1
  scanlineStrength: number; // 0..1
};

const PRESET_RECIPES: Record<GameReskinPresetId, PresetStyleRecipe> = {
  'meme-doodle': {
    outlineRgb: [43, 33, 24],
    outlineAlpha: 0.96,
    outlineWidthRatio: 0.036,
    minOutlinePx: 3,
    maxOutlinePx: 8,
    wobbleAmp: 0.75,
    tintableInteriorMode: 'doodle-cel',
    hueShiftDeg: 8,
    saturationMul: 1.24,
    brightnessMul: 1.08,
    contrastMul: 1.12,
    tintRgb: [255, 248, 226],
    tintStrength: 0.14,
    bgDarkenMul: 1.08,
    posterizeLevels: 7,
    pixelBlockRatio: 0,
    grainAmount: 4,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'tactile-toy': {
    outlineRgb: [72, 58, 48],
    outlineAlpha: 0.42,
    outlineWidthRatio: 0.018,
    minOutlinePx: 2,
    maxOutlinePx: 4,
    wobbleAmp: 0,
    tintableInteriorMode: 'gloss-acrylic',
    hueShiftDeg: 4,
    saturationMul: 1.28,
    brightnessMul: 1.06,
    contrastMul: 1.14,
    tintRgb: [255, 242, 214],
    tintStrength: 0.10,
    bgDarkenMul: 1.04,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 2,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'hyper-cartoon': {
    outlineRgb: [56, 44, 38],
    outlineAlpha: 0.62,
    outlineWidthRatio: 0.022,
    minOutlinePx: 2,
    maxOutlinePx: 5,
    wobbleAmp: 0,
    tintableInteriorMode: 'clay-soft',
    hueShiftDeg: -4,
    saturationMul: 1.32,
    brightnessMul: 1.07,
    contrastMul: 1.10,
    tintRgb: [255, 232, 182],
    tintStrength: 0.10,
    bgDarkenMul: 1.05,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 2,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'cozy-handpainted': {
    outlineRgb: [92, 66, 48],
    outlineAlpha: 0.78,
    outlineWidthRatio: 0.024,
    minOutlinePx: 2,
    maxOutlinePx: 5,
    wobbleAmp: 0.65,
    tintableInteriorMode: 'paper-gouache',
    hueShiftDeg: 14,
    saturationMul: 0.92,
    brightnessMul: 1.05,
    contrastMul: 0.96,
    tintRgb: [246, 224, 188],
    tintStrength: 0.24,
    bgDarkenMul: 1.02,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 11,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'guochao-ink': {
    outlineRgb: [28, 35, 41],
    outlineAlpha: 0.92,
    outlineWidthRatio: 0.028,
    minOutlinePx: 2,
    maxOutlinePx: 6,
    wobbleAmp: 0.9,
    tintableInteriorMode: 'ink-wash',
    hueShiftDeg: -10,
    saturationMul: 0.78,
    brightnessMul: 1.02,
    contrastMul: 1.08,
    tintRgb: [238, 226, 198],
    tintStrength: 0.28,
    bgDarkenMul: 1.02,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 12,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'spooky-toon': {
    outlineRgb: [24, 18, 42],
    outlineAlpha: 0.94,
    outlineWidthRatio: 0.030,
    minOutlinePx: 2,
    maxOutlinePx: 6,
    wobbleAmp: 0.55,
    tintableInteriorMode: 'gothic-vignette',
    hueShiftDeg: -38,
    saturationMul: 1.08,
    brightnessMul: 0.88,
    contrastMul: 1.18,
    tintRgb: [96, 52, 168],
    tintStrength: 0.26,
    bgDarkenMul: 0.66,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 7,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'wasteland-comic': {
    outlineRgb: [20, 20, 24],
    outlineAlpha: 0.98,
    outlineWidthRatio: 0.034,
    minOutlinePx: 3,
    maxOutlinePx: 7,
    wobbleAmp: 0.35,
    tintableInteriorMode: 'comic-halftone',
    hueShiftDeg: -12,
    saturationMul: 1.16,
    brightnessMul: 0.96,
    contrastMul: 1.24,
    tintRgb: [240, 152, 74],
    tintStrength: 0.18,
    bgDarkenMul: 0.82,
    posterizeLevels: 6,
    pixelBlockRatio: 0,
    grainAmount: 6,
    halftoneStrength: 0.28,
    scanlineStrength: 0,
  },
  'retro-pixel': {
    outlineRgb: [26, 24, 38],
    outlineAlpha: 0.96,
    outlineWidthRatio: 0.032,
    minOutlinePx: 3,
    maxOutlinePx: 7,
    wobbleAmp: 0,
    tintableInteriorMode: 'pixel-block',
    hueShiftDeg: 0,
    saturationMul: 1.26,
    brightnessMul: 1.02,
    contrastMul: 1.18,
    tintRgb: [36, 48, 92],
    tintStrength: 0.10,
    bgDarkenMul: 0.84,
    posterizeLevels: 6,
    pixelBlockRatio: 0.025,
    grainAmount: 0,
    halftoneStrength: 0,
    scanlineStrength: 0.16,
  },
  'fresh-anime': {
    outlineRgb: [46, 54, 74],
    outlineAlpha: 0.82,
    outlineWidthRatio: 0.020,
    minOutlinePx: 2,
    maxOutlinePx: 4,
    wobbleAmp: 0,
    tintableInteriorMode: 'anime-cel',
    hueShiftDeg: 10,
    saturationMul: 1.18,
    brightnessMul: 1.10,
    contrastMul: 1.06,
    tintRgb: [212, 240, 255],
    tintStrength: 0.16,
    bgDarkenMul: 1.08,
    posterizeLevels: 9,
    pixelBlockRatio: 0,
    grainAmount: 0,
    halftoneStrength: 0,
    scanlineStrength: 0,
  },
  'cyber-neon': {
    outlineRgb: [14, 22, 38],
    outlineAlpha: 0.94,
    outlineWidthRatio: 0.026,
    minOutlinePx: 2,
    maxOutlinePx: 5,
    wobbleAmp: 0,
    tintableInteriorMode: 'cyber-neon',
    hueShiftDeg: -26,
    saturationMul: 1.38,
    brightnessMul: 0.92,
    contrastMul: 1.26,
    tintRgb: [0, 212, 255],
    tintStrength: 0.24,
    bgDarkenMul: 0.54,
    posterizeLevels: 0,
    pixelBlockRatio: 0,
    grainAmount: 3,
    halftoneStrength: 0,
    scanlineStrength: 0.24,
  },
};

function applyInwardOutlineToBuffer(
  rgba: Buffer,
  alphaMask: Uint8Array,
  width: number,
  height: number,
  outlineRgb: [number, number, number],
  outlineWidth: number,
  outlineAlpha = 0.95,
  wobbleAmp = 0,
): void {
  if (outlineWidth <= 0 || outlineAlpha <= 0) return;
  const maxDist = Math.ceil(outlineWidth + wobbleAmp + 2);
  const dist = computeInwardDistance(alphaMask, width, height, maxDist, false);
  const [or, og, ob] = outlineRgb;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (alphaMask[idx] < 16) continue;
      const wobble = wobbleAmp > 0
        ? wobbleAmp * (Math.sin(x * 0.19 + y * 0.13) * 0.6 + Math.cos(x * 0.11 - y * 0.23) * 0.4)
        : 0;
      const effectiveW = Math.max(1, outlineWidth + wobble);
      const d = dist[idx];
      if (d <= 0 || d > effectiveW + 1) continue;
      const coverage = d <= effectiveW ? 1 : Math.max(0, 1 - (d - effectiveW));
      const blend = coverage * outlineAlpha;
      const off = idx * 4;
      rgba[off] = clampByte(rgba[off] * (1 - blend) + or * blend);
      rgba[off + 1] = clampByte(rgba[off + 1] * (1 - blend) + og * blend);
      rgba[off + 2] = clampByte(rgba[off + 2] * (1 - blend) + ob * blend);
    }
  }
}

/**
 * Transform a runtime-tinted grayscale/white sprite (plates, screws, boxes)
 * while keeping interior luminance bright near-white so Cocos `node.color`
 * tinting stays vivid and playable, and clipping 100% to original alpha.
 */
function stylizeTintableSpriteRgba(
  rgba: Buffer,
  width: number,
  height: number,
  recipe: PresetStyleRecipe,
  isSpriteSheet: boolean,
  opaqueRatio: number,
  customOutlineRgb?: [number, number, number],
  customOutlineWidth?: number,
  customPixelSize?: number,
  customGrain?: number,
): void {
  const n = width * height;
  const alphaMask = new Uint8Array(n);
  const origLum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    alphaMask[i] = rgba[off + 3];
    origLum[i] = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
  }

  const minDim = Math.min(width, height);
  const rawStroke = customOutlineWidth !== undefined
    ? customOutlineWidth
    : Math.round(minDim * recipe.outlineWidthRatio);
  const maxAllowed = isSpriteSheet ? Math.min(3, recipe.maxOutlinePx) : recipe.maxOutlinePx;
  const strokeW = Math.max(recipe.minOutlinePx, Math.min(maxAllowed, rawStroke));
  const bevelBand = Math.max(strokeW + 4, Math.min(22, Math.round(minDim * 0.11)));
  // Full-opaque rectangular plates (e.g. element_fang 330x330) have no transparent pixels,
  // so treat the canvas border as the shape edge so they get the exact same style border.
  const treatBorderAsEdge = opaqueRatio >= 0.985;
  const dist = computeInwardDistance(alphaMask, width, height, bevelBand + 4, treatBorderAsEdge);
  const [or, og, ob] = customOutlineRgb ?? recipe.outlineRgb;
  const grain = customGrain ?? recipe.grainAmount;

  // Determine pixel block size for retro-pixel mode
  const blockSize = recipe.tintableInteriorMode === 'pixel-block'
    ? Math.max(2, Math.min(8, customPixelSize ?? Math.round(minDim / 32)))
    : 1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const a = alphaMask[idx];
      if (a < 8) continue;

      const off = idx * 4;
      const baseL = origLum[idx];
      // Preserve any subtle dark engraving/slot details baked into the original white sprite (e.g. screw cross-slot!).
      const originalDetailFactor = baseL < 225 ? Math.max(0.55, baseL / 245) : 1.0;

      // Sample quantized coordinate for pixel-block style
      const sx = blockSize > 1 ? Math.min(width - 1, Math.floor(x / blockSize) * blockSize + (blockSize >> 1)) : x;
      const sy = blockSize > 1 ? Math.min(height - 1, Math.floor(y / blockSize) * blockSize + (blockSize >> 1)) : y;
      const sidx = sy * width + sx;
      const d = dist[sidx];

      // Directional bevel cue: estimate whether pixel is near top-left edge vs bottom-right edge
      const probe = Math.max(2, Math.min(6, strokeW + 1));
      const tlMissing = (x - probe < 0 || y - probe < 0 || alphaMask[(y - probe) * width + (x - probe)] < 128);
      const brMissing = (x + probe >= width || y + probe >= height || alphaMask[(y + probe) * width + (x + probe)] < 128);

      const wobble = recipe.wobbleAmp > 0
        ? recipe.wobbleAmp * (Math.sin(x * 0.19 + y * 0.13) * 0.6 + Math.cos(x * 0.11 - y * 0.23) * 0.4)
        : 0;
      const effectiveStroke = Math.max(1, strokeW + wobble);

      let outR = 250;
      let outG = 250;
      let outB = 250;

      if (d > 0 && d <= effectiveStroke) {
        // Bold crisp inward outline
        const blend = recipe.outlineAlpha;
        const base = 248 * originalDetailFactor;
        outR = base * (1 - blend) + or * blend;
        outG = base * (1 - blend) + og * blend;
        outB = base * (1 - blend) + ob * blend;
      } else {
        // Interior craft — ALWAYS bright neutral white/near-white so Cocos node.color tint shines!
        let lum = 250;
        switch (recipe.tintableInteriorMode) {
          case 'doodle-cel': {
            // Flat bright sticker fill + crisp cartoon shadow lip on bottom-right + white highlight rim top-left
            lum = 253;
            if (brMissing && d <= strokeW + Math.max(5, Math.round(minDim * 0.045))) lum = 216;
            else if (tlMissing && d <= strokeW + Math.max(3, Math.round(minDim * 0.025))) lum = 255;
            break;
          }
          case 'gloss-acrylic': {
            // Translucent glossy candy acrylic: bright specular top-left rim + crisp inner bevel
            const grad = 248 - ((y / Math.max(1, height)) * 14);
            lum = grad;
            if (tlMissing && d <= strokeW + 6) lum = 255;
            else if (brMissing && d <= strokeW + 6) lum = 204;
            else if (d <= strokeW + 3) lum = 236;
            break;
          }
          case 'clay-soft': {
            // Soft pillowy 3D vinyl bevel
            const t = Math.min(1, (d - strokeW) / Math.max(1, bevelBand - strokeW));
            lum = 228 + t * 24;
            if (tlMissing && d <= bevelBand) lum = Math.min(255, lum + 16);
            if (brMissing && d <= bevelBand) lum = Math.max(204, lum - 20);
            break;
          }
          case 'paper-gouache': {
            // Warm storybook gouache brush grain + soft edge shading
            const fiber = hashNoise2D(x >> 1, y >> 1) * Math.max(6, grain);
            lum = 247 + fiber;
            if (d <= strokeW + 5) lum -= 14;
            break;
          }
          case 'ink-wash': {
            // Double inner seal hairline + rice-paper fiber + gentle sumi inner wash
            const paper = hashNoise2D(x, y >> 1) * Math.max(6, grain * 0.85);
            lum = 248 + paper;
            if (Math.abs(d - (strokeW + 4)) <= 0.7 && minDim >= 64) {
              lum = 155; // delicate traditional inner border hairline
            } else if (d <= strokeW + 3) {
              lum = 232;
            }
            break;
          }
          case 'gothic-vignette': {
            // Dramatic eerie vignette edge + top lantern rim highlight
            const t = Math.min(1, (d - strokeW) / Math.max(1, bevelBand));
            lum = 212 + t * 40;
            if (tlMissing && d <= strokeW + 4) lum = 255;
            if (brMissing && d <= strokeW + 6) lum = 190;
            lum += hashNoise2D(x, y) * 5;
            break;
          }
          case 'comic-halftone': {
            // Bold comic cel + Ben-Day halftone dots near bottom-right shadow band
            lum = 252;
            if (brMissing && d <= strokeW + Math.max(8, Math.round(minDim * 0.08))) {
              const cell = 6;
              const cx = (x % cell) - cell / 2;
              const cy = (y % cell) - cell / 2;
              const inDot = (cx * cx + cy * cy) <= 3.6;
              lum = inDot ? 182 : 244;
            } else if (tlMissing && d <= strokeW + 4) {
              lum = 255;
            }
            break;
          }
          case 'pixel-block': {
            // Stepped chunky 16-bit bevel blocks
            lum = 246;
            if (tlMissing && d <= strokeW + blockSize) lum = 255;
            else if (brMissing && d <= strokeW + blockSize) lum = 202;
            else if (((sx / blockSize + sy / blockSize) & 1) === 0 && d <= strokeW + blockSize * 2) lum = 236;
            break;
          }
          case 'anime-cel': {
            // Crisp clean 2-step Japanese anime cel highlight & shadow
            lum = 248;
            if (tlMissing && d <= strokeW + Math.max(4, Math.round(minDim * 0.04))) lum = 255;
            else if (brMissing && d <= strokeW + Math.max(5, Math.round(minDim * 0.05))) lum = 220;
            break;
          }
          case 'cyber-neon': {
            // Blazing white-hot neon inner rim + subtle recessed holographic circuit scanlines
            const rimOuter = strokeW + Math.max(3, Math.round(minDim * 0.032));
            if (d <= rimOuter) {
              lum = 255; // Hot neon inner glow ring!
            } else {
              const scanline = (y % 4 === 0) ? -14 : 0;
              const grid = (x % 16 === 0 || y % 16 === 0) ? -10 : 0;
              lum = 238 + scanline + grid;
            }
            break;
          }
        }

        // Apply original screw-slot / interior shading details cleanly
        const finalL = clampByte(lum * originalDetailFactor);
        outR = finalL;
        outG = finalL;
        outB = finalL;
      }

      // Slight anti-aliased edge feather right at stroke transition
      rgba[off] = clampByte(outR);
      rgba[off + 1] = clampByte(outG);
      rgba[off + 2] = clampByte(outB);
      rgba[off + 3] = a; // Exact 100% original alpha channel!
    }
  }
}

/**
 * Transform a full-color sprite (backgrounds, UI buttons, logos, props) with
 * preset color grading, texture/halftone/pixelation, and silhouette outline
 * (for alpha sprites), preserving exact dimensions and alpha mask.
 */
function stylizeFullColorSpriteRgba(
  rgba: Buffer,
  width: number,
  height: number,
  semanticName: string,
  role: CocosAssetRole,
  hasAlpha: boolean,
  opaqueRatio: number,
  isSpriteSheet: boolean,
  recipe: PresetStyleRecipe,
  overrides: {
    outlineRgb?: [number, number, number];
    outlineWidth?: number;
    tintRgb?: [number, number, number];
    tintStrength?: number;
    saturation?: number;
    brightness?: number;
    pixelSize?: number;
    grain?: number;
  },
): void {
  const n = width * height;
  const alphaMask = new Uint8Array(n);
  let opaqueCount = 0;
  let darkPixels = 0;
  let brightPixels = 0;
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3];
    alphaMask[i] = a;
    if (a >= 128) {
      opaqueCount++;
      const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
      if (lum <= 70) darkPixels++;
      else if (lum >= 210) brightPixels++;
    }
  }

  // Detect pre-rendered thin-stroke bitmap text (white glyphs with dark outlines like "开始游戏")
  // so we never erode legible lettering with heavy inward outlines or aggressive downscaling.
  const hasHighContrastTextStroke = opaqueCount > 0
    && (darkPixels / opaqueCount) >= 0.14
    && (brightPixels / opaqueCount) >= 0.18
    && opaqueRatio < 0.55;
  const isTextSprite = isLikelyBitmapTextSprite(semanticName, width, height, hasAlpha, opaqueRatio)
    || (role === 'logo_or_text' && hasHighContrastTextStroke);

  const isBg = role === 'background' || (!hasAlpha || opaqueRatio >= 0.96);
  const satMul = overrides.saturation ?? recipe.saturationMul;
  const briMul = (overrides.brightness ?? recipe.brightnessMul) * (isBg ? recipe.bgDarkenMul : 1);
  const tintRgb = overrides.tintRgb ?? recipe.tintRgb;
  const tintStr = overrides.tintStrength ?? (isTextSprite ? Math.min(0.22, recipe.tintStrength) : recipe.tintStrength);
  const grain = isTextSprite ? 0 : (overrides.grain ?? recipe.grainAmount);
  const minDim = Math.min(width, height);

  // Pixelation block size for retro-pixel or explicit pixelSize (keep small text legible!)
  const blockSize = isTextSprite
    ? (recipe.pixelBlockRatio > 0 ? 2 : 1)
    : overrides.pixelSize
      ? Math.max(1, Math.min(16, Math.round(overrides.pixelSize)))
      : recipe.pixelBlockRatio > 0
        ? Math.max(2, Math.min(10, Math.round(minDim * recipe.pixelBlockRatio)))
        : 1;

  // Snapshot original pixels if pixelating so block sampling reads uncorrupted source
  const sourceCopy = blockSize > 1 ? Buffer.from(rgba) : rgba;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const a = alphaMask[idx];
      if (a < 8) continue;

      const sx = blockSize > 1 ? Math.min(width - 1, Math.floor(x / blockSize) * blockSize + (blockSize >> 1)) : x;
      const sy = blockSize > 1 ? Math.min(height - 1, Math.floor(y / blockSize) * blockSize + (blockSize >> 1)) : y;
      const soff = (sy * width + sx) * 4;
      let r = sourceCopy[soff];
      let g = sourceCopy[soff + 1];
      let b = sourceCopy[soff + 2];

      // 1. Hue / Saturation / Brightness adjustment in HSL space
      let [h, s, l] = rgbToHsl(r, g, b);
      h = (h + recipe.hueShiftDeg / 360 + 1) % 1;
      s = Math.max(0, Math.min(1, s * satMul));
      l = Math.max(0, Math.min(1, l * briMul));
      [r, g, b] = hslToRgb(h, s, l);

      // 2. Contrast around mid-gray
      if (recipe.contrastMul !== 1) {
        r = clampByte((r - 128) * recipe.contrastMul + 128);
        g = clampByte((g - 128) * recipe.contrastMul + 128);
        b = clampByte((b - 128) * recipe.contrastMul + 128);
      }

      // 3. Palette tint harmonization
      if (tintStr > 0) {
        r = clampByte(r * (1 - tintStr) + tintRgb[0] * tintStr);
        g = clampByte(g * (1 - tintStr) + tintRgb[1] * tintStr);
        b = clampByte(b * (1 - tintStr) + tintRgb[2] * tintStr);
      }

      // 4. Posterization for flat doodle / comic / pixel punch
      if (recipe.posterizeLevels >= 3) {
        const step = 255 / (recipe.posterizeLevels - 1);
        r = clampByte(Math.round(r / step) * step);
        g = clampByte(Math.round(g / step) * step);
        b = clampByte(Math.round(b / step) * step);
      }

      // 5. Surface craft: halftone / scanlines / paper grain
      if (recipe.halftoneStrength > 0 && !isBg) {
        const cell = 6;
        const cx = (x % cell) - cell / 2;
        const cy = (y % cell) - cell / 2;
        if (cx * cx + cy * cy <= 2.4) {
          const mul = 1 - recipe.halftoneStrength * 0.25;
          r = clampByte(r * mul);
          g = clampByte(g * mul);
          b = clampByte(b * mul);
        }
      }
      if (recipe.scanlineStrength > 0 && (y % 4 === 0)) {
        const mul = 1 - recipe.scanlineStrength;
        r = clampByte(r * mul);
        g = clampByte(g * mul);
        b = clampByte(b * mul);
      }
      if (grain > 0) {
        const nVal = hashNoise2D(x, y) * grain;
        r = clampByte(r + nVal);
        g = clampByte(g + nVal);
        b = clampByte(b + nVal);
      }

      const off = idx * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a; // Exact original alpha preserved!
    }
  }

  // Apply crisp inward contour outline on non-background, non-text alpha UI/props/buttons
  if (!isBg && !isTextSprite && hasAlpha && opaqueRatio < 0.94) {
    const rawW = overrides.outlineWidth !== undefined
      ? overrides.outlineWidth
      : Math.round(minDim * recipe.outlineWidthRatio * 0.85);
    const maxW = isSpriteSheet ? Math.min(3, recipe.maxOutlinePx) : Math.min(6, recipe.maxOutlinePx);
    const strokeW = Math.max(recipe.minOutlinePx, Math.min(maxW, rawW));
    applyInwardOutlineToBuffer(
      rgba,
      alphaMask,
      width,
      height,
      overrides.outlineRgb ?? recipe.outlineRgb,
      strokeW,
      recipe.outlineAlpha * 0.9,
      recipe.wobbleAmp,
    );
  }
}

async function encodeImageToOriginalFormat(
  sharp: SharpFn,
  rgba: Buffer,
  width: number,
  height: number,
  ext: string,
): Promise<Buffer> {
  const pipeline = sharp(rgba, { raw: { width, height, channels: 4 } });
  if (ext === '.jpg' || ext === '.jpeg') {
    return pipeline.jpeg({ quality: 90 }).toBuffer();
  }
  if (ext === '.webp') {
    return pipeline.webp({ quality: 90 }).toBuffer();
  }
  return pipeline.png({ compressionLevel: 7 }).toBuffer();
}

async function writeAtomicFile(targetPath: string, data: Buffer): Promise<void> {
  const tmp = `${targetPath}.${randomUUID()}.tmp`;
  await writeFile(tmp, data);
  try {
    await rename(tmp, targetPath);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function replaceCocosGameAssets(options: {
  gameDir: string;
  templateDir?: string | null;
  runtimeRoot?: string;
  resolveAssetFile?: (assetId: string, versionId?: string) => Promise<{ filename: string }>;
  items: CocosReplaceItem[];
}): Promise<CocosReplaceResult> {
  if (!Array.isArray(options.items) || options.items.length < 1 || options.items.length > MAX_REPLACE_BATCH) {
    throw new Error(`items must contain 1–${MAX_REPLACE_BATCH} replacement entries`);
  }
  const sharp = loadSharp(options.runtimeRoot);
  const replaced: CocosReplaceResult['replaced'] = [];

  for (const item of options.items) {
    if (!item || typeof item !== 'object') throw new Error('Invalid replacement item');
    const { clean, ext, kind } = assertEditableNativeAssetPath(item.targetPath);
    const targetAbs = await safeGameFile(options.gameDir, clean, false);
    const targetStat = await lstat(targetAbs).catch(() => null);
    if (!targetStat || !targetStat.isFile()) {
      throw new Error(`Target Cocos asset does not exist in this game: ${clean}`);
    }

    if (kind === 'audio') {
      if (!item.assetId) {
        throw new Error(`Audio replacement for ${clean} requires assetId from the workspace Asset Library`);
      }
      if (!options.resolveAssetFile) {
        throw new Error('Asset Library resolver is unavailable for audio replacement');
      }
      const resolved = await options.resolveAssetFile(item.assetId, item.versionId);
      const srcExt = path.extname(resolved.filename).toLowerCase();
      if (srcExt === ext) {
        const tmp = `${targetAbs}.${randomUUID()}.tmp`;
        await copyFile(resolved.filename, tmp);
        await rename(tmp, targetAbs);
      } else {
        const { ffmpeg } = verificationBinaries();
        const tmpOut = `${targetAbs}.${randomUUID()}${ext}`;
        const args = ext === '.mp3'
          ? ['-y', '-i', resolved.filename, '-vn', '-codec:a', 'libmp3lame', '-q:a', '4', tmpOut]
          : ext === '.ogg'
            ? ['-y', '-i', resolved.filename, '-vn', '-codec:a', 'libvorbis', '-q:a', '4', tmpOut]
            : ['-y', '-i', resolved.filename, '-vn', tmpOut];
        const run = await execute(ffmpeg, args, options.gameDir, 30000);
        if (run.code !== 0) {
          await rm(tmpOut, { force: true }).catch(() => {});
          throw new Error(`Audio transcode to ${ext} failed: ${run.stderr.slice(-300)}`);
        }
        await rename(tmpOut, targetAbs);
      }
      const newStat = await lstat(targetAbs);
      replaced.push({
        targetPath: clean,
        kind: 'audio',
        format: ext.slice(1),
        bytes: newStat.size,
      });
      continue;
    }

    // Image replacement
    const hasSvg = typeof item.svg === 'string' && item.svg.trim().length > 0;
    const hasAsset = typeof item.assetId === 'string' && item.assetId.trim().length > 0;
    if (hasSvg === hasAsset) {
      throw new Error(`Image replacement for ${clean} must provide exactly one of "svg" or "assetId"`);
    }
    if (hasSvg && Buffer.byteLength(item.svg!, 'utf8') > MAX_SVG_BYTES) {
      throw new Error(`SVG payload for ${clean} exceeds ${MAX_SVG_BYTES} bytes`);
    }

    const pristineCandidate = options.templateDir ? path.join(options.templateDir, clean) : null;
    const usedPristineReference = Boolean(pristineCandidate && await exists(pristineCandidate));
    const referencePath = usedPristineReference ? pristineCandidate! : targetAbs;

    const origAnalysis = await analyzeImageFile(referencePath, sharp);
    if (origAnalysis.width <= 0 || origAnalysis.height <= 0) {
      throw new Error(`Could not determine target image dimensions for ${clean}`);
    }
    const { width, height } = origAnalysis;

    let sourceInput: Buffer | string;
    if (hasSvg) {
      sourceInput = Buffer.from(item.svg!, 'utf8');
    } else {
      if (!options.resolveAssetFile) {
        throw new Error('Asset Library resolver is unavailable for assetId image replacement');
      }
      const resolved = await options.resolveAssetFile(item.assetId!, item.versionId);
      sourceInput = resolved.filename;
    }

    const fitMode = item.fit ?? (hasSvg ? 'fill' : 'cover');
    const rendered = await sharp(sourceInput, hasSvg ? { density: 144 } : undefined)
      .resize(width, height, {
        fit: fitMode,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const outRgba = Buffer.from(rendered.data);
    const shouldPreserveMask = item.preserveAlphaMask ?? origAnalysis.isGrayscaleTintable;

    if (shouldPreserveMask && origAnalysis.hasAlpha) {
      const origRaw = await sharp(referencePath).ensureAlpha().raw().toBuffer();
      const alphaMask = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) {
        const origA = origRaw[i * 4 + 3];
        alphaMask[i] = origA;
        outRgba[i * 4 + 3] = origA;
      }
      if (item.outlineColor) {
        const outlineRgb = parseHexRgb(item.outlineColor, [43, 33, 24]);
        const outlineW = item.outlineWidth ?? Math.max(2, Math.min(7, Math.round(Math.min(width, height) * 0.03)));
        applyInwardOutlineToBuffer(outRgba, alphaMask, width, height, outlineRgb, outlineW, 0.95, 0);
      }
    } else if (item.outlineColor) {
      const alphaMask = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) alphaMask[i] = outRgba[i * 4 + 3];
      const outlineRgb = parseHexRgb(item.outlineColor, [43, 33, 24]);
      const outlineW = item.outlineWidth ?? Math.max(2, Math.min(7, Math.round(Math.min(width, height) * 0.03)));
      applyInwardOutlineToBuffer(outRgba, alphaMask, width, height, outlineRgb, outlineW, 0.95, 0);
    }

    const encoded = await encodeImageToOriginalFormat(sharp, outRgba, width, height, ext);
    await writeAtomicFile(targetAbs, encoded);

    replaced.push({
      targetPath: clean,
      kind: 'image',
      width,
      height,
      format: ext.slice(1),
      bytes: encoded.length,
      preservedAlphaMask: Boolean(shouldPreserveMask && origAnalysis.hasAlpha),
      usedPristineReference,
    });
  }

  return {
    replaced,
    totalReplaced: replaced.length,
  };
}

export async function stylizeCocosGameAssets(options: {
  gameDir: string;
  templateDir?: string | null;
  runtimeRoot?: string;
} & CocosStylizeOptions): Promise<CocosStylizeResult> {
  const sharp = loadSharp(options.runtimeRoot);
  const presetId: GameReskinPresetId = options.stylePreset && options.stylePreset in PRESET_RECIPES
    ? options.stylePreset
    : 'meme-doodle';
  const recipe = PRESET_RECIPES[presetId];

  const inspected = await inspectCocosGameAssets({
    gameDir: options.gameDir,
    templateDir: options.templateDir,
    runtimeRoot: options.runtimeRoot,
    generateContactSheet: false,
  });

  const excludeSet = new Set((options.excludePaths ?? []).map(p => cleanRelPath(p)));
  const targetSet = options.targetPaths?.length
    ? new Set(options.targetPaths.map(p => assertEditableNativeAssetPath(p).clean))
    : null;
  const allowedRoles = options.roles?.length
    ? new Set<CocosAssetRole>(options.roles)
    : new Set<CocosAssetRole>(['background', 'shape_mask', 'ui_button', 'logo_or_text', 'prop_or_sprite', 'sprite_sheet']);

  const customOutlineRgb = options.outlineColor ? parseHexRgb(options.outlineColor, recipe.outlineRgb) : undefined;
  const customTintRgb = options.tintHex ? parseHexRgb(options.tintHex, recipe.tintRgb) : undefined;

  const stylized: CocosStylizeResult['stylized'] = [];
  let skippedCount = 0;

  for (const entry of inspected.assets) {
    if (entry.kind !== 'image') continue;
    if (excludeSet.has(entry.path)) {
      skippedCount++;
      continue;
    }
    if (targetSet) {
      if (!targetSet.has(entry.path)) continue;
    } else if (!allowedRoles.has(entry.role)) {
      skippedCount++;
      continue;
    }

    const { clean, ext } = assertEditableNativeAssetPath(entry.path);
    const targetAbs = await safeGameFile(options.gameDir, clean, false);
    const pristineCandidate = options.templateDir ? path.join(options.templateDir, clean) : null;
    const sourcePath = pristineCandidate && await exists(pristineCandidate) ? pristineCandidate : targetAbs;

    const { data, info } = await sharp(sourcePath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const rgba = Buffer.from(data);
    const isBitmapText = isLikelyBitmapTextSprite(entry.semanticName, info.width, info.height, Boolean(entry.hasAlpha), entry.opaqueRatio ?? 1);
    if (entry.isGrayscaleTintable && !isBitmapText) {
      stylizeTintableSpriteRgba(
        rgba,
        info.width,
        info.height,
        recipe,
        Boolean(entry.isSpriteSheet),
        entry.opaqueRatio ?? 0.5,
        customOutlineRgb,
        options.outlineWidth,
        options.pixelSize,
        options.grain,
      );
    } else {
      stylizeFullColorSpriteRgba(
        rgba,
        info.width,
        info.height,
        entry.semanticName,
        entry.role,
        Boolean(entry.hasAlpha),
        entry.opaqueRatio ?? 1,
        Boolean(entry.isSpriteSheet),
        recipe,
        {
          outlineRgb: customOutlineRgb,
          outlineWidth: options.outlineWidth,
          tintRgb: customTintRgb,
          tintStrength: options.tintStrength,
          saturation: options.saturation,
          brightness: options.brightness,
          pixelSize: options.pixelSize,
          grain: options.grain,
        },
      );
    }

    const encoded = await encodeImageToOriginalFormat(sharp, rgba, info.width, info.height, ext);
    await writeAtomicFile(targetAbs, encoded);

    stylized.push({
      targetPath: clean,
      semanticName: entry.semanticName,
      role: entry.role,
      width: info.width,
      height: info.height,
      isGrayscaleTintable: Boolean(entry.isGrayscaleTintable),
      bytes: encoded.length,
    });
  }

  return {
    stylePreset: presetId,
    stylized,
    skippedCount,
    totalStylized: stylized.length,
  };
}
