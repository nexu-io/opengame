import { ProviderError } from '../../gateway/network.ts';
import {
  BALANCE_GATE_ERROR_CODES,
  BILLING_ATTENTION_ERROR_CODES,
  CONCURRENCY_GATE_ERROR_CODES,
  PLAN_GATE_ERROR_CODES,
} from '../../shared/monetization-gate.ts';
import type { AssetModality } from '../db/schema/blobs-assets.ts';
import { GatewayError, normalizeGatewayErrorCode } from '../services/model-gateway.ts';

export class MediaJobCancelledError extends Error {
  constructor() {
    super('COMMAND_CANCELLED');
    this.name = 'MediaJobCancelledError';
  }
}

export function isMediaJobCancelledError(error: unknown): boolean {
  return error instanceof MediaJobCancelledError;
}

export interface BalanceCircuitBlock {
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface MediaQueueCoordinationStore {
  getConcurrencyCooldownUntil(workspaceId: string, modality: AssetModality, nowMs?: number): Promise<number | null>;
  setConcurrencyCooldown(workspaceId: string, modality: AssetModality, ttlMs: number, nowMs?: number): Promise<void>;
  clearConcurrencyCooldown(workspaceId: string, modality: AssetModality): Promise<void>;
  tryAcquireConcurrencyProbe?(workspaceId: string, modality: AssetModality, ttlMs?: number, nowMs?: number): Promise<boolean>;
  clearConcurrencyProbe?(workspaceId: string, modality: AssetModality): Promise<void>;
  getBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality: AssetModality;
    modelId: string;
    nowMs?: number;
  }): Promise<BalanceCircuitBlock | null>;
  setBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality?: AssetModality;
    modelId?: string;
    errorCode: string;
    errorMessage: string;
    ttlMs: number;
    nowMs?: number;
  }): Promise<void>;
}

export interface MediaDownloadSemaphore {
  run<T>(fn: () => Promise<T>): Promise<T>;
  readonly activeCount: number;
  readonly maxPermits: number;
}

export const DEFAULT_MEDIA_DOWNLOAD_CONCURRENCY = 5;
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const DEFAULT_COOPERATIVE_POLL_INTERVAL_MS = 4_000;
export const DEFAULT_STALE_CLAIM_TIMEOUT_MS = 90_000;
export const DEFAULT_CONCURRENCY_COOLDOWN_MS = 12_000;
export const DEFAULT_CONCURRENCY_PROBE_TTL_MS = 2_500;
export const DEFAULT_CONCURRENCY_POLL_BASE_MS = 10_000;
export const DEFAULT_BALANCE_CIRCUIT_TTL_MS = 45_000;

const FREE_GRANT_EXEMPT_MODEL_ID = 'nano-banana-3-lite';
const MAX_SINGLE_STEP_RETRY_AFTER_MS = 60_000;
const BUSY_JITTER_RATIO = 0.2;

const TRANSIENT_SERVER_BUSY_CODES = new Set<string>([
  'rate_limited',
  'rate_limit_exceeded',
  'upstream_rate_limited',
  'server_busy',
  'upstream_capacity_unavailable',
  'provider_concurrency_exceeded',
  'too_many_requests',
]);

const EXPIRED_CACHED_REFERENCE_CODES = new Set<string>([
  'asset_not_found',
  'asset_expired',
  'reference_not_found',
  'input_not_found',
  'upload_expired',
  'not_found',
]);

export function createMediaDownloadSemaphore(
  maxPermits = DEFAULT_MEDIA_DOWNLOAD_CONCURRENCY,
): MediaDownloadSemaphore {
  const limit = Math.max(1, Math.trunc(maxPermits));
  let active = 0;
  const waiters: Array<() => void> = [];
  const release = () => {
    const next = waiters.shift();
    if (next) {
      // Transfer the permit directly without dropping `active`, preventing a new caller arriving
      // in the microtask gap from jumping ahead and exceeding `limit`.
      next();
      return;
    }
    active = Math.max(0, active - 1);
  };
  return {
    get activeCount() {
      return active;
    },
    maxPermits: limit,
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= limit) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      } else {
        active += 1;
      }
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}

