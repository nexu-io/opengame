import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { installGatewayMetrics } from './gateway-metrics.ts';
export { observePilotRequest } from './gateway-metrics.ts';
import { cloudPhase1Tools } from '../../shared/cloud-phase1-tools.ts';
import { externalGameTools } from '../../shared/external-game-mcp.ts';
import { externalMediaTools } from '../../shared/external-media-mcp.ts';
import { finalVideoTool } from '../../shared/phase1-tools.ts';
import { publicToolName } from '../../shared/public-names.mjs';
import { PRODUCT_ID, parseProductId } from '../../shared/product-identity.ts';
import { QUEUE_NAMES, type QueueName } from '../contracts/jobs.ts';
import { createBullMqJobWaitHistogram, observeBullMqJobWait, type BullMqClaimedJobTiming } from './bullmq-job-wait.ts';

export const metricsRegistry = new Registry();
export const METRICS_CONTENT_TYPE = metricsRegistry.contentType;

collectDefaultMetrics({ register: metricsRegistry });

// ---------------------------------------------------------------------------
// Bounded Label Dictionaries & Sanitizers
// ---------------------------------------------------------------------------

const STANDARD_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

const KNOWN_QUEUE_NAMES = new Set<string>(Object.values(QUEUE_NAMES));

const PILOT_REQUEST_OPS = new Set<string>([
  'create_session',
  'get_session',
  'send_input',
  'get_input',
  'wait_for_input',
  'cancel',
  'read_history',
  'list_models',
  'mount_project',
  'update_settings',
]);

const PILOT_GRANT_OPS = new Set<string>(['issue', 'refresh']);

const TURN_STUDIOS = new Set(['game', 'motion', 'design', 'super_agent', 'none']);
// Only these pairs can be emitted. Neither the Pilot reason nor error text is a label.
const TURN_RESULTS = {
  COMPLETED: ['completed', 'none'],
  CANCELLED: ['cancelled', 'none'],
  TURN_LIMIT: ['timeout', 'turn_limit'],
  QUEUE_TIMEOUT: ['timeout', 'queue_timeout'],
  TIMEOUT: ['timeout', 'timeout'],
  TURN_LOST: ['lost', 'turn_lost'],
  INTERRUPTED: ['lost', 'interrupted'],
  ABORTED: ['failed', 'aborted'],
  AUTH_ERROR: ['failed', 'auth_error'],
  INSUFFICIENT_BALANCE: ['failed', 'insufficient_balance'],
  RATE_LIMITED: ['failed', 'rate_limited'],
  RUNTIME_UNAVAILABLE: ['failed', 'runtime_unavailable'],
  SPAWN_FAILED: ['failed', 'spawn_failed'],
  PROCESS_EXITED: ['failed', 'process_exited'],
  NETWORK_ERROR: ['failed', 'network_error'],
  MODEL_ERROR: ['failed', 'model_error'],
  PROTOCOL_ERROR: ['failed', 'protocol_error'],
  TURN_FAILED: ['failed', 'turn_failed'],
  OTHER: ['failed', 'other'],
} as const;

const KNOWN_MCP_TOOL_NAMES = new Set<string>([
  ...cloudPhase1Tools('https://opengame.invalid', true, true).map((tool) => publicToolName(tool.name)),
  ...externalGameTools.map((tool) => publicToolName(tool.name)),
  ...externalMediaTools.map((tool) => publicToolName(tool.name)),
  publicToolName(finalVideoTool.name),
  'show_template_recommendations',
  'opendesign_project_read',
  'opendesign_verify',
  'opendesign_project_write',
  'opendesign_studio_action',
  'opendesign_publish',
]);

const KNOWN_DEPENDENCY_NAMES = new Set<string>(['pg', 'redis', 's3']);
const EXTRA_KNOWN_PRODUCTS = new Set<string>(['opendesign', 'opentv']);
const MCP_TOOL_FAILURE_CODES = new Set<string>([
  'none', 'invalid_input', 'unauthorized', 'forbidden', 'not_found', 'rate_limited',
  'insufficient_balance', 'policy_blocked', 'timeout', 'upstream_error', 'execution_error', 'internal_error',
]);
const OAUTH_REVOCATION_REASONS = new Set<string>(['refresh_reuse', 'explicit_revoke', 'other']);

const KNOWN_DEPENDENCY_OPS = new Set<string>([
  // PG
  'healthcheck',
  'select',
  'insert',
  'update',
  'delete',
  'tx',
  'query',
  // Redis
  'ping',
  'get_text',
  'set_text',
  'get_font_css',
  'set_font_css',
  'publish',
  'subscribe',
  'unsubscribe',
  'publish_worker_health',
  'get_workers_health',
  'rate_limit_consume',
  // S3
  'put_object',
  'put_blob_if_absent',
  'copy_object',
  'get_object',
  'get_object_stream',
  'head_object',
  'delete_object',
  'delete_prefix',
  'create_multipart',
  'list_parts',
  'complete_multipart',
  'abort_multipart',
  'head_bucket',
  'ensure_bucket',
]);

export type HttpMethodLabel = string;
export type PilotSseOutcome = 'completed' | 'aborted' | 'error';
export type AuthLoginFlow = 'oidc' | 'embedded' | 'one_tap' | 'other';
export type AuthLoginFailureCategory = 'none' | 'policy' | 'user' | 'system';

