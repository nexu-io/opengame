import { getChannelAdapter } from './adapters/index.ts';
import type { ChannelRouter } from './router.ts';
import type {
  ChannelRateLimitDimension,
  ChannelRateLimiter,
  ChannelSessionConcurrency,
} from './stores/redis-coord.ts';
import type { RateLimiter } from '../infra/redis.ts';
import type {
  ActiveChannelTransport,
  ChannelCoordinatorPort,
  ChannelLogger,
  ChannelStorePort,
  ChannelSyncMessage,
  DecryptedChannel,
} from './types.ts';

type RunningEntry = {
  channelId: string;
  generation: number;
  configSignature: string;
  transport: ActiveChannelTransport;
  abort: AbortController;
  renewTimer: ReturnType<typeof setInterval>;
};

type PendingStartEntry = {
  generation: number;
  abort: AbortController;
  renewTimer: ReturnType<typeof setInterval>;
};

function transportConfigSignature(channel: DecryptedChannel): string {
  return JSON.stringify({
    platform: channel.platform,
    transport: channel.transport,
    enabled: channel.enabled,
    config: channel.config,
    credentials: channel.credentials,
  });
}

const RECONCILE_INTERVAL_MS = 20_000;
const LEASE_TTL_MS = 45_000;
const LEASE_RENEW_MS = 15_000;
const DEFAULT_MAX_INBOUND_WINDOW_KEYS = 10_000;
const DEFAULT_INBOUND_SWEEP_INTERVAL_MS = 60_000;

export type ChannelGatewayManagerDeps = {
  store: ChannelStorePort;
  coordinator: ChannelCoordinatorPort;
  router: ChannelRouter;
  logger?: ChannelLogger;
  fetchImpl?: typeof fetch;
  rateLimiter?: Pick<RateLimiter, 'consume'>;
  channelRateLimiter?: ChannelRateLimiter;
  sessionConcurrency?: ChannelSessionConcurrency;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxInboundWindowKeys?: number;
  inboundWindowSweepIntervalMs?: number;
  maxConcurrentPerChat?: number;
  reconcileIntervalMs?: number;
  leaseTtlMs?: number;
  leaseRenewMs?: number;
  onRevoke?: (msg: ChannelSyncMessage) => Promise<void> | void;
  onRateLimited?: (info: { channelId: string; dimension: string; key: string }) => Promise<void> | void;
};