function paceKey(workspaceId: string, modality: AssetModality): string {
  return `om:media:pace:${workspaceId}:${modality}`;
}

function probeKey(workspaceId: string, modality: AssetModality): string {
  return `om:media:pace_probe:${workspaceId}:${modality}`;
}

function accountBalanceBlockKey(workspaceId: string, actorId: string): string {
  return `om:media:balance_block:${workspaceId}:${actorId}`;
}

function modelBalanceBlockKey(
  workspaceId: string,
  actorId: string,
  modality: AssetModality,
  modelId: string,
): string {
  return `om:media:balance_block:${workspaceId}:${actorId}:${modality}:${modelId}`;
}

function parseCooldownUntil(raw: string | null, nowMs: number): number | null {
  if (!raw) return null;
  const untilMs = Number(raw);
  return Number.isFinite(untilMs) && untilMs > nowMs ? untilMs : null;
}

function parseBalanceBlockJson(chosen: string | null): BalanceCircuitBlock | null {
  if (!chosen) return null;
  try {
    const parsed = JSON.parse(chosen) as { errorCode?: unknown; errorMessage?: unknown };
    if (typeof parsed.errorCode === 'string' && parsed.errorCode) {
      return {
        errorCode: parsed.errorCode,
        errorMessage:
          typeof parsed.errorMessage === 'string' && parsed.errorMessage
            ? parsed.errorMessage
            : 'Insufficient balance',
      };
    }
  } catch {
    // fail-open: ignore malformed coordination payload.
  }
  return null;
}

function resolveBalanceWriteTarget(params: {
  workspaceId: string;
  actorId: string;
  modality?: AssetModality;
  modelId?: string;
  errorCode: string;
  errorMessage: string;
  ttlMs: number;
}): { key: string; payload: string; roundedTtl: number } | null {
  const roundedTtl = Math.round(params.ttlMs);
  if (roundedTtl <= 0) return null;
  if (params.modelId === FREE_GRANT_EXEMPT_MODEL_ID && params.modality) return null;
  const key =
    params.modality && params.modelId
      ? modelBalanceBlockKey(params.workspaceId, params.actorId, params.modality, params.modelId)
      : accountBalanceBlockKey(params.workspaceId, params.actorId);
  return {
    key,
    payload: JSON.stringify({ errorCode: params.errorCode, errorMessage: params.errorMessage }),
    roundedTtl,
  };
}

export class InMemoryMediaQueueCoordinationStore implements MediaQueueCoordinationStore {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();

  private read(key: string, nowMs: number): string | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async getConcurrencyCooldownUntil(
    workspaceId: string,
    modality: AssetModality,
    nowMs = Date.now(),
  ): Promise<number | null> {
    return parseCooldownUntil(this.read(paceKey(workspaceId, modality), nowMs), nowMs);
  }

  async setConcurrencyCooldown(
    workspaceId: string,
    modality: AssetModality,
    ttlMs: number,
    nowMs = Date.now(),
  ): Promise<void> {
    const rounded = Math.round(ttlMs);
    if (rounded <= 0) return;
    const expiresAt = nowMs + rounded;
    this.entries.set(paceKey(workspaceId, modality), { value: String(expiresAt), expiresAt });
  }

  async clearConcurrencyCooldown(workspaceId: string, modality: AssetModality): Promise<void> {
    this.entries.delete(paceKey(workspaceId, modality));
    this.entries.delete(probeKey(workspaceId, modality));
  }

  async tryAcquireConcurrencyProbe(
    workspaceId: string,
    modality: AssetModality,
    ttlMs = DEFAULT_CONCURRENCY_PROBE_TTL_MS,
    nowMs = Date.now(),
  ): Promise<boolean> {
    const key = probeKey(workspaceId, modality);
    if (this.read(key, nowMs) !== null) return false;
    const rounded = Math.max(10, Math.round(ttlMs));
    this.entries.set(key, { value: '1', expiresAt: nowMs + rounded });
    return true;
  }

