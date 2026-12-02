/**
 * CrazyGames packaging, compliance checks, and SDK v3 static verification.
 *
 * Consumes `/motion-api/games/:id/export` (via `gamePackage.ts`) to produce a clean
 * root-`index.html` ZIP archive with zero Studio URLs, zero absolute `/` paths, file count
 * <= 1,500, size enforcement (50 MB Basic Launch / initial-load warning, 250 MB hard cap),
 * and automatic detection of Basic Launch vs Full Launch (CrazyGames SDK v3).
 */
import { parse, type Literal, type Node } from 'acorn';
import {
  findUnresolvedStudioUrls,
  formatBytes,
  zipDeflate,
  type GamePackageCheck,
  type GamePackageResult,
  type LoadedGameDirectory,
  type LoadedGameHtml,
} from './gamePackage';

export const CRAZYGAMES_SDK_V3_URL = 'https://sdk.crazygames.com/crazygames-sdk-v3.js';
export const CRAZYGAMES_INITIAL_LIMIT_MB = 50;
export const CRAZYGAMES_TOTAL_LIMIT_MB = 250;
export const CRAZYGAMES_MAX_FILES = 1500;

export interface CrazyGamesSdkStatus {
  mode: 'basic' | 'full' | 'partial';
  hasSdkScript: boolean;
  hasSdkCalls: boolean;
  hasInit: boolean;
  hasGameplayStart: boolean;
  hasGameplayStop: boolean;
  hasRequestAd: boolean;
  hasAdStarted: boolean;
  hasAdFinished: boolean;
  hasAdError: boolean;
  hasMuteAudioHandling: boolean;
  hasAdblockFallback: boolean;
  missingHooks: string[];
}

const JS_FILE_RE = /\.(?:m?js|cjs)$/i;
const TEXT_SCAN_RE = /\.(?:html?|css|m?js|cjs|json|svg)$/i;
const LEADING_SLASH_JS_PATH_RE = /^\/(?:_shared-assets|assets|audio|images|textures|models|levels|scripts|styles|fonts)\/[^\s"'`]+/;
const STUDIO_API_PATH_RE = /^\/(?:motion-api|api)\//;

function parseJsAst(source: string): { program: Node; comments: Array<[number, number]> } | null {
  const comments: Array<[number, number]> = [];
  for (const sourceType of ['module', 'script'] as const) {
    comments.length = 0;
    try {
      const program = parse(source, {
        ecmaVersion: 'latest',
        sourceType,
        onComment: (_isBlock, _text, start, end) => {
          comments.push([start, end]);
        },
      });
      return { program, comments };
    } catch {
      // Try next parse mode.
    }
  }
  return null;
}

function stripJsComments(source: string): string {
  const parsed = parseJsAst(source);
  if (!parsed) {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ');
  }
  if (!parsed.comments.length) return source;
  const sorted = [...parsed.comments].sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start > cursor) out += source.slice(cursor, start);
    out += ' ';
    cursor = Math.max(cursor, end);
  }
  if (cursor < source.length) out += source.slice(cursor);
  return out;
}

function extractJsStringLiterals(source: string): string[] {
  const parsed = parseJsAst(source);
  if (!parsed) return [];
  const values: string[] = [];
  const pending: Node[] = [parsed.program];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'Literal' && typeof (node as Literal).value === 'string') {
      values.push((node as Literal).value as string);
    }
    for (const value of Object.values(node)) {
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) {
        if (child && typeof child === 'object' && typeof child.type === 'string') {
          pending.push(child as Node);
        }
      }
    }
  }
  return values;
}

