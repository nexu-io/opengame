import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import { normalizeChannelConfig } from '../../shared/channels.ts';
import { ChannelCredentialCipher } from '../../src/channels/crypto.ts';
import { createChannelService } from '../../src/channels/service.ts';
import { createPgChannelStore } from '../../src/channels/stores/pg-store.ts';
import { createLocalChannelCoordinator } from '../../src/channels/stores/redis-coord.ts';
import { CREDENTIAL_ERROR } from '../../src/channels/types.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';

const hasPostgres = process.getuid?.() !== 0 && process.platform !== 'win32'
  && ['initdb', 'pg_ctl'].every((tool) => spawnSync(tool, ['--version']).status === 0);

test('PostgreSQL channel revisions and credential recovery reject stale writes', {
  skip: hasPostgres ? false : 'Requires initdb and pg_ctl on PATH under a non-root Unix account',
}, async (t) => {
  // Never use DATABASE_URL or a shared server. Only this private Unix socket accepts connections.
  const root = mkdtempSync('/tmp/channel-pg-');
  const data = `${root}/data`;
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'fixture', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    execFileSync('pg_ctl', ['-D', data, '-l', `${root}/postgres.log`, '-o', `-h '' -k ${root} -p 5432`, '-w', 'start']);
    started = true;
    const connectionString = `postgresql://fixture@localhost:5432/postgres?host=${encodeURIComponent(root)}`;
    await runMigrations({ connectionString });
    const { db, pool, close } = createDbHandle({ connectionString });
    try {
      const { rows: [info] } = await pool.query(`
        SELECT current_setting('server_version') AS version, data_type,
          (SELECT count(*) FROM drizzle.__drizzle_migrations) AS migrations
        FROM information_schema.columns WHERE table_name = 'channels' AND column_name = 'config_json'`);
      t.diagnostic(JSON.stringify(info));
      assert.equal(info.data_type, 'jsonb');
      const owner = { ownerId: randomUUID(), workspaceId: randomUUID() };
      await pool.query("INSERT INTO users(id, oidc_sub, display_name) VALUES ($1, 'fixture', 'Fixture')", [owner.ownerId]);
      await pool.query("INSERT INTO workspaces(id, slug, name, owner_user_id) VALUES ($1, 'fixture', 'Fixture', $2)",
        [owner.workspaceId, owner.ownerId]);
      const store = createPgChannelStore(db, new ChannelCredentialCipher({
        AUTH_MODE: 'oidc', ALLOW_INSECURE_DEV_AUTH: false, NODE_ENV: 'test',
        CHANNEL_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      }));
      const { id } = await store.create({
        ...owner, id: randomUUID(), botIdentity: null, platform: 'feishu', transport: 'feishu_ws', enabled: true, name: 'Fixture',
        config: normalizeChannelConfig('feishu', { domain: 'lark' }),
        credentials: { appId: 'cli_fixture', appSecret: 'fixture' }, webhookSecretHash: null,
      });
      await pool.query("UPDATE channels SET updated_at = '2026-01-01T00:00:00.123456Z' WHERE id = $1", [id]);
      const initial = (await store.getByOwner(owner, id))!;
      const current = (await store.update(owner, id, { name: 'Renamed' }, initial))!;
      assert.equal(current.name, 'Renamed');
      await assert.rejects(store.update(owner, id, { name: 'Stale' }, initial), { code: 'VERSION_CONFLICT' });
      const marker = { status: 'error', lastError: CREDENTIAL_ERROR } as const;
      await store.updateRuntimeState(id, marker, { ...current, config: { ...current.config, domain: 'feishu' } });
      assert.equal((await store.getByOwner(owner, id))?.lastError, null);
      await store.updateRuntimeState(id, marker, current);
      await store.updateRuntimeState(id, { status: 'connected', lastError: null }, current);
      assert.equal((await store.getByOwner(owner, id))?.lastError, CREDENTIAL_ERROR);

      const coordinator = createLocalChannelCoordinator();
      const events: string[] = [];
      await coordinator.subscribeSync((msg) => { events.push(msg.action); });
      let probe = async () => Response.json({ code: 10015 });
      const service = createChannelService({
        store, coordinator, publicOrigin: 'https://example.test', fetchImpl: () => probe(),
        router: { handleInbound: async () => ({ handled: false, replies: [] }), handleConcurrencyLimited: async () => {}, abortChannelTurns: () => 0 },
      });
      assert.equal((await service.testSaved(owner, id)).ok, false);
      assert.equal((await store.getByOwner(owner, id))?.lastError, CREDENTIAL_ERROR);
      probe = async () => Response.json({ code: 0, tenant_access_token: 'fixture', bot: { open_id: 'bot' } });
      assert.equal((await service.testSaved(owner, id)).ok, true);
      assert.equal((await store.getByOwner(owner, id))?.lastError, null);
      await service.reconnect(owner, id);
      assert.deepEqual(events, ['reload']);

      await store.updateRuntimeState(id, marker, current);
      const old = (await store.getByOwner(owner, id))!;
      const success = probe;
      probe = async () => {
        probe = success;
        await store.update(owner, id, { credentials: { ...old.credentials, appSecret: 'replacement' } }, old);
        return success();
      };
      await assert.rejects(service.testSaved(owner, id), { code: 'VERSION_CONFLICT' });
      const rotated = (await store.getByOwner(owner, id))!;
      assert.equal(rotated.lastError, CREDENTIAL_ERROR);
      assert.equal(rotated.credentials.appSecret, 'replacement');
    } finally {
      await close();
    }
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    rmSync(root, { recursive: true, force: true });
  }
});
