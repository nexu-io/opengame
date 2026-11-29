# Full-Stack & Multiplayer-Ready Cloud Games (Isolated Supabase + Extensible Bridge)

Use this guide whenever a game project enables `fullstack: true` or requires player authentication, persistent cloud saves, verified leaderboards, server-side anti-cheat, or multiplayer realtime rooms.

## 1. Per-Game Isolation & Single-Protocol Architecture

- **Strict per-game isolation (`<gameDir>/backend/`)**: Every full-stack game owns its isolated backend directory (`backend/cloud.manifest.json`, `backend/supabase/config.toml` with unique per-game `project_id` and disjoint local ports, `backend/supabase/migrations/001_om_game_core.sql`, `backend/supabase/migrations/002_om_game_multiplayer.sql`, and `backend/supabase/functions/*/index.ts`). Nothing is shared between different game projects or OpenMotion's main codebase, and `backend/` is automatically excluded from player `/play/` static serving and publish bundles.
- **Single-protocol parity (Local Supabase -> Remote Cloud -> Custom Cloud)**: Both local debugging (`provider: "supabase-local"`, managed per game via Supabase CLI + Docker) and remote production (`provider: "supabase"` BYOK) speak the exact same Supabase HTTP/Postgres/GoTrue/Realtime/Edge-Function protocol. You can also connect a custom HTTP/WebSocket backend (`provider: "custom"`) or plug in custom drivers via `GameBridge.registerDriver(...)` / `GameBridge.registerRoomDriver(...)`.
- **Playable Ads are strictly offline**: `playableAd: true` and `targetPlatform: "playable"` forbid any network requests (`connect-src 'none'`) and are mutually exclusive with `fullstack: true`. Never add `sdk/game-bridge.js` network calls or auth/leaderboard modals inside a Playable Ad.

## 2. Unified `GameBridge` SDK (`sdk/game-bridge.js`)

Never scatter raw `fetch()`, `wx.login()`, or `FBInstant.*` calls across gameplay code. Route all backend and multiplayer room interactions through `sdk/game-bridge.js`:

- **Auth (`GameBridge.auth` / top-level aliases — Guest-First Lossless Upgrade)**:
  1. On boot, call `await GameBridge.restoreSession()` then `await GameBridge.ensureSession()` so players enter gameplay immediately without a blocking login wall (handle network errors gracefully when local Supabase is stopped).
  2. Offer an optional Account modal where guests can upgrade via `await GameBridge.upgradeGuest({ email, password, nickname })` — keeping the exact same `user.id`, saves, and leaderboard history.
  3. Existing accounts sign in with `await GameBridge.signIn({ email, password })` or create a new account with `await GameBridge.signUp({ email, password, nickname })`.
  4. Mini-game platforms (`wechat`, `tiktok`, `meta`) exchange platform login codes through `await GameBridge.exchangePlatformAuth({ code, platform, nickname })`.
- **Cloud Saves (`GameBridge.db` — Optimistic Concurrency)**:
  - Load with `await GameBridge.loadSave(slot = 'default')`.
  - Save at checkpoints or run end with `await GameBridge.syncSave({ level, coins, payload })`. `GameBridge` automatically checks `revision` and surfaces `409 SAVE_CONFLICT` cleanly.
- **Anti-Cheat Run Tickets & Leaderboard (`GameBridge.functions`)**:
  - Call `await GameBridge.startRun()` at round start to mint a one-time server `runId` and seed.
  - At round end, call `await GameBridge.submitScore(score, { board })` to verify run ownership, elapsed duration, and score rate before updating `leaderboard_scores`.
  - Fetch rankings via `await GameBridge.leaderboard(20, 'main')`.
- **Multiplayer & Realtime Rooms (`GameBridge.rooms`)**:
  - Unified API across `supabase-realtime` (Phoenix Channels + `002_om_game_multiplayer.sql`), `openmotion-ws` (`/rooms/:code`), and `custom-ws` (or plugins via `GameBridge.registerRoomDriver`):
  - `createRoom({ code, maxPlayers })`, `joinRoom(code)`, `sendInput(action)`, `broadcast(event, payload)`, `startMatch()`, `onState(cb)`, `onPresence(cb)`, `onEvent(cb)`, `leaveRoom()`.

## 3. Core Database & Multiplayer Schema (`backend/supabase/migrations/`)

- `001_om_game_core.sql` (`player_profiles`, `game_saves`, `game_runs`, `leaderboard_scores`) with row-level security (`auth.uid()` owner isolation).
- `002_om_game_multiplayer.sql` (`game_rooms`, `game_room_players`) with authenticated read, host-only updates, and `supabase_realtime` publication enabled.

## 4. Configuration & Security Boundaries

- Configure provider (`supabase-local` | `supabase` | `custom` | `none`), `authProviders`, `capabilities`, `antiCheat` thresholds, `custom` endpoints, and `multiplayer` (`enabled`, `transport`, `maxPlayers`, `roomServerUrl`) via `openmotion_game_update_meta({ id, backend })`.
- Write client files, `backend/supabase/migrations/*.sql`, and `backend/supabase/functions/**/*.ts` via `openmotion_game_write_files`.
- **Never** place `service_role`, `sb_secret_`, `WX_APP_SECRET`, `FB_APP_SECRET`, or `TT_CLIENT_SECRET` in client files (`index.html`, `client.js`, `sdk/game-config.js`, `sdk/game-bridge.js`). `openmotion_game_validate` blocks leaked secrets automatically.

