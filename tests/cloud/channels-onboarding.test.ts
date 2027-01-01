import assert from 'node:assert/strict';
import { test } from 'node:test';
import { format } from 'node:url';
import { Hono } from 'hono';
import {
  buildDiscordBotInviteUrl,
  buildSlackPrefilledAppUrl,
  normalizeChannelConfig,
  type ChannelPairingRecord,
  type ChannelSessionRecord,
} from '../../shared/channels.ts';
import { classifyChannelError } from '../../shared/channel-error-catalog/classifier.ts';
import type { AuthEnv } from '../../src/auth/middleware.ts';
import {
  computeDiscordGatewayIntents,
  DISCORD_BASE_INTENTS,
  DISCORD_MESSAGE_CONTENT_INTENT,
  discordAdapter,
} from '../../src/channels/adapters/discord.ts';
import {
  createRedisFeishuRegistrationStore,
  FEISHU_REGISTRATION_ENDPOINTS,
} from '../../src/channels/feishu-registration.ts';
import { CREDENTIAL_ERROR } from '../../src/channels/types.ts';
import { ChannelCredentialCipher } from '../../src/channels/crypto.ts';
import { createChannelGatewayManager } from '../../src/channels/gateway-manager.ts';
import { metricsRegistry } from '../../src/observability/metrics.ts';
import { createChannelRouter } from '../../src/channels/router.ts';
import { createChannelRoutes } from '../../src/channels/routes.ts';
import { createChannelService } from '../../src/channels/service.ts';
import { createLocalChannelCoordinator, type ChannelRedisLike } from '../../src/channels/stores/redis-coord.ts';
import type {
  ChannelStorePort,
  ChannelSuperAgentRunner,
  DecryptedChannel,
} from '../../src/channels/types.ts';

function makeMemoryStore(initial: DecryptedChannel[] = []): ChannelStorePort & {
  channels: Map<string, DecryptedChannel>;
  pairings: Map<string, ChannelPairingRecord>;
} {
  const channels = new Map<string, DecryptedChannel>(initial.map((c) => [c.id, c]));
  const sessions = new Map<string, ChannelSessionRecord>();
  const pairings = new Map<string, ChannelPairingRecord>();
  let pairingSeq = 0;

  return {
    channels,
    pairings,
    listByOwner: async (owner) =>
      [...channels.values()].filter((c) => c.workspaceId === owner.workspaceId && c.ownerId === owner.ownerId),
    getByOwner: async (owner, id) => {
      const c = channels.get(id);
      return c && c.workspaceId === owner.workspaceId && c.ownerId === owner.ownerId ? c : null;
    },
    getByIdPublic: async (id) => channels.get(id) ?? null,
    listEnabledPersistent: async () => [...channels.values()].filter((c) => c.enabled),
    create: async (input) => {
      const now = new Date().toISOString();
      const created: DecryptedChannel = {
        ...input,
        credentialsKeyVersion: 1,
        credentialsEncrypted: 'enc',
        status: 'disconnected',
        lastError: null,
        lastConnectedAt: null,
        lastEventAt: null,
        createdAt: now,
        updatedAt: now,
      };
      channels.set(created.id, created);
      return created;
    },
    update: async (owner, id, patch) => {
      const prev = channels.get(id);
      if (!prev || prev.workspaceId !== owner.workspaceId || prev.ownerId !== owner.ownerId) return null;
      const next: DecryptedChannel = {
        ...prev,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.transport !== undefined ? { transport: patch.transport } : {}),
        ...(patch.config !== undefined ? { config: patch.config } : {}),
        ...(patch.credentials !== undefined ? { credentials: patch.credentials } : {}),
        ...(patch.botIdentity !== undefined ? { botIdentity: patch.botIdentity } : {}),
        updatedAt: new Date().toISOString(),
      };
      channels.set(id, next);
      return next;
    },
    updateRuntimeState: async (id, patch) => {
      const prev = channels.get(id);
      if (!prev) return;
      channels.set(id, {
        ...prev,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
        ...(patch.lastConnectedAt !== undefined ? { lastConnectedAt: patch.lastConnectedAt } : {}),
        ...(patch.lastEventAt !== undefined ? { lastEventAt: patch.lastEventAt } : {}),
        ...(patch.botIdentity !== undefined ? { botIdentity: patch.botIdentity } : {}),
      });
    },
    delete: async (owner, id) => {
      const prev = channels.get(id);
      if (!prev || prev.workspaceId !== owner.workspaceId || prev.ownerId !== owner.ownerId) return false;
      return channels.delete(id);
    },
    getSession: async (channelId, threadKey) => sessions.get(`${channelId}:${threadKey}`) ?? null,
    upsertSession: async (input) => {
      const now = new Date().toISOString();
      const rec: ChannelSessionRecord = {
        channelId: input.channelId,
        externalThreadKey: input.externalThreadKey,
        externalChatId: input.externalChatId,
        externalSenderId: input.externalSenderId,
        externalSenderName: input.externalSenderName ?? null,
        superAgentChatId: input.superAgentChatId,
        contextMeta: input.contextMeta ?? null,
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(`${input.channelId}:${input.externalThreadKey}`, rec);
      return rec;
    },
    deleteSession: async (channelId, threadKey) => {
      sessions.delete(`${channelId}:${threadKey}`);
    },
    listSessions: async (channelId) => [...sessions.values()].filter((s) => s.channelId === channelId),
    listPairings: async (channelId) =>
      [...pairings.values()].filter((p) => p.channelId === channelId).reverse(),
    findPendingPairingBySender: async (channelId, senderId) =>
      [...pairings.values()].find(
        (p) => p.channelId === channelId && p.externalSenderId === senderId && p.status === 'pending',
      ) ?? null,
    findPairingByCode: async (channelId, code) =>
      [...pairings.values()].find(
        (p) => p.channelId === channelId && p.code === code.trim().toUpperCase(),
      ) ?? null,
    findPairingById: async (channelId, pairingId) => {
      const p = pairings.get(pairingId);
      return p && p.channelId === channelId ? p : null;
    },
    createPairing: async (input) => {
      pairingSeq += 1;
      const now = new Date().toISOString();
      const rec: ChannelPairingRecord = {
        id: `00000000-0000-4000-8000-${String(pairingSeq).padStart(12, '0')}`,
        channelId: input.channelId,
        kind: input.kind,
        code: input.code.trim().toUpperCase(),
        externalSenderId: input.externalSenderId ?? null,
        externalSenderName: input.externalSenderName ?? null,
        role: input.role ?? 'collaborator',
        status: 'pending',
        expiresAt: input.expiresAt,
        createdAt: now,
        updatedAt: now,
      };
      pairings.set(rec.id, rec);
      return rec;
    },
    updatePairingStatus: async (channelId, pairingId, status) => {
      const prev = pairings.get(pairingId);
      if (!prev || prev.channelId !== channelId) return null;
      const next: ChannelPairingRecord = { ...prev, status, updatedAt: new Date().toISOString() };
      pairings.set(pairingId, next);
      return next;
    },
    claimPairing: async (channelId, pairingId) => {
      const prev = pairings.get(pairingId);
      if (!prev || prev.channelId !== channelId || prev.status !== 'pending') return null;
      if (Date.parse(prev.expiresAt) <= Date.now()) return null;
      const next: ChannelPairingRecord = { ...prev, status: 'used', updatedAt: new Date().toISOString() };
      pairings.set(pairingId, next);
      return next;
    },
    recordMessage: async (input) => ({
      id: 'msg-1',
      channelId: input.channelId,
      externalEventId: input.externalEventId ?? null,
      direction: input.direction,
      externalChatId: input.externalChatId,
      externalSenderId: input.externalSenderId ?? null,
      superAgentChatId: input.superAgentChatId ?? null,
      summary: input.summary,
      status: input.status,
      error: input.error ?? null,
      createdAt: new Date().toISOString(),
    }),
    listMessages: async () => [],
  };
}

