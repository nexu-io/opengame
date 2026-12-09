import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCOUNT_NOT_ENTITLED_MESSAGE,
  accountNotEntitledMessage,
  classifyMonetizationGateError,
  hasReadyOpenDesignMediaProvider,
  isAccountMediaPlanBlocked,
  isAccountPlanNotIncluded,
  isOpenDesignMonetizationProvider,
  isStructuredGateErrorCode,
  isUnifiedCloudGateway,
  needsUnifiedCloudMediaUpgrade,
  resolveAccountMediaPrompt,
} from '../shared/monetization-gate.ts';
import {
  SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE,
  SUPER_AGENT_LOW_BALANCE_ERROR_RE,
  SUPER_AGENT_PLAN_ENTITLEMENT_ERROR_RE,
} from '../shared/super-agent.ts';

test('classifyMonetizationGateError classifies all backend and AMR plan entitlement codes as kind=plan', () => {
  for (const code of [
    'ACCOUNT_NOT_ENTITLED',
    'PLAN_NOT_ENTITLED',
    'tier_model_not_entitled',
    'tier_request_kind_not_entitled',
    'model_access_denied',
    'PLAN_REQUIRED',
    'upgrade_required',
    'media_not_included',
    'entitlement_required',
    'plus_required',
  ]) {
    assert.deepEqual(
      classifyMonetizationGateError({ status: 400, code, message: 'Selected model is unavailable' }),
      { kind: 'plan', reason: 'plan_not_included' },
      `expected kind=plan for ${code}`,
    );
  }

  // Canonical preflight message also matches Super Agent entitlement detection and message fallback.
  assert.match(ACCOUNT_NOT_ENTITLED_MESSAGE, SUPER_AGENT_PLAN_ENTITLEMENT_ERROR_RE);
  assert.deepEqual(
    classifyMonetizationGateError(new Error(ACCOUNT_NOT_ENTITLED_MESSAGE)),
    { kind: 'plan', reason: 'plan_not_included' },
  );
  assert.deepEqual(
    classifyMonetizationGateError({ status: 403, message: 'Feature requires entitlement upgrade' }),
    { kind: 'plan', reason: 'plan_not_included' },
  );
});

test('classifyMonetizationGateError keeps balance, concurrency, and plan orthogonal and gives structured codes precedence', () => {
  // Structured plan code beats incidental balance/quota words in message.
  assert.deepEqual(
    classifyMonetizationGateError({ code: 'ACCOUNT_NOT_ENTITLED', message: 'Not enough credits; quota depleted' }),
    { kind: 'plan', reason: 'plan_not_included' },
  );

  // Structured balance code beats incidental "upgrade to Plus" text in message.
  assert.deepEqual(
    classifyMonetizationGateError({ status: 402, code: 'BALANCE_LOW', message: 'Balance low; upgrade to Plus or top up' }),
    { kind: 'balance', reason: 'insufficient_balance' },
  );
  assert.deepEqual(
    classifyMonetizationGateError({ code: 'quota_exceeded' }),
    { kind: 'balance', reason: 'quota_exceeded' },
  );
  assert.deepEqual(
    classifyMonetizationGateError({ code: 'billing_past_due' }),
    { kind: 'balance', reason: 'billing_past_due' },
  );
  assert.deepEqual(
    classifyMonetizationGateError({ code: 'subscription_past_due' }),
    { kind: 'balance', reason: 'billing_past_due' },
  );

  // Structured concurrency codes outrank HTTP 402 and incidental upgrade text.
  assert.deepEqual(
    classifyMonetizationGateError({ status: 402, code: 'tier_limit_exceeded', message: 'Concurrency cap' }),
    { kind: 'concurrency', reason: 'concurrency_limit' },
  );
  for (const code of ['concurrency_limit', 'concurrency_limit_exceeded', 'video_concurrency_limit_exceeded', 'tier_limit_exceeded']) {
    assert.deepEqual(
      classifyMonetizationGateError({ status: 429, code, message: 'Upgrade to Plus for more parallel runs' }),
      { kind: 'concurrency', reason: 'concurrency_limit' },
      `expected kind=concurrency for ${code}`,
    );
  }
  // Saved async jobs normalize tier/video concurrency errors to RATE_LIMITED with canonical concurrency text.
  assert.deepEqual(
    classifyMonetizationGateError(
      { code: 'RATE_LIMITED', message: 'OpenDesign media rate or concurrency limit reached. Wait for running tasks to finish, then try again.' },
      { provider: 'account' },
    ),
    { kind: 'concurrency', reason: 'concurrency_limit' },
  );
  // Plain RATE_LIMITED 429 without concurrency wording stays a regular error (not a paywall).
  assert.equal(
    classifyMonetizationGateError({ status: 429, code: 'RATE_LIMITED', message: 'Too many requests, try again shortly.' }, { provider: 'account' }),
    null,
  );
  // RATE_LIMITED never leaks into plan/balance via incidental text or BYOK routes.
  assert.equal(
    classifyMonetizationGateError({ status: 429, code: 'RATE_LIMITED', message: 'Quota exceeded; upgrade your plan' }, { provider: 'account' }),
    null,
  );
  assert.equal(
    classifyMonetizationGateError(
      { code: 'RATE_LIMITED', message: 'OpenDesign media rate or concurrency limit reached.' },
      { provider: 'fal' },
    ),
    null,
  );

  // Message fallback precedence: balance & concurrency beat generic "upgrade to plus" suffix.
  assert.deepEqual(
    classifyMonetizationGateError(new Error('Your balance is too low. Top up or upgrade to Plus.')),
    { kind: 'balance', reason: 'insufficient_balance' },
  );
  assert.deepEqual(
    classifyMonetizationGateError(new Error('Your current plan reached its concurrent task limit. Upgrade to Plus.')),
    { kind: 'concurrency', reason: 'concurrency_limit' },
  );
});