const AUTH_LOGIN_FLOWS = new Set<string>(['oidc', 'embedded', 'one_tap', 'other']);
const AUTH_LOGIN_POLICY_CODES = new Set<string>(['challenge_invalid', 'turnstile_required', 'turnstile_failed', 'rate_limited',
  'otp_rate_limited', 'too_many_attempts', 'email_domain_blocked', 'account_banned', 'account_frozen', 'origin_not_allowed']);
const AUTH_LOGIN_USER_CODES = new Set<string>(['invalid_email_or_password', 'invalid_otp', 'email_flow_expired', 'email_flow_invalid',
  'invalid_request', 'invalid_argument', 'name_required', 'password_required', 'password_already_set', 'registration_required',
  'email_verification_required', 'account_changed', 'transaction_missing_or_expired', 'binding_failed', 'state_failed']);
const AUTH_LOGIN_SYSTEM_CODES = new Set<string>(['auth_unavailable', 'service_unavailable', 'turnstile_unavailable',
  'email_delivery_unavailable', 'oidc_start_failed', 'oidc_callback_failed', 'session_write_failed', 'authorization_failed',
  'transaction_store_failed', 'discovery_failed', 'exchange_failed', 'id_token_failed', 'identity_failed']);
const SYNTHETIC_HEADER_NAMES = ['x-od-synthetic', 'x-synthetic', 'x-is-synthetic', 'x-vision-synthetic'] as const;
const SYNTHETIC_COOKIE_NAMES = new Set(['od_synthetic', 'is_synthetic']);
const MIN_SYNTHETIC_TOKEN_BYTES = 16;

const isTruthySyntheticFlag = (raw: string | undefined): boolean => ['1', 'true'].includes(raw?.trim().toLowerCase() ?? '');

function matchesSyntheticToken(headers: HeaderCollection | undefined, expectedToken: string | undefined): boolean {
  const expected = expectedToken?.trim();
  if (!headers || !expected || Buffer.byteLength(expected) < MIN_SYNTHETIC_TOKEN_BYTES) return false;
  const presented = readHeaderValue(headers, 'x-od-synthetic-token') ?? readHeaderValue(headers, 'x-synthetic-token');
  return Boolean(presented && timingSafeEqual(createHash('sha256').update(expected).digest(), createHash('sha256').update(presented).digest()));
}

/** True only when a synthetic marker is present AND trusted (token, non-prod, or direct non-proxied internal peer). */
export function isSyntheticTraffic(request: {
  readonly url?: string; readonly headers?: HeaderCollection; readonly remoteAddress?: string;
  readonly authToken?: string; readonly allowUntrustedMarkers?: boolean;
}): boolean {
  let hasMarker = false;
  if (request.url) {
    const q = request.url.indexOf('?');
    if (q >= 0) {
      const h = request.url.indexOf('#', q + 1);
      const query = h >= 0 ? request.url.slice(q + 1, h) : request.url.slice(q + 1);
      hasMarker = Boolean(query && new URLSearchParams(query).getAll('is_synthetic').some(isTruthySyntheticFlag));
    }
  }
  if (!hasMarker && request.headers) {
    hasMarker = SYNTHETIC_HEADER_NAMES.some((name) => isTruthySyntheticFlag(readHeaderValue(request.headers!, name))) ||
      Boolean(readHeaderValue(request.headers, 'cookie')?.split(';').some((pair) => {
        const eq = pair.indexOf('=');
        return eq > 0 && SYNTHETIC_COOKIE_NAMES.has(pair.slice(0, eq).trim()) && isTruthySyntheticFlag(pair.slice(eq + 1));
      }));
  }
  if (!hasMarker) return false;
  if (matchesSyntheticToken(request.headers, request.authToken) || request.allowUntrustedMarkers) return true;
  return Boolean(request.headers && !hasProxyForwardHeaders(request.headers) && request.remoteAddress && isInternalOrLoopbackIp(request.remoteAddress));
}

export function classifyAuthLoginFailure(rawCode: string | undefined, httpStatus?: number):
  { category: Exclude<AuthLoginFailureCategory, 'none'>; code: string } {
  const code = (rawCode ?? '').trim().toLowerCase();
  if (AUTH_LOGIN_POLICY_CODES.has(code)) return { category: 'policy', code };
  if (httpStatus === 429) return { category: 'policy', code: 'rate_limited' };
  if (AUTH_LOGIN_USER_CODES.has(code)) return { category: 'user', code };
  if (AUTH_LOGIN_SYSTEM_CODES.has(code)) return { category: 'system', code };
  if (typeof httpStatus === 'number' && httpStatus >= 500 && httpStatus !== 501) return { category: 'system', code: 'auth_unavailable' };
  if (typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500) return { category: 'user', code: 'other' };
  return { category: 'system', code: 'other' };
}
export type PilotRequestOp =
  | 'create_session'
  | 'get_session'
  | 'send_input'
  | 'get_input'
  | 'wait_for_input'
  | 'cancel'
  | 'read_history'
  | 'list_models'
  | 'mount_project'
  | 'update_settings';
