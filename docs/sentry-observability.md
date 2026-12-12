# Web Sentry Observability & SourceMap Guide

OpenMotion cloud deployments provide opt-in Web error monitoring and browser performance tracing through the standalone internal package [`packages/observability`](../packages/observability/README.md) (`@openmotion/observability`).

## 1. Architecture & Open-Source Boundaries

- **Decoupled from `@openmotion/tracking`**: `tracking/` remains a zero-dependency, closed-schema product analytics package; `@openmotion/observability` owns engineering stability and APM signals.
- **Default-off & zero-cost when unconfigured**:
  - No DSN, organization slug, or internal endpoint is hardcoded in the repository.
  - When `SENTRY_WEB_DSN` is unset, `api` injects no bootstrap script into Studio HTML and `@openmotion/observability/browser` never dynamically imports `@sentry/react` (zero extra JS downloaded, zero outbound requests).
- **Pure OSI dependency tree**:
  - Only `@sentry/react` (MIT) is in root `devDependencies` (never installed into `prod-base` Node containers via `npm ci --omit=dev`).
  - Deterministic Debug ID injection is implemented directly in [`packages/observability/vite.ts`](../packages/observability/vite.ts) with zero external build-plugin dependencies; SourceMap upload is performed externally in release CI via `sentry-cli` so no non-OSI CLI package enters `package-lock.json`.
- **Privacy & preview isolation**:
  - Sentry v11 automatic PII collection (`userInfo`, `cookies`, `httpHeaders`, `httpBodies`, `urlQueryParams`) is explicitly disabled.
  - Only opaque IDs (`user.id`, `workspace_id`, `project_id`) are attached — never emails, display names, or session cookies.
  - `beforeSend` / `beforeSendTransaction` / `beforeBreadcrumb` redact `preview_token`, S3 `X-Amz-*` signatures, OAuth `code`/`state`, tokens, and emails, and strip `request.cookies` / `request.data`.
  - By default, Studio propagates trace headers on same-origin `/api/`, `/motion-api/` and `/cloud-api/` business requests (`/cloud-api/` carries Super Agent and the other migrated API groups). Asset delivery routes that can redirect to presigned storage are excluded under all three prefixes, even with custom propagation targets, so audio, thumbnails, and downloads do not send trace headers to the bucket. This covers the render and export `view`, `download` and `file` routes. The Super Agent conversation stream uses `EventSource`, which carries no trace header.
  - Untrusted project previews on `PREVIEW_PUBLIC_ORIGIN` never receive the Studio bootstrap script and errors originating from `PREVIEW_PUBLIC_ORIGIN` or `/api/projects/*/preview` are dropped.

---

## 2. Prerequisites in Sentry

1. Create a **React / Browser** project in Sentry (SaaS `sentry.io` or self-hosted Sentry / GlitchTip).
2. Collect the **public DSN** from **Project Settings → Client Keys (DSN)**:
   ```text
   https://<public-key>@<sentry-host>/<project-id>
   ```
3. For SourceMap upload in release CI/CD (kept exclusively in CI secrets, never in Git or container runtime env):
   - `SENTRY_ORG`: Organization slug.
   - `SENTRY_PROJECT`: Project slug.
   - `SENTRY_AUTH_TOKEN`: Organization or user auth token with `project:releases` and `org:read` scopes.
   - `SENTRY_URL` *(optional, self-hosted only)*: Base URL of your Sentry instance (e.g. `https://sentry.example.com`).

---

## 3. Runtime Configuration (Web Reporting)

Studio is built once into a container image and configured at runtime via environment variables on the `api` service (never baked as `VITE_*` variables). All keys are validated by [`src/infra/config.ts`](../src/infra/config.ts):

| Variable | Default | Purpose |
| --- | --- | --- |
| `SENTRY_WEB_DSN` | *(empty — disabled)* | Public Sentry DSN (`https://...`, or loopback `http://127.0.0.1:...` for local ingestion mocks). |
| `SENTRY_ENVIRONMENT` | `NODE_ENV` | Sentry environment tag (`production`, `staging`, `development`, etc.). |
| `SENTRY_RELEASE` | `openmotion@<version>` | Release tag attached to events. Should match the release passed when uploading SourceMaps. |
| `SENTRY_TRACES_SAMPLE_RATE` | `0.1` | Browser performance trace sample rate (`0` to `1`). Set `0` to disable performance tracing while keeping error reporting. |

