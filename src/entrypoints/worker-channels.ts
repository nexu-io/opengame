import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isMain } from '../../shared/entry.ts';
import { RuntimeEnv, runtimeEnv, type EnvSource } from '../../shared/runtime-env.ts';
import { AmrIdentityClient } from '../auth/amr-identity.ts';
import { createRedisAuthCache } from '../auth/index.ts';
import { createPgAuthStore } from '../auth/store.ts';
import { getChannelAdapter } from '../channels/adapters/index.ts';
import {
  createCloudAmrBrainPort,
  createOwnerAmrIdentityResolver,
  createPgChannelActorAuthorizer,
} from '../channels/cloud-runtime-helpers.ts';
import { createWorkerTurnJobBridge } from '../channels/cloud-turn-job-bridge.ts';
import { ChannelCredentialCipher } from '../channels/crypto.ts';
import { createChannelGatewayManager } from '../channels/gateway-manager.ts';
import {
  buildSupersededPlaceholderMessage,
  isChinesePrompt,
  markProgressMessageFinalized,
} from '../channels/interaction.ts';
import { createChannelRouter } from '../channels/router.ts';
import { createPgChannelStore } from '../channels/stores/pg-store.ts';
import {
  createRedisChannelCoordinator,
  createRedisChannelRateLimiter,
  createRedisChannelSessionConcurrency,
} from '../channels/stores/redis-coord.ts';
import {
  createRedisCloudTurnJobPort,
  DEFAULT_CALLBACK_MAX_ATTEMPTS,
  DEFAULT_CALLBACK_RETRY_BASE_MS,
  DEFAULT_CALLBACK_RETRY_MAX_MS,
  type CallbackDelivery,
  type CloudTurnJobPort,
} from '../channels/turn-job-port.ts';
import type {
  ChannelAdapter,
  ChannelReactionEmoji,
  ChannelStorePort,
  DecryptedChannel,
  OutboundChannelMessage,
} from '../channels/types.ts';
import type { AuthContext } from '../contracts/auth.ts';
import { createDbHandle } from '../db/client.ts';
import { createRedisClient, RedisEventBus } from '../infra/redis.ts';
import { createPgPersonalAgentStore } from '../personal-agent/pg-store.ts';
import { createPersonalAgentRuntime } from '../personal-agent/runtime.ts';

const LEGACY_INTERNAL_TOKEN_ENV = ['OPEN', 'GAME_INTERNAL_API_TOKEN'].join('');

export type ChannelsWorkerReadiness = {
  gateway: string;
  lastReconcileAt: string | null;
  leasedChannels: number;
  instanceId?: string;
};

export function validateChannelsWorkerEncryptionKey(env: EnvSource = runtimeEnv.source): void {
  const raw = env.CHANNEL_CREDENTIAL_ENCRYPTION_KEY?.trim();
  const keyring = env.CHANNEL_CREDENTIAL_ENCRYPTION_KEYS?.trim();
  const secret = raw?.replace(/^v\d+:/, '');
  const hasKeyringEntry =
    keyring?.split(',').some((entry) => /^(?:v)?\d+:.{32,}$/.test(entry.trim()))
    || Boolean(keyring && keyring.startsWith('{'));
  if ((!secret || secret.length < 32) && !hasKeyringEntry) {
    throw new Error('CHANNEL_CREDENTIAL_ENCRYPTION_KEY or CHANNEL_CREDENTIAL_ENCRYPTION_KEYS is required for worker-channels');
  }
}

export type ChannelsWorkerOptions = {
  port?: number;
  host?: string;
  getReadiness?: () => ChannelsWorkerReadiness;
  checkHealth?: () => Promise<boolean> | boolean;
  releaseLeases?: () => Promise<void>;
  exitOnSignal?: boolean;
};

