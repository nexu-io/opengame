import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { and, eq, isNotNull, isNull, ne, or, lt, gte, sql, type SQL } from 'drizzle-orm';
import {
  PILOT_TURN_HOLD_TTL_MS,
  parseStoredPilotGrant,
  type PilotTurnOwner,
  type PilotTurnStore,
  type PilotTurnStores,
  type StoredPilotGrant,
} from '../contracts/pilot-turns.ts';
import type { Database } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { agentTurns } from '../db/schema/agent-turns.ts';
import type { AppConfig } from '../infra/config.ts';
import { openSecret, sealSecret, secretBoxKey } from '../infra/secret-box.ts';

/** Heartbeats older than this belong to a process that is gone. Compared with the database clock. */
const staleBefore = sql`now() - make_interval(secs => ${Math.ceil(PILOT_TURN_HOLD_TTL_MS / 1000)}::int)`;

/** This process's name as a turn holder; the conversation store checks it before a turn's save. */
export const PROCESS_TURN_HOLDER = `${hostname().replaceAll('#', '_')}:${process.pid}:${randomUUID()}`;

/** Encodes an optional per-turn monotonic fencing token into the `agent_turns.holder` value. */
export function turnHolderValue(holder: string, token?: boolean | string): string {
  return typeof token === 'string' && token.length > 0 ? `${holder}#${token}` : holder;
}

type GrantKeyConfig = Pick<AppConfig, 'PILOT_GRANT_ENCRYPTION_KEY' | 'AUTH_MODE' | 'ALLOW_INSECURE_DEV_AUTH' | 'NODE_ENV'>;

/**
 * Keeps every person's turn holds and Pilot grants in `agent_turns` (OPEND-6399), so a turn left by one API
 * replica is seen and picked up by another. `holder` names this process; tests pass one per simulated process.
 */
