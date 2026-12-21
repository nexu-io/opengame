import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { OPENTV_APP_PREFIX } from '../../packages/opentv-contracts/index.ts';

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

function safeResolve(rootDir: string, relPath: string): string | null {
  const cleaned = relPath.replace(/^\/+/, '');
  const full = path.resolve(rootDir, cleaned);
  if (full !== rootDir && !full.startsWith(rootDir + path.sep)) return null;
  return full;
}

/**
 * Serves the static OpenTV Studio SPA (`/opentv-app/*`) hosted alongside the unified `studio/` SPA.
 * Backend business routes (`/api/opentv/*`) live strictly in the independent `services/opentv-api` service.
 */
export function mountOpentvStaticApp<TEnv extends { Variables: Record<string, unknown> }>(
  app: Hono<TEnv>,
  options: {
    runtimeRoot: string;
    documentHeaders: Readonly<Record<string, string>>;
  },
): void {
  const distDir = path.join(options.runtimeRoot, 'packages', 'opentv-studio', 'web', 'dist');

  app.on(['GET', 'HEAD'], [OPENTV_APP_PREFIX, `${OPENTV_APP_PREFIX}/*`], async (c) => {
    if (!existsSync(distDir)) return c.notFound();
    const pathname = new URL(c.req.url).pathname;
    const rawSub = pathname.slice(OPENTV_APP_PREFIX.length);
    const subPath = rawSub && rawSub !== '/' ? rawSub : '/index.html';
    const candidate = safeResolve(distDir, subPath);
    const indexFile = path.join(distDir, 'index.html');

    let targetFile: string | null = null;
    if (candidate) {
      try {
        const info = await stat(candidate);
        if (info.isFile()) targetFile = candidate;
      } catch {
        // fail-open: SPA routes without a static file fall back to index.html
      }
    }
    if (!targetFile && !path.extname(subPath) && existsSync(indexFile)) {
      targetFile = indexFile;
    }
    if (!targetFile) return c.notFound();

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const isHtml = ext === '.html';
    const headers: Record<string, string> = {
      'content-type': contentType,
      'cache-control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
      ...(isHtml ? options.documentHeaders : {}),
    };
    if (c.req.method === 'HEAD') return new Response(null, { status: 200, headers });
    const bytes = await readFile(targetFile);
    return new Response(new Uint8Array(bytes), { status: 200, headers });
  });
}