export type BinaryOutcome = 'ok' | 'error';
export type PilotGrantTokenOp = 'issue' | 'refresh';
export type BullMqQueueState = 'waiting' | 'active' | 'delayed' | 'failed';
export type BullMqJobOutcome = 'completed' | 'failed';
export type DependencyName = 'pg' | 'redis' | 's3';
export type McpCallerSource = 'internal_pilot' | 'external_mcp';
export type OAuthRevocationReason = 'refresh_reuse' | 'explicit_revoke' | 'other';

export function resolveMcpCallerSource(auth: string | { readonly authMethod?: string } | undefined): McpCallerSource {
  const method = typeof auth === 'string' ? auth : auth?.authMethod;
  return method === 'pilot_turn' ? 'internal_pilot' : 'external_mcp';
}

export function normalizeProductLabel(product: string | undefined): string {
  const parsed = parseProductId(product);
  if (parsed) return parsed;
  const normalized = (product ?? '').trim().toLowerCase();
  return EXTRA_KNOWN_PRODUCTS.has(normalized) ? normalized : 'other';
}

function normalizeMcpToolFailureCode(code: string | undefined): string {
  if (!code) return 'none';
  const normalized = code === 'invalid_arguments' ? 'invalid_input' : code;
  return MCP_TOOL_FAILURE_CODES.has(normalized) ? normalized : 'internal_error';
}

export function normalizeHttpMethodLabel(method: string): string {
  const upper = method.trim().toUpperCase();
  return STANDARD_HTTP_METHODS.has(upper) ? upper : 'OTHER';
}

export function normalizeHttpStatusLabel(status: number): string {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? String(status) : 'unknown';
}

/**
 * Normalizes a Hono route pattern + raw request path into a bounded route label.
 * Dynamic IDs / arbitrary client paths are never emitted as label values.
 */
export function normalizeHttpRouteLabel(
  matchedRoutePattern: string | undefined,
  requestPathname: string,
  status: number,
): string {
  const raw = (matchedRoutePattern ?? '').trim();
  if (raw && raw !== '*' && raw !== '/*') {
    const collapsed = raw.replace(/\/{2,}/g, '/');
    return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
  }

  const pathname = requestPathname || '/';
  if (pathname === '/metrics') return '/metrics';
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) return '/mcp';
  if (pathname === '/cloud-api' || pathname.startsWith('/cloud-api/')) return '/cloud-api/*';
  if (pathname === '/motion-api' || pathname.startsWith('/motion-api/')) return '/motion-api/*';
  if (pathname === '/api' || pathname.startsWith('/api/')) return '/api/*';
  if (pathname.startsWith('/auth/')) return '/auth/*';
  if (pathname.startsWith('/oauth/')) return '/oauth/*';
  if (pathname.startsWith('/share/')) return '/share/*';
  if (pathname.startsWith('/.well-known/')) return '/.well-known/*';
  if (status === 404) return 'unmatched';
  return '/spa';
}

export function normalizeMcpToolLabel(tool: string, forceKnown = false): string {
  const candidate = publicToolName(tool.trim());
  if (!candidate) return 'unknown';
  if (forceKnown || KNOWN_MCP_TOOL_NAMES.has(candidate)) {
    return candidate;
  }
  return 'unknown';
}

export function normalizeBullMqQueueLabel(queue: string): string {
  return KNOWN_QUEUE_NAMES.has(queue) ? queue : 'unknown';
}

function normalizePilotRequestOp(op: string): string {
  return PILOT_REQUEST_OPS.has(op) ? op : 'other';
}

function normalizePilotGrantOp(op: string): string {
  return PILOT_GRANT_OPS.has(op) ? op : 'other';
}

function normalizeDependencyName(dep: string): string {
  return KNOWN_DEPENDENCY_NAMES.has(dep) ? dep : 'unknown';
}

function normalizeDependencyOp(op: string): string {
  const normalized = op.trim().toLowerCase();
  return KNOWN_DEPENDENCY_OPS.has(normalized) ? normalized : 'other';
}

// ---------------------------------------------------------------------------
// Metric Definitions
// ---------------------------------------------------------------------------

/** Product prefix for metric names exported by this service. */
export const METRIC_NAME_PREFIX = 'opengame_';

export const httpRequestsTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}http_requests_total`,
  help: 'Total HTTP requests served by opengame-api.',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [metricsRegistry],
});

export const httpRequestDurationSeconds = new Histogram({
  name: 'opengame_http_request_duration_seconds',
  help: 'HTTP request latency in seconds for opengame-api.',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [metricsRegistry],
});

export const httpInFlight = new Gauge({
  name: 'opengame_http_in_flight',
  help: 'Current number of in-flight HTTP requests in opengame-api.',
  registers: [metricsRegistry],
});

// Route-less login attempt counter separating risk-control policy blocks from real system failures.
export const authLoginAttemptsTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}auth_login_attempts_total`,
  help: 'Total authentication login attempts by flow, outcome, failure category, and bounded failure code.',
  labelNames: ['flow', 'outcome', 'failure_category', 'failure_code'] as const, registers: [metricsRegistry],
});

// Pod-local scratch disk usage. A background sampler sets these values, so a scrape never walks the disk.
// `dir` is a bounded label: `tmp` (the whole temporary directory) or `font_cache` (the font download cache).
export const scratchDirBytes = new Gauge({
  name: `${METRIC_NAME_PREFIX}tmp_bytes`,
  help: 'Bytes allocated on disk under a pod-local scratch directory, from the latest background scan.',
  labelNames: ['dir'] as const,
  registers: [metricsRegistry],
});

