# Game Cloud SDK Reference (`@opendesignai/game-sdk/cloud`)

Use this reference **only** when the game needs **OpenDesign Account Sign-In**, **Cross-Device Cloud Save**, or **Custom Conversational Analytics** on OpenDesign official share channels. Do not force cloud login or saves onto lightweight single-session arcade games unless requested.

## 1. Core Guardrails (Enforced by Static Validation Gate)

1. **Zero Login Wall:** Never block the title screen or first playable frame. Boot via `await cloud.auth.ready()`, let the player play immediately as a guest, and offer sign-in on demand (HUD button, settings, or checkpoint banner).
2. **Hydration Barrier:** Always `await cloud.auth.ready()` before calling `cloud.storage.setJson(...)` so a fresh boot never overwrites newer cloud progress with empty local state.
3. **No Loop Writes (`CLD001`):** Never call `setJson()` inside `requestAnimationFrame`, `setInterval`, `update`, `tick`, or `render`. Save only at discrete checkpoints (level clear, purchase, round end, settings change).
4. **Static Slot Keys Only (`CLD002`):** Use fixed literal slot keys (`'progress'`, `'settings'`, `'inventory'`). Never dynamically construct keys from levels, timestamps, or item IDs; per-player cap is 32 keys and per-entry cap is 256 KiB.
5. **Private by Default (`CLD003`):** Omit `visibility` on saves unless intentionally publishing read-only profile data.
6. **No Password Forms (`CLD004`):** Never render `<input type="password">` or external `<form action="http...">`. Delegate all authentication UI to `cloud.auth.signIn()`.
7. **Plain-Text Summaries (`CLD005`):** Keep `summary` plain text (`<= 120` chars, no HTML tags) so merge-conflict cards render safely.
8. **Custom Metrics Cap:** Declare at most **10** structured metrics (`metricKey`, `title`, `eventName`, `chartType: 'line' | 'funnel' | 'pie'`, optional `groupByField` / `steps`).
9. **Third-Party Export Safety:** Exports to Poki, Playgama, WeChat, and Douyin automatically degrade to local/host storage with zero outbound HTTP calls.

## 2. Canonical Integration Pattern

```js
import { createCloudClient } from '@opendesignai/game-sdk/cloud';

const cloud = createCloudClient({
  gameId: 'my-game',
  onMergeConflict: ({ localSnapshot, cloudSnapshot }) => {
    const localLvl = Number(localSnapshot?.progress?.level ?? 0);
    const cloudLvl = Number(cloudSnapshot?.progress?.level ?? 0);
    return localLvl > cloudLvl ? 'overwrite_cloud' : 'keep_cloud';
  },
});

async function boot() {
  await cloud.auth.ready(); // Never blocks first frame; hydrates cloud save if signed in
  const saved = await cloud.storage.getJson('progress', { level: 1, coins: 0 });
  startGame(saved);
}

async function onLevelComplete(state) {
  await cloud.storage.setJson('progress', state, {
    summary: `Level ${state.level} · ${state.coins} coins`,
  });
  window.OpenDesignGameSDK?.analytics?.track('level_complete', {
    level: state.level,
    coins: state.coins,
  });
}

// On-demand sign-in & shared-device sign-out (clears local save cache cleanly)
signInBtn.addEventListener('click', () => cloud.auth.signIn({ trigger: 'save_prompt' }));
signOutBtn.addEventListener('click', () => cloud.auth.signOut());
```

## 3. Declarative Custom Metrics Contract (`<= 10` per game)

When the creator asks to track gameplay questions (e.g. level drop-off, weapon pick rate, failure causes), pair `analytics.track(...)` / `analytics.trackFunnel(...)` with up to 10 structured metric declarations:

```json
[
  {
    "metricKey": "level_funnel",
    "title": "Level Progression Funnel",
    "eventName": "level_complete",
    "chartType": "funnel",
    "steps": ["level_1", "level_2", "level_3", "level_5"]
  },
  {
    "metricKey": "death_cause",
    "title": "Failure Cause Distribution",
    "eventName": "player_failed",
    "chartType": "pie",
    "groupByField": "reason"
  }
]
```

Mark `cloud: { auth, cloudSave, customAnalytics }` in `game.json` metadata when enabling these features so the Studio Preview Self-Check Bar activates automatically for the creator.