function registrationCipher() {
  return new ChannelCredentialCipher({
    AUTH_MODE: 'oidc', ALLOW_INSECURE_DEV_AUTH: false, NODE_ENV: 'test',
    CHANNEL_CREDENTIAL_ENCRYPTION_KEY: 'v1:0123456789abcdef0123456789abcdef',
  });
}

function makeFakeRedis(): ChannelRedisLike {
  const map = new Map<string, { value: string; expiresAt: number }>();
  return {
    set: async (key, value, expiryMode, time, setMode?: 'NX') => {
      const now = Date.now();
      const existing = map.get(key);
      if (existing && existing.expiresAt <= now) map.delete(key);
      if (setMode === 'NX' && map.has(key)) return null;
      const ttlMs = expiryMode === 'EX' ? time * 1000 : time;
      map.set(key, { value, expiresAt: now + ttlMs });
      return 'OK';
    },
    get: async (key) => {
      const entry = map.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        map.delete(key);
        return null;
      }
      return entry.value;
    },
    del: async (key) => (map.delete(key) ? 1 : 0),
    eval: async (_script, _numkeys, key, token) => {
      const entry = map.get(String(key));
      if (entry && entry.value === String(token)) {
        map.delete(String(key));
        return 1;
      }
      return 0;
    },
  };
}

function makeStubRunner(onRun?: (text: string) => void): ChannelSuperAgentRunner {
  return {
    runTurn: async (_owner, input) => {
      onRun?.(input.text);
      return { chatId: 'sa-1', state: 'idle', assistantText: `Ran: ${input.text}`, artifacts: [], approvals: [] };
    },
    stopTurn: async () => {},
    answerApproval: async (_o, chatId) => ({ chatId, state: 'idle', assistantText: 'ok', artifacts: [], approvals: [] }),
    getChat: async () => null,
  };
}

test('Feishu/Lark 1-click registration enforces hardcoded hosts, hides device_code & client_secret, auto-binds owner & domain, and is idempotent across replicas', async () => {
  const store = makeMemoryStore();
  const coordinator = createLocalChannelCoordinator();
  const syncEvents: Array<{ channelId: string; action: string }> = [];
  await coordinator.subscribeSync((msg) => syncEvents.push({ channelId: msg.channelId, action: msg.action }));

  const fakeRedis = makeFakeRedis();
  const regStorePodA = createRedisFeishuRegistrationStore(fakeRedis, registrationCipher());
  const regStorePodB = createRedisFeishuRegistrationStore(fakeRedis, registrationCipher());

  const outboundCalls: Array<{ url: string; body: string; redirect?: RequestRedirect }> = [];
  let pollStep = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    outboundCalls.push({ url, body, redirect: init?.redirect });

    if (url === FEISHU_REGISTRATION_ENDPOINTS.feishu || url === FEISHU_REGISTRATION_ENDPOINTS.lark) {
      const params = new URLSearchParams(body);
      const action = params.get('action');
      if (action === 'begin') {
        assert.equal(params.get('archetype'), 'PersonalAgent');
        assert.equal(params.get('auth_method'), 'client_secret');
        assert.equal(params.get('request_user_info'), 'open_id');
        assert.equal(init?.redirect, 'error');
        return Response.json({
          device_code: 'server-only-device-code-secret',
          user_code: 'ABCD-1234',
          verification_uri_complete: format({
            protocol: 'https:',
            hostname: 'open.feishu.cn',
            pathname: '/page/launcher',
            query: { user_code: 'ABCD-1234' },
          }),
          expires_in: 600,
          interval: 5,
        });
      }
      if (action === 'poll') {
        assert.equal(params.get('device_code'), 'server-only-device-code-secret');
        assert.equal(init?.redirect, 'error');
        pollStep += 1;
        if (pollStep === 1) {
          return Response.json({ error: 'authorization_pending', code: 20094 }, { status: 400 });
        }
        if (pollStep === 2) {
          return Response.json({ error: 'slow_down', code: 20095 }, { status: 400 });
        }
        return Response.json({
          client_id: 'cli_quick_reg_001',
          client_secret: 'super-secret-never-sent-to-browser-9999',
          user_info: {
            open_id: 'ou_auto_owner_42',
            tenant_brand: 'lark',
          },
        });
      }
    }
    if (url.includes('/open-apis/auth/v3/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'tok-1', expire: 7200 });
    }
    if (url.includes('/open-apis/bot/v3/info')) {
      return Response.json({ code: 0, bot: { open_id: 'ou_bot_1', app_name: 'Odi Personal Bot' } });
    }
    return Response.json({ error: 'unexpected url' }, { status: 404 });
  };

  const router = createChannelRouter({
    store,
    coordinator,
    runner: makeStubRunner(),
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
  });

  const servicePodA = createChannelService({
    store,
    coordinator,
    router,
    feishuRegistrationStore: regStorePodA,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
    cloudMode: true,
  });
  const servicePodB = createChannelService({
    store,
    coordinator,
    router,
    feishuRegistrationStore: regStorePodB,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
    cloudMode: true,
  });

  const ownerA = { workspaceId: 'ws-a', ownerId: 'user-a' };
  const ownerB = { workspaceId: 'ws-b', ownerId: 'user-b' };

  // 1. Begin on Pod A -> never leaks device_code
  const begun = await servicePodA.beginFeishuRegistration(ownerA, { domain: 'feishu' });
  assert.ok(begun.registrationId);
  assert.equal(begun.domain, 'feishu');
  assert.equal(
    begun.verificationUrl,
    format({
      protocol: 'https:',
      hostname: 'open.feishu.cn',
      pathname: '/page/launcher',
      query: { user_code: 'ABCD-1234' },
    }),
  );
  assert.equal(begun.userCode, 'ABCD-1234');
  assert.equal(JSON.stringify(begun).includes('server-only-device-code-secret'), false);

  // 2. Cross-owner poll is rejected with 404
  await assert.rejects(
    () => servicePodB.pollFeishuRegistration(ownerB, begun.registrationId),
    (err: unknown) => (err as { status?: number }).status === 404,
  );

  // 3. Poll on Pod B -> authorization_pending (HTTP 400 from Feishu) maps to status='pending'
  const poll1 = await servicePodB.pollFeishuRegistration(ownerA, begun.registrationId);
  assert.equal(poll1.status, 'pending');
  assert.equal(poll1.intervalSeconds, 5);

  // 4. slow_down bumps intervalSeconds to 10
  const poll2 = await servicePodB.pollFeishuRegistration(ownerA, begun.registrationId);
  assert.equal(poll2.status, 'pending');
  assert.equal(poll2.intervalSeconds, 10);

  // 5. Poll completes -> atomically saves encrypted channel, switches domain from tenant_brand='lark',
  //    auto-adds open_id to allowedSenders (skipping /claim), triggers reload, and NEVER leaks client_secret!
  const poll3 = await servicePodB.pollFeishuRegistration(ownerA, begun.registrationId);
  assert.equal(poll3.status, 'completed');
  assert.equal(poll3.autoBoundOwner, true);
  assert.ok(poll3.channel);
  assert.equal(poll3.channel.platform, 'feishu');
  assert.equal(poll3.channel.name, 'Odi Personal Bot');
  assert.equal(poll3.channel.config.domain, 'lark');
  assert.deepEqual(poll3.channel.config.allowedSenders, ['ou_auto_owner_42']);
  assert.equal(poll3.channel.ownerClaimCode, undefined);
  assert.equal(JSON.stringify(poll3).includes('super-secret-never-sent-to-browser-9999'), false);
  assert.deepEqual(syncEvents, [{ channelId: poll3.channel.id, action: 'reload' }]);

  const stored = store.channels.get(poll3.channel.id)!;
  assert.equal(stored.credentials.appId, 'cli_quick_reg_001');
  assert.equal(stored.credentials.appSecret, 'super-secret-never-sent-to-browser-9999');

  // 6. Retrying poll after completion is idempotent and never creates a duplicate channel
  const pollRetry = await servicePodA.pollFeishuRegistration(ownerA, begun.registrationId);
  assert.equal(pollRetry.status, 'completed');
  assert.equal(pollRetry.channel?.id, poll3.channel.id);
  assert.equal(store.channels.size, 1);

  // 7. Route layer enforces auth + UUID validation and never trusts client-supplied device_code
  let activeRole: 'owner' | 'viewer' = 'owner';
  const app = new Hono<AuthEnv>();
  app.route('/channels', createChannelRoutes({
    service: servicePodA,
    auth: async (c, next) => {
      c.set('auth', {
        userId: ownerA.ownerId,
        workspaceId: ownerA.workspaceId,
        role: activeRole,
        scopes: ['projects:read', 'projects:write'],
        authType: 'session',
      } as never);
      await next();
    },
  }));

  const routeBegin = await app.request('/channels/feishu/registration/begin', {
    method: 'POST',
    body: JSON.stringify({ domain: 'lark' }),
  });
  assert.equal(routeBegin.status, 201);
  const routeBeginBody = await routeBegin.json() as { registrationId: string; domain: string };
  assert.equal(routeBeginBody.domain, 'lark');
  assert.ok(outboundCalls.some((c) => c.url === FEISHU_REGISTRATION_ENDPOINTS.lark));

  const badUuidPoll = await app.request('/channels/feishu/registration/not-a-uuid/poll', {
    method: 'POST',
    body: JSON.stringify({ device_code: 'attacker-injected' }),
  });
  assert.equal(badUuidPoll.status, 400);

  activeRole = 'viewer';
  const viewerBegin = await app.request('/channels/feishu/registration/begin', {
    method: 'POST',
    body: JSON.stringify({ domain: 'feishu' }),
  });
  assert.equal(viewerBegin.status, 403);
});