export const scratchDirFiles = new Gauge({
  name: `${METRIC_NAME_PREFIX}tmp_files`,
  help: 'Number of files under a pod-local scratch directory, from the latest background scan.',
  labelNames: ['dir'] as const,
  registers: [metricsRegistry],
});

export const scratchDirScanTimestampSeconds = new Gauge({
  name: `${METRIC_NAME_PREFIX}tmp_scan_timestamp_seconds`,
  help: 'Unix time of the latest completed scan of a pod-local scratch directory.',
  labelNames: ['dir'] as const,
  registers: [metricsRegistry],
});

export const scratchCacheEvictedBytesTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}tmp_cache_evicted_bytes_total`,
  help: 'Bytes removed from a bounded pod-local cache to keep it within its size budget.',
  labelNames: ['dir'] as const,
  registers: [metricsRegistry],
});

export const pilotSseActiveStreams = new Gauge({
  name: 'opengame_pilot_sse_active_streams',
  help: 'Current number of active Pilot SSE event streams.',
  registers: [metricsRegistry],
});

export const pilotSseStreamsTotal = new Counter({
  name: 'opengame_pilot_sse_streams_total',
  help: 'Total Pilot SSE event streams by outcome.',
  labelNames: ['outcome'] as const,
  registers: [metricsRegistry],
});

export const pilotRequestsTotal = new Counter({
  name: 'opengame_pilot_requests_total',
  help: 'Total Pilot SDK/HTTP requests by operation and outcome.',
  labelNames: ['op', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const pilotGrantTokensTotal = new Counter({
  name: 'opengame_pilot_grant_tokens_total',
  help: 'Total Pilot turn grant token issue and refresh operations by outcome.',
  labelNames: ['op', 'outcome'] as const,
  registers: [metricsRegistry],
});

const UPGRADE_HANDOFF_FAILURE_STAGES = new Set([
  'session_resolve',
  'identity_enrich',
  'session_proof_read',
  'workspace_missing',
  'workspace_not_found',
  'handoff_ticket',
  'unsafe_handoff_url',
  'not_configured',
  'unavailable_redisplay',
] as const);

export type UpgradeHandoffFailureStage =
  | 'session_resolve'
  | 'identity_enrich'
  | 'session_proof_read'
  | 'workspace_missing'
  | 'workspace_not_found'
  | 'handoff_ticket'
  | 'unsafe_handoff_url'
  | 'not_configured'
  | 'unavailable_redisplay';

export type UpgradeHandoffFailureKind = 'raw_error' | 'error_page_redisplay';

const UPGRADE_HANDOFF_STATUSES = new Set(['400', '401', '403', '404', '409', '503']);

export const upgradeHandoffFailuresTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}upgrade_handoff_failures_total`,
  help: 'First-stage failures and error-page redisplays on /auth/upgrade-handoff.',
  labelNames: ['stage', 'kind', 'status'] as const,
  registers: [metricsRegistry],
});

const MCP_RECOVERY_FAILURE_OUTCOMES = ['blocked', 'cleared', 'still_402'] as const;
const MCP_RECOVERY_FAILURE_REASONS = ['http_4xx', 'exhausted', 'expired', 'relay_error'] as const;
export type McpRecoveryFailureOutcome = (typeof MCP_RECOVERY_FAILURE_OUTCOMES)[number];
export type McpRecoveryFailureReason = (typeof MCP_RECOVERY_FAILURE_REASONS)[number];

export const mcpRecoveryReportFailuresTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}mcp_recovery_report_failures_total`,
  help: 'Total failed or dropped AMR MCP 402 recovery reports by outcome and terminal failure reason.',
  labelNames: ['outcome', 'reason'] as const,
  registers: [metricsRegistry],
});

function initializeMcpRecoveryFailureCounters(): void {
  for (const outcome of MCP_RECOVERY_FAILURE_OUTCOMES) {
    for (const reason of MCP_RECOVERY_FAILURE_REASONS) {
      mcpRecoveryReportFailuresTotal.inc({ outcome, reason }, 0);
    }
  }
}
initializeMcpRecoveryFailureCounters();

export function recordMcpRecoveryReportFailure(params: {
  outcome: McpRecoveryFailureOutcome;
  reason: McpRecoveryFailureReason;
}): void {
  mcpRecoveryReportFailuresTotal.inc({
    outcome: params.outcome,
    reason: params.reason,
  });
}

const superAgentTurnsTotal = new Counter({
  name: 'opengame_super_agent_turns_total',
  help: 'Total Super Agent turns ended by studio, outcome and reason.',
  labelNames: ['studio', 'outcome', 'reason'] as const,
  registers: [metricsRegistry],
});

// Give the first failure of each kind a zero baseline for Prometheus increase().
function initializeTurnCounters(): void {
  for (const studio of TURN_STUDIOS) {
    for (const [outcome, reason] of Object.values(TURN_RESULTS)) {
      superAgentTurnsTotal.inc({ studio, outcome, reason }, 0);
    }
  }
}
initializeTurnCounters();

const STABILITY_SURFACES = new Set<string>(['cloud', 'desktop']);

export const BROWSER_STABILITY_SIGNALS = [
  'auth_return_matched',
  'auth_return_redirect_drift',
  'auth_return_draft_lost',
  'editor_draft_lost',
] as const;
export type BrowserStabilitySignal = (typeof BROWSER_STABILITY_SIGNALS)[number];
const BROWSER_STABILITY_SIGNAL_SET = new Set<string>(BROWSER_STABILITY_SIGNALS);

export const browserStabilitySignalsTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}browser_stability_signals_total`,
  help: 'Total allowlisted browser stability signals for auth return verification and confirmed editor draft loss.',
  labelNames: ['signal', 'product', 'surface'] as const,
  registers: [metricsRegistry],
});