export function createPgPilotTurnStores(
  db: Database,
  config: GrantKeyConfig,
  options: { holder?: string } = {},
): PilotTurnStores {
  const key = secretBoxKey(config.PILOT_GRANT_ENCRYPTION_KEY, config, 'opengame-dev-only-pilot-grant-key');
  if (!key) throw new Error('PILOT_GRANT_ENCRYPTION_KEY is required to keep cloud turns in PostgreSQL');
  const holder = options.holder ?? PROCESS_TURN_HOLDER;
  if (holder.includes('#')) throw new Error('Turn holder name must not contain "#"');

  return {
    forOwner(owner: PilotTurnOwner): PilotTurnStore {
      const row = (chatId: string): SQL => and(
        eq(agentTurns.workspaceId, owner.workspaceId),
        eq(agentTurns.userId, owner.userId),
        eq(agentTurns.chatId, chatId),
      )!;
      const aad = (chatId: string) => ['pilot-grant', 1, owner.workspaceId, owner.userId, chatId];
      // A row lives only while a process holds the turn or a grant is saved.
      const prune = (chatId: string) =>
        db.delete(agentTurns).where(and(row(chatId), isNull(agentTurns.holder), isNull(agentTurns.grantId)));

      return {
        async hold(chatId, token) {
          const effectiveHolder = turnHolderValue(holder, token);
          const held = await db
            .insert(agentTurns)
            .values(asInsert(agentTurns, { ...owner, chatId, holder: effectiveHolder, heartbeatAt: sql`now()`, updatedAt: sql`now()` }))
            .onConflictDoUpdate({
              target: [agentTurns.workspaceId, agentTurns.userId, agentTurns.chatId],
              set: asUpdate(agentTurns, { holder: effectiveHolder, heartbeatAt: sql`now()`, updatedAt: sql`now()` }),
              setWhere: or(
                isNull(agentTurns.holder),
                eq(agentTurns.holder, effectiveHolder),
                isNull(agentTurns.heartbeatAt),
                lt(agentTurns.heartbeatAt, staleBefore),
              ),
            })
            .returning({ chatId: agentTurns.chatId });
          return held.length > 0;
        },

        async release(chatId, token) {
          const matchHolder = typeof token === 'string' && token.length > 0
            ? eq(agentTurns.holder, turnHolderValue(holder, token))
            : sql`split_part(${agentTurns.holder}, '#', 1) = ${holder}`;
          await db
            .update(agentTurns)
            .set(asUpdate(agentTurns, { holder: null, heartbeatAt: null, updatedAt: sql`now()` }))
            .where(and(row(chatId), matchHolder));
          await prune(chatId);
        },

        async heldElsewhere(chatId, token) {
          const otherHolder = typeof token === 'string' && token.length > 0
            ? ne(agentTurns.holder, turnHolderValue(holder, token))
            : sql`split_part(${agentTurns.holder}, '#', 1) <> ${holder}`;
          const rows = await db
            .select({ chatId: agentTurns.chatId })
            .from(agentTurns)
            .where(and(row(chatId), isNotNull(agentTurns.holder), otherHolder, gte(agentTurns.heartbeatAt, staleBefore)));
          return rows.length > 0;
        },

        async readGrant(chatId) {
          const [found] = await db
            .select({ sealed: agentTurns.grantSealed })
            .from(agentTurns)
            .where(row(chatId));
          if (!found?.sealed) return null;
          try {
            return parseStoredPilotGrant(JSON.parse(openSecret(key, found.sealed, aad(chatId)).toString('utf8')));
          } catch {
            // Sealed with another key: this process cannot use the grant, and callers leave the row to a replica
            // with the right key. The warning names a key that differs between replicas or was replaced.
            console.warn('[agent-turns] A stored Pilot grant could not be opened; check PILOT_GRANT_ENCRYPTION_KEY', { chatId });
            throw new Error('PILOT_GRANT_UNREADABLE');
          }
        },

        async saveGrant(chatId, stored: StoredPilotGrant, token) {
          // Only the process holding the turn keeps its grant: one that lost the hold must not replace the grant
          // the turn's new holder uses.
          const effectiveHolder = turnHolderValue(holder, token);
          const grant = { grantId: stored.grant.id, grantSealed: sealSecret(key, JSON.stringify(stored), aad(chatId)) };
          const saved = await db
            .update(agentTurns)
            .set(asUpdate(agentTurns, { ...grant, updatedAt: sql`now()` }))
            .where(and(row(chatId), eq(agentTurns.holder, effectiveHolder)))
            .returning({ chatId: agentTurns.chatId });
          return saved.length > 0;
        },

        async removeGrant(chatId, grantId) {
          await db
            .update(agentTurns)
            .set(asUpdate(agentTurns, { grantId: null, grantSealed: null, updatedAt: sql`now()` }))
            .where(and(row(chatId), eq(agentTurns.grantId, grantId)));
          await prune(chatId);
        },

        async listGrants() {
          const rows = await db
            .select({ chatId: agentTurns.chatId })
            .from(agentTurns)
            .where(and(
              eq(agentTurns.workspaceId, owner.workspaceId),
              eq(agentTurns.userId, owner.userId),
              isNotNull(agentTurns.grantId),
            ));
          return rows.map(item => item.chatId);
        },
      };
    },

    async listDetached() {
      // A process that stopped between taking a hold and saving a grant leaves a row nothing else removes.
      await db.delete(agentTurns).where(and(isNull(agentTurns.grantId), lt(agentTurns.heartbeatAt, staleBefore)));
      return db
        .selectDistinct({ workspaceId: agentTurns.workspaceId, userId: agentTurns.userId })
        .from(agentTurns)
        .where(and(
          isNotNull(agentTurns.grantId),
          or(isNull(agentTurns.holder), isNull(agentTurns.heartbeatAt), lt(agentTurns.heartbeatAt, staleBefore)),
        ));
    },
  };
}
