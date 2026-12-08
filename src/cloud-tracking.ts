import crypto from 'node:crypto';
import { TracertNode, type FlushResult as TracertFlushResult } from '@powerformer/tracert/node';
import { isEntitlementHookId, type EntitlementHookId } from '../shared/entitlement-hooks.ts';
import { resolveNodeProductId } from '../shared/product-identity.ts';
import {
  CLOUD_ALLOWED_STUDIO_EVENTS,
  CLOUD_BLOCKED_SURFACE_AREAS,
  buildBrowserTracertConfig,
  buildBrowserTrackingRuntimeConfig,
  isCloudBrowserEventAllowed as isCloudBrowserEventAllowedShared,
  isCloudFullTrackingEnabled,
  normalizeTracertEnvironment,
  type BrowserTracertConfig,
  type BrowserTrackingRuntimeConfig,
} from '../shared/tracking-runtime-config.ts';
import {
  createTracker,
  deviceContext,
  modelId as modelIdPattern,
  slug as slugPattern,
  uuid,
  validProperties,
} from '../tracking/core.ts';
import {
  cloudStudioEvents,
  mcpAuthMethods,
  mcpOAuthErrorCodes,
  mcpOAuthGrantTypes,
  mcpPublishApprovalActions,
  mcpPublishApprovalTargets,
  mcpRawToolNames,
  mcpToolNames,
  omEvents,
  type McpAuthMethod,
  type McpOAuthErrorCode,
  type McpOAuthGrantType,
  type McpOAuthStage,
  type McpPublishApprovalAction,
  type McpPublishApprovalDecision,
  type McpPublishApprovalStage,
  type McpPublishApprovalTarget,
} from '../tracking/events.ts';
import { validHostContext, type HostContext } from '../tracking/host.ts';
import { createPosthogSender, type PosthogEventIdentity } from '../tracking/node.ts';
import {
  exportFailureCodes,
  exportFailureStages,
  gameToolFields,
  mediaGenerationEntrySurfaces,
  mediaGenerationModes,
  normalizeMcpCallerSurface,
  resolveCanonicalMcpToolName,
  resolveKernelToolStudioId,
  safeCapabilityId,
  toolFailureFields,
  toolInputFields,
  webLoginStages,
  type McpCallerSurface,
  type MediaGenerationDestination,
  type MediaGenerationEntrySurface,
  type MediaGenerationMode,
  type WebLoginStage,
} from '../tracking/tool-fields.ts';
import { runtimeEnv } from '../shared/runtime-env.ts';

export { CLOUD_ALLOWED_STUDIO_EVENTS, CLOUD_BLOCKED_SURFACE_AREAS, isCloudFullTrackingEnabled };

const MAX_BROWSER_BATCH_SIZE = 25;
// Cloud pods aggregate browser telemetry from many concurrent users through one shared tracker;
// size the buffer above the single-user desktop default (64) so bursts of legitimate events do not
// drop conversion events while keeping each PostHog /batch/ request within its 16-event / 64 KB cap.
const STUDIO_TRACKER_MAX_QUEUE = 1024;
const SERVER_TRACKER_MAX_QUEUE = 512;
const STUDIO_TRACKER_FLUSH_INTERVAL_MS = 500;
const MAX_IDENTITY_LENGTH = 256;
const MAX_IDENTITY_CACHE = 8192;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
const CODE_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const MCP_TOOL_NAME_SET: ReadonlySet<string> = new Set(mcpToolNames);
const EXPORT_FAILURE_STAGE_SET: ReadonlySet<string> = new Set(exportFailureStages);
const EXPORT_FAILURE_CODE_SET: ReadonlySet<string> = new Set(exportFailureCodes);
const WEB_LOGIN_STAGE_SET: ReadonlySet<string> = new Set(webLoginStages);
const WEB_SIGN_IN_ERROR_CODE_SET: ReadonlySet<string> = new Set([
  'connector_unavailable',
  'setup_failed',
  'interrupted',
  'authorization_expired',
  'credentials_rejected',
]);
const WEB_SIGN_IN_ERROR_KIND_SET: ReadonlySet<string> = new Set([
  'network_error',
  'browser_open_error',
  'oauth_timeout',
  'oauth_denied',
  'invalid_state',
  'credential_persist_error',
  'internal_error',
  'unknown',
]);
const WEB_SIGN_IN_CANCEL_SOURCE_SET: ReadonlySet<string> = new Set([
  'app',
  'browser',
  'shutdown',
  'silent_sync',
]);

export type CloudSuperAgentEventName =
  | 'super_agent_turn_result'
  | 'super_agent_turn_feedback'
  | 'super_agent_approval_result';

const CLOUD_SUPER_AGENT_EVENT_SET: ReadonlySet<string> = new Set<CloudSuperAgentEventName>([
  'super_agent_turn_result',
  'super_agent_turn_feedback',
  'super_agent_approval_result',
]);

export interface CloudTrackingOptions {
  readonly tracertFetch?: typeof fetch;
  readonly posthogFetch?: typeof fetch;
  readonly serviceEntrypoint?: 'api' | 'worker-media' | 'worker-render';
}

export interface BrowserBatchActor {
  readonly userId?: string | null;
  readonly deviceId?: string | null;
}

export function isCloudBrowserEventAllowed(raw: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  return isCloudBrowserEventAllowedShared(raw, env);
}