### Local Development (`npm run dev`)

Add temporary local overrides to `.env.development` (never commit real DSNs):

```bash
SENTRY_WEB_DSN=https://<public-key>@<sentry-host>/<project-id>
SENTRY_ENVIRONMENT=development
SENTRY_RELEASE=openmotion@local-dev
SENTRY_TRACES_SAMPLE_RATE=1
```

### Local Docker Compose (`deploy/docker-compose.services.yml`)

Copy `deploy/services.env.example` to `deploy/.env.services` and set the `SENTRY_WEB_*` variables (`api` only; never passed to `worker-render`):

```bash
cp deploy/services.env.example deploy/.env.services
# Edit deploy/.env.services and set SENTRY_WEB_DSN, SENTRY_ENVIRONMENT, SENTRY_RELEASE, SENTRY_TRACES_SAMPLE_RATE
docker compose --env-file deploy/.env.services -f deploy/docker-compose.services.yml up -d
```

### Cloud Kubernetes (`deploy/k8s/`)

Set the values in [`deploy/k8s/configmap.yaml`](../deploy/k8s/configmap.yaml) (already mapped onto `openmotion-api` with `optional: true` in [`deploy/k8s/api-deployment.yaml`](../deploy/k8s/api-deployment.yaml)):

```yaml
  SENTRY_WEB_DSN: "https://<public-key>@<sentry-host>/<project-id>"
  SENTRY_ENVIRONMENT: "production"
  SENTRY_RELEASE: "openmotion@<release-tag-or-sha>"
  SENTRY_TRACES_SAMPLE_RATE: "0.1"
```

---

## 4. SourceMap Build & Upload

Production containers never ship `.map` files (`deploy/Dockerfile.services` strips `*.map` from `prod-base`, and `src/entrypoints/api.ts` returns `404` for `*.map` whenever `NODE_ENV=production`).

When built with `STUDIO_SOURCEMAP=hidden` (or `SENTRY_DEBUG_IDS=true`), [`packages/observability/vite.ts`](../packages/observability/vite.ts) emits hidden `.js.map` files without `//# sourceMappingURL=` comments and appends deterministic TC39/Sentry Debug IDs to both `.js` chunks and `.js.map` files. Because Debug IDs are deterministic from chunk content, the `api` image and exported sourcemaps share identical Debug IDs.

### Option A: Docker Multi-Target Release Build (Recommended for Cloud CI)

