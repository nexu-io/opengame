# CrazyGames Publishing & SDK v3 Guide

Use this reference when preparing, adapting, validating, or packaging an OpenGame HTML5 project for **CrazyGames** (`developer.crazygames.com`), covering both **Basic Launch** (SDK-free soft launch) and **Full Launch** (CrazyGames SDK v3 monetization).

Official documentation (verified 2026-12-02):

- Technical requirements & upload limits: <https://docs.crazygames.com/requirements/technical/>
- Launch stages (Basic vs Full Launch): <https://docs.crazygames.com/publishing/launch-stages/>
- HTML5 SDK v3 guide: <https://docs.crazygames.com/sdk/html5-v3/>
- QA Preview Tool: <https://www.crazygames.com/preview>
- Developer Portal: <https://developer.crazygames.com/>

## Basic Launch vs Full Launch

| Dimension | Basic Launch (Soft Test) | Full Launch (Monetized Global Release) |
| --- | --- | --- |
| Purpose | 7–21 day traffic evaluation (auto-completes after ≥7 days and 500+ plays) | Permanent global catalog release after CrazyGames QA approval |
| CrazyGames SDK v3 | **Optional** (ship clean HTML5 build immediately) | **Mandatory** (`init`, lifecycle hooks, settings mute sync, video ads) |
| Monetization | Ads disabled by platform during test | Midgame & rewarded video ads enabled (optional IAP via Xsolla) |
| Max total ZIP size | **≤ 50 MB** (strict limit without SDK) | **≤ 250 MB** total (initial download **≤ 50 MB**, **≤ 20 MB** for mobile homepage) |
| Max file count | **≤ 1,500 files** | **≤ 1,500 files** |

## Technical & Package Requirements

1. **Root `index.html` layout:** Place `index.html` directly at the ZIP archive root (not wrapped inside a top-level subdirectory).
2. **Relative paths only:** All HTML, CSS, JS, JSON, image, audio, and 3D asset references must resolve cleanly inside the unzipped root (`./_shared-assets/...`, `./assets/...`). Never leave leading-slash host paths (`/assets/...`) or Studio URLs (`/motion-api/assets/...`, `/motion-api/games/.../play/...`, `localhost`, `127.0.0.1`).
3. **Build from `/export`, never raw files:** Studio's CrazyGames package builder (and manual CLI packaging) must fetch `/motion-api/games/:id/export` so workspace library media are bundled under `_shared-assets/` and Studio URLs are rewritten automatically. Remove export-injected local-run helpers (`serve.mjs`, `Start-Mac.command`, `Start-Windows.bat`, `PLAY-README.txt`) unless the game itself ships a file at that path in `/files`, and exclude Studio metadata (`game.json`, `publish/`, `design/`, `trailer/`, `wechat-minigame/`, `assets/playtests/`).
4. **No competing portal links or broken offline behavior:** Remove outbound links/logos pointing to other web portals, avoid blocking alerts (`alert`/`confirm`/`prompt`), and ensure audio starts only after a player gesture.

## CrazyGames SDK v3 Integration Recipe

Add the official v3 SDK script inside `<head>` of `index.html` (before game boot modules):

```html
<script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>
```

Notice SDK v3 method updates compared to legacy v2:

- Use `window.CrazyGames.SDK.game.loadingStart()` and `loadingStop()` (legacy `sdkGameLoadingStart` / `sdkGameLoadingStop` are retired).
- `await window.CrazyGames.SDK.init()` is asynchronous and **must resolve** before calling any SDK module.
- `window.CrazyGames.SDK.ad.requestAd(type, callbacks)` uses callback objects (`{ adStarted, adFinished, adError }`) rather than returning a Promise.
- Respect `window.CrazyGames.SDK.environment` (`'crazygames'`, `'local'`, `'disabled'`). When running inside OpenGame Studio preview or under `'disabled'`, wrap SDK calls defensively so the game stays playable without throwing.

### Copy-Paste Ready Wrapper (`cgSdk.js`)

Create a self-contained helper module and connect it to the game's audio mixer, pause state, and ad triggers:

```js
// cgSdk.js — Defensive CrazyGames HTML5 SDK v3 bridge
let initialized = false;
let platformMuted = false;
let userMuted = false;
let onAudioState = () => {};
let onPauseState = () => {};

function syncMute() {
  onAudioState(platformMuted || userMuted);
}

export function setUserMuted(muted) {
  userMuted = Boolean(muted);
  syncMute();
}

export function isEffectiveMuted() {
  return platformMuted || userMuted;
}

export function isPlatformMuteForced() {
  return platformMuted;
}

function getSdk() {
  return window.CrazyGames?.SDK ?? null;
}

function isSdkUsable() {
  const sdk = getSdk();
  return Boolean(sdk && initialized && sdk.environment !== 'disabled');
}

export async function initCrazyGames({ setMuted, setPaused } = {}) {
  if (typeof setMuted === 'function') onAudioState = setMuted;
  if (typeof setPaused === 'function') onPauseState = setPaused;

  const sdk = getSdk();
  if (!sdk || sdk.environment === 'disabled') {
    syncMute();
    return false;
  }
  try {
    await sdk.init();
    initialized = true;
    platformMuted = Boolean(sdk.game?.settings?.muteAudio);
    syncMute();
    sdk.game?.addSettingsChangeListener?.((next) => {
      platformMuted = Boolean(next?.muteAudio);
      syncMute();
    });
    return true;
  } catch {
    initialized = false;
    syncMute();
    return false;
  }
}

export function notifyLoadingStart() {
  if (!isSdkUsable()) return;
  try { getSdk().game.loadingStart(); } catch {}
}

export function notifyLoadingStop() {
  if (!isSdkUsable()) return;
  try { getSdk().game.loadingStop(); } catch {}
}

export function notifyGameplayStart() {
  if (!isSdkUsable()) return;
  try { getSdk().game.gameplayStart(); } catch {}
}

export function notifyGameplayStop() {
  if (!isSdkUsable()) return;
  try { getSdk().game.gameplayStop(); } catch {}
}

export function triggerHappyTime() {
  if (!isSdkUsable()) return;
  try { getSdk().game.happytime(); } catch {}
}

export async function checkAdblock() {
  if (!isSdkUsable()) return false;
  try {
    return Boolean(await getSdk().ad.hasAdblock());
  } catch {
    return false;
  }
}

export function showMidgameAd(onDone) {
  const sdk = getSdk();
  if (!isSdkUsable() || typeof sdk?.ad?.requestAd !== 'function') {
    onDone?.();
    return;
  }
  let finished = false;
  const resume = () => {
    if (finished) return;
    finished = true;
    onPauseState(false);
    syncMute();
    onDone?.();
  };
  try {
    sdk.ad.requestAd('midgame', {
      adStarted: () => {
        onPauseState(true);
        onAudioState(true);
      },
      adFinished: resume,
      adError: resume,
    });
  } catch {
    resume();
  }
}

export function showRewardedAd({ onReward, onUnavailable } = {}) {
  const sdk = getSdk();
  if (!isSdkUsable() || typeof sdk?.ad?.requestAd !== 'function') {
    onUnavailable?.('sdk_disabled');
    return;
  }
  let settled = false;
  const finish = (rewarded, reason) => {
    if (settled) return;
    settled = true;
    onPauseState(false);
    syncMute();
    if (rewarded) onReward?.();
    else onUnavailable?.(reason ?? 'ad_error');
  };
  try {
    sdk.ad.requestAd('rewarded', {
      adStarted: () => {
        onPauseState(true);
        onAudioState(true);
      },
      adFinished: () => finish(true),
      adError: (_err, data) => finish(false, data?.reason ?? 'unfilled'),
    });
  } catch {
    finish(false, 'exception');
  }
}
```

### Mandatory Lifecycle & QA Redlines

