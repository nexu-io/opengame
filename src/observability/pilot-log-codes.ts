/**
 * The reasons, error codes, states and stop outcomes from Pilot that may go into a log or report as they are
 * (OPEND-6849). Pilot sends them as free strings, so a value outside these sets is logged as `other`.
 */
import type { KnownErrorCode } from '@powerformer-internal/pilot-sdk';

/**
 * Why Pilot failed an input: the reasons `pilotFailureMessage` (`gateway/cloud/pilot/run.ts`) handles, the model
 * failures Pilot reports (`services/pilot/src/protocol/model-failures.ts`), and the worker's own.
 */
const PILOT_FAILURE_REASONS = [
  'aborted', 'auth_failed', 'bad_request', 'cancelled', 'error', 'migration_failed', 'model_error', 'model_not_entitled',
  'model_not_found', 'network', 'no_model', 'nothing_to_answer', 'quota_exceeded', 'rate_limited', 'request_too_large',
  'restart_limit', 'skill_publication_unavailable', 'stream_error', 'task_too_old', 'timeout', 'turn_limit',
  'upstream_unavailable', 'worker_retry',
] as const;

/** Error codes Pilot answers (`KnownErrorCode` in Pilot SDK 0.7.0). */
const PILOT_ERROR_CODES = [
  'authorization_unavailable', 'body_too_large', 'input_too_large', 'invalid_cursor', 'invalid_mount_path',
  'invalid_request', 'model_not_entitled', 'mount_conflict', 'mount_fenced', 'not_found', 'open_write_handles',
  'project_locked', 'quota_exceeded', 'rate_limited', 'request_conflict', 'revision_conflict', 'session_expired',
  'skill_name_conflict', 'skill_publication_unavailable', 'stream_limit', 'ticket_expired', 'unauthorized',
  'unavailable', 'unknown_model', 'unsupported_attachment', 'workspace_forbidden',
] as const satisfies readonly KnownErrorCode[];

// Every code the SDK declares is listed above.
const ALL_KNOWN_ERROR_CODES: [Exclude<KnownErrorCode, (typeof PILOT_ERROR_CODES)[number]>] extends [never] ? true : false = true;
void ALL_KNOWN_ERROR_CODES;

/**
 * Codes the Pilot SDK raises itself, and the Pilot session codes `gateway/cloud/pilot/run.ts` maps to messages
 * (`result_uncertain`, `game_not_found`, …).
 */
const PILOT_CLIENT_CODES = [
  'aborted', 'authentication', 'frame_too_large', 'invalid_address', 'invalid_frame', 'invalid_options',
  'invalid_receipt', 'invalid_stream', 'result_uncertain', 'stream_disconnected', 'ticket_unavailable', 'timeout',
  'transport', 'unknown_input_state', 'game_not_found', 'model_unavailable', 'no_workspace_access',
  'skills_unavailable',
] as const;

/** Input and session states, and how a cancel request ended. */
const PILOT_STATES = [
  'cancelled', 'completed', 'failed', 'idle', 'processing', 'queued', 'running', 'unknown', 'waiting',
  'gone', 'sent', 'unreachable',
] as const;

export const PILOT_LOG_CODES: ReadonlySet<string> = new Set<string>([
  ...PILOT_FAILURE_REASONS,
  ...PILOT_ERROR_CODES,
  ...PILOT_CLIENT_CODES,
  ...PILOT_STATES,
]);
