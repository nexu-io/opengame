import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { amrIdentityClientFromAppConfig } from '../../src/auth/amr-identity.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { createPlatformModelGateway, GatewayError, type GatewayCallContext } from '../../src/services/model-gateway.ts';
import { buildRenderSubprocessEnv } from '../../src/workers/render-env.ts';

const mediaPrefix = ['/', 'api', '/v1/media'].join('');
const internalPrefix = ['/', 'api', '/internal'].join('');
const workspaceBillingSuffix = ['/', 'api', '/v1/workspaces/ws-ext-1/billing/snapshot'].join('');

function baseCloudEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    DATABASE_URL: 'postgres://localhost/test',
    REDIS_URL: 'redis://localhost',
    MODEL_GATEWAY_MODE: 'opendesign',
    OPENDESIGN_API_URL: 'https://amr.example.test',
    OPENDESIGN_LINK_URL: 'https://link.example.test',
    ...overrides,
  };
}

function makeCtx(overrides: Partial<GatewayCallContext> = {}): GatewayCallContext {
  return {
    workspaceId: 'ws-local-1',
    externalWorkspaceId: 'ws-ext-1',
    amrWorkspaceMemberId: 'mem-1',
    amrWorkspaceRole: 'owner',
    amrWorkspaceLifecycleState: 'active',
    appUserId: 'user-app-1',
    externalUserId: 'user-ext-1',
    ...overrides,
  };
}

