import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { describe, it } from 'node:test';
import {
  TRACKING_RUNTIME_CONFIG_ELEMENT_ID,
  TRACKING_RUNTIME_CONFIG_PLACEHOLDER,
  buildBrowserTracertConfig,
  injectTrackingRuntimeConfigIntoHtml,
  normalizeTracertEnvironment,
  parseTracertEndpoint,
  parseTracertSpmA,
  parseTrackingRuntimeConfigResponse,
  serializeTrackingRuntimeConfigTag,
} from '../../shared/tracking-runtime-config.ts';
import {
  CLOUD_ALLOWED_STUDIO_EVENTS,
  CLOUD_BLOCKED_SURFACE_AREAS,
  createCloudTracking,
  isCloudBrowserEventAllowed,
  sanitizeHookId,
} from '../../src/cloud-tracking.ts';
import { createApiApp, type ApiEventBusPort, type ApiQueuesPort } from '../../src/entrypoints/api.ts';
import { InMemoryMcpSessionStore, McpStreamableHttpHandler } from '../../src/mcp/http-transport.ts';
import { McpToolDispatcher } from '../../src/mcp/tool-dispatcher.ts';
import { externalGameTools } from '../../shared/external-game-mcp.ts';
import { LocalPublishApprovalStore, PublishApprovals } from '../../shared/publish-approval.ts';
import { createModelRoutes, type MediaJobSubmissionContext } from '../../src/routes/models.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';
import { Hono } from 'hono';
import type { AuthEnv } from '../../src/auth/middleware.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { AuthStore } from '../../src/auth/store.ts';
import { createBrowserSession } from '../../src/auth/session.ts';
import { createAuthRoutes, InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/index.ts';
import { publishApprovalRoutes } from '../../src/routes/publish-approval.ts';
import { publicPreviewRoutes, webPublicationRoutes } from '../../src/routes/games/publication.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import { cloudDataKey } from '../../shared/cloud-data-dir.ts';
import type { GamePublication, GamePublicationStore } from '../../src/services/game-publication-store.ts';
import { MotionWebPublishService } from '../../src/services/motion-web-publish.ts';
import type { MotionShareStorage } from '../../src/services/motion-share-storage.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { resolveNodeProductId } from '../../shared/product-identity.ts';

const VALID_TOKEN = 'phc_testToken1234567890';
const TEST_RUN_UUID = '33333333-3333-4333-8333-333333333333';
const BASE_ENV: NodeJS.ProcessEnv = {
  APP_TRACKING_ENABLED: '1',
  APP_POSTHOG_TOKEN: VALID_TOKEN,
  APP_POSTHOG_HOST: 'https://us.i.posthog.com',
  APP_TRACKING_ENV: 'test',
  APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
};

function makePacket(event: string, properties: Record<string, unknown> = {}) {
  return {
    event,
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    entrypoint: 'studio',
    device_timezone: 'Asia/Shanghai',
    utc_offset_minutes: 480,
    properties,
  };
}

function createMockSinks() {
  const posthogEvents: Array<{ event: string; uuid: string; timestamp: string; properties: Record<string, unknown> }> = [];
  const tracertEvents: Array<{
    id: string;
    event: string;
    timestamp?: string;
    identity: { user_id: string | null; anonymous_id: string | null };
    context: { environment: string; app_version: string };
    properties: Record<string, unknown>;
  }> = [];

  const posthogFetch: typeof fetch = async (_input, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      batch?: Array<{ event: string; uuid: string; timestamp: string; properties: Record<string, unknown> }>;
    };
    for (const item of parsed.batch ?? []) {
      posthogEvents.push(item);
    }
    return new Response(JSON.stringify({ status: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  let tracertSeq = 0;
  const tracertFetch: typeof fetch = async (_input, init) => {
    tracertSeq += 1;
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      batch: Array<{
        id: string;
        event: string;
        timestamp?: string;
        identity: { user_id: string | null; anonymous_id: string | null };
        context: { environment: string; app_version: string };
        properties: Record<string, unknown>;
      }>;
    };
    for (const item of parsed.batch ?? []) {
      tracertEvents.push(item);
    }
    return new Response(
      JSON.stringify({
        schema_version: 1,
        request_id: `req-${tracertSeq}`,
        results: (parsed.batch ?? []).map((ev, index) => ({ index, id: ev.id, status: 'accepted' })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  return { posthogEvents, tracertEvents, posthogFetch, tracertFetch };
}

test('createCloudTracking honors APP_TELEMETRY=0 and DO_NOT_TRACK=1 opt-outs', () => {
  const telemetryOff = createCloudTracking('1.0.0', { ...BASE_ENV, APP_TELEMETRY: '0' });
  assert.equal(telemetryOff.isEnabled(), false);
  assert.equal(telemetryOff.lockReason(), 'environment');
  assert.equal(telemetryOff.acceptBrowserBatch([]), 0);

  const dntOn = createCloudTracking('1.0.0', { ...BASE_ENV, DO_NOT_TRACK: '1' });
  assert.equal(dntOn.isEnabled(), false);
  assert.equal(dntOn.lockReason(), 'environment');
});

test('createCloudTracking suppresses telemetry in test contexts without APP_TRACKING_TEST_RUN_ID', () => {
  const withoutRunId = createCloudTracking('1.0.0', {
    APP_TRACKING_ENABLED: '1',
    APP_POSTHOG_TOKEN: VALID_TOKEN,
    APP_POSTHOG_HOST: 'https://us.i.posthog.com',
    NODE_TEST_CONTEXT: 'child-v8',
  });
  assert.equal(withoutRunId.isEnabled(), false);

  const withRunId = createCloudTracking('1.0.0', {
    ...BASE_ENV,
    NODE_TEST_CONTEXT: 'child-v8',
  });
  assert.equal(withRunId.isEnabled(), true);
});

test('createCloudTracking fails closed instead of throwing when APP_POSTHOG_HOST is malformed', () => {
  for (const badHost of ['', 'not-a-url', 'http://example.com', 'https://us.i.posthog.com/subpath']) {
    const tracker = createCloudTracking('1.0.0', { ...BASE_ENV, APP_POSTHOG_HOST: badHost });
    assert.equal(tracker.isEnabled(), false, `expected disabled handle for host=${JSON.stringify(badHost)}`);
    assert.equal(tracker.acceptBrowserBatch([]), 0);
  }
});

test('acceptBrowserBatch preserves event identity, deduplicates event_id, and rejects non-studio entrypoints', () => {
  const tracker = createCloudTracking('1.0.0', BASE_ENV);
  assert.equal(tracker.isEnabled(), true);

  const validStudioEvent = {
    event: 'surface_view',
    event_id: '11111111-1111-4111-8111-111111111111',
    occurred_at: new Date().toISOString(),
    entrypoint: 'studio',
    device_timezone: 'Asia/Shanghai',
    utc_offset_minutes: 480,
    properties: {
      page_name: 'studio',
      area: 'entitlement_modal',
      element: 'modal',
      hook_id: 'header_signin',
    },
  };
  const wrongEntrypointEvent = {
    ...validStudioEvent,
    event_id: '22222222-2222-4222-8222-222222222222',
    entrypoint: 'mcp',
  };

  assert.equal(tracker.acceptBrowserBatch({ events: [validStudioEvent, wrongEntrypointEvent] }), 1);
  assert.equal(tracker.acceptBrowserBatch({ events: [validStudioEvent] }), 0);
});

test('createCloudTracking falls back to APP_POSTHOG_KEY when APP_POSTHOG_TOKEN is empty or whitespace', () => {
  const fromComposeEmpty = createCloudTracking('1.0.0', {
    ...BASE_ENV,
    APP_POSTHOG_TOKEN: '',
    APP_POSTHOG_KEY: VALID_TOKEN,
  });
  assert.equal(fromComposeEmpty.isEnabled(), true);

  const fromWhitespace = createCloudTracking('1.0.0', {
    ...BASE_ENV,
    APP_POSTHOG_TOKEN: '   ',
    APP_POSTHOG_KEY: VALID_TOKEN,
  });
  assert.equal(fromWhitespace.isEnabled(), true);
});

test('sanitizeHookId only accepts registered ENTITLEMENT_HOOK_IDS', () => {
  assert.equal(sanitizeHookId('header_signin'), 'header_signin');
  assert.equal(sanitizeHookId(' studio_res_gate '), 'studio_res_gate');
  assert.equal(sanitizeHookId('bf_hero'), 'bf_hero');
  assert.equal(sanitizeHookId('bf_hub'), 'bf_hub');
  assert.equal(sanitizeHookId('unregistered_custom_hook'), undefined);
  assert.equal(sanitizeHookId(''), undefined);
  assert.equal(sanitizeHookId(null), undefined);
});

test('acceptBrowserBatch buffers bursts above the 64-event desktop default without dropping events', () => {
  const tracker = createCloudTracking('1.0.0', BASE_ENV);
  assert.equal(tracker.isEnabled(), true);

  let acceptedTotal = 0;
  for (let batchIdx = 0; batchIdx < 4; batchIdx++) {
    const events = Array.from({ length: 25 }, (_, i) => ({
      event: 'surface_view',
      event_id: crypto.randomUUID(),
      occurred_at: new Date().toISOString(),
      entrypoint: 'studio',
      device_timezone: 'Asia/Shanghai',
      utc_offset_minutes: 480,
      properties: {
        page_name: 'model_hub',
        area: 'hub_videos',
        element: 'card',
        hub_id: 'seedance-2-5',
        template_id: `sd-${batchIdx * 25 + i + 1}`,
        position: i,
        signed_in: true,
        filter_value: 'all',
      },
    }));
    acceptedTotal += tracker.acceptBrowserBatch({ events });
  }
  assert.equal(acceptedTotal, 100);
});

test('Tracert runtime config helpers validate spmA, optional endpoint, environment mapping, and CSP-safe HTML injection', () => {
  assert.equal(parseTracertSpmA('42'), 42);
  assert.equal(parseTracertSpmA(7), 7);
  assert.equal(parseTracertSpmA('openmotion-web'), 'openmotion-web');
  assert.equal(parseTracertSpmA(''), null);
  assert.equal(parseTracertSpmA(0), null);
  assert.equal(parseTracertSpmA(-5), null);
  assert.equal(parseTracertSpmA('x'.repeat(257)), null);

  assert.equal(parseTracertEndpoint(undefined), undefined);
  assert.equal(parseTracertEndpoint('   '), undefined);
  assert.equal(parseTracertEndpoint('/t/events'), '/t/events');
  assert.equal(parseTracertEndpoint('https://collector.example.com/t/events'), 'https://collector.example.com/t/events');
  assert.equal(parseTracertEndpoint('http://127.0.0.1:4173/t/events'), 'http://127.0.0.1:4173/t/events');
  assert.equal(parseTracertEndpoint('http://collector.example.com/t/events'), null);
  assert.equal(parseTracertEndpoint('//evil.example.com/t/events'), null);
  assert.equal(parseTracertEndpoint('https://collector.example.com/t/events?debug=1'), null);
  assert.equal(parseTracertEndpoint('https://user:pass@collector.example.com/t/events'), null);

  assert.equal(normalizeTracertEnvironment('production'), 'prod');
  assert.equal(normalizeTracertEnvironment('prod'), 'prod');
  assert.equal(normalizeTracertEnvironment('development'), 'test');
  assert.equal(normalizeTracertEnvironment('test'), 'test');
  assert.equal(normalizeTracertEnvironment('staging'), 'test');

  const tracert = buildBrowserTracertConfig({
    spmA: 'openmotion</script><img src=x>',
    environment: 'development',
    appVersion: '0.1.0',
  });
  assert.ok(tracert);
  assert.equal(tracert.environment, 'test');
  assert.equal(tracert.endpoint, undefined);

  const disabledTag = serializeTrackingRuntimeConfigTag({
    enabled: false,
    posthogEnabled: false,
    allowlistEnabled: false,
    locked: true,
    reason: 'cloud',
    tracert: null,
  });
  assert.equal(disabledTag, '');

  const html = `<!doctype html><html><head>${TRACKING_RUNTIME_CONFIG_PLACEHOLDER}</head><body></body></html>`;
  const rendered = injectTrackingRuntimeConfigIntoHtml(html, {
    enabled: true,
    posthogEnabled: true,
    allowlistEnabled: true,
    locked: true,
    reason: 'cloud',
    tracert,
  });
  assert.ok(rendered.includes(`<script type="application/json" id="${TRACKING_RUNTIME_CONFIG_ELEMENT_ID}">`));
  assert.ok(!rendered.includes('</script><img'));
  assert.ok(rendered.includes('\\u003c/script\\u003e'));
  assert.ok(!rendered.includes(TRACKING_RUNTIME_CONFIG_PLACEHOLDER));

  // Backwards-compatible parsing of legacy `{ enabled: true }` response.
  assert.deepEqual(parseTrackingRuntimeConfigResponse({ enabled: true }), {
    enabled: true,
    posthogEnabled: true,
    allowlistEnabled: false,
    locked: true,
    reason: null,
    tracert: null,
  });
});

test('createCloudTracking supports self-hosted default-off, Tracert-only, Scheme A dual-write, and APP_CLOUD_TRACKING_FULL', () => {
  const selfHosted = createCloudTracking('1.0.0', {});
  assert.equal(selfHosted.isEnabled(), false);
  assert.equal(selfHosted.isPosthogEnabled(), false);
  assert.deepEqual(selfHosted.browserConfig(), {
    enabled: false,
    posthogEnabled: false,
    allowlistEnabled: false,
    locked: true,
    reason: 'cloud',
    tracert: null,
  });

  const { APP_TRACKING_TEST_RUN_ID: _omitRunId, ...nonTestBaseEnv } = BASE_ENV;
  const dual = createCloudTracking('1.2.3', {
    ...nonTestBaseEnv,
    APP_TRACERT_SPM_A: '12',
    APP_TRACKING_ENV: 'development',
  });
  assert.equal(dual.isEnabled(), true);
  assert.equal(dual.isPosthogEnabled(), true);
  assert.deepEqual(dual.browserConfig(), {
    enabled: true,
    posthogEnabled: true,
    allowlistEnabled: true,
    locked: true,
    reason: 'cloud',
    tracert: {
      spmA: 12,
      environment: 'test',
      appVersion: '1.2.3',
    },
  });

  const dualFull = createCloudTracking('1.2.3', {
    ...nonTestBaseEnv,
    APP_TRACERT_SPM_A: '12',
    APP_TRACKING_ENV: 'development',
    APP_CLOUD_TRACKING_FULL: '1',
  });
  assert.equal(dualFull.browserConfig().allowlistEnabled, false);

  const tracertOnly = createCloudTracking('1.2.3', {
    APP_TRACERT_SPM_A: 'openmotion-web',
    APP_TRACERT_ENDPOINT: '/t/events',
    APP_TRACKING_ENV: 'production',
    APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
  });
  assert.equal(tracertOnly.isEnabled(), true);
  assert.equal(tracertOnly.isPosthogEnabled(), false);
  assert.equal(tracertOnly.acceptBrowserBatch({ events: [] }), 0);
  assert.deepEqual(tracertOnly.browserConfig(), {
    enabled: true,
    posthogEnabled: false,
    allowlistEnabled: true,
    locked: true,
    reason: 'cloud',
    tracert: {
      spmA: 'openmotion-web',
      endpoint: '/t/events',
      environment: 'prod',
      appVersion: '1.2.3',
    },
  });

  const optedOut = createCloudTracking('1.2.3', {
    ...BASE_ENV,
    APP_TRACERT_SPM_A: '12',
    APP_TELEMETRY: '0',
  });
  assert.equal(optedOut.isEnabled(), false);
  assert.equal(optedOut.browserConfig().tracert, null);
  assert.equal(optedOut.browserConfig().allowlistEnabled, false);
  assert.equal(optedOut.browserConfig().reason, 'environment');
});

test('parseConfig validates OPENMOTION_TRACERT_* env vars and API injects tracking config only when enabled', async (t) => {
  const baseEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'development',
    WORKER_ROLE: 'api',
    AUTH_MODE: 'dev',
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'openmotion',
  };

  const defaultCfg = parseConfig(baseEnv);
  assert.equal(defaultCfg.APP_TRACERT_SPM_A, undefined);
  assert.equal(defaultCfg.APP_TRACERT_ENDPOINT, undefined);

  const validCfg = parseConfig({
    ...baseEnv,
    APP_TRACERT_SPM_A: '15',
    APP_TRACERT_ENDPOINT: '/t/events',
  });
  assert.equal(validCfg.APP_TRACERT_SPM_A, '15');
  assert.equal(validCfg.APP_TRACERT_ENDPOINT, '/t/events');

  assert.throws(
    () => parseConfig({ ...baseEnv, APP_TRACERT_ENDPOINT: 'http://collector.example.com/t/events' }),
    /INVALID_CONFIG/,
  );

  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'om-tracert-api-'));
  t.after(() => rm(runtimeRoot, { recursive: true, force: true }));
  await mkdir(path.join(runtimeRoot, 'studio/build'), { recursive: true });
  await writeFile(
    path.join(runtimeRoot, 'studio/build/index.html'),
    `<!doctype html><html><head>${TRACKING_RUNTIME_CONFIG_PLACEHOLDER}</head><body><div id="root"></div></body></html>`,
    'utf8',
  );

  const makeApi = (envOverrides: NodeJS.ProcessEnv, trackingEnv: NodeJS.ProcessEnv) =>
    createApiApp({
      config: parseConfig({ ...baseEnv, ...envOverrides }),
      db: {} as unknown as Database,
      storage: {} as unknown as StoragePort,
      queues: {} as unknown as ApiQueuesPort,
      eventBus: {
        publish: async () => {},
        subscribe: () => () => {},
        checkHealth: async () => true,
      } as unknown as ApiEventBusPort,
      runtimeRoot,
      trackingEnv,
      disableWelcomeBootstrap: true,
    });

  const disabledApi = makeApi({}, {});
  const disabledHtml = await (await disabledApi.app.request('/')).text();
  assert.ok(!disabledHtml.includes(TRACKING_RUNTIME_CONFIG_PLACEHOLDER));
  assert.ok(!disabledHtml.includes(TRACKING_RUNTIME_CONFIG_ELEMENT_ID));
  const disabledJson = (await (await disabledApi.app.request('/motion-api/tracking')).json()) as {
    enabled: boolean;
    tracert: unknown;
  };
  assert.equal(disabledJson.enabled, false);
  assert.equal(disabledJson.tracert, null);

  const enabledApi = makeApi(
    { APP_TRACERT_SPM_A: '88' },
    { ...BASE_ENV, APP_TRACERT_SPM_A: '88' },
  );
  const enabledHtml = await (await enabledApi.app.request('/')).text();
  assert.ok(enabledHtml.includes(`<script type="application/json" id="${TRACKING_RUNTIME_CONFIG_ELEMENT_ID}">`));
  assert.ok(enabledHtml.includes('"spmA":88'));
  assert.ok(enabledHtml.includes('"posthogEnabled":true'));
  assert.ok(enabledHtml.includes('"allowlistEnabled":true'));
  const enabledJson = (await (await enabledApi.app.request('/motion-api/tracking')).json()) as {
    enabled: boolean;
    posthogEnabled: boolean;
    allowlistEnabled: boolean;
    tracert: { spmA: number; environment: string } | null;
  };
  assert.equal(enabledJson.enabled, true);
  assert.equal(enabledJson.posthogEnabled, true);
  assert.equal(enabledJson.allowlistEnabled, true);
  assert.equal(enabledJson.tracert?.spmA, 88);
  assert.equal(enabledJson.tracert?.environment, 'test');
  await enabledApi.cloudTracking.shutdown({ timeoutMs: 200 });
});

test('POST /motion-api/tracking stays guest-accessible and maps distinct PostHog distinct_id, device_id, amr_user_id, and channel=cloud_web', async () => {
  const sinks = createMockSinks();
  const baseEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'development',
    WORKER_ROLE: 'api',
    AUTH_MODE: 'oidc',
    OIDC_ISSUER: 'https://auth.example.com',
    OIDC_CLIENT_ID: 'openmotion-web',
    SESSION_SECRET: 's'.repeat(40),
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'openmotion',
  };

  const sessionMap = new Map<string, { id: string; userId: string; workspaceId: string; csrfTokenHash: string; expiresAt: Date }>();
  const mockAuthStore = {
    async createSession(input: { userId: string; workspaceId: string; tokenHash: string; csrfTokenHash: string; expiresAt: Date }) {
      const row = { id: crypto.randomUUID(), ...input };
      sessionMap.set(input.tokenHash, row);
      return row;
    },
    async findActiveSessionByTokenHash(tokenHash: string) {
      return sessionMap.get(tokenHash) ?? null;
    },
    async touchSession() {},
    async findMembership(workspaceId: string, userId: string) {
      return {
        role: 'owner' as const,
        user: {
          id: userId,
          oidcSub: 'sub-alice',
          appUserId: 'amr_user_alice_00000001',
          email: 'alice@example.com',
          displayName: 'Alice',
          avatarUrl: null,
        },
        workspace: {
          id: workspaceId,
          externalWorkspaceId: 'ext-ws-alice',
          name: 'Alice WS',
        },
      };
    },
  } as unknown as AuthStore;

  const aliceSession = await createBrowserSession(mockAuthStore, {
    userId: '11111111-1111-4111-8111-111111111111',
    workspaceId: '22222222-2222-4222-8222-222222222222',
  });

  const api = createApiApp({
    config: parseConfig(baseEnv),
    db: {} as unknown as Database,
    storage: {} as unknown as StoragePort,
    queues: {} as unknown as ApiQueuesPort,
    eventBus: {
      publish: async () => {},
      subscribe: () => () => {},
      checkHealth: async () => true,
    } as unknown as ApiEventBusPort,
    authStore: mockAuthStore,
    trackingEnv: BASE_ENV,
    trackingOptions: { posthogFetch: sinks.posthogFetch },
    disableWelcomeBootstrap: true,
  });

  const guestEv = makePacket('ui_click', { page_name: 'explore', area: 'header', element: 'sign_in' });
  const guestRes = await api.app.request('/motion-api/tracking', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify({ events: [guestEv], device_id: 'browser-guest-device-001' }),
  });
  assert.equal(guestRes.status, 202);

  // Invalid/expired cookie must STILL succeed (never 401) and fall back to browser device_id.
  const expiredCookieEv = makePacket('ui_click', { page_name: 'explore', area: 'header', element: 'open_pricing' });
  const expiredRes = await api.app.request('/motion-api/tracking', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      cookie: 'om_session=revoked_or_expired_session_token_value',
    },
    body: JSON.stringify({ events: [expiredCookieEv], device_id: 'browser-guest-device-002' }),
  });
  assert.equal(expiredRes.status, 202);

  // Signed-in session cookie resolves canonical amr_user_id for distinct_id while keeping browser device_id.
  const signedInEv = makePacket('ui_click', { page_name: 'studio', area: 'header', element: 'export' });
  const signedInRes = await api.app.request('/motion-api/tracking', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      cookie: `om_session=${encodeURIComponent(aliceSession.token)}`,
    },
    body: JSON.stringify({ events: [signedInEv], device_id: 'browser-alice-device-003' }),
  });
  assert.equal(signedInRes.status, 202);

  await api.cloudTracking.shutdown({ timeoutMs: 2000 });
  assert.equal(sinks.posthogEvents.length, 3);

  const byId = new Map(sinks.posthogEvents.map((ev) => [ev.uuid, ev.properties]));
  const guestProps = byId.get(guestEv.event_id)!;
  const expiredProps = byId.get(expiredCookieEv.event_id)!;
  const signedInProps = byId.get(signedInEv.event_id)!;

  assert.equal(guestProps.channel, 'cloud_web');
  assert.equal(guestProps.distinct_id, 'browser-guest-device-001');
  assert.equal(guestProps.device_id, 'browser-guest-device-001');
  assert.equal(guestProps.device_id_source, 'browser');
  assert.equal(guestProps.amr_user_id, undefined);

  assert.equal(expiredProps.distinct_id, 'browser-guest-device-002');
  assert.equal(expiredProps.device_id, 'browser-guest-device-002');

  assert.equal(signedInProps.channel, 'cloud_web');
  assert.equal(signedInProps.distinct_id, 'amr_user_alice_00000001');
  assert.equal(signedInProps.user_id, 'amr_user_alice_00000001');
  assert.equal(signedInProps.amr_user_id, 'amr_user_alice_00000001');
  assert.equal(signedInProps.device_id, 'browser-alice-device-003');
  assert.equal(signedInProps.device_id_source, 'browser');
  assert.equal(new Set([guestProps.distinct_id, expiredProps.distinct_id, signedInProps.distinct_id]).size, 3);
});

