import { hostname } from 'node:os';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { JobState } from '../contracts/jobs.ts';
import type { GameTrailerStore, GameTrailerStoresByOwner, StoredGameTrailer } from '../contracts/game-media.ts';
import type { GameOwner } from '../contracts/game-store.ts';
import type { Database } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { jobs } from '../db/schema/jobs.ts';
import { jsonbText } from './agent-conversations.ts';

/** How often a replica marks the trailers it is running as worked on. */
export const TRAILER_HEARTBEAT_MS = 30_000;
/** An unfinished trailer nobody marked for this long was left by a replica that stopped. */
export const TRAILER_STALE_MS = 4 * TRAILER_HEARTBEAT_MS;

const KIND = 'game_trailer';
const jsonb = (value: unknown): SQL => sql`${jsonbText(value)}::jsonb`;
// Times are the database's, so replicas whose clocks differ agree on whether a run is still renewed.
const dbNow = sql`now()`;
const fresh = sql`${jobs.updatedAt} > now() - make_interval(secs => ${TRAILER_STALE_MS / 1000})`;

function jobState(status: StoredGameTrailer['status']): JobState {
  return status === 'ready' ? 'completed' : status === 'failed' ? 'failed' : 'running';
}

function stateFields(trailer: StoredGameTrailer) {
  return {
    state: jobState(trailer.status),
    stage: trailer.status,
    // The record's progress is 0–1; the column, like every other job's, is a 0–100 percentage.
    progress: Math.round(Math.min(1, Math.max(0, trailer.progress ?? 0)) * 100),
    errorMessage: trailer.error ?? null,
    updatedAt: dbNow,
    ...(trailer.status === 'ready' || trailer.status === 'failed' ? { terminalAt: dbNow } : {}),
  };
}

/**
 * Keeps trailer progress in the `jobs` table (kind `game_trailer`, OPEND-6399), one row per run, so every API replica
 * shows the same trailer and finds one left by a replica that stopped. The run ID is the row's request ID; the record
 * the studio reads is its result. A running replica renews the row's `updated_at`; without that renewal the run is
 * reported as interrupted.
 */
export function createPgGameTrailerStores(db: Database, options: { workerId?: string } = {}): GameTrailerStoresByOwner {
  const workerId = options.workerId ?? `${hostname()}:${process.pid}`;
  return {
    forOwner(owner: GameOwner): GameTrailerStore {
      const gameRows = (gameId: string): SQL => and(
        eq(jobs.workspaceId, owner.workspaceId),
        eq(jobs.kind, KIND),
        sql`${jobs.inputPayload}->>'userId' = ${owner.userId}`,
        sql`${jobs.inputPayload}->>'gameId' = ${gameId}`,
      )!;
      const runRow = (gameId: string, runId: string): SQL => and(gameRows(gameId), eq(jobs.requestId, runId))!;
      const latest = async (executor: Pick<Database, 'select'>, gameId: string) => {
        const [row] = await executor
          .select({ result: jobs.resultJson, state: jobs.state, fresh: sql<boolean>`${fresh}` })
          .from(jobs)
          .where(gameRows(gameId))
          .orderBy(desc(jobs.createdAt))
          .limit(1);
        return row;
      };
      return {
        async read(gameId) {
          return ((await latest(db, gameId))?.result as StoredGameTrailer | null | undefined) ?? null;
        },
        async begin(gameId, trailer) {
          return db.transaction(async tx => {
            // One start at a time per game, across replicas.
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`game-trailer:${owner.workspaceId}:${owner.userId}:${gameId}`}, 0))`);
            const current = await latest(tx, gameId);
            if (current?.state === 'running' && current.fresh) return current.result as StoredGameTrailer;
            // Runs nobody renews any more were left by a replica that stopped.
            await tx.update(jobs)
              .set(asUpdate(jobs, { state: 'failed', errorMessage: 'Trailer interrupted by a service restart.', updatedAt: dbNow, terminalAt: dbNow }))
              .where(and(gameRows(gameId), eq(jobs.state, 'running')));
            await tx.insert(jobs).values(asInsert(jobs, {
              ...stateFields(trailer),
              workspaceId: owner.workspaceId,
              kind: KIND,
              requestId: trailer.runId,
              workerId,
              inputPayload: jsonb({ userId: owner.userId, gameId }),
              resultJson: jsonb(trailer),
              startedAt: dbNow,
            }));
            return trailer;
          });
        },
        async save(gameId, trailer) {
          await db
            .update(jobs)
            .set(asUpdate(jobs, { ...stateFields(trailer), resultJson: jsonb(trailer) }))
            // A finished or interrupted run stays so.
            .where(and(runRow(gameId, trailer.runId), eq(jobs.state, 'running')));
        },
        async replace(gameId, expected, next) {
          const rows = await db
            .update(jobs)
            .set(asUpdate(jobs, { ...stateFields(next), resultJson: jsonb(next) }))
            .where(and(
              runRow(gameId, expected.runId),
              eq(jobs.state, 'running'),
              sql`${jobs.resultJson}->>'updatedAt' = ${expected.updatedAt}`,
            ))
            .returning({ id: jobs.id });
          return rows.length > 0;
        },
        async ownerAlive(gameId, trailer) {
          const row = await latest(db, gameId);
          return (row?.result as StoredGameTrailer | null | undefined)?.runId === trailer.runId && Boolean(row?.fresh);
        },
        keepAlive(gameId, runId) {
          const timer = setInterval(() => {
            void db
              .update(jobs)
              .set(asUpdate(jobs, { updatedAt: dbNow }))
              .where(and(runRow(gameId, runId), eq(jobs.state, 'running')))
              .catch(error => console.warn('[game-trailers] Could not renew a running trailer', { error: (error as Error)?.message }));
          }, TRAILER_HEARTBEAT_MS);
          timer.unref();
          return () => clearInterval(timer);
        },
        async remove(gameId) {
          await db.delete(jobs).where(gameRows(gameId));
        },
      };
    },
  };
}

/**
 * Records the end of a trailer run's recording step from `worker-render`, which knows the run but not its owner
 * (OPEND-6533): the run moves on to composing, or fails with `error`. A run that is no longer recording is left as is.
 */
export async function finishGameTrailerRecording(
  db: Database,
  run: { workspaceId: string; runId: string },
  outcome: { error?: string },
): Promise<boolean> {
  const patch = outcome.error === undefined
    ? { status: 'composing' as const, progress: 0.4 }
    : { status: 'failed' as const, error: outcome.error.slice(0, 2000) };
  const updatedAt = new Date().toISOString();
  const rows = await db
    .update(jobs)
    .set(asUpdate(jobs, {
      ...stateFields({ runId: run.runId, ...patch, updatedAt }),
      resultJson: sql`${jobs.resultJson} || ${jsonb({ ...patch, updatedAt })}`,
    }))
    .where(and(
      eq(jobs.workspaceId, run.workspaceId),
      eq(jobs.kind, KIND),
      eq(jobs.requestId, run.runId),
      eq(jobs.state, 'running'),
      sql`${jobs.resultJson}->>'status' = 'recording'`,
    ))
    .returning({ id: jobs.id });
  return rows.length > 0;
}
