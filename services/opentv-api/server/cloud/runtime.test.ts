import assert from 'node:assert/strict';
import test from 'node:test';
import type { Client } from 'pg';
import { migrate } from '../db/migrate.ts';
import { runtime } from './runtime.ts';

test('runtime accepts any database name and rejects missing or malformed URLs', () => {
  for (const database of ['open_design_tv', 'opentv', 'custom_db']) {
    const DATABASE_URL = 'postgresql://db.example.org/' + database + '?sslmode=require';
    assert.equal(runtime({ env: { DATABASE_URL } }).connectionString, DATABASE_URL);
  }
  for (const DATABASE_URL of [undefined, '', 'invalid url']) {
    assert.throws(() => runtime({ env: { DATABASE_URL } }), /DATABASE_URL/);
  }
});

test('migrations acquire the transaction lock without querying the database name', async () => {
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      return { rowCount: 0 };
    },
  } as unknown as Client;
  assert.deepEqual(await migrate(client), []);
  assert.equal(queries[0], 'BEGIN');
  assert.match(queries[1], /pg_advisory_xact_lock/);
  assert.equal(queries.at(-1), 'COMMIT');
  assert.doesNotMatch(queries.join('\n'), /current_database/i);
});
