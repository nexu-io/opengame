import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { GAME_RECEIPT_CONFLICT, GAME_SAVE_CONFLICT } from '../../src/contracts/game-store.ts';
import { createPgGameStores } from '../../src/services/game-stores.ts';

test('PostgreSQL game store: games per person, exactly-once receipts and one delivery per game at a time',
  { skip: !process.env.OPENMOTION_TEST_DATABASE_URL }, async () => {
    const { createDbHandle } = await import('../../src/db/client.ts');
    const { runMigrations } = await import('../../src/db/migrate.ts');
    const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL!;
    await runMigrations({ connectionString });
    const handle = createDbHandle({ connectionString });
    const owner = { workspaceId: randomUUID(), userId: randomUUID() };
    const other = { workspaceId: owner.workspaceId, userId: randomUUID() };
    const { pool } = handle;
    try {
      for (const user of [owner.userId, other.userId]) {
        await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES($1,$2,$2)', [user, user]);
      }
      await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES($1,$2,$2,$3)', [owner.workspaceId, owner.workspaceId, owner.userId]);
      // Two replicas share the database.
      const a = createPgGameStores(handle.db).forOwner(owner);
      const b = createPgGameStores(handle.db).forOwner(owner);
      const theirs = createPgGameStores(handle.db).forOwner(other);

      // Games are kept per person; the same game ID may belong to two people.
      const gameId = randomUUID();
      await a.place({ id: gameId, title: 'Mine' }, '/unused');
      await theirs.place({ id: gameId, title: 'Theirs' }, '/unused');
      await assert.rejects(b.place({ id: gameId, title: 'Again' }, '/unused'), 'a game is placed once');
      assert.deepEqual(await b.read(gameId), { id: gameId, title: 'Mine' });
      assert.deepEqual(await b.ids(), [gameId]);
      assert.deepEqual(await createPgGameStores(handle.db).ownersOf(gameId),
        [owner, other].sort((x, y) => x.userId.localeCompare(y.userId)));

      // A save based on an older read is refused, so two replicas do not overwrite each other's changes.
      const readByA = (await a.read(gameId))!, readByB = (await b.read(gameId))!;
      await a.save({ ...readByA, status: 'ready' }, readByA);
      await assert.rejects(b.save({ ...readByB, title: 'Stale' }, readByB), { code: GAME_SAVE_CONFLICT });
      await a.save({ ...readByA, status: 'ready', title: 'Again' }, readByA);
      assert.deepEqual(await b.read(gameId), { id: gameId, title: 'Again', status: 'ready' }, 'a save counts as a read of what it saved');
      await b.save({ id: gameId, title: 'Renamed', unicode: 'a\u0000b' });
      assert.deepEqual(await a.read(gameId), { id: gameId, title: 'Renamed', unicode: 'ab' }, 'text jsonb refuses is cleaned');
      assert.equal((await theirs.read(gameId))?.title, 'Theirs');
      await a.remove(gameId);
      assert.equal(await b.read(gameId), null);
      await assert.rejects(b.save({ id: gameId, title: 'Back' }), { code: 'ENOENT' }, 'saving does not bring a deleted game back');
      await a.remove(gameId);
      assert.deepEqual(await createPgGameStores(handle.db).ownersOf(gameId), [other]);

      // A request key records one intent; another request under the same key is refused.
      const key = 'a'.repeat(64);
      const created = randomUUID();
      const intent = { fingerprint: 'f1', gameId: created, shelfRequestId: 'shelf-1' };
      assert.equal(await a.readIntent(key), undefined);
      assert.deepEqual(await a.installIntent(key, intent), intent);
      assert.deepEqual(await b.installIntent(key, { ...intent, shelfRequestId: 'other' }), intent, 'the recorded intent wins');
      await assert.rejects(b.installIntent(key, { ...intent, fingerprint: 'f2' }), { code: GAME_RECEIPT_CONFLICT });
      assert.equal(await theirs.readIntent(key), undefined, 'request keys are per person');
      const [receipt] = (await pool.query(
        `SELECT state, expires_at = 'infinity'::timestamptz AS forever FROM idempotency_receipts WHERE workspace_id = $1 AND request_id = $2`,
        [owner.workspaceId, key],
      )).rows;
      assert.deepEqual(receipt, { state: 'pending', forever: true }, 'a game receipt does not expire');

      // Two attempts complete concurrently: one completion and its game are recorded, both see the winner.
      const attempt = (attemptId: string) => ({ ...intent, attemptId, result: { attemptId } });
      const [first, second] = await Promise.all([
        a.complete(key, attempt('x'), { id: created, title: 'From x' }, '/unused'),
        b.complete(key, attempt('y'), { id: created, title: 'From y' }, '/unused'),
      ]);
      assert.deepEqual(first, second);
      assert.equal((await a.read(created))?.title, `From ${first.attemptId}`);
      assert.deepEqual(await b.readCompletion(key), first);
      assert.deepEqual(await b.settle(key, first), await a.read(created));
      await a.remove(created);
      assert.equal(await b.settle(key, first), null, 'a completed game deleted since is reported missing');
      assert.deepEqual(await a.complete(key, attempt('z'), { id: created, title: 'From z' }, '/unused'), first);
      assert.equal(await a.read(created), null, 'a completed receipt does not record its game again');

      // A completion keeps a game already kept under its ID.
      const kept = randomUUID();
      const keptKey = 'b'.repeat(64);
      await a.place({ id: kept, title: 'Earlier' }, '/unused');
      await a.installIntent(keptKey, { fingerprint: 'k', gameId: kept });
      await a.complete(keptKey, { fingerprint: 'k', gameId: kept, attemptId: 'k1' }, { id: kept, title: 'Later' }, '/unused');
      assert.equal((await a.read(kept))?.title, 'Earlier');

      // Deliveries of one game wait for each other; another game's delivery does not wait.
      const order: string[] = [];
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const firstDelivery = a.withDeliveryLock(kept, async () => { order.push('first:start'); await held; order.push('first:end'); });
      await new Promise(resolve => setTimeout(resolve, 50));
      const secondDelivery = b.withDeliveryLock(kept, async () => { order.push('second'); });
      await b.withDeliveryLock(created, async () => { order.push('other game'); });
      await new Promise(resolve => setTimeout(resolve, 50));
      release();
      await Promise.all([firstDelivery, secondDelivery]);
      assert.deepEqual(order, ['first:start', 'other game', 'first:end', 'second']);
      assert.equal(await a.withDeliveryLock(kept, async () => 'result'), 'result');

      // A delivery's reads and saves use the connection holding its lock: one connection is enough for it.
      const single = createDbHandle({ connectionString, max: 1, connectionTimeoutMs: 2_000 });
      try {
        const store = createPgGameStores(single.db).forOwner(owner);
        const delivered = await store.withDeliveryLock(kept, async () => {
          const game = (await store.read(kept))!;
          await store.save({ ...game, shelfFiles: 'digest' }, game);
          return store.read(kept);
        });
        assert.equal(delivered?.shelfFiles, 'digest');
        assert.equal((await a.read(kept))?.shelfFiles, 'digest', 'the save is committed with the lock');
      } finally {
        await single.close();
      }

      // A pending intent installed outside withDeliveryLock survives a rolled-back lock transaction so another replica
      // can take over and complete the same first-attempt brief (OPEND-6677).
      const turnGameId = randomUUID();
      const turnKey = 'c'.repeat(64);
      const durable = await a.installIntent(turnKey, {
        fingerprint: 'turn-fp',
        gameId: turnGameId,
        callerRequestId: 'req-first',
        turnTitle: 'First Attempt',
      });
      await assert.rejects(
        a.withDeliveryLock(turnGameId, async () => {
          throw new Error('simulated failure after Shelf createProject');
        }),
        /simulated failure after Shelf createProject/,
      );
      assert.equal((await b.readIntent(turnKey))?.turnTitle, 'First Attempt', 'pre-lock pending intent survives lock rollback');
      await b.withDeliveryLock(turnGameId, async () => {
        const intent = await b.installIntent(turnKey, {
          fingerprint: 'turn-fp',
          gameId: turnGameId,
          callerRequestId: 'req-second',
          turnTitle: 'Second Attempt',
        });
        assert.equal(intent.callerRequestId, durable.callerRequestId);
        assert.equal(intent.turnTitle, 'First Attempt');
        await b.complete(turnKey, { ...intent, attemptId: 'att-1' }, { id: turnGameId, title: 'First Attempt' }, '/unused');
      });
      assert.equal((await a.readCompletion(turnKey))?.callerRequestId, 'req-first');
      assert.equal((await a.read(turnGameId))?.title, 'First Attempt');
    } finally {
      await handle.close();
    }
  });