test('Feishu registration handles expired_token, access_denied, untrusted verification host, and encryption fail-closed', async () => {
  const store = makeMemoryStore();
  const coordinator = createLocalChannelCoordinator();
  let mode: 'untrusted_url' | 'expired' | 'denied' = 'untrusted_url';
  let upstreamCalled = 0;

  const mockFetch: typeof fetch = async (_input, init) => {
    upstreamCalled += 1;
    const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    if (params.get('action') === 'begin') {
      return Response.json({
        device_code: 'dc-edge-1',
        verification_uri_complete: mode === 'untrusted_url'
          ? 'https://evil.example.test/phish'
          : format({
              protocol: 'https:',
              hostname: 'open.larksuite.com',
              pathname: '/page/launcher',
              query: { user_code: 'EDGE-1' },
            }),
        expires_in: 600,
        interval: 5,
      });
    }
    if (mode === 'expired') {
      return Response.json({ error: 'expired_token' }, { status: 400 });
    }
    return Response.json({ error: 'access_denied', error_description: 'User cancelled' }, { status: 400 });
  };

  const router = createChannelRouter({
    store,
    coordinator,
    runner: makeStubRunner(),
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
  });

  // Fail-closed encryption guard must prevent calling Feishu upstream
  const unreadyService = createChannelService({
    store,
    coordinator,
    router,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
    assertEncryptionReady: () => {
      throw new Error('CHANNEL_ENCRYPTION_UNAVAILABLE');
    },
  });
  await assert.rejects(() => unreadyService.beginFeishuRegistration({ workspaceId: 'ws', ownerId: 'u' }, {}), /ENCRYPTION/);
  assert.equal(upstreamCalled, 0);

  const service = createChannelService({
    store,
    coordinator,
    router,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: mockFetch,
  });
  const owner = { workspaceId: 'ws', ownerId: 'u' };

  // Untrusted verification URL rejected
  await assert.rejects(() => service.beginFeishuRegistration(owner, { domain: 'lark' }));

  // expired_token -> returns status='expired' and cleans up session
  mode = 'expired';
  const expSession = await service.beginFeishuRegistration(owner, { domain: 'lark' });
  const expPoll = await service.pollFeishuRegistration(owner, expSession.registrationId);
  assert.equal(expPoll.status, 'expired');
  await assert.rejects(() => service.pollFeishuRegistration(owner, expSession.registrationId));

  // access_denied -> returns status='denied' and cleans up session
  mode = 'denied';
  const deniedSession = await service.beginFeishuRegistration(owner, { domain: 'lark' });
  const deniedPoll = await service.pollFeishuRegistration(owner, deniedSession.registrationId);
  assert.equal(deniedPoll.status, 'denied');
  assert.equal(deniedPoll.error, 'User cancelled');
});

test('Discord gateway requests 4609 intents by default, adds MESSAGE_CONTENT only when groupRequireMention=false, and stops reconnecting on fatal 4014', async () => {
  assert.equal(DISCORD_BASE_INTENTS, 4609);
  assert.equal(computeDiscordGatewayIntents({ groupRequireMention: true }), 4609);
  assert.equal(computeDiscordGatewayIntents(undefined), 4609);
  assert.equal(computeDiscordGatewayIntents({ groupRequireMention: false }), 4609 | DISCORD_MESSAGE_CONTENT_INTENT);

  assert.equal(
    buildDiscordBotInviteUrl('123456789012345678'),
    'https://discord.com/oauth2/authorize?client_id=123456789012345678&scope=bot&permissions=117824',
  );
  assert.equal(buildDiscordBotInviteUrl('not-a-snowflake'), null);
  assert.equal(buildDiscordBotInviteUrl(''), null);

  const OriginalWebSocket = globalThis.WebSocket;
  const createdSockets: FakeDiscordSocket[] = [];
  const sentFrames: Array<Record<string, unknown>> = [];

  class FakeDiscordSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor(_url: string) {
      super();
      createdSockets.push(this);
      queueMicrotask(() => {
        this.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }),
        }));
      });
    }
    send(raw: string) {
      sentFrames.push(JSON.parse(raw) as Record<string, unknown>);
    }
    close() {}
    emitClose(code: number, reason: string) {
      const evt = new Event('close');
      Object.defineProperty(evt, 'code', { value: code });
      Object.defineProperty(evt, 'reason', { value: reason });
      this.dispatchEvent(evt);
    }
  }

  globalThis.WebSocket = FakeDiscordSocket as unknown as typeof WebSocket;
  try {
    let gatewayFetches = 0;
    const mockFetch: typeof fetch = async () => {
      gatewayFetches += 1;
      return Response.json({ url: 'wss://gateway.discord.example.test' });
    };

    const makeDiscordChannel = (groupRequireMention: boolean): DecryptedChannel => ({
      id: 'ch-disc-1',
      workspaceId: 'ws-1',
      ownerId: 'u-1',
      platform: 'discord',
      name: 'Discord Bot',
      enabled: true,
      transport: 'discord_gateway',
      config: normalizeChannelConfig('discord', { groupRequireMention }),
      credentialsKeyVersion: 1,
      credentialsEncrypted: 'enc',
      credentials: { botToken: 'discord-tok-test' },
      webhookSecretHash: null,
      botIdentity: null,
      status: 'disconnected',
      lastError: null,
      lastConnectedAt: null,
      lastEventAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 1. Default groupRequireMention=true sends intents=4609
    const t1 = await discordAdapter.startTransport!(
      makeDiscordChannel(true),
      { onInbound: async () => {}, onStatus: async () => {} },
      { fetchImpl: mockFetch },
    );
    await new Promise((r) => setTimeout(r, 15));
    const identify1 = sentFrames.find((f) => f.op === 2)?.d as { intents?: number } | undefined;
    assert.equal(identify1?.intents, 4609);
    await t1.stop();

    // 2. groupRequireMention=false sends intents=4609 | (1<<15), and fatal 4014 close reports error + stops reconnect
    sentFrames.length = 0;
    createdSockets.length = 0;
    gatewayFetches = 0;
    const statuses: Array<{ status: string; error?: string | null }> = [];
    const t2 = await discordAdapter.startTransport!(
      makeDiscordChannel(false),
      {
        onInbound: async () => {},
        onStatus: async (status, error) => {
          statuses.push({ status, error });
        },
      },
      { fetchImpl: mockFetch },
    );
    await new Promise((r) => setTimeout(r, 15));
    const identify2 = sentFrames.find((f) => f.op === 2)?.d as { intents?: number } | undefined;
    assert.equal(identify2?.intents, 4609 | DISCORD_MESSAGE_CONTENT_INTENT);

    createdSockets[0]!.emitClose(4014, 'Disallowed intent(s).');
    // A trailing error event after fatal 4014 close must NOT overwrite the 4014 error status.
    createdSockets[0]!.dispatchEvent(new Event('error'));
    await new Promise((r) => setTimeout(r, 30));

    const lastStatus = statuses[statuses.length - 1];
    assert.equal(lastStatus?.status, 'error');
    assert.match(lastStatus?.error ?? '', /4014/);
    assert.equal(
      classifyChannelError({ platform: 'discord', rawMessage: lastStatus?.error }).code,
      'DISCORD_INTENTS_REQUIRED',
    );
    assert.equal(gatewayFetches, 1, 'Fatal 4014 must stop blind reconnect loops');
    await t2.stop();
  } finally {
    globalThis.WebSocket = OriginalWebSocket;
  }
});