test('createCloudTracking dual-writes all OPEND-5807 P0-2 server & worker result events to PostHog and TracertNode with 1:1 event_id parity', async () => {
  const sinks = createMockSinks();
  const tracker = createCloudTracking(
    '1.5.0',
    {
      ...BASE_ENV,
      APP_TRACERT_SPM_A: '3',
    },
    {
      posthogFetch: sinks.posthogFetch,
      tracertFetch: sinks.tracertFetch,
      serviceEntrypoint: 'api',
    },
  );

  const workId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const revision = 'a'.repeat(64);
  const mediaJobId = crypto.randomUUID();
  const exportJobId = crypto.randomUUID();
  const now = new Date();
  const deadline = new Date(now.getTime() + 1_800_000);
  const userId = 'amr_user_p02_0000000001';

  // 1. work_generation_stage (started -> generated -> edited -> exported, plus duplicate exported retry)
  tracker.trackWorkGenerationStage({ workId, projectId, stage: 'started', taskType: 'create', versionId, revision, userId });
  tracker.trackWorkGenerationStage({ workId, projectId, stage: 'generated', taskType: 'create', versionId, revision, userId });
  tracker.trackWorkGenerationStage({ workId, projectId, stage: 'edited', taskType: 'create', versionId, revision, userId });
  tracker.trackWorkGenerationStage({ workId, projectId, stage: 'exported', taskType: 'create', versionId, revision, exportRoute: 'studio', userId });
  // Duplicate exported stage for the same workId must deduplicate on both sinks.
  tracker.trackWorkGenerationStage({ workId, projectId, stage: 'exported', taskType: 'create', versionId, revision, exportRoute: 'studio', userId, entrypoint: 'worker' });

  // 2. media_generation_*
  tracker.trackMediaGenerationRequested({ modality: 'video', userId });
  tracker.trackMediaGenerationSubmitted({ modality: 'video', jobId: mediaJobId, userId });
  tracker.trackMediaGenerationResult({ modality: 'video', jobId: mediaJobId, jobState: 'completed', assetCount: 2, userId });

  // 3. export_result + task_accepted + task_terminal (task_type='export')
  tracker.trackTaskAccepted({ taskId: exportJobId, taskType: 'export', projectId, acceptedAt: now, deadlineAt: deadline, userId, entrypoint: 'mcp' });
  tracker.trackExportResult({ jobId: exportJobId, jobState: 'completed', durationMs: 4200, technicalCheck: 'passed', userId });
  tracker.trackTaskTerminal({ taskId: exportJobId, taskType: 'export', projectId, outcome: 'success', applied: 'true', terminalAt: new Date(now.getTime() + 4200), userId, entrypoint: 'worker' });

  // 4. mcp_tool_finished (via McpToolDispatcher)
  const config = parseConfig({
    NODE_ENV: 'development',
    WORKER_ROLE: 'api',
    AUTH_MODE: 'dev',
    MODEL_GATEWAY_MODE: 'mock',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
    REDIS_URL: 'redis://127.0.0.1:6379',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'openmotion',
  });
  const dispatcher = new McpToolDispatcher(
    config,
    {
      catalog: {
        listTemplates: async () => ({ templates: [] }),
        getTemplate: async () => ({}),
        listSkills: async () => ({}),
        getSkill: async () => ({}),
      },
    },
    { cloudTracking: tracker },
  );
  const mcpAuth: AuthContext = {
    workspaceId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    appUserId: userId,
    role: 'owner',
    scopes: ['mcp:tools', 'projects:read'],
    authMode: 'oidc',
    authMethod: 'oauth_bearer',
    entry: 'mcp',
  };
  const mcpOk = await dispatcher.dispatch('openmotion_list_templates', {}, { auth: mcpAuth, supportsMcpAppsUi: false });
  assert.equal(mcpOk.isError, undefined);
  // Studio bridge calls with skipMcpToolTracking=true must not emit mcp_tool_finished.
  await dispatcher.dispatch('openmotion_list_templates', {}, { auth: mcpAuth, supportsMcpAppsUi: false, skipMcpToolTracking: true });

  await tracker.flush({ timeoutMs: 3000 });
  await tracker.shutdown({ timeoutMs: 3000 });

  // 4 work_generation_stage (with exported deduplicated? Note mcp vs worker tracker are separate instances in-memory,
  // so verify identical deterministic event_id on both exported entries; PostHog $insert_id & Tracert uuid deduplicate server-side!)
  const expectedNames = [
    'work_generation_stage',
    'media_generation_requested',
    'media_generation_submitted',
    'media_generation_result',
    'task_accepted',
    'export_result',
    'task_terminal',
    'mcp_tool_finished',
  ];
  for (const name of expectedNames) {
    const phMatches = sinks.posthogEvents.filter((ev) => ev.event === name);
    const trMatches = sinks.tracertEvents.filter((ev) => ev.event === name);
    assert.ok(phMatches.length >= 1, `expected PostHog to receive ${name}`);
    assert.ok(trMatches.length >= 1, `expected TracertNode to receive ${name}`);
    for (const ph of phMatches) {
      assert.equal(ph.properties.channel, 'cloud_web');
      assert.equal(ph.properties.distinct_id, userId);
      assert.equal(ph.properties.amr_user_id, userId);
      const matchingTr = trMatches.find((tr) => tr.id === ph.uuid);
      assert.ok(matchingTr, `expected TracertNode event matching PostHog event_id ${ph.uuid} for ${name}`);
      assert.equal(matchingTr.identity.user_id, userId);
    }
  }

  // Deterministic event_id on exported stage matches even across mcp/worker entrypoints.
  const exportedPosthogIds = new Set(
    sinks.posthogEvents
      .filter((ev) => ev.event === 'work_generation_stage' && ev.properties.stage === 'exported')
      .map((ev) => ev.uuid),
  );
  assert.equal(exportedPosthogIds.size, 1);

  const mcpEvents = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_tool_finished');
  assert.equal(mcpEvents.length, 1);
  assert.equal(mcpEvents[0]?.properties.tool_name, 'motion_list_templates');
  assert.equal(mcpEvents[0]?.properties.raw_tool_name, 'openmotion_list_templates');
  assert.equal(mcpEvents[0]?.properties.kernel_version, 'v1');
  assert.equal(mcpEvents[0]?.properties.caller_surface, 'external_mcp');
  assert.equal(mcpEvents[0]?.properties.accepted, true);
  assert.equal(mcpEvents[0]?.properties.outcome, 'success');
});

