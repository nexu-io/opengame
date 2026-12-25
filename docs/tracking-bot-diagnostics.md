# Browser bot diagnostics

Both controls default to off. This change does not enable sampling, install an edge signer, read historical traffic, block requests or modify historical events. Cloudflare Free provides no Bot Score for this integration. Leave the threshold at zero there.

## What the UA rule can explain

The [collector](../tracking/v2/ingest-helpers.ts) uses a case-insensitive, word-bounded list of literal terms. The first match determines `ua_match`. The list and word boundaries are unchanged.

| Synthetic input | UA verdict | First match |
| --- | --- | --- |
| Stock desktop Chrome, or Chrome followed by the standard Edge product | false | none |
| Edge with an added `WebDriver/1.0 bot` suffix | true | webdriver |
| Chrome with an added `WhatsApp/2` suffix | true | whatsapp |
| HeadlessChrome or a compatible Googlebot UA | true | headlesschrome or googlebot |

These [tests](../tests/cloud/tracking-bot-policy.test.ts) show that a custom product or embedded browser can trigger a match. They do not identify the historical Edge case or establish who generated any traffic. A browser-like UA alone does not prove human activity. OS, language, geography, browser family, device and account identifiers are never classification rules.

## API settings

| Setting | Contract |
| --- | --- |
| `APP_TRACKING_BOT_SAMPLE_BPS` | Integer 1–100 per 10,000 batches. For example, 10 means 0.1%. Empty, zero or invalid disables logging. |
| `APP_TRACKING_BOT_SCORE_THRESHOLD` | Integer 1–99. A verified score at or below this threshold adds a bot verdict. Empty, zero or invalid leaves UA-only classification. |
| `APP_TRACKING_BOT_EDGE_SECRET` | Dedicated random 32-byte HMAC signing key in 64 hex characters, shared only with the trusted signer for this environment. |
| `APP_TRACKING_BOT_IP_SECRET` | Independent random 32-byte HMAC key in 64 hex characters for the API alone. No digest with a missing, malformed or reused signing key. |

Use managed secrets for both keys. Never put values in source, ConfigMaps, public runtime settings, tickets or command lines. The [API manifest](../deploy/k8s/api-deployment.yaml) references optional Secret keys separately from the [disabled defaults](../deploy/k8s/configmap.yaml). Changes require separate authorization and the normal deployment process. Rotate the IP key between approved observation windows to prevent long-term linkage.

## Signed edge contract

Only an operator-verified ingress with authenticated access to the edge metadata should sign. It must strip inbound copies of every edge field, obtain country, ray, client address and optional score from the provider's trusted runtime, and overwrite the outgoing headers. Omit unavailable fields. Never sign a client-supplied score or forwarded IP. Restrict origin access to that ingress, use TLS on both hops, and keep attestations out of responses and access logs. Proxy hop counts and Cloudflare-looking headers alone provide no proof.

For each tracking POST, the signer sets `x-od-edge-time` to decimal Unix seconds. The message is UTF-8 encoded JavaScript `JSON.stringify` of this ordered array. Use the exact outgoing header values as strings, JSON null for missing headers, and the unparsed UTF-8 request text as the last string.

```text
["v1", "POST", "/motion-api/tracking", x-od-edge-time, x-od-bot-score,
 cf-ipcountry, cf-ray, cf-connecting-ip, user-agent, referer, bodyText]
```

The path is the canonical tracking route, including for its API alias. The signer sends the lowercase hex HMAC-SHA-256 of that message in `x-od-edge-signature`. The API checks a 30-second clock window and compares the signature in constant time. The timestamp bounds replay but does not provide single-use delivery. A missing key, stale or invalid signature, or missing or malformed score leaves the UA verdict unchanged. A high score never clears a positive UA match. The signature can cover metadata without a score.

## Read-only investigation

1. Use approved read-only aggregate log access. Filter API logs by `msg = tracking_bot_diagnostic`. For the reported waves compare 2026-12-21 11:02:44–11:02:53 and 11:12:41–11:12:44 UTC, and 2026-12-22 05:00–06:00 UTC, against adjacent windows in existing edge aggregates. New samples cannot reconstruct past headers.
2. Group by minute, `entry`, `is_bot`, `ua_match`, `edge_bot` and `cf_ipcountry`. Use verified ray IDs only for restricted correlation with existing edge evidence, and compare aggregate repetition of `ip_hmac` within a single key window. Treat both as sensitive pseudonymous data. Do not export individual rows, IPs or headers. Compare known probe schedules and independent evidence before attributing a source.
3. Check the sampled UA matches against aggregate signed-in activity before proposing rule changes. Report unknown origins as unknown. Coordinate any probe tagging or edge filtering separately. Sampling, rate limits and missing metadata prevent population counts or individual attribution.

The API selects at most one record per accepted batch. A batch qualifies only if it contains an accepted `page_viewed` for `/settings/mcp`, `/settings` or `/account`, or the UA matches a bot term. The first qualifying page supplies `entry`. A verified low edge score alone sets `is_bot` for analytics without triggering a diagnostic or consuming the logging budget. Rejected, duplicate-only, opted-out, server and offline events do not qualify. Redis permits at most ten records per rolling minute across replicas. Missing or failed Redis and sink errors drop the diagnostic without affecting ingestion.

The standalone logger adds no Lens context. It retains only complete, recognized reduced desktop browser or tool UAs up to 256 characters, with tabs normalized and unknown forms omitted. The referer is limited to the configured HTTPS origin and known public paths. Other paths reduce to the origin, and credentials, foreign origins, query and fragment are excluded. Only verified, validated country and ray values are logged. A verified IP is represented only by the first 24 hex characters of HMAC-SHA-256 over its textual address. No diagnostic fields are added to PostHog or Tracert. Only the existing `is_bot` verdict can change. Restrict log access and retention to the approved investigation window.