test('Slack prefilled manifest URL, auto-generated 24h owner claim code, non-slash DM pairing, and bare /claim handling work end-to-end', async () => {
  const prefilled = buildSlackPrefilledAppUrl();
  const parsedUrl = new URL(prefilled);
  assert.equal(parsedUrl.origin, 'https://api.slack.com');
  assert.equal(parsedUrl.pathname, '/apps');
  assert.equal(parsedUrl.searchParams.get('new_app'), '1');
  const manifest = JSON.parse(parsedUrl.searchParams.get('manifest_json') ?? '{}') as {
    features: { app_home: { messages_tab_enabled: boolean; messages_tab_read_only_enabled: boolean } };
    oauth_config: { scopes: { bot: string[] } };
    settings: { socket_mode_enabled: boolean; interactivity: { is_enabled: boolean }; event_subscriptions: { bot_events: string[] } };
  };
  assert.equal(manifest.settings.socket_mode_enabled, true);
  assert.equal(manifest.settings.interactivity.is_enabled, true);
  assert.deepEqual(manifest.settings.event_subscriptions.bot_events, ['app_mention', 'message.im']);
  assert.equal(manifest.features.app_home.messages_tab_enabled, true);
  assert.equal(manifest.features.app_home.messages_tab_read_only_enabled, false);
  assert.ok(manifest.oauth_config.scopes.bot.includes('im:history'));

  const store = makeMemoryStore();
  const coordinator = createLocalChannelCoordinator();
  const odiTurns: string[] = [];
  const directTurns: string[] = [];
  const fakeSlackFetch: typeof fetch = async () =>
    Response.json({ ok: true, id: 'discord-fixture', ts: '1700000000.000100' });

  const router = createChannelRouter({
    store,
    coordinator,
    runner: makeStubRunner((text) => directTurns.push(text)),
    personalAgent: {
      handleChannelTurn: async (_owner, input) => {
        odiTurns.push(input.text);
        return { text: `Odi heard: ${input.text}`, links: [], actions: [] };
      },
    },
    publicOrigin: 'https://studio.example.test',
    fetchImpl: fakeSlackFetch,
  });

  const service = createChannelService({
    store,
    coordinator,
    router,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: fakeSlackFetch,
  });

  const owner = { workspaceId: 'ws-slack', ownerId: 'owner-slack' };

  // 1. Manually creating a Slack channel with accessPolicy='pairing' and empty allowedSenders auto-generates a 24h owner claim code
  const created = await service.create(owner, {
    platform: 'slack',
    name: 'My Slack Bot',
    credentials: { botToken: 'xoxb-test', appToken: 'xapp-test' },
    config: { accessPolicy: 'pairing', allowedSenders: [] },
  });
  assert.ok(created.ownerClaimCode);
  assert.match(created.ownerClaimCode, /^[A-Z0-9]{8}$/);
  assert.equal(created.channel.ownerClaimCode?.code, created.ownerClaimCode);

  const listedBefore = await service.list(owner);
  assert.equal(listedBefore.channels[0]?.ownerClaimCode?.code, created.ownerClaimCode);

  const slackChannel = () => store.channels.get(created.channel.id)!;
  const fakeAdapter = {
    platform: 'slack' as const,
    testConnection: async () => ({ ok: true }),
    sendMessage: async () => ({ messageId: 'ts-1' }),
  };

  // 2. Unpaired DM sender sending a normal 8-letter English word ("anything") is NOT treated as an invalid code;
  //    instead it triggers normal pairing_required and issues an inbound pairing_request code.
  const strangerWord = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-stranger-word',
      chatId: 'D_STRANGER',
      threadKey: 'D_STRANGER',
      senderId: 'U_STRANGER',
      chatType: 'dm',
      isMentioned: true,
      text: 'anything',
    },
    { adapter: fakeAdapter },
  );
  assert.equal(strangerWord.handled, false);
  assert.equal(strangerWord.ignoredReason, 'pairing_required');

  // 3. Security invariant: stranger CANNOT self-claim their own inbound pairing_request code!
  const strangerPending = await store.findPendingPairingBySender(created.channel.id, 'U_STRANGER');
  assert.ok(strangerPending);
  const selfClaimAttempt = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-stranger-self-claim',
      chatId: 'D_STRANGER',
      threadKey: 'D_STRANGER',
      senderId: 'U_STRANGER',
      chatType: 'dm',
      isMentioned: true,
      text: strangerPending.code,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(selfClaimAttempt.handled, false);
  assert.equal(selfClaimAttempt.ignoredReason, 'pairing_invalid');
  assert.equal(slackChannel().config.allowedSenders.includes('U_STRANGER'), false);

  // 4. Bare `/claim` from unpaired user in pairing mode issues pairing code cleanly (NEVER replies "Usage: /join <INVITE_CODE>")
  const bareClaimUnpaired = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-bare-claim-unpaired',
      chatId: 'D_OWNER',
      threadKey: 'D_OWNER',
      senderId: 'U_OWNER',
      chatType: 'dm',
      isMentioned: true,
      text: '/claim',
    },
    { adapter: fakeAdapter },
  );
  assert.equal(bareClaimUnpaired.ignoredReason, 'pairing_required');
  assert.equal(bareClaimUnpaired.replies[0]?.text.includes('/join'), false);

  // 5. Unpaired sender in GROUP chat cannot redeem an OWNER claim code via bare 8-char code (owner claim stays DM-only)
  const groupBareAttempt = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-group-bare',
      chatId: 'C_GROUP',
      threadKey: 'C_GROUP',
      senderId: 'U_OWNER',
      chatType: 'group',
      isMentioned: true,
      text: created.ownerClaimCode,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(groupBareAttempt.handled, false);
  assert.equal(groupBareAttempt.ignoredReason, 'pairing_required');

  // 6. Owner pastes the bare 8-char code in DM (lowercase, no slash — Slack-safe!) -> auto-binds as owner!
  const ownerClaimRes = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-owner-bare-claim',
      chatId: 'D_OWNER',
      threadKey: 'D_OWNER',
      senderId: 'U_OWNER',
      chatType: 'dm',
      isMentioned: true,
      text: created.ownerClaimCode.toLowerCase(),
    },
    { adapter: fakeAdapter },
  );
  assert.equal(ownerClaimRes.handled, true);
  assert.deepEqual(slackChannel().config.allowedSenders, ['U_OWNER']);
  assert.deepEqual(slackChannel().config.collaboratorSenders ?? [], []);

  // Once bound, ownerClaimCode disappears from list()
  const listedAfter = await service.list(owner);
  assert.equal(listedAfter.channels[0]?.ownerClaimCode, undefined);

  // 7. Paired owner sending bare `/claim` gets friendly already-bound reply (NOT `/join` usage)
  const bareClaimPaired = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-bare-claim-paired',
      chatId: 'D_OWNER',
      threadKey: 'D_OWNER',
      senderId: 'U_OWNER',
      chatType: 'dm',
      isMentioned: true,
      text: '/claim',
    },
    { adapter: fakeAdapter },
  );
  assert.equal(bareClaimPaired.handled, true);
  assert.match(bareClaimPaired.replies[0]?.text ?? '', /already paired/i);

  // 8. Paired owner sending "claim something", "join team", or 8-char "DESIGNER" routes normally to Odi!
  for (const [idx, msg] of ['claim my coffee', 'join design review', 'DESIGNER'].entries()) {
    const res = await router.handleInbound(
      slackChannel(),
      {
        channelId: created.channel.id,
        platform: 'slack',
        eventId: `ev-paired-chat-${idx}`,
        chatId: 'D_OWNER',
        threadKey: 'D_OWNER',
        senderId: 'U_OWNER',
        chatType: 'dm',
        isMentioned: true,
        text: msg,
      },
      { adapter: fakeAdapter },
    );
    assert.equal(res.handled, true);
  }
  assert.deepEqual(odiTurns, ['claim my coffee', 'join design review', 'DESIGNER']);

  // 9. Unpaired collaborator can redeem invite code with non-slash `join <code>` and `claim <code>` in DM
  const invite1 = await service.createCollaboratorInvite(owner, created.channel.id, 'Teammate 1');
  const collabJoin1 = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-collab-nonslash-join',
      chatId: 'D_COLLAB_1',
      threadKey: 'D_COLLAB_1',
      senderId: 'U_COLLAB_1',
      chatType: 'dm',
      isMentioned: true,
      text: `join ${invite1.pairing.code.toLowerCase()}`,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(collabJoin1.handled, true);
  assert.equal(slackChannel().config.allowedSenders.includes('U_COLLAB_1'), true);
  assert.equal((slackChannel().config.collaboratorSenders ?? []).includes('U_COLLAB_1'), true);

  const invite2 = await service.createCollaboratorInvite(owner, created.channel.id, 'Teammate 2');
  const collabClaim2 = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-collab-nonslash-claim',
      chatId: 'D_COLLAB_2',
      threadKey: 'D_COLLAB_2',
      senderId: 'U_COLLAB_2',
      chatType: 'dm',
      isMentioned: true,
      text: `claim ${invite2.pairing.code}`,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(collabClaim2.handled, true);
  assert.equal(slackChannel().config.allowedSenders.includes('U_COLLAB_2'), true);
  assert.equal((slackChannel().config.collaboratorSenders ?? []).includes('U_COLLAB_2'), true);

  // 10. Unpaired collaborator in GROUP chat can redeem an invite via `@Bot <8-char code>` (and `@Bot join <code>`),
  //     while unmentioned group messages remain ignored when groupRequireMention is true.
  const inviteGroupBare = await service.createCollaboratorInvite(owner, created.channel.id, 'Group Teammate 1');
  const groupUnmentioned = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-collab-group-unmentioned',
      chatId: 'C_GROUP',
      threadKey: 'C_GROUP',
      senderId: 'U_COLLAB_G1',
      chatType: 'group',
      isMentioned: false,
      text: inviteGroupBare.pairing.code,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(groupUnmentioned.handled, false);
  assert.equal(groupUnmentioned.ignoredReason, 'mention_required');
  assert.equal(slackChannel().config.allowedSenders.includes('U_COLLAB_G1'), false);

  const groupMentionedBare = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-collab-group-bare',
      chatId: 'C_GROUP',
      threadKey: 'C_GROUP',
      senderId: 'U_COLLAB_G1',
      chatType: 'group',
      isMentioned: true,
      text: inviteGroupBare.pairing.code.toLowerCase(),
    },
    { adapter: fakeAdapter },
  );
  assert.equal(groupMentionedBare.handled, true);
  assert.equal(slackChannel().config.allowedSenders.includes('U_COLLAB_G1'), true);
  assert.equal((slackChannel().config.collaboratorSenders ?? []).includes('U_COLLAB_G1'), true);
  assert.equal((await store.findPairingById(created.channel.id, inviteGroupBare.pairing.id))?.status, 'used');

  const inviteGroupJoin = await service.createCollaboratorInvite(owner, created.channel.id, 'Group Teammate 2');
  const groupMentionedJoin = await router.handleInbound(
    slackChannel(),
    {
      channelId: created.channel.id,
      platform: 'slack',
      eventId: 'ev-collab-group-join',
      chatId: 'C_GROUP',
      threadKey: 'C_GROUP',
      senderId: 'U_COLLAB_G2',
      chatType: 'group',
      isMentioned: true,
      text: `join ${inviteGroupJoin.pairing.code}`,
    },
    { adapter: fakeAdapter },
  );
  assert.equal(groupMentionedJoin.handled, true);
  assert.equal(slackChannel().config.allowedSenders.includes('U_COLLAB_G2'), true);
  assert.equal((slackChannel().config.collaboratorSenders ?? []).includes('U_COLLAB_G2'), true);

  // Creating a channel with non-empty allowedSenders or open policy must NOT create an ownerClaimCode
  const openCh = await service.create(owner, {
    platform: 'discord',
    credentials: { botToken: 'disc-open-tok' },
    config: { accessPolicy: 'open' },
  });
  assert.equal(openCh.ownerClaimCode, undefined);
  assert.equal(openCh.channel.ownerClaimCode, undefined);
  assert.equal(directTurns.length, 0);
});