  async clearConcurrencyProbe(workspaceId: string, modality: AssetModality): Promise<void> {
    this.entries.delete(probeKey(workspaceId, modality));
  }

  async getBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality: AssetModality;
    modelId: string;
    nowMs?: number;
  }): Promise<BalanceCircuitBlock | null> {
    const nowMs = params.nowMs ?? Date.now();
    const accountRaw = this.read(accountBalanceBlockKey(params.workspaceId, params.actorId), nowMs);
    const modelRaw =
      !accountRaw && params.modelId !== FREE_GRANT_EXEMPT_MODEL_ID
        ? this.read(modelBalanceBlockKey(params.workspaceId, params.actorId, params.modality, params.modelId), nowMs)
        : null;
    return parseBalanceBlockJson(accountRaw ?? modelRaw);
  }

  async setBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality?: AssetModality;
    modelId?: string;
    errorCode: string;
    errorMessage: string;
    ttlMs: number;
    nowMs?: number;
  }): Promise<void> {
    const target = resolveBalanceWriteTarget(params);
    if (!target) return;
    const nowMs = params.nowMs ?? Date.now();
    this.entries.set(target.key, { value: target.payload, expiresAt: nowMs + target.roundedTtl });
  }
}

export interface MinimalRedisCommandClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'PX', ttlMs: number, nx?: 'NX'): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export class RedisMediaQueueCoordinationStore implements MediaQueueCoordinationStore {
  private readonly redis: MinimalRedisCommandClient;

  constructor(redis: MinimalRedisCommandClient) {
    this.redis = redis;
  }

  async getConcurrencyCooldownUntil(
    workspaceId: string,
    modality: AssetModality,
    nowMs = Date.now(),
  ): Promise<number | null> {
    try {
      return parseCooldownUntil(await this.redis.get(paceKey(workspaceId, modality)), nowMs);
    } catch {
      // fail-open: Redis transient error falls back to normal AMR submission check.
      return null;
    }
  }

  async setConcurrencyCooldown(
    workspaceId: string,
    modality: AssetModality,
    ttlMs: number,
    nowMs = Date.now(),
  ): Promise<void> {
    const roundedTtl = Math.round(ttlMs);
    if (roundedTtl <= 0) return;
    try {
      await this.redis.set(paceKey(workspaceId, modality), String(nowMs + roundedTtl), 'PX', roundedTtl);
    } catch {
      // fail-open: best-effort pacing cooldown hint.
    }
  }

  async clearConcurrencyCooldown(workspaceId: string, modality: AssetModality): Promise<void> {
    try {
      await this.redis.del(paceKey(workspaceId, modality), probeKey(workspaceId, modality));
    } catch {
      // fail-open: cooldown expires naturally within 12s if Redis del fails.
    }
  }

  async tryAcquireConcurrencyProbe(
    workspaceId: string,
    modality: AssetModality,
    ttlMs = DEFAULT_CONCURRENCY_PROBE_TTL_MS,
  ): Promise<boolean> {
    const roundedTtl = Math.max(10, Math.round(ttlMs));
    try {
      const res = await this.redis.set(probeKey(workspaceId, modality), '1', 'PX', roundedTtl, 'NX');
      return res !== null;
    } catch {
      // fail-open: allow probe on Redis error so queued jobs never stall.
      return true;
    }
  }

  async clearConcurrencyProbe(workspaceId: string, modality: AssetModality): Promise<void> {
    try {
      await this.redis.del(probeKey(workspaceId, modality));
    } catch {
      // fail-open: probe key expires naturally within 2.5s.
    }
  }

