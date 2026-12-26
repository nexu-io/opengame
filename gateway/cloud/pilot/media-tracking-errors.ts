/**
 * Failure and upstream error classification helpers for Cloud Pilot media tracking (OPEND-7848).
 */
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

const AMR_MEDIA_ERROR_RE = /\[media_error:([a-z0-9_]+)\]/i;
const HARNESS_TOOL_ABORT_RE =
  /<harness>[\s\S]*?\b(?:was\s+)?(?:abort(?:ed)?|cancell?ed)\b|\btool\s+[\w.:-]+\s+was\s+(?:aborted|cancell?ed)\b|\b(?:the\s+operation|request|execution|tool\s+call)\s+was\s+(?:aborted|cancell?ed)\b/i;
const GENERIC_ABORT_TOKEN_RE = /\b(?:abort_?error|err_aborted)\b/i;

function isPlainTextToolAbort(rawErrorText: string, lower: string): boolean {
  if (!rawErrorText) return false;
  // Never misclassify AbortSignal timeouts as user/harness cancellation.
  if (lower.includes('timed out') || lower.includes('timeout')) return false;
  return HARNESS_TOOL_ABORT_RE.test(rawErrorText) || GENERIC_ABORT_TOKEN_RE.test(rawErrorText);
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

function readHttpStatus(obj: Record<string, unknown> | null): number | undefined {
  if (!obj) return undefined;
  const raw = obj.httpStatus ?? obj.status;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 599
    ? raw
    : undefined;
}

export function extractPilotUpstreamErrorCode(
  record: Record<string, unknown> | null,
  httpStatus?: number,
): string | undefined {
  const rawCode = readPilotRecordString(record, 'errorCode') ?? readPilotRecordString(record, 'code');
  const sanitized = sanitizeV2UpstreamErrorCode(rawCode);
  if (sanitized && !PILOT_INTERNAL_ERROR_CODES.has(sanitized)) {
    return sanitized;
  }
  const status = httpStatus ?? readHttpStatus(record);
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
  const httpStatus = readHttpStatus(outputObj);
  const explicitCategory = (
    readPilotRecordString(outputObj, 'errorCategory') ??
    readPilotRecordString(outputObj, 'category') ??
    AMR_MEDIA_ERROR_RE.exec(rawErrorText)?.[1] ??
    ''
  ).toLowerCase();
  const explicitCode = (
    readPilotRecordString(outputObj, 'errorCode') ??
    readPilotRecordString(outputObj, 'code') ??
    ''
  ).toLowerCase();

  if (
    explicitCategory === 'aborted' ||
    explicitCategory === 'cancelled' ||
    explicitCategory === 'canceled' ||
    explicitCode === 'aborted' ||
    explicitCode === 'cancelled' ||
    explicitCode === 'canceled' ||
    isPlainTextToolAbort(rawErrorText, lower)
  ) {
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

  // OPEND-8434: Hard-isolate interactive paid-media approval & per-turn policy outcomes
  // BEFORE checking `permission_denied`, because Pilot wraps them with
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

  if (
    explicitCategory === 'permission_denied' ||
    explicitCode === 'paid_generation_forbidden' ||
    explicitCode === 'paid_media_forbidden' ||
    explicitCode === 'tier_model_not_entitled' ||
    explicitCode === 'tier_request_kind_not_entitled' ||
    explicitCode === 'plan_not_entitled' ||
    explicitCode === 'plan_required' ||
    explicitCode === 'upgrade_required' ||
    explicitCode === 'signup_grant_required' ||
    explicitCode === 'signup_grant_restricted' ||
    explicitCode === 'model_access_denied' ||
    lower.includes('permission_denied') ||
    lower.includes('paid_generation_forbidden') ||
    lower.includes('tier_model_not_entitled') ||
    lower.includes('tier_request_kind_not_entitled') ||
    lower.includes('plan_not_entitled') ||
    lower.includes('plan_required') ||
    lower.includes('signup_grant_required') ||
    lower.includes('signup_grant_restricted') ||
    lower.includes('model_access_denied') ||
    lower.includes('entitlement')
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

  if (
    explicitCategory === 'invalid_parameters' ||
    explicitCategory === 'invalid_request' ||
    explicitCategory === 'invalid_input' ||
    explicitCode === 'invalid_request' ||
    explicitCode === 'invalid_parameters' ||
    explicitCode === 'invalid_filename' ||
    explicitCode === 'invalid_argument' ||
    explicitCode === 'asset_too_large' ||
    explicitCode === 'reference_too_large' ||
    explicitCode === 'unsupported_media_type' ||
    explicitCode === 'reference_invalid_format' ||
    explicitCode === 'reference_image_not_found' ||
    lower.includes('invalid_parameters') ||
    lower.includes('asset_too_large') ||
    lower.includes('reference_too_large') ||
    lower.includes('unsupported_media_type') ||
    lower.includes('reference_image_not_found') ||
    lower.includes('invalid_filename') ||
    lower.includes('parameter validation failed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'invalid_input',
      failureCategory: 'product',
    };
  }

  const policyCode = policyRejectionFailure({ codes: [explicitCode, explicitCategory], text: rawErrorText, phase: policyPhase });
  if (policyCode) return { outcome: 'failure', failureStage: 'upstream', failureCode: policyCode, failureCategory: 'policy' };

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

  if (explicitCategory === 'timeout' || lower.includes('timed out') || lower.includes('timeout')) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_timeout',
      failureCategory: 'upstream',
    };
  }

  if (lower.includes('download') && (lower.includes('failed') || lower.includes('rejected'))) {
    return {
      outcome: 'failure',
      failureStage: 'download',
      failureCode: 'download_failed',
      failureCategory: 'infra',
    };
  }

  if (
    explicitCategory === 'media_api_disabled' ||
    explicitCode === 'media_api_disabled' ||
    explicitCode === 'unauthorized' ||
    explicitCode === 'unauthenticated' ||
    explicitCode === 'forbidden_api_key' ||
    explicitCode === 'invalid_api_key' ||
    explicitCode === 'database_unavailable' ||
    httpStatus === 401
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

  if (
    explicitCategory === 'model_unavailable' ||
    explicitCategory === 'provider_error' ||
    explicitCategory === 'upstream_error' ||
    explicitCode === 'provider_error' ||
    explicitCode === 'model_unavailable' ||
    explicitCode === 'remote_task_failed' ||
    (httpStatus !== undefined && httpStatus >= 500)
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