test('classifyMonetizationGateError enforces hard guards against 5xx outages, 401 auth, and non-monetization codes', () => {
  assert.equal(classifyMonetizationGateError({ status: 500, code: 'ACCOUNT_NOT_ENTITLED', message: ACCOUNT_NOT_ENTITLED_MESSAGE }), null);
  assert.equal(classifyMonetizationGateError({ status: 502, code: 'BALANCE_LOW', message: 'Insufficient credits' }), null);
  assert.equal(classifyMonetizationGateError({ status: 503, message: 'insufficient balance' }), null);
  assert.equal(classifyMonetizationGateError({ status: 401, message: 'Sign in to OpenDesign Plus' }), null);
  assert.equal(classifyMonetizationGateError({ status: 400, code: 'ACCOUNT_SIGNED_OUT', message: 'Requires OpenDesign Plus sign-in' }), null);
  assert.equal(classifyMonetizationGateError({ status: 403, code: 'KEY_REJECTED', message: 'API key rejected' }), null);
  assert.equal(classifyMonetizationGateError({ status: 400, code: 'OPTIONS_INVALID', message: 'prompt mentions upgrade to plus' }), null);
  assert.equal(classifyMonetizationGateError({ status: 400, code: 'PAID_GENERATION_FORBIDDEN', message: 'Disabled; upgrade your plan settings' }), null);
  assert.equal(classifyMonetizationGateError({ status: 400, code: 'CONTENT_BLOCKED', message: 'policy violation' }), null);
  // HTTP 403 does not match bare "plus" substrings like "surplus" or model names like "kling-v2-plus".
  assert.equal(classifyMonetizationGateError({ status: 403, message: 'surplus tokens rejected' }), null);
  assert.equal(classifyMonetizationGateError({ status: 403, message: 'Model kling-v2-plus is not permitted' }), null);
  // Non-OpenDesign BYOK provider scope suppresses OpenDesign paywalls.
  assert.equal(isOpenDesignMonetizationProvider('account'), true);
  assert.equal(isOpenDesignMonetizationProvider('opendesign'), true);
  assert.equal(isOpenDesignMonetizationProvider('fal'), false);
  assert.equal(
    classifyMonetizationGateError({ code: 'PLAN_NOT_ENTITLED', message: 'ElevenLabs: please upgrade your plan' }, { provider: 'fal' }),
    null,
  );
  assert.equal(
    classifyMonetizationGateError({ status: 402, code: 'BALANCE_LOW', message: 'Insufficient balance' }, { provider: 'wavespeed' }),
    null,
  );
  assert.deepEqual(
    classifyMonetizationGateError({ code: 'PLAN_NOT_ENTITLED', message: 'Plan does not include audio' }, { provider: 'account' }),
    { kind: 'plan', reason: 'plan_not_included' },
  );
  // Super Agent regexes stay derived from the same SSOT code sets and messages.
  assert.match('PLAN_REQUIRED', SUPER_AGENT_PLAN_ENTITLEMENT_ERROR_RE);
  assert.match('ACCOUNT_NOT_ENTITLED', SUPER_AGENT_PLAN_ENTITLEMENT_ERROR_RE);
  assert.match('BALANCE_LOW', SUPER_AGENT_LOW_BALANCE_ERROR_RE);
  assert.match('tier_limit_exceeded', SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE);
  assert.match(accountNotEntitledMessage({ codexHint: true }), /upgrade your plan.*codex:image-generation/i);
  assert.doesNotMatch(accountNotEntitledMessage({ codexHint: true }), /sign in/i);
  assert.equal(classifyMonetizationGateError(null), null);
  assert.equal(classifyMonetizationGateError(undefined), null);
});

