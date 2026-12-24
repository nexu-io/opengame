import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { browserRequest } from './diagnosticRequests';
import { captureTracertEvent } from './tracertClient';
import { isBrowserTrackingSuppressed } from './tracking';

const STABILITY_SIGNAL_ENDPOINT = '/cloud-api/tracking/stability-signal';
const reportedSaveErrors = new WeakSet<object>();

export type EditorStabilityStudio = 'motion' | 'design';
export type EditorSaveMode = 'autosave' | 'manual' | 'visual' | 'commit';
export type EditorSaveFailureCode =
  | 'CONFLICT' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'LOCKED'
  | 'RATE_LIMITED' | 'SERVER_ERROR' | 'NETWORK_ERROR' | 'REQUEST_REJECTED'
  | 'SYNC_LATEST_DISCARDED' | 'REVOKED_DRAFT_RECOVERY_FAILED' | 'UNKNOWN';

const ALLOWED_FAILURE_CODES = new Set<string>([
  'CONFLICT', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'LOCKED',
  'RATE_LIMITED', 'SERVER_ERROR', 'NETWORK_ERROR', 'REQUEST_REJECTED',
  'SYNC_LATEST_DISCARDED', 'REVOKED_DRAFT_RECOVERY_FAILED', 'UNKNOWN',
]);

function createEventId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // fail-open: fall back to a local random ID when Web Crypto is unavailable
  }
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function markEditorSaveFailureReported(error: unknown): void {
  if (error && typeof error === 'object') reportedSaveErrors.add(error);
}

export function wasEditorSaveFailureReported(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && reportedSaveErrors.has(error));
}

export function extractEditorSaveStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const rec = error as Record<string, unknown>;
  for (const key of ['statusCode', 'status', 'status_code']) {
    const val = rec[key];
    if (typeof val === 'number' && Number.isInteger(val) && val >= 100 && val <= 599) return val;
  }
  const cause = rec.cause;
  return cause && cause !== error ? extractEditorSaveStatusCode(cause) : undefined;
}

export function classifyEditorSaveErrorCode(
  statusCode?: number | null,
  explicitCode?: string | null,
  error?: unknown,
): EditorSaveFailureCode {
  if (explicitCode && ALLOWED_FAILURE_CODES.has(explicitCode)) return explicitCode as EditorSaveFailureCode;
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 401) return 'UNAUTHORIZED';
  if (statusCode === 403) return 'FORBIDDEN';
  if (statusCode === 404) return 'NOT_FOUND';
  if (statusCode === 423) return 'LOCKED';
  if (statusCode === 429) return 'RATE_LIMITED';
  if (typeof statusCode === 'number' && statusCode >= 500) return 'SERVER_ERROR';
  if (typeof statusCode === 'number' && statusCode >= 400) return 'REQUEST_REJECTED';
  if (error instanceof Error && (error.name === 'StudioSaveNetworkError' || error.name === 'TypeError')) {
    return 'NETWORK_ERROR';
  }
  return 'UNKNOWN';
}

function isStabilityBeaconSuppressed(): boolean {
  if (isBrowserTrackingSuppressed()) return true;
  try {
    return (
      typeof navigator !== 'undefined' &&
      (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true
    );
  } catch {
    // fail-open: treat inaccessible navigator privacy flags as unset
    return false;
  }
}

function sendEditorDraftLostSignal(): void {
  if (!getCachedCloudDisklessMode() || isStabilityBeaconSuppressed() || typeof globalThis.fetch !== 'function') return;
  try {
    void browserRequest(STABILITY_SIGNAL_ENDPOINT, {
      method: 'POST', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signal: 'editor_draft_lost' }),
    }).catch(() => {
      // fail-open: stability beacon is best-effort and must never disturb editor flows
    });
  } catch {
    // fail-open: stability telemetry must never interrupt editor operations
  }
}

export interface EditorSaveFailedInput {
  readonly studio: EditorStabilityStudio;
  readonly saveMode: EditorSaveMode;
  readonly statusCode?: number | null;
  readonly errorCode?: string | null;
  readonly error?: unknown;
  readonly unsavedChangesLost: boolean;
}

/**
 * Reports privacy-safe `editor_save_failed` diagnostics to Lens and, strictly for confirmed
 * lost drafts (`unsavedChangesLost === true`), increments the single-event P0 Prometheus counter.
 */
export function reportEditorSaveFailed(input: EditorSaveFailedInput): void {
  try {
    const rawStatus = input.statusCode ?? extractEditorSaveStatusCode(input.error);
    const statusCode = typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
      ? rawStatus : undefined;
    captureTracertEvent('editor_save_failed', {
      studio: input.studio,
      save_mode: input.saveMode,
      error_code: classifyEditorSaveErrorCode(statusCode, input.errorCode, input.error),
      ...(statusCode !== undefined ? { status_code: statusCode } : {}),
      unsaved_changes_lost: input.unsavedChangesLost,
      stability_module: 'work_load',
    }, { eventId: createEventId(), occurredAt: new Date() });
    if (input.unsavedChangesLost) sendEditorDraftLostSignal();
  } catch {
    // fail-open: save-failure telemetry must never break editor recovery
  }
}