/** Lightweight Channels-only worker probe. It intentionally has no CloudBridge import. */
export function startChannelsWorker(options: ChannelsWorkerOptions = {}): {
  server: Server;
  ready: Promise<{ port: number }>;
  shutdown: () => Promise<void>;
} {
  const getState = options.getReadiness ?? (() => ({ gateway: 'ok', lastReconcileAt: null, leasedChannels: 0 }));
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === '/readyz') {
      void Promise.resolve(options.checkHealth ? options.checkHealth() : true)
        .catch(() => {
          // fail-open: report probe unhealthy rather than crashing readiness handler.
          return false;
        })
        .then((healthy) => {
          const channels = getState();
          const ok = healthy && channels.gateway !== 'degraded' && channels.gateway !== 'stopped';
          res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok, status: ok ? 'ok' : 'degraded', channels }));
        });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'NOT_FOUND' }));
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await options.releaseLeases?.().catch(() => {
      // fail-open: leases expire via TTL if shutdown release encounters a transient error.
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  const handleSignal = () => {
    void shutdown().finally(() => {
      if (options.exitOnSignal) process.exit(0);
    });
  };
  process.once('SIGTERM', handleSignal);
  process.once('SIGINT', handleSignal);

  const port = options.port ?? runtimeEnv.number('port', 4173);
  const host = options.host ?? '127.0.0.1';
  const ready = new Promise<{ port: number }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address() as AddressInfo | null;
      resolve({ port: addr?.port ?? port });
    });
  });

  return { server, ready, shutdown };
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  const parsed = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function resolveWorkerInternalToken(env: EnvSource): string | undefined {
  return (
    env.OPENDESIGN_INTERNAL_API_TOKEN?.trim()
    || env.OPENDESIGN_S2S_API_KEY?.trim()
    || env.AMR_INTERNAL_TOKEN?.trim()
    || env[LEGACY_INTERNAL_TOKEN_ENV]?.trim()
    || undefined
  );
}

function createWorkerFetch(env: EnvSource, baseFetch: typeof fetch = fetch): typeof fetch {
  const rawOverrides = env.CHANNELS_PLATFORM_API_OVERRIDES?.trim();
  if (!rawOverrides) return baseFetch;
  const overrides: Record<string, string> = {};
  try {
    const parsed = JSON.parse(rawOverrides) as Record<string, unknown>;
    for (const [prefix, target] of Object.entries(parsed)) {
      if (typeof target === 'string' && /^https?:\/\//i.test(target)) {
        overrides[prefix.replace(/\/+$/, '')] = target.replace(/\/+$/, '');
      }
    }
  } catch {
    // fail-open: ignore malformed CHANNELS_PLATFORM_API_OVERRIDES JSON and use standard fetch.
    return baseFetch;
  }
  const entries = Object.entries(overrides);
  if (entries.length === 0) return baseFetch;
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    for (const [prefix, target] of entries) {
      if (url.startsWith(prefix)) {
        return baseFetch(`${target}${url.slice(prefix.length)}`, init);
      }
    }
    return baseFetch(input, init);
  }) as typeof fetch;
}

export type DeliverChannelCallbackDeps = {
  turnJobs: Pick<CloudTurnJobPort, 'markCallbackDelivered' | 'markCallbackFailed' | 'scheduleCallbackRetry'>;
  store: Pick<ChannelStorePort, 'getByIdPublic'> & Partial<Pick<ChannelStorePort, 'recordMessage'>>;
  workerId: string;
  callbackWebhookUrl?: string;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
};

async function swapCallbackReaction(
  adapter: ChannelAdapter,
  channel: DecryptedChannel,
  outbound: OutboundChannelMessage,
  fetchImpl: typeof fetch,
): Promise<void> {
  const replyToMessageId = typeof outbound.replyToMessageId === 'string' && outbound.replyToMessageId.trim()
    ? outbound.replyToMessageId.trim()
    : '';
  if (!replyToMessageId) return;
  const target = { chatId: outbound.chatId, messageId: replyToMessageId, threadId: outbound.threadId };
  const handle = outbound.workingReactionHandle;
  if (handle && typeof handle.emoji === 'string' && adapter.removeReaction) {
    await adapter.removeReaction(channel, target, handle, fetchImpl).catch(() => {
      // fail-open: clearing the working reaction is cosmetic after final delivery.
    });
  }
  if (adapter.addReaction) {
    const emoji: ChannelReactionEmoji = outbound.cardTone === 'error'
      ? 'error'
      : outbound.cardTone === 'approval'
        ? 'waiting'
        : 'done';
    await adapter.addReaction(channel, target, emoji, fetchImpl).catch(() => {
      // fail-open: adding the terminal reaction is cosmetic after final delivery.
      return null;
    });
  }
}