export interface CloudTrackingHandle {
  isEnabled(): boolean;
  isPosthogEnabled(): boolean;
  isTracertEnabled(): boolean;
  lockReason(): 'environment' | null;
  browserConfig(): BrowserTrackingRuntimeConfig;
  acceptBrowserBatch(payload: unknown, actor?: BrowserBatchActor): number;
  trackWebSignInResult(params: {
    outcome: 'success' | 'failure' | 'cancelled';
    webFailedStage?: WebLoginStage;
    errorCode?: 'connector_unavailable' | 'setup_failed' | 'interrupted' | 'authorization_expired' | 'credentials_rejected';
    errorKind?: 'network_error' | 'browser_open_error' | 'oauth_timeout' | 'oauth_denied' | 'invalid_state' | 'credential_persist_error' | 'internal_error' | 'unknown';
    cancelSource?: 'app' | 'browser' | 'shutdown' | 'silent_sync';
    httpStatus?: number;
    isNewUser?: boolean;
    hookId?: string | null;
    entryId?: string | null;
    deviceId?: string | null;
    userId?: string | null;
    durationMs?: number;
  }): void;
  trackWorkGenerationStage(params: {
    workId: string;
    projectId: string;
    stage: 'started' | 'generated' | 'edited' | 'exported';
    taskType: 'create' | 'modify';
    versionId?: string | null;
    revision?: string | null;
    exportRoute?: 'mcp' | 'studio';
    userId?: string | null;
    entrypoint?: 'mcp' | 'worker';
  }): void;
  trackMediaGenerationRequested(params: {
    modality: 'image' | 'video' | 'audio';
    userId?: string | null;
    entrySurface?: MediaGenerationEntrySurface;
    destination?: MediaGenerationDestination;
    generationMode?: MediaGenerationMode;
    capabilityId?: string | null;
    referenceCount?: number;
    isEdit?: boolean;
    hasIdempotencyKey?: boolean;
    hostContext?: HostContext;
  }): void;
  trackMediaGenerationSubmitted(params: {
    modality: 'image' | 'video' | 'audio';
    jobId: string;
    userId?: string | null;
    entrySurface?: MediaGenerationEntrySurface;
    destination?: MediaGenerationDestination;
    generationMode?: MediaGenerationMode;
    modelProvider?: string | null;
    modelId?: string | null;
    capabilityId?: string | null;
    referenceCount?: number;
    isEdit?: boolean;
    hasIdempotencyKey?: boolean;
    attemptKind?: 'initial' | 'resume' | 'retry_save';
    hostContext?: HostContext;
  }): void;
  trackMediaGenerationResult(params: {
    modality: 'image' | 'video' | 'audio';
    jobId: string;
    jobState: 'completed' | 'failed' | 'cancelled';
    assetCount: number;
    userId?: string | null;
    entrySurface?: MediaGenerationEntrySurface;
    destination?: MediaGenerationDestination;
    generationMode?: MediaGenerationMode;
    modelProvider?: string | null;
    modelId?: string | null;
    capabilityId?: string | null;
    referenceCount?: number;
    isEdit?: boolean;
    durationMs?: number;
    attemptKind?: 'initial' | 'resume' | 'retry_save';
    hostContext?: HostContext;
  }): void;
  trackTaskAccepted(params: {
    taskId: string;
    taskType: 'asset_import' | 'edit' | 'export';
    projectId?: string | null;
    acceptedAt: Date | string;
    deadlineAt: Date | string;
    runId?: string | null;
    operationId?: string | null;
    userId?: string | null;
    entrypoint?: 'mcp' | 'worker';
  }): void;
  trackTaskTerminal(params: {
    taskId: string;
    taskType: 'asset_import' | 'edit' | 'export';
    projectId?: string | null;
    outcome: 'success' | 'failure' | 'unknown' | 'cancelled';
    applied: 'true' | 'false' | 'unknown';
    terminalAt: Date | string;
    errorCode?: string | null;
    runId?: string | null;
    operationId?: string | null;
    userId?: string | null;
    entrypoint?: 'mcp' | 'worker';
  }): void;
  trackExportResult(params: {
    jobId: string;
    jobState: 'completed' | 'failed' | 'cancelled';
    durationMs: number;
    technicalCheck: 'passed' | 'failed' | 'unknown';
    failureStage?: string | null;
    errorCode?: string | null;
    userId?: string | null;
  }): void;
  trackMcpToolFinished(params: {
    canonicalToolName: string;
    publicToolName?: string;
    rawToolName?: string;
    args?: unknown;
    result?: unknown;
    callerSurface?: McpCallerSurface;
    hostContext?: HostContext;
    callId?: string;
    operationId?: string | null;
    accepted: boolean;
    outcome: 'success' | 'failure' | 'partial' | 'cancelled' | 'unknown';
    durationMs: number;
    replayed?: boolean;
    error?: unknown;
    userId?: string | null;
  }): void;
  trackMcpOAuthResult(params: {
    stage: McpOAuthStage;
    outcome: 'success' | 'denied' | 'failure';
    grantType?: string | null;
    loginRequired?: boolean;
    errorCode?: string | null;
    httpStatus?: number;
    hostContext?: HostContext;
    userId?: string | null;
  }): void;
  trackMcpInitializeResult(params: {
    callerSurface?: McpCallerSurface;
    authMethod?: string | null;
    protocolMode: 'streamable_http' | 'modern';
    supportsMcpAppsUi: boolean;
    outcome: 'success' | 'failure';
    httpStatus?: number;
    hostContext?: HostContext;
    userId?: string | null;
  }): void;
  trackMcpPublishApproval(params: {
    stage: McpPublishApprovalStage;
    publishTarget?: string | null;
    action?: string | null;
    decision: McpPublishApprovalDecision;
    callerSurface?: McpCallerSurface;
    projectId?: string | null;
    hostContext?: HostContext;
    userId?: string | null;
  }): void;
  trackWebShareView(params: {
    publishTarget?: string | null;
    shareId?: string | null;
    projectId?: string | null;
  }): void;
  trackSuperAgentEvent(params: {
    event: CloudSuperAgentEventName;
    properties: Record<string, unknown>;
    userId?: string | null;
    eventId?: string;
    hostContext?: HostContext;
  }): void;
  flush(options?: { timeoutMs?: number }): Promise<TracertFlushResult | null>;
  shutdown(options?: { timeoutMs?: number }): Promise<void>;
}

export function cloudTrackingLockReason(env: NodeJS.ProcessEnv = process.env): 'environment' | null {
  const telemetry = (runtimeEnv.with(env).get('telemetry') ?? '').toLowerCase();
  const dnt = (env.DO_NOT_TRACK ?? '').trim();
  return ['0', 'false', 'off'].includes(telemetry) || dnt === '1' ? 'environment' : null;
}

