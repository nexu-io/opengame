/**
 * Failure and upstream error classification helpers for Cloud Pilot media tracking (OPEND-7848).
 */
import { sanitizeDiagnosticErrorSummary } from '../../../shared/cloud-tracking-bridge.ts';
import { sanitizeV2UpstreamErrorCode } from '../../../tracking/v2/contract.ts';
import type {
  V2FailureCategory,
  V2GenerationFailureCode,
  V2GenerationFailureStage,
  V2Outcome,
} from '../../../tracking/v2/enums.ts';
import { policyRejectionFailure, type PolicyRejectionPhase } from '../../../tracking/v2/policy-rejection.ts';
import {
  PAID_MEDIA_APPROVAL_ERROR_CODES,
  classifyPaidMediaApprovalError,
} from './approval-errors.ts';

export { sanitizeDiagnosticErrorSummary as sanitizePilotDiagnosticErrorSummary };

const AMR_MEDIA_ERROR_RE = /\[media_error:([a-z0-9_]+)\]/i;
const BRACKET_CODE_RE = /\[code=([a-z0-9_.-]+)\]/i;
const PLAIN_TEXT_HTTP_STATUS_RE = /\b(?:http(?:\s+status)?\s*[:=]?\s*|status(?:\s+code)?\s*[:=]\s*)([45]\d{2})\b/i;
const HARNESS_TOOL_ABORT_RE =
  /<harness>\s*(?:\[error\]\s*)?(?:tool\s+[\w.:-]+\s+was\s+(?:aborted|cancell?ed)|(?:the\s+operation|request|execution|tool\s+call)\s+was\s+(?:aborted|cancell?ed)|(?:aborted|cancell?ed)\b)|\btool\s+[\w.:-]+\s+was\s+(?:aborted|cancell?ed)\b|\b(?:the\s+operation|request|execution|tool\s+call)\s+was\s+(?:aborted|cancell?ed)\b/i;
const GENERIC_ABORT_TOKEN_RE = /\b(?:abort_?error|err_aborted)\b/i;
const NEGATED_OR_PEER_ABORT_RE = /\b(?:(?:not|never)\s+(?:been\s+)?(?:aborted|cancell?ed)|(?:aborted|reset)\s+by\s+peer)\b/i;
const TOOL_VALIDATION_TEXT_RE = /\bvalidation\s+failed\s+for\s+tool\b/i;
const TOP_LEVEL_PROMPT_GUIDANCE_RE = /\bpass\b[^\n]{0,80}\bin\s+top-level\s+prompt\b/i;
const CAPABILITY_REF_RANGE_RE = /\bcapability\s+[\w-]+\s+requires\s+\d+\.\.\d+\s+reference\b/i;
const NOT_ENTITLED_TEXT_RE = /\bnot\s+entitled\b/i;

function isPlainTextToolAbort(rawErrorText: string, lower: string): boolean {
  if (!rawErrorText) return false;
  // Never misclassify AbortSignal timeouts, schema validation, peer resets, or negated phrases as cancellation.
  if (lower.includes('timed out') || lower.includes('timeout')) return false;
  if (TOOL_VALIDATION_TEXT_RE.test(rawErrorText)) return false;
  if (NEGATED_OR_PEER_ABORT_RE.test(rawErrorText)) return false;
  return HARNESS_TOOL_ABORT_RE.test(rawErrorText) || GENERIC_ABORT_TOKEN_RE.test(rawErrorText);
}

function isPlainTextGuardCancelled(lower: string): boolean {
  return (
    lower.includes('paid media generation paused for human confirmation') ||
    lower.includes('paid media generation was declined') ||
    lower.includes('paid media confirmation was cancelled') ||
    lower.includes('paid media confirmation was superseded') ||
    lower.includes('blocked standalone media generation outside the tv canvas')
  );
}

const PILOT_INTERNAL_ERROR_CODES = new Set([
  'capability_run_failed',
  'job_read_failed',
  'job_write_failed',
  'outbound_host_denied',
  'paid_generation_forbidden',
  'paid_media_forbidden',
  ...PAID_MEDIA_APPROVAL_ERROR_CODES,
  'storage_failed',
  'media_save_failed',
  'project_write_failed',
  'write_failed',
  'media_api_disabled',
  'aborted',
  'cancelled',
  'canceled',
]);

export function readPilotRecordString(obj: Record<string, unknown> | null, key: string): string | undefined {
  if (!obj) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function readHttpStatus(obj: Record<string, unknown> | null, rawErrorText = ''): number | undefined {
  if (obj) {
    const raw = obj.httpStatus ?? obj.status;
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 599) {
      return raw;
    }
  }
  if (rawErrorText) {
    const matched = PLAIN_TEXT_HTTP_STATUS_RE.exec(rawErrorText.slice(0, 1024))?.[1];
    if (matched) {
      const parsed = Number.parseInt(matched, 10);
      if (Number.isInteger(parsed) && parsed >= 400 && parsed <= 599) {
        return parsed;
      }
    }
  }
  return undefined;
}

