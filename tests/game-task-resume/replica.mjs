// One isolated API process per replica. Only the Pilot and AMR providers are fixtures.
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { createCloudBridge } from '../../gateway/cloud-bridge.ts';
import { createAuthMiddleware } from '../../src/auth/middleware.ts';
import { createPgAuthStore } from '../../src/auth/store.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { mountCloudBridgeRoutes } from '../../src/routes/cloud-bridge.ts';
import { createPgConversationStores } from '../../src/services/agent-conversations.ts';
import { createPgPilotTurnStores } from '../../src/services/agent-turns.ts';

const [port, dataDir, enabled] = process.argv.slice(2);
const publicOrigin = 'http://game.invalid';
const config = parseConfig({
  NODE_ENV: 'test', MODEL_GATEWAY_MODE: 'mock', APP_PUBLIC_ORIGIN: publicOrigin, AUTH_MODE: 'dev',
  DATABASE_URL: 'postgres://postgres@127.0.0.1:' + port + '/postgres',
  REDIS_URL: 'redis://127.0.0.1:1', APP_GAME_TASK_RESUME_ENABLED: enabled,
});
const db = createDbHandle({ connectionString: config.DATABASE_URL });
const store = createPgAuthStore(db.db);
const identity = { actor: 'synthetic', workspace: 'test' };
const bridge = await createCloudBridge({
  dataDir, publicOrigin,
  conversations: createPgConversationStores(db.db, { resume: config.APP_GAME_TASK_RESUME_ENABLED }),
  turns: createPgPilotTurnStores(db.db, config),
  amrPilotAuth: {
    issuePilotGrant: async () => ({ ...identity, id: randomUUID(), token: randomUUID(), expires: '2099-01-01T00:00:00Z' }),
    renewPilotGrant: async grant => grant,
    revokePilotGrant: async () => {},
  },
});
const app = new Hono();
mountCloudBridgeRoutes(app, createAuthMiddleware({ config, store }), async c => {
  const { workspaceId, userId, scopes } = c.get('auth');
  const scope = c.req.method === 'GET' ? 'projects:read' : 'projects:write';
  if (!scopes.includes(scope)) return c.json({ code: 'FORBIDDEN' }, 403);
  await bridge.handleRequest(c.env.incoming, c.env.outgoing, { workspaceId, userId },
    { key: c.get('sessionTokenHash'), readIdentity: async () => identity });
  return RESPONSE_ALREADY_SENT;
}, undefined, config.APP_GAME_TASK_RESUME_ENABLED ? store : undefined);
const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch }, address => process.send(address.port));
process.once('message', async () => {
  bridge.drain();
  server.close();
  await bridge.close();
  await db.close();
  process.exit(0);
});