export function isBrowserStabilitySignal(value: unknown): value is BrowserStabilitySignal {
  return typeof value === 'string' && BROWSER_STABILITY_SIGNAL_SET.has(value);
}

export function initBrowserStabilitySignals(product: string, surface: string): void {
  const normalizedProduct = parseProductId(product) ?? PRODUCT_ID;
  const normalizedSurface = STABILITY_SURFACES.has(surface) ? surface : 'cloud';
  for (const signal of BROWSER_STABILITY_SIGNALS) {
    browserStabilitySignalsTotal.inc({ signal, product: normalizedProduct, surface: normalizedSurface }, 0);
  }
}

export function recordBrowserStabilitySignal(params: {
  signal: BrowserStabilitySignal;
  product: string;
  surface: string;
}): boolean {
  if (!BROWSER_STABILITY_SIGNAL_SET.has(params.signal)) return false;
  const product = parseProductId(params.product) ?? PRODUCT_ID;
  const surface = STABILITY_SURFACES.has(params.surface) ? params.surface : 'cloud';
  browserStabilitySignalsTotal.inc({ signal: params.signal, product, surface });
  return true;
}

export const mcpToolCallsTotal = new Counter({
  name: 'opengame_mcp_tool_calls_total',
  help: 'Total MCP tool callback invocations by tool name and outcome.',
  labelNames: ['tool', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const mcpToolCallDurationSeconds = new Histogram({
  name: 'opengame_mcp_tool_call_duration_seconds',
  help: 'Duration of MCP tool callback invocations in seconds.',
  labelNames: ['tool', 'outcome'] as const,
  buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [metricsRegistry],
});

/**
 * Route-less MCP outcome counter split by `caller_source` (`internal_pilot` vs `external_mcp`)
 * and bounded `failure_code`. Kept strictly separate from route-labeled HTTP histograms to
 * respect Prometheus cardinality limits.
 */
export const mcpToolOutcomesTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}mcp_tool_outcomes_total`,
  help: 'Total MCP tool call outcomes by product, caller_source, outcome, and failure_code.',
  labelNames: ['product', 'caller_source', 'outcome', 'failure_code'] as const,
  registers: [metricsRegistry],
});

export const oauthTokenRevocationsTotal = new Counter({
  name: `${METRIC_NAME_PREFIX}oauth_token_revocations_total`,
  help: 'Total OAuth 2.1 token revocations by reason.',
  labelNames: ['reason'] as const,
  registers: [metricsRegistry],
});

export interface BullMqQueueCollectorTarget {
  readonly name: string;
  getJobCounts(...types: string[]): Promise<Record<string, number>>;
  getWaiting(start?: number, end?: number): Promise<Array<{ timestamp?: number } | undefined>>;
}

const BULLMQ_TRACKED_STATES: readonly BullMqQueueState[] = ['waiting', 'active', 'delayed', 'failed'];
const BULLMQ_COLLECT_TIMEOUT_MS = 2_000;
const registeredBullMqQueues = new Map<string, BullMqQueueCollectorTarget>();
let activeRegisteredQueuesCollection: Promise<void> | null = null;

function collectRegisteredBullMqQueuesOnce(): Promise<void> {
  if (registeredBullMqQueues.size === 0) return Promise.resolve();
  if (!activeRegisteredQueuesCollection) {
    activeRegisteredQueuesCollection = collectBullMqQueueMetrics(
      Array.from(registeredBullMqQueues.values()),
    ).finally(() => {
      activeRegisteredQueuesCollection = null;
    });
  }
  return activeRegisteredQueuesCollection;
}

export const bullMqQueueJobs = new Gauge({
  name: 'opengame_bullmq_queue_jobs',
  help: 'Number of BullMQ jobs per queue and state.',
  labelNames: ['queue', 'state'] as const,
  registers: [metricsRegistry],
  async collect() {
    await collectRegisteredBullMqQueuesOnce();
  },
});

export const bullMqOldestWaitingSeconds = new Gauge({
  name: 'opengame_bullmq_oldest_waiting_seconds',
  help: 'Age in seconds of the oldest waiting job in a BullMQ queue.',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
  async collect() {
    await collectRegisteredBullMqQueuesOnce();
  },
});

export const bullMqJobsCompletedTotal = new Counter({
  name: 'opengame_bullmq_jobs_completed_total',
  help: 'Total BullMQ jobs completed by queue.',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});

export const bullMqJobsFailedTotal = new Counter({
  name: 'opengame_bullmq_jobs_failed_total',
  help: 'Total BullMQ jobs failed by queue.',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});

export const bullMqJobsStalledTotal = new Counter({
  name: 'opengame_bullmq_jobs_stalled_total',
  help: 'Total BullMQ jobs marked stalled by queue.',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});

const BULLMQ_JOB_DURATION_METRIC = 'opengame_bullmq_job_duration_seconds';
export const bullMqJobDurationSeconds = new Histogram({
  name: BULLMQ_JOB_DURATION_METRIC,
  help: 'BullMQ job execution duration in seconds.',
  labelNames: ['queue', 'outcome'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600],
  registers: [metricsRegistry],
});
export const bullMqJobWaitSeconds = createBullMqJobWaitHistogram(metricsRegistry, BULLMQ_JOB_DURATION_METRIC);

export const dependencyOperationsTotal = new Counter({
  name: 'opengame_dependency_operations_total',
  help: 'Total storage and cache dependency operations (PG, Redis, S3).',
  labelNames: ['dep', 'op', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const dependencyOperationDurationSeconds = new Histogram({
  name: 'opengame_dependency_operation_duration_seconds',
  help: 'Duration in seconds of storage and cache dependency operations.',
  labelNames: ['dep', 'op', 'outcome'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

// ---------------------------------------------------------------------------
// Recording & Instrumentation Helpers
// ---------------------------------------------------------------------------

export function elapsedSecondsSince(startNs: bigint): number {
  const diffNs = process.hrtime.bigint() - startNs;
  return diffNs > 0n ? Number(diffNs) / 1_000_000_000 : 0;
}

export function beginHttpInFlight(): () => void {
  httpInFlight.inc();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    httpInFlight.dec();
  };
}

export function recordHttpRequest(params: {
  method: string;
  route: string;
  status: number;
  durationSeconds: number;
}): void {
  const labels = {
    method: normalizeHttpMethodLabel(params.method),
    route: params.route,
    status: normalizeHttpStatusLabel(params.status),
  };
  httpRequestsTotal.inc(labels);
  httpRequestDurationSeconds.observe(labels, Math.max(0, params.durationSeconds));
}

export function recordAuthLoginAttempt(params: {
  flow: AuthLoginFlow | string; outcome: BinaryOutcome;
  failureCode?: string; httpStatus?: number; synthetic?: boolean;
}): void {
  if (params.synthetic) return;
  const flow = AUTH_LOGIN_FLOWS.has(params.flow) ? params.flow : 'other';
  if (params.outcome === 'ok') return void authLoginAttemptsTotal.inc({ flow, outcome: 'ok', failure_category: 'none', failure_code: 'none' });
  const { category, code } = classifyAuthLoginFailure(params.failureCode, params.httpStatus);
  authLoginAttemptsTotal.inc({ flow, outcome: 'error', failure_category: category, failure_code: code });
}

export function trackPilotSseStream(): (outcome: PilotSseOutcome) => void {
  pilotSseActiveStreams.inc();
  let finished = false;
  return (outcome: PilotSseOutcome) => {
    if (finished) return;
    finished = true;
    pilotSseActiveStreams.dec();
    pilotSseStreamsTotal.inc({ outcome });
  };
}

export function recordPilotRequest(op: PilotRequestOp | string, outcome: BinaryOutcome): void {
  pilotRequestsTotal.inc({ op: normalizePilotRequestOp(op), outcome });
}

export function recordPilotGrantToken(op: PilotGrantTokenOp, outcome: BinaryOutcome): void {
  pilotGrantTokensTotal.inc({ op: normalizePilotGrantOp(op), outcome });
}

export function recordUpgradeHandoffFailure(params: {
  stage: UpgradeHandoffFailureStage;
  kind: UpgradeHandoffFailureKind;
  status: number;
}): void {
  const stage = UPGRADE_HANDOFF_FAILURE_STAGES.has(params.stage) ? params.stage : 'handoff_ticket';
  const kind: UpgradeHandoffFailureKind =
    params.kind === 'error_page_redisplay' ? 'error_page_redisplay' : 'raw_error';
  const rawStatus = String(params.status);
  const status = UPGRADE_HANDOFF_STATUSES.has(rawStatus) ? rawStatus : '503';
  upgradeHandoffFailuresTotal.inc({ stage, kind, status });
}

export function recordSuperAgentTurn(studio: string, result: string | undefined): void {
  const [outcome, reason] = typeof result === 'string' && Object.hasOwn(TURN_RESULTS, result)
    ? TURN_RESULTS[result as keyof typeof TURN_RESULTS]
    : TURN_RESULTS.OTHER;
  superAgentTurnsTotal.inc({ studio: TURN_STUDIOS.has(studio) ? studio : 'none', outcome, reason });
}

installGatewayMetrics({ recordPilotRequest, recordSuperAgentTurn, trackPilotSseStream });

export function recordMcpToolCall(params: {
  tool: string;
  outcome: BinaryOutcome;
  durationSeconds: number;
  knownTool?: boolean;
}): void {
  const labels = {
    tool: normalizeMcpToolLabel(params.tool, params.knownTool),
    outcome: params.outcome,
  };
  mcpToolCallsTotal.inc(labels);
  mcpToolCallDurationSeconds.observe(labels, Math.max(0, params.durationSeconds));
}

export function recordMcpToolOutcome(params: {
  product: string | undefined;
  callerSource: McpCallerSource;
  outcome: BinaryOutcome;
  failureCode?: string;
}): void {
  mcpToolOutcomesTotal.inc({
    product: normalizeProductLabel(params.product),
    caller_source: params.callerSource,
    outcome: params.outcome,
    failure_code: params.outcome === 'ok' ? 'none' : normalizeMcpToolFailureCode(params.failureCode),
  });
}

export function recordOAuthTokenRevocation(reason: OAuthRevocationReason | string): void {
  oauthTokenRevocationsTotal.inc({
    reason: OAUTH_REVOCATION_REASONS.has(reason) ? reason : 'other',
  });
}

export function recordBullMqJobCompleted(queue: QueueName | string): void {
  bullMqJobsCompletedTotal.inc({ queue: normalizeBullMqQueueLabel(queue) });
}

export function recordBullMqJobFailed(queue: QueueName | string): void {
  bullMqJobsFailedTotal.inc({ queue: normalizeBullMqQueueLabel(queue) });
}

export function recordBullMqJobStalled(queue: QueueName | string): void {
  bullMqJobsStalledTotal.inc({ queue: normalizeBullMqQueueLabel(queue) });
}

export function recordBullMqJobDuration(
  queue: QueueName | string,
  outcome: BullMqJobOutcome,
  durationSeconds: number,
): void {
  bullMqJobDurationSeconds.observe(
    { queue: normalizeBullMqQueueLabel(queue), outcome },
    Math.max(0, durationSeconds),
  );
}

export interface BullMqWorkerEventsSource {
  on(event: 'completed', listener: (...args: unknown[]) => void): unknown;
  on(event: 'failed', listener: (...args: unknown[]) => void): unknown;
  on(event: 'stalled', listener: (...args: unknown[]) => void): unknown;
  on(event: 'active', listener: (job: BullMqClaimedJobTiming) => void): unknown;
}

export function instrumentBullMqWorker(queue: QueueName | string, worker: BullMqWorkerEventsSource): void {
  const queueLabel = normalizeBullMqQueueLabel(queue);
  worker.on('active', (job) => observeBullMqJobWait(bullMqJobWaitSeconds, queueLabel, job));
  worker.on('completed', () => {
    bullMqJobsCompletedTotal.inc({ queue: queueLabel });
  });
  worker.on('failed', () => {
    bullMqJobsFailedTotal.inc({ queue: queueLabel });
  });
  worker.on('stalled', () => {
    bullMqJobsStalledTotal.inc({ queue: queueLabel });
  });
}

function isBullMqDelayedControlError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: unknown }).name === 'DelayedError');
}

export async function runWithBullMqJobDuration<T>(queue: QueueName | string, fn: () => Promise<T>): Promise<T> {
  const startNs = process.hrtime.bigint();
  try {
    const result = await fn();
    recordBullMqJobDuration(queue, 'completed', elapsedSecondsSince(startNs));
    return result;
  } catch (error) {
    if (!isBullMqDelayedControlError(error)) {
      recordBullMqJobDuration(queue, 'failed', elapsedSecondsSince(startNs));
    }
    throw error;
  }
}

export function registerBullMqQueuesForMetrics(queues: readonly BullMqQueueCollectorTarget[]): () => void {
  for (const queue of queues) {
    registeredBullMqQueues.set(queue.name, queue);
  }
  return () => {
    for (const queue of queues) {
      if (registeredBullMqQueues.get(queue.name) === queue) {
        registeredBullMqQueues.delete(queue.name);
      }
    }
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function collectBullMqQueueMetrics(
  queues: readonly BullMqQueueCollectorTarget[],
  options: { nowMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? BULLMQ_COLLECT_TIMEOUT_MS;

  await Promise.all(
    queues.map(async (queue) => {
      const queueLabel = normalizeBullMqQueueLabel(queue.name);
      try {
        const [counts, oldestWaiting] = await withTimeout(
          Promise.all([
            queue.getJobCounts(...BULLMQ_TRACKED_STATES),
            queue.getWaiting(0, 0),
          ]),
          timeoutMs,
        );
        for (const state of BULLMQ_TRACKED_STATES) {
          const count = counts[state];
          bullMqQueueJobs.set(
            { queue: queueLabel, state },
            typeof count === 'number' && Number.isFinite(count) ? count : 0,
          );
        }
        const oldestTimestamp = oldestWaiting[0]?.timestamp;
        const oldestAgeSec =
          typeof oldestTimestamp === 'number' && Number.isFinite(oldestTimestamp)
            ? Math.max(0, (nowMs - oldestTimestamp) / 1000)
            : 0;
        bullMqOldestWaitingSeconds.set({ queue: queueLabel }, oldestAgeSec);
      } catch {
        // Keep /metrics available even if a queue count query times out or Redis blips.
      }
    }),
  );
}

export function recordDependencyOperation(params: {
  dep: DependencyName;
  op: string;
  outcome: BinaryOutcome;
  durationSeconds: number;
}): void {
  const labels = {
    dep: normalizeDependencyName(params.dep),
    op: normalizeDependencyOp(params.op),
    outcome: params.outcome,
  };
  dependencyOperationsTotal.inc(labels);
  dependencyOperationDurationSeconds.observe(labels, Math.max(0, params.durationSeconds));
}

export async function observeDependencyOp<T>(
  dep: DependencyName,
  op: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startNs = process.hrtime.bigint();
  try {
    const result = await fn();
    recordDependencyOperation({
      dep,
      op,
      outcome: 'ok',
      durationSeconds: elapsedSecondsSince(startNs),
    });
    return result;
  } catch (error) {
    recordDependencyOperation({
      dep,
      op,
      outcome: 'error',
      durationSeconds: elapsedSecondsSince(startNs),
    });
    throw error;
  }
}

export async function renderPrometheusMetrics(): Promise<string> {
  return metricsRegistry.metrics();
}

const PROXY_FORWARD_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'cf-connecting-ip',
  'true-client-ip',
] as const;

type HeaderCollection = Headers | IncomingHttpHeaders;

function readHeaderValue(headers: HeaderCollection, name: string): string | undefined {
  if (headers instanceof Headers) {
    const value = headers.get(name);
    return value?.trim() || undefined;
  }
  const raw = headers[name.toLowerCase()];
  if (Array.isArray(raw)) {
    const joined = raw.map((part) => part.trim()).filter(Boolean).join(', ');
    return joined || undefined;
  }
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function normalizeIpLiteral(rawIp: string): string {
  let candidate = rawIp.trim().toLowerCase();
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }
  const zoneIndex = candidate.indexOf('%');
  if (zoneIndex >= 0) {
    candidate = candidate.slice(0, zoneIndex);
  }
  if (candidate.startsWith('::ffff:')) {
    candidate = candidate.slice('::ffff:'.length);
  }
  return candidate;
}

/**
 * Returns true only for loopback (`127.0.0.0/8`, `::1`), RFC1918 private (`10/8`, `172.16/12`,
 * `192.168/16`), RFC6598 (`100.64/10`), and IPv6 ULA (`fc00::/7`) addresses.
 * Excludes link-local/cloud metadata (`169.254.0.0/16`) and all public addresses.
 */
export function isInternalOrLoopbackIp(rawIp: string): boolean {
  const ip = normalizeIpLiteral(rawIp);
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 127 || a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (family === 6) {
    if (ip === '::1') return true;
    const firstSegment = ip.split(':')[0] ?? '';
    if (firstSegment.length === 4) {
      const value = Number.parseInt(firstSegment, 16);
      if ((value & 0xfe00) === 0xfc00) return true;
    }
    return false;
  }
  return false;
}

function parseHostname(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return '';
  let host = trimmed;
  if (host.startsWith('[')) {
    const closeIdx = host.indexOf(']');
    if (closeIdx <= 1) return '';
    host = host.slice(1, closeIdx);
  } else {
    const firstColon = host.indexOf(':');
    const lastColon = host.lastIndexOf(':');
    if (firstColon > 0 && firstColon === lastColon) {
      host = host.slice(0, firstColon);
    }
  }
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/**
 * Accepts loopback/private IPs and cluster-internal DNS names, rejecting public FQDNs so
 * public Ingress traffic cannot reach `/metrics` unauthenticated.
 */
export function isInternalMetricsHost(rawHost: string): boolean {
  const hostname = parseHostname(rawHost);
  if (!hostname) return false;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (isInternalOrLoopbackIp(hostname)) return true;
  if (!hostname.includes('.')) return true;
  return (
    hostname.endsWith('.svc') ||
    hostname.endsWith('.cluster.local') ||
    hostname.endsWith('.internal')
  );
}

export function hasProxyForwardHeaders(headers: HeaderCollection): boolean {
  return PROXY_FORWARD_HEADERS.some((name) => readHeaderValue(headers, name) !== undefined);
}

function matchesMetricsBearerToken(headers: HeaderCollection, expectedToken: string | undefined): boolean {
  const expected = expectedToken?.trim();
  if (!expected) return false;
  const auth = readHeaderValue(headers, 'authorization');
  if (!auth) return false;
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (!match) return false;
  const presented = match[1].trim();
  if (!presented) return false;
  const expectedDigest = createHash('sha256').update(expected).digest();
  const presentedDigest = createHash('sha256').update(presented).digest();
  return timingSafeEqual(expectedDigest, presentedDigest);
}

function extractUrlHost(requestUrl: string): string {
  try {
    return new URL(requestUrl, 'http://127.0.0.1').host;
  } catch {
    return '';
  }
}

/**
 * Authorizes a `/metrics` scrape if either a valid `METRICS_AUTH_TOKEN` Bearer token is presented
 * OR the request arrives directly over an internal/loopback network without proxy forwarding headers
 * and targets an internal/loopback host (e.g., Pod IP or cluster Service DNS).
 */
export function isMetricsScrapeAuthorized(options: {
  readonly headers: HeaderCollection;
  readonly requestUrl: string;
  readonly remoteAddress?: string;
  readonly authToken?: string;
}): boolean {
  if (matchesMetricsBearerToken(options.headers, options.authToken)) {
    return true;
  }
  if (options.remoteAddress !== undefined && !isInternalOrLoopbackIp(options.remoteAddress)) {
    return false;
  }
  if (hasProxyForwardHeaders(options.headers)) {
    return false;
  }
  const host = readHeaderValue(options.headers, 'host') ?? extractUrlHost(options.requestUrl);
  return isInternalMetricsHost(host);
}

export function resetMetricsForTests(): void {
  metricsRegistry.resetMetrics();
  initializeTurnCounters();
  initializeMcpRecoveryFailureCounters();
}