  async getBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality: AssetModality;
    modelId: string;
  }): Promise<BalanceCircuitBlock | null> {
    try {
      const accountRaw = await this.redis.get(accountBalanceBlockKey(params.workspaceId, params.actorId));
      const modelRaw =
        !accountRaw && params.modelId !== FREE_GRANT_EXEMPT_MODEL_ID
          ? await this.redis.get(
              modelBalanceBlockKey(params.workspaceId, params.actorId, params.modality, params.modelId),
            )
          : null;
      return parseBalanceBlockJson(accountRaw ?? modelRaw);
    } catch {
      // fail-open: best-effort balance circuit-breaker lookup.
      return null;
    }
  }

  async setBalanceBlock(params: {
    workspaceId: string;
    actorId: string;
    modality?: AssetModality;
    modelId?: string;
    errorCode: string;
    errorMessage: string;
    ttlMs: number;
  }): Promise<void> {
    const target = resolveBalanceWriteTarget(params);
    if (!target) return;
    try {
      await this.redis.set(target.key, target.payload, 'PX', target.roundedTtl);
    } catch {
      // fail-open: best-effort balance circuit-breaker write.
    }
  }
}

export function defaultMaxConcurrencyQueueWindowMs(modality: AssetModality): number {
  return modality === 'video' ? 75 * 60_000 : 30 * 60_000;
}

export function defaultMaxBusyRequeues(modality: AssetModality): number {
  return modality === 'video' ? 10 : 5;
}

export function defaultMaxBusyQueueWindowMs(modality: AssetModality): number {
  return modality === 'video' ? 10 * 60_000 : 90_000;
}

export function defaultBusyBaseDelayMs(modality: AssetModality): number {
  return modality === 'video' ? 8_000 : 4_000;
}

function defaultMaxSingleStepDelayMs(modality: AssetModality): number {
  return modality === 'video' ? 60_000 : 30_000;
}

export const CLOUD_MEDIA_MODALITY_POLL_TIMEOUT_MS: Readonly<Record<AssetModality, number>> = {
  image: 15 * 60_000,
  audio: 15 * 60_000,
  video: 30 * 60_000,
};

export function resolveCloudMediaPollTimeoutMs(modality: AssetModality): number {
  return CLOUD_MEDIA_MODALITY_POLL_TIMEOUT_MS[modality];
}

export type CloudBusyClassification = {
  canRequeue: boolean;
  kind?: 'pre_submit_busy' | 'remote_terminal_busy';
  queueReason?: 'concurrency_limit' | 'server_busy';
  retryAfterMs?: number;
};

function isHardNonQueueableErrorCode(code: string): boolean {
  if (!code) return false;
  return (
    PLAN_GATE_ERROR_CODES.has(code)
    || BALANCE_GATE_ERROR_CODES.has(code)
    || code === 'model_limit_exceeded'
    || code === 'unauthorized'
    || code === 'unauthenticated'
    || code === 'forbidden_api_key'
    || code === 'invalid_request'
    || code === 'asset_too_large'
    || code === 'unsupported_media_type'
    || code === 'upstream_timeout'
    || code === 'timeout'
  );
}

