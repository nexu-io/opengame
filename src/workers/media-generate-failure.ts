import { normalizeGatewayErrorCode } from '../services/model-gateway.ts';
import type { V2FailureCategory, V2GenerationFailureCode, V2GenerationFailureStage } from '../../tracking/v2/enums.ts';
import { policyRejectionFailure, type PolicyRejectionPhase } from '../../tracking/v2/policy-rejection.ts';

const WORKER_INFRA_UNAVAILABLE_CODES = new Set([
  'RUNTIME_AUTHORITY_UNAVAILABLE', 'API_WALLET_ADMISSION_UNAVAILABLE', 'BENEFIT_GRANTS_UNAVAILABLE',
  'WALLET_UNAVAILABLE', 'WALLET_ADMISSION_UNAVAILABLE', 'BILLING_UNAVAILABLE', 'BILLING_SERVICE_UNAVAILABLE',
  'ENTITLEMENT_UNAVAILABLE', 'ENTITLEMENT_CHECK_UNAVAILABLE', 'GRANT_SERVICE_UNAVAILABLE', 'SIGNUP_GRANT_SERVICE_UNAVAILABLE',
  'WORKSPACE_TASK_LEASE_UNAVAILABLE', 'PAID_MEDIA_QUOTE_UNAVAILABLE', 'MEDIA_SUBMIT_UNCONFIRMED',
  'REQUEST_STATE_UNKNOWN', 'MEDIA_EXECUTION_UNKNOWN', 'AUDIO_OUTCOME_UNKNOWN',
  'MEDIA_UNAVAILABLE', 'CATALOG_UNAVAILABLE', 'GENERATION_QUEUE_UNAVAILABLE', 'MEDIA_WORKER_UNAVAILABLE',
  'PRICING_UNAVAILABLE', 'AUTH_UNAVAILABLE', 'IDENTITY_UNAVAILABLE', 'AGENT_TURN_CHECK_UNAVAILABLE',
  'EXACT_PRICE_REQUIRED', 'GENERATION_DISPATCH_FAILED',
]);

const WORKER_INFRA_INTERNAL_CODES = new Set([
  'DATABASE_UNAVAILABLE', 'REDIS_UNAVAILABLE', 'INVALID_AMR', 'MEDIA_UPSTREAM_AUTH_FAILED',
  'UNAUTHORIZED', 'UNAUTHENTICATED', 'FORBIDDEN_API_KEY', 'API_KEY_INVALID',
  'INTERNAL_TOKEN_INVALID', 'OUTBOUND_HOST_DENIED', 'MEDIA_API_DISABLED',
]);

const WORKER_RISK_POLICY_CODES = new Set([
  'RISK_CONTROL_BLOCKED', 'RISK_BLOCKED', 'ANTI_ABUSE_BLOCKED',
  'ABUSE_BLOCKED', 'ACCOUNT_RISK_BLOCKED', 'FRAUD_BLOCKED', 'TRUST_SAFETY_BLOCKED',
]);

const WORKER_ENTITLEMENT_CODES = new Set([
  'MEDIA_FORBIDDEN', 'PLUS_REQUIRED', 'MEDIA_NOT_INCLUDED', 'NO_ENTITLED_MEDIA_MODELS',
  'WORKSPACE_FORBIDDEN', 'WORKSPACE_FROZEN', 'WORKSPACE_LOCKED', 'WORKSPACE_READ_ONLY',
  'ACCOUNT_FROZEN', 'ACCOUNT_BANNED',
]);

const WORKER_QUEUE_FULL_CODES = new Set(['QUEUE_FULL', 'MEDIA_QUEUE_FULL', 'QUEUE_OVERFLOW']);

const WORKER_INVALID_INPUT_CODES = new Set([
  'UNSUPPORTED_MEDIA_TYPE', 'ASSET_TOO_LARGE', 'MEDIA_CLIENT_ERROR',
  'REFERENCE_IMAGE_NOT_FOUND', 'CAPABILITY_NOT_FOUND', 'PROMPT_TOO_LONG',
]);

/**
 * Maps a media generation failure (gateway code, job stage, upstream code) onto the closed
 * `generation_finished` failure stage, code and category.
 */