Export `OPENGAME_NPM_REGISTRY` as described in the [cloud build prerequisites](../deploy/services.md#prerequisites).

Build the production `api` image with hidden sourcemaps + Debug IDs (`.map` files are automatically stripped from the final `api` image), then export the matching `studio-sourcemaps` artifacts from the shared BuildKit cache and upload with `sentry-cli`:

```bash
SHA="$(git rev-parse --short HEAD)"
IMAGE_TAG="openmotion-${SHA}"
SENTRY_RELEASE="openmotion@${SHA}"

# 1. Build & push production api image (contains JS with Debug IDs, zero .map files)
docker buildx build \
  -f deploy/Dockerfile.services \
  --target api \
  --secret id=npm_registry,env=OPENGAME_NPM_REGISTRY \
  --build-arg STUDIO_SOURCEMAP=hidden \
  -t "ghcr.io/nexu-io/openmotion-api:${IMAGE_TAG}" \
  .

# 2. Export the matching hidden .js + .js.map files from the same build cache
docker buildx build \
  -f deploy/Dockerfile.services \
  --target studio-sourcemaps \
  --secret id=npm_registry,env=OPENGAME_NPM_REGISTRY \
  --build-arg STUDIO_SOURCEMAP=hidden \
  --output type=local,dest=./dist/studio-sourcemaps \
  .

# 3. Upload SourceMaps to Sentry (Debug IDs are already embedded; no `inject` step needed)
sentry-cli sourcemaps upload \
  --org "$SENTRY_ORG" \
  --project "$SENTRY_PROJECT" \
  --release "$SENTRY_RELEASE" \
  --url-prefix "~/editor-assets" \
  ./dist/studio-sourcemaps

# 4. Remove temporary exported maps from CI runner
rm -rf ./dist/studio-sourcemaps
```

> For self-hosted Sentry, pass `--url "$SENTRY_URL"` (or export `SENTRY_URL`).

### Option B: Direct Node Build + Upload

```bash
RELEASE="openmotion@$(git rev-parse --short HEAD)"

STUDIO_SOURCEMAP=hidden npm run build:studio

sentry-cli sourcemaps upload \
  --org "$SENTRY_ORG" \
  --project "$SENTRY_PROJECT" \
  --release "$RELEASE" \
  --url-prefix "~/editor-assets" \
  studio/build/editor-assets

find studio/build -type f -name '*.map' -delete
```

---

## 5. What Signals Are Captured

### Errors & Crash Boundaries
- Unhandled `window` errors and unhandled Promise rejections (including early-boot errors buffered while the lazy Sentry chunk downloads).
- React ErrorBoundary crashes via `StudioErrorBoundary` (`error_boundary: StudioErrorBoundary` + `componentStack`).
- Page and Settings render failures caught by `RouteErrorBoundary` and `SettingsSurfaceBoundary`, which recover in place. Their events carry `error_boundary` and a `route` tag on that event only, so later events are not attributed to a boundary that already recovered. They are sent with strict privacy (below), because a render error can quote what the person typed.
- Their browser diagnostics (`route_error`, `settings_error`) name the error type only, such as `TypeError`, with the React component stack; a type that is not a known class (see below) is named `Error`. The diagnostic ZIP therefore shows no error text for these two crashes; the recovery page still shows it. Known gap: the recovery page's shared `ErrorNotice` still records an `operation_error` diagnostic with the message, as other diagnostic kinds do; removing message text from all diagnostics sent to the server is a follow-up.
- React 19 root `onUncaughtError` / `onRecoverableError` (intentionally omitting `onCaughtError` to prevent duplicate ErrorBoundary reports).
- Per-session cap of **50** error events to prevent runaway render loops from exhausting quota.

### Strict Privacy Events
Reports passed with `strictPrivacy` (the two boundaries above and every Super Agent failure report) are redacted in `beforeSend`, after the Lens sanitization:
- `route` tag, `transaction` and `request.url`: the route pattern of the page, such as `/agent/:chatId` or `/settings/:section`, resolved from Studio's route table at the moment of the error; `(unresolved)` if no pattern matches. The page path and query are never sent; request headers keep `User-Agent` only.
- Thrown values that are not an `Error` (a string, number or plain object) are reported as an `Error` whose message names only the kind, such as `Non-Error value thrown (string)`, live and when replayed from the boot buffer.
- Exception types: kept only for known classes (the ECMAScript and DOM error names, `ChunkLoadError`, `UnhandledRejection`, `SuperAgentFailure`, and Sentry's `React ErrorBoundary <type>` wrapper of these); any other type becomes `Error`, because `Error.name` can be set from data.
- Exception values: replaced by `[redacted]`, except engine messages reduced to their fixed wording with every name replaced, such as `Cannot read properties of undefined (reading [property])`, `[expression] is not a function`, `Can't find variable: [name]` or `Maximum call stack size exceeded` (a property name can be what the person typed); the number of a minified React error; and the fixed wording of a lazy chunk load failure without its URL.
- Stack frames: only the file, `lineno`, `colno` and `in_app`; function names (a method name can come from data), source lines and other frame fields are dropped, as is the wrapped handler named in `mechanism.data`. The file is named as follows, query removed: a built Studio asset (`/editor-assets/<name>-<8-character hash>.js` or `.css`, on the page origin or a CDN) keeps its URL, so source maps still resolve by file, line and column; any other same-origin script becomes `<origin>/*`, because its path may be dynamic; any other same-origin file (an inline script names the page) becomes the route pattern; a file on another origin becomes `<external>`; `blob:`, `data:` and other non-HTTP files keep only the scheme; engine markers such as `<anonymous>` stay; anything else becomes `<redacted>`. Debug ID images (`debug_meta.images[].code_file`) follow the same rules.
- Breadcrumbs: only `type`, `category`, `level`, `timestamp` and `event_id`, plus the HTTP method and status of requests, and the route patterns a navigation went from and to. A same-origin request URL under `/api`, `/cloud-api` or `/motion-api` is matched against the known route templates (listed in `packages/observability/browser.ts`) and sent as the template with every parameter as `*`, for example `/cloud-api/super-agent/chats/*/queue/*/send`; everything after `/files/`, `/preview/` or another file-path route is one `*`, so a file named `draft` or `preview` reads `/api/projects/*/files/*`. A path that matches no template keeps only its prefix and a known first word, such as `/motion-api/games/*`, or only its prefix, such as `/motion-api/*`. `/editor-assets/…` and the telemetry endpoint `/t/…` become `/editor-assets/*` and `/t/*`; other same-origin paths and requests to other origins carry no URL. Breadcrumb messages (console lines, earlier events, clicked elements) and other data are dropped.
- Tags and extras set by the caller are kept as given.

### Super Agent Failure Reports
The Super Agent page reports failures the server cannot see as handled `SuperAgentFailure` events (`area: super_agent`), grouped by `['super-agent', <failure>, <error code>]`:

| `super_agent_failure` | When | Level |
| --- | --- | --- |
| `send_failed` | A send, steer, queue or send-queued-now request fails (`AbortError` excluded). | `warning` for 4xx, otherwise `error` |
| `stream_reconnect_exhausted` | Reopening the conversation stream backs off to its 30-second cap (`retry_budget`), or stops on 401/403/404 (`access_lost`). Once per outage; retrying continues. | `error` |
| `turn_failed` | The conversation on screen changes to `failed` while it is open. Conversations already failed when opened are not reported. | `error` |
| `preview_load_failed` | The signed game preview URL cannot be resolved, or the game reports a failed startup or does not start within 120 seconds. Once per preview URL or frame. | `error` |
| `stream_stalled` | A running turn (not waiting for approval) streams no change for 60 seconds. Once per turn; never after the turn ends. | `warning` |

- Tags: `super_agent_failure`, `super_agent_error_code`, `super_agent_stage`, `super_agent_engine`, `http_status`, `conversation_id`, `turn_id`, `route`. For a failed send, `turn_id` is the send's request ID, from which the server derives the turn.
- `super_agent_error_code` is one of a fixed list: the turn codes such as `TIMEOUT` or `MODEL_ERROR`, the Super Agent API codes such as `MODEL_LOCKED` or `PILOT_UNAVAILABLE`, `http_<status>`, `network_error`, `turn_limit`, `no_progress`, `retry_budget`, `access_lost`, `startup_failed`, `startup_timeout` or `unknown`. Any other code becomes `unrecognized`, in the tag and in the grouping key; add new API codes to the list in `studio/src/super-agent/superAgentObservability.ts`.
- Extras: `request_id`, `thread_id`, `project_id`, `artifact_id`, `error_name` (known error classes only), `waited_seconds`, `reconnects`.
- These events never contain user input, the error message or server response text, URLs, headers, cookies or tokens. The message is fixed per failure; IDs must match a strict pattern and must not look like a credential (such as `amr-…`, `sk-…`, or a `token` or `secret` segment), or they are dropped; stages and engines that fail their pattern become `invalid`; and the event is sent with strict privacy. The details stay on the server; correlate through `conversation_id`, `turn_id` and the event's trace context.
- `turn_failed`, `stream_reconnect_exhausted` and `stream_stalled` are sent at most once per conversation turn, also after switching to another conversation and back, or after the page remounts. The record of what was sent is added only when a report is sent (a conversation already failed when opened adds none) and keeps up to 512 conversations, least recently seen dropped first. Two kinds of record are never dropped: the conversation on screen, and a conversation last seen with a running turn within the last 24 hours (the longest a turn can run: the upper bound of the server's `PILOT_TURN_TIMEOUT_MINUTES`). So a turn still running is never reported twice, however many conversations report; only records of turns that have certainly ended count against the limit.

### Filtered Noise (Dropped Automatically)
- `ResizeObserver loop` browser warnings.
- `AbortError` request cancellations.
- Composition media load errors (`MEDIA_ERR_SRC_NOT_SUPPORTED`, `EncodingError`, 404 asset fetch errors).
- Browser extension-only stack traces (`chrome-extension://`, `moz-extension://`, `safari-extension://`).
- Errors originating from `PREVIEW_PUBLIC_ORIGIN` or `/api/projects/*/preview`.

### Performance Tracing & Editor Metrics
- Automatic `browserTracingIntegration`: Page load, SPA navigations, Web Vitals (LCP / INP / CLS / TTFB / FCP), Long Tasks, Long Animation Frames, and `/api/*`, `/motion-api/*` and `/cloud-api/*` fetch spans.
- Custom distribution metrics (`Sentry.metrics.distribution`):
  - `openmotion.studio.load_ms` — Studio editor initial mount duration (`embedded`, `project_scope`).
  - `openmotion.preview.first_frame_ms` — Composition preview first-frame paint latency (`clip_count`, `media_clip_count`).
  - `openmotion.timeline.scroll_frame_latency_p95_ms` — Timeline scroll burst P95 frame latency (`zoom_mode`, `total_clip_count`, `mounted_clip_count`).

### Context Tags (Non-PII Only)
- `app_surface` (`studio-web`), `deployment_mode` (`cloud-container`), `app_version`, `embedded`
- `user.id` (opaque ID only), `workspace_id`, `workspace_role`, `auth_mode`, `project_id`, `studio_page`

---

## 6. Verification Checklist

1. **Runtime injection check**:
   ```bash
   curl -s http://127.0.0.1:4173/ | grep '__OPENMOTION_OBSERVABILITY__'
   ```
   - With `SENTRY_WEB_DSN` unset: returns no match; Network tab shows no Sentry chunk loaded and zero outbound Sentry requests.
   - With `SENTRY_WEB_DSN` set: `<head>` includes `window.__OPENMOTION_OBSERVABILITY__=Object.freeze({...})`.
2. **Production `.map` protection check**:
   ```bash
   curl -I https://<your-domain>/editor-assets/<chunk>.js.map
   ```
   Must return `404` when `NODE_ENV=production`.
3. **Debug ID check after `STUDIO_SOURCEMAP=hidden npm run build:studio`**:
   - Built JS chunks under `studio/build/editor-assets/*.js` end with `//# debugId=<uuid>` and contain **no** `//# sourceMappingURL=`.
   - Matching `.js.map` files contain `"debugId":"<uuid>"`.
4. **End-to-end Sentry check (staging)**:
   - Open Studio, trigger a controlled uncaught error in browser DevTools (`setTimeout(() => { throw new Error('sentry-smoke-check'); }, 0)`), and verify the event arrives in Sentry with deobfuscated TypeScript stack frames and sanitized URLs.

---

## 7. Desktop Shell Reporting

The Electron shell reports main-process errors, renderer process exits and native crashes on its own, because the Studio page and its Web reporting are unavailable exactly when the shell fails to load it. The reporter lives in [`desktop/src/sentry.ts`](../desktop/src/sentry.ts) and has no SDK dependency.

- **Separate project**: use an **Electron** Sentry project distinct from the Web project. Events carry `release` (`openmotion-desktop@<version>`), `environment` (`production` for the `stable` channel, otherwise the channel name), `user.id` (the random per-install UUID while sharing is enabled), standard `contexts` (`os`, `runtime` Electron, `node`, `chrome`, `device`, `app`), bounded main-process `breadcrumbs` (max 50), and the `host_kind`, `release_channel`, `host_platform`, `host_arch` and `shell_version` tags.
- **Native crashes (all processes)**: `crashReporter.start` passes Sentry-formatted minidump annotations via `globalExtra` (`sentry[release]`, `sentry[environment]`, `sentry[user][id]`, `sentry[tags][*]`, `sentry[contexts][*]`) so main, renderer, GPU and utility process minidumps all carry release, environment, user and runtime metadata.
- **Shell performance transactions**: cold startup (`desktop.startup` with `electron.ready`, `window.create`, `studio.dom_ready`, `studio.did_finish_load`, `studio.load` spans and `app_cold_start` measurement) as well as `desktop.auth.handoff`, `desktop.updater.*` and `desktop.signed_config.refresh` are sent as Sentry `transaction` envelopes (subject to the same opt-out, rate limit and offline outbox).
- **SourceMaps & Debug IDs**: `desktop/scripts/build.mjs` builds `dist/main.mjs` and `dist/preload.cjs` with `sourcemap: 'external'` and embeds deterministic TC39/Sentry Debug IDs into both the bundles and `.map` files. `electron-builder.yml` excludes `dist/**/*.map` from shipped archives, `sentry.ts` normalizes bundled stack frames to `app:///dist/...` with `debug_meta.images`, and `desktop-release.yml` uploads the maps via `sentry-cli sourcemaps upload` when `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_DESKTOP_PROJECT` are configured.
- **Build-time DSN**: [`desktop/scripts/build.mjs`](../desktop/scripts/build.mjs) validates `SENTRY_DESKTOP_DSN` and embeds it into `dist/main.mjs`. The preload bundle and renderer windows never receive it. Without the variable the shell builds with reporting off.
- **Release gate**: `desktop-release.yml` passes the `SENTRY_DESKTOP_DSN` repository secret and sets `OPENMOTION_DESKTOP_REQUIRE_SENTRY_DSN=1`, so a release build fails instead of shipping without reporting when the secret is missing or malformed.
- **Runtime override**: `SENTRY_DESKTOP_DSN` in the process environment takes precedence over the embedded value, for local development and ingest mocks.
- **User control**: reporting follows the same **Share usage data** preference as desktop telemetry. The shell persists it and applies it before Studio loads, so a startup failure never reports for a user who turned sharing off; changing it mid-session also switches native crash dump upload. `DO_NOT_TRACK=1` and `APP_TELEMETRY=0` disable reporting regardless of the preference.
- **Network path**: once the app is ready, envelopes go through Chromium's network stack and follow the system proxy.
- **Outbox**: an event that cannot be delivered (no network, `5xx`, `429`) is kept in `telemetry/sentry-outbox.json` under the data directory and sent on the next launch or once Studio loads. It holds at most 20 events for 7 days, is erased when the user turns sharing off, and drops what ingest rejects. A delayed event keeps the time the failure happened.
- **Load failures**: every path to the retry page reports `Studio load failed: <code>` with a `connectivity` tag. The shell probes the release bucket to tell `offline` (the user's network; reported as a warning) from `studio_unreachable` (the service; reported as an error). Alert on the latter only.
- **Reference on the retry page**: the retry page shows `Ref: XXXX-XXXX`; the same value is the `incident_id` tag on the event, so a user screenshot leads straight to the report.
- **Release health**: each launch is one Sentry session, so the release page shows adoption and crash-free rates per version. How a launch ended is reported at the next launch: `exited` after a normal quit, `crashed` when a renderer crashed or a crash dump was left behind, `abnormal` when the process disappeared without either. Sessions are grouped into users by a random install id kept in `telemetry/install-id`; it is created only while sharing is on and deleted when it is turned off.
- **Other signals**: `Previous session ended without a clean exit` (the last launch crashed or was killed), `Child process gone: <type>` (GPU or utility process) and `Host bridge call denied: <code>` (the loaded page holds the bridge but the guard refuses it, for example after a Studio origin change).

Verify a local build against a real project:

```bash
SENTRY_DESKTOP_DSN=https://<public-key>@<sentry-host>/<project-id> npm --prefix desktop run build
grep -c '<sentry-host>' desktop/dist/main.mjs      # 1: embedded in the main bundle
grep -c '<sentry-host>' desktop/dist/preload.cjs   # 0: never in the preload bundle
```
