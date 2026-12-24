import { fileURLToPath } from 'node:url';
import { loadEnv, type Plugin } from 'vite';
import { isLocalStudioRequest } from './remoteDevProxy.ts';
import { runtimeEnv } from '../shared/runtime-env.ts';
import { readPreview } from '../shared/social-template-preview.ts';

export { readPreview };

export async function loadPreview(env: Record<string, string>) {
  const url = new URL(env.OPS_PREVIEW_MAIN);
  if (url.protocol !== 'https:' || url.href !== url.origin + url.pathname) throw new Error('Invalid source');
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error('Cannot load preview');
  return readPreview(await res.json(), env);
}

export function opsSocialPreview(): Plugin {
  const env = loadEnv('development', fileURLToPath(new URL('..', import.meta.url)), 'OPS_PREVIEW_');
  const enabled = Boolean(env.OPS_PREVIEW_MAIN && env.OPS_PREVIEW_BACKEND &&
    env.OPS_PREVIEW_BACKEND === runtimeEnv.get('remoteStudioOrigin'));
  return {
    name: 'studio-ops-social-preview',
    apply: 'serve',
    config: () => ({ define: { 'import.meta.env.VITE_SOCIAL_PREVIEW': JSON.stringify(enabled) } }),
    configureServer(server) {
      if (!enabled) return;
      let pending: ReturnType<typeof loadPreview> | undefined;
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__dev-social-preview') return next();
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'GET' || !isLocalStudioRequest(req.headers, req.socket.localPort)) {
          res.writeHead(403).end('null');
          return;
        }
        try {
          pending ??= loadPreview(env).finally(() => { pending = undefined; });
          res.end(JSON.stringify(await pending));
        } catch (error) {
          server.config.logger.warn('Social preview unavailable: ' + (error as Error).message);
          res.writeHead(503).end('null');
        }
      });
    },
  };
}