/**
 * Delivers one claimed turn-job callback to a webhook URL or platform adapter.
 * Transient failures are scheduled for bounded exponential backoff retry until
 * `maxAttempts` (default 5), after which the callback is marked terminal `failed`.
 */
export async function deliverChannelCallback(
  cb: CallbackDelivery,
  deps: DeliverChannelCallbackDeps,
): Promise<'delivered' | 'retrying' | 'failed'> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const payload = (cb.payload && typeof cb.payload === 'object' ? cb.payload : {}) as Record<string, unknown>;
  const recordAudit = async (status: 'sent' | 'failed', error?: string): Promise<void> => {
    await Promise.resolve(deps.store.recordMessage?.({
      channelId: cb.channelId,
      externalEventId: cb.deliveryId,
      direction: 'outbound',
      externalChatId: typeof payload.chatId === 'string' ? payload.chatId.slice(0, 200) : cb.channelId,
      summary: JSON.stringify({
        deliveryId: cb.deliveryId,
        jobId: cb.jobId,
        status,
        ...(status === 'sent'
          ? {
              text: typeof payload.text === 'string' ? payload.text.slice(0, 300) : undefined,
              mediaCount: Array.isArray(payload.media) ? payload.media.length : 0,
            }
          : {}),
      }),
      status,
      ...(error ? { error } : {}),
    })).catch(() => {
      // fail-open: audit persistence must never affect callback delivery or retries.
    });
  };
  try {
    const targetUrl = typeof payload.deliveryUrl === 'string' && /^https?:\/\//i.test(payload.deliveryUrl)
      ? payload.deliveryUrl
      : deps.callbackWebhookUrl;
    if (targetUrl) {
      const res = await fetchImpl(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deliveryId: cb.deliveryId,
          jobId: cb.jobId,
          channelId: cb.channelId,
          workerId: deps.workerId,
          payload: cb.payload,
        }),
      });
      if (!res.ok) {
        throw new Error(`Callback delivery HTTP ${res.status}`);
      }
    } else {
      const channel = await deps.store.getByIdPublic(cb.channelId);
      if (!channel) {
        throw new Error(`Channel ${cb.channelId} not found for callback delivery`);
      }
      const adapter = getChannelAdapter(channel.platform);
      const outbound = cb.payload as OutboundChannelMessage;
      const progressMessageId = typeof outbound.progressMessageId === 'string' && outbound.progressMessageId.trim()
        ? outbound.progressMessageId.trim()
        : undefined;
      if (progressMessageId && typeof adapter.updateMessage === 'function') {
        try {
          await adapter.updateMessage(channel, progressMessageId, outbound, fetchImpl);
        } catch {
          await adapter.sendMessage(channel, outbound, fetchImpl);
          const supersededCard = buildSupersededPlaceholderMessage({
            chatId: outbound.chatId,
            threadId: outbound.threadId,
            contextMeta: outbound.contextMeta,
            isZh: isChinesePrompt(`${outbound.title ?? ''} ${outbound.text ?? ''}`),
          });
          await adapter.updateMessage(channel, progressMessageId, supersededCard, fetchImpl).catch(() => {
            // fail-open: best-effort placeholder closure after fallback sendMessage.
          });
        }
        markProgressMessageFinalized(progressMessageId);
      } else {
        await adapter.sendMessage(channel, outbound, fetchImpl);
      }
      await swapCallbackReaction(adapter, channel, outbound, fetchImpl);
    }
    await deps.turnJobs.markCallbackDelivered?.(cb.deliveryId);
    await recordAudit('sent');
    return 'delivered';
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    if (deps.turnJobs.scheduleCallbackRetry) {
      const updated = await deps.turnJobs.scheduleCallbackRetry(cb.deliveryId, errMsg, {
        maxAttempts: deps.maxAttempts ?? DEFAULT_CALLBACK_MAX_ATTEMPTS,
        retryBaseMs: deps.retryBaseMs ?? DEFAULT_CALLBACK_RETRY_BASE_MS,
        retryMaxMs: deps.retryMaxMs ?? DEFAULT_CALLBACK_RETRY_MAX_MS,
      });
      if (updated?.status === 'failed') {
        await recordAudit('failed', errMsg);
      }
      return updated?.status === 'pending' ? 'retrying' : 'failed';
    }
    const failed = await deps.turnJobs.markCallbackFailed?.(cb.deliveryId, errMsg);
    if (failed?.status === 'failed') {
      await recordAudit('failed', errMsg);
    }
    return 'failed';
  }
}

