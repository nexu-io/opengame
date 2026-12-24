import { serve } from '@hono/node-server';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Hono } from 'hono';
import { InMemoryAuthStore, type AuthEnv } from '../../src/auth/index.ts';
import { createAccountRoutes } from '../../src/routes/account.ts';
import { gatewayCallContextFromAuth, normalizeGatewayErrorMessage } from '../../src/services/model-gateway.ts';
import { signupRestrictionError } from '../../src/services/amr-error.ts';
import { mediaGenerationError } from '../../tracking/tool-fields.ts';
import { classifyMediaGenerationFailure } from '../../src/workers/media-generate-failure.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import { makeGatewayConfig } from './gateway-config.fixture.ts';
import { classifyMonetizationGateError } from '../../shared/monetization-gate.ts';
import { accountPaths } from '../../gateway/account-paths.ts';

it('projects the public image offer and refreshes the exact workspace gift over hosted HTTP', async (t) => {
  const upstream = new Hono();
  const image = { publicModelId: 'gift-image-id', modelId: 'gift-image', requestKind: 'image_generations' };
  const text = { publicModelId: 'gift-text-id', requestKind: 'chat_completions' };
  const offer = { enabled: true, defaultImageModelId: image.publicModelId, models: [image, text] };
  let balanceUsd = '0.0050';
  let offerEnabled = true;
  const expiresAt = '2099-01-01T00:00:00.000Z';
  upstream.get('/api/v1/media/signup-grant-usage', c => {
    assert.equal(c.req.header('x-internal-token'), undefined);
    assert.equal(c.req.header('cookie'), undefined);
    return c.json({ ...offer, enabled: offerEnabled, grantId: 'gift-private' });
  });
  upstream.get('/api/internal/billing/summary/app-user', c => {
    assert.equal(c.req.header('x-internal-token'), 'test-s2s-token');
    assert.equal(c.req.header('authorization'), undefined);
    assert.equal(c.req.header('x-vela-workspace-id'), 'amr-personal');
    assert.equal(c.req.query('workspaceId'), 'amr-personal');
    return c.json({
      balanceUsd,
      signupGrantUsage: {
        ...offer, balanceUsd, expiresAt, grantId: 'gift-private',
        status: balanceUsd === '0.0000' ? 'exhausted' : 'active',
      },
    });
  });
  upstream.get('/api/internal/billing/summary/unscoped-user', c => c.json({
    balanceUsd,
    signupGrantUsage: { ...offer, balanceUsd, expiresAt, status: 'active' },
  }));
  upstream.get('/api/v1/media/models', c => c.json({ models: [{ model: 'gift-image', kind: 'image', capabilities: { quality: { values: ['low', 'medium'], default: 'low' } } }] }));
  upstream.post('/api/v1/media/images/generations', async c => {
    assert.equal(c.req.header('x-internal-token'), 'test-s2s-token');
    assert.equal(c.req.header('x-workspace-team-id'), 'amr-personal');
    assert.equal(c.req.header('x-workspace-member-id'), 'amr-owner');
    assert.equal(c.req.header('x-workspace-role'), 'owner');
    assert.equal(c.req.header('authorization'), undefined);
    assert.equal(c.req.header('idempotency-key'), 'trial-job');
    assert.deepEqual(await c.req.json(), { model: 'gift-image', prompt: 'Yellow flower', quality: 'low' });
    balanceUsd = '0.0000';
    return c.json({ task_id: 'upstream-task' }, 202);
  });
  const server = serve({ fetch: upstream.fetch, hostname: '127.0.0.1', port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const serverAddress = server.address();
  assert.ok(serverAddress && typeof serverAddress !== 'string');
  const origin = `http://127.0.0.1:${serverAddress.port}`;
  const gateway = new OpenDesignModelGateway({
    apiUrl: origin, linkUrl: origin, internalToken: 'test-s2s-token', billingSyncEnabled: true,
  });
  const config = makeGatewayConfig();
  const authStore = new InMemoryAuthStore();
  const { user, workspace } = authStore.seedWorkspace({});
  const auth = {
    userId: user.id, workspaceId: workspace.id, appUserId: 'app-user',
    amrWorkspaceMemberId: 'amr-owner', amrWorkspaceRole: 'owner', externalWorkspaceId: 'amr-personal',
    role: 'owner', authMethod: 'session_cookie', authMode: 'oidc', scopes: [],
  } as const;

  const app = new Hono<AuthEnv>();
  app.use(accountPaths.summary, async (c, next) => {
    c.set('auth', auth);
    await next();
  });
  app.route(accountPaths.root, createAccountRoutes({ config, authStore, gateway }));
  const guest = await app.request(accountPaths.signupOffer);
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await guest.json(), { ...offer, models: [image] });
  offerEnabled = false;
  const disabled = await app.request(accountPaths.signupOffer);
  assert.deepEqual(await disabled.json(), { enabled: false, defaultImageModelId: null, models: [] });
  const unscoped = await gateway.getBillingSummary({ workspaceId: workspace.id, appUserId: 'unscoped-user' });
  assert.equal(unscoped.signupGrantUsage, undefined);

  async function readUsage(path: string) {
    const response = await app.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return (await response.json()).billing.signupGrantUsage;
  }
  assert.deepEqual(await readUsage(accountPaths.summary), {
    ...offer, status: 'active', balanceUsd: '0.0050', expiresAt,
  });
  assert.equal((await gateway.submitTask(gatewayCallContextFromAuth(auth), {
    jobId: 'trial-job', modality: 'image', mode: 'text-to-image', modelId: 'gift-image',
    prompt: 'Yellow flower', parameters: { quality: 'low' }, inputs: [],
  })).remoteTaskId, 'upstream-task');
  assert.deepEqual(await readUsage(accountPaths.refreshSummary), {
    ...offer, status: 'exhausted', balanceUsd: '0.0000', expiresAt,
  });
});

it('allows a covered live Lite model with an active non-expiring signup grant only', async () => {
  const { buildGatewayStatus } = await import('../../src/services/model-gateway.ts');
  const { isModelRunnableOnProvider } = await import('../../shared/gateway.ts');
  const { buildOpenDesignPreviewModels } = await import('../../shared/opendesign-preview-catalog.ts');
  const preview = buildOpenDesignPreviewModels().find(model => model.modelId === 'nano-banana-3-lite')!;
  const lite = { ...preview, source: 'live' as const };
  const providers = buildGatewayStatus([lite], {}, {
    plan: 'free', mediaEntitlement: 'not-included',
    signupGrantUsage: {
      enabled: true, status: 'active', balanceUsd: '0.10', expiresAt: null, defaultImageModelId: 'trial',
      models: [{ publicModelId: 'trial', modelId: lite.modelId, requestKind: 'image_generations' }],
    },
  }).providers;
  const provider = providers[0]!;
  assert.equal(provider.signupGrantState, 'active');
  assert.equal(isModelRunnableOnProvider(lite, providers), true);
  assert.equal(isModelRunnableOnProvider(preview, providers), false);
  assert.equal(isModelRunnableOnProvider(lite, [{ ...provider, entitledModelIds: [] }]), false);
  assert.equal(isModelRunnableOnProvider(lite, [{ ...provider, signupGrantState: 'exhausted' }]), false);
  for (const signupGrantExpiresAt of ['2000-01-01T00:00:00Z', 'invalid', '']) {
    assert.equal(isModelRunnableOnProvider(lite, [{ ...provider, signupGrantExpiresAt }]), false);
  }
});


it('checks explicit image settings before applying signup defaults', async () => {
  const { signupImageParameters } = await import('../../shared/signup-grant.ts');
  const rule = {
    requestKind: 'image_generations' as const, publicModelId: 'image',
    parameters: {
      quality: { defaultValue: 'medium', allowedValues: ['low', 'medium'] },
      size: { defaultValue: '1K', allowedValues: ['1K'] },
    },
  };
  assert.deepEqual(signupImageParameters(rule, {}, false), { quality: 'medium', size: '1K' });
  assert.deepEqual(signupImageParameters(rule, { quality: 'low' }, true), { quality: 'low', resolution: '1K' });
  assert.deepEqual(signupImageParameters(rule, { output: { resolution: '1k' } }, true), { output: { resolution: '1k' }, quality: 'medium' });
  for (const input of [{ quality: 'high' }, { size: '2K' }, { output: { resolution: '2K' } }, { images: ['ref'] }]) {
    assert.equal(signupImageParameters(rule, input, false), undefined);
  }
});

it('classifies queued signup payment failures as balance gates', () => {
  assert.match(normalizeGatewayErrorMessage('signup_grant_insufficient', 402), /signup gift.*not enough.*pricing/i);
  for (const code of ['signup_grant_exhausted', 'signup_grant_expired', 'signup_grant_insufficient']) {
    assert.deepEqual(classifyMonetizationGateError({ code }, { provider: 'opendesign' }),
      { kind: 'balance', reason: 'insufficient_balance' });
  }
});

it('classifies signup restrictions on generation and estimate responses as user entitlements', () => {
  const issues = [{ path: 'quality', message: 'quality is not available for signup credit' }];
  const quality = { field: 'quality', value: 'high', allowed: ['low', 'medium'], defaultValue: 'medium', retryable: false };
  const size = { field: 'size', value: '2K', allowed: ['1K'], defaultValue: '1K', retryable: false };
  for (const body of [
    { error: 'invalid_request', issues },
    { error: 'signup_grant_restricted', issues, details: quality },
    { error: 'signup_grant_restricted', issues: [{ path: 'size', message: 'size is not available for signup credit' }], details: size },
    { error: 'signup_grant_restricted', details: quality },
  ]) {
    const error = signupRestrictionError(403, body);
    assert.equal(error?.code, 'signup_grant_restricted');
    assert.equal(error.retryable, false);
    assert.equal(mediaGenerationError(error, 'submitting'), 'PLAN_NOT_ENTITLED');
    assert.equal(classifyMonetizationGateError(error, { provider: 'opendesign' })?.kind, 'plan');
    assert.deepEqual(classifyMediaGenerationFailure(error.code), {
      failureStage: 'upstream', failureCode: 'entitlement_required', failureCategory: 'user',
    });
    if (body.details) assert.ok(error.message.includes(body.details.allowed.join(', ') + ' (default: ' + body.details.defaultValue + ')'));
  }
  assert.equal(signupRestrictionError(400, { error: 'invalid_request', issues }), undefined);
  assert.equal(signupRestrictionError(403, { error: 'invalid_request' }), undefined);
  assert.equal(signupRestrictionError(403, { error: 'tier_model_not_entitled', issues }), undefined);
  assert.equal(signupRestrictionError(402, { error: 'signup_grant_insufficient' }), undefined);
});

it('unlocks live media models for Free workspaces with positive spendable wallet balance and keeps $0/signup-only workspaces gated (OPEND-8625 / ODC-144)', async () => {
  const { buildGatewayStatus } = await import('../../src/services/model-gateway.ts');
  const { createModelRoutes } = await import('../../src/routes/models.ts');
  const { isModelRunnableOnProvider } = await import('../../shared/gateway.ts');
  const { buildOpenDesignPreviewModels } = await import('../../shared/opendesign-preview-catalog.ts');
  const { createAuthMiddleware, createBrowserSession, SESSION_COOKIE_NAME } = await import('../../src/auth/index.ts');
  const { apiUrl } = await import('../../shared/api-paths.ts');
  const { OPEN_DESIGN_MEDIA_MODELS_PATH } = await import('../../gateway/opendesign.ts');

  const previews = buildOpenDesignPreviewModels();
  const previewImage = previews.find(model => model.modality === 'image' && model.modelId === 'gpt-image-2.6-flare')!;
  const previewNb3 = previews.find(model => model.modelId === 'nano-banana-3') ?? {
    id: 'opendesign:nano-banana-3', provider: 'opendesign', modelId: 'nano-banana-3', label: 'Nano Banana 3',
    modality: 'image' as const, mode: 'text-to-image', source: 'builtin' as const,
  };
  const liveImage = { ...previewImage, source: 'live' as const };
  const liveNb3 = { ...previewNb3, source: 'live' as const };
  const liveVideo = {
    id: 'opendesign:wan-2.7', provider: 'opendesign', modelId: 'wan-2.7', label: 'Wan 2.7',
    modality: 'video' as const, mode: 'text-to-video', source: 'live' as const,
  };
  const liveAudio = {
    id: 'opendesign:elevenlabs-v3', provider: 'opendesign', modelId: 'elevenlabs-v3', label: 'Eleven v3',
    modality: 'audio' as const, mode: 'text-to-speech', source: 'live' as const,
  };

  let summaryPayload: Record<string, unknown> = {
    membershipTier: null,
    balanceUsd: '1.70',
    totalAvailableCreditsUsd: '1.70',
    signupGrantUsage: {
      enabled: true,
      status: 'ineligible',
      balanceUsd: '0',
      expiresAt: null,
      defaultImageModelId: null,
      models: [],
    },
  };
  const gateway = new OpenDesignModelGateway({
    apiUrl: 'https://amr.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-token',
    billingSyncEnabled: true,
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes(OPEN_DESIGN_MEDIA_MODELS_PATH.split('?')[0]!)) {
        return Response.json({
          models: [
            { model: liveImage.modelId, kind: 'image', enabled: true },
            { model: liveNb3.modelId, kind: 'image', enabled: true },
            { model: liveVideo.modelId, kind: 'video', enabled: true },
            { model: liveAudio.modelId, kind: 'audio_speech', enabled: true },
          ],
        });
      }
      return Response.json(summaryPayload);
    },
  });

  const ctx = { workspaceId: 'ws-free-wallet', externalWorkspaceId: 'amr-ws-free', appUserId: 'app-free-user' };

  // 1. Free workspace with $1.70 wallet balance and ineligible/exhausted/expired signup grant unlocks all live models.
  for (const status of ['ineligible', 'exhausted', 'expired'] as const) {
    summaryPayload = {
      membershipTier: null,
      balanceUsd: '1.70',
      totalAvailableCreditsUsd: '1.70',
      signupGrantUsage: {
        enabled: true,
        status,
        balanceUsd: '0',
        expiresAt: status === 'expired' ? '2020-01-01T00:00:00.000Z' : null,
        defaultImageModelId: null,
        models: [],
      },
    };
    const billing = await gateway.getBillingSummary(ctx, { refresh: true });
    assert.equal(billing.plan, 'free');
    assert.equal(billing.mediaEntitlement, 'not-included');
    assert.equal(billing.hasWalletBalance, true);
    const providers = buildGatewayStatus([liveImage, liveNb3, liveVideo, liveAudio], {}, billing).providers;
    assert.equal(providers[0]?.hasWalletBalance, true);
    assert.equal(isModelRunnableOnProvider(liveImage, providers), true);
    assert.equal(isModelRunnableOnProvider(liveNb3, providers), true);
    assert.equal(isModelRunnableOnProvider(liveVideo, providers), true);
    assert.equal(isModelRunnableOnProvider(liveAudio, providers), true);
    // Builtin preview models must still remain non-runnable.
    assert.equal(isModelRunnableOnProvider(previewImage, providers), false);
    assert.ok(!JSON.stringify(providers).includes('1.70'));
  }

  // Verify /motion-api/models/status forwards hasWalletBalance without leaking balanceUsd.
  const config = makeGatewayConfig();
  const authStore = new InMemoryAuthStore();
  const { user, workspace } = await authStore.projectAmrUserAndWorkspace({
    appUserId: 'app-free-user',
    oidcSub: 'auth-free-user',
    email: 'free-wallet@example.test',
    displayName: 'Free Wallet User',
    avatarUrl: null,
    externalWorkspaceId: 'amr-ws-free',
    workspaceName: 'Free Wallet Workspace',
    role: 'owner',
  });
  const session = await createBrowserSession(authStore, { userId: user.id, workspaceId: workspace.id });
  const app = new Hono<AuthEnv>();
  const modelsRoot = apiUrl('models');
  app.use(`${apiUrl('*')}`, createAuthMiddleware({ config, store: authStore }));
  app.route(modelsRoot, createModelRoutes({ gateway, authStore }));
  const statusRes = await app.request(apiUrl('models/status'), {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${session.token}` },
  });
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json() as { providers: Array<{ hasWalletBalance?: boolean; entitledModelIds?: string[] }> };
  assert.equal(statusBody.providers[0]?.hasWalletBalance, true);
  assert.ok(statusBody.providers[0]?.entitledModelIds?.includes(liveImage.id));
  assert.ok(statusBody.providers[0]?.entitledModelIds?.includes(liveVideo.id));
  assert.ok(statusBody.providers[0]?.entitledModelIds?.includes(liveAudio.id));
  assert.ok(!JSON.stringify(statusBody).includes('1.70'));

  // 2. Free workspace with $0 or negative (debt) wallet balance and no active grant remains locked.
  for (const balanceUsd of ['0', '0.00', '-0.20'] as const) {
    summaryPayload = {
      membershipTier: null,
      balanceUsd,
      totalAvailableCreditsUsd: '0.00',
      signupGrantUsage: {
        enabled: true,
        status: 'exhausted',
        balanceUsd: '0',
        expiresAt: null,
        defaultImageModelId: null,
        models: [],
      },
    };
    const billing = await gateway.getBillingSummary(ctx, { refresh: true });
    assert.equal(billing.hasWalletBalance, false);
    const providers = buildGatewayStatus([liveImage, liveVideo, liveAudio], {}, billing).providers;
    assert.equal(providers[0]?.hasWalletBalance, false);
    assert.equal(isModelRunnableOnProvider(liveImage, providers), false);
    assert.equal(isModelRunnableOnProvider(liveVideo, providers), false);
    assert.equal(isModelRunnableOnProvider(liveAudio, providers), false);
  }

  // 3. Free workspace with ONLY active signup grant credit (balanceUsd equals grant balance, no wallet cash) does NOT unlock non-grant models.
  summaryPayload = {
    membershipTier: null,
    balanceUsd: '0.1000',
    totalAvailableCreditsUsd: '0.1000',
    signupGrantUsage: {
      enabled: true,
      status: 'active',
      balanceUsd: '0.1000',
      expiresAt: '2099-01-01T00:00:00.000Z',
      defaultImageModelId: 'public-trial',
      models: [{ publicModelId: 'public-trial', modelId: liveImage.modelId, requestKind: 'image_generations' }],
    },
  };
  const grantOnlyBilling = await gateway.getBillingSummary(ctx, { refresh: true });
  assert.equal(grantOnlyBilling.hasWalletBalance, false);
  const grantOnlyProviders = buildGatewayStatus([liveImage, liveVideo, liveAudio], {}, grantOnlyBilling).providers;
  assert.equal(isModelRunnableOnProvider(liveImage, grantOnlyProviders), true);
  assert.equal(isModelRunnableOnProvider(liveVideo, grantOnlyProviders), false);
  assert.equal(isModelRunnableOnProvider(liveAudio, grantOnlyProviders), false);

  // 4. Unscoped calls (missing externalWorkspaceId) and null/blank wallet.balanceUsd still deduct active signup grant.
  const unscopedGrantOnly = await gateway.getBillingSummary({ workspaceId: 'ws-free-wallet' }, { refresh: true });
  assert.equal(unscopedGrantOnly.hasWalletBalance, false);
  assert.equal(unscopedGrantOnly.signupGrantUsage, undefined);

  summaryPayload = {
    membershipTier: null,
    wallet: { balanceUsd: null },
    balanceUsd: '0.0050',
    signupGrantUsage: {
      enabled: true,
      status: 'active',
      balanceUsd: '0.0050',
      expiresAt: '2099-01-01T00:00:00.000Z',
      defaultImageModelId: 'public-trial',
      models: [{ publicModelId: 'public-trial', modelId: liveImage.modelId, requestKind: 'image_generations' }],
    },
  };
  const nullWalletBilling = await gateway.getBillingSummary(ctx, { refresh: true });
  assert.equal(nullWalletBilling.hasWalletBalance, false);

  // 5. Debt is deducted from rechargeCredits, pending-reservation zero grant + zero recharge stays locked,
  // and blank wallet.balanceUsd falls back to numeric body.balanceUsd.
  summaryPayload = {
    membershipTier: null,
    balanceUsd: '2.50',
    debtUsd: '1.50',
    balances: { rechargeCredits: '0.50' },
    signupGrantUsage: {
      enabled: true,
      status: 'active',
      balanceUsd: '2.00',
      expiresAt: '2099-01-01T00:00:00.000Z',
      defaultImageModelId: 'public-trial',
      models: [{ publicModelId: 'public-trial', modelId: liveImage.modelId, requestKind: 'image_generations' }],
    },
  };
  assert.equal((await gateway.getBillingSummary(ctx, { refresh: true })).hasWalletBalance, false);

  summaryPayload = {
    membershipTier: null,
    debtUsd: '2.00',
    balances: { rechargeCredits: '1.70' },
  };
  assert.equal((await gateway.getBillingSummary(ctx, { refresh: true })).hasWalletBalance, false);

  summaryPayload = {
    membershipTier: null,
    balanceUsd: '0.10',
    balances: { rechargeCredits: '0' },
    signupGrantUsage: {
      enabled: true,
      status: 'active',
      balanceUsd: '0.00',
      expiresAt: '2099-01-01T00:00:00.000Z',
      defaultImageModelId: 'public-trial',
      models: [{ publicModelId: 'public-trial', modelId: liveImage.modelId, requestKind: 'image_generations' }],
    },
  };
  assert.equal((await gateway.getBillingSummary(ctx, { refresh: true })).hasWalletBalance, false);

  summaryPayload = {
    membershipTier: null,
    wallet: { balanceUsd: '   ' },
    balanceUsd: '1.70',
    signupGrantUsage: {
      enabled: true,
      status: 'ineligible',
      balanceUsd: '0',
      expiresAt: null,
      defaultImageModelId: null,
      models: [],
    },
  };
  assert.equal((await gateway.getBillingSummary(ctx, { refresh: true })).hasWalletBalance, true);
});
