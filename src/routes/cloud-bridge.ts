import type { HttpBindings } from '@hono/node-server';
import type { AuthStore } from '../auth/store.ts';
import type { Hono, MiddlewareHandler } from 'hono';
import type { Redis } from 'ioredis';
import { LEGACY_API_PREFIX } from '../../shared/api-paths.ts';
import type { AuthEnv } from '../auth/index.ts';
import { gameChatUploads } from './game-chat-uploads.ts';

const CLOUD_BRIDGE_ROUTES = [
  // Platform-neutral prefix (OPEND-5964); Studio calls these. The `/motion-api` forms stay for older clients.
  '/cloud-api/super-agent',
  '/cloud-api/super-agent/*',
  '/cloud-api/agent-runtimes',
  '/cloud-api/agent-runtimes/*',
  '/cloud-api/settings/agents',
  '/cloud-api/settings/agents/*',
  '/cloud-api/games',
  '/cloud-api/games/*',
  LEGACY_API_PREFIX + '/super-agent',
  LEGACY_API_PREFIX + '/super-agent/*',
  LEGACY_API_PREFIX + '/games',
  LEGACY_API_PREFIX + '/games/*',
  LEGACY_API_PREFIX + '/agent-runtimes',
  LEGACY_API_PREFIX + '/agent-runtimes/*',
] as const;

type ChatUploads = Omit<Parameters<typeof gameChatUploads>[0], 'auth' | 'reserve' | 'consume'> & {
  tickets: Pick<Redis, 'set' | 'getdel'>;
};

export function mountCloudBridgeRoutes(
  app: Hono<AuthEnv>,
  auth: MiddlewareHandler<AuthEnv>,
  bridge: MiddlewareHandler<AuthEnv>,
  uploads?: ChatUploads,
  taskAuth?: Pick<AuthStore, 'findActiveSessionByTokenHash' | 'findMembership'>,
) {
  // Match only the two ticket endpoints before the existing raw upload and attachment readers.
  if (uploads) {
    const { tickets, ...deps } = uploads;
    app.route('/cloud-api/super-agent/uploads', gameChatUploads({
      ...deps, auth,
      reserve: (key, value, ttl) => tickets.set(key, value, 'EX', ttl),
      consume: key => tickets.getdel(key),
    }));
  }
  // Confirm cached browser sessions against the database on every task read. End an already
  // open stream when its membership or session disappears, so the next GET sees the denial.
  const guarded: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const hash = c.get('sessionTokenHash');
    if (!taskAuth || !hash || c.req.method !== 'GET' || c.req.query('taskId') === undefined ||
      !/\/super-agent\/chats\/[^/]+(?:\/events)?$/.test(c.req.path) ||
      (c.req.path.endsWith('/events') && c.req.header('Last-Event-ID') === undefined)) return bridge(c, next);
    const { userId, workspaceId } = c.get('auth');
    const valid = async () => (await taskAuth.findActiveSessionByTokenHash(hash))?.userId === userId
      && Boolean(await taskAuth.findMembership(workspaceId, userId));
    if (!await valid()) return c.json({ code: 'UNAUTHORIZED' }, 401);
    const res = (c.env as Partial<HttpBindings> | undefined)?.outgoing;
    if (!res || !c.req.path.endsWith('/events')) return bridge(c, next);
    const check = async () => {
      if (res.destroyed || res.writableEnded) return;
      const allowed = await valid().catch(() => {
        console.warn('[game-task] Ending a stream after its session check failed');
        return false;
      });
      if (res.destroyed || res.writableEnded) return;
      if (!allowed) {
        if (res.headersSent) res.end();
        else res.destroy();
      } else timer = setTimeout(check, 1000);
    };
    let timer = setTimeout(check, 1000);
    try {
      return await bridge(c, next);
    } finally {
      clearTimeout(timer);
    }
  };
  for (const route of CLOUD_BRIDGE_ROUTES) app.all(route, auth, taskAuth ? guarded : bridge);
}
