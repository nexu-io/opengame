import { sql, type SQL } from 'drizzle-orm';
import type { ConversationOwner, GameTaskStore, StoredChat } from '../contracts/agent-conversations.ts';
import type { Database, DbTransaction } from '../db/client.ts';

const WINDOW = 256;
const alive = sql`created_at > statement_timestamp() - interval '24 hours'`;

/** Caller already holds the versioned agent_chats row and, for a running turn, its fenced lease. */
export async function appendGameTask(
  tx: DbTransaction, owner: ConversationOwner, chatId: string, version: number,
  taskId: string, hash: string, terminal: boolean, display: SQL,
) {
  const key = sql`${owner.workspaceId}, ${owner.userId}, ${chatId}, ${taskId}`;
  // An edit after completion must never replace the final frame or reopen the receipt.
  await tx.execute(sql`
    WITH saved AS (
      INSERT INTO game_tasks (workspace_id,user_id,chat_id,task_id,input_hash,chat_version,seq,terminal,snapshot)
      VALUES (${key}, ${hash}, ${version}, 1, ${terminal}, ${display})
      ON CONFLICT (workspace_id,user_id,chat_id,task_id) DO UPDATE SET
        seq = game_tasks.seq + 1, terminal = excluded.terminal,
        chat_version = excluded.chat_version, snapshot = excluded.snapshot
      WHERE NOT game_tasks.terminal AND game_tasks.input_hash = excluded.input_hash
      RETURNING seq, snapshot
    ), trimmed AS (
      DELETE FROM game_task_events WHERE (workspace_id,user_id,chat_id,task_id) = (${key})
        AND seq <= (SELECT seq FROM saved) - ${WINDOW}
    )
    INSERT INTO game_task_events (workspace_id,user_id,chat_id,task_id,seq,snapshot)
    SELECT ${key}, seq, snapshot FROM saved
  `);
  // Reclaim expired frames from inactive conversations too, in bounded batches across writers.
  await tx.execute(sql`
    DELETE FROM game_task_events WHERE ctid IN (
      SELECT ctid FROM game_task_events WHERE NOT (${alive})
      ORDER BY created_at LIMIT 64 FOR UPDATE SKIP LOCKED
    )
  `);
}

export function gameTaskStore(db: Database, owner: ConversationOwner): GameTaskStore {
  const key = (chat: string, task: string) => sql`(workspace_id,user_id,chat_id,task_id) =
    (${owner.workspaceId},${owner.userId},${chat},${task})`;
  const source = sql`game_tasks t JOIN agent_chats c USING (workspace_id,user_id,chat_id)`;
  const stale = sql`NOT t.terminal AND t.chat_version <> c.version`;
  return {
    async receipt(chat, task) {
      const result = await db.execute<{ input_hash: string }>(sql`
        SELECT input_hash FROM game_tasks WHERE ${key(chat, task)}`);
      return result.rows[0]?.input_hash;
    },
    async snapshot(chat, taskId) {
      const { rows: [row] } = await db.execute<{
        seq: number; terminal: boolean; snapshot: StoredChat; stale: boolean;
      }>(sql`SELECT seq, terminal, snapshot, ${stale} AS stale FROM ${source} WHERE ${key(chat, taskId)}`);
      if (!row || row.stale) return row ? 'legacy' : null;
      return { taskId, seq: row.seq, terminal: row.terminal, conversation: row.snapshot };
    },
    async page(chat, taskId, after) {
      // A single statement sees one MVCC snapshot even as a concurrent writer trims the window.
      const scope = key(chat, taskId);
      const { rows } = await db.execute<{
        head: number; terminal: boolean; first: number; stale: boolean; seq: number | null; snapshot: StoredChat;
      }>(sql`
        SELECT h.*, e.seq, e.snapshot FROM (
          SELECT t.seq AS head, t.terminal, ${stale} AS stale,
            COALESCE((SELECT min(seq) FROM game_task_events WHERE ${scope} AND ${alive}), t.seq + 1) AS first
          FROM ${source} WHERE ${scope}
        ) h LEFT JOIN (
          SELECT seq, snapshot FROM game_task_events WHERE ${scope} AND ${alive} AND seq > ${after}::bigint
          ORDER BY seq LIMIT 8
        ) e ON true ORDER BY e.seq
      `);
      const row = rows[0];
      if (!row || row.stale) return row ? 'legacy' : null;
      return {
        seq: row.head, terminal: row.terminal, first: row.first,
        events: rows.flatMap(event => event.seq === null ? [] : [{
          taskId, seq: event.seq, terminal: event.seq === row.head && row.terminal, conversation: event.snapshot,
        }]),
      };
    },
  };
}