function disabledCloudTracking(reason: 'environment' | null): CloudTrackingHandle {
  const browserRuntimeConfig = buildBrowserTrackingRuntimeConfig({
    posthogEnabled: false,
    allowlistEnabled: false,
    locked: true,
    reason: reason ?? 'cloud',
    tracert: null,
  });
  return {
    isEnabled: () => false,
    isPosthogEnabled: () => false,
    isTracertEnabled: () => false,
    lockReason: () => reason,
    browserConfig: () => browserRuntimeConfig,
    acceptBrowserBatch: () => 0,
    trackWebSignInResult: () => {},
    trackWorkGenerationStage: () => {},
    trackMediaGenerationRequested: () => {},
    trackMediaGenerationSubmitted: () => {},
    trackMediaGenerationResult: () => {},
    trackTaskAccepted: () => {},
    trackTaskTerminal: () => {},
    trackExportResult: () => {},
    trackMcpToolFinished: () => {},
    trackMcpOAuthResult: () => {},
    trackMcpInitializeResult: () => {},
    trackMcpPublishApproval: () => {},
    trackWebShareView: () => {},
    trackSuperAgentEvent: () => {},
    flush: async () => null,
    shutdown: async () => {},
  };
}

function resolveNodeTracertEndpoint(
  endpoint: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined | null {
  if (!endpoint) return undefined;
  if (!endpoint.startsWith('/')) return endpoint;
  const rawOrigin = runtimeEnv.with(env).get('publicOrigin') ?? '';
  if (!rawOrigin) return null;
  try {
    const origin = new URL(rawOrigin);
    const isHttps = origin.protocol === 'https:';
    const isLoopbackHttp =
      origin.protocol === 'http:' && LOOPBACK_HOSTS.has(origin.hostname.toLowerCase());
    if (!isHttps && !isLoopbackHttp) return null;
    return new URL(endpoint, origin.origin).toString();
  } catch {
    return null;
  }
}

export function sanitizeHookId(value: string | null | undefined): EntitlementHookId | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return isEntitlementHookId(trimmed) ? trimmed : undefined;
}

export function sanitizeEntryId(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return uuid.test(trimmed) ? trimmed : undefined;
}

function sanitizeIdentity(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_IDENTITY_LENGTH ? trimmed : undefined;
}

export function sanitizeBrowserDeviceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return DEVICE_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function sanitizeCode(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return CODE_PATTERN.test(trimmed) ? trimmed : undefined;
}

function toIsoTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

function clampDurationMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(86_400_000, Math.round(value)));
}

function sanitizeMediaEntrySurface(value: unknown): MediaGenerationEntrySurface | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return (mediaGenerationEntrySurfaces as readonly string[]).includes(trimmed)
    ? (trimmed as MediaGenerationEntrySurface)
    : undefined;
}

function sanitizeMediaGenerationMode(value: unknown): MediaGenerationMode | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return (mediaGenerationModes as readonly string[]).includes(trimmed)
    ? (trimmed as MediaGenerationMode)
    : undefined;
}

function normalizeMcpOAuthGrantType(value: string | null | undefined): McpOAuthGrantType | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const trimmed = value.trim();
  return (mcpOAuthGrantTypes as readonly string[]).includes(trimmed)
    ? (trimmed as McpOAuthGrantType)
    : 'other';
}

function normalizeMcpOAuthErrorCode(value: string | null | undefined): McpOAuthErrorCode | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const trimmed = value.trim();
  return (mcpOAuthErrorCodes as readonly string[]).includes(trimmed)
    ? (trimmed as McpOAuthErrorCode)
    : 'other';
}

function normalizeMcpAuthMethod(value: string | null | undefined): McpAuthMethod {
  if (typeof value !== 'string' || !value.trim()) return 'other';
  const trimmed = value.trim();
  return (mcpAuthMethods as readonly string[]).includes(trimmed)
    ? (trimmed as McpAuthMethod)
    : 'other';
}

function normalizeMcpPublishApprovalTarget(value: string | null | undefined): McpPublishApprovalTarget {
  if (typeof value !== 'string' || !value.trim()) return 'other';
  const trimmed = value.trim().toLowerCase();
  return (mcpPublishApprovalTargets as readonly string[]).includes(trimmed)
    ? (trimmed as McpPublishApprovalTarget)
    : 'other';
}

function normalizeMcpPublishApprovalAction(value: string | null | undefined): McpPublishApprovalAction {
  if (typeof value !== 'string' || !value.trim()) return 'other';
  const trimmed = value.trim().toLowerCase();
  return (mcpPublishApprovalActions as readonly string[]).includes(trimmed)
    ? (trimmed as McpPublishApprovalAction)
    : 'other';
}

function sanitizeModelProvider(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return slugPattern.test(normalized) ? normalized : undefined;
}

function sanitizeModelId(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return modelIdPattern.test(trimmed) ? trimmed : undefined;
}

function sanitizeNonNegativeInt(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(86_400_000, Math.round(value)));
}

