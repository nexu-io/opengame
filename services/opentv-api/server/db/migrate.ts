import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runtime } from '../cloud/runtime.ts';
import { Client } from 'pg';

const directory = fileURLToPath(new URL('./migrations/', import.meta.url));

export function orderedMigrations(names: string[]) {
  const seen = new Map<bigint, string>();
  for (const name of names.filter(n => n.endsWith('.sql'))) {
    const prefix = /^(\d+)(?:_.*)?\.sql$/.exec(name);
    if (!prefix) throw new Error('Invalid migration filename: ' + name);
    const key = BigInt(prefix[1]);
    if (seen.has(key)) throw new Error('Duplicate migration sequence: ' + seen.get(key) + ', ' + name);
    seen.set(key, name);
  }
  if (!seen.size) throw new Error('No SQL migrations');
  return [...seen].sort(([a], [b]) => a < b ? -1 : 1).map(([, name]) => name);
}

export async function migrate(client: Client) {
  const files = orderedMigrations(await readdir(directory));
  if ((await client.query('SELECT current_database() AS db')).rows[0].db !== 'opentv') {
    throw new Error('Expected the dedicated opentv database');
  }
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('opentv.migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS migration_history');
    await client.query('CREATE TABLE IF NOT EXISTS migration_history.applied (version text PRIMARY KEY)');
    const applied = [];
    for (const file of files) {
      const receipt = await client.query(
        'INSERT INTO migration_history.applied VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      if (!receipt.rowCount) continue;
      const sql = await readFile(join(directory, file), 'utf8');
      if (!sql.trim()) throw new Error('Empty migration: ' + file);
      await client.query(sql);
      applied.push(file);
    }
    await client.query('COMMIT');
    return applied;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function runMigrateCli() {
  const { connectionString } = runtime(process);
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    console.log('Applied migrations', await migrate(client));
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  await runMigrateCli();
}