function readExplicitCode(record: Record<string, unknown> | null, rawErrorText = ''): string | undefined {
  return (
    readPilotRecordString(record, 'errorCode') ??
    readPilotRecordString(record, 'code') ??
    (rawErrorText ? BRACKET_CODE_RE.exec(rawErrorText.slice(0, 1024))?.[1] : undefined)
  );
}

export function extractPilotUpstreamErrorCode(
  record: Record<string, unknown> | null,
  httpStatus?: number,
  rawErrorText = '',
): string | undefined {
  const rawCode = readExplicitCode(record, rawErrorText);
  const sanitized = sanitizeV2UpstreamErrorCode(rawCode);
  if (sanitized && !PILOT_INTERNAL_ERROR_CODES.has(sanitized)) {
    return sanitized;
  }
  const status = httpStatus ?? readHttpStatus(record, rawErrorText);
  if (status !== undefined) {
    return sanitizeV2UpstreamErrorCode(`http_${status}`);
  }
  return undefined;
}

export function classifyPilotMediaFailure(
  outputObj: Record<string, unknown> | null,
  rawErrorText: string,
  policyPhase: PolicyRejectionPhase = 'result',
): {
  outcome: V2Outcome;
  failureStage?: V2GenerationFailureStage;
  failureCode?: V2GenerationFailureCode;
  failureCategory?: V2FailureCategory;
} {
  const lower = rawErrorText.toLowerCase();
  const httpStatus = readHttpStatus(outputObj, rawErrorText);
  const explicitCategory = (
    readPilotRecordString(outputObj, 'errorCategory') ??
    readPilotRecordString(outputObj, 'category') ??
    AMR_MEDIA_ERROR_RE.exec(rawErrorText)?.[1] ??
    ''
  ).toLowerCase();
  const explicitCode = (readExplicitCode(outputObj, rawErrorText) ?? '').toLowerCase();

  if (
    explicitCategory === 'aborted' ||
    explicitCategory === 'cancelled' ||
    explicitCategory === 'canceled' ||
    explicitCode === 'aborted' ||
    explicitCode === 'cancelled' ||
    explicitCode === 'canceled' ||
    isPlainTextGuardCancelled(lower)
  ) {
    return { outcome: 'cancelled' };
  }

  // OPEND-8434: Hard-isolate interactive paid-media approval & per-turn policy outcomes
  // BEFORE plain-text aborts and `permission_denied`, because Pilot wraps them with
  // `[media_error:permission_denied]` and they are NOT missing-plan entitlement errors.
  const approvalError = classifyPaidMediaApprovalError(outputObj, rawErrorText);
  if (approvalError) {
    if (approvalError.kind === 'approval_declined' || approvalError.kind === 'approval_cancelled') {
      return { outcome: 'cancelled' };
    }
    if (approvalError.kind === 'approval_expired') {
      return {
        outcome: 'failure',
        failureStage: 'validation',
        failureCode: 'timeout',
        failureCategory: 'user',
      };
    }
    if (approvalError.kind === 'approval_unavailable') {
      return {
        outcome: 'failure',
        failureStage: 'upstream',
        failureCode: 'upstream_error',
        failureCategory: 'infra',
      };
    }
    if (approvalError.kind === 'policy_forbidden') {
      return {
        outcome: 'failure',
        failureStage: 'validation',
        failureCode: 'policy_blocked',
        failureCategory: 'user',
      };
    }
  }

  // Plain-text Harness tool aborts only apply when no concrete non-cancel structured error/status is present.
  const hasConcreteStructuredError =
    Boolean(explicitCategory) ||
    (Boolean(explicitCode) && !PILOT_INTERNAL_ERROR_CODES.has(explicitCode)) ||
    httpStatus !== undefined;
  if (!hasConcreteStructuredError && isPlainTextToolAbort(rawErrorText, lower)) {
    return { outcome: 'cancelled' };
  }

  // Storage / sandbox filesystem save failures (e.g., EACCES / EXDEV / cross-mount rename).
  if (
    lower.includes('eacces') ||
    lower.includes('exdev') ||
    lower.includes('failed to create assets directory') ||
    lower.includes('cross-mount') ||
    lower.includes('storage_failed') ||
    explicitCode === 'media_save_failed' ||
    explicitCode.includes('storage') ||
    explicitCode.includes('write_failed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'save',
      failureCode: 'storage_failed',
      failureCategory: 'infra',
    };
  }

  // Download failures take precedence over free-text HTTP 403 / permission_denied on signed URLs.
  if (lower.includes('download') && (lower.includes('failed') || lower.includes('rejected'))) {
    return {
      outcome: 'failure',
      failureStage: 'download',
      failureCode: 'download_failed',
      failureCategory: 'infra',
    };
  }

  // Explicit platform/authority infra outages take precedence over free-text entitlement words.
  if (
    explicitCategory === 'media_api_disabled' ||
    explicitCode === 'media_api_disabled' ||
    explicitCode === 'runtime_authority_unavailable' ||
    explicitCode === 'database_unavailable' ||
    explicitCode === 'unauthorized' ||
    explicitCode === 'unauthenticated' ||
    explicitCode === 'forbidden_api_key' ||
    explicitCode === 'invalid_api_key' ||
    httpStatus === 401 ||
    lower.includes('runtime_authority_unavailable') ||
    lower.includes('runtime authority unavailable')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'internal_error',
      failureCategory: 'infra',
    };
  }

  if (
    explicitCode === 'workspace_task_lease_unavailable' ||
    explicitCode === 'paid_media_quote_unavailable' ||
    explicitCode === 'media_submit_unconfirmed' ||
    explicitCode === 'request_state_unknown' ||
    explicitCode === 'media_execution_unknown' ||
    explicitCode === 'audio_outcome_unknown' ||
    lower.includes('workspace_task_lease_unavailable') ||
    lower.includes('paid_media_quote_unavailable') ||
    lower.includes('media_submit_unconfirmed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_error',
      failureCategory: 'infra',
    };
  }

  // Explicit tool schema validation harness errors must never be misattributed to entitlement or policy.
  if (TOOL_VALIDATION_TEXT_RE.test(rawErrorText)) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'invalid_input',
      failureCategory: 'product',
    };
  }

  if (
    explicitCategory === 'insufficient_quota' ||
    explicitCode === 'insufficient_balance' ||
    explicitCode === 'insufficient_quota' ||
    explicitCode === 'quota_exceeded' ||
    explicitCode === 'billing_past_due' ||
    explicitCode === 'insufficient_credits' ||
    explicitCode === 'credits_exhausted' ||
    explicitCode === 'balance_low' ||
    explicitCode === 'payment_required' ||
    explicitCode === 'insufficient_funds' ||
    explicitCode === 'signup_grant_exhausted' ||
    explicitCode === 'signup_grant_expired' ||
    explicitCode === 'signup_grant_insufficient' ||
    explicitCode === 'signup_grant_unavailable' ||
    httpStatus === 402 ||
    lower.includes('insufficient_quota') ||
    lower.includes('insufficient balance') ||
    lower.includes('account balance is insufficient') ||
    lower.includes('quota_exceeded') ||
    lower.includes('billing_past_due') ||
    lower.includes('signup_grant_exhausted') ||
    lower.includes('signup_grant_expired') ||
    lower.includes('signup_grant_insufficient') ||
    lower.includes('signup_grant_unavailable')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'insufficient_balance',
      failureCategory: 'user',
    };
  }

  if (
    explicitCode === 'signup_grant_unsupported_operation' ||
    lower.includes('signup_grant_unsupported_operation')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'entitlement_required',
      failureCategory: 'user',
    };
  }

  // Explicit structured entitlement / permission denials.
  if (
    explicitCategory === 'permission_denied' ||
    explicitCode === 'paid_generation_forbidden' ||
    explicitCode === 'paid_media_forbidden' ||
    explicitCode === 'tier_model_not_entitled' ||
    explicitCode === 'tier_request_kind_not_entitled' ||
    explicitCode === 'no_entitled_media_models' ||
    explicitCode === 'plan_not_entitled' ||
    explicitCode === 'plan_required' ||
    explicitCode === 'upgrade_required' ||
    explicitCode === 'account_not_entitled' ||
    explicitCode === 'signup_grant_required' ||
    explicitCode === 'signup_grant_restricted' ||
    explicitCode === 'model_access_denied'
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'entitlement_required',
      failureCategory: 'user',
    };
  }

  // Timeouts and upstream 5xx outages precede free-text entitlement matching (e.g. "entitlement lookup timed out" / "HTTP 503: entitlement service unavailable").
  if (
    explicitCategory === 'timeout' ||
    httpStatus === 408 ||
    httpStatus === 504 ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_timeout',
      failureCategory: 'upstream',
    };
  }

  if (httpStatus !== undefined && httpStatus >= 500) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_error',
      failureCategory: 'upstream',
    };
  }

  // Free-text account/plan entitlement denials.
  if (
    lower.includes('permission_denied') ||
    lower.includes('paid_generation_forbidden') ||
    lower.includes('tier_model_not_entitled') ||
    lower.includes('tier_request_kind_not_entitled') ||
    lower.includes('plan_not_entitled') ||
    lower.includes('plan_required') ||
    lower.includes('signup_grant_required') ||
    lower.includes('signup_grant_restricted') ||
    lower.includes('model_access_denied') ||
    lower.includes('entitlement') ||
    lower.includes('currently entitled for this account') ||
    lower.includes('no media generation models are currently entitled') ||
    lower.includes('no entitled model is currently available') ||
    lower.includes('not available for this account') ||
    NOT_ENTITLED_TEXT_RE.test(rawErrorText)
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'entitlement_required',
      failureCategory: 'user',
    };
  }

  if (
    explicitCode === 'reference_image_read_failed' ||
    explicitCategory === 'reference_image_read_failed' ||
    lower.includes('reference_image_read_failed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'storage_failed',
      failureCategory: 'infra',
    };
  }

  // Content-policy rejection precedes generic `invalid_parameters`/`invalid_request` (aligned with `worker-media`).
  const policyCode = policyRejectionFailure({ codes: [explicitCode, explicitCategory], text: rawErrorText, phase: policyPhase });
  if (policyCode) return { outcome: 'failure', failureStage: 'upstream', failureCode: policyCode, failureCategory: 'policy' };

  if (
    explicitCategory === 'invalid_parameters' ||
    explicitCategory === 'invalid_request' ||
    explicitCategory === 'invalid_input' ||
    explicitCode === 'invalid_request' ||
    explicitCode === 'invalid_parameters' ||
    explicitCode === 'invalid_filename' ||
    explicitCode === 'invalid_argument' ||
    explicitCode === 'invalid_prompt' ||
    explicitCode === 'missing_prompt' ||
    explicitCode === 'validation_failed' ||
    explicitCode === 'schema_validation_failed' ||
    explicitCode === 'capability_model_incompatible' ||
    explicitCode === 'reference_image_not_found' ||
    explicitCode === 'unsupported_media_type' ||
    explicitCode === 'asset_too_large' ||
    explicitCode === 'reference_too_large' ||
    explicitCode === 'reference_invalid_format' ||
    lower.includes('invalid_parameters') ||
    lower.includes('asset_too_large') ||
    lower.includes('reference_too_large') ||
    lower.includes('unsupported_media_type') ||
    lower.includes('reference_image_not_found') ||
    lower.includes('invalid_filename') ||
    lower.includes('parameter validation failed') ||
    lower.includes('capability_model_incompatible') ||
    lower.includes('does not support capability') ||
    lower.includes('is not available for capability') ||
    lower.includes('requires a non-empty prompt') ||
    lower.includes('prompt is required') ||
    lower.includes('pass sound effect description in top-level prompt') ||
    lower.includes('cannot combine output with aspect_ratio or resolution') ||
    lower.includes('cannot combine size with aspect_ratio or resolution') ||
    lower.includes('requires both aspect_ratio and resolution') ||
    (lower.includes('accepts at most') && (lower.includes('reference image') || lower.includes('input image'))) ||
    TOP_LEVEL_PROMPT_GUIDANCE_RE.test(rawErrorText) ||
    CAPABILITY_REF_RANGE_RE.test(rawErrorText)
  ) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'invalid_input',
      failureCategory: 'product',
    };
  }

  if (
    explicitCode === 'tier_limit_exceeded' ||
    explicitCode === 'video_concurrency_limit_exceeded' ||
    explicitCode === 'tenant_concurrency' ||
    explicitCode === 'concurrency_limit' ||
    explicitCode === 'concurrency_limit_exceeded' ||
    explicitCode.includes('tier_limit') ||
    lower.includes('tier_limit')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'rate_limited',
      failureCategory: 'user',
    };
  }

  if (
    explicitCode === 'provider_concurrency_exceeded' ||
    explicitCode === 'upstream_rate_limited' ||
    explicitCode === 'rate_limited' ||
    explicitCode === 'too_many_requests' ||
    httpStatus === 429 ||
    lower.includes('provider_concurrency') ||
    lower.includes('rate_limit') ||
    lower.includes('too many requests')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'rate_limited',
      failureCategory: 'upstream',
    };
  }

  if (
    explicitCategory === 'model_unavailable' ||
    explicitCategory === 'provider_error' ||
    explicitCategory === 'upstream_error' ||
    explicitCode === 'provider_error' ||
    explicitCode === 'model_unavailable' ||
    explicitCode === 'remote_task_failed' ||
    explicitCode === 'forbidden' ||
    explicitCode === 'upstream_forbidden' ||
    httpStatus === 403
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_error',
      failureCategory: 'upstream',
    };
  }

  return {
    outcome: 'failure',
    failureStage: 'upstream',
    failureCode: 'unknown_error',
    failureCategory: 'product',
  };
}