test('Service preserves ownerClaimCode on update/toggle, expires stale owner codes once an owner binds, and probes Discord botIdentity on create', async () => {
  const store = makeMemoryStore();
  const coordinator = createLocalChannelCoordinator();
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/users/@me')) {
      return Response.json({ id: '998877665544332211', username: 'odi_discord_bot', global_name: 'Odi Discord' });
    }
    return Response.json({ ok: true });
  };
  const router = createChannelRouter({
    store,
    coordinator,
    runner: makeStubRunner(),
    publicOrigin: 'https://studio.example.test',
    fetchImpl: fakeFetch,
  });
  const service = createChannelService({
    store,
    coordinator,
    router,
    publicOrigin: 'https://studio.example.test',
    fetchImpl: fakeFetch,
  });
  const owner = { workspaceId: 'ws-sec', ownerId: 'owner-sec' };

  // 1. Creating a Discord channel resolves botIdentity eagerly AND creates a 24h owner claim code.
  const created = await service.create(owner, {
    platform: 'discord',
    name: 'Discord Eager Invite',
    credentials: { botToken: 'disc-eager-tok' },
    config: { accessPolicy: 'pairing', allowedSenders: [] },
  });
  assert.equal(created.channel.botIdentity?.botId, '998877665544332211');
  assert.ok(created.ownerClaimCode);
  const originalOwnerCode = created.ownerClaimCode;

  // 2. Toggling enabled off & on via update() must preserve ownerClaimCode on returned summary.
  const disabled = await service.update(owner, created.channel.id, { enabled: false });
  assert.equal(disabled.channel.ownerClaimCode?.code, originalOwnerCode);
  const reenabled = await service.update(owner, created.channel.id, { enabled: true });
  assert.equal(reenabled.channel.ownerClaimCode?.code, originalOwnerCode);

  // 3. Even after 12 inbound stranger requests, findActiveOwnerClaimCode still finds the owner code (>10 limit).
  for (let i = 0; i < 12; i += 1) {
    await store.createPairing({
      channelId: created.channel.id,
      kind: 'pairing_request',
      code: `STRNG${String(i).padStart(3, '0')}`,
      externalSenderId: `U_STRANGER_${i}`,
      externalSenderName: `Stranger ${i}`,
      role: 'owner',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
  }
  const listedWithMany = await service.list(owner);
  assert.equal(listedWithMany.channels[0]?.ownerClaimCode?.code, originalOwnerCode);

  // 4. Owner approves an inbound pairing request in Studio -> stale unbound owner claim code MUST expire
  //    and CANNOT be redeemed by a stranger to hijack owner privileges!
  const ownerInbound = await store.createPairing({
    channelId: created.channel.id,
    kind: 'pairing_request',
    code: 'INBOWN01',
    externalSenderId: 'U_REAL_OWNER',
    externalSenderName: 'Real Owner',
    role: 'owner',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  const approved = await service.decidePairing(owner, created.channel.id, ownerInbound.id, true);
  assert.deepEqual(approved.channel.config.allowedSenders, ['U_REAL_OWNER']);
  assert.equal(approved.channel.ownerClaimCode, undefined);

  const staleRecord = await store.findPairingByCode(created.channel.id, originalOwnerCode);
  assert.equal(staleRecord?.status, 'expired');

  // Even if a stale unbound owner code somehow remained pending in DB, router rejects redemption once owner exists.
  const forcedStale = await store.createPairing({
    channelId: created.channel.id,
    kind: 'pairing_request',
    code: 'STALE999',
    externalSenderId: null,
    externalSenderName: 'Owner',
    role: 'owner',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  const hijackAttempt = await router.handleInbound(
    store.channels.get(created.channel.id)!,
    {
      channelId: created.channel.id,
      platform: 'discord',
      eventId: 'ev-hijack-owner',
      chatId: 'dm-attacker',
      threadKey: 'dm-attacker',
      senderId: 'U_ATTACKER',
      chatType: 'dm',
      isMentioned: true,
      text: forcedStale.code,
    },
    {
      adapter: {
        platform: 'discord',
        testConnection: async () => ({ ok: true }),
        sendMessage: async () => ({ messageId: 'm-1' }),
      },
    },
  );
  assert.equal(hijackAttempt.handled, false);
  assert.equal(hijackAttempt.ignoredReason, 'pairing_invalid');
  assert.equal(store.channels.get(created.channel.id)!.config.allowedSenders.includes('U_ATTACKER'), false);
  assert.equal((await store.findPairingById(created.channel.id, forcedStale.id))?.status, 'expired');

  // 5. On an unbound channel:
  //    - Group slash commands (/claim CODE, /join CODE) CANNOT redeem an owner claim code (and leave it pending)
  //    - Collaborator invite joining BEFORE the owner claims must NOT hide or expire ownerClaimCode
  //    - Collaborator slash commands (/join COLLAB) STILL work in groups
  //    - Owner redeeming via DM (`join <OWNER_CODE>`) succeeds and clears ownerClaimCode
  const unboundCh = await service.create(owner, {
    platform: 'slack',
    name: 'Slack Join Owner Test',
    credentials: { botToken: 'xoxb-1', appToken: 'xapp-1' },
    config: { accessPolicy: 'pairing', allowedSenders: [] },
  });
  assert.ok(unboundCh.ownerClaimCode);
  const slackStubAdapter = {
    platform: 'slack' as const,
    testConnection: async () => ({ ok: true }),
    sendMessage: async () => ({ messageId: 'm-2' }),
  };

  // 5a. Group /claim and /join with owner claim code must be rejected without expiring the code
  for (const [idx, cmdText] of [
    `/claim ${unboundCh.ownerClaimCode}`,
    `/join ${unboundCh.ownerClaimCode}`,
  ].entries()) {
    const groupOwnerSlash = await router.handleInbound(
      store.channels.get(unboundCh.channel.id)!,
      {
        channelId: unboundCh.channel.id,
        platform: 'slack',
        eventId: `ev-group-owner-slash-${idx}`,
        chatId: 'C_GROUP_SEC',
        threadKey: 'C_GROUP_SEC',
        senderId: `U_GROUP_STRANGER_${idx}`,
        chatType: 'group',
        isMentioned: idx === 0,
        text: cmdText,
      },
      { adapter: slackStubAdapter },
    );
    assert.equal(groupOwnerSlash.handled, false);
    assert.equal(groupOwnerSlash.ignoredReason, 'pairing_invalid');
    assert.equal(
      store.channels.get(unboundCh.channel.id)!.config.allowedSenders.includes(`U_GROUP_STRANGER_${idx}`),
      false,
    );
    assert.equal(
      (await store.findPairingByCode(unboundCh.channel.id, unboundCh.ownerClaimCode))?.status,
      'pending',
    );
  }

  // 5b. Collaborator joins via group `/join <COLLAB_CODE>` BEFORE owner claims -> ownerClaimCode stays visible & active
  const preOwnerInvite = await service.createCollaboratorInvite(owner, unboundCh.channel.id, 'Early Teammate');
  const groupCollabSlash = await router.handleInbound(
    store.channels.get(unboundCh.channel.id)!,
    {
      channelId: unboundCh.channel.id,
      platform: 'slack',
      eventId: 'ev-group-collab-slash',
      chatId: 'C_GROUP_SEC',
      threadKey: 'C_GROUP_SEC',
      senderId: 'U_EARLY_COLLAB',
      chatType: 'group',
      isMentioned: true,
      text: `/join ${preOwnerInvite.pairing.code}`,
    },
    { adapter: slackStubAdapter },
  );
  assert.equal(groupCollabSlash.handled, true);
  assert.deepEqual(store.channels.get(unboundCh.channel.id)!.config.allowedSenders, ['U_EARLY_COLLAB']);
  assert.deepEqual(store.channels.get(unboundCh.channel.id)!.config.collaboratorSenders, ['U_EARLY_COLLAB']);

  const listedBeforeOwner = await service.list(owner);
  const collabOnlyListed = listedBeforeOwner.channels.find((ch) => ch.id === unboundCh.channel.id);
  assert.equal(collabOnlyListed?.ownerClaimCode?.code, unboundCh.ownerClaimCode);
  const fetchedBeforeOwner = await service.get(owner, unboundCh.channel.id);
  assert.equal(fetchedBeforeOwner.channel.ownerClaimCode?.code, unboundCh.ownerClaimCode);

  // Updating settings on a collaborator-only channel must preserve ownerClaimCode and NOT expire it
  const updatedCollabOnly = await service.update(owner, unboundCh.channel.id, {
    name: 'Slack Join Owner Test Renamed',
    config: { groupRequireMention: false },
  });
  assert.equal(updatedCollabOnly.channel.ownerClaimCode?.code, unboundCh.ownerClaimCode);
  assert.equal(
    (await store.findPairingByCode(unboundCh.channel.id, unboundCh.ownerClaimCode))?.status,
    'pending',
  );

  // Switching open -> pairing on a collaborator-only channel regenerates an ownerClaimCode since no owner is bound
  await service.update(owner, unboundCh.channel.id, { config: { accessPolicy: 'open' } });
  assert.equal(
    (await store.findPairingByCode(unboundCh.channel.id, unboundCh.ownerClaimCode))?.status,
    'expired',
  );
  const backToPairing = await service.update(owner, unboundCh.channel.id, { config: { accessPolicy: 'pairing' } });
  assert.ok(backToPairing.channel.ownerClaimCode?.code);
  const activeOwnerCode = backToPairing.channel.ownerClaimCode.code;

  // 5c. Owner redeems `join <OWNER_CODE>` in DM -> succeeds, binds owner alongside collaborator, and hides ownerClaimCode
  const joinOwnerRes = await router.handleInbound(
    store.channels.get(unboundCh.channel.id)!,
    {
      channelId: unboundCh.channel.id,
      platform: 'slack',
      eventId: 'ev-join-owner-code',
      chatId: 'D_OWN2',
      threadKey: 'D_OWN2',
      senderId: 'U_OWNER_2',
      chatType: 'dm',
      isMentioned: true,
      text: `join ${activeOwnerCode}`,
    },
    { adapter: slackStubAdapter },
  );
  assert.equal(joinOwnerRes.handled, true);
  assert.deepEqual(store.channels.get(unboundCh.channel.id)!.config.allowedSenders, ['U_EARLY_COLLAB', 'U_OWNER_2']);
  assert.deepEqual(store.channels.get(unboundCh.channel.id)!.config.collaboratorSenders, ['U_EARLY_COLLAB']);
  assert.equal((await service.get(owner, unboundCh.channel.id)).channel.ownerClaimCode, undefined);

  // 5d. Bound owner redeeming a collaborator invite (or getting approved on a collaborator pairing request)
  //     must preserve their non-collaborator owner status so the channel stays owned.
  const ownerSelfInvite = await service.createCollaboratorInvite(owner, unboundCh.channel.id, 'Self Test');
  const ownerRedeemInvite = await router.handleInbound(
    store.channels.get(unboundCh.channel.id)!,
    {
      channelId: unboundCh.channel.id,
      platform: 'slack',
      eventId: 'ev-owner-redeem-collab-invite',
      chatId: 'C_GROUP_SEC',
      threadKey: 'C_GROUP_SEC',
      senderId: 'U_OWNER_2',
      chatType: 'group',
      isMentioned: true,
      text: `/join ${ownerSelfInvite.pairing.code}`,
    },
    { adapter: slackStubAdapter },
  );
  assert.equal(ownerRedeemInvite.handled, true);
  assert.deepEqual(store.channels.get(unboundCh.channel.id)!.config.collaboratorSenders, ['U_EARLY_COLLAB']);
  await service.update(owner, unboundCh.channel.id, { config: { accessPolicy: 'open' } });
  const stillOwnedAfterToggle = await service.update(owner, unboundCh.channel.id, { config: { accessPolicy: 'pairing' } });
  assert.equal(stillOwnedAfterToggle.channel.ownerClaimCode, undefined);

  const ownerCollabPairing = await store.createPairing({
    channelId: unboundCh.channel.id,
    kind: 'pairing_request',
    code: 'OWNCLB01',
    externalSenderId: 'U_OWNER_2',
    externalSenderName: 'Owner 2',
    role: 'collaborator',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  const ownerPairingDecided = await service.decidePairing(owner, unboundCh.channel.id, ownerCollabPairing.id, true);
  assert.deepEqual(ownerPairingDecided.channel.config.collaboratorSenders, ['U_EARLY_COLLAB']);
  assert.equal(ownerPairingDecided.channel.ownerClaimCode, undefined);

  // 6. Feishu registration Redis lock enforces token-checked unlock so a slow holder cannot release a newer lock.
  const fakeRedis = makeFakeRedis();
  const regStore = createRedisFeishuRegistrationStore(fakeRedis, registrationCipher());
  const token1 = await regStore.acquireLock('reg-lock-1', 5000);
  assert.ok(token1);
  assert.equal(await regStore.acquireLock('reg-lock-1', 5000), null);
  await regStore.releaseLock('reg-lock-1', 'wrong-token');
  assert.equal(await regStore.acquireLock('reg-lock-1', 5000), null, 'Wrong token must not release lock');
  await regStore.releaseLock('reg-lock-1', token1);
  assert.ok(await regStore.acquireLock('reg-lock-1', 5000), 'Matching token releases lock');
});

function credentialFixture(fetchImpl: typeof fetch, redis?: ChannelRedisLike) {
  const store = makeMemoryStore();
  const coordinator = createLocalChannelCoordinator();
  const publicOrigin = 'https://studio.example.test';
  const router = createChannelRouter({ store, coordinator, runner: makeStubRunner(), publicOrigin, fetchImpl });
  const deps = { store, coordinator, router, publicOrigin, fetchImpl };
  const owner = { workspaceId: 'ws-probe', ownerId: 'owner-probe' };
  const createService = () => createChannelService({
    ...deps,
    feishuRegistrationStore: redis ? createRedisFeishuRegistrationStore(redis, registrationCipher()) : undefined,
  });
  return { store, coordinator, owner, service: createService(), createService, gateway: () => createChannelGatewayManager(deps) };
}

test('Credential checks reject malformed IDs and bad partial updates before writes or sync', async () => {
  let calls = 0;
  const { store, coordinator, owner, service } = credentialFixture(async (url, init) => {
    calls++;
    assert.equal(init?.redirect, 'error');
    assert.ok(init.signal);
    if (String(url).endsWith('/internal')) {
      const body = JSON.parse(String(init.body));
      assert.equal(body.app_id, 'cli_Abc_12345');
      return body.app_secret === 'rejected'
        ? Response.json({ code: 10014, msg: 'rejected secret' })
        : Response.json({ code: 0, tenant_access_token: 'fixture' });
    }
    if (String(url).endsWith('/info')) return Response.json({ code: 0, bot: { open_id: 'bot' } });
    return Response.json({ message: 'rejected secret' }, { status: 401 });
  });
  const sync: string[] = [];
  await coordinator.subscribeSync((msg) => { sync.push(msg.action); });
  for (const appId of ['owner@example.test', '昵称', 'nickname', 'cli_']) {
    await assert.rejects(service.create(owner, { platform: 'feishu', credentials: { appId, appSecret: 'fixture' } }),
      { status: 400 });
  }
  assert.equal(calls, 0);
  await assert.rejects(service.create(owner, { platform: 'discord', credentials: { botToken: 'rejected' } }),
    { status: 400, message: 'Invalid channel credentials.' });
  assert.equal(store.channels.size, 0);
  const { channel } = await service.create(owner, {
    platform: 'feishu', credentials: { appId: 'cli_Abc_12345', appSecret: 'initial' },
  });
  await store.updateRuntimeState(channel.id, { status: 'connected' });
  const before = store.channels.get(channel.id);
  await assert.rejects(service.update(owner, channel.id, { name: 'changed', credentials: { appSecret: 'rejected' } }),
    { status: 400, message: 'Invalid channel credentials.' });
  assert.equal(store.channels.get(channel.id), before);
  assert.deepEqual(sync, ['reload']);
  await service.update(owner, channel.id, { credentials: { appSecret: 'rotated' } });
  assert.equal(store.channels.get(channel.id)?.credentials.appSecret, 'rotated');
  const probes = calls;
  await service.update(owner, channel.id, { name: 'renamed' });
  assert.equal(calls, probes);
});

test('A stalled credential probe is aborted and cannot create a channel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let aborted = false;
  const { service, owner, store } = credentialFixture(async (_url, init) => {
    init?.signal?.addEventListener('abort', () => { aborted = true; });
    return new Promise<Response>(() => {});
  });
  const create = service.create(owner, { platform: 'discord', credentials: { botToken: 'fixture' } });
  t.mock.timers.tick(5000);
  await assert.rejects(create, { status: 503 });
  assert.equal(aborted, true);
  assert.equal(store.channels.size, 0);
});

test('Discord 401 records one gateway error across reloads and restarts until verified rotation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ op: 0, t: 'READY', d: { user: { id: 'bot' } } }),
      })));
    }
    close() {}
  } as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  let lookups = 0;
  const { store, service, owner, gateway } = credentialFixture(async (url, init) => {
    if (String(url).endsWith('/users/@me')) return Response.json({ id: 'bot' });
    lookups++;
    const bad = new Headers(init?.headers).get('Authorization') === 'Bot revoked';
    if (bad) return new Response(null, { status: 401 });
    if (lookups === 2) return Response.json({ message: '401 revoked' }, { status: 503 });
    if (lookups === 3) return new Response(null, { status: 429 });
    if (lookups === 4) throw new Error('network down');
    return Response.json({ url: 'wss://gateway.example.test' });
  });
  const errors = async () => (await metricsRegistry.getMetricsAsJSON())
    .find((m) => m.name === 'opengame_channel_gateway_events_total')?.values
    .find((v) => v.labels.platform === 'discord' && v.labels.event === 'error')?.value ?? 0;
  const baseline = await errors();
  const { channel } = await service.create(owner, { platform: 'discord', credentials: { botToken: 'revoked' } });
  const first = gateway();
  await first.start();
  await first.reconcile();
  await first.reloadChannel(channel.id);
  await first.close();
  const second = gateway();
  t.after(() => second.close());
  await second.start();
  await second.reconcile();
  t.mock.timers.tick(60_000);
  assert.equal(lookups, 1);
  assert.equal(await errors(), baseline + 1);
  assert.equal(store.channels.get(channel.id)?.lastError, CREDENTIAL_ERROR);
  await service.update(owner, channel.id, { credentials: { botToken: 'rotated' } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(lookups, 2);
  assert.equal(second.activeCount(), 1);
  t.mock.timers.tick(2000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(lookups, 3, 'a 503 containing the text 401 must still retry');
  for (const delay of [4000, 8000]) {
    t.mock.timers.tick(delay);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(lookups, 5);
  assert.equal(store.channels.get(channel.id)?.status, 'connected');
  assert.equal(store.channels.get(channel.id)?.lastError, null);
});

test('An old 401 cannot disable a replacement configuration while a gateway start is pending', async (t) => {
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const { store, service, owner, gateway } = credentialFixture(async (url) => {
    if (String(url).endsWith('/users/@me')) return Response.json({ id: 'bot' });
    started.resolve();
    return pending.promise;
  });
  const { channel } = await service.create(owner, { platform: 'discord', credentials: { botToken: 'old' } });
  const gm = gateway();
  t.after(() => gm.close());
  const starting = gm.reconcile();
  await started.promise;
  await service.update(owner, channel.id, { credentials: { botToken: 'new' } });
  pending.resolve(new Response(null, { status: 401 }));
  await starting;
  assert.equal(store.channels.get(channel.id)?.lastError, null);
  assert.equal(store.channels.get(channel.id)?.status, 'connecting');
});

test('Legacy Feishu IDs and Slack token errors stop only the rejected configuration', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let rejected = false;
  const { store, owner, service, gateway } = credentialFixture(async (url) => {
    calls++;
    if (rejected) return Response.json({ ok: false, error: 'token_revoked', code: 10014 });
    if (String(url).endsWith('/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture' });
    if (String(url).endsWith('/info')) return Response.json({ code: 0, bot: {} });
    return Response.json({ ok: true, user_id: 'bot' });
  });
  const feishu = await service.create(owner, {
    platform: 'feishu', credentials: { appId: 'cli_id', appSecret: 'fixture' },
  });
  const original = store.channels.get(feishu.channel.id)!;
  store.channels.set(original.id, { ...original, credentials: { ...original.credentials, appId: 'nickname' } });
  rejected = true;
  const gm = gateway();
  t.after(() => gm.close());
  calls = 0;
  await gm.reconcile();
  await gm.reconcile();
  assert.equal(calls, 0);
  assert.equal(store.channels.get(original.id)?.lastError, CREDENTIAL_ERROR);
  await assert.rejects(service.create(owner, {
    platform: 'slack', credentials: { botToken: 'xoxb-test', appToken: 'xapp-test' },
  }), { status: 400 });
  assert.equal(store.channels.size, 1);
  rejected = false;
  const slack = await service.create(owner, {
    platform: 'slack', credentials: { botToken: 'xoxb-test', appToken: 'xapp-test' },
  });
  store.channels.set(original.id, original);
  rejected = true;
  calls = 0;
  await gm.reconcile();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await gm.reconcile();
  t.mock.timers.tick(60_000);
  assert.equal(calls, 3);
  for (const id of [original.id, slack.channel.id]) {
    assert.equal(store.channels.get(id)?.lastError, CREDENTIAL_ERROR);
  }
});

test('Feishu registration retries a timeout and 503 across replicas without another device exchange', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const redis = makeFakeRedis();
  const stalled = Promise.withResolvers<void>();
  let exchanges = 0;
  let probes = 0;
  let permanent = false;
  const { owner, service, createService, store } = credentialFixture(async (url, init) => {
    if (String(url) === FEISHU_REGISTRATION_ENDPOINTS.feishu) {
      if (String(init?.body).includes('action=begin')) {
        return Response.json({ device_code: 'one-use', verification_uri: 'https://open.feishu.cn/authorize' });
      }
      exchanges++;
      return Response.json({
        client_id: 'cli_issued', client_secret: 'issued-secret', user_info: { open_id: 'owner-id', tenant_brand: 'lark' },
      });
    }
    if (String(url).endsWith('/internal')) {
      probes++;
      if (permanent) return Response.json({ code: 10015 });
      if (probes === 1) {
        stalled.resolve();
        return new Promise<Response>(() => {});
      }
      if (probes === 2) return new Response(null, { status: 503 });
      return Response.json({ code: 0, tenant_access_token: 'fixture' });
    }
    return Response.json({ code: 0, bot: { open_id: 'bot-id' } });
  }, redis);
  const { registrationId } = await service.beginFeishuRegistration(owner, {});
  const key = `og:channel:feishu-reg:${registrationId}`;
  const first = service.pollFeishuRegistration(owner, registrationId);
  await stalled.promise;
  const raw = (await redis.get(key))!;
  assert.doesNotMatch(raw, /one-use|issued-secret/);
  assert.ok(JSON.parse(raw).sealed.encrypted);
  t.mock.timers.tick(5000);
  assert.equal((await first).status, 'pending');
  assert.equal((await createService().pollFeishuRegistration(owner, registrationId)).status, 'pending');
  assert.equal(store.channels.size, 0);
  const done = await createService().pollFeishuRegistration(owner, registrationId);
  assert.equal(done.status, 'completed');
  assert.equal(done.channel?.config.domain, 'lark');
  assert.deepEqual(done.channel?.config.allowedSenders, ['owner-id']);
  assert.equal(store.channels.get(done.channel!.id)?.credentials.appSecret, 'issued-secret');
  assert.equal(JSON.parse((await redis.get(key))!).sealed, undefined);
  assert.equal(exchanges, 1);
  assert.equal(probes, 3);

  permanent = true;
  const next = await service.beginFeishuRegistration(owner, {});
  await assert.rejects(service.pollFeishuRegistration(owner, next.registrationId), { status: 400 });
  assert.equal(await redis.get(`og:channel:feishu-reg:${next.registrationId}`), null);
  assert.equal(store.channels.size, 1);
});

