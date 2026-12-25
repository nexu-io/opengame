# Game turn recovery v1

This protocol covers cloud Game conversations backed by Pilot. A task is one started turn in a conversation. Queued messages acquire a task when execution starts. Media generation, rendering, uploads and previews keep their existing APIs. Neither a gateway nor a browser owns the durable task state.

## Enablement and routing

The API setting `APP_GAME_TASK_RESUME_ENABLED` defaults to false. The hosted Studio client requires the build setting `VITE_GAME_TASK_RESUME_ENABLED=1`. Apply the schema before enabling any API writer. Both settings are independent. The older EventSource protocol remains available to all clients.

| Browser mode | Browser prefix | Prefix received by Game | Internal handler |
| --- | --- | --- | --- |
| Standalone, gateway state 100 | `/cloud-api` | `/cloud-api` unchanged | `/api` |
| Mounted Game, state 101 | `/api/game` | `/cloud-api` via the gateway's mounted route | `/api` |

The host API builds the mounted browser path. The cloud bridge binds the authenticated owner. The server normalizes the upstream path internally. Append the paths below to the relevant prefix. Preserve query parameters, the Last-Event-ID request header, the X-Game-Task-Resume response header and the streaming response body.

## Requests

Use the normal authenticated Game session and origin checks. POST requests use JSON. Each subscription and snapshot requires read access to the workspace and an exact match on workspace, user, conversation and task. Browser sessions and membership are checked against the database again on task reads and periodically during an open stream.

| Method | Path | Contract |
| --- | --- | --- |
| POST | `/super-agent/chats?taskResume=1` | Send `{"intent":"game","requestId":"turn-1","turn":{"requestId":"turn-1","text":"Build a game"}}`. Reuse the same ID at both levels. |
| POST | `/super-agent/chats/{chatId}/turn?taskResume=1` | Send the turn object. A new user action gets a fresh requestId. |
| GET | `/super-agent/chats/{chatId}/events?taskId={taskId}` | Accept text/event-stream and send Last-Event-ID with the last applied sequence, initially 0. |
| GET | `/super-agent/chats/{chatId}?taskId={taskId}` | Accept application/json. Read a snapshot without a cursor. |
| POST | `/super-agent/chats/{chatId}/stop` | Send `{}` to cancel the current turn. Do not retry a stale stop after a new turn starts. |

The create response keeps `conversation` and `turnStarted`. A negotiated start returns a top-level `taskId` equal to the turn requestId. URL-encode this identifier on reads. The query parameter negotiates creation because a mounted gateway can filter custom request headers. Retry an ambiguous response with the original request ID and turn. A new receipt hashes recursively sorted object keys and preserves array order and value types. Different content conflicts. For a legacy receipt, replay the original serialization. Its digest alone cannot recover an arbitrary earlier key order. The first create derives the chat identifier from requestId. Each chat stores durable turn receipts. The upstream Pilot input uses the existing `og-turn:<chatId>:<requestId>` key. Billing deduplication depends on the upstream honoring that key.

## Events and snapshots

A successful v1 read includes `X-Game-Task-Resume: 1` and the `no-store` cache directive. Match cache directives individually regardless of case or order. A proxy may add `private` or `no-transform`. A task event carries the same JSON as a snapshot. The following example uses an abbreviated conversation.

```text
id: 7
event: task
data: {"taskId":"turn-1","seq":7,"terminal":true,"conversation":{"id":"11111111-1111-4111-8111-111111111111","state":"idle","messages":[]}}

```

A sequence starts at 1 and increases by one per committed display snapshot. Transient legacy patches have no task sequence. Heartbeat comments and reset events do not advance it. The cursor is an unsigned decimal safe integer without leading zeros. Apply only complete, consecutive frames for the active task and conversation. Advance the cursor after the application callback succeeds. Ignore duplicates. A terminal state is idle, failed or cancelled. Running and waiting are nonterminal.

PostgreSQL commits the chat version, task head and event together under existing version and lease checks. Each read page observes one committed head and its ordered events. Successive pages continue strictly after the cursor, including events committed during replay. The window holds at most 256 events from the last 24 hours. Reads enforce age immediately and writes remove expired rows in batches. The last snapshot and receipt for each task live until chat deletion. Later turns cannot overwrite an earlier terminal snapshot.

| Result | Reader action |
| --- | --- |
| 204 | The terminal sequence was already reached. Read the snapshot if needed. |
| 409 CURSOR_GAP or 410 CURSOR_EXPIRED | Replace local state with the snapshot. Resume after its seq if still running. |
| Unnumbered `event: reset` with a JSON code, malformed frame or sequence gap | Read the snapshot as above. |
| 400, 401, 403 or 404 | Stop. Invalid cursor syntax, lost access or a missing task cannot be repaired by reconnecting. |
| Disconnect, incomplete final frame or 5xx | Retry the read with jittered exponential backoff capped at 30 seconds. Never recreate the task to reconnect. |
| Success without v1 negotiation | Return to the legacy chat stream. |

Account changes and unmounts abort reads and discard the in-memory cursor. Disconnecting an observer does not cancel the task. Old clients without a task cursor continue to get the original chat and chat-patch stream. If a legacy writer advances the conversation without recording a task event, newer readers fall back to that stream. Intermediate updates from the legacy writer cannot be replayed.

## Migration order

**Merge and enablement remain blocked.** The active journal ends at `0033_library_quota_ledger`. The [0034 draft](../../src/db/pending/0034_game_task_resume.sql) stays outside the migration directory. Neither API nor Studio requires the task tables with the defaults. The draft number is provisional. Recheck the next available index and timestamp before activation, and update the guard and tests together if another migration lands first.

Main reconciles legacy workspace and site histories. Its shared sequence begins at 0030. When the Game migration is registered, the migration entry point checks this sequence and the applied records under the migration lock before asking Drizzle to advance. Drizzle skips timestamps at or below its watermark, so a missing prerequisite needs separate review even if no new SQL would run. The guard never repairs a database.

| Journal index | SQL file | Timestamp |
| --- | --- | --- |
| 30 | `0030_auth_session_lineage.sql` | 1798185600000 |
| 31 | `0031_studio_products.sql` | 1798272000000 |
| 32 | `0032_reconcile_workspace_library_shards.sql` | 1798358400000 |
| 33 | `0033_library_quota_ledger.sql` | 1798444800000 |
| 34 (test copy only) | `0034_game_task_resume.sql` | 1798531200000 |

Run `node --test tests/cloud/db-migrations-contract.test.ts` with `OPENMOTION_TEST_DATABASE_URL` pointing to a disposable local PostgreSQL instance. The migration tests stage the pending file in a temporary copy for fresh installs, upgrades, retries and invalid histories. The replica suites use local Docker images `postgres:16` and `redis:7-alpine` and the `waitfor` command. Run `node --test tests/game-task-resume/{recovery,client,shutdown}.mjs` in Bash. The legacy shutdown case uses the active journal alone.
