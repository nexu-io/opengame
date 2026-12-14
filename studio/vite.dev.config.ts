import { defineConfig, mergeConfig, type Plugin, type ProxyOptions } from 'vite';
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http';
import studioConfig from './vite.config';
import { isReservedBackendPath } from '../shared/spa-routes.ts';
import { RuntimeEnv, runtimeEnv } from '../shared/runtime-env.ts';
import {
  DEFAULT_CLOUD_SHELL_TAGS,
  applyRemoteAuthState,
  extractCloudShellTags,
  expiredDevSessionCookies,
  isLocalStudioRequest,
  hasCloudSessionCookie,
  mergeCookieHeader,
  normalizeExtraCookie,
  parseRemoteOrigin,
  rewriteSetCookieForLocalhost,
} from './remoteDevProxy.ts';

const SHELL_CACHE_TTL_MS = 60_000;

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function renderDevAuthPage(targetOrigin: string, state: { hasCookie: boolean; hasToken: boolean }): string {
  const status = state.hasToken
    ? 'Bearer token active'
    : state.hasCookie
      ? 'Session cookie active'
      : 'Guest mode (no credentials configured)';
  const safeTarget = targetOrigin.replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Local Cloud Dev Auth</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #e6e8ec; max-width: 640px; margin: 48px auto; padding: 0 20px; line-height: 1.5; }
    code { background: #1c2028; padding: 2px 6px; border-radius: 4px; }
    label { display: block; margin-top: 16px; font-weight: 600; }
    textarea, input { width: 100%; box-sizing: border-box; margin-top: 6px; padding: 10px; border-radius: 8px; border: 1px solid #2e3440; background: #171a21; color: #f5f7fa; font-family: ui-monospace, monospace; font-size: 13px; }
    .row { display: flex; gap: 10px; margin-top: 18px; }
    button { padding: 9px 16px; border-radius: 8px; border: 0; font-weight: 600; cursor: pointer; }
    .primary { background: #63fe13; color: #0a0c0e; }
    .secondary { background: #262b36; color: #e6e8ec; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: #1d2430; font-size: 13px; margin-top: 6px; }
    a { color: #8ab4f8; }
  </style>
</head>
<body>
  <h1>Studio Local Dev Auth</h1>
  <p>Proxying local Studio HMR to <code>${safeTarget}</code></p>
  <div class="badge">Status: ${status}</div>
  <form method="POST" action="/__dev-auth">
    <label for="cookie">Session Cookie (<code>om_session</code> value or full Cookie header from the target environment)</label>
    <textarea id="cookie" name="cookie" rows="3" placeholder="om_session=... (or paste only the om_session value)"></textarea>
    <label for="token">Or Bearer Token (optional, takes precedence over cookie)</label>
    <input id="token" name="token" type="password" placeholder="pat_... / Bearer token" />
    <div class="row">
      <button class="primary" type="submit">Apply &amp; Open Studio</button>
      <button class="secondary" type="submit" name="clear" value="1">Clear &amp; Use Guest Mode</button>
    </div>
  </form>
  <p style="margin-top: 24px; font-size: 13px; color: #9aa3b2;">
    Tip: persist <code>APP_REMOTE_STUDIO_ORIGIN</code> and optional <code>APP_REMOTE_STUDIO_COOKIE</code> / <code>APP_REMOTE_STUDIO_TOKEN</code> in gitignored <code>.env.local</code>.
    <a href="/explore">Return to /explore</a>
  </p>
</body>
</html>`;
}

function openmotionStudioDevBackendPlugin(): Plugin {
  let cloudProxyMode = false;
  let targetOrigin = '';
  let runtimeCookie = runtimeEnv.get('remoteStudioCookie') || '';
  let runtimeToken = runtimeEnv.get('remoteStudioToken') || '';
  let cachedTags: { tags: string[]; fetchedAt: number } | null = null;
  let inflightFetch: Promise<string[]> | null = null;

  const loadCloudShellTags = async (): Promise<string[]> => {
    const now = Date.now();
    if (cachedTags && now - cachedTags.fetchedAt < SHELL_CACHE_TTL_MS) {
      return cachedTags.tags;
    }
    if (inflightFetch) return inflightFetch;
    inflightFetch = (async () => {
      try {
        const res = await fetch(`${targetOrigin}/`, {
          headers: { Accept: 'text/html' },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const html = await res.text();
        const extracted = extractCloudShellTags(html);
        const tags = extracted.length > 0 ? extracted : [...DEFAULT_CLOUD_SHELL_TAGS];
        cachedTags = { tags, fetchedAt: Date.now() };
        return tags;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[dev] Could not read cloud shell <meta> from ${targetOrigin} (${msg}); using cloud-diskless defaults.`);
        return cachedTags?.tags ?? [...DEFAULT_CLOUD_SHELL_TAGS];
      } finally {
        inflightFetch = null;
      }
    })();
    return inflightFetch;
  };

  return {
    name: 'openmotion-studio-dev-backend',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;

        if (cloudProxyMode && pathname === '/__dev-auth') {
          if (req.method === 'POST') {
            if (!isLocalStudioRequest(req.headers, req.socket.localPort)) {
              res.statusCode = 403;
              res.end('Local Studio origin required');
              return;
            }
            try {
              const raw = await readRequestBody(req);
              const form = new URLSearchParams(raw);
              if (form.get('clear') === '1') {
                runtimeCookie = '';
                runtimeToken = '';
                res.setHeader('Set-Cookie', expiredDevSessionCookies(req.headers.cookie));
              } else {
                const nextCookie = form.get('cookie')?.trim() || '';
                const nextToken = form.get('token')?.trim() || '';
                const normalized = normalizeExtraCookie(nextCookie);
                runtimeCookie = normalized ?? '';
                runtimeToken = nextToken;
                if (normalized) {
                  const firstCookie = normalized.split(';')[0]?.trim();
                  if (firstCookie) res.setHeader('Set-Cookie', `${firstCookie}; Path=/; SameSite=Lax`);
                }
              }
              res.statusCode = 303;
              res.setHeader('Location', '/explore');
              res.end();
              return;
            } catch (err) {
              res.statusCode = 400;
              res.end(String(err));
              return;
            }
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(renderDevAuthPage(targetOrigin, {
            hasCookie: Boolean(runtimeCookie) || hasCloudSessionCookie(req.headers.cookie),
            hasToken: Boolean(runtimeToken),
          }));
          return;
        }

        // Never allow Vite's SPA HTML fallback to swallow reserved backend or MCP endpoints.
        if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Not found' }));
          return;
        }
        if (isReservedBackendPath(pathname) && pathname.startsWith('/.well-known')) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        next();
      });
    },
    // Static analysis imports this file without starting a development server.
    config() {
      const remoteOrigin = runtimeEnv.get('remoteStudioOrigin') || '';
      if (remoteOrigin) {
        const target = parseRemoteOrigin(remoteOrigin);
        cloudProxyMode = true;
        targetOrigin = target.origin;
        void loadCloudShellTags();

        const backendProxy: ProxyOptions = {
          target: target.origin,
          changeOrigin: true,
          secure: true,
          ws: true,
          bypass(req) {
            if (isLocalStudioRequest(req.headers, req.socket.localPort)) return;
            // Keep anonymous, non-browser read-only probes usable.
            const anonymousProbe = (req.method === 'GET' || req.method === 'HEAD')
              && !req.headers.origin && !req.headers.referer && !req.headers['sec-fetch-site']
              && !req.headers.upgrade && !req.headers.cookie && !req.headers.authorization
              && !runtimeToken && !runtimeCookie;
            if (!anonymousProbe) return false;
          },
          configure(proxy) {
            const prepareRequest = (proxyReq: ClientRequest, req: IncomingMessage) => {
              if (!isLocalStudioRequest(req.headers, req.socket.localPort)) return;
              // Rewrite Origin / Referer to the target origin so cookie-authenticated writes pass
              // backend CSRF checks without weakening target environment security.
              if (req.headers.origin) {
                proxyReq.setHeader('origin', target.origin);
              }
              if (req.headers.referer) {
                try {
                  const ref = new URL(req.headers.referer);
                  proxyReq.setHeader('referer', `${target.origin}${ref.pathname}${ref.search}`);
                } catch {
                  proxyReq.setHeader('referer', `${target.origin}/`);
                }
              }
              if (runtimeToken && !req.headers.authorization) {
                const headerVal = /^Bearer\s+/i.test(runtimeToken) ? runtimeToken : `Bearer ${runtimeToken}`;
                proxyReq.setHeader('authorization', headerVal);
              } else if (runtimeCookie) {
                const merged = mergeCookieHeader(req.headers.cookie, runtimeCookie);
                if (merged) proxyReq.setHeader('cookie', merged);
              }
            };
            proxy.on('proxyReq', prepareRequest);
            proxy.on('proxyReqWs', prepareRequest);
            proxy.on('proxyRes', (proxyRes) => {
              const rewritten = rewriteSetCookieForLocalhost(proxyRes.headers['set-cookie']);
              if (rewritten) {
                proxyRes.headers['set-cookie'] = rewritten;
              }
            });
          },
        };

        return {
          server: {
            host: '127.0.0.1',
            proxy: {
              '^/(?:api|motion-api|cloud-api|design-api|auth)/': backendProxy,
              '^/__hyperframes_config$': backendProxy,
              '^/connect/': backendProxy,
              '/guide-assets/': backendProxy,
              '/web/catalog/': backendProxy,
            },
          },
        };
      }

      // Loopback mode retained for Electron desktop dev (`npm run dev:desktop`).
      const backend = runtimeEnv.get('devStudioBackend');
      if (!backend) {
        throw new Error(
          `Set APP_REMOTE_STUDIO_ORIGIN (recommended via \`npm run dev\`) or ${RuntimeEnv.nameOf('devStudioBackend')} for loopback desktop dev.`,
        );
      }

      const target = new URL(backend);
      if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)
        || !target.port || target.pathname !== '/' || target.username || target.password || target.search || target.hash) {
        throw new Error('APP_DEV_STUDIO_BACKEND must be an HTTP loopback origin with a port.');
      }

      // Preserve the browser Host so Studio can check it against Origin on writes.
      // ws: game rooms use a WebSocket on /motion-api/games/:id/rooms/:room.
      const backendProxy = { target: target.origin, changeOrigin: false, ws: true };
      return {
        server: {
          host: '127.0.0.1',
          proxy: {
            '^/(?:api|motion-api|cloud-api|design-api)/': backendProxy,
            '^/__hyperframes_config$': backendProxy,
            '^/connect/': backendProxy,
            '/guide-assets/': backendProxy,
            '/web/catalog/': backendProxy,
          },
        },
      };
    },
    transformIndexHtml: {
      order: 'post',
      async handler(html: string, ctx: { req?: IncomingMessage }) {
        if (!cloudProxyMode) return html;
        const baseTags = await loadCloudShellTags();
        const hasAuth = Boolean(runtimeToken)
          || Boolean(runtimeCookie)
          || hasCloudSessionCookie(ctx.req?.headers?.cookie);
        const injected = applyRemoteAuthState(baseTags, hasAuth).join('\n    ');
        return html.replace('</head>', () => `    ${injected}\n  </head>`);
      },
    },
  };
}

export default mergeConfig(studioConfig, defineConfig({
  plugins: [openmotionStudioDevBackendPlugin()],
}));
