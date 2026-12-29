import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { PoolClient } from 'pg';

// Main reconciles the two legacy histories at the shard fork. Check the shared suffix only.
const firstIndex = 30;
const steps = [
  { tag: '0030_auth_session_lineage', when: 1798185600000, objects: ['idx_auth_sessions_lineage_root'] },
  { tag: '0031_studio_products', when: 1798272000000, objects: ['studio_products', 'pk_studio_products', 'idx_studio_products_owner_created'] },
  { tag: '0032_reconcile_workspace_library_shards', when: 1798358400000, objects: [] },
  { tag: '0033_library_quota_ledger', when: 1798444800000, objects: ['library_quota_ledger', 'library_quota_reservations'] },
  { tag: '0034_workflow_apps', when: 1798531200000, objects: ['workflow_apps'] },
  { tag: '0035_game_task_resume', when: 1798617600000, objects: ['game_tasks', 'game_task_events', 'game_task_events_created'] },
];

interface Entry { idx: number; tag: string; when: number }

/** Drizzle only compares the highest timestamp. A guard inside the draft alone would never run on an out-of-order database. */
export async function checkGameTaskMigrations(client: PoolClient, migrationsFolder: string) {
  const { entries }: { entries: Entry[] } = JSON.parse(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8'));
  if (!entries.some(entry => entry.tag === steps.at(-1)!.tag)) return;
  for (const [i, step] of steps.entries()) {
    const entry = entries[firstIndex + i];
    if (entry?.idx !== firstIndex + i || entry.tag !== step.tag || entry.when !== step.when) {
      throw new Error(`Migration order violation: expected ${step.tag} at journal index ${firstIndex + i} before applying Game task recovery.`);
    }
  }
  const metadata = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS ledger");
  if (!metadata.rows[0].ledger) return;
  const { rows } = await client.query<{ created_at: string; hash: string }>(
    'SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY id',
  );
  const watermark = Math.max(...rows.map(row => Number(row.created_at)));
  if (watermark < steps[0].when) return;
  const files = readMigrationFiles({ migrationsFolder });
  let previous = -1;
  for (const [i, step] of steps.entries()) {
    if (step.when > watermark) break;
    const position = rows.findIndex(row => Number(row.created_at) === step.when);
    if (position <= previous || rows[position].hash !== files[firstIndex + i].hash) {
      throw new Error(`Migration order violation: missing, reordered or mismatched ${step.tag} at database timestamp ${watermark}.`);
    }
    previous = position;
    const missing = await client.query<{ name: string }>(
      "SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass('public.' || name) IS NULL",
      [step.objects],
    );
    if (missing.rows.length) {
      throw new Error(`Migration object missing for ${step.tag}: ${missing.rows.map(row => row.name).join(', ')}.`);
    }
  }
  if (watermark >= steps[1].when) {
    const constraints = await client.query(`SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.studio_products'::regclass AND contype = 'f' AND convalidated
        AND conname IN ('studio_products_user_id_users_id_fk', 'studio_products_workspace_id_workspaces_id_fk')`);
    if (constraints.rowCount !== 2) throw new Error('Migration object missing for 0031_studio_products: foreign keys.');
  }
  const column = await client.query(`SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'lineage_root' AND udt_name = 'uuid'`);
  if (!column.rowCount) throw new Error('Migration object missing for 0030_auth_session_lineage: auth_sessions.lineage_root.');
}