async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== 'function') return null;
  try {
    const stream = new DecompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const writePromise = writer.write(copy).then(() => writer.close()).catch(() => {});
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writePromise;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

interface VfsManifest {
  packs: Array<[name: string, bytes: number, compressed: number, tier: number]>;
  dirs: string[];
  entries: Array<[dirIdx: number, fileName: string, packIdx: number, offset: number, length: number, mimeIdx: number]>;
}

async function readVfsPackedTexts(files: ReadonlyMap<string, Uint8Array>): Promise<Array<{ name: string; text: string }>> {
  const vfsBytes = files.get('_om_packs/vfs.js');
  if (!vfsBytes) return [];
  const decoder = new TextDecoder('utf-8');
  const vfsSource = decoder.decode(vfsBytes);
  const manifestMatch = /\bvar V=(\{[\s\S]*?\});\s*\n?\s*var P=V\.packs\b/.exec(vfsSource);
  if (!manifestMatch) return [];
  let manifest: VfsManifest;
  try {
    manifest = JSON.parse(manifestMatch[1]) as VfsManifest;
  } catch {
    return [];
  }
  if (!Array.isArray(manifest?.packs) || !Array.isArray(manifest?.dirs) || !Array.isArray(manifest?.entries)) return [];

  const textEntries: Array<{ name: string; packIdx: number; offset: number; length: number }> = [];
  const neededPacks = new Set<number>();
  for (const entry of manifest.entries) {
    const [dirIdx, fileName, packIdx, offset, length] = entry;
    if (typeof fileName !== 'string' || typeof packIdx !== 'number') continue;
    const dir = manifest.dirs[dirIdx] ?? '';
    const relPath = dir ? `${dir}/${fileName}` : fileName;
    if (!TEXT_SCAN_RE.test(relPath)) continue;
    textEntries.push({ name: relPath, packIdx, offset, length });
    neededPacks.add(packIdx);
  }
  if (!textEntries.length) return [];

  const decodedPacks = new Map<number, Uint8Array>();
  for (const packIdx of neededPacks) {
    const packMeta = manifest.packs[packIdx];
    if (!packMeta) continue;
    const [packName, , compressed] = packMeta;
    const rawPack = files.get(`_om_packs/${packName}`);
    if (!rawPack) continue;
    if (compressed) {
      const inflated = await gunzipBytes(rawPack);
      if (inflated) decodedPacks.set(packIdx, inflated);
    } else {
      decodedPacks.set(packIdx, rawPack);
    }
  }

  const out: Array<{ name: string; text: string }> = [];
  for (const item of textEntries) {
    const pack = decodedPacks.get(item.packIdx);
    if (!pack || item.offset < 0 || item.length < 0 || item.offset + item.length > pack.byteLength) continue;
    out.push({ name: item.name, text: decoder.decode(pack.subarray(item.offset, item.offset + item.length)) });
  }
  return out;
}

/**
 * Inspects HTML and JS sources (including inline `<script>` blocks) for CrazyGames SDK v3 integration.
 * Returns `basic` when no CrazyGames SDK usage exists, `full` when required lifecycle/ad/mute/AdBlock
 * callbacks are present, and `partial` with `missingHooks` when SDK integration is incomplete.
 */
export function inspectCrazyGamesSdk(
  entries: Iterable<{ name: string; data: Uint8Array | string }>,
): CrazyGamesSdkStatus {
  const decoder = new TextDecoder('utf-8');
  const scriptSrcs: string[] = [];
  const codeChunks: string[] = [];

  for (const entry of entries) {
    const text = typeof entry.data === 'string' ? entry.data : decoder.decode(entry.data);
    if (/\.html?$/i.test(entry.name)) {
      const noHtmlComments = text.replace(/<!--[\s\S]*?-->/g, ' ');
      for (const match of noHtmlComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        const attrs = match[1] ?? '';
        const body = match[2] ?? '';
        const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
        if (srcMatch) scriptSrcs.push(srcMatch[1]);
        const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
        const scriptType = typeMatch?.[1]?.toLowerCase();
        if (!srcMatch && (!scriptType || /^(?:module|(?:text|application)\/javascript)$/.test(scriptType))) {
          codeChunks.push(stripJsComments(body));
        }
      }
      continue;
    }
    if (JS_FILE_RE.test(entry.name)) {
      codeChunks.push(stripJsComments(text));
    }
  }

  const srcCorpus = scriptSrcs.join('\n');
  const jsCorpus = codeChunks.join('\n');
  const hasSdkScript = /crazygames-sdk-v3\.js/i.test(srcCorpus) || /crazygames-sdk-v3\.js/i.test(jsCorpus);
  const hasSdkCalls = /\bCrazyGames\s*\??\.\s*SDK\b/.test(jsCorpus);

  if (!hasSdkScript && !hasSdkCalls) {
    return {
      mode: 'basic',
      hasSdkScript: false,
      hasSdkCalls: false,
      hasInit: false,
      hasGameplayStart: false,
      hasGameplayStop: false,
      hasRequestAd: false,
      hasAdStarted: false,
      hasAdFinished: false,
      hasAdError: false,
      hasMuteAudioHandling: false,
      hasAdblockFallback: false,
      missingHooks: [],
    };
  }

  const hasInit = /\.\s*init\s*\(/.test(jsCorpus);
  const hasGameplayStart = /\bgameplayStart\s*\(/.test(jsCorpus);
  const hasGameplayStop = /\bgameplayStop\s*\(/.test(jsCorpus);
  const hasRequestAd = /\brequestAd\s*\(/.test(jsCorpus);
  const hasAdStarted = /\badStarted\b/.test(jsCorpus);
  const hasAdFinished = /\badFinished\b/.test(jsCorpus);
  const hasAdError = /\badError\b/.test(jsCorpus);
  const hasMuteAudioHandling = /\bmuteAudio\b|\baddSettingsChangeListener\b/.test(jsCorpus);
  const hasAdblockFallback = /\badError\b|\bhasAdblock\b|\benvironment\b/.test(jsCorpus);

  const missingHooks: string[] = [];
  if (!hasSdkScript) missingHooks.push('crazygames-sdk-v3.js');
  if (!hasInit) missingHooks.push('init()');
  if (!hasGameplayStart) missingHooks.push('gameplayStart()');
  if (!hasGameplayStop) missingHooks.push('gameplayStop()');
  if (!hasRequestAd) missingHooks.push('requestAd()');
  if (hasRequestAd && !hasAdStarted) missingHooks.push('adStarted');
  if (hasRequestAd && !hasAdFinished) missingHooks.push('adFinished');
  if (!hasMuteAudioHandling) missingHooks.push('settings.muteAudio');
  if (!hasAdblockFallback) missingHooks.push('adError / AdBlock fallback');

  return {
    mode: missingHooks.length === 0 ? 'full' : 'partial',
    hasSdkScript,
    hasSdkCalls,
    hasInit,
    hasGameplayStart,
    hasGameplayStop,
    hasRequestAd,
    hasAdStarted,
    hasAdFinished,
    hasAdError,
    hasMuteAudioHandling,
    hasAdblockFallback,
    missingHooks,
  };
}

/** Finds non-Studio leading-slash root paths (`/assets/...`) that break under CrazyGames sub-path hosting. */
export function findCrazyGamesLeadingSlashPaths(
  html: string,
  jsEntries: Iterable<{ name: string; text: string }> = [],
): string[] {
  const found = new Set<string>();
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const match of cleanHtml.matchAll(/\b(?:src|href|poster)\s*=\s*["']([^"']+)["']/gi)) {
    const value = match[1].trim();
    if (!value.startsWith('/') || value.startsWith('//') || STUDIO_API_PATH_RE.test(value)) continue;
    found.add(value);
  }
  for (const entry of jsEntries) {
    if (!JS_FILE_RE.test(entry.name)) continue;
    for (const literal of extractJsStringLiterals(entry.text)) {
      if (LEADING_SLASH_JS_PATH_RE.test(literal) && !STUDIO_API_PATH_RE.test(literal)) {
        found.add(literal);
      }
    }
  }
  return [...found];
}

function findCrazyGamesExternalHosts(html: string): string[] {
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const hosts = new Set<string>();
  for (const match of cleanHtml.matchAll(/\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
    const url = match[1].trim();
    if (url === CRAZYGAMES_SDK_V3_URL) continue;
    try {
      const parsed = new URL(url);
      if (parsed.hostname === 'sdk.crazygames.com') continue;
      hosts.add(parsed.host);
    } catch {
      hosts.add(url);
    }
  }
  return [...hosts].sort();
}

export interface CrazyGamesCheckInput {
  bytes: number;
  fileCount: number;
  html: string;
  missingFiles: string[];
  entries: Array<{ name: string; data: Uint8Array | string }>;
  packedTexts?: Array<{ name: string; text: string }>;
}

/** Produces CrazyGames structural, size, file count, path, and SDK v3 compliance checks. */
export function evaluateCrazyGamesChecks(input: CrazyGamesCheckInput): {
  checks: GamePackageCheck[];
  limitBytes: number;
  sdk: CrazyGamesSdkStatus;
} {
  const decoder = new TextDecoder('utf-8');
  const packedEntries = (input.packedTexts ?? []).map(item => ({ name: item.name, data: item.text }));
  const sdk = inspectCrazyGamesSdk([...input.entries, ...packedEntries]);
  const initialLimitBytes = CRAZYGAMES_INITIAL_LIMIT_MB * 1024 * 1024;
  const totalLimitBytes = CRAZYGAMES_TOTAL_LIMIT_MB * 1024 * 1024;
  const modeLimitMb = sdk.mode === 'basic' ? CRAZYGAMES_INITIAL_LIMIT_MB : CRAZYGAMES_TOTAL_LIMIT_MB;

  const checks: GamePackageCheck[] = [];

  if (input.bytes > totalLimitBytes) {
    checks.push({
      label: 'Package size',
      value: '{size} of {limit} MB',
      vars: { size: formatBytes(input.bytes), limit: CRAZYGAMES_TOTAL_LIMIT_MB },
      fix: 'Compress or remove large images, audio, or assets so the package stays under {limit} MB.',
      fixVars: { limit: CRAZYGAMES_TOTAL_LIMIT_MB },
      tone: 'fail',
    });
  } else if (input.bytes > initialLimitBytes) {
    checks.push({
      label: 'Package size',
      value: sdk.mode === 'basic'
        ? '{size} exceeds Basic Launch 50 MB cap (Full Launch with SDK v3 allows 250 MB total, 50 MB initial)'
        : '{size} exceeds 50 MB initial download target (250 MB total cap with SDK v3)',
      vars: { size: formatBytes(input.bytes) },
      tone: 'warn',
      notice: true,
    });
  } else {
    checks.push({
      label: 'Package size',
      value: '{size} of {limit} MB',
      vars: { size: formatBytes(input.bytes), limit: modeLimitMb },
      tone: 'ok',
    });
  }

  checks.push({
    label: 'Entry',
    value: 'index.html at the root of the zip',
    tone: 'ok',
  });

  checks.push(input.fileCount > CRAZYGAMES_MAX_FILES
    ? {
      label: 'File count',
      value: '{count} of {limit} files',
      vars: { count: input.fileCount, limit: CRAZYGAMES_MAX_FILES },
      fix: 'Reduce file count to {limit} or fewer before uploading to CrazyGames.',
      fixVars: { limit: CRAZYGAMES_MAX_FILES },
      tone: 'fail',
    }
    : {
      label: 'File count',
      value: '{count} of {limit} files',
      vars: { count: input.fileCount, limit: CRAZYGAMES_MAX_FILES },
      tone: 'ok',
    });

  const textJsEntries: Array<{ name: string; text: string }> = [
    ...input.entries
      .filter(entry => JS_FILE_RE.test(entry.name))
      .map(entry => ({
        name: entry.name,
        text: typeof entry.data === 'string' ? entry.data : decoder.decode(entry.data),
      })),
    ...(input.packedTexts ?? []).filter(item => JS_FILE_RE.test(item.name)),
  ];

  const leadingSlashPaths = findCrazyGamesLeadingSlashPaths(input.html, textJsEntries);
  checks.push(leadingSlashPaths.length
    ? {
      label: 'Relative paths',
      value: 'Found root-relative path(s): {paths}',
      vars: { paths: leadingSlashPaths.slice(0, 3).join(', ') },
      fix: 'Change leading-slash paths such as /assets/... to relative ./assets/... paths so CrazyGames sub-path hosting can load them.',
      tone: 'fail',
    }
    : {
      label: 'Relative paths',
      value: 'All asset and script paths are relative',
      tone: 'ok',
    });

  const unresolvedUrls = findUnresolvedStudioUrls(input.entries);
  const allMissing = [...new Set([...input.missingFiles, ...unresolvedUrls])];
  checks.push(allMissing.length
    ? {
      label: 'Local files',
      value: '{count} file(s) could not be read: {files}',
      vars: { count: allMissing.length, files: allMissing.slice(0, 3).join(', ') },
      fix: 'Restore the missing file(s) or fix broken relative paths in index.html, then rebuild.',
      tone: 'fail',
    }
    : {
      label: 'Local files',
      value: 'Inlined {count} file(s) into the package',
      vars: { count: input.fileCount },
      tone: 'ok',
    });

  const external = findCrazyGamesExternalHosts(input.html);
  checks.push(external.length
    ? {
      label: 'External resources',
      value: 'Still loads from {hosts}',
      vars: { hosts: external.join(', ') },
      tone: 'warn',
      notice: true,
    }
    : {
      label: 'External resources',
      value: sdk.hasSdkScript ? 'None besides CrazyGames SDK v3' : 'None',
      tone: 'ok',
    });

  if (sdk.mode === 'basic') {
    checks.push({
      label: 'CrazyGames SDK v3',
      value: 'Ready for Basic Launch (no-SDK test); ask Agent to integrate SDK v3 for Full Launch ads',
      tone: 'ok',
      notice: true,
    });
  } else if (sdk.mode === 'full') {
    checks.push({
      label: 'CrazyGames SDK v3',
      value: 'Full Launch SDK v3 integrated (init, gameplay, ads, muteAudio, AdBlock fallback)',
      tone: 'ok',
      notice: true,
    });
  } else {
    checks.push({
      label: 'CrazyGames SDK v3',
      value: 'Partial SDK v3 detected; missing {hooks}',
      vars: { hooks: sdk.missingHooks.join(', ') },
      tone: 'warn',
      notice: true,
    });
  }

  return {
    checks,
    limitBytes: modeLimitMb * 1024 * 1024,
    sdk,
  };
}

function isLoadedDirectory(loaded: LoadedGameDirectory | LoadedGameHtml): loaded is LoadedGameDirectory {
  return 'files' in loaded;
}

/** Builds `<slug>-crazygames.zip` and runs CrazyGames package & SDK v3 verification. */
export async function buildCrazyGamesPackageFromLoaded(
  slug: string,
  loaded: LoadedGameDirectory | LoadedGameHtml,
): Promise<GamePackageResult> {
  const entries: Array<{ name: string; data: Uint8Array | string }> = [{ name: 'index.html', data: loaded.html }];
  let packedTexts: Array<{ name: string; text: string }> = [];

  if (isLoadedDirectory(loaded)) {
    for (const [rel, bytes] of loaded.files) {
      if (rel === 'index.html') continue;
      entries.push({ name: rel, data: bytes });
    }
    if (loaded.files.has('_om_packs/vfs.js')) {
      packedTexts = await readVfsPackedTexts(loaded.files);
    }
  }

  const data = await zipDeflate(entries);
  const { checks, limitBytes } = evaluateCrazyGamesChecks({
    bytes: data.length,
    fileCount: entries.length,
    html: loaded.html,
    missingFiles: loaded.missing,
    entries,
    packedTexts,
  });

  return {
    fileName: `${slug}-crazygames.zip`,
    bytes: data.length,
    limitBytes,
    checks,
    blob: new Blob([data], { type: 'application/zip' }),
  };
}
