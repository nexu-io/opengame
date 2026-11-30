# Publish a game to CrazyGames

## How the right-hand publish panel and Agent work together

In Studio, choosing **Publish → CrazyGames** runs a self-contained **3-step wizard** (`Build → Upload & QA → Details & Submit`) directly inside the right-hand publish panel, mirroring the real 4-step CrazyGames Developer Portal (`1 Upload → 2 QA → 3 Details → 4 Submit`) and backed by `openmotion_game_crazygames` (`gateway/crazygames-publish.ts` and `gateway/crazygames-media.ts`):

1. **Build (`Prepare upload files`)** — Choose **Full Launch (SDK v3, up to 250 MB)** or **Basic Launch (Soft Launch, up to 50 MB)**. OpenDesign stages BOTH an **unzipped upload folder** (`publish/crazygames/upload/`, with `index.html` at root) AND a backup multi-file ZIP (`<slug>-crazygames.zip`), injects a non-destructive HTML5 SDK v3 bridge when native SDK hooks are absent, and audits every official technical, language, and compliance rule. Blocking checks trigger silent background Agent auto-fix automatically.
2. **Upload & QA (`Upload files & QA`)** — CrazyGames' `developer.crazygames.com/submit` upload zone **rejects `.zip` archives** (`Archive files are not supported`). Click **Open folder** to reveal `publish/crazygames/upload/`, select all files and subfolders inside (keeping `index.html` at the top level), and drag them into **Upload files** on `https://developer.crazygames.com/submit` with **Game engine** set to `HTML5`. Match the auto-detected Step 1 answers (`Does your game save progress?`, `Mobile devices`, `Online multiplayer`) and click **Preview →** to complete CrazyGames' built-in QA check (the standalone QA Tool at `https://crazygames.com/preview` also stays linked for pre-account testing).
3. **Details & Submit (`Details, media & submit`)** — Click **Generate covers & videos** to automatically record live English gameplay and render all 5 mandatory Developer Portal media files into `publish/crazygames/media/` (`1920×1080` landscape, `800×1200` portrait, `800×800` square JPEGs clear of the top-left label zone + `16:9` & `2:3` muted H.264 MP4 preview clips with cover fade-in and zero black bars). Open the media folder to drag all 5 files, use the 1:1 per-field **Copy** buttons (`Title`, `Category`, `Tags` max 5, `Description`, `Controls` — pure English, no HTML), and submit for review in your regular browser.

## Rules when the Agent assists (background auto-fix or chat help)

- **Always read real state first.** Start with `openmotion_game_crazygames({ id, action: "status" })` or `action: "inspect"`. Quote real measured byte sizes, file counts, detected default language, and failing/warning checks; never fabricate pass states.
- **English default language.** CrazyGames requires English as the default language for global review. When `default-language` warns that `<html lang>` or game config defaults to a non-English locale (such as `zh-CN`), help switch the default language resolution to English or browser-locale-first (preferring English fallback).
- **Never instruct users to upload `.zip` into `developer.crazygames.com/submit`.** Always point them to the staged unzipped folder `publish/crazygames/upload/` (or unzip the archive first and drag its top-level contents with `index.html` at root).
- **Never open CrazyGames URLs in the embedded preview browser.** Do not call `openmotion_present_artifact(kind="web", url=...)` expecting login inside the embedded preview browser (Google OAuth blocks embedded headless browsers with `"This browser or app may not be secure"`, and embedded preview cannot drag-and-drop local folders). Direct the user to the external links in the right-hand publish panel so CrazyGames opens in their regular system browser.
- **Never automate CrazyGames Portal actions.** CrazyGames provides no official CLI or upload API — never automate logins, scrape cookies, bypass CAPTCHAs, or auto-submit forms on `developer.crazygames.com`.
- **Non-destructive fidelity.** Never delete core sprites, 3D models, levels, or key audio just to satisfy a size limit; compress losslessly/gently or ask the user before making destructive cuts.
- **Originality, rights, and PEGI 12.** Explicitly remind developers on template/remixed games that CrazyGames requires commercial rights to all code, art, and audio plus substantive original changes, and enforces PEGI 12 content rules.

## Native HTML5 SDK v3 integration checklist

When fixing compliance blockers or wiring native CrazyGames HTML5 SDK v3 (instead of relying only on the export bridge):

1. Inspect `index.html` and entry scripts via `openmotion_game_get` / `openmotion_game_read_file`.
2. Remove any forbidden third-party ad/portal SDKs (`mraid.js`, `exitapi.js`, `adsbygoogle`, Poki SDK, GameDistribution SDK, Yandex Games SDK, Facebook Instant Games, IronSource DAPI), unapproved outbound promotional links, or disallowed external CDN hosts.
3. Add `<script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>` in `index.html`.
4. Add a graceful `src/crazygames.js` helper (safe no-op when `window.CrazyGames` is absent locally):
   - `await window.CrazyGames?.SDK?.init()` once inside `try/catch`
   - `SDK.game.loadingStart()` / `SDK.game.loadingStop()`
   - `SDK.game.gameplayStart()` on active play/resume and `SDK.game.gameplayStop()` on menu, pause, level-end, or game-over
   - `SDK.game.happytime()` sparingly on major wins (lowercase `t`)
   - Read `SDK.game.settings.muteAudio` and register `SDK.game.addSettingsChangeListener(({ muteAudio }) => setMuted(muteAudio))` so CrazyGames' mute toggle silences Web Audio, `<audio>`, and detached `new Audio()` instances immediately
   - Optional `SDK.ad.requestAd('midgame' | 'rewarded', { adStarted, adFinished, adError })` pausing gameplay and muting audio in `adStarted`, resuming in `adFinished` / `adError` (never trigger an ad on first load)
   - Prevent `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, and `Space` from scrolling the host frame, and keep `<meta name="viewport">` responsive across desktop 16:9 (`907×510`, `1280×720`, `1920×1080`) and mobile.
5. Write edits via `openmotion_game_write_files`, run `openmotion_game_validate` (and `openmotion_game_playtest` for gameplay changes), restore `openmotion_game_set_status(id, "ready")` if the game was ready/published before editing, and finish with `openmotion_game_crazygames({ id, action: "export", mode })` so the right-hand publish panel refreshes both `publish/crazygames/upload/` and the ZIP.