test('Slack rejects permanent errors on either token while keeping rate limits and outages retryable', async () => {
  for (const error of ['account_inactive', 'not_authed', 'missing_scope']) {
    for (const endpoint of ['/auth.test', '/apps.connections.open']) {
      let status = 200;
      const { service, store, owner } = credentialFixture(async (url) => String(url).endsWith(endpoint)
        ? Response.json({ ok: false, error }, { status })
        : Response.json({ ok: true, user_id: 'fixture' }));
      const create = () => service.create(owner, {
        platform: 'slack', credentials: { botToken: 'xoxb-test', appToken: 'xapp-test' },
      });
      await assert.rejects(create(), { status: 400 });
      for (status of [429, 503]) await assert.rejects(create(), { status: 503 });
      assert.equal(store.channels.size, 0);
    }
  }
});

test('Feishu distinguishes token and bot-info credential failures from transient responses', async () => {
  for (const [endpoint, code, status] of [
    ['/internal', 10013, 200], ['/internal', 10015, 400], ['/info', 99991663, 200], ['/info', 0, 401],
  ] as const) {
    let httpStatus: number = status;
    const { service, owner, store } = credentialFixture(async (url) => String(url).endsWith(endpoint)
      ? Response.json({ code, msg: 'untrusted provider text' }, { status: httpStatus })
      : Response.json({ code: 0, tenant_access_token: 'fixture' }));
    const input = { platform: 'feishu', credentials: { appId: 'cli_fixture', appSecret: 'fixture' } } as const;
    const draft = await service.testDraft(owner, input);
    assert.equal(draft.errorCode, 'FEISHU_INVALID_CREDENTIALS');
    assert.doesNotMatch(draft.error ?? '', /untrusted/);
    await assert.rejects(service.create(owner, input), { status: 400 });
    for (httpStatus of [429, 503]) await assert.rejects(service.create(owner, input), { status: 503 });
    assert.equal(store.channels.size, 0);
  }
});

test('A failed recovery write reports a sanitized warning and leaves the channel parked', async (t) => {
  const { service, store, owner } = credentialFixture(async () => Response.json({ id: 'fixture' }));
  const { channel } = await service.create(owner, { platform: 'discord', credentials: { botToken: 'fixture' } });
  await store.updateRuntimeState(channel.id, { status: 'error', lastError: CREDENTIAL_ERROR });
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (line: string) => warnings.push(line));
  t.mock.method(store, 'updateRuntimeState', async () => { throw new Error('private database detail'); });
  await assert.rejects(service.testSaved(owner, channel.id), { status: 503, message: 'Could not restore channel status.' });
  assert.equal(store.channels.get(channel.id)?.lastError, CREDENTIAL_ERROR);
  assert.ok(warnings.some((line) => JSON.parse(line).event === 'channel_status_write_failed'));
  assert.doesNotMatch(warnings.join(''), /private database detail/);
});
