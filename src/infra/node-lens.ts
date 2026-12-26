import {
  createNodeLens,
  type NodeLensClient,
  type NodeOtlpTracesConfig,
  type StructuredLogEntry,
} from '@powerformer/lens/node';
import type { AppConfig } from './config.ts';
import type { Logger } from './logger.ts';

export type CloudLensServiceRole = 'api' | 'worker-media' | 'worker-render';

export interface CreateCloudNodeLensOptions {
  readonly role: CloudLensServiceRole;
  readonly config: Pick<
    AppConfig,
    | 'NODE_ENV'
    | 'SENTRY_ENVIRONMENT'
    | 'SENTRY_RELEASE'
    | 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'
    | 'OTEL_TRACES_SAMPLE_RATE'
  > & {
    readonly APP_PRODUCT?: string;
  };
  readonly version: string;
  readonly logger?: Pick<Logger, 'warn'>;
  /** Lazy logger accessor for call sites that instantiate `lens` before `logger` so OTLP export errors still surface. */
  readonly getLogger?: () => Pick<Logger, 'warn'> | undefined;
  /** Optional minimum interval between OTLP export failure warnings (defaults to 60s). */
  readonly otlpErrorLogIntervalMs?: number;
  /** Optional OTLP overrides for tests (e.g. custom `fetchImpl` or `flushIntervalMs: 0`). */
  readonly otlpOverrides?: Partial<NodeOtlpTracesConfig>;
}

const NOOP_LOG_SINK = (_entry: StructuredLogEntry): void => {};
const DEFAULT_OTLP_ERROR_LOG_INTERVAL_MS = 60_000;

const DEFAULT_OTLP_IGNORE_PATHS: ReadonlyArray<string | RegExp> = [
  '/metrics',
  '/healthz',
  '/api/health',
  '/api/health/*',
  '/motion-api/health',
];

/**
 * Creates a cloud-side `@powerformer/lens/node` client for OpenGame API and worker runtimes.
 *
 * - Keeps `logSink` silent because OpenGame emits a single canonical structured JSON log via
 *   `createLogger({ contextProvider: lensLogContextProvider(lens) })` to avoid duplicate lines.
 * - Enables zero-dependency OTLP/HTTP JSON trace export to `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`
 *   (e.g. `refly-observability` OTel Collector -> Tempo) for `api` and `worker-media`.
 * - Keeps `worker-render` strictly network-isolated (never enables OTLP egress unless explicitly
 *   forced via `otlpOverrides` in tests).
 */
export function createCloudNodeLens(options: CreateCloudNodeLensOptions): NodeLensClient {
  const { role, config, version, logger, getLogger, otlpErrorLogIntervalMs, otlpOverrides } = options;
  const product = config.APP_PRODUCT?.trim() || 'opengame';
  const app = role === 'api' ? `${product}-api` : `${product}-${role}`;
  const environment = config.SENTRY_ENVIRONMENT || config.NODE_ENV || 'production';
  const release = config.SENTRY_RELEASE || version;
  const errorLogIntervalMs = otlpErrorLogIntervalMs ?? DEFAULT_OTLP_ERROR_LOG_INTERVAL_MS;
  let lastOtlpWarnAt = 0;
  let suppressedOtlpErrors = 0;

  const configuredEndpoint =
    otlpOverrides?.tracesEndpoint !== undefined
      ? otlpOverrides.tracesEndpoint
      : role === 'worker-render'
        ? undefined
        : config.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

  const otlp: NodeOtlpTracesConfig | undefined = configuredEndpoint
    ? {
        tracesEndpoint: configuredEndpoint,
        sampleRate: otlpOverrides?.sampleRate ?? config.OTEL_TRACES_SAMPLE_RATE ?? 1,
        ignorePaths: otlpOverrides?.ignorePaths ?? DEFAULT_OTLP_IGNORE_PATHS,
        onError:
          otlpOverrides?.onError ??
          ((error) => {
            const activeLogger = getLogger?.() ?? logger;
            if (!activeLogger) return;
            const now = Date.now();
            if (lastOtlpWarnAt > 0 && now - lastOtlpWarnAt < errorLogIntervalMs) {
              suppressedOtlpErrors += 1;
              return;
            }
            const suppressed = suppressedOtlpErrors;
            suppressedOtlpErrors = 0;
            lastOtlpWarnAt = now;
            activeLogger.warn('OTLP trace export failed', {
              error,
              ...(suppressed > 0 ? { suppressedCount: suppressed } : {}),
            });
          }),
        ...otlpOverrides,
      }
    : undefined;

  return createNodeLens({
    app,
    environment,
    release,
    scopeId: product,
    logSink: NOOP_LOG_SINK,
    ...(otlp ? { otlp } : {}),
  });
}

/**
 * Logger `contextProvider` that injects active Lens correlation IDs (`trace_id`, `span_id`,
 * `request_id`, `session_id`) into every structured JSON log line emitted during an HTTP
 * request or BullMQ job execution.
 */
export function lensLogContextProvider(lens: NodeLensClient): () => Record<string, unknown> {
  return () => {
    const snap = lens.getContext();
    const fields: Record<string, unknown> = {};
    if (snap.traceId) fields.trace_id = snap.traceId;
    if (snap.spanId) fields.span_id = snap.spanId;
    if (snap.requestId) fields.request_id = snap.requestId;
    if (snap.sessionId) fields.session_id = snap.sessionId;
    return fields;
  };
}

/**
 * Request-context provider for `createCloudTracking` so server-emitted Tracking v2 events
 * automatically inherit active `traceId`, `sessionId`, and `anonymousId` when available.
 */
export function lensRequestContextProvider(
  lens: NodeLensClient,
): () => { traceId?: string | null; sessionId?: string | null; anonymousId?: string | null } {
  return () => {
    const snap = lens.getContext();
    return {
      traceId: snap.traceId,
      sessionId: snap.sessionId,
      anonymousId: snap.anonymousId,
    };
  };
}

/** Keep account paths, workspace queries and raw transport exceptions out of outbound spans. */
export function createAmrIdentityFetch(lens: NodeLensClient, fetchImpl: typeof fetch = fetch): typeof fetch {
  const spanNamePrefix = 'amr-identity';
  const oneTapFetch = lens.createFetch({ spanNamePrefix, fetchImpl });
  return (input, init) => {
    if (init?.method === 'POST') return oneTapFetch(input, init);
    const origin = new URL(input instanceof Request ? input.url : input).origin;
    // Lens records its input URL. Only the underlying transport receives the actual lookup URL.
    const traced = lens.createFetch({
      spanNamePrefix,
      fetchImpl: async (_origin, propagated) => {
        try {
          return await fetchImpl(input, propagated);
        } catch {
          throw new Error('Account service request failed.');
        }
      },
    });
    return traced(origin, init);
  };
}