/**
 * Full standalone cloud-native `worker-channels` runtime.
 * Connects PostgreSQL + Redis, acquires per-channel single-active leases, runs
 * persistent outbound WebSocket gateways, enforces workspace authorization + Redis
 * rate/concurrency limits, runs PG-backed Odi Personal Agent, and drains durable
 * Redis turn callbacks. Intentionally has zero dependency on `gateway/cloud-bridge.ts`.
 */
export async function bootstrapChannelsWorkerFromEnv(
  env: EnvSource = runtimeEnv.source,
): Promise<{ port: number; instanceId: string; shutdown: () => Promise<void> }> {
  validateChannelsWorkerEncryptionKey(env);
  const vars = new RuntimeEnv(env);
  const parsedPort = vars.number('port');
  const listenPort = parsedPort !== undefined && parsedPort >= 0 ? Math.floor(parsedPort) : 4173;
  const listenHost = env.BIND_HOST?.trim() || '127.0.0.1';

  if (!env.DATABASE_URL || !env.REDIS_URL) {
    const handle = startChannelsWorker({
      host: listenHost,
      port: listenPort,
      exitOnSignal: !env.CHANNELS_WORKER_NO_EXIT,
    });
    const { port } = await handle.ready;
    return { port, instanceId: env.CHANNELS_WORKER_INSTANCE_ID || 'probe-only', shutdown: handle.shutdown };
  }

  const dbHandle = createDbHandle({
    connectionString: env.DATABASE_URL,
    max: parsePositiveIntEnv(env.PG_POOL_MAX, 5),
  });
  const redis = createRedisClient(env.REDIS_URL, 'command');
  const eventBus = new RedisEventBus(env.REDIS_URL);

  const authMode: AuthContext['authMode'] = env.AUTH_MODE === 'dev' ? 'dev' : 'oidc';
  const cipher = new ChannelCredentialCipher({
    AUTH_MODE: authMode,
    ALLOW_INSECURE_DEV_AUTH: false,
    NODE_ENV: (env.NODE_ENV as 'development' | 'test' | 'production') || 'production',
    APP_DEPLOYMENT_MODE: 'cloud',
    CHANNEL_CREDENTIAL_ENCRYPTION_KEY: env.CHANNEL_CREDENTIAL_ENCRYPTION_KEY,
    CHANNEL_CREDENTIAL_ENCRYPTION_KEYS: env.CHANNEL_CREDENTIAL_ENCRYPTION_KEYS,
    CHANNEL_CREDENTIAL_ACTIVE_KEY_VERSION: env.CHANNEL_CREDENTIAL_ACTIVE_KEY_VERSION
      ? Number(env.CHANNEL_CREDENTIAL_ACTIVE_KEY_VERSION)
      : undefined,
  });
  // Fail-closed before accepting traffic or leases.
  cipher.getActiveKeyVersion();

  const workerFetch = createWorkerFetch(env);
  const store = createPgChannelStore(dbHandle.db, cipher);
  const authStore = createPgAuthStore(dbHandle.db);
  const coordinator = createRedisChannelCoordinator(redis, eventBus, env.CHANNELS_WORKER_INSTANCE_ID || undefined);
  const channelRateLimiter = createRedisChannelRateLimiter(redis);
  const sessionConcurrency = createRedisChannelSessionConcurrency(redis);
  const turnJobs = createRedisCloudTurnJobPort(redis, {
    claimLockTtlMs: parsePositiveIntEnv(env.CHANNELS_CALLBACK_LOCK_TTL_MS, 30_000),
  });

  const internalToken = resolveWorkerInternalToken(env);
  const amrIdentity = authMode === 'oidc' && env.OPENDESIGN_API_URL?.trim() && internalToken
    ? new AmrIdentityClient({
        apiUrl: env.OPENDESIGN_API_URL.trim(),
        internalToken,
        cache: createRedisAuthCache(redis),
        fetcher: workerFetch,
      })
    : undefined;
  const authorizeActor = createPgChannelActorAuthorizer({
    authStore,
    authMode,
    amrIdentity,
  });

  const { runner: durableRunner, deploy: durableDeploy, sessions: workerPersonalAgentSessions } =
    createWorkerTurnJobBridge(turnJobs, {
      syncTimeoutMs: parsePositiveIntEnv(env.CHANNELS_TURN_JOB_SYNC_TIMEOUT_MS, 30_000),
    });

  const publicOrigin = vars.get('publicOrigin') || 'https://cloud.opendesign.local';
  const previewOrigin = env.PREVIEW_PUBLIC_ORIGIN?.trim() || undefined;
  const personalAgentStore = createPgPersonalAgentStore(dbHandle.db);
  const ownerIdentityResolver = amrIdentity
    ? createOwnerAmrIdentityResolver({
        authStore,
        authMode,
        amrIdentity,
      })
    : undefined;

  const personalAgentBrain = createCloudAmrBrainPort({
    amrApiInternalUrl: env.AMR_API_INTERNAL_URL?.trim() || env.OPENDESIGN_API_URL?.trim(),
    linkUrl: env.OPENDESIGN_LINK_URL,
    pilotUrls: env.PILOT_URLS,
    internalToken,
    resolveOwnerIdentity: ownerIdentityResolver,
    fetchImpl: workerFetch,
    onPreflightBlocked: (ev) => {
      console.warn(JSON.stringify({
        event: 'worker_channels_odi_preflight_blocked',
        workspaceId: ev.workspaceId,
        ownerId: ev.ownerId,
        requestId: ev.requestId,
        status: ev.status,
        code: ev.code,
        errorCode: ev.errorCode,
      }));
    },
  });
  const personalAgentRuntime = createPersonalAgentRuntime({
    store: personalAgentStore,
    sessions: workerPersonalAgentSessions,
    deploy: durableDeploy,
    publicOrigin,
    brain: personalAgentBrain,
    cloudMode: true,
    schedulerSupported: false,
  });

  const router = createChannelRouter({
    store,
    coordinator,
    runner: durableRunner,
    deploy: durableDeploy,
    personalAgent: personalAgentRuntime.channelPort,
    authorizeActor,
    publicOrigin,
    previewOrigin,
    fetchImpl: workerFetch,
  });

  const gateway = createChannelGatewayManager({
    store,
    coordinator,
    router,
    fetchImpl: workerFetch,
    channelRateLimiter,
    sessionConcurrency,
    rateLimitMax: parsePositiveIntEnv(env.CHANNELS_RATE_LIMIT_MAX, 60),
    rateLimitWindowMs: parsePositiveIntEnv(env.CHANNELS_RATE_LIMIT_WINDOW_MS, 60_000),
    maxConcurrentPerChat: parsePositiveIntEnv(env.CHANNELS_MAX_CONCURRENT_PER_CHAT, 2),
    reconcileIntervalMs: parsePositiveIntEnv(env.CHANNELS_RECONCILE_INTERVAL_MS, 20_000),
    leaseTtlMs: parsePositiveIntEnv(env.CHANNELS_LEASE_TTL_MS, 45_000),
    leaseRenewMs: parsePositiveIntEnv(env.CHANNELS_LEASE_RENEW_MS, 15_000),
  });

  const callbackWebhookUrl = env.CHANNELS_CALLBACK_WEBHOOK_URL?.trim();
  const callbackPollMs = parsePositiveIntEnv(env.CHANNELS_CALLBACK_POLL_MS, 1_000);
  const callbackMaxAttempts = parsePositiveIntEnv(env.CHANNELS_CALLBACK_MAX_ATTEMPTS, DEFAULT_CALLBACK_MAX_ATTEMPTS);
  const callbackRetryBaseMs = parsePositiveIntEnv(env.CHANNELS_CALLBACK_RETRY_BASE_MS, DEFAULT_CALLBACK_RETRY_BASE_MS);
  const callbackRetryMaxMs = parsePositiveIntEnv(env.CHANNELS_CALLBACK_RETRY_MAX_MS, DEFAULT_CALLBACK_RETRY_MAX_MS);
  let drainingCallbacks = false;

  const deliverCallback = (cb: CallbackDelivery) =>
    deliverChannelCallback(cb, {
      turnJobs,
      store,
      workerId: coordinator.instanceId,
      callbackWebhookUrl,
      fetchImpl: workerFetch,
      maxAttempts: callbackMaxAttempts,
      retryBaseMs: callbackRetryBaseMs,
      retryMaxMs: callbackRetryMaxMs,
    });

  const pollCallbacks = async () => {
    if (drainingCallbacks) return;
    drainingCallbacks = true;
    try {
      const pending = await turnJobs.claimPendingCallbacks?.(20) ?? [];
      for (const cb of pending) {
        await deliverCallback(cb);
      }
    } catch (error) {
      console.warn('[worker-channels] callback poll error:', error instanceof Error ? error.message : String(error));
    } finally {
      drainingCallbacks = false;
    }
  };

  const callbackTimer = setInterval(() => {
    void pollCallbacks();
  }, callbackPollMs);
  if (typeof (callbackTimer as unknown as { unref?: () => void }).unref === 'function') {
    (callbackTimer as unknown as { unref: () => void }).unref();
  }

  const workerHandle = startChannelsWorker({
    host: listenHost,
    port: listenPort,
    getReadiness: () => ({
      ...gateway.getReadiness(),
      instanceId: coordinator.instanceId,
    }),
    checkHealth: async () => {
      const [dbOk, redisOk] = await Promise.all([
        dbHandle.checkHealth().catch(() => {
          // fail-open: treat database check error as unhealthy probe result.
          return false;
        }),
        redis.ping().then((pong) => pong === 'PONG').catch(() => {
          // fail-open: treat Redis ping error as unhealthy probe result.
          return false;
        }),
      ]);
      return dbOk && redisOk;
    },
    releaseLeases: async () => {
      clearInterval(callbackTimer);
      await gateway.close();
      await Promise.allSettled([eventBus.close(), redis.quit(), dbHandle.close()]);
    },
    exitOnSignal: !env.CHANNELS_WORKER_NO_EXIT,
  });

  await gateway.start();
  void pollCallbacks();
  const { port } = await workerHandle.ready;
  console.log(JSON.stringify({ event: 'worker_channels_ready', port, instanceId: coordinator.instanceId }));
  return { port, instanceId: coordinator.instanceId, shutdown: workerHandle.shutdown };
}

const startupEnv = runtimeEnv.source;
if (isMain(import.meta.url) && !startupEnv.CHANNELS_WORKER_MANUAL_START) {
  void bootstrapChannelsWorkerFromEnv(startupEnv).catch((error) => {
    console.error('[worker-channels] startup refused:', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
