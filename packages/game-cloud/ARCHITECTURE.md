# OpenGame Cloud, Multiplayer & AI Architecture (`packages/game-cloud`)

`packages/game-cloud` is an isolated, decoupled control plane and client SDK abstraction layer that cleanly separates per-game runtime capabilities from OpenMotion's core Studio/workspace codebase.

## 1. Three-Plane Orthogonal Model

A game can enable any combination of the three capability planes independently (except Playable Ads, which lock all network surfaces to `connect-src 'none'`):

1. **Cloud Data & Auth Plane** (`manifest.provider` + `GameBridge.auth` / `db` / `functions`)
   - **Local debugging & production protocol parity**: Both `supabase-local` (isolated per-game CLI/Docker stack under `<gameDir>/backend/supabase/`) and `supabase` BYOK speak the identical GoTrue, PostgREST, and Edge Function HTTP protocol.
   - **Self-hosted / 3rd-party BaaS**: Plug in via `provider: "custom"` + `registerCloudProvider()` / `GameBridge.registerDriver()`.
2. **Multiplayer Sync Plane** (`manifest.multiplayer` + `GameBridge.rooms`)
   - Supports `supabase-realtime` (Phoenix WebSocket broadcast + presence + `002_om_game_multiplayer.sql`), `openmotion-ws` (`/rooms/:code`), `custom-ws`, and custom plugins via `GameBridge.registerRoomDriver()`.
3. **AI Inference & Metering Plane** (`manifest.ai` + `GameBridge.ai` + `AiProviderAdapter`)
   - Supports `openmotion-managed` (B2B2C creator-plan quota), `edge-proxy` (BYOK LLM key inside the game's isolated Edge Function), and `custom` gateway endpoints, extensible via `registerAiProvider()` and `GameBridge.registerAiDriver()`.

## 2. Per-Game Physical Isolation

Every project owns an isolated directory under `<gameDir>/backend/`:

```text
games/<game-id>/
├── backend/                     # Private control-plane state & infra (excluded from /play/ & publish ZIPs)
│   ├── cloud.manifest.json      # Cloud + Multiplayer + AI plane declarative config
│   └── supabase/
│       ├── config.toml          # Unique per-game project_id & disjoint local port block
│       ├── migrations/
│       │   ├── 001_om_game_core.sql
│       │   └── 002_om_game_multiplayer.sql
│       └── functions/
└── sdk/
    ├── game-config.js           # Public runtime projection written by packages/game-cloud
    └── game-bridge.js           # Unified client SDK (auth, db, functions, rooms, ai)
```

- `/play/backend/*`, `/play/supabase/*`, and `/play/.backend/*` return `404`.
- Secret scanning (`scanClientSecrets`) blocks Supabase `service_role`/`sbp_*` tokens, mini-game platform secrets, and upstream AI keys (`sk-*`, `om_ai_sk_*`, `AIza*`) from client files.

## 3. B2B2C Commercial AI Runtime Design (Creator Plan -> Player Calls)

When creators subscribe to an OpenMotion AI plan and ship AI-driven games (NPC dialogue, dynamic quests, AI judges, procedural generation, voice), end-players **never** hold creator API keys:

```text
Player Client (GameBridge.ai + GameBridge.getAuthToken())
   │  Authorization: Bearer <Player JWT>  (from GameBridge.auth / Guest or Account)
   │  X-OM-App-Id: <manifest.ai.appId>
   ▼
OpenMotion Managed AI Gateway (or Edge AI Proxy)
   ├─ 1. Verify Player JWT & Origin/AppId binding
   ├─ 2. Resolve Creator Subscription Tier & Monthly Credit Budget
   ├─ 3. Enforce Per-Player Rate Limit (perPlayerRpm) & Daily Call Quota (perPlayerDailyCalls)
   ├─ 4. Enforce Allowed Models & Max Output Tokens (maxOutputTokens)
   └─ 5. Proxy to Upstream Model & Emit Usage Ledger Event (Creator Wallet / Plan Meter)
```

### Multiplayer + AI ("AI Game Master") Composition

For shared multiplayer rooms (AI mafia/werewolf host, shared NPC boss, procedural co-op events), the room host or Edge Function calls the AI Gateway once and broadcasts the authoritative result to all connected players through `GameBridge.rooms.broadcast(...)` or `002_om_game_multiplayer.sql` state updates, avoiding duplicated $N\times$ token burn.

## 4. Compatibility Matrix

| Scenario | Cloud DB | Multiplayer | AI Plane | Playable Ad | Notes |
| --- | --- | --- | --- | --- | --- |
| Offline Playable Ad | `none` | `false` | `false` | `true` | CSP `connect-src 'none'`; any enabled plane fails compliance with HTTP 409 |
| AI-Only Single-Player Game | `none` | `false` | `openmotion-managed` / `custom` | `false` | CSP allows AI Gateway origin cleanly even with Cloud DB disabled |
| Full-Stack Single-Player Game | `supabase-local` / `supabase` | `false` | optional | `false` | Single Supabase protocol across local & remote + optional `GameBridge.ai` |
| Multiplayer + Full-Stack + AI GM | `supabase-local` / `supabase` / `custom` | `true` | `true` | `false` | `GameBridge.auth` JWT authenticates both DB RLS and `GameBridge.ai` / `GameBridge.rooms` |

## 5. Phased Implementation Roadmap

- **Current Phase (Abstraction & Contracts)**: `shared/game-contract.ts`, `shared/game-tools.ts`, `packages/game-cloud/{contract,ai-registry,isolation,index,http}.ts`, and `sdk/game-bridge.js` define all configuration schemas, security/CSP composition, secret scanners, server provider registries, and `GameBridge.ai` + `MockAiDriver` seams.
- **Next Phase (Managed AI Gateway & Billing)**: Implement `ManagedAiGatewayDriver` + OpenDesign plan metering service (`issuePlayerGrant`, usage ledger, Studio Plan/Quota tab in `GameCloudPanel.tsx`).