- **Mute priority:** `platformMuted` (`SDK.game.settings.muteAudio`) always overrides the game's internal sound toggle. If the portal sets `muteAudio = true`, the game stays silent even if the player taps an in-game unmute button.
- **Pause & silence during ads:** Inside `adStarted`, pause both game simulation/timers and all Web Audio / `<audio>` channels immediately; restore inside both `adFinished` and `adError`.
- **AdBlock graceful degradation:** Never lock gameplay, show blocking modals, or throw uncaught rejections when `hasAdblock()` is `true` or `requestAd` triggers `adError` (`reason: "unfilled"`). Rewarded ad buttons should fail softly (e.g., show a brief toast that ads are currently unavailable) while core gameplay continues.
- **Accurate `gameplayStart` / `gameplayStop`:** Fire `gameplayStart()` only when interactive play actually starts or resumes (not on splash logos or main menus), and fire `gameplayStop()` on pause, menus, level end screens, and game over. Keep `happytime()` reserved for major wins or high scores.

## QA Tool Verification & Portal Checklist

Before submitting at `developer.crazygames.com`:

1. Test locally with CrazyGames preview query flags: append `?useLocalSdk=true` (forces simulated ad overlays on non-localhost setups) and `?muteAudio=true` (verifies host mute priority).
2. Upload the built `<slug>-crazygames.zip` to <https://www.crazygames.com/preview> (QA Tool) and verify:
   - Loads cleanly with zero 404s or mixed-content errors.
   - Initial download stays ≤ 50 MB (target ≤ 20 MB for mobile homepage eligibility).
   - Gameplay hooks (`loadingStart`/`loadingStop`, `gameplayStart`/`gameplayStop`) fire at the expected moments in QA event logs.
   - Midgame & rewarded ad simulations mute audio, pause simulation, and recover cleanly on `adError`.
3. Prepare store metadata in English (game title, concise description, tags, controls list, cover/thumbnail artwork, and gameplay preview video/screenshots as requested in Developer Portal).

## Agent Execution Workflow

When the user selects **CrazyGames** in the publish panel or asks to adapt/package a game for CrazyGames:

1. **Inspect current project:** Call `openmotion_game_get` and `openmotion_game_read_file` on `index.html` and primary JS entry modules to see whether `crazygames-sdk-v3.js` / `CrazyGames.SDK` is already integrated, and verify size/orientation/title metadata.
2. **Determine launch target (if ambiguous):**
   - If the user asks for **Basic Launch** (quick test, no ads), keep the game SDK-free (unless already integrated) and check that total export stays ≤ 50 MB.
   - If the user asks to **integrate SDK v3 / Full Launch** (or clicked the SDK v3 Agent assist action), proceed directly to wire `crazygames-sdk-v3.js` + the defensive `cgSdk.js` wrapper into `index.html`, audio controller, pause loop, `gameplayStart`/`gameplayStop`, and natural midgame/rewarded ad spots.
3. **Edit & verify in Studio:** Write minimal clean changes with `openmotion_game_write_files`, keep `/motion-api/assets/.../media` URLs as untouched whole literals, run `openmotion_game_validate` and one `openmotion_game_playtest` confirming zero console/runtime errors, working audio mute toggle, and playable win/loss/restart flow. Restore status via `openmotion_game_set_status("ready")` if any files changed, and ensure `openmotion_game_update_meta` has clean English title/description.
4. **Build & audit the CrazyGames ZIP:**
   - Studio's right-hand Publish panel builds `<slug>-crazygames.zip` from `/motion-api/games/<gameId>/export`, strips export-only launchers (`serve.mjs`, `Start-Mac.command`, `Start-Windows.bat`, `PLAY-README.txt`) when absent from `/files`, and reports structured checks (root `index.html`, unresolved Studio URLs, file count ≤ 1,500, size vs 50 MB / 250 MB, SDK v3 readiness).
   - Note that `/motion-api/games/:id/export` currently caps bundles at 64 MiB (`413`); if hit, compress heavy images/audio/models non-destructively rather than stripping core gameplay assets or falling back to raw `/files`.
5. **Hand off clearly to the user:** Report the exact check results (Basic Launch ready vs Full Launch SDK v3 verified, archive size, file count), direct the user to download `<slug>-crazygames.zip` from the right-hand panel, test it in `https://www.crazygames.com/preview`, and upload/submit in `https://developer.crazygames.com/` (never fabricate portal upload or login actions).
