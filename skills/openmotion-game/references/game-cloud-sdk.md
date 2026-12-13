# Game Cloud SDK Reference (`@opendesignai/game-sdk/cloud`, OPEND-6750)

Use this reference ONLY when the game needs **OpenDesign Account Sign-In**, **Cross-Device Cloud Save**, or **Custom Conversational Analytics** on OpenDesign official share channels. Do NOT force cloud capabilities onto lightweight single-session games.

## Core Rules (Pre-Publish Static Gate Enforced)
- **Zero Login Wall**: Never block title screen or first playable frame. Boot via `await cloud.auth.ready()`, play immediately, and expose sign-in on demand.
- **Hydration Barrier**: Always await `cloud.auth.ready()` before calling `cloud.storage.setJson()`.
- **No Loop Writes (`CLD001`)**: Never call `setJson()` inside `requestAnimationFrame`, `setInterval`, `update`, `tick`, or `render`. Save only on checkpoints (level clear, purchase, round end).
- **Static Slot Keys Only (`CLD002`)**: Use fixed literal keys (`'progress'`, `'settings'`, `'inventory'`). Never generate dynamic keys; per-player cap is 32 keys and per-entry cap is 256 KiB.
- **Private by Default (`CLD003`)**: Omit `visibility` unless intentionally publishing public read-only profile data.
- **No Password Forms (`CLD004`)**: Never render `<input type="password">` or external `<form action="http...">`. Delegate all login UI to `cloud.auth.signIn()`.
- **Plain-Text Summaries (`CLD005`)**: Keep `summary` plain text (`<= 120` chars, no HTML).
- **Custom Metrics Cap**: Declare at most **10** structured metrics (`metricKey`, `title`, `eventName`, `chartType: 'line' | 'funnel' | 'pie'`, optional `groupByField`/`steps`).
- **Third-Party Export Safety**: Exports to Poki, Playgama, WeChat, and Douyin automatically degrade to local/host storage with zero outbound HTTP calls.

## Canonical Integration Template

See `packages/opengame-sdk/llms.txt` for copy-pasteable TypeScript templates covering:
1. Guest-first boot + on-demand `signIn()` + shared-device `signOut()`
2. Cross-device `setJson()` + `onMergeConflict()` auto-merge by highest progress
3. Custom events (`sdk.analytics.track` / `trackFunnel`) + declarative custom metric JSON (`<= 10` items)