export function classifyMediaGenerationFailure(
  rawCode?: string,
  stage?: string,
  savePending = false,
  options?: { upstreamCode?: string; policyPhase?: PolicyRejectionPhase },
): {
  failureStage: V2GenerationFailureStage;
  failureCode: V2GenerationFailureCode;
  failureCategory: V2FailureCategory;
} {
  const code = normalizeGatewayErrorCode(rawCode ?? '').toUpperCase();
  const upstreamUpper = (options?.upstreamCode ?? '').toUpperCase();
  const has = (set: ReadonlySet<string>) => set.has(code) || (upstreamUpper !== '' && set.has(upstreamUpper));
  const explicitStage: V2GenerationFailureStage | null =
    stage === 'saving' || stage === 'save'
      ? 'save'
      : stage === 'downloading' || stage === 'download'
        ? 'download'
        : stage === 'validation'
          ? 'validation'
          : stage === 'enqueue' || stage === 'queue'
            ? 'queue'
            : stage === 'upstream' || stage === 'generate' || stage === 'generating'
              ? 'upstream'
              : null;
  const mappedStage: V2GenerationFailureStage = explicitStage ?? (savePending ? 'save' : 'upstream');

  if (has(WORKER_INFRA_UNAVAILABLE_CODES)) {
    return { failureStage: mappedStage, failureCode: 'upstream_error', failureCategory: 'infra' };
  }
  if (has(WORKER_INFRA_INTERNAL_CODES) || code.includes('API_KEY')) {
    return { failureStage: mappedStage, failureCode: 'internal_error', failureCategory: 'infra' };
  }

  const policyCode = policyRejectionFailure({
    codes: [code, rawCode, options?.upstreamCode],
    phase: options?.policyPhase,
  });
  if (policyCode) return { failureStage: mappedStage, failureCode: policyCode, failureCategory: 'policy' };
  if (has(WORKER_RISK_POLICY_CODES)) {
    return { failureStage: mappedStage, failureCode: 'policy_blocked', failureCategory: 'policy' };
  }
  if (code === 'UNSUPPORTED_MODALITY' || upstreamUpper === 'UNSUPPORTED_MODALITY') {
    return { failureStage: 'validation', failureCode: 'unsupported_modality', failureCategory: 'product' };
  }
  if (code.includes('MODEL_NOT_FOUND') || code.includes('INVALID_MODEL') || code.includes('UNKNOWN_MODEL')) {
    return { failureStage: 'validation', failureCode: 'invalid_input', failureCategory: 'product' };
  }
  if (
    code === 'QUOTA_EXCEEDED' ||
    code === 'INSUFFICIENT_QUOTA' ||
    upstreamUpper === 'INSUFFICIENT_QUOTA' ||
    code === 'BILLING_PAST_DUE' ||
    code === 'SIGNUP_GRANT_EXHAUSTED' ||
    code === 'SIGNUP_GRANT_EXPIRED' ||
    code === 'SIGNUP_GRANT_INSUFFICIENT' ||
    code === 'SIGNUP_GRANT_UNAVAILABLE' ||
    code.includes('BALANCE') ||
    code.includes('CREDIT') ||
    code.includes('INSUFFICIENT_FUNDS') ||
    code.includes('PAYMENT_REQUIRED')
  ) {
    return { failureStage: mappedStage, failureCode: 'insufficient_balance', failureCategory: 'user' };
  }
  if (code === 'SIGNUP_GRANT_UNSUPPORTED_OPERATION' || code === 'UNAVAILABLE_CLOUD_MODEL' || upstreamUpper === 'UNAVAILABLE_CLOUD_MODEL') {
    return { failureStage: 'validation', failureCode: 'entitlement_required', failureCategory: 'user' };
  }
  if (
    has(WORKER_ENTITLEMENT_CODES) ||
    code.includes('ENTITLEMENT') ||
    code.includes('NOT_ENTITLED') ||
    code.includes('TIER_MODEL_NOT_ENTITLED') ||
    code.includes('TIER_REQUEST_KIND_NOT_ENTITLED') ||
    code.includes('MODEL_ACCESS_DENIED') ||
    code.includes('PLAN_REQUIRED') ||
    code.includes('UPGRADE') ||
    code.includes('SIGNUP_GRANT')
  ) {
    return { failureStage: mappedStage, failureCode: 'entitlement_required', failureCategory: 'user' };
  }
  if (has(WORKER_QUEUE_FULL_CODES)) {
    return { failureStage: 'queue', failureCode: 'queue_full', failureCategory: 'infra' };
  }
  if (
    code.includes('TIER_LIMIT') ||
    code.includes('VIDEO_CONCURRENCY_LIMIT') ||
    code.includes('TENANT_CONCURRENCY') ||
    code.includes('WORKSPACE_CONCURRENCY') ||
    code === 'CONCURRENCY_LIMIT' ||
    code === 'CONCURRENCY_LIMIT_EXCEEDED' ||
    code === 'TOO_MANY_CONCURRENT_TASKS' ||
    code === 'MODEL_LIMIT_EXCEEDED' ||
    upstreamUpper === 'TOO_MANY_CONCURRENT_TASKS' ||
    upstreamUpper === 'MODEL_LIMIT_EXCEEDED'
  ) {
    return { failureStage: mappedStage, failureCode: 'rate_limited', failureCategory: 'user' };
  }
  if (
    code.includes('PROVIDER_CONCURRENCY') ||
    code.includes('UPSTREAM_RATE_LIMIT') ||
    code.includes('RATE_LIMIT') ||
    code.includes('TOO_MANY') ||
    upstreamUpper === 'HTTP_429'
  ) {
    return { failureStage: mappedStage, failureCode: 'rate_limited', failureCategory: 'upstream' };
  }
  if (code.includes('TIMEOUT') || upstreamUpper.includes('TIMEOUT') || upstreamUpper === 'HTTP_408' || upstreamUpper === 'HTTP_504') {
    return {
      failureStage: mappedStage,
      failureCode: mappedStage === 'upstream' ? 'upstream_timeout' : 'timeout',
      failureCategory: mappedStage === 'upstream' ? 'upstream' : 'infra',
    };
  }
  if (code.includes('STORAGE')) {
    return { failureStage: mappedStage, failureCode: 'storage_failed', failureCategory: 'infra' };
  }
  if (mappedStage === 'download') {
    return { failureStage: 'download', failureCode: 'download_failed', failureCategory: 'infra' };
  }
  if (mappedStage === 'save') {
    return { failureStage: 'save', failureCode: 'storage_failed', failureCategory: 'infra' };
  }
  if (code === 'MEDIA_UPSTREAM_INVALID' || upstreamUpper === 'MEDIA_UPSTREAM_INVALID') {
    return { failureStage: 'upstream', failureCode: 'upstream_error', failureCategory: 'upstream' };
  }
  if (code.includes('INVALID') || has(WORKER_INVALID_INPUT_CODES)) {
    return { failureStage: 'validation', failureCode: 'invalid_input', failureCategory: 'product' };
  }
  return {
    failureStage: mappedStage,
    failureCode: mappedStage === 'upstream' ? 'upstream_error' : 'internal_error',
    failureCategory: mappedStage === 'upstream' ? 'upstream' : 'infra',
  };
}