## 5. Human-in-the-Loop (HITL) Conversational Cloud Setup & CLI/MCP Operations

Every game's Cloud backend exposes both a **CLI** (`npm run cloud -- <command> --game <id>`) and an **MCP** endpoint (`/motion-api/games/<id>/backend/mcp` or `npm run cloud:mcp -- --game <id>`) supporting `status`, `enable`, `config`, `push`, `db tables`, `db sql`, `db policies`, `users list`, `storage`, `functions invoke`, `ai`, `secrets`, and `os`.

1. **Always ground answers in live local config + repo visual setup docs + current online UI before guiding**:
   - Before answering any Database, Auth, Storage, Edge Function, or Supabase setup question, ALWAYS inspect the project's live Cloud config & tables first (`npm run cloud -- status --game <id>` and `npm run cloud -- db tables --game <id>`, or MCP `cloud_status` / `cloud_db_tables`) AND read this workflow reference (`game-fullstack.md`) plus the illustrated repository setup guide (`docs/supabase-cloud-setup.md` / `docs/supabase-cloud-setup.zh-CN.md` with annotated UI maps in `docs/images/supabase-cloud/`).
   - When guiding external provider console actions (Supabase, etc.), use web search when available so button names, key formats, and dashboard paths match the live 2026 UI.
2. **Opt-in Enable via conversation**: When the user asks to enable Cloud or clicks **Enable** on a Cloud module (`Database`, `Users`, `Storage`, `AI`, `Edge functions`), enable the requested capabilities (`openmotion_game_update_meta` or `npm run cloud -- enable --game <id>`), wire `sdk/game-bridge.js` + UI in the game, and confirm the module is ready so the user can inspect it immediately in the right-side **Cloud** panel.
3. **Operate conversationally after Enable**: Once enabled, perform schema updates, SQL queries (`db sql`), RLS checks (`db policies`), function tests (`functions invoke`), storage setup, and secret management directly through CLI/MCP + game file edits instead of asking the user to run manual terminal commands.
4. **Foolproof 2026 Supabase Cloud Onboarding & Computer-Use Co-Pilot Runbook (NEVER send users to dry API docs as the primary link)**:
   - When guiding a user inside Supabase Dashboard (2026 layout), match exact live landmarks — **do NOT refer to outdated left-sidebar text labels that are collapsed**:
     - **Sign in / Projects Console**: `https://supabase.com/dashboard/projects`
     - **Fastest 60s path (Green `Connect` button → `.env.local`)**: In Supabase Project Home, click the top-bar green **`Connect`** button (`https://supabase.com/dashboard/project/<ref>?showConnect=true`) → keep **`Framework`** selected → Step 2 **Add files → `.env.local`** → click **Copy**. (Also shown under the project title: `Project URL` with a **`Copy`** button.)
     - **Paste once in OpenDesign**: Open `[Cloud → Settings](studio://cloud/settings)`, choose **`Supabase (Remote BYOK)`**, paste the whole `.env.local` block into **Quick paste `.env.local`** and click **Auto-fill** — both `Supabase Project URL` and `Supabase Publishable / Anon Key` (`sb_publishable_...` or legacy `eyJ...`) fill automatically, and secret keys (`sb_secret_` / `service_role`) are rejected safely. Then click **Save Connection**.
     - **Exact fallback sidebar landmarks** (if looking in settings): bottom-left **⚙️ Gear icon** is **Project Settings** → `Data API` (`.../settings/api`) and `API Keys` (`.../settings/api-keys`); **3rd icon `>_`** from the top of the left sidebar is **SQL Editor** (`.../sql/new`); **top-right Avatar → Account Preferences → Access Tokens** (`https://supabase.com/dashboard/account/tokens`) generates an optional `sbp_...` token for 1-click **Push to Supabase**, built-in **SQL editor**, and live **RLS policies**.
   - **Browser / Computer-Use Co-Pilot**: Offer to open `https://supabase.com/dashboard/projects` directly in Studio's built-in Browser tab (or assist via browser/computer-use tools when available, keeping login/2FA and token confirmation in the user's hands) using those exact landmarks. Link the illustrated guide (`docs/supabase-cloud-setup.zh-CN.md` / `docs/supabase-cloud-setup.md`) when the user wants visual reference.
   - **One step per turn & self-contained SQL**: Show a concise 3-step roadmap first, then guide **only the current step** with exact console clicks + `[Cloud → Settings](studio://cloud/settings)` / `[Cloud → SQL Editor](studio://cloud/database?subpage=sql-editor)` / `[Cloud → Database](studio://cloud/database)` deep links. Never tell users to tack on manual `grant` SQL lines — `backend/supabase/migrations/001_om_game_core.sql` already includes full RLS policies and `GRANT` statements. End every step with one clear next action (e.g., click **Save Connection**, then **Refresh (`↻`)** to verify live tables).