describe('OPENDESIGN_MEDIA_INTERNAL_TOKEN split for media API routes', () => {
  it('accepts OPENDESIGN_MEDIA_INTERNAL_TOKEN alone only on media worker, rejects api media-only, and rejects pilot-report reuse', () => {
    const mediaOnly = parseConfig(
      baseCloudEnv({
        WORKER_ROLE: 'media',
        AUTH_MODE: 'oidc',
        OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'media-scoped-secret-value-00000000',
      }),
    );
    assert.equal(mediaOnly.OPENDESIGN_MEDIA_INTERNAL_TOKEN, 'media-scoped-secret-value-00000000');
    assert.equal(mediaOnly.OPENDESIGN_INTERNAL_API_TOKEN, undefined);
    assert.equal(mediaOnly.OPENDESIGN_S2S_API_KEY, undefined);

    // API must reject media-only config so AMR identity verification is never silently disabled.
    assert.throws(
      () =>
        parseConfig(
          baseCloudEnv({
            WORKER_ROLE: 'api',
            AUTH_MODE: 'oidc',
            OIDC_ISSUER: 'https://sso.example.test',
            OIDC_CLIENT_ID: 'opengame-client',
            SESSION_SECRET: 's'.repeat(32),
            OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'media-scoped-secret-value-00000000',
          }),
        ),
      /MODEL_GATEWAY_MODE=opendesign on api requires OPENDESIGN_INTERNAL_API_TOKEN or OPENDESIGN_S2S_API_KEY/,
    );
    assert.throws(
      () =>
        parseConfig(
          baseCloudEnv({
            WORKER_ROLE: 'api',
            OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'media-scoped-secret-value-00000000',
          }),
        ),
      /MODEL_GATEWAY_MODE=opendesign on api requires OPENDESIGN_INTERNAL_API_TOKEN or OPENDESIGN_S2S_API_KEY/,
    );

    assert.throws(
      () => parseConfig(baseCloudEnv({ WORKER_ROLE: 'media' })),
      /OPENDESIGN_MEDIA_INTERNAL_TOKEN.*OPENDESIGN_S2S_API_KEY/,
    );

    assert.throws(
      () =>
        parseConfig(
          baseCloudEnv({
            OPENDESIGN_S2S_API_KEY: 'distinct-s2s-token-value-000000000',
            OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'shared-token-must-not-be-reused-000',
            APP_TRACKING_PILOT_REPORT_TOKEN: 'shared-token-must-not-be-reused-000',
          }),
        ),
      /APP_TRACKING_PILOT_REPORT_TOKEN must be a dedicated credential/,
    );
  });

  it('routes all media API calls with OPENDESIGN_MEDIA_INTERNAL_TOKEN while keeping identity and billing summary on the S2S token', async () => {
    const config = parseConfig(
      baseCloudEnv({
        OPENDESIGN_S2S_API_KEY: 'readonly-s2s-token',
        OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'scoped-media-token',
        OPENDESIGN_BILLING_SYNC_ENABLED: 'true',
      }),
    );

    const calls: Array<{ url: string; method: string; internalToken: string | null; authorization: string | null }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        internalToken: headers.get('x-internal-token'),
        authorization: headers.get('authorization'),
      });
      if (url.endsWith(`${mediaPrefix}/models?include_audio=true`)) {
        return Response.json({
          models: [{ model: 'flux-pro', kind: 'image', enabled: true, capabilities: {} }],
        });
      }
      if (url.endsWith(`${mediaPrefix}/uploads`)) {
        return Response.json({ asset_id: 'od_asset_1', upload_url: 'https://storage.example.test/put-target' });
      }
      if (url === 'https://storage.example.test/put-target') {
        return new Response(null, { status: 200 });
      }
      if (url.endsWith(`${mediaPrefix}/uploads/od_asset_1/commit`)) {
        return Response.json({ status: 'ready' });
      }
      if (url.endsWith(`${mediaPrefix}/images/generations`)) {
        return Response.json({ task_id: 'img_task_1' });
      }
      if (url.endsWith(`${mediaPrefix}/videos/tasks/vid_task_1`)) {
        return Response.json({ status: 'succeeded' });
      }
      if (url.endsWith(`${mediaPrefix}/videos/tasks/vid_task_1/content`)) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }
      if (url.includes(`${internalPrefix}/billing/summary/user-app-1`)) {
        return Response.json({ membershipTier: 'pro', balanceUsd: '12.50' });
      }
      if (url.includes(`${internalPrefix}/identity/auth-user-1`)) {
        return Response.json({
          active: true,
          status: 'active',
          authUserId: 'auth-user-1',
          appUserId: 'user-app-1',
          email: 'user@example.test',
          name: 'Test User',
          image: null,
          workspace: {
            workspaceId: 'ws-ext-1',
            workspaceName: 'Test Workspace',
            workspaceType: 'personal',
            workspaceMemberId: 'mem-1',
            role: 'owner',
            lifecycleState: 'active',
            effectiveWriteAccess: 'full',
          },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const gateway = createPlatformModelGateway(config, { opendesign: { fetcher } });
    const ctx = makeCtx();

    const models = await gateway.listMediaModels(ctx, { refresh: true });
    assert.equal(models.length, 1);

    const uploaded = await gateway.uploadReference(ctx, {
      bytes: Buffer.from('png-bytes'),
      mimeType: 'image/png',
      idempotencyKey: 'ref-1',
    });
    assert.equal(uploaded.remoteAssetId, 'od_asset_1');

    const submitted = await gateway.submitTask(ctx, {
      jobId: 'job-1',
      modality: 'image',
      modelId: 'flux-pro',
      mode: 'text-to-image',
      prompt: 'neon skyline',
      parameters: {},
      inputs: [],
    });
    assert.equal(submitted.remoteTaskId, 'img_task_1');

    const polled = await gateway.pollTask(ctx, { modality: 'video', remoteTaskId: 'vid_task_1' });
    assert.equal(polled.status, 'succeeded');

    const stream = await gateway.downloadOutput(ctx, { contentPath: `${mediaPrefix}/videos/tasks/vid_task_1/content` });
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from([1, 2, 3]));

    const billing = await gateway.getBillingSummary!(ctx, { refresh: true });
    assert.equal(billing.plan, 'pro');
    assert.equal(billing.unavailable, undefined);

    // Without appUserId in split-token mode, getBillingSummary fails safely without calling workspace fallback routes.
    const callsBeforeFallback = calls.length;
    const billingNoUser = await gateway.getBillingSummary!(makeCtx({ appUserId: undefined }), { refresh: true });
    assert.equal(billingNoUser.unavailable, true);
    assert.equal(calls.length, callsBeforeFallback);

    // Identity lookups remain strictly on the readonly/S2S token, never the media token.
    const identityClient = amrIdentityClientFromAppConfig(config, undefined, undefined, fetcher);
    assert.ok(identityClient);
    const lookedUp = await identityClient.lookupIdentity('auth-user-1');
    assert.equal(lookedUp.kind, 'ok');

    // Assert every single call used the exact scoped token and never sent Authorization: Bearer.
    const mediaCalls = calls.filter((entry) => entry.url.includes(`${mediaPrefix}/`));
    assert.ok(mediaCalls.length >= 6, `expected at least 6 media calls, got ${mediaCalls.length}`);
    for (const entry of mediaCalls) {
      assert.equal(entry.internalToken, 'scoped-media-token', `expected media token for ${entry.method} ${entry.url}`);
      assert.equal(entry.authorization, null);
    }

    const storagePut = calls.find((entry) => entry.url === 'https://storage.example.test/put-target');
    assert.ok(storagePut);
    assert.equal(storagePut.internalToken, null);
    assert.equal(storagePut.authorization, null);

    const internalCalls = calls.filter((entry) => entry.url.includes(`${internalPrefix}/`));
    assert.equal(internalCalls.length, 2);
    for (const entry of internalCalls) {
      assert.equal(entry.internalToken, 'readonly-s2s-token', `expected readonly token for ${entry.method} ${entry.url}`);
      assert.equal(entry.authorization, null);
    }
  });

  it('supports media-only worker configuration and legacy single-token fallback cleanly', async () => {
    // 1. Media-only mode (no OPENDESIGN_S2S_API_KEY / OPENDESIGN_INTERNAL_API_TOKEN)
    const mediaOnlyConfig = parseConfig(
      baseCloudEnv({
        WORKER_ROLE: 'media',
        OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'worker-media-only-token',
        OPENDESIGN_BILLING_SYNC_ENABLED: 'true',
      }),
    );
    const mediaOnlyCalls: Array<{ url: string; token: string | null }> = [];
    const mediaOnlyGateway = createPlatformModelGateway(mediaOnlyConfig, {
      opendesign: {
        fetcher: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          mediaOnlyCalls.push({ url, token: new Headers(init?.headers).get('x-internal-token') });
          return Response.json({ models: [{ model: 'flux-pro', kind: 'image', enabled: true, capabilities: {} }] });
        },
      },
    });
    assert.equal((await mediaOnlyGateway.listMediaModels(makeCtx(), { refresh: true })).length, 1);
    assert.deepEqual(mediaOnlyCalls, [
      { url: `https://amr.example.test${mediaPrefix}/models?include_audio=true`, token: 'worker-media-only-token' },
    ]);
    assert.equal((await mediaOnlyGateway.getBillingSummary!(makeCtx(), { refresh: true })).unavailable, true);
    await assert.rejects(
      () => mediaOnlyGateway.listLinkModels!(makeCtx()),
      (error: unknown) => error instanceof GatewayError && error.code === 'unauthorized' && error.status === 401,
    );
    // Without OPENDESIGN_ASR_URL, transcribeAudio preserves the P2 deferred error before checking internalToken.
    await assert.rejects(
      () => mediaOnlyGateway.transcribeAudio!(makeCtx(), { audioWav: Buffer.from('wav') }),
      /transcript\.submit is deferred/,
    );
    assert.equal(mediaOnlyCalls.length, 1, 'media-only gateway must not send outbound calls for billing, link models, or unconfigured ASR');
    assert.equal(amrIdentityClientFromAppConfig(mediaOnlyConfig), undefined);

    // With OPENDESIGN_ASR_URL configured in media-only mode, transcribeAudio fails fast without sending an empty token.
    const mediaOnlyAsrCalls: string[] = [];
    const mediaOnlyAsrGateway = createPlatformModelGateway(
      parseConfig(
        baseCloudEnv({
          WORKER_ROLE: 'media',
          OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'worker-media-only-token',
          OPENDESIGN_ASR_URL: 'https://asr.example.test/transcribe',
        }),
      ),
      {
        opendesign: {
          fetcher: async (input) => {
            mediaOnlyAsrCalls.push(String(input));
            return Response.json({ text: 'unexpected' });
          },
        },
      },
    );
    await assert.rejects(
      () => mediaOnlyAsrGateway.transcribeAudio!(makeCtx(), { audioWav: Buffer.from('wav') }),
      (error: unknown) => error instanceof GatewayError && error.code === 'unauthorized' && error.status === 401,
    );
    assert.equal(mediaOnlyAsrCalls.length, 0, 'media-only ASR must fail fast without making an outbound request');

    // 2. Legacy single-token mode (OPENDESIGN_MEDIA_INTERNAL_TOKEN unset)
    const legacyConfig = parseConfig(
      baseCloudEnv({
        OPENDESIGN_S2S_API_KEY: 'legacy-shared-token',
        OPENDESIGN_BILLING_SYNC_ENABLED: 'true',
      }),
    );
    const legacyCalls: Array<{ url: string; token: string | null }> = [];
    const legacyGateway = createPlatformModelGateway(legacyConfig, {
      opendesign: {
        fetcher: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          legacyCalls.push({ url, token: new Headers(init?.headers).get('x-internal-token') });
          if (url.includes(`${mediaPrefix}/models`)) {
            return Response.json({ models: [{ model: 'flux-pro', kind: 'image', enabled: true, capabilities: {} }] });
          }
          return Response.json({ membershipTier: 'pro', balanceUsd: '5.00' });
        },
      },
    });
    await legacyGateway.listMediaModels(makeCtx(), { refresh: true });
    const legacyFallbackBilling = await legacyGateway.getBillingSummary!(makeCtx({ appUserId: undefined }), { refresh: true });
    assert.equal(legacyFallbackBilling.plan, 'pro');
    assert.deepEqual(legacyCalls, [
      { url: `https://amr.example.test${mediaPrefix}/models?include_audio=true`, token: 'legacy-shared-token' },
      { url: `https://amr.example.test${workspaceBillingSuffix}`, token: 'legacy-shared-token' },
    ]);
  });

  it('strips OPENDESIGN_MEDIA_INTERNAL_TOKEN from render child processes and wires optional K8s secret refs', async () => {
    const childEnv = buildRenderSubprocessEnv({
      ephemeralHomeDir: '/tmp/test-home',
      ephemeralTmpDir: '/tmp/test-tmp',
      sourceEnv: {
        PATH: '/usr/bin',
        OPENDESIGN_MEDIA_INTERNAL_TOKEN: 'secret-media-token-must-be-stripped',
        OPENDESIGN_S2S_API_KEY: 'secret-s2s-token-must-be-stripped',
      },
    });
    assert.equal(childEnv.OPENDESIGN_MEDIA_INTERNAL_TOKEN, undefined);
    assert.equal(childEnv.OPENDESIGN_S2S_API_KEY, undefined);

    for (const manifest of ['deploy/k8s/api-deployment.yaml', 'deploy/k8s/worker-media-deployment.yaml']) {
      const yaml = await readFile(new URL(`../../${manifest}`, import.meta.url), 'utf8');
      assert.match(
        yaml,
        /- name: OPENDESIGN_MEDIA_INTERNAL_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: openmotion-secrets\s+key: OPENDESIGN_MEDIA_INTERNAL_TOKEN\s+optional: true/,
        `${manifest} must wire OPENDESIGN_MEDIA_INTERNAL_TOKEN as optional`,
      );
      assert.match(
        yaml,
        /- name: OPENDESIGN_S2S_API_KEY\s+valueFrom:\s+secretKeyRef:\s+name: openmotion-secrets\s+key: OPENDESIGN_S2S_API_KEY\s+optional: true/,
        `${manifest} must wire OPENDESIGN_S2S_API_KEY as optional`,
      );
    }

    const secretExample = await readFile(new URL('../../deploy/k8s/secret.example.yaml', import.meta.url), 'utf8');
    assert.match(secretExample, /OPENDESIGN_MEDIA_INTERNAL_TOKEN:\s*""/);
  });
});
