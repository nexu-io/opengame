import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPgGameTrailerStores, TRAILER_STALE_MS } from '../../src/services/game-trailer-store.ts';

test('PostgreSQL trailer store: one trailer per game and person, started once across replicas, interrupted once nobody renews it',
  { skip: !process.env.OPENMOTION_TEST_DATABASE_URL }, async () => {
    const { createDbHandle } = await import('../../src/db/client.ts');
    const { runMigrations } = await import('../../src/db/migrate.ts');
    const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL!;
    await runMigrations({ connectionString });
    const handle = createDbHandle({ connectionString });
    const owner = { workspaceId: randomUUID(), userId: randomUUID() };
    const other = { workspaceId: owner.workspaceId, userId: randomUUID() };
    const { pool } = handle;
    // Ages a run as if its replica had stopped renewing it.
    const age = (runId: string) => pool.query(
      `UPDATE jobs SET updated_at = now() - make_interval(secs => $2) WHERE request_id = $1`, [runId, TRAILER_STALE_MS / 1000 + 1]);
    try {
      for (const user of [owner.userId, other.userId]) {
        await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES($1,$2,$2)', [user, user]);
      }
      await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES($1,$2,$2,$3)', [owner.workspaceId, owner.workspaceId, owner.userId]);
      // Two replicas share the database.
      const a = createPgGameTrailerStores(handle.db, { workerId: 'a' }).forOwner(owner);
      const b = createPgGameTrailerStores(handle.db, { workerId: 'b' }).forOwner(owner);
      const theirs = createPgGameTrailerStores(handle.db).forOwner(other);
      const gameId = randomUUID();
      const newRun = () => ({ runId: randomUUID(), status: 'recording' as const, progress: 0, clips: [], updatedAt: new Date().toISOString() });

      assert.equal(await b.read(gameId), null);
      // Two replicas asked at once start one run.
      const [first, second] = [newRun(), newRun()];
      const started = await Promise.all([a.begin(gameId, first), b.begin(gameId, second)]);
      assert.equal(started[0].runId, started[1].runId, 'both replicas report the same run');
      const run = started[0];
      const { rows: [{ count }] } = await pool.query(
        `SELECT count(*)::int AS count FROM jobs WHERE kind = 'game_trailer' AND workspace_id = $1`, [owner.workspaceId]);
      assert.equal(count, 1);
      assert.deepEqual(await b.read(gameId), run, 'another replica sees the running trailer');
      assert.equal(await theirs.read(gameId), null, 'trailers are kept per person');
      assert.equal(await b.ownerAlive(gameId, run), true);

      // Progress updates the run's row.
      await a.save(gameId, { ...run, status: 'rendering', progress: 0.7 });
      const [row] = (await pool.query(`SELECT kind, state, stage, progress FROM jobs WHERE request_id=$1`, [run.runId])).rows;
      assert.deepEqual(row, { kind: 'game_trailer', state: 'running', stage: 'rendering', progress: 70 });

      // Without renewal the run counts as left by a replica that stopped; a renewal keeps it alive.
      await age(run.runId);
      assert.equal(await b.ownerAlive(gameId, run), false);
      await a.save(gameId, { ...run, status: 'rendering', progress: 0.8 });
      assert.equal(await b.ownerAlive(gameId, run), true);
      assert.equal(await b.ownerAlive(gameId, { ...run, runId: 'another-run' }), false, 'only the latest run is alive');

      // A run nobody renews no longer blocks a new one, and is closed when the new one starts.
      await age(run.runId);
      const next = newRun();
      assert.equal((await b.begin(gameId, next)).runId, next.runId);
      const [left] = (await pool.query(`SELECT state, terminal_at IS NOT NULL AS terminal FROM jobs WHERE request_id=$1`, [run.runId])).rows;
      assert.deepEqual(left, { state: 'failed', terminal: true });
      await a.save(gameId, { ...run, status: 'ready', progress: 1 });
      const [still] = (await pool.query(`SELECT state FROM jobs WHERE request_id=$1`, [run.runId])).rows;
      assert.equal(still.state, 'failed', 'a late write of the closed run does not reopen it');
      assert.equal((await a.read(gameId))?.runId, next.runId);

      await a.save(gameId, { ...next, status: 'ready', progress: 1, videoUrl: '/v.mp4' });
      const [done] = (await pool.query(`SELECT state, terminal_at IS NOT NULL AS terminal FROM jobs WHERE request_id=$1`, [next.runId])).rows;
      assert.deepEqual(done, { state: 'completed', terminal: true });
      const after = newRun();
      assert.equal((await a.begin(gameId, after)).runId, after.runId, 'a finished run does not block a new one');

      // keepAlive returns a stop function; stopping it twice is harmless.
      const stop = a.keepAlive(gameId, after.runId);
      stop();
      stop();

      await theirs.begin(gameId, newRun());
      await a.remove(gameId);
      assert.equal(await b.read(gameId), null);
      assert.notEqual(await theirs.read(gameId), null, 'removing a game removes only that person\'s trailers');
      await theirs.remove(gameId);
    } finally {
      await handle.close();
    }
  });