test('createCloudTracking reports account_sign_in_result via TracertNode with canonical identity, fallback anonymousId, flush, and shutdown', async () => {
  const capturedRequests: Array<{ url: string; body: { schema_version: number; spmA: number | string; batch: Array<Record<string, unknown>> } }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const raw = typeof init?.body === 'string' ? init.body : '';
    const parsed = JSON.parse(raw) as {
      schema_version: number;
      spmA: number | string;
      batch: Array<{ id: string } & Record<string, unknown>>;
    };
    capturedRequests.push({ url, body: parsed });
    return new Response(
      JSON.stringify({
        schema_version: 1,
        request_id: `req-${capturedRequests.length}`,
        results: parsed.batch.map((ev, index) => ({ index, id: ev.id, status: 'accepted' })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const tracker = createCloudTracking(
    '1.4.0',
    {
      APP_TRACERT_SPM_A: '3',
      APP_TRACKING_ENV: 'test',
      APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
    },
    { tracertFetch: mockFetch },
  );
  assert.equal(tracker.isEnabled(), true);
  assert.equal(tracker.isPosthogEnabled(), false);
  assert.equal(tracker.isTracertEnabled(), true);

  const entryId = '44444444-4444-4444-8444-444444444444';
  tracker.trackWebSignInResult({
    outcome: 'success',
    hookId: 'header_signin',
    entryId,
    userId: 'amr_user_42',
    durationMs: 320,
  });
  tracker.trackWebSignInResult({
    outcome: 'failure',
    hookId: 'header_signin',
    entryId,
    durationMs: 120,
  });
  tracker.trackWebSignInResult({
    outcome: 'cancelled',
    durationMs: 50,
  });

  const flushResult = await tracker.flush({ timeoutMs: 2000 });
  assert.ok(flushResult);
  assert.equal(flushResult.status, 'confirmed');
  assert.equal(flushResult.accepted, 3);

  const allEvents = capturedRequests.flatMap((req) => req.body.batch);
  assert.equal(allEvents.length, 3);
  assert.equal(capturedRequests[0]?.body.schema_version, 1);
  assert.equal(capturedRequests[0]?.body.spmA, 3);

  const [successEv, failureEv, cancelledEv] = allEvents as Array<{
    id: string;
    event: string;
    identity: { user_id: string | null; anonymous_id: string | null };
    context: { environment: string; app_version: string };
    properties: Record<string, unknown>;
  }>;

  assert.match(successEv.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(successEv.event, 'account_sign_in_result');
  assert.equal(successEv.identity.user_id, 'amr_user_42');
  assert.equal(successEv.context.environment, 'test');
  assert.equal(successEv.context.app_version, '1.4.0');
  assert.equal(successEv.properties.product, resolveNodeProductId({ env: {} }));
  assert.equal(successEv.properties.entrypoint, 'api');
  assert.equal(successEv.properties.amr_user_id, 'amr_user_42');
  assert.equal(successEv.properties.outcome, 'success');

  assert.equal(failureEv.identity.user_id, null);
  assert.equal(failureEv.identity.anonymous_id, entryId);
  assert.equal(failureEv.properties.outcome, 'failure');

  assert.equal(cancelledEv.identity.user_id, null);
  assert.equal(cancelledEv.identity.anonymous_id, cancelledEv.properties.attempt_id);
  assert.equal(cancelledEv.properties.outcome, 'cancelled');

  await tracker.shutdown({ timeoutMs: 1000 });
  const beforeCount = capturedRequests.length;
  tracker.trackWebSignInResult({ outcome: 'success', userId: 'amr_after_shutdown', durationMs: 10 });
  await tracker.flush({ timeoutMs: 200 });
  assert.equal(capturedRequests.length, beforeCount);
});

test('createCloudTracking handles relative APP_TRACERT_ENDPOINT safely for Node TracertNode', async () => {
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(url);
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { batch: Array<{ id: string }> };
    return new Response(
      JSON.stringify({
        schema_version: 1,
        request_id: `req-${seenUrls.length}`,
        results: parsed.batch.map((ev, index) => ({ index, id: ev.id, status: 'accepted' })),
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const withoutOrigin = createCloudTracking(
    '1.4.0',
    {
      APP_TRACERT_SPM_A: '3',
      APP_TRACERT_ENDPOINT: '/t/events',
      APP_TRACKING_ENV: 'test',
      APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
    },
    { tracertFetch: mockFetch },
  );
  assert.equal(withoutOrigin.browserConfig().tracert?.endpoint, '/t/events');
  withoutOrigin.trackWebSignInResult({ outcome: 'success', userId: 'amr_1', durationMs: 10 });
  assert.equal(await withoutOrigin.flush({ timeoutMs: 200 }), null);
  assert.equal(seenUrls.length, 0);

  const withOrigin = createCloudTracking(
    '1.4.0',
    {
      APP_PUBLIC_ORIGIN: 'https://app.open-design.ai',
      APP_TRACERT_SPM_A: '3',
      APP_TRACERT_ENDPOINT: '/t/events',
      APP_TRACKING_ENV: 'test',
      APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
    },
    { tracertFetch: mockFetch },
  );
  withOrigin.trackWebSignInResult({ outcome: 'success', userId: 'amr_2', durationMs: 10 });
  const flushed = await withOrigin.flush({ timeoutMs: 2000 });
  assert.equal(flushed?.status, 'confirmed');
  assert.deepEqual(seenUrls, ['https://app.open-design.ai/t/events']);
  await withOrigin.shutdown({ timeoutMs: 200 });
});

test('createCloudTracking shutdown drains all queued PostHog batches (> 16 events) before closing trackers', async () => {
  const deliveredBatchSizes: number[] = [];
  const deliveredEventIds: string[] = [];
  const mockPosthogFetch: typeof fetch = async (_input, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      batch?: Array<{ uuid?: string }>;
    };
    const batch = parsed.batch ?? [];
    deliveredBatchSizes.push(batch.length);
    for (const item of batch) {
      if (item.uuid) deliveredEventIds.push(item.uuid);
    }
    return new Response(JSON.stringify({ status: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const tracker = createCloudTracking('1.4.0', BASE_ENV, { posthogFetch: mockPosthogFetch });
  const browserEvents = Array.from({ length: 25 }, (_, i) => ({
    event: 'surface_view',
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    entrypoint: 'studio',
    device_timezone: 'Asia/Shanghai',
    utc_offset_minutes: 480,
    properties: {
      page_name: 'model_hub',
      area: 'hub_videos',
      element: 'card',
      hub_id: 'seedance-2-5',
      template_id: `drain-${i + 1}`,
      position: i,
      signed_in: true,
      filter_value: 'all',
    },
  }));

  assert.equal(tracker.acceptBrowserBatch({ events: browserEvents }), 25);
  tracker.trackWebSignInResult({ outcome: 'success', userId: 'amr_drain_user', durationMs: 40 });

  await tracker.shutdown({ timeoutMs: 3000 });

  assert.equal(deliveredEventIds.length, 26);
  assert.ok(deliveredBatchSizes.includes(16));
  assert.ok(deliveredBatchSizes.includes(9));
  for (const ev of browserEvents) {
    assert.ok(deliveredEventIds.includes(ev.event_id), `missing browser event ${ev.event_id}`);
  }
});

test('the cloud service stays disabled when tracking is requested without PostHog credentials', async () => {
  const tracker = createCloudTracking('1.0.0', {
    APP_TRACKING_ENABLED: '1',
    APP_TRACKING_ENV: 'test',
    APP_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
  });
  assert.equal(tracker.isEnabled(), false);
  assert.equal(tracker.isPosthogEnabled(), false);
  await tracker.shutdown();
});

// --- Cloud production allowlist & monetization attribution tests ---
describe('cloud tracking allowlist (shared PostHog & Tracert strict filtering)', () => {
  it('keeps full monetization pre-funnel and core business events', () => {
    const mustKeep = [
      makePacket('page_view', { page_name: 'explore' }),
      makePacket('studio_load_result', { outcome: 'success', duration_ms: 120 }),
      makePacket('provider_setup_opened', { entry_from: 'agent_media_image' }),
      makePacket('ui_click', {
        page_name: 'explore',
        area: 'header',
        element: 'open_pricing',
        hook_id: 'header_pricing',
      }),
      makePacket('surface_view', {
        page_name: 'studio',
        area: 'entitlement_modal',
        element: 'modal',
        hook_id: 'studio_free_gate',
      }),
      makePacket('surface_view', {
        page_name: 'creative_studio',
        area: 'entitlement_gate',
        element: 'banner',
        hook_id: 'studio_free_gate',
      }),
      makePacket('surface_view', {
        page_name: 'explore',
        area: 'campaign_banner',
        element: 'banner',
        hook_id: 'bf_banner',
      }),
      makePacket('entitlement_refresh_result', {
        outcome: 'success',
        hook_id: 'header_pricing',
        plan_after: 'plus',
      }),
      makePacket('studio_edit_result', { outcome: 'success' }),
      makePacket('studio_export_result', { outcome: 'success' }),
      makePacket('game_create_result', {
        page_name: 'creative_studio',
        studio_id: 'game',
        create_route: 'brief',
        outcome: 'success',
      }),
      makePacket('game_action_result', {
        page_name: 'creative_studio',
        studio_id: 'game',
        action: 'play',
        outcome: 'success',
      }),
      makePacket('game_search_result', {
        page_name: 'creative_studio',
        studio_id: 'game',
        area: 'game_market',
        result_count: 5,
      }),
      makePacket('web_publish_result', {
        publish_target: 'game',
        action: 'publish',
        outcome: 'success',
      }),
      makePacket('crash', { error_name: 'Error' }),
      makePacket('save_failure', { status_code: 500 }),
    ];

    for (const pkt of mustKeep) {
      assert.equal(
        isCloudBrowserEventAllowed(pkt, {}),
        true,
        `Expected core event ${pkt.event} (${JSON.stringify(pkt.properties)}) to be allowed`,
      );
    }
  });

  it('blocks high-frequency editor micro-ops, audio_fx, SDK shadow diagnostics, and card impressions by default', () => {
    const mustDrop = [
      makePacket('playback', { action: 'play' }),
      makePacket('keyboard_shortcut', { key: 'Space' }),
      makePacket('toolbar_action', { action: 'split' }),
      makePacket('audio_fx_param_committed', { effect: 'gain', param: 'gain', surface: 'knob' }),
      makePacket('sdk_resolver_shadow', { mismatchCount: 0 }),
      makePacket('commit_transaction', { mutation_count: 1 }),
      makePacket('studio_timeline_performance', { fps: 60 }),
      makePacket('preview_first_frame', { duration_ms: 300 }),
      makePacket('surface_view', {
        page_name: 'explore',
        area: 'template_card',
        element: 'card',
      }),
      makePacket('surface_view', {
        page_name: 'explore',
        area: 'template_series_card',
        element: 'card',
      }),
    ];

    for (const pkt of mustDrop) {
      assert.equal(
        isCloudBrowserEventAllowed(pkt, {}),
        false,
        `Expected noisy event ${pkt.event} (${JSON.stringify(pkt.properties)}) to be dropped`,
      );
    }
  });

  it('allows full pass-through when APP_CLOUD_TRACKING_FULL=1 is set', () => {
    const noisy = makePacket('playback', { action: 'play' });
    const card = makePacket('surface_view', { page_name: 'explore', area: 'template_card', element: 'card' });
    assert.equal(isCloudBrowserEventAllowed(noisy, { APP_CLOUD_TRACKING_FULL: '1' }), true);
    assert.equal(isCloudBrowserEventAllowed(card, { APP_CLOUD_TRACKING_FULL: 'true' }), true);
  });

  it('filters acceptBrowserBatch through the allowlist while queuing valid monetization events', () => {
    const tracker = createCloudTracking('0.0.1-test', {
      APP_TRACKING_ENABLED: '1',
      APP_POSTHOG_TOKEN: 'phc_test_token_1234567890',
      APP_POSTHOG_HOST: 'https://us.i.posthog.com',
      APP_TRACKING_ENV: 'test',
      APP_TRACKING_TEST_RUN_ID: crypto.randomUUID(),
    });
    assert.equal(tracker.isEnabled(), true);

    const accepted = tracker.acceptBrowserBatch({
      events: [
        makePacket('ui_click', {
          page_name: 'creative_studio',
          area: 'entitlement_gate',
          element: 'view_plans',
          hook_id: 'studio_free_gate',
          model_id: 'seedance-2.5',
          model_provider: 'opendesign',
          modality: 'video',
          gate_reason: 'plan_locked',
          user_plan: 'free',
        }),
        makePacket('surface_view', {
          page_name: 'studio',
          area: 'entitlement_modal',
          element: 'modal',
          hook_id: 'studio_free_gate',
          model_id: 'seedance-2.5',
          model_provider: 'opendesign',
          modality: 'video',
          gate_reason: 'plan_locked',
          user_plan: 'free',
        }),
        makePacket('entitlement_refresh_result', {
          outcome: 'success',
          hook_id: 'studio_free_gate',
          plan_before: 'free',
          plan_after: 'plus',
          model_id: 'seedance-2.5',
          modality: 'video',
          gate_reason: 'plan_locked',
        }),
        makePacket('surface_view', { page_name: 'explore', area: 'template_card', element: 'card' }),
        makePacket('playback', { action: 'play' }),
        makePacket('sdk_resolver_shadow', { mismatchCount: 0 }),
      ],
    });
    assert.equal(accepted, 3);
    assert.ok(CLOUD_ALLOWED_STUDIO_EVENTS.size <= 50);
    assert.equal(CLOUD_BLOCKED_SURFACE_AREAS.has('template_card'), true);
  });

  it('emits browser device_id and device-based anonymous identity on trackWebSignInResult', async () => {
    const sent: Array<{ batch: Array<{ event: string; properties: Record<string, unknown> }> }> = [];
    const tracker = createCloudTracking(
      '0.0.1-test',
      {
        APP_TRACKING_ENABLED: '1',
        APP_POSTHOG_TOKEN: 'phc_test_token_1234567890',
        APP_POSTHOG_HOST: 'https://us.i.posthog.com',
        APP_TRACKING_ENV: 'test',
        APP_TRACKING_TEST_RUN_ID: crypto.randomUUID(),
      },
      {
        posthogFetch: async (_url, init) => {
          sent.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(JSON.stringify({ status: 1 }), { status: 200 });
        },
      },
    );

    const browserDeviceId = 'browser-dev-11111111-2222-4333-8444-555555555555';
    const entryId = '22222222-2222-4222-8222-222222222222';
    tracker.trackWebSignInResult({
      outcome: 'success',
      hookId: 'bf_banner',
      entryId,
      deviceId: browserDeviceId,
      userId: 'amr_user_99',
      durationMs: 420,
    });
    tracker.trackWebSignInResult({
      outcome: 'cancelled',
      deviceId: browserDeviceId,
      durationMs: 120,
    });
    await tracker.flush({ timeoutMs: 2000 });
    await tracker.shutdown({ timeoutMs: 1000 });

    const events = sent.flatMap((b) => b.batch);
    assert.equal(events.length, 2);

    const successEv = events.find((e) => e.properties.outcome === 'success');
    assert.ok(successEv);
    assert.equal(successEv.event, 'account_sign_in_result');
    assert.equal(successEv.properties.device_id, browserDeviceId);
    assert.equal(successEv.properties.device_id_source, 'browser');
    assert.equal(successEv.properties.amr_user_id, 'amr_user_99');
    assert.equal(successEv.properties.distinct_id, 'amr_user_99');
    assert.equal(successEv.properties.source_detail, 'bf_banner');
    assert.equal(successEv.properties.entry_id, entryId);

    const cancelEv = events.find((e) => e.properties.outcome === 'cancelled');
    assert.ok(cancelEv);
    assert.equal(cancelEv.properties.device_id, browserDeviceId);
    assert.equal(cancelEv.properties.device_id_source, 'browser');
    assert.equal(cancelEv.properties.distinct_id, browserDeviceId);
  });

  it('attributes PostHog utm_source, TracertNode product, and sign-in source_product/source_detail to opengame when APP_PRODUCT=opengame', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    tracker.trackWebSignInResult({
      outcome: 'success',
      userId: 'amr_og_user_1',
      durationMs: 180,
    });
    await tracker.flush({ timeoutMs: 2000 });
    await tracker.shutdown({ timeoutMs: 1000 });

    const phSignIn = sinks.posthogEvents.find((ev) => ev.event === 'account_sign_in_result');
    assert.ok(phSignIn);
    assert.equal(phSignIn.properties.utm_source, 'opengame_web');
    assert.equal(phSignIn.properties.source_product, 'opengame');
    assert.equal(phSignIn.properties.source_detail, 'opengame_editor_login');

    const trSignIn = sinks.tracertEvents.find((ev) => ev.event === 'account_sign_in_result');
    assert.ok(trSignIn);
    assert.equal(trSignIn.properties.product, 'opengame');
    assert.equal(trSignIn.properties.source_product, 'opengame');
    assert.equal(trSignIn.properties.source_detail, 'opengame_editor_login');
  });

  it('emits PostHog entrypoint=api with closed web_failed_stage, error_code, cancel_source, is_new_user, and rejects api packets via browser batch', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const browserDeviceId = 'dev_api_entrypoint_check_1';
    tracker.trackWebSignInResult({
      outcome: 'success',
      hookId: 'silent_sync',
      deviceId: browserDeviceId,
      userId: 'amr_user_api_1',
      isNewUser: true,
      durationMs: 95,
    });
    tracker.trackWebSignInResult({
      outcome: 'cancelled',
      hookId: 'silent_sync',
      cancelSource: 'silent_sync',
      deviceId: browserDeviceId,
      durationMs: 30,
    });
    tracker.trackWebSignInResult({
      outcome: 'failure',
      hookId: 'header_signin',
      deviceId: browserDeviceId,
      webFailedStage: 'token_exchange',
      errorCode: 'credentials_rejected',
      errorKind: 'oauth_denied',
      httpStatus: 401,
      durationMs: 140,
    });

    assert.equal(
      tracker.acceptBrowserBatch({
        events: [
          { ...makePacket('ui_click', { page_name: 'home', area: 'workspace', element: 'new_creation' }), entrypoint: 'api' },
          makePacket('account_sign_in_result', {
            attempt_id: crypto.randomUUID(),
            outcome: 'success',
            connector_version: 'web-oidc',
            resumed: false,
            duration_ms: 1,
          }),
        ],
      }),
      0,
    );

    await tracker.flush({ timeoutMs: 2000 });
    await tracker.shutdown({ timeoutMs: 1000 });

    assert.equal(sinks.posthogEvents.length, 3);
    const phSuccess = sinks.posthogEvents.find((ev) => ev.properties.outcome === 'success');
    const phCancelled = sinks.posthogEvents.find((ev) => ev.properties.outcome === 'cancelled');
    const phFailure = sinks.posthogEvents.find((ev) => ev.properties.outcome === 'failure');
    assert.ok(phSuccess && phCancelled && phFailure);

    for (const ev of [phSuccess, phCancelled, phFailure]) {
      assert.equal(ev.properties.entrypoint, 'api');
      assert.equal(ev.properties.runtime, 'node');
      assert.equal(ev.properties.device_id, browserDeviceId);
      assert.equal(ev.properties.device_id_source, 'browser');
    }

    assert.equal(phSuccess.properties.source_detail, 'silent_sync');
    assert.equal(phSuccess.properties.hook_id, 'silent_sync');
    assert.equal(phSuccess.properties.is_new_user, true);
    assert.equal(phCancelled.properties.cancel_source, 'silent_sync');
    assert.equal(phFailure.properties.web_failed_stage, 'token_exchange');
    assert.equal(phFailure.properties.error_code, 'credentials_rejected');
    assert.equal(phFailure.properties.error_kind, 'oauth_denied');
    assert.equal(phFailure.properties.http_status, 401);

    const trFailure = sinks.tracertEvents.find((ev) => ev.properties.outcome === 'failure');
    assert.ok(trFailure);
    assert.equal(trFailure.properties.entrypoint, 'api');
    assert.equal(trFailure.properties.web_failed_stage, 'token_exchange');
    assert.equal(trFailure.properties.error_code, 'credentials_rejected');
  });

  it('distinguishes external MCP from cloud Pilot turns via caller_surface, canonicalizes v2 game tools, and forwards session clientInfo', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const config = parseConfig({
      NODE_ENV: 'development',
      WORKER_ROLE: 'api',
      APP_PRODUCT: 'opengame',
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'openmotion',
    });

    const createdGameId = crypto.randomUUID();
    const pilotGameId = crypto.randomUUID();
    const userId = 'amr_user_mcp_surface_01';
    const workspaceId = crypto.randomUUID();
    const internalUserId = crypto.randomUUID();

    const publishApprovals = new PublishApprovals(new LocalPublishApprovalStore());
    const dispatcher = new McpToolDispatcher(
      config,
      {
        publishApprovals,
        pilotGames: {
          callGameTool: async (_claims, call) => {
            if (call.name === 'openmotion_game_set_status') {
              return { id: pilotGameId, studio: 'game', status: 'ready' };
            }
            return { ok: true, id: pilotGameId };
          },
        },
      },
      { cloudTracking: tracker },
    );

    const externalGameTool = async (_auth: AuthContext, toolName: string, args: Record<string, unknown>) => {
      if (toolName === 'opendesign_project_write') {
        return { projectId: createdGameId, versionId: '1', studioUrl: `https://opengame.example.com/studios/game?game=${createdGameId}` };
      }
      if (toolName === 'opendesign_file_read') {
        return { projectId: createdGameId, versionId: '1', path: args.path, content: '<h1>hi</h1>' };
      }
      if (toolName === 'opendesign_file_write') {
        return { projectId: createdGameId, versionId: '2', studioUrl: `https://opengame.example.com/studios/game?game=${createdGameId}` };
      }
      return { projectId: createdGameId, status: 'published', versionId: '2', url: 'https://opengame.example.com/share/game/abc' };
    };

    const externalAuth: AuthContext = {
      workspaceId,
      userId: internalUserId,
      appUserId: userId,
      role: 'owner',
      scopes: ['mcp:tools', 'projects:read', 'projects:write'],
      authMode: 'oidc',
      authMethod: 'oauth_bearer',
      entry: 'mcp',
      effectiveWriteAccess: 'writable',
    };

    const pilotAuth: AuthContext = {
      workspaceId,
      userId: internalUserId,
      appUserId: userId,
      role: 'owner',
      scopes: ['mcp:tools', 'projects:read', 'projects:write'],
      authMode: 'oidc',
      authMethod: 'pilot_turn',
      entry: 'mcp',
      effectiveWriteAccess: 'writable',
      pilotTurn: {
        turnId: 'turn-1',
        chatId: 'chat-1',
        gameId: pilotGameId,
      },
    };

    // 1. Exercise full Streamable HTTP /mcp session for external Codex client (initialize -> tools/call).
    const httpHandler = new McpStreamableHttpHandler({
      config,
      dispatcher,
      sessionStore: new InMemoryMcpSessionStore(),
      externalGameTool,
    });
    const initRes = await httpHandler.handle(
      new Request('http://127.0.0.1:4173/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'codex-mcp-client', version: '0.1.0' },
          },
        }),
      }),
      externalAuth,
    );
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const callHttpTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await httpHandler.handle(
        new Request('http://127.0.0.1:4173/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
        }),
        externalAuth,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { result?: { isError?: boolean } };
      assert.notEqual(body.result?.isError, true, `unexpected error calling ${name}`);
    };

    await callHttpTool(2, 'opendesign_project_write', {
      studio: 'game',
      action: 'create',
      title: 'Star Catch',
      requestId: crypto.randomUUID(),
    });
    await callHttpTool(3, 'opendesign_file_read', {
      studio: 'game',
      action: 'read',
      projectId: createdGameId,
      path: 'index.html',
    });
    await callHttpTool(4, 'opendesign_file_write', {
      studio: 'game',
      action: 'write',
      projectId: createdGameId,
      expectedVersionId: '1',
      requestId: crypto.randomUUID(),
      files: [{ path: 'index.html', content: '<h1>v2</h1>' }],
    });
    await callHttpTool(5, 'opendesign_present', {
      studio: 'game',
      target: 'share',
      action: 'status',
      projectId: createdGameId,
    });

    // 2. Exercise direct dispatcher call for publish share action (external_mcp, approved via Studio publish approval)
    //    and Pilot turn calls (studio_super_agent).
    const presentDef = externalGameTools.find((t) => t.name === 'opendesign_present')!;
    const publishArgs = { studio: 'game', target: 'share', action: 'publish', projectId: createdGameId, versionId: '2' };
    const sharePending = await dispatcher.dispatch(
      'opendesign_present',
      publishArgs,
      {
        auth: externalAuth,
        clientInfo: { name: 'claude-code', version: '2.0.1' },
        supportsMcpAppsUi: false,
        externalGame: { definition: presentDef, call: externalGameTool },
      },
    );
    const approvalId = String(sharePending.structuredContent?.approvalId ?? '');
    assert.ok(approvalId);
    assert.equal(await publishApprovals.decide(approvalId, { workspace: workspaceId, user: internalUserId }, true), true);
    const sharePublish = await dispatcher.dispatch(
      'opendesign_present',
      { ...publishArgs, approvalId },
      {
        auth: externalAuth,
        clientInfo: { name: 'claude-code', version: '2.0.1' },
        supportsMcpAppsUi: false,
        externalGame: { definition: presentDef, call: externalGameTool },
      },
    );
    assert.notEqual(sharePublish.isError, true);

    const pilotSetStatus = await dispatcher.dispatch(
      'opendesign_project_write',
      { studio: 'game', action: 'set_status', projectId: pilotGameId, status: 'ready' },
      { auth: pilotAuth, supportsMcpAppsUi: false, shelfRevision: 'rev-1' },
    );
    assert.notEqual(pilotSetStatus.isError, true);

    const pilotValidate = await dispatcher.dispatch(
      'opendesign_verify',
      { studio: 'game', verifier: 'validate', projectId: pilotGameId },
      { auth: pilotAuth, supportsMcpAppsUi: false, shelfRevision: 'rev-1' },
    );
    assert.notEqual(pilotValidate.isError, true);

    await tracker.flush({ timeoutMs: 3000 });
    await tracker.shutdown({ timeoutMs: 3000 });

    const phMcp = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_tool_finished');
    const trMcp = sinks.tracertEvents.filter((ev) => ev.event === 'mcp_tool_finished');
    assert.equal(phMcp.length, 8);
    assert.equal(trMcp.length, 8);

    const byKey = (
      list: Array<{ properties: Record<string, unknown> }>,
      predicate: (p: Record<string, unknown>) => boolean,
    ) => list.find((ev) => predicate(ev.properties))?.properties;

    // External MCP create (via HTTP /mcp session with Codex clientInfo)
    const phCreate = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_project_write' && p.action === 'create');
    assert.ok(phCreate);
    assert.equal(phCreate.tool_name, 'motion_game_create');
    assert.equal(phCreate.kernel_version, 'v2');
    assert.equal(phCreate.studio_id, 'game');
    assert.equal(phCreate.game_id, createdGameId);
    assert.equal(phCreate.caller_surface, 'external_mcp');
    assert.equal(phCreate.host_agent, 'codex');
    assert.equal(phCreate.host_agent_source, 'mcp_client_info');
    assert.equal(phCreate.mcp_client_name, 'codex-mcp-client');
    assert.equal(phCreate.mcp_client_version, '0.1.0');

    const trCreate = byKey(trMcp, (p) => p.raw_tool_name === 'opendesign_project_write' && p.action === 'create');
    assert.ok(trCreate);
    assert.equal(trCreate.tool_name, 'motion_game_create');
    assert.equal(trCreate.caller_surface, 'external_mcp');
    assert.equal(trCreate.host_agent, 'codex');
    assert.equal(trCreate.mcp_client_name, 'codex-mcp-client');

    // External MCP file_read & file_write
    const phRead = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_file_read');
    assert.ok(phRead);
    assert.equal(phRead.tool_name, 'motion_game_read_file');
    assert.equal(phRead.action, 'read');
    assert.equal(phRead.studio_id, 'game');
    assert.equal(phRead.game_id, createdGameId);
    assert.equal(phRead.caller_surface, 'external_mcp');

    const phWrite = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_file_write');
    assert.ok(phWrite);
    assert.equal(phWrite.tool_name, 'motion_game_write_files');
    assert.equal(phWrite.action, 'write');
    assert.equal(phWrite.studio_id, 'game');
    assert.equal(phWrite.game_id, createdGameId);
    assert.equal(phWrite.caller_surface, 'external_mcp');

    // External MCP share status & publish (target='share', action='status'|'publish', no game_status leakage)
    const phShareStatus = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_present' && p.action === 'status');
    assert.ok(phShareStatus);
    assert.equal(phShareStatus.tool_name, 'opendesign_present');
    assert.equal(phShareStatus.target, 'share');
    assert.equal(phShareStatus.studio_id, 'game');
    assert.equal(phShareStatus.game_id, createdGameId);
    assert.equal(phShareStatus.game_status, undefined);
    assert.equal(phShareStatus.caller_surface, 'external_mcp');

    const phSharePublishPending = byKey(
      phMcp,
      (p) => p.raw_tool_name === 'opendesign_present' && p.action === 'publish' && p.outcome === 'partial',
    );
    assert.ok(phSharePublishPending);
    assert.equal(phSharePublishPending.caller_surface, 'external_mcp');

    const phSharePublish = byKey(
      phMcp,
      (p) => p.raw_tool_name === 'opendesign_present' && p.action === 'publish' && p.outcome === 'success',
    );
    assert.ok(phSharePublish);
    assert.equal(phSharePublish.tool_name, 'opendesign_present');
    assert.equal(phSharePublish.target, 'share');
    assert.equal(phSharePublish.action, 'publish');
    assert.equal(phSharePublish.studio_id, 'game');
    assert.equal(phSharePublish.game_id, createdGameId);
    assert.equal(phSharePublish.game_status, undefined);
    assert.equal(phSharePublish.caller_surface, 'external_mcp');
    assert.equal(phSharePublish.host_agent, 'claude');
    assert.equal(phSharePublish.mcp_client_name, 'claude-code');

    // Cloud Pilot turn calls -> caller_surface='studio_super_agent'
    const phPilotStatus = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_project_write' && p.action === 'set_status');
    assert.ok(phPilotStatus);
    assert.equal(phPilotStatus.tool_name, 'motion_game_set_status');
    assert.equal(phPilotStatus.kernel_version, 'v2');
    assert.equal(phPilotStatus.studio_id, 'game');
    assert.equal(phPilotStatus.game_id, pilotGameId);
    assert.equal(phPilotStatus.game_status, 'ready');
    assert.equal(phPilotStatus.caller_surface, 'studio_super_agent');

    const trPilotStatus = byKey(trMcp, (p) => p.raw_tool_name === 'opendesign_project_write' && p.action === 'set_status');
    assert.ok(trPilotStatus);
    assert.equal(trPilotStatus.caller_surface, 'studio_super_agent');
    assert.equal(trPilotStatus.tool_name, 'motion_game_set_status');

    const phPilotValidate = byKey(phMcp, (p) => p.raw_tool_name === 'opendesign_verify');
    assert.ok(phPilotValidate);
    assert.equal(phPilotValidate.tool_name, 'motion_game_validate');
    assert.equal(phPilotValidate.action, 'validate');
    assert.equal(phPilotValidate.studio_id, 'game');
    assert.equal(phPilotValidate.game_id, pilotGameId);
    assert.equal(phPilotValidate.caller_surface, 'studio_super_agent');
  });

  it('attributes cloud media_generation_* across studio vs external MCP entry_surface, model_id, and host_context on both PostHog and TracertNode', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const userId = 'amr_user_media_attr_01';
    const studioJobId = crypto.randomUUID();
    const mcpJobId = crypto.randomUUID();
    const codexHost = {
      host_agent: 'codex' as const,
      host_agent_source: 'mcp_client_info' as const,
      mcp_client_name: 'codex-mcp-client',
      mcp_client_version: '0.1.0',
    };

    // 1. Studio web click generation (image -> library)
    tracker.trackMediaGenerationRequested({
      modality: 'image',
      userId,
      entrySurface: 'studio',
      destination: 'library',
      generationMode: 'text-to-image',
      referenceCount: 0,
      isEdit: false,
      hasIdempotencyKey: true,
    });
    tracker.trackMediaGenerationSubmitted({
      modality: 'image',
      jobId: studioJobId,
      userId,
      entrySurface: 'studio',
      destination: 'library',
      generationMode: 'text-to-image',
      modelProvider: 'opendesign',
      modelId: 'google/nano-banana-pro',
      referenceCount: 0,
      isEdit: false,
      hasIdempotencyKey: true,
      attemptKind: 'initial',
    });
    tracker.trackMediaGenerationResult({
      modality: 'image',
      jobId: studioJobId,
      jobState: 'completed',
      assetCount: 1,
      userId,
      entrySurface: 'studio',
      destination: 'library',
      generationMode: 'text-to-image',
      modelProvider: 'opendesign',
      modelId: 'google/nano-banana-pro',
      referenceCount: 0,
      isEdit: false,
      durationMs: 1850,
      attemptKind: 'initial',
    });

    // 2. External local agent + cloud MCP generation (video -> project, with Codex host_context)
    tracker.trackMediaGenerationRequested({
      modality: 'video',
      userId,
      entrySurface: 'mcp_assets_use',
      destination: 'project',
      generationMode: 'text-to-video',
      referenceCount: 1,
      isEdit: true,
      hasIdempotencyKey: true,
      hostContext: codexHost,
    });
    tracker.trackMediaGenerationSubmitted({
      modality: 'video',
      jobId: mcpJobId,
      userId,
      entrySurface: 'mcp_assets_use',
      destination: 'project',
      generationMode: 'text-to-video',
      modelProvider: 'opendesign',
      modelId: 'seedance-2.5',
      referenceCount: 1,
      isEdit: true,
      hasIdempotencyKey: true,
      attemptKind: 'initial',
      hostContext: codexHost,
    });
    tracker.trackMediaGenerationResult({
      modality: 'video',
      jobId: mcpJobId,
      jobState: 'completed',
      assetCount: 1,
      userId,
      entrySurface: 'mcp_assets_use',
      destination: 'project',
      generationMode: 'text-to-video',
      modelProvider: 'opendesign',
      modelId: 'seedance-2.5',
      referenceCount: 1,
      isEdit: true,
      durationMs: 12400,
      attemptKind: 'initial',
      hostContext: codexHost,
    });

    await tracker.flush({ timeoutMs: 3000 });
    await tracker.shutdown({ timeoutMs: 3000 });

    const phResults = sinks.posthogEvents.filter((ev) => ev.event === 'media_generation_result');
    const trResults = sinks.tracertEvents.filter((ev) => ev.event === 'media_generation_result');
    assert.equal(phResults.length, 2);
    assert.equal(trResults.length, 2);

    const phStudio = phResults.find((ev) => ev.properties.job_id === studioJobId)?.properties;
    assert.ok(phStudio);
    assert.equal(phStudio.entry_surface, 'studio');
    assert.equal(phStudio.model_provider, 'opendesign');
    assert.equal(phStudio.model_id, 'google/nano-banana-pro');
    assert.equal(phStudio.generation_mode, 'text-to-image');
    assert.equal(phStudio.destination, 'library');
    assert.equal(phStudio.duration_ms, 1850);
    assert.equal(phStudio.attempt_kind, 'initial');

    const phMcp = phResults.find((ev) => ev.properties.job_id === mcpJobId)?.properties;
    assert.ok(phMcp);
    assert.equal(phMcp.entry_surface, 'mcp_assets_use');
    assert.equal(phMcp.model_provider, 'opendesign');
    assert.equal(phMcp.model_id, 'seedance-2.5');
    assert.equal(phMcp.generation_mode, 'text-to-video');
    assert.equal(phMcp.destination, 'project');
    assert.equal(phMcp.reference_count, 1);
    assert.equal(phMcp.is_edit, true);
    assert.equal(phMcp.host_agent, 'codex');
    assert.equal(phMcp.mcp_client_name, 'codex-mcp-client');

    const trMcp = trResults.find((ev) => ev.properties.job_id === mcpJobId)?.properties;
    assert.ok(trMcp);
    assert.equal(trMcp.entry_surface, 'mcp_assets_use');
    assert.equal(trMcp.model_provider, 'opendesign');
    assert.equal(trMcp.model_id, 'seedance-2.5');
    assert.equal(trMcp.host_agent, 'codex');
    assert.equal(trMcp.mcp_client_name, 'codex-mcp-client');

    const phReqSurfaces = sinks.posthogEvents
      .filter((ev) => ev.event === 'media_generation_requested')
      .map((ev) => ev.properties.entry_surface);
    assert.deepEqual(phReqSurfaces, ['studio', 'mcp_assets_use']);
    const trSubSurfaces = sinks.tracertEvents
      .filter((ev) => ev.event === 'media_generation_submitted')
      .map((ev) => ev.properties.entry_surface);
    assert.deepEqual(trSubSurfaces, ['studio', 'mcp_assets_use']);
  });

  it('propagates entrySurface and session clientInfo from HTTP /mcp, Studio bridge, and /generate route into mediaJobs', async () => {
    const captured: Array<{ source: string; context?: MediaJobSubmissionContext }> = [];
    const config = parseConfig({
      NODE_ENV: 'development',
      WORKER_ROLE: 'api',
      APP_PRODUCT: 'opengame',
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'openmotion',
    });

    const dispatcher = new McpToolDispatcher(config, {
      assets: {
        handleAssetsUse: async (_auth, _args, options) => {
          captured.push({
            source: 'assets_use',
            context: { entrySurface: options.entrySurface, hostContext: options.hostContext },
          });
          return { job: { id: crypto.randomUUID(), state: 'queued' } };
        },
      },
      mediaJobs: {
        handleMediaAction: async (_auth, _args, context) => {
          captured.push({ source: 'media_use', context });
          return { job: { id: crypto.randomUUID(), state: 'queued' } };
        },
      },
    });

    const mcpAuth: AuthContext = {
      workspaceId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      appUserId: 'amr_user_mcp_gen_01',
      role: 'owner',
      scopes: ['mcp:tools', 'assets:read', 'assets:write', 'media:generate'],
      authMode: 'oidc',
      authMethod: 'oauth_bearer',
      entry: 'mcp',
      effectiveWriteAccess: 'writable',
    };
    const webAuth: AuthContext = {
      ...mcpAuth,
      authMethod: 'session_cookie',
      entry: 'web',
    };
    const patApiAuth: AuthContext = {
      ...mcpAuth,
      authMethod: 'pat',
      entry: 'api',
    };

    // 1. External MCP HTTP session (initialize with Codex clientInfo -> openmotion_assets_use generate)
    const httpHandler = new McpStreamableHttpHandler({
      config,
      dispatcher,
      sessionStore: new InMemoryMcpSessionStore(),
    });
    const initRes = await httpHandler.handle(
      new Request('http://127.0.0.1:4173/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'codex-mcp-client', version: '0.2.0' },
          },
        }),
      }),
      mcpAuth,
    );
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const mcpAssetsRes = await httpHandler.handle(
      new Request('http://127.0.0.1:4173/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'openmotion_assets_use',
            arguments: {
              action: 'generate',
              modality: 'image',
              model: 'opendesign:mock-image-1',
              prompt: 'hero',
              requestId: crypto.randomUUID(),
            },
          },
        }),
      }),
      mcpAuth,
    );
    assert.equal(mcpAssetsRes.status, 200);
    const mcpAssetsBody = (await mcpAssetsRes.json()) as { result?: { isError?: boolean } };
    assert.notEqual(mcpAssetsBody.result?.isError, true);

    // 2. Direct dispatcher call for openmotion_media_use (mcp) and Studio bridge call (web)
    const mediaUseRes = await dispatcher.dispatch(
      'openmotion_media_use',
      {
        action: 'generate',
        modality: 'audio',
        model: 'opendesign:mock-music-1',
        prompt: 'bgm',
        requestId: crypto.randomUUID(),
      },
      { auth: mcpAuth, clientInfo: { name: 'claude-code', version: '2.0.1' }, supportsMcpAppsUi: false },
    );
    assert.notEqual(mediaUseRes.isError, true);
    const webAssetsRes = await dispatcher.dispatch(
      'openmotion_assets_use',
      {
        action: 'generate',
        modality: 'video',
        model: 'opendesign:mock-video-1',
        prompt: 'intro',
        requestId: crypto.randomUUID(),
      },
      { auth: webAuth, supportsMcpAppsUi: false, skipMcpToolTracking: true },
    );
    assert.notEqual(webAssetsRes.isError, true);

    const patAssetsRes = await dispatcher.dispatch(
      'openmotion_assets_use',
      {
        action: 'generate',
        modality: 'image',
        model: 'opendesign:mock-image-1',
        prompt: 'pat-api',
        requestId: crypto.randomUUID(),
      },
      { auth: patApiAuth, supportsMcpAppsUi: false, skipMcpToolTracking: true },
    );
    assert.notEqual(patAssetsRes.isError, true);

    const patMediaRes = await dispatcher.dispatch(
      'openmotion_media_use',
      {
        action: 'generate',
        modality: 'audio',
        model: 'opendesign:mock-music-1',
        prompt: 'pat-audio',
        requestId: crypto.randomUUID(),
      },
      { auth: patApiAuth, supportsMcpAppsUi: false, skipMcpToolTracking: true },
    );
    assert.notEqual(patMediaRes.isError, true);

    // 3. Direct POST /generate route (web Studio vs PAT API automation)
    let routeAuth: AuthContext = webAuth;
    const modelApp = new Hono<AuthEnv>();
    modelApp.use('*', async (c, next) => {
      c.set('auth', routeAuth);
      await next();
    });
    modelApp.route(
      '/',
      createModelRoutes({
        gateway: new MockModelGateway(),
        authStore: {} as AuthStore,
        mediaJobs: {
          submitGeneration: async (_auth, _input, context) => {
            captured.push({ source: 'models_generate', context });
            return { job: { id: crypto.randomUUID(), state: 'queued' } };
          },
          listJobs: async () => ({ jobs: [] }),
          getJob: async () => ({}),
          cancelJob: async () => ({}),
          resumeJob: async () => ({}),
        },
      }),
    );
    const routeRes = await modelApp.request('/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modality: 'image', model: 'opendesign:mock-image-1', prompt: 'cover' }),
    });
    assert.equal(routeRes.status, 202);

    routeAuth = patApiAuth;
    const patRouteRes = await modelApp.request('/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modality: 'image', model: 'opendesign:mock-image-1', prompt: 'pat-cover' }),
    });
    assert.equal(patRouteRes.status, 202);

    assert.equal(captured.length, 7);
    assert.equal(captured[0]?.source, 'assets_use');
    assert.equal(captured[0]?.context?.entrySurface, 'mcp_assets_use');
    assert.equal(captured[0]?.context?.hostContext?.host_agent, 'codex');

    assert.equal(captured[1]?.source, 'media_use');
    assert.equal(captured[1]?.context?.entrySurface, 'mcp_media_use');
    assert.equal(captured[1]?.context?.hostContext?.host_agent, 'claude');

    assert.equal(captured[2]?.source, 'assets_use');
    assert.equal(captured[2]?.context?.entrySurface, 'studio');
    assert.equal(captured[2]?.context?.hostContext, undefined);

    assert.equal(captured[3]?.source, 'assets_use');
    assert.equal(captured[3]?.context?.entrySurface, 'unknown');
    assert.equal(captured[3]?.context?.hostContext, undefined);

    assert.equal(captured[4]?.source, 'media_use');
    assert.equal(captured[4]?.context?.entrySurface, 'unknown');
    assert.equal(captured[4]?.context?.hostContext, undefined);

    assert.equal(captured[5]?.source, 'models_generate');
    assert.equal(captured[5]?.context?.entrySurface, 'studio');

    assert.equal(captured[6]?.source, 'models_generate');
    assert.equal(captured[6]?.context?.entrySurface, 'unknown');
  });

  it('tracks external MCP OAuth 2.1 funnel, MCP initialize handshake, and publish approval lifecycle with 1:1 PostHog/TracertNode parity', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const publicOrigin = 'https://opengame.example.test';
    const config = parseConfig({
      NODE_ENV: 'development',
      WORKER_ROLE: 'api',
      APP_PRODUCT: 'opengame',
      APP_PUBLIC_ORIGIN: publicOrigin,
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'openmotion',
    });

    // 1. OAuth 2.1 funnel: register (fail + success) -> authorize prompt -> deny -> approve -> token (success + fail)
    const authStore = new InMemoryAuthStore();
    const authCache = new InMemoryAuthCache();
    const devTenant = await authStore.ensureDevTenant({
      workspaceId: config.DEV_WORKSPACE_ID,
      userId: config.DEV_USER_ID,
    });
    const authApp = createAuthRoutes({
      config,
      store: authStore,
      cache: authCache,
      cloudTracking: tracker,
    });

    // 1a. Invalid DCR metadata -> failure
    const badDcr = await authApp.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'codex-mcp-client', redirect_uris: ['ftp://invalid.test/cb'] }),
    });
    assert.equal(badDcr.status, 400);

    // 1b. Valid DCR -> success
    const goodDcr = await authApp.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'codex-mcp-client',
        redirect_uris: ['http://127.0.0.1:8765/callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    assert.equal(goodDcr.status, 201);
    const registered = (await goodDcr.json()) as { client_id: string };

    const codeVerifier = 'v'.repeat(48);
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const authQuery = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: 'http://127.0.0.1:8765/callback',
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: 'mcp:tools projects:read projects:write',
      state: 'st-1',
    });

    const promptRes = await authApp.request(`/oauth/authorize?${authQuery.toString()}`);
    assert.equal(promptRes.status, 200);
    const promptHtml = await promptRes.text();
    const consentToken1 = /name="consent_token"\s+value="([^"]+)"/.exec(promptHtml)?.[1];
    assert.ok(consentToken1);

    // 1c. User denies consent
    const denyRes = await authApp.request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        consent_token: consentToken1,
        decision: 'deny',
        client_id: registered.client_id,
        redirect_uri: 'http://127.0.0.1:8765/callback',
        response_type: 'code',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: 'mcp:tools projects:read projects:write',
        state: 'st-1',
      }).toString(),
    });
    assert.equal(denyRes.status, 302);

    // 1d. Re-prompt and approve consent -> issue code
    const promptRes2 = await authApp.request(`/oauth/authorize?${authQuery.toString()}`);
    assert.equal(promptRes2.status, 200);
    const consentToken2 = /name="consent_token"\s+value="([^"]+)"/.exec(await promptRes2.text())?.[1];
    assert.ok(consentToken2);
    const approveRes = await authApp.request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        consent_token: consentToken2,
        decision: 'allow',
        client_id: registered.client_id,
        redirect_uri: 'http://127.0.0.1:8765/callback',
        response_type: 'code',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: 'mcp:tools projects:read projects:write',
        state: 'st-1',
      }).toString(),
    });
    assert.equal(approveRes.status, 302);
    const authCode = new URL(approveRes.headers.get('location')!).searchParams.get('code');
    assert.ok(authCode);

    // 1e. Exchange authorization_code -> success
    const tokenOk = await authApp.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: 'http://127.0.0.1:8765/callback',
        code_verifier: codeVerifier,
        client_id: registered.client_id,
      }).toString(),
    });
    assert.equal(tokenOk.status, 200);

    // 1f. Replay used authorization_code -> invalid_grant failure
    const tokenFail = await authApp.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: 'http://127.0.0.1:8765/callback',
        code_verifier: codeVerifier,
        client_id: registered.client_id,
      }).toString(),
    });
    assert.equal(tokenFail.status, 400);

    // 2. MCP initialize + publish approval requested -> viewed -> approved -> conflict, plus declined
    const publishApprovals = new PublishApprovals(new LocalPublishApprovalStore());
    const gameId = crypto.randomUUID();
    const externalGameTool = async () => ({ ok: true, id: gameId, status: 'ready' });
    const mockGamePublication = {
      approvalSelection: async () => ({ digest: 'digest-1', revision: '2' }),
      change: async () => ({ ok: true }),
      status: async () => ({ ok: true }),
    };
    const dispatcher = new McpToolDispatcher(
      config,
      { publishApprovals, gamePublication: mockGamePublication as never },
      { cloudTracking: tracker },
    );
    const sessionStore = new InMemoryMcpSessionStore();
    const mcpHandler = new McpStreamableHttpHandler({
      config,
      dispatcher,
      externalGameTool,
      sessionStore,
      cloudTracking: tracker,
    });

    const mcpAuth: AuthContext = {
      workspaceId: devTenant.workspace.id,
      userId: devTenant.user.id,
      appUserId: 'amr_user_funnel_01',
      role: 'owner',
      scopes: ['mcp:tools', 'projects:read', 'projects:write'],
      authMode: 'oidc',
      authMethod: 'oauth_bearer',
      entry: 'mcp',
      effectiveWriteAccess: 'writable',
    };

    const initRes = await mcpHandler.handle(
      new Request(`${publicOrigin}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'codex-mcp-client', version: '0.1.0' },
          },
        }),
      }),
      mcpAuth,
    );
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('Mcp-Session-Id');
    assert.ok(sessionId);

    const shareRes = await mcpHandler.handle(
      new Request(`${publicOrigin}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': sessionId,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'opendesign_present',
            arguments: { studio: 'game', target: 'share', action: 'publish', projectId: gameId, versionId: '2' },
          },
        }),
      }),
      mcpAuth,
    );
    assert.equal(shareRes.status, 200);
    const shareBody = (await shareRes.json()) as {
      result?: { structuredContent?: { code?: string; approvalId?: string } };
    };
    assert.equal(shareBody.result?.structuredContent?.code, 'PUBLISH_APPROVAL_REQUIRED');
    const approvalId = shareBody.result?.structuredContent?.approvalId;
    assert.ok(approvalId);

    const browserAuth: AuthContext = {
      ...mcpAuth,
      authMethod: 'session_cookie',
      entry: 'web',
    };
    const approvalApp = new Hono<AuthEnv>();
    approvalApp.route(
      '/publish-approval',
      publishApprovalRoutes(
        publishApprovals,
        async (c, next) => {
          c.set('auth', browserAuth);
          await next();
        },
        publicOrigin,
        tracker,
      ),
    );

    const viewRes = await approvalApp.request(`/publish-approval/${approvalId}`);
    assert.equal(viewRes.status, 200);

    const decideHeaders = {
      'content-type': 'application/x-www-form-urlencoded',
      origin: publicOrigin,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'sec-fetch-user': '?1',
    };
    const approveApproval = await approvalApp.request(`/publish-approval/${approvalId}`, {
      method: 'POST',
      headers: decideHeaders,
      body: 'decision=approve',
    });
    assert.equal(approveApproval.status, 200);

    const conflictApproval = await approvalApp.request(`/publish-approval/${approvalId}`, {
      method: 'POST',
      headers: decideHeaders,
      body: 'decision=approve',
    });
    assert.equal(conflictApproval.status, 409);

    // Second approval declined
    const shareRes2 = await mcpHandler.handle(
      new Request(`${publicOrigin}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': sessionId,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'opendesign_present',
            arguments: { studio: 'game', target: 'share', action: 'stop', projectId: gameId },
          },
        }),
      }),
      mcpAuth,
    );
    const shareBody2 = (await shareRes2.json()) as {
      result?: { structuredContent?: { approvalId?: string } };
    };
    const approvalId2 = shareBody2.result?.structuredContent?.approvalId;
    assert.ok(approvalId2);
    const declineApproval = await approvalApp.request(`/publish-approval/${approvalId2}`, {
      method: 'POST',
      headers: decideHeaders,
      body: 'decision=decline',
    });
    assert.equal(declineApproval.status, 200);

    // 2b. Legacy MCP `openmotion_assets_use(action='web_publish')` for a game with deployMode='new_link'
    const legacyWebPublish = await dispatcher.dispatch(
      'openmotion_assets_use',
      {
        action: 'web_publish',
        webPublish: { targetKind: 'game', targetId: gameId, command: 'publish', deployMode: 'new_link' },
      },
      {
        auth: mcpAuth,
        clientInfo: { name: 'claude-code', version: '2.0.1' },
        supportsMcpAppsUi: false,
      },
    );
    assert.equal(legacyWebPublish.structuredContent?.code, 'PUBLISH_APPROVAL_REQUIRED');

    // 2c. Non-browser Bearer REST call through `webPublicationRoutes` also emits `requested` (entrypoint='api')
    const restPubApp = new Hono<AuthEnv>();
    restPubApp.route(
      '/motion-api/web-publish/game',
      webPublicationRoutes(
        mockGamePublication as never,
        async (c, next) => {
          c.set('auth', { ...mcpAuth, authMethod: 'pat', entry: 'api' });
          await next();
        },
        { approvals: publishApprovals, origin: publicOrigin, kind: 'game', cloudTracking: tracker },
      ),
    );
    const restApprovalRes = await restPubApp.request(`/motion-api/web-publish/game/${gameId}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer om_pat_test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ deployMode: 'resume' }),
    });
    assert.equal(restApprovalRes.status, 409);

    await tracker.flush({ timeoutMs: 3000 });
    await tracker.shutdown({ timeoutMs: 3000 });

    // Assert OAuth funnel events on both PostHog and TracertNode
    const phOAuth = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_oauth_result');
    const trOAuth = sinks.tracertEvents.filter((ev) => ev.event === 'mcp_oauth_result');
    assert.equal(phOAuth.length, 8);
    assert.equal(trOAuth.length, 8);
    assert.deepEqual(
      phOAuth.map((ev) => `${ev.properties.stage}:${ev.properties.outcome}`),
      [
        'register:failure',
        'register:success',
        'authorize_prompt:success',
        'authorize_consent:denied',
        'authorize_prompt:success',
        'authorize_consent:success',
        'token_exchange:success',
        'token_exchange:failure',
      ],
    );
    assert.equal(phOAuth[1]?.properties.host_agent, 'codex');
    assert.equal(phOAuth[3]?.properties.error_code, 'access_denied');
    assert.equal(phOAuth[6]?.properties.grant_type, 'authorization_code');
    assert.equal(phOAuth[6]?.properties.user_id, devTenant.user.id);
    assert.equal(phOAuth[7]?.properties.error_code, 'invalid_grant');
    assert.equal(phOAuth[6]?.uuid, trOAuth[6]?.id);

    // Assert MCP initialize event on both sinks
    const phInit = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_initialize_result');
    const trInit = sinks.tracertEvents.filter((ev) => ev.event === 'mcp_initialize_result');
    assert.equal(phInit.length, 1);
    assert.equal(trInit.length, 1);
    assert.equal(phInit[0]?.uuid, trInit[0]?.id);
    assert.equal(phInit[0]?.properties.caller_surface, 'external_mcp');
    assert.equal(phInit[0]?.properties.auth_method, 'oauth_bearer');
    assert.equal(phInit[0]?.properties.protocol_mode, 'streamable_http');
    assert.equal(phInit[0]?.properties.outcome, 'success');
    assert.equal(phInit[0]?.properties.host_agent, 'codex');
    assert.equal(phInit[0]?.properties.user_id, 'amr_user_funnel_01');
    assert.equal(trInit[0]?.identity.user_id, 'amr_user_funnel_01');

    // Assert PUBLISH_APPROVAL_REQUIRED also emits mcp_tool_finished(outcome='partial')
    const phToolFinished = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_tool_finished');
    assert.equal(phToolFinished.length, 3);
    assert.equal(phToolFinished[0]?.properties.tool_name, 'opendesign_present');
    assert.equal(phToolFinished[0]?.properties.target, 'share');
    assert.equal(phToolFinished[0]?.properties.action, 'publish');
    assert.equal(phToolFinished[0]?.properties.outcome, 'partial');
    assert.equal(phToolFinished[0]?.properties.caller_surface, 'external_mcp');
    assert.equal(phToolFinished[2]?.properties.outcome, 'partial');

    // Assert publish approval funnel events on both sinks (MCP v2, legacy web_publish, and REST Bearer)
    const phApproval = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_publish_approval_result');
    const trApproval = sinks.tracertEvents.filter((ev) => ev.event === 'mcp_publish_approval_result');
    assert.equal(phApproval.length, 8);
    assert.equal(trApproval.length, 8);
    assert.deepEqual(
      phApproval
        .map((ev) => `${ev.properties.entrypoint}:${ev.properties.stage}:${ev.properties.publish_target}:${ev.properties.action}:${ev.properties.decision}`)
        .sort(),
      [
        'mcp:requested:game:publish:pending',
        'mcp:requested:game:stop:pending',
        'mcp:requested:game:new_link:pending',
        'api:requested:game:resume:pending',
        'api:viewed:game:publish:pending',
        'api:decided:game:publish:approved',
        'api:decided:game:publish:expired_or_conflict',
        'api:decided:game:stop:declined',
      ].sort(),
    );
    const phRequested = phApproval.find((ev) => ev.properties.stage === 'requested' && ev.properties.action === 'publish');
    assert.ok(phRequested);
    assert.equal(phRequested.properties.host_agent, 'codex');
    assert.equal(phRequested.properties.caller_surface, 'external_mcp');
    assert.equal(phRequested.properties.project_id, gameId);
    const phLegacyWebPublish = phApproval.find((ev) => ev.properties.stage === 'requested' && ev.properties.action === 'new_link');
    assert.ok(phLegacyWebPublish);
    assert.equal(phLegacyWebPublish.properties.publish_target, 'game');
    assert.equal(phLegacyWebPublish.properties.project_id, gameId);
    assert.equal(phLegacyWebPublish.properties.caller_surface, 'external_mcp');
    assert.equal(phLegacyWebPublish.properties.host_agent, 'claude');
    const phRestRequested = phApproval.find((ev) => ev.properties.stage === 'requested' && ev.properties.action === 'resume');
    assert.ok(phRestRequested);
    assert.equal(phRestRequested.properties.entrypoint, 'api');
    assert.equal(phRestRequested.properties.caller_surface, undefined);
    assert.equal(phRestRequested.properties.project_id, gameId);
    const phApproved = phApproval.find((ev) => ev.properties.stage === 'decided' && ev.properties.decision === 'approved');
    const trApproved = trApproval.find((ev) => ev.properties.stage === 'decided' && ev.properties.decision === 'approved');
    assert.ok(phApproved && trApproved);
    assert.equal(phApproved.properties.user_id, 'amr_user_funnel_01');
    assert.equal(phApproved.uuid, trApproved.id);
  });

  it('dual-writes allowlisted cloud Super Agent events with user attribution and drops unallowlisted or invalid payloads', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const userId = '00000000-0000-4000-8000-000000000042';
    const hostContext = {
      host_agent: 'other' as const,
      host_agent_source: 'mcp_client_info' as const,
      mcp_client_name: 'openmotion_super_agent',
    };
    const turnEventId = crypto.randomUUID();
    const feedbackEventId = crypto.randomUUID();
    const approvalEventId = crypto.randomUUID();

    tracker.trackSuperAgentEvent({
      event: 'super_agent_turn_result',
      eventId: turnEventId,
      userId,
      hostContext,
      properties: {
        runtime_kind: 'remote-service',
        engine: 'pilot',
        model_id: 'claude-sonnet-4-5',
        permission_mode: 'auto',
        intent: 'game',
        outcome: 'completed',
        duration_ms: 4200,
        tool_call_count: 3,
        approval_count: 0,
        artifact_count: 1,
        turn_artifact_count: 1,
        game_ready_after_turn: true,
        turn_index: 1,
        is_resume: false,
        resumed_from_stale: false,
        changed_file_count: 2,
        input_tokens: 1200,
        output_tokens: 450,
      },
    });
    tracker.trackSuperAgentEvent({
      event: 'super_agent_turn_feedback',
      eventId: feedbackEventId,
      userId,
      hostContext,
      properties: {
        runtime_kind: 'remote-service',
        engine: 'pilot',
        intent: 'game',
        feedback_scene: 'game',
        action: 'rate',
        rating: 'positive',
        previous_rating: 'none',
        reason_count: 0,
        has_note: false,
        has_artifact: true,
        artifact_kind: 'game-project',
      },
    });
    tracker.trackSuperAgentEvent({
      event: 'super_agent_approval_result',
      eventId: approvalEventId,
      userId,
      hostContext,
      properties: {
        runtime_kind: 'remote-service',
        approval_kind: 'tool',
        decision: 'approved',
        always_allow: false,
        wait_ms: 900,
      },
    });
    // Non-allowlisted event and invalid properties must fail closed without throwing.
    tracker.trackSuperAgentEvent({
      event: 'provider_setup_opened' as unknown as 'super_agent_turn_result',
      userId,
      properties: { entry_from: 'mcp', presentation: 'now', embedded: false },
    });
    tracker.trackSuperAgentEvent({
      event: 'super_agent_turn_result',
      userId,
      properties: { runtime_kind: 'remote-service', engine: 'pilot' },
    });

    await tracker.flush({ timeoutMs: 3000 });
    await tracker.shutdown({ timeoutMs: 3000 });

    const phEvents = sinks.posthogEvents.filter((ev) => ev.event.startsWith('super_agent_'));
    const trEvents = sinks.tracertEvents.filter((ev) => ev.event.startsWith('super_agent_'));
    assert.equal(phEvents.length, 3);
    assert.equal(trEvents.length, 3);
    assert.equal(sinks.posthogEvents.some((ev) => ev.event === 'provider_setup_opened'), false);

    const phTurn = phEvents.find((ev) => ev.event === 'super_agent_turn_result');
    const trTurn = trEvents.find((ev) => ev.event === 'super_agent_turn_result');
    assert.ok(phTurn && trTurn);
    assert.equal(phTurn.uuid, turnEventId);
    assert.equal(trTurn.id, turnEventId);
    assert.equal(phTurn.properties.distinct_id, userId);
    assert.equal(phTurn.properties.user_id, userId);
    assert.equal(phTurn.properties.channel, 'cloud_web');
    assert.equal(phTurn.properties.entrypoint, 'worker');
    assert.equal(phTurn.properties.runtime_kind, 'remote-service');
    assert.equal(phTurn.properties.engine, 'pilot');
    assert.equal(phTurn.properties.game_ready_after_turn, true);
    assert.equal(phTurn.properties.mcp_client_name, 'openmotion_super_agent');
    assert.equal(trTurn.identity.user_id, userId);
    assert.equal(trTurn.properties.entrypoint, 'worker');
    assert.equal(trTurn.properties.runtime_kind, 'remote-service');
    assert.equal(trTurn.properties.engine, 'pilot');

    const phFeedback = phEvents.find((ev) => ev.event === 'super_agent_turn_feedback');
    const trFeedback = trEvents.find((ev) => ev.event === 'super_agent_turn_feedback');
    assert.ok(phFeedback && trFeedback);
    assert.equal(phFeedback.uuid, feedbackEventId);
    assert.equal(trFeedback.id, feedbackEventId);
    assert.equal(phFeedback.properties.rating, 'positive');
    assert.equal(trFeedback.properties.rating, 'positive');

    const phApproval = phEvents.find((ev) => ev.event === 'super_agent_approval_result');
    const trApproval = trEvents.find((ev) => ev.event === 'super_agent_approval_result');
    assert.ok(phApproval && trApproval);
    assert.equal(phApproval.uuid, approvalEventId);
    assert.equal(trApproval.id, approvalEventId);
    assert.equal(phApproval.properties.decision, 'approved');
    assert.equal(trApproval.properties.decision, 'approved');
  });

  it('extracts game_status on opendesign_file_write and tracks anonymous web_share_view only on GET index.html', async () => {
    const sinks = createMockSinks();
    const tracker = createCloudTracking(
      '1.6.0',
      {
        ...BASE_ENV,
        APP_PRODUCT: 'opengame',
        APP_TRACERT_SPM_A: '11',
      },
      {
        posthogFetch: sinks.posthogFetch,
        tracertFetch: sinks.tracertFetch,
        serviceEntrypoint: 'api',
      },
    );

    const gameId = crypto.randomUUID();
    const gameShareSlug = crypto.randomUUID();
    const motionShareSlug = crypto.randomUUID();
    const motionUuidShareSlug = crypto.randomUUID();
    const motionProjectUuid = crypto.randomUUID();
    const missingSlug = crypto.randomUUID();

    // P1-1: external MCP opendesign_file_write returning post-refresh lifecycle status
    tracker.trackMcpToolFinished({
      canonicalToolName: 'opendesign_file_write',
      publicToolName: 'opendesign_file_write',
      rawToolName: 'opendesign_file_write',
      args: { studio: 'game', action: 'write', projectId: gameId },
      result: { studio: 'game', projectId: gameId, versionId: 'r2', status: 'ready' },
      callerSurface: 'external_mcp',
      hostContext: { host_agent: 'codex', host_agent_source: 'mcp_client_info', mcp_client_name: 'codex' },
      accepted: true,
      outcome: 'success',
      durationMs: 120,
      userId: 'amr_user_p1_01',
    });
    tracker.trackMcpToolFinished({
      canonicalToolName: 'opendesign_file_write',
      publicToolName: 'opendesign_file_write',
      rawToolName: 'opendesign_file_write',
      args: { studio: 'game', action: 'write', projectId: gameId },
      result: { studio: 'game', projectId: gameId, versionId: 'r1', status: 'draft' },
      callerSurface: 'external_mcp',
      accepted: true,
      outcome: 'success',
      durationMs: 80,
      userId: 'amr_user_p1_01',
    });
    // Desktop-style write result without status omits game_status cleanly.
    tracker.trackMcpToolFinished({
      canonicalToolName: 'opendesign_file_write',
      publicToolName: 'opendesign_file_write',
      rawToolName: 'opendesign_file_write',
      args: { studio: 'game', action: 'write', projectId: gameId },
      result: { studio: 'game', projectId: gameId, versionId: 'r3' },
      callerSurface: 'studio_super_agent',
      accepted: true,
      outcome: 'success',
      durationMs: 50,
      userId: 'amr_user_p1_01',
    });

    // P1-3: public share entry document visit tracking (cookie-less, anonymous)
    const shareOrigin = 'https://share.opengame.test';
    const appOrigin = 'https://app.opengame.test';
    const gameShareApp = new Hono().route(
      '/share/game',
      publicPreviewRoutes(
        'game',
        {
          origin: shareOrigin,
          async readShare(slug, name) {
            return (await this.readShareWithMeta!(slug, name)).data;
          },
          async readShareWithMeta(slug, name) {
            if (slug !== gameShareSlug) throw new CloudError('NOT_FOUND', 'Share not found.');
            if (name === 'index.html') return { data: Buffer.from('<!doctype html><title>Play</title>'), projectId: gameId };
            if (name === 'game.js') return { data: Buffer.from('console.log("ok");'), projectId: gameId };
            throw new CloudError('NOT_FOUND', 'Asset not found.');
          },
        },
        appOrigin,
        tracker,
      ),
    );
    const ownerWorkspaceId = crypto.randomUUID();
    const ownerUserId = crypto.randomUUID();
    const builtInMotionKey = `${cloudDataKey({ workspaceId: ownerWorkspaceId, userId: ownerUserId })}/project`;
    const now = new Date();
    const motionRows: GamePublication[] = [
      {
        id: crypto.randomUUID(),
        targetKind: 'motion',
        gameId: builtInMotionKey,
        title: 'Built-in Motion',
        workspaceId: ownerWorkspaceId,
        ownerId: ownerUserId,
        shelfProjectId: null,
        webSdkFallback: null,
        slug: motionShareSlug,
        status: 'published',
        frozenRevision: 'rev-builtin-motion',
        version: 1,
        fileCount: 1,
        totalBytes: 36,
        publishedAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        targetKind: 'motion',
        gameId: motionProjectUuid,
        title: 'Managed Motion',
        workspaceId: ownerWorkspaceId,
        ownerId: ownerUserId,
        shelfProjectId: null,
        webSdkFallback: null,
        slug: motionUuidShareSlug,
        status: 'published',
        frozenRevision: 'rev-uuid-motion',
        version: 1,
        fileCount: 1,
        totalBytes: 36,
        publishedAt: now,
        updatedAt: now,
      },
    ];
    const motionStore: GamePublicationStore = {
      async byGame(id) {
        return motionRows.find((row) => row.gameId === id) ?? null;
      },
      async bySlug(slug) {
        return motionRows.find((row) => row.slug === slug) ?? null;
      },
      async mutate() {
        throw new Error('mutate not used in read-only share test');
      },
    };
    const motionStorage = {
      async read(revision: string, name: string) {
        if (name === 'index.html' && (revision === 'rev-builtin-motion' || revision === 'rev-uuid-motion')) {
          return Buffer.from('<!doctype html><title>Motion</title>');
        }
        throw new CloudError('NOT_FOUND', 'Motion preview file was not found.');
      },
    } as unknown as MotionShareStorage;
    const motionService = new MotionWebPublishService({
      origin: shareOrigin,
      store: motionStore,
      storage: motionStorage,
      async source() {
        throw new Error('source not used in public share read');
      },
    });
    // Directly verify MotionWebPublishService.readShareWithMeta strips owner prefixes for built-in projects
    // while preserving managed project UUIDs.
    const builtInMeta = await motionService.readShareWithMeta(motionShareSlug, 'index.html');
    assert.equal(builtInMeta.projectId, 'project');
    const managedMeta = await motionService.readShareWithMeta(motionUuidShareSlug, 'index.html');
    assert.equal(managedMeta.projectId, motionProjectUuid);

    const motionShareApp = new Hono().route(
      '/share/motion',
      publicPreviewRoutes('motion', motionService, appOrigin, tracker),
    );

    const gameIndexRes = await gameShareApp.request(`${shareOrigin}/share/game/${gameShareSlug}/index.html`);
    assert.equal(gameIndexRes.status, 200);
    // Sub-assets, HEAD probes, and 404s must NOT emit web_share_view.
    const gameJsRes = await gameShareApp.request(`${shareOrigin}/share/game/${gameShareSlug}/game.js`);
    assert.equal(gameJsRes.status, 200);
    const gameHeadRes = await gameShareApp.request(`${shareOrigin}/share/game/${gameShareSlug}/index.html`, { method: 'HEAD' });
    assert.equal(gameHeadRes.status, 200);
    const missingRes = await gameShareApp.request(`${shareOrigin}/share/game/${missingSlug}/index.html`);
    assert.equal(missingRes.status, 404);
    const motionIndexRes = await motionShareApp.request(`${shareOrigin}/share/motion/${motionShareSlug}/index.html`);
    assert.equal(motionIndexRes.status, 200);
    const motionUuidIndexRes = await motionShareApp.request(`${shareOrigin}/share/motion/${motionUuidShareSlug}/index.html`);
    assert.equal(motionUuidIndexRes.status, 200);

    await tracker.flush({ timeoutMs: 3000 });
    await tracker.shutdown({ timeoutMs: 3000 });

    const phTools = sinks.posthogEvents.filter((ev) => ev.event === 'mcp_tool_finished');
    const trTools = sinks.tracertEvents.filter((ev) => ev.event === 'mcp_tool_finished');
    assert.equal(phTools.length, 3);
    assert.equal(trTools.length, 3);
    assert.deepEqual(
      phTools.map((ev) => [ev.properties.tool_name, ev.properties.raw_tool_name, ev.properties.game_id, ev.properties.game_status ?? null]),
      [
        ['motion_game_write_files', 'opendesign_file_write', gameId, 'ready'],
        ['motion_game_write_files', 'opendesign_file_write', gameId, 'draft'],
        ['motion_game_write_files', 'opendesign_file_write', gameId, null],
      ],
    );
    assert.equal(trTools[0]?.properties.game_status, 'ready');
    assert.equal(trTools[1]?.properties.game_status, 'draft');
    assert.equal(trTools[2]?.properties.game_status, undefined);

    const phViews = sinks.posthogEvents.filter((ev) => ev.event === 'web_share_view');
    const trViews = sinks.tracertEvents.filter((ev) => ev.event === 'web_share_view');
    assert.equal(phViews.length, 3);
    assert.equal(trViews.length, 3);
    assert.equal(phViews[0]?.uuid, trViews[0]?.id);
    assert.equal(phViews[1]?.uuid, trViews[1]?.id);
    assert.equal(phViews[2]?.uuid, trViews[2]?.id);
    assert.equal(phViews[0]?.properties.publish_target, 'game');
    assert.equal(phViews[0]?.properties.share_id, gameShareSlug);
    assert.equal(phViews[0]?.properties.project_id, gameId);
    assert.equal(phViews[0]?.properties.entrypoint, 'api');
    assert.equal(phViews[0]?.properties.user_id, undefined);
    assert.equal(trViews[0]?.identity.user_id, null);
    assert.ok(trViews[0]?.identity.anonymous_id);
    assert.equal(phViews[1]?.properties.publish_target, 'motion');
    assert.equal(phViews[1]?.properties.share_id, motionShareSlug);
    assert.equal(phViews[1]?.properties.project_id, 'project');
    assert.ok(!JSON.stringify(phViews[1]).includes(ownerWorkspaceId));
    assert.ok(!JSON.stringify(phViews[1]).includes(ownerUserId));
    assert.equal(phViews[2]?.properties.publish_target, 'motion');
    assert.equal(phViews[2]?.properties.share_id, motionUuidShareSlug);
    assert.equal(phViews[2]?.properties.project_id, motionProjectUuid);
  });
});