export function createChannelGatewayManager(deps: ChannelGatewayManagerDeps) {
  const { store, coordinator, router, logger } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const rateLimitMax = deps.rateLimitMax ?? 60;
  const rateLimitWindowMs = deps.rateLimitWindowMs ?? 60_000;
  const maxInboundWindowKeys = Math.max(4, deps.maxInboundWindowKeys ?? DEFAULT_MAX_INBOUND_WINDOW_KEYS);
  const inboundWindowSweepIntervalMs = Math.max(100, deps.inboundWindowSweepIntervalMs ?? DEFAULT_INBOUND_SWEEP_INTERVAL_MS);
  const maxConcurrentPerChat = deps.maxConcurrentPerChat ?? 2;
  const reconcileIntervalMs = deps.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS;
  const leaseTtlMs = deps.leaseTtlMs ?? LEASE_TTL_MS;
  const leaseRenewMs = deps.leaseRenewMs ?? LEASE_RENEW_MS;

  const running = new Map<string, RunningEntry>();
  const pendingStarts = new Map<string, PendingStartEntry>();
  const channelGeneration = new Map<string, number>();
  const inboundWindows = new Map<string, number[]>();
  const activeChats = new Map<string, number>();
  let lastReconcileAt: string | null = null;
  let lastReconcileOk = true;

  const nextGeneration = (channelId: string): number => {
    const gen = (channelGeneration.get(channelId) ?? 0) + 1;
    channelGeneration.set(channelId, gen);
    return gen;
  };

  const pruneInboundWindows = (now: number) => {
    for (const [key, timestamps] of inboundWindows.entries()) {
      const fresh = timestamps.filter((at) => now - at < rateLimitWindowMs);
      if (fresh.length === 0) {
        inboundWindows.delete(key);
      } else if (fresh.length !== timestamps.length) {
        inboundWindows.set(key, fresh);
      }
    }
    while (inboundWindows.size > maxInboundWindowKeys) {
      const oldestKey = inboundWindows.keys().next().value;
      if (!oldestKey) break;
      inboundWindows.delete(oldestKey);
    }
  };

  const allowInbound = async (event: { channelId: string; chatId: string; senderId: string; workspaceId?: string }): Promise<boolean> => {
    const dimensions: Array<[ChannelRateLimitDimension, string, string]> = [
      ['sender', event.senderId, `ws:rl:sender:${event.senderId}`],
      ['chat', `${event.channelId}:${event.chatId}`, `ws:rl:chat:${event.channelId}:${event.chatId}`],
      ['channel', event.channelId, `ws:rl:channel:${event.channelId}`],
      ['workspace', event.workspaceId ?? 'unknown', `ws:rl:workspace:${event.workspaceId ?? 'unknown'}`],
    ];
    if (deps.channelRateLimiter) {
      for (const [dimension, value, key] of dimensions) {
        const res = await deps.channelRateLimiter.consume(dimension, value, rateLimitMax, rateLimitWindowMs);
        if (!res.allowed) {
          await deps.onRateLimited?.({ channelId: event.channelId, dimension, key });
          return false;
        }
      }
    } else if (deps.rateLimiter) {
      for (const [dimension, _value, key] of dimensions) {
        const res = await deps.rateLimiter.consume(key, rateLimitMax, rateLimitWindowMs);
        if (!res.allowed) {
          await deps.onRateLimited?.({ channelId: event.channelId, dimension, key });
          return false;
        }
      }
    } else {
      const now = Date.now();
      if (inboundWindows.size >= maxInboundWindowKeys) {
        pruneInboundWindows(now);
      }
      for (const [dimension, _value, key] of dimensions) {
        const values = (inboundWindows.get(key) ?? []).filter((at) => now - at < rateLimitWindowMs);
        if (values.length >= rateLimitMax) {
          inboundWindows.set(key, values);
          await deps.onRateLimited?.({ channelId: event.channelId, dimension, key });
          return false;
        }
        values.push(now);
        // Refresh insertion order so LRU eviction drops least-recently-used keys first.
        inboundWindows.delete(key);
        inboundWindows.set(key, values);
      }
      while (inboundWindows.size > maxInboundWindowKeys) {
        const oldestKey = inboundWindows.keys().next().value;
        if (!oldestKey) break;
        inboundWindows.delete(oldestKey);
      }
    }

    if (deps.sessionConcurrency) {
      return deps.sessionConcurrency.acquire(event.channelId, event.chatId, maxConcurrentPerChat);
    }
    const chat = `${event.channelId}:${event.chatId}`;
    const count = activeChats.get(chat) ?? 0;
    if (count >= maxConcurrentPerChat) return false;
    activeChats.set(chat, count + 1);
    return true;
  };

  const releaseInboundSlot = async (channelId: string, chatId: string) => {
    if (deps.sessionConcurrency) {
      await deps.sessionConcurrency.release(channelId, chatId);
      return;
    }
    const chatKey = `${channelId}:${chatId}`;
    const count = activeChats.get(chatKey) ?? 1;
    if (count <= 1) activeChats.delete(chatKey);
    else activeChats.set(chatKey, count - 1);
  };

  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  let inboundSweepTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeSync: (() => Promise<void>) | null = null;
  let closed = false;
  let reconciling = false;

  const stopEntry = async (channelId: string, releaseLease = true) => {
    // Advance generation immediately so any in-flight startChannel discards its transport on resolve.
    nextGeneration(channelId);
    const pending = pendingStarts.get(channelId);
    if (pending) {
      pendingStarts.delete(channelId);
      clearInterval(pending.renewTimer);
      pending.abort.abort();
    }
    const entry = running.get(channelId);
    if (!entry) {
      if (releaseLease) await coordinator.releaseLease(channelId);
      return;
    }
    running.delete(channelId);
    clearInterval(entry.renewTimer);
    entry.abort.abort();
    await entry.transport.stop().catch(() => {
      // fail-open: best-effort transport shutdown during entry stop.
    });
    if (releaseLease) await coordinator.releaseLease(channelId);
  };

  const startChannel = async (channel: DecryptedChannel) => {
    if (closed || !channel.enabled) return;

    const signature = transportConfigSignature(channel);
    const existing = running.get(channel.id);
    if (existing && existing.configSignature === signature) return;
    if (pendingStarts.has(channel.id)) return;
    if (existing) {
      // Release the existing lease before re-acquiring under Redis SET NX so reconcile restarts immediately.
      await stopEntry(channel.id, true);
    }

    const gen = nextGeneration(channel.id);
    const leased = await coordinator.acquireLease(channel.id, leaseTtlMs);
    if (!leased) return;

    if (closed || channelGeneration.get(channel.id) !== gen) {
      if (channelGeneration.get(channel.id) === gen || (!pendingStarts.has(channel.id) && !running.has(channel.id))) {
        await coordinator.releaseLease(channel.id);
      }
      return;
    }

    const adapter = getChannelAdapter(channel.platform);
    if (!adapter.startTransport) {
      await coordinator.releaseLease(channel.id);
      return;
    }

    const abort = new AbortController();
    const renewTimer = setInterval(() => {
      void coordinator.renewLease(channel.id, leaseTtlMs).then((ok) => {
        if (!ok && channelGeneration.get(channel.id) === gen) {
          logger?.warn('Lost channel transport lease; stopping', { channelId: channel.id });
          void stopEntry(channel.id, false);
        }
      }).catch(() => {
        // fail-open: transient lease renewal failure retries on next interval.
      });
    }, leaseRenewMs);
    if (typeof (renewTimer as unknown as { unref?: () => void }).unref === 'function') {
      (renewTimer as unknown as { unref: () => void }).unref();
    }

    pendingStarts.set(channel.id, { generation: gen, abort, renewTimer });

    try {
      const transport = await adapter.startTransport(
        channel,
        {
          onInbound: async (event) => {
            const fresh = await store.getByIdPublic(channel.id);
            if (!fresh || !fresh.enabled) return;
            if (
              event.contextMeta?.isBot === true
              || event.contextMeta?.botMessage === true
              || (fresh.botIdentity?.botId && event.senderId === fresh.botIdentity.botId)
            ) return;
            const command = event.text.trim().toLowerCase().split(/\s+/, 1)[0];
            const isControlCommand = new Set(['/new', '/compact', '/reset', '/help', '/status']).has(command);
            if (!isControlCommand && !(await allowInbound({ ...event, workspaceId: fresh.workspaceId }))) {
              await router.handleConcurrencyLimited(fresh, event);
              return;
            }
            try {
              await router.handleInbound(fresh, event);
            } finally {
              if (!isControlCommand) await releaseInboundSlot(fresh.id, event.chatId);
            }
          },
          onStatus: async (status, error, botIdentity) => {
            await store.updateRuntimeState(channel.id, {
              status,
              lastError: error ?? null,
              ...(status === 'connected' ? { lastConnectedAt: new Date().toISOString() } : {}),
              ...(botIdentity ? { botIdentity } : {}),
            }).catch(() => {
              // fail-open: runtime status persistence is best-effort.
            });
          },
        },
        { fetchImpl, signal: abort.signal },
      );

      if (pendingStarts.get(channel.id)?.generation === gen) {
        pendingStarts.delete(channel.id);
      }

      const staleGeneration = closed || abort.signal.aborted || channelGeneration.get(channel.id) !== gen;
      const latestRecord = staleGeneration
        ? null
        : await store.getByIdPublic(channel.id).catch(() => {
            // fail-open: treat store lookup failure after startTransport as stale so we stop safely.
            return null;
          });
      const stillEnabled = Boolean(latestRecord && latestRecord.enabled);
      const stillLeased = !staleGeneration && stillEnabled
        ? await coordinator.renewLease(channel.id, leaseTtlMs).catch(() => {
            // fail-open: treat lease verification failure after startTransport as lost lease.
            return false;
          })
        : false;

      if (staleGeneration || !stillEnabled || !stillLeased || channelGeneration.get(channel.id) !== gen) {
        clearInterval(renewTimer);
        abort.abort();
        await transport.stop().catch(() => {
          // fail-open: best-effort transport shutdown when start became stale in flight.
        });
        // Only release the lease if no newer generation is active or pending.
        if (channelGeneration.get(channel.id) === gen || (!pendingStarts.has(channel.id) && !running.has(channel.id))) {
          await coordinator.releaseLease(channel.id);
        }
        return;
      }

      running.set(channel.id, {
        channelId: channel.id,
        generation: gen,
        configSignature: signature,
        transport,
        abort,
        renewTimer,
      });
    } catch (error) {
      if (pendingStarts.get(channel.id)?.generation === gen) {
        pendingStarts.delete(channel.id);
      }
      clearInterval(renewTimer);
      if (channelGeneration.get(channel.id) === gen) {
        await coordinator.releaseLease(channel.id);
        if (!closed && !abort.signal.aborted) {
          const errMsg = error instanceof Error ? error.message : 'Failed to start channel transport';
          logger?.warn('Channel transport startup failed', { channelId: channel.id, platform: channel.platform, error: errMsg });
          await store.updateRuntimeState(channel.id, { status: 'error', lastError: errMsg }).catch(() => {
            // fail-open: startup failure is already logged above.
          });
        }
      }
    }
  };

  const reconcile = async () => {
    if (closed || reconciling) return;
    reconciling = true;
    try {
      const desired = await store.listEnabledPersistent();
      const desiredIds = new Set(desired.map((c) => c.id));
      const knownIds = new Set([...running.keys(), ...pendingStarts.keys()]);
      for (const activeId of knownIds) {
        if (!desiredIds.has(activeId)) {
          await stopEntry(activeId, true);
        }
      }
      for (const channel of desired) {
        await startChannel(channel);
      }
      lastReconcileAt = new Date().toISOString();
      lastReconcileOk = true;
    } catch (error) {
      lastReconcileOk = false;
      logger?.warn('Channel gateway reconcile failed', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      reconciling = false;
    }
  };

  const reloadChannel = async (channelId: string) => {
    if (closed) return;
    const channel = await store.getByIdPublic(channelId);
    if (!channel || !channel.enabled) {
      await stopEntry(channelId, true);
      if (channel && !channel.enabled) {
        await store.updateRuntimeState(channelId, { status: 'disconnected', lastError: null }).catch(() => {
          // fail-open: runtime status persistence is best-effort.
        });
      }
      return;
    }
    await stopEntry(channelId, true);
    await startChannel(channel);
  };

  return {
    async start() {
      if (closed || reconcileTimer) return;
      unsubscribeSync = await coordinator.subscribeSync((msg) => {
        if (msg.action === 'stop') {
          void stopEntry(msg.channelId, true);
        } else if (msg.action === 'revoke') {
          // Revoke is deliberately stronger than reload: immediately abort in-flight turns, flush caches/grants, and stop transport.
          router.abortChannelTurns?.(msg.channelId, { workspaceId: msg.workspaceId, principal: msg.principal });
          void Promise.resolve(deps.onRevoke?.(msg)).catch(() => {
            // fail-open: revoke hook failure must not block transport shutdown.
          });
          if (msg.channelId !== '*') {
            void stopEntry(msg.channelId, true);
          }
        } else {
          void reloadChannel(msg.channelId);
        }
      });
      await reconcile();
      reconcileTimer = setInterval(() => {
        void reconcile();
      }, reconcileIntervalMs);
      if (typeof (reconcileTimer as unknown as { unref?: () => void }).unref === 'function') {
        (reconcileTimer as unknown as { unref: () => void }).unref();
      }
      if (!deps.channelRateLimiter && !deps.rateLimiter) {
        inboundSweepTimer = setInterval(() => {
          pruneInboundWindows(Date.now());
        }, inboundWindowSweepIntervalMs);
        if (typeof (inboundSweepTimer as unknown as { unref?: () => void }).unref === 'function') {
          (inboundSweepTimer as unknown as { unref: () => void }).unref();
        }
      }
    },

    reconcile,
    reloadChannel,
    stopChannel: (channelId: string) => stopEntry(channelId, true),
    activeCount: () => running.size,
    inboundWindowSize: () => inboundWindows.size,
    pruneInboundWindows: (now = Date.now()) => pruneInboundWindows(now),
    getReadiness: () => ({
      gateway: closed ? 'stopped' : lastReconcileOk ? 'ok' : 'degraded',
      lastReconcileAt,
      leasedChannels: running.size,
    }),

    async close() {
      closed = true;
      if (reconcileTimer) {
        clearInterval(reconcileTimer);
        reconcileTimer = null;
      }
      if (inboundSweepTimer) {
        clearInterval(inboundSweepTimer);
        inboundSweepTimer = null;
      }
      if (unsubscribeSync) {
        await unsubscribeSync().catch(() => {
          // fail-open: best-effort sync unsubscribe on manager shutdown.
        });
        unsubscribeSync = null;
      }
      const allIds = new Set([...running.keys(), ...pendingStarts.keys()]);
      await Promise.allSettled([...allIds].map((id) => stopEntry(id, true)));
      inboundWindows.clear();
    },
  };
}

export type ChannelGatewayManager = ReturnType<typeof createChannelGatewayManager>;
