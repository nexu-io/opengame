import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDbHandle, createDbPool } from '../../src/db/client.ts';
import { createMigrationPool, runMigrations } from '../../src/db/migrate.ts';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');
const ONLINE_DB_URL = process.env.OPENMOTION_TEST_DATABASE_URL || process.env.TEST_DATABASE_URL;

const CORE_CLOUD_TABLES = [
  'users',
  'workspaces',
  'workspace_members',
  'projects',
  'project_files',
  'project_versions',
  'assets',
  'asset_versions',
  'upload_tickets',
  'jobs',
  'idempotency_receipts',
  'agent_turns',
  'agent_chats',
  'agent_chat_messages',
  'games',
  'game_web_publications',
  'game_interaction_stats',
  'user_feedback',
];

function stripSqlComments(sqlText: string): string {
  return sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/-->\s*statement-breakpoint/g, ' ');
}

describe('Database migrations contract', () => {
  it('enforces strictly monotonic journal ordering, non-empty SQL, and rolling-deploy safety', async () => {
    const journalRaw = await readFile(JOURNAL_PATH, 'utf8');
    const journal = JSON.parse(journalRaw) as {
      dialect?: string;
      entries: Array<{ idx: number; when: number; tag: string }>;
    };
    assert.equal(journal.dialect, 'postgresql');
    assert.ok(Array.isArray(journal.entries) && journal.entries.length > 0, 'Expected at least one migration entry');

    const sqlFiles = (await readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql'))
      .sort();
    assert.equal(sqlFiles.length, journal.entries.length, 'SQL files and journal entries must match 1:1');

    let previousWhen = -1;
    for (let i = 0; i < journal.entries.length; i += 1) {
      const entry = journal.entries[i]!;
      assert.equal(entry.idx, i, `Expected contiguous idx ${i}, got ${entry.idx}`);
      assert.ok(
        Number.isFinite(entry.when) && entry.when > previousWhen,
        `Migration ${entry.tag} timestamp ${entry.when} must be strictly greater than ${previousWhen}`,
      );
      previousWhen = entry.when;

      const expectedFile = `${entry.tag}.sql`;
      assert.ok(sqlFiles.includes(expectedFile), `Missing SQL file for journal tag: ${expectedFile}`);
      assert.equal(sqlFiles[i], expectedFile, `SQL file ordering mismatch at index ${i}`);

      const rawSql = await readFile(path.join(MIGRATIONS_DIR, expectedFile), 'utf8');
      const executableSql = stripSqlComments(rawSql).trim();
      assert.ok(executableSql.length > 0, `Migration ${expectedFile} must contain non-empty executable SQL`);

      assert.doesNotMatch(
        executableSql,
        /\bDROP\s+TABLE\b/i,
        `Migration ${expectedFile} contains destructive DROP TABLE unsafe for rolling two-replica deployments`,
      );
      assert.doesNotMatch(
        executableSql,
        /\bTRUNCATE\b(?:\s+TABLE)?/i,
        `Migration ${expectedFile} contains destructive TRUNCATE unsafe for rolling two-replica deployments`,
      );
    }
  });

  it('disables the 30s statement_timeout on migration pools unless explicitly overridden', async () => {
    const connectionString = 'postgres://postgres:postgres@127.0.0.1:5432/opengame';
    const defaultMigrationPool = createMigrationPool({ connectionString });
    const overriddenMigrationPool = createMigrationPool({ connectionString, statementTimeoutMs: 300_000 });
    try {
      assert.equal(defaultMigrationPool.options.statement_timeout, 0);
      assert.equal(overriddenMigrationPool.options.statement_timeout, 300_000);
      assert.ok(
        defaultMigrationPool.listenerCount('error') >= 1,
        'Expected createDbPool to attach a default error listener for idle-client disconnects',
      );
    } finally {
      await Promise.all([defaultMigrationPool.end(), overriddenMigrationPool.end()]);
    }
  });

  it(
    'bootstraps a fresh PostgreSQL schema and runs runMigrations idempotently twice consecutively',
    { skip: !ONLINE_DB_URL },
    async () => {
      const baseUrl = ONLINE_DB_URL!;
      const adminPool = createDbPool({ connectionString: baseUrl, max: 2, allowExitOnIdle: true });
      const tempDbName = `opengame_mig_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      let targetUrl = baseUrl;
      let createdTempDb = false;

      try {
        try {
          await adminPool.query(`CREATE DATABASE "${tempDbName}"`);
          const parsed = new URL(baseUrl);
          parsed.pathname = `/${tempDbName}`;
          targetUrl = parsed.toString();
          createdTempDb = true;
        } catch {
          // Fall back to the provided test database if the role lacks CREATEDB.
          targetUrl = baseUrl;
        }

        await runMigrations({ connectionString: targetUrl });
        await runMigrations({ connectionString: targetUrl });

        const checkPool = createDbPool({ connectionString: targetUrl, max: 2, allowExitOnIdle: true });
        try {
          const { rows } = await checkPool.query<{ table_name: string }>(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
          );
          const present = new Set(rows.map((row) => row.table_name));
          for (const table of CORE_CLOUD_TABLES) {
            assert.ok(present.has(table), `Expected core cloud table "${table}" to exist after migrations`);
          }
        } finally {
          await checkPool.end();
        }
      } finally {
        if (createdTempDb) {
          // Prefer a graceful DROP DATABASE first so recently closed backends are not raced
          // with 57P01; fall back to WITH (FORCE) only if a session is still lingering.
          const droppedCleanly = await adminPool
            .query(`DROP DATABASE IF EXISTS "${tempDbName}"`)
            .then(() => true, () => false);
          if (!droppedCleanly) {
            await adminPool.query(`DROP DATABASE IF EXISTS "${tempDbName}" WITH (FORCE)`).catch(() => undefined);
          }
        }
        await adminPool.end();
      }
    },
  );
});

const expected = [
  'auth_sessions.lineage_root', 'idx_auth_sessions_lineage_root', 'studio_products', 'pk_studio_products',
  'idx_studio_products_owner_created', 'studio_products_user_id_users_id_fk', 'studio_products_workspace_id_workspaces_id_fk',
  'game_tasks', 'game_tasks_pkey', 'game_task_events', 'game_task_events_pkey', 'game_task_events_created',
].sort();

it('Game task migration order and database objects', { skip: !ONLINE_DB_URL }, async t => {
  const admin = createDbPool({ connectionString: ONLINE_DB_URL! });
  const folder = await mkdtemp(path.join(tmpdir(), 'game-migrations-'));
  t.after(async () => {
    await admin.end();
    await rm(folder, { recursive: true, force: true });
  });
  const journal = JSON.parse(await readFile(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'));
  const entries = journal.entries.slice(0, 32);
  t.diagnostic(JSON.stringify({ journal: entries.slice(28) }));
  const stage = async (name: string, selected: typeof entries) => {
    const dir = path.join(folder, name);
    await cp(MIGRATIONS_DIR, dir, { recursive: true });
    await writeFile(path.join(dir, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: selected }));
    return dir;
  };
  const baseline = await stage('main', entries.slice(0, 29));
  if (!entries.some((entry: { tag: string }) => entry.tag === '0031_game_task_resume')) {
    // The draft keeps 0031 outside the active journal until both prerequisite migrations land.
    const pending = '0031_game_task_resume';
    const invalid = await stage('premature', [...entries.slice(0, 29), { idx: 29, tag: pending, when: 1798185600000 }]);
    await cp(path.join(MIGRATIONS_DIR, '../pending', pending + '.sql'), path.join(invalid, pending + '.sql'));
    await assert.rejects(runMigrations({ connectionString: ONLINE_DB_URL, migrationsFolder: invalid }),
      /Migration order violation: expected 0029/);
    t.diagnostic('Pending Game SQL cannot advance an incomplete journal.');
    return;
  }
  const site = await stage('site', entries.slice(0, 31));
  const broken = await stage('out-of-order', [...entries.slice(0, 29), { ...entries[31], idx: 29 }]);
  for (const scenario of ['fresh', 'main', 'site', 'out-of-order', 'missing-object']) {
    await t.test(scenario, async sub => {
      const dbName = 'game_order_' + randomUUID().replaceAll('-', '');
      await admin.query('CREATE DATABASE "' + dbName + '"');
      const url = new URL(ONLINE_DB_URL!);
      url.pathname = '/' + dbName;
      const connectionString = url.toString();
      const db = createDbHandle({ connectionString });
      sub.after(async () => {
        await db.close();
        await admin.query('DROP DATABASE "' + dbName + '"');
      });
      const inventory = async () => {
        const history = await db.pool.query('SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY id');
        const objects = await db.pool.query(`SELECT relname AS name FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1)
          UNION SELECT conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1)
          UNION SELECT table_name || '.' || column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'lineage_root' AND udt_name = 'uuid'`, [expected]);
        return { history: history.rows.slice(28, 32), objects: objects.rows.map(row => row.name).sort() };
      };
      const apply = (migrationsFolder = MIGRATIONS_DIR) => runMigrations({ connectionString, migrationsFolder });
      const reject = async (run: () => Promise<void>, reason: RegExp) => {
        await assert.rejects(run, error => {
          assert.ok(error instanceof Error);
          assert.match(error.message, reason);
          sub.diagnostic(error.message);
          return true;
        });
      };
      if (scenario === 'out-of-order') {
        await reject(() => apply(broken), /Migration order violation: expected 0029/);
        // Reproduce the old writer that committed 0031 before the prerequisites existed.
        await migrate(db.db, { migrationsFolder: broken });
        const before = await inventory();
        sub.diagnostic(JSON.stringify({ before }));
        await reject(() => apply(), /Migration order violation: .*0029/);
        const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../src/db/migrate.ts', import.meta.url))], {
          env: { DATABASE_URL: connectionString }, encoding: 'utf8', timeout: 30000,
        });
        assert.equal(cli.status, 1);
        const failure = JSON.parse(cli.stderr.trim().split('\n').at(-1)!);
        assert.match(failure.error, /Migration order violation: .*0029/);
        sub.diagnostic(JSON.stringify({ exit: cli.status, failure, after: await inventory() }));
        assert.deepEqual(await inventory(), before);
        return;
      }
      if (scenario !== 'fresh') {
        await apply(scenario === 'main' ? baseline : site);
        const before = await inventory();
        sub.diagnostic(JSON.stringify({ before }));
        assert.deepEqual(before.objects, scenario === 'main' ? [] : expected.filter(name => !name.startsWith('game_')));
      }
      if (scenario === 'missing-object') {
        await db.pool.query('ALTER TABLE studio_products DROP CONSTRAINT studio_products_user_id_users_id_fk');
        await reject(() => apply(), /Migration object missing for 0030.*foreign keys/);
        await db.pool.query('DROP INDEX idx_studio_products_owner_created');
        await reject(() => apply(), /Migration object missing for 0030/);
        assert.ok(!(await inventory()).objects.includes('game_tasks'));
        return;
      }
      await apply();
      const after = await inventory();
      sub.diagnostic(JSON.stringify({ after }));
      assert.deepEqual(after.objects, expected);
      assert.deepEqual(after.history.map(row => Number(row.created_at)), entries.slice(28).map((entry: { when: number }) => entry.when));
      await apply();
      assert.deepEqual(await inventory(), after);
      sub.diagnostic('Repeated migration preserved the complete ledger and object inventory.');
    });
  }
});
