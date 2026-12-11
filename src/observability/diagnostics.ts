/**
 * Cloud intake for Studio's browser diagnostics, `POST /motion-api/diagnostics/events` (OPEND-6849).
 *
 * Studio sends the same batches the local server writes to `diagnostics/events.log`: `{ errors: [{ time, kind,
 * message, stack }] }`, at most 20 events and 32 KiB, every field a string of at most 4096 characters. The cloud keeps
 * no file; it writes one structured warning per batch that has an error, and counts crash kinds in Prometheus.
 *
 * The log names who sent the batch (user and workspace, plus the trace and request IDs the logger adds) and, for each
 * event, only its kind, its browser time and a short hash of its kind and message so repeats can be grouped. Message
 * and stack text are never logged: they may quote what the person typed.
 */
import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Logger } from '../infra/logger.ts';
import type { WindowedRateLimiter } from '../infra/request-rate-limit.ts';
import { browserCrashKind, recordBrowserCrashEvent } from './metrics.ts';

export const DIAGNOSTIC_EVENTS_MAX_BYTES = 32 * 1024;
export const DIAGNOSTIC_EVENTS_MAX_BATCH = 20;
const DIAGNOSTIC_FIELD_MAX_CHARS = 4096;
const DIAGNOSTIC_EVENT_FIELDS = new Set(['time', 'kind', 'message', 'stack']);
/** Batches each person may send per minute; Studio sends at most one every five seconds while it has events. */
const DIAGNOSTIC_REQUESTS_PER_MINUTE = 30;
const DIAGNOSTIC_REQUESTS_GLOBAL_PER_MINUTE = 6000;

/** Studio's diagnostic kinds other than crashes; `activity_*` breadcrumbs are counted as `activity`. */
const KNOWN_DIAGNOSTIC_KINDS = new Set([
  'failure',
  'operation_error',
  'request_failed',
  'toast_fallback',
  'diagnostic_export_failed',
]);
const BROWSER_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

export interface BrowserDiagnosticEvent {
  readonly time?: string;
  readonly kind?: string;
  readonly message?: string;
  readonly stack?: string;
}

/** A diagnostic kind reduced to a fixed set: crash kinds, Studio's other kinds, `activity` or `other`. */
export function diagnosticKindLabel(kind: string | undefined): string {
  const value = (kind ?? '').trim();
  if (browserCrashKind(value) || KNOWN_DIAGNOSTIC_KINDS.has(value)) return value;
  if (value.startsWith('activity_')) return 'activity';
  return 'other';
}

/** The batch's events, or null when it is not the shape the local server accepts. */
export function parseDiagnosticEvents(body: unknown): BrowserDiagnosticEvent[] | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some(key => key !== 'errors')) return null;
  const { errors } = record;
  if (!Array.isArray(errors) || errors.length > DIAGNOSTIC_EVENTS_MAX_BATCH) return null;
  const valid = errors.every(entry => entry && typeof entry === 'object' && !Array.isArray(entry)
    && Object.keys(entry).every(key => DIAGNOSTIC_EVENT_FIELDS.has(key))
    && Object.values(entry).every(value => typeof value === 'string' && value.length <= DIAGNOSTIC_FIELD_MAX_CHARS));
  return valid ? errors as BrowserDiagnosticEvent[] : null;
}

function fingerprint(event: BrowserDiagnosticEvent): string {
  return createHash('sha256').update(`${event.kind ?? ''}\n${event.message ?? ''}`).digest('hex').slice(0, 16);
}

/** Rejects a batch over 32 KiB with 400, as an invalid batch is rejected. */
export const diagnosticEventsBodyLimit: MiddlewareHandler = bodyLimit({
  maxSize: DIAGNOSTIC_EVENTS_MAX_BYTES,
  onError: c => c.json({ code: 'INVALID_ARGUMENT', error: 'Diagnostic events are too large' }, 400),
});

export function createDiagnosticEventsHandler(options: {
  readonly logger: Pick<Logger, 'warn'>;
  readonly limiter: Pick<WindowedRateLimiter, 'allow'>;
  /** The signed-in person; the route runs after authentication. */
  readonly identity: (c: Context) => { readonly userId: string; readonly workspaceId: string };
}): (c: Context) => Promise<Response> {
  return async c => {
    if (c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ code: 'FORBIDDEN', error: 'Cross-site diagnostics are not accepted' }, 403);
    }
    const { userId, workspaceId } = options.identity(c);
    const allowed = await options.limiter.allow('diagnostic-events', `${workspaceId}:${userId}`, {
      perKeyLimit: DIAGNOSTIC_REQUESTS_PER_MINUTE,
      globalLimit: DIAGNOSTIC_REQUESTS_GLOBAL_PER_MINUTE,
    });
    if (!allowed) return c.json({ code: 'RATE_LIMITED', error: 'Too many diagnostic events' }, 429);
    const events = parseDiagnosticEvents(await c.req.json().catch(() => null));
    if (!events) return c.json({ code: 'INVALID_ARGUMENT', error: 'Invalid diagnostic events' }, 400);

    const kinds: Record<string, number> = {};
    let crashCount = 0;
    const summary = events.map(event => {
      const kind = diagnosticKindLabel(event.kind);
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      const crash = browserCrashKind(kind);
      if (crash) {
        crashCount += 1;
        recordBrowserCrashEvent(crash);
      }
      return {
        kind,
        ...(event.time && BROWSER_TIME_PATTERN.test(event.time) ? { time: event.time } : {}),
        fingerprint: fingerprint(event),
      };
    });
    // Activity breadcrumbs alone are not worth a warning; they only travel with errors.
    if (summary.some(event => event.kind !== 'activity')) {
      options.logger.warn('Browser diagnostic events', {
        event: 'browser_diagnostic_events',
        userId,
        workspaceId,
        eventCount: events.length,
        crashCount,
        kinds,
        events: summary,
      });
    }
    return c.json({ ok: true, accepted: events.length }, 202);
  };
}