export function classifyPreSubmitBusyError(error: unknown): CloudBusyClassification {
  if (!error || typeof error !== 'object') return { canRequeue: false };
  if ((error instanceof Error && error.name === 'TimeoutError') || isMediaJobCancelledError(error)) {
    return { canRequeue: false };
  }
  const outcomeUnknown =
    error instanceof GatewayError
      ? error.outcomeUnknown
      : (error as { outcomeUnknown?: unknown }).outcomeUnknown === true;
  if (outcomeUnknown) return { canRequeue: false };

  const status =
    error instanceof GatewayError
      ? error.status
      : error instanceof ProviderError
        ? error.status
        : typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : undefined;
  if (status === 408 || status === 504) return { canRequeue: false };

  const rawCode =
    error instanceof GatewayError
      ? error.code
      : typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : '';
  const rawUpstream =
    error instanceof GatewayError
      ? (error.upstreamCode ?? '')
      : error instanceof ProviderError
        ? (error.upstreamCode ?? '')
        : '';
  const code = rawCode ? normalizeGatewayErrorCode(rawCode) : '';
  const upstream = rawUpstream ? normalizeGatewayErrorCode(rawUpstream) : '';

  if (isHardNonQueueableErrorCode(code) || isHardNonQueueableErrorCode(upstream)) {
    return { canRequeue: false };
  }

  const retryAfterMs =
    error instanceof GatewayError && typeof error.retryAfterMs === 'number' && error.retryAfterMs > 0
      ? error.retryAfterMs
      : undefined;
  if (retryAfterMs !== undefined && retryAfterMs > MAX_SINGLE_STEP_RETRY_AFTER_MS) {
    return { canRequeue: false };
  }

  const isConcurrency =
    (code !== '' && CONCURRENCY_GATE_ERROR_CODES.has(code))
    || (upstream !== '' && CONCURRENCY_GATE_ERROR_CODES.has(upstream));
  const isBusy =
    isConcurrency
    || TRANSIENT_SERVER_BUSY_CODES.has(code)
    || TRANSIENT_SERVER_BUSY_CODES.has(upstream)
    || status === 429;
  if (!isBusy) return { canRequeue: false };

  return {
    canRequeue: true,
    kind: 'pre_submit_busy',
    queueReason: isConcurrency ? 'concurrency_limit' : 'server_busy',
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

export function classifyRemoteTerminalBusyError(pollError: {
  readonly code: string;
  readonly retryable?: boolean;
  readonly outcomeUnknown?: boolean;
  readonly upstreamCode?: string;
  readonly retryAfterMs?: number;
}): CloudBusyClassification {
  if (pollError.outcomeUnknown) return { canRequeue: false };
  const code = pollError.code ? normalizeGatewayErrorCode(pollError.code) : '';
  const upstream = pollError.upstreamCode ? normalizeGatewayErrorCode(pollError.upstreamCode) : '';
  if (isHardNonQueueableErrorCode(code) || isHardNonQueueableErrorCode(upstream)) {
    return { canRequeue: false };
  }
  const retryAfterMs =
    typeof pollError.retryAfterMs === 'number' && pollError.retryAfterMs > 0
      ? pollError.retryAfterMs
      : undefined;
  if (retryAfterMs !== undefined && retryAfterMs > MAX_SINGLE_STEP_RETRY_AFTER_MS) {
    return { canRequeue: false };
  }
  const isConcurrency =
    (code !== '' && CONCURRENCY_GATE_ERROR_CODES.has(code))
    || (upstream !== '' && CONCURRENCY_GATE_ERROR_CODES.has(upstream));
  const isProviderConcurrency =
    (code === 'provider_concurrency_exceeded' || upstream === 'provider_concurrency_exceeded')
    && pollError.retryable !== false;
  const isRetryableServerBusy =
    isProviderConcurrency
    || (
      pollError.retryable === true
      && (TRANSIENT_SERVER_BUSY_CODES.has(code) || TRANSIENT_SERVER_BUSY_CODES.has(upstream))
    );
  if (!isConcurrency && !isRetryableServerBusy) {
    return { canRequeue: false };
  }
  return {
    canRequeue: true,
    kind: 'remote_terminal_busy',
    queueReason: isConcurrency ? 'concurrency_limit' : 'server_busy',
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

export function classifyBalanceCircuitTrigger(error: unknown): {
  errorCode: string;
  errorMessage: string;
  accountWide: boolean;
} | null {
  if (!error || typeof error !== 'object') return null;
  const rawCode =
    error instanceof GatewayError
      ? error.code
      : typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : '';
  const rawUpstream =
    error instanceof GatewayError
      ? (error.upstreamCode ?? '')
      : error instanceof ProviderError
        ? (error.upstreamCode ?? '')
        : '';
  const normalizedCode = rawCode ? normalizeGatewayErrorCode(rawCode) : '';
  const normalizedUpstream = rawUpstream ? normalizeGatewayErrorCode(rawUpstream) : '';
  const matched =
    (BALANCE_GATE_ERROR_CODES.has(rawCode.toLowerCase()) && rawCode.toLowerCase())
    || (BALANCE_GATE_ERROR_CODES.has(rawUpstream.toLowerCase()) && rawUpstream.toLowerCase())
    || (BALANCE_GATE_ERROR_CODES.has(normalizedCode) && normalizedCode)
    || (BALANCE_GATE_ERROR_CODES.has(normalizedUpstream) && normalizedUpstream)
    || '';
  if (!matched || matched.startsWith('signup_grant_')) return null;
  const accountWide =
    BILLING_ATTENTION_ERROR_CODES.has(rawCode.toLowerCase())
    || BILLING_ATTENTION_ERROR_CODES.has(rawUpstream.toLowerCase())
    || normalizedCode === 'billing_past_due'
    || normalizedUpstream === 'billing_past_due'
    || rawCode.toLowerCase() === 'quota_exceeded'
    || rawUpstream.toLowerCase() === 'quota_exceeded';
  return {
    errorCode: normalizedCode || matched,
    errorMessage: error instanceof Error && error.message ? error.message : 'Insufficient balance',
    accountWide,
  };
}

export function isExpiredCachedReferenceSubmitError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status =
    error instanceof GatewayError
      ? error.status
      : error instanceof ProviderError
        ? error.status
        : typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : undefined;
  if (status === 404 || status === 410) return true;
  const rawCode =
    error instanceof GatewayError
      ? error.code.toLowerCase()
      : typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code.toLowerCase()
        : '';
  const rawUpstream =
    error instanceof GatewayError
      ? (error.upstreamCode ?? '').toLowerCase()
      : error instanceof ProviderError
        ? (error.upstreamCode ?? '').toLowerCase()
        : '';
  return EXPIRED_CACHED_REFERENCE_CODES.has(rawCode) || EXPIRED_CACHED_REFERENCE_CODES.has(rawUpstream);
}

export function computeConcurrencyRequeueDelayMs(params: {
  retryAfterMs?: number;
  baseDelayMs?: number;
  jitterUnit?: () => number;
}): number {
  const unitRaw = params.jitterUnit ? params.jitterUnit() : Math.random();
  const unit = Number.isFinite(unitRaw) ? Math.min(1, Math.max(0, unitRaw)) : 0.5;
  if (params.retryAfterMs !== undefined && params.retryAfterMs > 0) {
    const capped = Math.min(params.retryAfterMs, DEFAULT_CONCURRENCY_COOLDOWN_MS);
    return Math.max(10, Math.round(capped * (1 + unit * BUSY_JITTER_RATIO)));
  }
  const base = Math.min(
    DEFAULT_CONCURRENCY_POLL_BASE_MS,
    Math.max(10, params.baseDelayMs ?? DEFAULT_CONCURRENCY_POLL_BASE_MS),
  );
  return Math.max(10, Math.round(base * (1 + (unit * 2 - 1) * BUSY_JITTER_RATIO)));
}

export function computeBusyRequeueDelayMs(params: {
  modality: AssetModality;
  requeueIndex: number;
  retryAfterMs?: number;
  baseDelayMs?: number;
  jitterUnit?: () => number;
}): number {
  const base = params.baseDelayMs ?? defaultBusyBaseDelayMs(params.modality);
  const maxStep = defaultMaxSingleStepDelayMs(params.modality);
  const exp = Math.min(maxStep, base * (2 ** Math.max(0, params.requeueIndex - 1)));
  const unitRaw = params.jitterUnit ? params.jitterUnit() : Math.random();
  const unit = Number.isFinite(unitRaw) ? Math.min(1, Math.max(0, unitRaw)) : 0.5;
  const jitteredExp = Math.max(10, Math.round(exp * (1 + (unit * 2 - 1) * BUSY_JITTER_RATIO)));
  if (params.retryAfterMs !== undefined && params.retryAfterMs > 0) {
    const cappedRetryAfter = Math.min(params.retryAfterMs, MAX_SINGLE_STEP_RETRY_AFTER_MS);
    const jitteredRetryAfter = Math.round(cappedRetryAfter * (1 + unit * BUSY_JITTER_RATIO));
    return Math.max(jitteredExp, jitteredRetryAfter);
  }
  return jitteredExp;
}
