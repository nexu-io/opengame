# OpenTV Cloud Architecture & Infra Handshake Contract

Aligned 1:1 with the monorepo multi-service architecture (`opengame-api` + independent `opendesign-api` + independent `opentv-api`).

## 1. Directory & Build Isolation

- `services/opentv-api/` — independent TV backend sub-project (standalone dependencies, DB migrations `0001..0008`, migrate job, Hono HTTP API, media worker). Never imports `src/`, `gateway/`, `studio/`, or `packages/opentv-studio/`.
- `packages/opentv-contracts/` — pure TypeScript cross-service contracts only (no DB schemas, no ORM, no business logic).
- `packages/opentv-shared/` — pure OpenTV domain helpers/types shared only between `services/opentv-api/` and `packages/opentv-studio/`.
- `packages/opentv-studio/` — independent TV frontend SPA built to `/opentv-app/` and hosted alongside `studio/` by `opengame-api`. Never imports `studio/`, `src/`, `gateway/`, or `services/opentv-api/`.
- `deploy/Dockerfile.opentv` — builds `api` and `worker-media` targets (`linux/amd64`, `--secret id=npm_registry`, non-root `1000:1000`, read-only rootfs with `HOME=/tmp`, `TMPDIR=/tmp`).
- Database migration Job command:
  ```bash
  node services/opentv-api/dist/db/migrate.js
  ```
  Idempotent, exits `0` on success, requires dedicated `opentv` database (`DATABASE_URL` pathname `/opentv`). Lazy runtime migration is prohibited.

## 2. Ports, Probes & Ingress Routing

- HTTP listener: `BIND_HOST=0.0.0.0`, `PORT=4173`
- Prometheus metrics listener: `METRICS_HOST=0.0.0.0`, `METRICS_PORT=9090` (`GET /metrics`)
- Health probes: `GET /api/health/live` (`200`), `GET /api/health/ready` (`200`, verifies PG connectivity)
- Main host path split:
  - `/api/opentv/*` -> `opentv-api`
  - `/opentv-app/*` and all other SPA/platform paths -> `opengame-api`
- Cookie-free preview host path split:
  - `/r/*` -> `opentv-api` (no path conflict with Game/Motion `/play/*` or Design `/s/*`, `/p/*`, `/private/*`; non-`/r/*` requests on the preview host return `403 PREVIEW_ORIGIN_ISOLATED` with no `Set-Cookie`).

## 3. Cross-Service Internal HTTP Contracts

| Contract | Env Vars | Target | Endpoint & Header |
| --- | --- | --- | --- |
| **Contract ① · Session Resolve** (`opentv-api` -> `opengame-api`) | `OPENGAME_INTERNAL_BASE_URL`, `OPENGAME_SESSION_RESOLVE_TOKEN` | `opentv-api` & `opengame-api` | `POST /api/internal/session/resolve`, header `x-internal-service-token` |
| **Contract ② · SuperAgent Internal API** (`opengame-api` -> `opentv-api`) | `OPENTV_INTERNAL_BASE_URL`, `OPENTV_SUPERAGENT_SERVICE_TOKEN` | `opengame-api` & `opentv-api` | Prefix `/api/internal/opentv/*`, header `x-internal-service-token` |

Both tokens must be generated independently and restricted to internal `NetworkPolicy` traffic (never exposed on public ALB/Ingress).