test('PostgreSQL trailer store: worker-render moves a recording run on to composing or fails it, once (OPEND-6533)',
  { skip: !process.env.OPENMOTION_TEST_DATABASE_URL }, async () => {
    const { createDbHandle } = await import('../../src/db/client.ts');
    const { runMigrations } = await import('../../src/db/migrate.ts');
    const { finishGameTrailerRecording } = await import('../../src/services/game-trailer-store.ts');
    const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL!;
    await runMigrations({ connectionString });
    const handle = createDbHandle({ connectionString });
    const owner = { workspaceId: randomUUID(), userId: randomUUID() };
    try {
      await handle.pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES($1,$2,$2)', [owner.userId, owner.userId]);
      await handle.pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES($1,$2,$2,$3)', [owner.workspaceId, owner.workspaceId, owner.userId]);
      const store = createPgGameTrailerStores(handle.db).forOwner(owner);
      const gameId = randomUUID();
      const run = { runId: randomUUID(), status: 'recording' as const, progress: 0, clips: [], updatedAt: new Date().toISOString() };
      await store.begin(gameId, run);
      // A write based on what was read applies only while nothing changed the run since (OPEND-6533).
      const renewed = { ...run, updatedAt: new Date(Date.parse(run.updatedAt) + 1).toISOString() };
      assert.equal(await store.replace(gameId, run, renewed), true);
      assert.equal(await store.replace(gameId, run, { ...run, progress: 0.2 }), false, 'a write based on an earlier read is refused');
      assert.equal(await finishGameTrailerRecording(handle.db, { workspaceId: owner.workspaceId, runId: run.runId }, {}), true);
      assert.equal(await store.replace(gameId, renewed, { ...renewed, updatedAt: new Date().toISOString() }), false, 'nor undoes the worker\'s write');
      assert.equal((await store.read(gameId))?.status, 'composing');
      assert.equal(await finishGameTrailerRecording(handle.db, { workspaceId: owner.workspaceId, runId: run.runId }, { error: 'late' }), false,
        'a run that is no longer recording is left as is');
      const next = { ...run, runId: randomUUID() };
      await handle.pool.query(`UPDATE jobs SET state='failed' WHERE request_id=$1`, [run.runId]);
      await store.begin(gameId, next);
      assert.equal(await finishGameTrailerRecording(handle.db, { workspaceId: randomUUID(), runId: next.runId }, {}), false, 'another workspace cannot move it');
      await finishGameTrailerRecording(handle.db, { workspaceId: owner.workspaceId, runId: next.runId }, { error: 'Recording failed: no sandbox' });
      const failed = await store.read(gameId);
      assert.equal(failed?.status, 'failed');
      assert.equal(failed?.error, 'Recording failed: no sandbox');
    } finally {
      await handle.pool.query('DELETE FROM jobs WHERE workspace_id=$1', [owner.workspaceId]).catch(() => {});
      await handle.close();
    }
  });