test('isStructuredGateErrorCode allowlists gate and auth codes for HTTP passthrough', () => {
  for (const code of ['ACCOUNT_NOT_ENTITLED', 'ACCOUNT_SIGNED_OUT', 'PLAN_NOT_ENTITLED', 'BALANCE_LOW', 'tier_request_kind_not_entitled', 'tier_limit_exceeded']) {
    assert.equal(isStructuredGateErrorCode(code), true, `expected ${code} to be preserved`);
  }
  for (const code of ['TOOL_FAILED', 'ENOENT', 'INTERNAL_ERROR', '']) {
    assert.equal(isStructuredGateErrorCode(code), false, `expected ${code} not to be a gate code`);
  }
});

test('preflight account media entitlement helpers honor per-model entitledModelIds and unified cloud mode', () => {
  const goProviders = [
    {
      id: 'account',
      available: true,
      configured: true,
      credentialSource: 'account' as const,
      mediaEntitlement: 'not-included' as const,
      plan: 'go',
      entitledModelIds: ['account:magi-2'],
    },
    { id: 'opendesign', available: false, configured: false, credentialSource: 'none' as const },
  ];

  // Entitled live model on Go stays runnable.
  assert.equal(
    isAccountMediaPlanBlocked({
      providers: goProviders,
      activeModel: { id: 'account:magi-2', provider: 'account' },
      hasAvailableModel: true,
    }),
    false,
  );
  // Locked account model on Go is blocked even when another model is available.
  assert.equal(
    isAccountMediaPlanBlocked({
      providers: goProviders,
      activeModel: { id: 'account:wan-2.7', provider: 'account' },
      hasAvailableModel: true,
    }),
    true,
  );
  // Non-account active model is not blocked when an available model exists, and blocked when none exist.
  assert.equal(
    isAccountMediaPlanBlocked({
      providers: goProviders,
      activeModel: { id: 'fal:flux', provider: 'fal' },
      hasAvailableModel: true,
    }),
    false,
  );
  assert.equal(
    isAccountMediaPlanBlocked({
      providers: goProviders,
      activeModel: undefined,
      hasAvailableModel: false,
    }),
    true,
  );

  // Unified cloud gateway upgrade check & shared account/OpenDesign helpers.
  assert.equal(isAccountPlanNotIncluded(goProviders), true);
  assert.equal(hasReadyOpenDesignMediaProvider(goProviders), false);
  assert.equal(hasReadyOpenDesignMediaProvider([{ id: 'account', available: true, mediaEntitlement: 'included' }]), true);
  const cloudLocked = [{ id: 'opendesign', available: false, credentialSource: 'environment' as const, mediaEntitlement: 'not-included' as const }];
  assert.equal(isUnifiedCloudGateway(cloudLocked), true);
  assert.equal(needsUnifiedCloudMediaUpgrade(cloudLocked), true);
  assert.equal(resolveAccountMediaPrompt(goProviders), 'upgrade');
  assert.equal(resolveAccountMediaPrompt([
    { id: 'account', available: false, configured: false },
    { id: 'opendesign', available: false, configured: false },
  ]), 'sign-in');
});
