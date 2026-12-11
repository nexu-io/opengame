import { Hono, type Context } from 'hono';
import type { PublicAssetShareMetadata } from '../../shared/asset-share.ts';
import { encodedFilename, NO_STORE_HEADERS, plainFilename } from '../../shared/http-header.ts';
import { isCloudError } from '../contracts/errors.ts';
import {
  WindowedRateLimiter,
  resolveTrustedClientIp,
  type WindowedRateLimitPolicy,
} from '../infra/request-rate-limit.ts';
import type { AssetShareService } from '../services/asset-share-service.ts';

export interface PublicAssetShareRoutesDeps {
  readonly shareService: AssetShareService;
  readonly appOrigin: string;
  readonly rateLimiter?: WindowedRateLimiter;
  readonly trustProxyHops?: number;
  readonly rateLimitPolicy?: WindowedRateLimitPolicy;
}

const DEFAULT_PUBLIC_ASSET_RATE_LIMIT: WindowedRateLimitPolicy = {
  perKeyLimit: 240,
  globalLimit: 2400,
  windowMs: 60_000,
};

const PUBLIC_ASSET_BASE_HEADERS = {
  ...NO_STORE_HEADERS,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Origin-Agent-Cluster': '?1',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function parseQualityHeader(header: string): Array<{ value: string; q: number; index: number }> {
  return header
    .split(',')
    .map((entry, index) => {
      const [rawValue, ...params] = entry.split(';').map((part) => part.trim()).filter(Boolean);
      const value = (rawValue ?? '').toLowerCase();
      let q = 1;
      for (const param of params) {
        const match = /^q\s*=\s*([0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/i.exec(param);
        if (match) {
          const parsed = Number(match[1]);
          if (Number.isFinite(parsed)) q = Math.max(0, Math.min(1, parsed));
          break;
        }
      }
      return { value, q, index };
    })
    .filter((item) => item.value.length > 0)
    .sort((a, b) => (b.q - a.q) || (a.index - b.index));
}

function wantsHtmlResponse(accept: string | undefined, secFetchDest: string | undefined): boolean {
  if (secFetchDest === 'document') return true;
  if (!accept || !accept.trim()) return true;
  const ranges = parseQualityHeader(accept);
  if (!ranges.length) return true;
  const bestFor = (target: 'text/html' | 'application/xhtml+xml' | 'application/json') => {
    const [targetType] = target.split('/');
    let matched: { q: number; specificity: number; index: number } | undefined;
    for (const range of ranges) {
      let specificity = -1;
      if (range.value === target) specificity = 2;
      else if (range.value === `${targetType}/*`) specificity = 1;
      else if (range.value === '*/*') specificity = 0;
      if (specificity < 0) continue;
      if (
        !matched
        || specificity > matched.specificity
        || (specificity === matched.specificity && (range.q > matched.q || (range.q === matched.q && range.index < matched.index)))
      ) {
        matched = { q: range.q, specificity, index: range.index };
      }
    }
    return matched?.q ?? 0;
  };
  const explicitXhtmlQ = ranges.find((range) => range.value === 'application/xhtml+xml')?.q ?? 0;
  const htmlQ = Math.max(bestFor('text/html'), explicitXhtmlQ);
  const jsonQ = bestFor('application/json');
  if (htmlQ <= 0 && jsonQ <= 0) return false;
  return htmlQ >= jsonQ;
}

function prefersChinese(acceptLanguage: string | undefined): boolean {
  if (!acceptLanguage || !acceptLanguage.trim()) return false;
  for (const item of parseQualityHeader(acceptLanguage)) {
    if (item.q <= 0) continue;
    const primary = item.value.split('-')[0];
    if (primary === 'zh') return true;
    if (primary === 'en') return false;
  }
  return false;
}

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (Number(value.toFixed(2)) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Number(value.toFixed(2))} ${units[unit]}`;
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function buildUnavailableAssetHtml(acceptLanguage: string | undefined): string {
  const isZh = prefersChinese(acceptLanguage);
  const lang = isZh ? 'zh-CN' : 'en';
  const title = isZh ? '分享链接不可用' : 'Share Link Unavailable';
  const heading = isZh ? '分享链接不可用' : 'This share link is unavailable';
  const description = isZh
    ? '该素材的公开分享已被停用、轮换或素材已移除。如需继续查看，请联系分享者获取新的链接。'
    : 'This shared asset link has been disabled, rotated, or removed. Ask the creator for an updated link.';
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${title}</title>
  <style>
    :root { color-scheme: dark light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background: #0d0f14;
      color: #f4f6fb;
    }
    @media (prefers-color-scheme: light) {
      body { background: #f5f6f8; color: #14171f; }
      .card { background: #ffffff; border-color: rgba(20, 23, 31, 0.1); box-shadow: 0 12px 36px rgba(20, 23, 31, 0.08); }
      .desc { color: #525b6c; }
      .badge { background: rgba(20, 23, 31, 0.06); color: #525b6c; }
    }
    .card {
      width: min(440px, 100%);
      padding: 32px 28px;
      border-radius: 18px;
      background: #161922;
      border: 1px solid rgba(255, 255, 255, 0.08);
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
      text-align: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 48px;
      height: 48px;
      border-radius: 14px;
      margin-bottom: 18px;
      background: rgba(255, 255, 255, 0.07);
      color: #9aa4b8;
      font-size: 22px;
      font-weight: 600;
    }
    h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.35; font-weight: 600; }
    .desc { margin: 0; font-size: 14px; line-height: 1.65; color: #a3adbf; }
  </style>
</head>
<body>
  <main class="card" role="main">
    <div class="badge" aria-hidden="true">!</div>
    <h1>${heading}</h1>
    <p class="desc">${description}</p>
  </main>
</body>
</html>`;
}

function buildAssetViewerHtml(meta: PublicAssetShareMetadata, acceptLanguage: string | undefined): string {
  const isZh = prefersChinese(acceptLanguage);
  const lang = isZh ? 'zh-CN' : 'en';
  const safeTitle = escapeHtml(meta.title);
  const safeMediaUrl = escapeHtml(meta.mediaUrl);
  const safeDownloadUrl = escapeHtml(meta.downloadUrl);
  const safeFilename = escapeHtml(meta.filename);
  const readOnlyBadge = isZh ? '只读分享' : 'Read-only share';
  const downloadLabel = isZh ? '下载文件' : 'Download';
  const modalityLabel =
    meta.modality === 'video'
      ? (isZh ? '视频' : 'Video')
      : meta.modality === 'audio'
        ? (isZh ? '音频' : 'Audio')
        : (isZh ? '图片' : 'Image');

  const specs: string[] = [modalityLabel];
  if (meta.width && meta.height) specs.push(`${meta.width} × ${meta.height}`);
  if (meta.duration !== undefined && meta.duration > 0) specs.push(formatDuration(meta.duration));
  specs.push(formatBytes(meta.bytes));
  const safeSpecs = specs.map((item) => `<span>${escapeHtml(item)}</span>`).join('<span class="dot" aria-hidden="true">·</span>');

  const mediaMarkup =
    meta.modality === 'video'
      ? `<video class="media-video" src="${safeMediaUrl}" controls playsinline preload="metadata"></video>`
      : meta.modality === 'audio'
        ? `<div class="audio-card"><div class="audio-title">${safeTitle}</div><audio class="media-audio" src="${safeMediaUrl}" controls preload="metadata"></audio></div>`
        : `<img class="media-image" src="${safeMediaUrl}" alt="${safeTitle}" />`;

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: dark light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background: #0d0f14;
      color: #f4f6fb;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 20px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      background: #12151d;
    }
    .title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      line-height: 1.35;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pill {
      flex: none;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      color: #b7c0d0;
      font-size: 12px;
      font-weight: 500;
    }
    .download-btn {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 32px;
      padding: 0 14px;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.1);
      color: #f4f6fb;
      font-size: 13px;
      font-weight: 500;
      text-decoration: none;
      white-space: nowrap;
    }
    .download-btn:hover { background: rgba(255, 255, 255, 0.16); }
    .stage {
      flex: 1;
      display: grid;
      place-items: center;
      padding: 24px 20px;
      min-height: 0;
    }
    .media-video, .media-image {
      display: block;
      max-width: min(1280px, 100%);
      max-height: calc(100vh - 160px);
      width: auto;
      height: auto;
      border-radius: 12px;
      background: #000000;
      box-shadow: 0 20px 56px rgba(0, 0, 0, 0.45);
    }
    .media-image {
      background: repeating-conic-gradient(rgba(255, 255, 255, 0.06) 0% 25%, transparent 0% 50%) 50% / 20px 20px;
    }
    .audio-card {
      width: min(560px, 100%);
      padding: 28px 24px;
      border-radius: 16px;
      background: #161922;
      display: grid;
      gap: 18px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
    }
    .audio-title {
      font-size: 16px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .media-audio { width: 100%; }
    .footer {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 12px 20px 18px;
      font-size: 12px;
      color: #9aa4b8;
    }
    .dot { opacity: 0.55; }
    @media (prefers-color-scheme: light) {
      body { background: #f5f6f8; color: #14171f; }
      .topbar { background: #ffffff; border-bottom-color: rgba(20, 23, 31, 0.08); }
      .pill { background: rgba(20, 23, 31, 0.06); color: #525b6c; }
      .download-btn { background: rgba(20, 23, 31, 0.08); color: #14171f; }
      .download-btn:hover { background: rgba(20, 23, 31, 0.14); }
      .audio-card { background: #ffffff; box-shadow: 0 12px 36px rgba(20, 23, 31, 0.08); }
      .media-image {
        background: repeating-conic-gradient(rgba(20, 23, 31, 0.06) 0% 25%, transparent 0% 50%) 50% / 20px 20px;
      }
      .footer { color: #525b6c; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="title-group">
      <h1 class="title">${safeTitle}</h1>
      <span class="pill">${readOnlyBadge}</span>
    </div>
    <a class="download-btn" href="${safeDownloadUrl}" download="${safeFilename}">${downloadLabel}</a>
  </header>
  <main class="stage" role="main">${mediaMarkup}</main>
  <footer class="footer">${safeSpecs}</footer>
</body>
</html>`;
}

function publicMediaHeaders(
  mimeType: string,
  filename: string,
  download: boolean,
  extra: Record<string, string>,
): Record<string, string> {
  const baseMime = mimeType.split(';', 1)[0]!.trim().toLowerCase();
  const inline = !download && /^(image|video|audio)\//.test(baseMime);
  const isSvgOrXml =
    baseMime === 'image/svg+xml' ||
    baseMime.endsWith('+xml') ||
    baseMime.includes('svg');
  const safeName = [...filename.replace(/["\\\r\n]/g, '_')].slice(0, 180).join('').toWellFormed() || 'asset';
  const mediaCsp = !inline
    ? "sandbox; default-src 'none'"
    : isSvgOrXml
      ? "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      : null;
  return {
    ...PUBLIC_ASSET_BASE_HEADERS,
    'Content-Type': mimeType,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${plainFilename(safeName)}"; filename*=UTF-8''${encodedFilename(safeName)}`,
    'Accept-Ranges': 'bytes',
    // Keep standalone SVGs, XML documents, and forced downloads sandboxed with zero outbound fetches.
    ...(mediaCsp ? { 'Content-Security-Policy': mediaCsp } : {}),
    ...extra,
  };
}

function toReadableStream(body: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

function unavailableResponse(
  appOrigin: string,
  accept: string | undefined,
  secFetchDest: string | undefined,
  acceptLanguage: string | undefined,
): Response {
  if (wantsHtmlResponse(accept, secFetchDest)) {
    return new Response(buildUnavailableAssetHtml(acceptLanguage), {
      status: 404,
      headers: {
        ...PUBLIC_ASSET_BASE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self' ${appOrigin}`,
        Vary: 'Accept, Accept-Language',
      },
    });
  }
  return new Response(JSON.stringify({ code: 'NOT_FOUND', error: 'Shared asset was not found.' }), {
    status: 404,
    headers: {
      ...PUBLIC_ASSET_BASE_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

/**
 * Mounted BEFORE session resolution on `/share/asset`.
 * Never reads or sets session cookies, never grants workspace/project permissions,
 * and always emits `no-store` browser + Cloudflare edge headers so revocation and
 * rotation take effect immediately.
 */
export function createPublicAssetShareRoutes(deps: PublicAssetShareRoutesDeps): Hono {
  const router = new Hono();
  const { shareService, appOrigin } = deps;
  const shareRateLimiter = deps.rateLimiter ?? new WindowedRateLimiter();
  const trustProxyHops = deps.trustProxyHops ?? 0;
  const rateLimitPolicy = deps.rateLimitPolicy ?? DEFAULT_PUBLIC_ASSET_RATE_LIMIT;

  router.use('*', async (c, next) => {
    const clientIp = resolveTrustedClientIp(c.req.raw.headers, {
      trustProxyHops,
      fallback: 'unknown',
    });
    const allowed = await shareRateLimiter.allow('public-asset-share', clientIp, rateLimitPolicy);
    if (!allowed) {
      const retryAfterSec = String(Math.max(1, Math.ceil((rateLimitPolicy.windowMs ?? 60_000) / 1000)));
      return c.json(
        { code: 'RATE_LIMITED', error: 'Too many requests. Try again shortly.' },
        429,
        {
          ...PUBLIC_ASSET_BASE_HEADERS,
          'Retry-After': retryAfterSec,
        },
      );
    }
    return next();
  });

  router.onError((error, c) => {
    if (isCloudError(error)) {
      if (error.status === 404) {
        return c.json({ code: 'NOT_FOUND', error: 'Shared asset was not found.' }, 404, PUBLIC_ASSET_BASE_HEADERS);
      }
      if (error.status === 416) {
        const extraHeaders: Record<string, string> = {};
        if (typeof error.details?.contentRange === 'string') {
          extraHeaders['Content-Range'] = error.details.contentRange;
        }
        return c.json(
          { code: 'INVALID_ARGUMENT', error: 'Requested byte range is not satisfiable.' },
          416,
          {
            ...PUBLIC_ASSET_BASE_HEADERS,
            ...extraHeaders,
          },
        );
      }
      if (error.status === 503) {
        return c.json(
          { code: 'SERVICE_UNAVAILABLE', error: 'Shared asset is temporarily unavailable.' },
          503,
          PUBLIC_ASSET_BASE_HEADERS,
        );
      }
    }
    return c.json(
      { code: 'INTERNAL_ERROR', error: 'Unable to load shared asset.' },
      500,
      PUBLIC_ASSET_BASE_HEADERS,
    );
  });

  // GET & HEAD /:slug/meta — sanitized public metadata for the pinned version only
  router.get('/:slug/meta', async (c) => {
    const resolved = await shareService.resolveActiveShare(c.req.param('slug'));
    if (!resolved) {
      return c.json({ code: 'NOT_FOUND', error: 'Shared asset was not found.' }, 404, PUBLIC_ASSET_BASE_HEADERS);
    }
    return c.json(resolved.publicMeta, 200, PUBLIC_ASSET_BASE_HEADERS);
  });

  // GET & HEAD /:slug/media — byte-stream pinned version media with Range + anti-cache + SVG sandbox CSP
  router.get('/:slug/media', async (c) => {
    const slug = c.req.param('slug');
    const download =
      c.req.query('download') !== undefined &&
      c.req.query('download') !== '0' &&
      c.req.query('download') !== 'false';

    if (c.req.method === 'HEAD') {
      const { metadata, publicMeta } = await shareService.headPublicShareMedia(slug);
      return new Response(null, {
        status: 200,
        headers: publicMediaHeaders(metadata.mimeType, publicMeta.filename, download, {
          'Content-Length': String(metadata.sizeBytes),
        }),
      });
    }

    const { opened, publicMeta } = await shareService.openPublicShareMedia(slug, {
      range: c.req.header('Range'),
    });
    return new Response(toReadableStream(opened.body), {
      status: opened.status,
      headers: publicMediaHeaders(opened.metadata.mimeType, publicMeta.filename, download, {
        'Content-Length': String(opened.contentLength),
        ...(opened.contentRange ? { 'Content-Range': opened.contentRange } : {}),
      }),
    });
  });

  // GET & HEAD /:slug (and trailing slash) — zero-JS sandboxed read-only HTML viewer
  const handleViewer = async (c: Context) => {
    const slug = c.req.param('slug') ?? '';
    const resolved = await shareService.resolveActiveShare(slug);
    if (!resolved) {
      return unavailableResponse(
        appOrigin,
        c.req.header('accept'),
        c.req.header('sec-fetch-dest'),
        c.req.header('accept-language'),
      );
    }
    const { publicMeta } = resolved;
    const csp = [
      'sandbox allow-downloads',
      "default-src 'none'",
      "script-src 'none'",
      "object-src 'none'",
      "style-src 'unsafe-inline'",
      `img-src ${publicMeta.mediaUrl}`,
      `media-src ${publicMeta.mediaUrl}`,
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors 'self' ${appOrigin}`,
    ].join('; ');

    return new Response(buildAssetViewerHtml(publicMeta, c.req.header('accept-language')), {
      status: 200,
      headers: {
        ...PUBLIC_ASSET_BASE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': csp,
        Vary: 'Accept-Language',
      },
    });
  };
  router.get('/:slug', handleViewer);
  router.get('/:slug/', handleViewer);

  router.all('*', (c) =>
    c.json({ code: 'NOT_FOUND', error: 'Shared asset was not found.' }, 404, PUBLIC_ASSET_BASE_HEADERS),
  );

  return router;
}