function deterministicEventUuid(seed: string): string {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function normalizeExportFailureStage(
  raw: string | null | undefined,
): (typeof exportFailureStages)[number] {
  if (!raw) return 'unknown';
  const normalized = raw.trim().toLowerCase();
  if (EXPORT_FAILURE_STAGE_SET.has(normalized)) {
    return normalized as (typeof exportFailureStages)[number];
  }
  if (normalized === 'hydrating' || normalized === 'enqueue') return 'queued';
  if (normalized === 'uploading') return 'finalize';
  return 'unknown';
}

function normalizeExportFailureCode(
  raw: string | null | undefined,
): (typeof exportFailureCodes)[number] {
  if (!raw) return 'EXPORT_FAILED';
  const normalized = raw.trim().toUpperCase();
  if (EXPORT_FAILURE_CODE_SET.has(normalized)) {
    return normalized as (typeof exportFailureCodes)[number];
  }
  if (normalized === 'EXPORT_UPLOAD_FAILED') return 'EXPORT_FINALIZE_FAILED';
  return 'EXPORT_FAILED';
}

function stableDeploymentInstallationId(env: NodeJS.ProcessEnv, host: string, token: string): string {
  const vars = runtimeEnv.with(env);
  const configured = vars.get('trackingInstallationId') ?? '';
  if (uuid.test(configured)) return configured;
  const seed = `${vars.get('publicOrigin') || host}:${token.slice(0, 12)}`;
  const bytes = crypto.createHash('sha256').update(`openmotion-cloud-tracking:${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Env-controlled PostHog + Tracert web/server/worker runtime configuration for OpenMotion Cloud.
 *
 * - PostHog stays disabled unless `APP_TRACKING_ENABLED=1/true` and a valid
 *   public PostHog token (`APP_POSTHOG_TOKEN` or `APP_POSTHOG_KEY=phc_...`) are set.
 * - Tracert web/server reporting stays disabled unless `APP_TRACERT_SPM_A` is set.
 * - Self-hosted deployments with neither configured emit zero telemetry.
 * - Both channels honor `APP_TELEMETRY=0`, `DO_NOT_TRACK=1`, test-context
 *   suppression (unless `APP_TRACKING_TEST_RUN_ID` is set), strict shared browser allowlist
 *   (unless `APP_CLOUD_TRACKING_FULL=1`), and fail-closed validation.
 */
export function createCloudTracking(
  appVersion: string,
  env: NodeJS.ProcessEnv = process.env,
  options: CloudTrackingOptions = {},
): CloudTrackingHandle {
  const lockReason = cloudTrackingLockReason(env);
  if (lockReason !== null) {
    return disabledCloudTracking(lockReason);
  }
  const testing = Boolean(env.NODE_TEST_CONTEXT) || (env.NODE_ENV ?? '').trim().toLowerCase() === 'test';
  const vars = runtimeEnv.with(env);
  if (testing && !vars.has('trackingTestRunId')) {
    return disabledCloudTracking(null);
  }

  const flag = (vars.get('trackingEnabled') ?? '').toLowerCase();
  const token = vars.get('posthogToken') || vars.get('posthogKey') || '';
  // An explicitly empty host disables PostHog instead of falling back to the default host.
  const host = (vars.isSet('posthogHost') ? vars.raw('posthogHost') ?? '' : 'https://us.i.posthog.com').trim();
  const rawEnv = (vars.raw('trackingEnv') ?? (testing ? 'test' : (env.NODE_ENV ?? 'production'))).trim().toLowerCase();
  const trackingEnv: 'development' | 'test' | 'production' =
    rawEnv === 'development' || rawEnv === 'test' ? rawEnv : 'production';

  const tracertConfig: BrowserTracertConfig | null = buildBrowserTracertConfig({
    spmA: vars.raw('tracertSpmA'),
    endpoint: vars.raw('tracertEndpoint'),
    environment: normalizeTracertEnvironment(rawEnv, trackingEnv === 'production' ? 'prod' : 'test'),
    appVersion,
  });

  const product = resolveNodeProductId({ env });
  const posthogRequested = (flag === '1' || flag === 'true') && /^phc_[A-Za-z0-9_]+$/.test(token) && Boolean(host);
  const eventIdentities = new Map<string, PosthogEventIdentity>();
  const rememberEventIdentity = (eventId: string, identity: PosthogEventIdentity): void => {
    eventIdentities.set(eventId, identity);
    if (eventIdentities.size > MAX_IDENTITY_CACHE) {
      const oldest = eventIdentities.keys().next().value;
      if (oldest !== undefined) eventIdentities.delete(oldest);
    }
  };

  let sender: ReturnType<typeof createPosthogSender> | null = null;
  if (posthogRequested) {
    try {
      sender = createPosthogSender({
        host,
        token,
        identity: {
          installation_id: stableDeploymentInstallationId(env, host, token),
          utm_source: `${product}_web`,
          created_at: '2026-01-01T00:00:00.000Z',
        },
        appVersion,
        env: trackingEnv,
        channel: 'cloud_web',
        testRunId: vars.get('trackingTestRunId'),
        resolveEventIdentity: (event) => eventIdentities.get(event.event_id),
        ...(options.posthogFetch ? { fetch: options.posthogFetch } : {}),
      });
    } catch {
      sender = null;
    }
  }

  let tracertNode: TracertNode | null = null;
  if (tracertConfig) {
    const nodeEndpoint = resolveNodeTracertEndpoint(tracertConfig.endpoint, env);
    if (nodeEndpoint !== null) {
      try {
        tracertNode = new TracertNode({
          spmA: tracertConfig.spmA,
          ...(nodeEndpoint ? { endpoint: nodeEndpoint } : {}),
          environment: tracertConfig.environment,
          appVersion: tracertConfig.appVersion ?? appVersion,
          defaultProperties: {
            product,
            entrypoint: options.serviceEntrypoint ?? 'api',
            env: tracertConfig.environment,
            channel: 'cloud_web',
          },
          ...(options.tracertFetch ? { fetch: options.tracertFetch } : {}),
        });
      } catch {
        tracertNode = null;
      }
    }
  }

  const posthogReady = sender !== null;
  if (!posthogReady && !tracertConfig) {
    return disabledCloudTracking(null);
  }

  const isActive = () => cloudTrackingLockReason(env) === null;
  const isPosthogActive = () => posthogReady && isActive();
  const isTracertActive = () => Boolean(tracertConfig) && isActive();
  const tracertServerSeen = new Set<string>();

  const studioTracker = sender
    ? createTracker({
        registry: cloudStudioEvents,
        entrypoint: 'studio',
        enabled: true,
        maxQueue: STUDIO_TRACKER_MAX_QUEUE,
        flushIntervalMs: STUDIO_TRACKER_FLUSH_INTERVAL_MS,
        isEnabled: isPosthogActive,
        send: sender,
      })
    : null;

  const serverTracker = sender
    ? createTracker({
        registry: omEvents,
        entrypoint: 'mcp',
        enabled: true,
        maxQueue: SERVER_TRACKER_MAX_QUEUE,
        flushIntervalMs: STUDIO_TRACKER_FLUSH_INTERVAL_MS,
        isEnabled: isPosthogActive,
        send: sender,
      })
    : null;

  const workerTracker = sender
    ? createTracker({
        registry: omEvents,
        entrypoint: 'worker',
        enabled: true,
        maxQueue: SERVER_TRACKER_MAX_QUEUE,
        flushIntervalMs: STUDIO_TRACKER_FLUSH_INTERVAL_MS,
        isEnabled: isPosthogActive,
        send: sender,
      })
    : null;

  const apiTracker = sender
    ? createTracker({
        registry: omEvents,
        entrypoint: 'api',
        enabled: true,
        maxQueue: SERVER_TRACKER_MAX_QUEUE,
        flushIntervalMs: STUDIO_TRACKER_FLUSH_INTERVAL_MS,
        isEnabled: isPosthogActive,
        send: sender,
      })
    : null;

  function emitServerEvent(params: {
    event: keyof typeof omEvents & string;
    entrypoint: 'mcp' | 'worker' | 'api';
    properties: Record<string, unknown>;
    userId?: string | null;
    deviceId?: string | null;
    anonymousId?: string | null;
    hostContext?: HostContext;
    eventId?: string;
    occurredAt?: Date;
    tracertEntrypoint?: string;
  }): void {
    if (!isActive()) return;
    const targetTracker =
      params.entrypoint === 'worker'
        ? workerTracker
        : params.entrypoint === 'api'
          ? apiTracker
          : serverTracker;
    const posthogOn = Boolean(targetTracker && isPosthogActive());
    const tracertOn = Boolean(tracertNode && isTracertActive());
    if (!posthogOn && !tracertOn) return;

    const cleanProps: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(params.properties)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        cleanProps[key] = value;
      }
    }
    if (!validProperties(omEvents, params.event, cleanProps)) return;

    const eventId =
      params.eventId && uuid.test(params.eventId) ? params.eventId : crypto.randomUUID();
    const occurredAt = params.occurredAt ?? new Date();
    const trimmedUserId = sanitizeIdentity(params.userId);
    const safeDeviceId = sanitizeBrowserDeviceId(params.deviceId);
    const trimmedAnonId = sanitizeIdentity(params.anonymousId) ?? safeDeviceId ?? eventId;
    const safeHostContext = params.hostContext && validHostContext(params.hostContext)
      ? params.hostContext
      : undefined;

    if (posthogOn && targetTracker) {
      rememberEventIdentity(eventId, {
        distinct_id: trimmedUserId ?? trimmedAnonId,
        ...(safeDeviceId ? { device_id: safeDeviceId, device_id_source: 'browser' as const } : {}),
        ...(trimmedUserId ? { user_id: trimmedUserId } : {}),
      });
      const status = targetTracker.ingest({
        event: params.event,
        event_id: eventId,
        occurred_at: occurredAt.toISOString(),
        entrypoint: params.entrypoint,
        ...deviceContext(),
        ...(safeHostContext ? { host_context: safeHostContext } : {}),
        properties: cleanProps,
      });
      if (status === 'duplicate') return;
    } else if (tracertServerSeen.has(eventId)) {
      return;
    }

    tracertServerSeen.add(eventId);
    if (tracertServerSeen.size > 2048) {
      const oldest = tracertServerSeen.values().next().value;
      if (oldest !== undefined) tracertServerSeen.delete(oldest);
    }

    if (tracertOn && tracertNode) {
      try {
        tracertNode.capture({
          event: params.event,
          uuid: eventId,
          timestamp: occurredAt,
          identity: trimmedUserId
            ? { userId: trimmedUserId }
            : { anonymousId: trimmedAnonId },
          properties: {
            ...cleanProps,
            ...(safeHostContext ? safeHostContext : {}),
            ...(params.tracertEntrypoint ? { entrypoint: params.tracertEntrypoint } : {}),
          },
        });
      } catch {
        // Server telemetry must never disrupt request or worker execution.
      }
    }
  }

  async function drainPosthogTracker(
    tracker: { flush(): Promise<string>; pending(): number } | null,
    timeoutMs: number,
  ): Promise<void> {
    if (!tracker) return;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (tracker.pending() > 0 && Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      let timer: ReturnType<typeof setTimeout> | undefined;
      const receipt = await Promise.race([
        tracker.flush(),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), remaining);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (
        receipt === 'timeout' ||
        receipt === 'disabled' ||
        receipt === 'empty' ||
        receipt === 'retry'
      ) {
        break;
      }
    }
  }

  return {
    isEnabled: isActive,
    isPosthogEnabled: isPosthogActive,
    isTracertEnabled: isTracertActive,
    lockReason: () => cloudTrackingLockReason(env),
    browserConfig() {
      const currentLock = cloudTrackingLockReason(env);
      if (currentLock !== null) {
        return buildBrowserTrackingRuntimeConfig({
          posthogEnabled: false,
          allowlistEnabled: false,
          locked: true,
          reason: currentLock,
          tracert: null,
        });
      }
      return buildBrowserTrackingRuntimeConfig({
        posthogEnabled: posthogReady,
        allowlistEnabled: !isCloudFullTrackingEnabled(env),
        locked: true,
        reason: 'cloud',
        tracert: tracertConfig,
      });
    },
    acceptBrowserBatch(payload: unknown, actor?: BrowserBatchActor): number {
      if (!studioTracker || !isPosthogActive()) return 0;
      const payloadObj =
        payload && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as { events?: unknown; device_id?: unknown })
          : null;
      const items = Array.isArray(payload)
        ? payload
        : payloadObj && Array.isArray(payloadObj.events)
          ? payloadObj.events
          : [];

      const safeUserId = sanitizeIdentity(actor?.userId);
      const safeDeviceId = sanitizeBrowserDeviceId(actor?.deviceId ?? payloadObj?.device_id);
      const identityOverride: PosthogEventIdentity | null =
        safeUserId || safeDeviceId
          ? {
              distinct_id: safeUserId ?? safeDeviceId,
              ...(safeDeviceId ? { device_id: safeDeviceId, device_id_source: 'browser' as const } : {}),
              ...(safeUserId ? { user_id: safeUserId } : {}),
            }
          : null;

      let accepted = 0;
      for (const raw of items.slice(0, MAX_BROWSER_BATCH_SIZE)) {
        if (!raw || typeof raw !== 'object') continue;
        const record = raw as { entrypoint?: unknown; event_id?: unknown };
        if (record.entrypoint !== 'studio') continue;
        if (!isCloudBrowserEventAllowed(raw, env)) continue;
        const status = studioTracker.ingest(raw);
        if (status === 'queued') {
          if (identityOverride && typeof record.event_id === 'string') {
            rememberEventIdentity(record.event_id, identityOverride);
          }
          accepted++;
        }
      }
      return accepted;
    },
    trackWebSignInResult({
      outcome,
      webFailedStage,
      errorCode,
      errorKind,
      cancelSource,
      httpStatus,
      isNewUser,
      hookId,
      entryId,
      deviceId,
      userId,
      durationMs,
    }) {
      const attemptId = crypto.randomUUID();
      const defaultEditorLogin = product === 'opengame' ? 'opengame_editor_login' : 'openmotion_editor_login';
      const resolvedHookId = sanitizeHookId(hookId);
      const safeHook: EntitlementHookId | 'openmotion_editor_login' | 'opengame_editor_login' =
        resolvedHookId ?? defaultEditorLogin;
      const safeEntry = sanitizeEntryId(entryId);
      const safeDeviceId = sanitizeBrowserDeviceId(deviceId);
      const trimmedUserId = sanitizeIdentity(userId);
      const safeAmrUserId = trimmedUserId && CODE_PATTERN.test(trimmedUserId) ? trimmedUserId : undefined;
      const safeWebFailedStage =
        outcome === 'failure' && webFailedStage && WEB_LOGIN_STAGE_SET.has(webFailedStage)
          ? webFailedStage
          : undefined;
      const safeErrorCode =
        outcome === 'failure' && errorCode && WEB_SIGN_IN_ERROR_CODE_SET.has(errorCode)
          ? errorCode
          : undefined;
      const safeErrorKind =
        outcome === 'failure' && errorKind && WEB_SIGN_IN_ERROR_KIND_SET.has(errorKind)
          ? errorKind
          : undefined;
      const safeCancelSource =
        outcome === 'cancelled' && cancelSource && WEB_SIGN_IN_CANCEL_SOURCE_SET.has(cancelSource)
          ? cancelSource
          : undefined;
      const safeHttpStatus =
        outcome === 'failure' &&
        typeof httpStatus === 'number' &&
        Number.isInteger(httpStatus) &&
        httpStatus >= 100 &&
        httpStatus <= 599
          ? httpStatus
          : undefined;

      emitServerEvent({
        event: 'account_sign_in_result',
        entrypoint: 'api',
        userId: trimmedUserId,
        deviceId: safeDeviceId,
        anonymousId: safeDeviceId ?? safeEntry ?? attemptId,
        tracertEntrypoint: 'api',
        properties: {
          attempt_id: attemptId,
          outcome,
          ...(typeof isNewUser === 'boolean' ? { is_new_user: isNewUser } : {}),
          source_product: product,
          source_detail: safeHook,
          ...(resolvedHookId ? { hook_id: resolvedHookId } : {}),
          ...(safeEntry ? { entry_id: safeEntry } : {}),
          ...(safeAmrUserId ? { amr_user_id: safeAmrUserId } : {}),
          ...(safeWebFailedStage ? { web_failed_stage: safeWebFailedStage } : {}),
          ...(safeErrorCode ? { error_code: safeErrorCode } : {}),
          ...(safeErrorKind ? { error_kind: safeErrorKind } : {}),
          ...(safeCancelSource ? { cancel_source: safeCancelSource } : {}),
          ...(safeHttpStatus !== undefined ? { http_status: safeHttpStatus } : {}),
          connector_version: 'web-oidc',
          resumed: false,
          duration_ms: clampDurationMs(durationMs ?? 0),
        },
      });
    },
    trackWorkGenerationStage({
      workId,
      projectId,
      stage,
      taskType,
      versionId,
      revision,
      exportRoute,
      userId,
      entrypoint = 'mcp',
    }) {
      if (!uuid.test(workId)) return;
      const safeProjectId = sanitizeCode(projectId);
      if (!safeProjectId) return;
      const safeVersionId = sanitizeCode(versionId);
      const safeRevision = sanitizeCode(revision);

      emitServerEvent({
        event: 'work_generation_stage',
        entrypoint,
        eventId: deterministicEventUuid(`openmotion:work_generation_stage:${workId}:${stage}`),
        userId,
        anonymousId: workId,
        properties: {
          work_id: workId,
          project_id: safeProjectId,
          stage,
          task_type: taskType,
          ...(safeVersionId ? { version_id: safeVersionId } : {}),
          ...(safeRevision ? { revision: safeRevision } : {}),
          ...(stage === 'exported' && exportRoute ? { export_route: exportRoute } : {}),
        },
      });
    },
    trackMediaGenerationRequested({
      modality,
      userId,
      entrySurface,
      destination,
      generationMode,
      capabilityId,
      referenceCount,
      isEdit,
      hasIdempotencyKey,
      hostContext,
    }) {
      const safeEntrySurface = sanitizeMediaEntrySurface(entrySurface);
      const safeMode = sanitizeMediaGenerationMode(generationMode);
      const safeCapId = safeCapabilityId(capabilityId);
      const safeRefCount = sanitizeNonNegativeInt(referenceCount);
      emitServerEvent({
        event: 'media_generation_requested',
        entrypoint: 'worker',
        userId,
        hostContext,
        properties: {
          modality,
          executor_kind: 'gateway',
          ...(safeEntrySurface ? { entry_surface: safeEntrySurface } : {}),
          ...(destination === 'library' || destination === 'project' ? { destination } : {}),
          ...(safeMode ? { generation_mode: safeMode } : {}),
          ...(safeCapId ? { capability_id: safeCapId } : {}),
          ...(safeRefCount !== undefined ? { reference_count: safeRefCount } : {}),
          ...(typeof isEdit === 'boolean' ? { is_edit: isEdit } : {}),
          ...(typeof hasIdempotencyKey === 'boolean' ? { has_idempotency_key: hasIdempotencyKey } : {}),
        },
      });
    },
    trackMediaGenerationSubmitted({
      modality,
      jobId,
      userId,
      entrySurface,
      destination,
      generationMode,
      modelProvider,
      modelId,
      capabilityId,
      referenceCount,
      isEdit,
      hasIdempotencyKey,
      attemptKind,
      hostContext,
    }) {
      if (!uuid.test(jobId)) return;
      const safeEntrySurface = sanitizeMediaEntrySurface(entrySurface);
      const safeMode = sanitizeMediaGenerationMode(generationMode);
      const safeProvider = sanitizeModelProvider(modelProvider);
      const safeModel = sanitizeModelId(modelId);
      const safeCapId = safeCapabilityId(capabilityId);
      const safeRefCount = sanitizeNonNegativeInt(referenceCount);
      emitServerEvent({
        event: 'media_generation_submitted',
        entrypoint: 'worker',
        userId,
        anonymousId: jobId,
        hostContext,
        properties: {
          modality,
          job_id: jobId,
          executor_kind: 'gateway',
          ...(safeEntrySurface ? { entry_surface: safeEntrySurface } : {}),
          ...(destination === 'library' || destination === 'project' ? { destination } : {}),
          ...(safeMode ? { generation_mode: safeMode } : {}),
          ...(safeProvider ? { model_provider: safeProvider } : {}),
          ...(safeModel ? { model_id: safeModel } : {}),
          ...(safeCapId ? { capability_id: safeCapId } : {}),
          ...(safeRefCount !== undefined ? { reference_count: safeRefCount } : {}),
          ...(typeof isEdit === 'boolean' ? { is_edit: isEdit } : {}),
          ...(typeof hasIdempotencyKey === 'boolean' ? { has_idempotency_key: hasIdempotencyKey } : {}),
          ...(attemptKind === 'initial' || attemptKind === 'resume' || attemptKind === 'retry_save'
            ? { attempt_kind: attemptKind }
            : {}),
        },
      });
    },
    trackMediaGenerationResult({
      modality,
      jobId,
      jobState,
      assetCount,
      userId,
      entrySurface,
      destination,
      generationMode,
      modelProvider,
      modelId,
      capabilityId,
      referenceCount,
      isEdit,
      durationMs,
      attemptKind,
      hostContext,
    }) {
      if (!uuid.test(jobId)) return;
      const safeEntrySurface = sanitizeMediaEntrySurface(entrySurface);
      const safeMode = sanitizeMediaGenerationMode(generationMode);
      const safeProvider = sanitizeModelProvider(modelProvider);
      const safeModel = sanitizeModelId(modelId);
      const safeCapId = safeCapabilityId(capabilityId);
      const safeRefCount = sanitizeNonNegativeInt(referenceCount);
      const safeDurationMs = sanitizeNonNegativeInt(durationMs);
      emitServerEvent({
        event: 'media_generation_result',
        entrypoint: 'worker',
        userId,
        anonymousId: jobId,
        hostContext,
        properties: {
          modality,
          job_id: jobId,
          job_state: jobState,
          asset_count: Math.max(0, Math.min(86_400_000, Math.round(assetCount))),
          executor_kind: 'gateway',
          ...(safeEntrySurface ? { entry_surface: safeEntrySurface } : {}),
          ...(destination === 'library' || destination === 'project' ? { destination } : {}),
          ...(safeMode ? { generation_mode: safeMode } : {}),
          ...(safeProvider ? { model_provider: safeProvider } : {}),
          ...(safeModel ? { model_id: safeModel } : {}),
          ...(safeCapId ? { capability_id: safeCapId } : {}),
          ...(safeRefCount !== undefined ? { reference_count: safeRefCount } : {}),
          ...(typeof isEdit === 'boolean' ? { is_edit: isEdit } : {}),
          ...(safeDurationMs !== undefined ? { duration_ms: safeDurationMs } : {}),
          ...(attemptKind === 'initial' || attemptKind === 'resume' || attemptKind === 'retry_save'
            ? { attempt_kind: attemptKind }
            : {}),
        },
      });
    },
    trackTaskAccepted({
      taskId,
      taskType,
      projectId,
      acceptedAt,
      deadlineAt,
      runId,
      operationId,
      userId,
      entrypoint = 'worker',
    }) {
      if (!uuid.test(taskId)) return;
      const safeProjectId = sanitizeCode(projectId);
      const safeRunId = runId && uuid.test(runId) ? runId : undefined;
      const safeOpId = operationId && uuid.test(operationId) ? operationId : undefined;

      emitServerEvent({
        event: 'task_accepted',
        entrypoint,
        userId,
        anonymousId: taskId,
        properties: {
          task_id: taskId,
          task_type: taskType,
          ...(safeProjectId ? { project_id: safeProjectId } : {}),
          ...(safeRunId ? { run_id: safeRunId } : {}),
          ...(safeOpId ? { operation_id: safeOpId } : {}),
          accepted_at: toIsoTimestamp(acceptedAt),
          deadline_at: toIsoTimestamp(deadlineAt),
        },
      });
    },
    trackTaskTerminal({
      taskId,
      taskType,
      projectId,
      outcome,
      applied,
      terminalAt,
      errorCode,
      runId,
      operationId,
      userId,
      entrypoint = 'worker',
    }) {
      if (!uuid.test(taskId)) return;
      const safeProjectId = sanitizeCode(projectId);
      const safeErrorCode = outcome === 'failure' ? sanitizeCode(errorCode) : undefined;
      const safeRunId = runId && uuid.test(runId) ? runId : undefined;
      const safeOpId = operationId && uuid.test(operationId) ? operationId : undefined;

      emitServerEvent({
        event: 'task_terminal',
        entrypoint,
        userId,
        anonymousId: taskId,
        properties: {
          task_id: taskId,
          task_type: taskType,
          ...(safeProjectId ? { project_id: safeProjectId } : {}),
          ...(safeRunId ? { run_id: safeRunId } : {}),
          ...(safeOpId ? { operation_id: safeOpId } : {}),
          outcome,
          applied,
          terminal_at: toIsoTimestamp(terminalAt),
          ...(safeErrorCode ? { error_code: safeErrorCode } : {}),
        },
      });
    },
    trackExportResult({
      jobId,
      jobState,
      durationMs,
      technicalCheck,
      failureStage,
      errorCode,
      userId,
    }) {
      if (!uuid.test(jobId)) return;
      emitServerEvent({
        event: 'export_result',
        entrypoint: 'worker',
        userId,
        anonymousId: jobId,
        properties: {
          job_id: jobId,
          job_state: jobState,
          duration_ms: clampDurationMs(durationMs),
          technical_check: technicalCheck,
          ...(jobState === 'failed'
            ? {
                failure_stage: normalizeExportFailureStage(failureStage),
                error_code: normalizeExportFailureCode(errorCode),
              }
            : {}),
        },
      });
    },
    trackMcpToolFinished({
      canonicalToolName,
      publicToolName,
      rawToolName,
      args,
      result,
      callerSurface,
      hostContext,
      callId,
      operationId,
      accepted,
      outcome,
      durationMs,
      replayed,
      error,
      userId,
    }) {
      const publicName = publicToolName ?? canonicalToolName;
      const rawName = rawToolName ?? publicName;
      const isV2Tool = rawName.startsWith('opendesign_');
      const resolvedCanonical = isV2Tool
        ? resolveCanonicalMcpToolName(rawName, args, result)
        : canonicalToolName;
      if (!MCP_TOOL_NAME_SET.has(resolvedCanonical)) return;

      const rawToolForTracking = mcpRawToolNames.includes(rawName)
        ? rawName
        : mcpRawToolNames.includes(publicName)
          ? publicName
          : undefined;
      const studioId = resolveKernelToolStudioId(publicName, args, result);
      const safeCallerSurface = normalizeMcpCallerSurface(callerSurface);
      const safeCallId = callId && uuid.test(callId) ? callId : crypto.randomUUID();
      const safeOpId = operationId && uuid.test(operationId) ? operationId : undefined;
      const inputDimensions = publicToolName ? toolInputFields(publicToolName, args) : {};
      const gameDimensions = gameToolFields(isV2Tool ? rawName : resolvedCanonical, args, result);
      const failureDimensions = outcome === 'failure' ? toolFailureFields(error) : {};

      emitServerEvent({
        event: 'mcp_tool_finished',
        entrypoint: 'mcp',
        userId,
        anonymousId: safeCallId,
        hostContext,
        tracertEntrypoint: 'mcp',
        properties: {
          tool_name: resolvedCanonical,
          ...(rawToolForTracking ? { raw_tool_name: rawToolForTracking } : {}),
          kernel_version: isV2Tool ? 'v2' : 'v1',
          ...(studioId ? { studio_id: studioId } : {}),
          ...(safeCallerSurface ? { caller_surface: safeCallerSurface } : {}),
          ...inputDimensions,
          ...gameDimensions,
          call_id: safeCallId,
          ...(safeOpId ? { operation_id: safeOpId } : {}),
          accepted,
          outcome,
          duration_ms: clampDurationMs(durationMs),
          ...(replayed !== undefined ? { replayed } : {}),
          ...failureDimensions,
        },
      });
    },
    trackMcpOAuthResult({
      stage,
      outcome,
      grantType,
      loginRequired,
      errorCode,
      httpStatus,
      hostContext,
      userId,
    }) {
      const safeGrantType = stage === 'token_exchange' ? normalizeMcpOAuthGrantType(grantType) : undefined;
      const safeErrorCode = outcome !== 'success' ? normalizeMcpOAuthErrorCode(errorCode) : undefined;
      const safeHttpStatus =
        typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599
          ? httpStatus
          : undefined;
      emitServerEvent({
        event: 'mcp_oauth_result',
        entrypoint: 'api',
        tracertEntrypoint: 'api',
        userId,
        hostContext,
        properties: {
          stage,
          outcome,
          ...(safeGrantType ? { grant_type: safeGrantType } : {}),
          ...(typeof loginRequired === 'boolean' ? { login_required: loginRequired } : {}),
          ...(safeErrorCode ? { error_code: safeErrorCode } : {}),
          ...(safeHttpStatus !== undefined ? { http_status: safeHttpStatus } : {}),
        },
      });
    },
    trackMcpInitializeResult({
      callerSurface,
      authMethod,
      protocolMode,
      supportsMcpAppsUi,
      outcome,
      httpStatus,
      hostContext,
      userId,
    }) {
      const safeCallerSurface = normalizeMcpCallerSurface(callerSurface) ?? 'external_mcp';
      const safeHttpStatus =
        typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599
          ? httpStatus
          : undefined;
      emitServerEvent({
        event: 'mcp_initialize_result',
        entrypoint: 'mcp',
        tracertEntrypoint: 'mcp',
        userId,
        hostContext,
        properties: {
          caller_surface: safeCallerSurface,
          auth_method: normalizeMcpAuthMethod(authMethod),
          protocol_mode: protocolMode,
          supports_mcp_apps_ui: Boolean(supportsMcpAppsUi),
          outcome,
          ...(safeHttpStatus !== undefined ? { http_status: safeHttpStatus } : {}),
        },
      });
    },
    trackMcpPublishApproval({
      stage,
      publishTarget,
      action,
      decision,
      callerSurface,
      projectId,
      hostContext,
      userId,
    }) {
      const safeCallerSurface = normalizeMcpCallerSurface(callerSurface);
      const safeProjectId = sanitizeCode(projectId);
      const entrypoint = stage === 'requested' && safeCallerSurface ? 'mcp' : 'api';
      emitServerEvent({
        event: 'mcp_publish_approval_result',
        entrypoint,
        tracertEntrypoint: entrypoint,
        userId,
        hostContext,
        properties: {
          stage,
          publish_target: normalizeMcpPublishApprovalTarget(publishTarget),
          action: normalizeMcpPublishApprovalAction(action),
          decision,
          ...(safeCallerSurface ? { caller_surface: safeCallerSurface } : {}),
          ...(safeProjectId ? { project_id: safeProjectId } : {}),
        },
      });
    },
    trackWebShareView({ publishTarget, shareId, projectId }) {
      const safeShareId = sanitizeEntryId(shareId);
      const safeProjectId = sanitizeCode(projectId);
      emitServerEvent({
        event: 'web_share_view',
        entrypoint: 'api',
        tracertEntrypoint: 'api',
        properties: {
          publish_target: normalizeMcpPublishApprovalTarget(publishTarget),
          ...(safeShareId ? { share_id: safeShareId } : {}),
          ...(safeProjectId ? { project_id: safeProjectId } : {}),
        },
      });
    },
    trackSuperAgentEvent({ event, properties, userId, eventId, hostContext }) {
      if (!CLOUD_SUPER_AGENT_EVENT_SET.has(event)) return;
      emitServerEvent({
        event,
        entrypoint: 'worker',
        tracertEntrypoint: 'worker',
        userId,
        eventId,
        hostContext,
        properties,
      });
    },
    async flush(flushOptions) {
      const timeoutMs = flushOptions?.timeoutMs ?? 3000;
      await Promise.allSettled([
        drainPosthogTracker(studioTracker, timeoutMs),
        drainPosthogTracker(serverTracker, timeoutMs),
        drainPosthogTracker(workerTracker, timeoutMs),
        drainPosthogTracker(apiTracker, timeoutMs),
      ]);
      if (!tracertNode || !isTracertActive()) return null;
      try {
        return await tracertNode.flush({ timeoutMs });
      } catch {
        return null;
      }
    },
    async shutdown(shutdownOptions) {
      const timeoutMs = shutdownOptions?.timeoutMs ?? 3000;
      await Promise.allSettled([
        drainPosthogTracker(studioTracker, timeoutMs),
        drainPosthogTracker(serverTracker, timeoutMs),
        drainPosthogTracker(workerTracker, timeoutMs),
        drainPosthogTracker(apiTracker, timeoutMs),
        tracertNode ? tracertNode.shutdown({ timeoutMs }) : Promise.resolve(),
      ]);
      studioTracker?.close();
      serverTracker?.close();
      workerTracker?.close();
      apiTracker?.close();
    },
  };
}
