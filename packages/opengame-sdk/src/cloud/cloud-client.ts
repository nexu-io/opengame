/**
 * Phase 1 Full-Stack Game Cloud Client (`@opendesignai/game-sdk/cloud`, OPEND-6750).
 *
 * Implements every Phase 1 + P0 guardrail without ever blocking gameplay:
 * - Third-party export silent degradation (Playgama / Poki / MiniGame -> zero external HTTP).
 * - Lazy Guest Creation (`ready()` never writes a server row; guest row created only on first
 *   cloud write or `signIn()` merge).
 * - Cold-start hydration barrier (blocks empty initial writes from overwriting existing cloud saves).
 * - 1-3s per-key write debounce + `visibilitychange`/`pagehide` urgent flush.
 * - Multi-device `409` CAS conflict self-healing (re-read -> `onMergeConflict` -> max 1 CAS retry).
 * - Hard client guards: `<= 32` keys per player, `<= 256 KiB` per entry (preserves last valid cloud
 *   save and silently degrades locally without throwing or crashing).
 * - Shared-device `signOut()` isolation (wipes current account's local scope, keeps cloud history).
 */
import type { SdkResult } from '../core/types.ts';
import { createScopedLocalStore, type ScopedLocalStore } from './local-store.ts';
import { createRuntimeClient, type RuntimeClient } from './runtime-client.ts';
import {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_ENTRY_BYTES,
  DEFAULT_MAX_KEYS_PER_PLAYER,
  generateLocalId,
  normalizeRuntimeOrigin,
  sanitizePlainText,
  sanitizeSlotKey,
  utf8ByteLength,
} from './sanitize.ts';
import type {
  CloudClientOptions,
  CloudSaveSnapshotEntry,
  CloudSaveVisibility,
  CloudSignInResult,
  CloudStorageExtensions,
  CloudStorageSaveOptions,
  CloudStorageSetResult,
  GameBridgeAuth,
  GameCloudClient,
  GamePlayerProfile,
  MergeConflictContext,
  MergeConflictHandler,
  MergeConflictResolution,
  OpenGameRuntimeInjectedConfig,
  RuntimeDegradeCode,
} from './types.ts';

interface CachedSlotEntry {
  value: unknown;
  version: number;
  updatedAt: string;
  visibility: CloudSaveVisibility;
  summary?: string;
}

interface PendingCloudWrite {
  key: string;
  value: unknown;
  visibility: CloudSaveVisibility;
  summary?: string;
  expectedVersion?: number;
}

const META_SCOPE = '__meta__';
const GUEST_ID_META_KEY = 'guest_id';
const GUEST_SECRET_META_KEY = 'guest_secret';

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function readRuntimeErrorCode(res: unknown): string {
  if (res && typeof res === 'object' && 'code' in res && typeof (res as { code?: unknown }).code === 'string') {
    return (res as { code: string }).code;
  }
  return 'OFFLINE_OR_UNAVAILABLE';
}

function readInjectedConfig(scope: Record<string, unknown>): OpenGameRuntimeInjectedConfig | null {
  const raw = scope.__OPENGAME_RUNTIME_CONFIG__;
  if (!isObject(raw) || typeof raw.gameId !== 'string' || !raw.gameId.trim()) {
    return null;
  }
  return raw as unknown as OpenGameRuntimeInjectedConfig;
}

function isThirdPartyRestrictedHost(
  scope: Record<string, unknown>,
  explicitExternalGate?: () => boolean,
): boolean {
  if (typeof explicitExternalGate === 'function') {
    try {
      if (!explicitExternalGate()) return true;
    } catch {
      return true;
    }
  }
  if (scope.__omPlaygamaBridgeInstalled === true) return true;
  const playgamaBridge = scope.bridge as { platform?: { isExternalCallsSupported?: unknown } } | undefined;
  if (playgamaBridge?.platform && playgamaBridge.platform.isExternalCallsSupported === false) {
    return true;
  }
  // Domestic MiniGame hosts (WeChat / Douyin / QQ / Kuaishou / Alipay / etc.)
  const miniGlobals = ['wx', 'tt', 'qq', 'ks', 'my', 'swan', 'qg'];
  for (const g of miniGlobals) {
    const hostObj = scope[g];
    if (isObject(hostObj) && typeof hostObj.getSystemInfoSync === 'function') {
      return true;
    }
  }
  return false;
}

export function createCloudClient(options: CloudClientOptions = {}): GameCloudClient {
  const scopeObj = options.globalScope
    ?? (typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {});
  const injected = readInjectedConfig(scopeObj);

  const gameId = (options.gameId ?? injected?.gameId ?? 'local-game').trim() || 'local-game';
  const environment: 'preview' | 'prod' = options.environment ?? injected?.environment ?? 'prod';
  const now = options.now ?? (() => Date.now());
  const debounceMs = Math.max(0, Math.min(3_000, options.debounceMs ?? DEFAULT_DEBOUNCE_MS));
  let maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  let maxKeysPerPlayer = options.maxKeysPerPlayer ?? DEFAULT_MAX_KEYS_PER_PLAYER;

  const thirdPartyBlocked = isThirdPartyRestrictedHost(scopeObj, options.isExternalCallsSupported);
  const rawOrigin = options.runtimeOrigin ?? injected?.runtimeOrigin;
  const runtimeOrigin = thirdPartyBlocked ? null : normalizeRuntimeOrigin(rawOrigin);

  const fetchImpl = options.fetchFn
    ?? (typeof scopeObj.fetch === 'function'
      ? (scopeObj.fetch as typeof fetch).bind(scopeObj) as unknown as CloudClientOptions['fetchFn']
      : undefined);

  const runtime: RuntimeClient | null = runtimeOrigin && fetchImpl
    ? createRuntimeClient({ runtimeOrigin, fetchFn: fetchImpl })
    : null;

  const isLocalFallback = runtime === null || environment === 'preview';
  const localStore: ScopedLocalStore = createScopedLocalStore({
    gameId,
    globalScope: scopeObj,
    shellBridge: options.shellBridge,
  });

  // Runtime state
  let disposed = false;
  let player: GamePlayerProfile | null = null;
  let runtimeToken: string | null = null;
  let guestSecret: string | null = null;
  let authEnabled = injected?.authEnabled !== false;
  let cloudSaveEnabled = injected?.cloudSaveEnabled !== false;
  let hydrated = isLocalFallback;
  let cloudWritable = !isLocalFallback && cloudSaveEnabled;
  let degradeReason: RuntimeDegradeCode | null = isLocalFallback
    ? (thirdPartyBlocked ? 'CAPABILITY_DISABLED' : null)
    : null;
  let bootstrapLoaded = false;

  const cache = new Map<string, CachedSlotEntry>();
  const dirtyQueue = new Map<string, PendingCloudWrite>();
  const authListeners = new Set<(next: GamePlayerProfile | null) => void>();
  let mergeConflictHandler: MergeConflictHandler | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let flushInFlight: Promise<SdkResult> | null = null;

  function activeScope(): string {
    return player ? player.playerId : 'guest_default';
  }

  function notifyAuthChange(next: GamePlayerProfile | null): void {
    try {
      options.analytics?.setIdentity?.({
        userId: next && next.playerType === 'registered' ? next.playerId : null,
      });
    } catch {
      // Never throw into game code.
    }
    for (const listener of authListeners) {
      try {
        listener(next);
      } catch {
        // Isolate user callback failures.
      }
    }
  }

  function setDegraded(code: RuntimeDegradeCode, disableWrites: boolean): void {
    degradeReason = code;
    if (disableWrites) {
      cloudWritable = false;
    }
  }

  function clearDebounce(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  async function ensureLocalGuestProfile(): Promise<GamePlayerProfile> {
    if (player) return player;
    let storedId = await localStore.get(META_SCOPE, GUEST_ID_META_KEY);
    if (!storedId) {
      storedId = generateLocalId('guest');
      await localStore.set(META_SCOPE, GUEST_ID_META_KEY, storedId);
    }
    guestSecret = await localStore.get(META_SCOPE, GUEST_SECRET_META_KEY);
    player = {
      playerId: storedId,
      playerType: 'guest',
      authProvider: isLocalFallback ? 'local' : 'guest',
      displayName: 'Guest',
    };
    return player;
  }

  async function loadLocalCacheForScope(scope: string): Promise<void> {
    cache.clear();
    const keys = await localStore.listKeys(scope);
    for (const key of keys) {
      const raw = await localStore.get(scope, key);
      if (raw === null) continue;
      try {
        const parsed = JSON.parse(raw) as Partial<CachedSlotEntry>;
        if (parsed && typeof parsed === 'object' && 'value' in parsed) {
          cache.set(key, {
            value: parsed.value,
            version: typeof parsed.version === 'number' ? parsed.version : 0,
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(now()).toISOString(),
            visibility: parsed.visibility === 'public' ? 'public' : 'private',
            summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
          });
        }
      } catch {
        // Ignore malformed local entry.
      }
    }
  }

  async function persistLocalSlot(scope: string, key: string, entry: CachedSlotEntry): Promise<void> {
    await localStore.set(scope, key, JSON.stringify(entry));
  }

  async function ensureBootstrap(): Promise<void> {
    if (bootstrapLoaded || !runtime || isLocalFallback) {
      bootstrapLoaded = true;
      return;
    }
    bootstrapLoaded = true;
    const res = await runtime.bootstrap(gameId);
    if (!res.ok) {
      setDegraded('OFFLINE_OR_UNAVAILABLE', true);
      hydrated = true;
      return;
    }
    const { data } = res;
    authEnabled = data.capabilities?.authEnabled !== false;
    cloudSaveEnabled = data.capabilities?.cloudSaveEnabled !== false;
    if (typeof data.limits?.maxEntryBytes === 'number' && data.limits.maxEntryBytes > 0) {
      maxEntryBytes = options.maxEntryBytes !== undefined
        ? Math.min(options.maxEntryBytes, data.limits.maxEntryBytes)
        : data.limits.maxEntryBytes;
    }
    if (typeof data.limits?.maxKeysPerPlayer === 'number' && data.limits.maxKeysPerPlayer > 0) {
      maxKeysPerPlayer = options.maxKeysPerPlayer !== undefined
        ? Math.min(options.maxKeysPerPlayer, data.limits.maxKeysPerPlayer)
        : data.limits.maxKeysPerPlayer;
    }
    if (data.abuseSuspended) {
      setDegraded('ABUSE_SUSPENDED', true);
    } else if (!cloudSaveEnabled) {
      setDegraded('CAPABILITY_DISABLED', true);
    } else if (data.entitlementStatus === 'suspended_readonly' || data.entitlementStatus === 'purged') {
      setDegraded('ENTITLEMENT_SUSPENDED', true);
    } else {
      cloudWritable = true;
      degradeReason = null;
    }
  }

  /**
   * Lazily mints a server-side guest token ONLY when a cloud write or guest->account merge
   * actually happens (prevents bounce traffic from flooding `game_players`).
   */
  async function ensureRuntimeTokenForCloudOp(): Promise<string | null> {
    if (!runtime || isLocalFallback) return null;
    if (runtimeToken) return runtimeToken;
    await ensureBootstrap();
    if (!authEnabled) {
      setDegraded('CAPABILITY_DISABLED', true);
      return null;
    }
    const current = await ensureLocalGuestProfile();
    const res = await runtime.createOrRefreshGuest(gameId, guestSecret ?? undefined);
    if (!res.ok) {
      setDegraded((readRuntimeErrorCode(res) as RuntimeDegradeCode) || 'OFFLINE_OR_UNAVAILABLE', true);
      return null;
    }
    runtimeToken = res.token;
    if (res.guestSecret) {
      guestSecret = res.guestSecret;
      await localStore.set(META_SCOPE, GUEST_SECRET_META_KEY, res.guestSecret);
    }
    const prevScope = current.playerId;
    player = res.player;
    await localStore.set(META_SCOPE, GUEST_ID_META_KEY, res.player.playerId);
    if (prevScope !== res.player.playerId) {
      for (const [k, entry] of cache.entries()) {
        await persistLocalSlot(res.player.playerId, k, entry);
      }
      await localStore.clearScope(prevScope);
    }
    notifyAuthChange(player);
    return runtimeToken;
  }

  async function resolveConflict(ctx: MergeConflictContext): Promise<MergeConflictResolution | null> {
    if (mergeConflictHandler) {
      try {
        const res = await mergeConflictHandler(ctx);
        if (res) return res;
      } catch {
        // Fall through to shell chooser.
      }
    }
    if (options.shellBridge?.requestConflictChoice) {
      try {
        return await options.shellBridge.requestConflictChoice(ctx);
      } catch {
        return null;
      }
    }
    return null;
  }

  async function flushSingleWrite(item: PendingCloudWrite, token: string): Promise<{
    ok: boolean;
    version?: number;
    degradeCode?: RuntimeDegradeCode;
  }> {
    if (!runtime) return { ok: false, degradeCode: 'OFFLINE_OR_UNAVAILABLE' };

    const putRes = await runtime.putKv(token, item.key, {
      value: item.value,
      visibility: item.visibility,
      ...(item.summary ? { summary: item.summary } : {}),
      ...(typeof item.expectedVersion === 'number' ? { expectedVersion: item.expectedVersion } : {}),
    });

    if (putRes.ok) {
      const updated: CachedSlotEntry = {
        value: item.value,
        version: putRes.version,
        updatedAt: putRes.updatedAt,
        visibility: item.visibility,
        summary: item.summary,
      };
      cache.set(item.key, updated);
      await persistLocalSlot(activeScope(), item.key, updated);
      return { ok: true, version: putRes.version };
    }

    // Multi-device 409 CAS self-healing loop (max 1 retry)
    if ('conflict' in putRes && putRes.conflict) {
      const latest = putRes.latest;
      const localEntry = cache.get(item.key);
      const resolution = await resolveConflict({
        reason: 'cas_conflict',
        cloud: { [item.key]: latest },
        guest: {
          [item.key]: {
            value: item.value,
            updatedAt: localEntry?.updatedAt ?? new Date(now()).toISOString(),
            version: item.expectedVersion,
            summary: item.summary,
            visibility: item.visibility,
          },
        },
      });

      if (!resolution) {
        // Keep local dirty state without clobbering cloud.
        return { ok: false };
      }

      if (resolution.strategy === 'keep_cloud') {
        const adopted: CachedSlotEntry = {
          value: latest.value,
          version: typeof latest.version === 'number' ? latest.version : 1,
          updatedAt: latest.updatedAt,
          visibility: latest.visibility ?? item.visibility,
          summary: latest.summary,
        };
        cache.set(item.key, adopted);
        await persistLocalSlot(activeScope(), item.key, adopted);
        return { ok: true, version: adopted.version };
      }

      const nextValue = resolution.strategy === 'custom_merge' && item.key in resolution.entries
        ? resolution.entries[item.key]
        : item.value;
      const retryRes = await runtime.putKv(token, item.key, {
        value: nextValue,
        visibility: item.visibility,
        ...(item.summary ? { summary: item.summary } : {}),
        ...(typeof latest.version === 'number' ? { expectedVersion: latest.version } : {}),
      });
      if (retryRes.ok) {
        const merged: CachedSlotEntry = {
          value: nextValue,
          version: retryRes.version,
          updatedAt: retryRes.updatedAt,
          visibility: item.visibility,
          summary: item.summary,
        };
        cache.set(item.key, merged);
        await persistLocalSlot(activeScope(), item.key, merged);
        return { ok: true, version: retryRes.version };
      }
      return { ok: false };
    }

    const code = readRuntimeErrorCode(putRes) as RuntimeDegradeCode;
    if (
      code === 'ENTITLEMENT_SUSPENDED'
      || code === 'ABUSE_SUSPENDED'
      || code === 'QUOTA_EXCEEDED'
      || code === 'CAPABILITY_DISABLED'
    ) {
      setDegraded(code, true);
    } else if (code === 'PAYLOAD_TOO_LARGE' || code === 'MAX_KEYS_EXCEEDED') {
      // Preserve last valid cloud save; keep cloud writable for other valid slots.
      setDegraded(code, false);
    } else {
      setDegraded('OFFLINE_OR_UNAVAILABLE', false);
    }
    return { ok: false, degradeCode: code };
  }

  async function flushDirtyWrites(): Promise<SdkResult> {
    clearDebounce();
    if (dirtyQueue.size === 0) {
      return { ok: true, provider: isLocalFallback ? 'local' : 'opengame-runtime' };
    }
    if (flushInFlight) {
      return flushInFlight;
    }
    const run = (async (): Promise<SdkResult> => {
      if (isLocalFallback || !runtime || !cloudWritable) {
        dirtyQueue.clear();
        return {
          ok: true,
          provider: 'local',
          code: degradeReason ?? undefined,
        };
      }
      const token = await ensureRuntimeTokenForCloudOp();
      if (!token || !cloudWritable) {
        dirtyQueue.clear();
        return { ok: true, provider: 'local', code: degradeReason ?? 'OFFLINE_OR_UNAVAILABLE' };
      }
      const batch = [...dirtyQueue.values()];
      dirtyQueue.clear();
      for (const item of batch) {
        if (!cloudWritable) break;
        await flushSingleWrite(item, token);
      }
      return {
        ok: true,
        provider: cloudWritable ? 'opengame-runtime' : 'local',
        ...(degradeReason ? { code: degradeReason } : {}),
      };
    })();
    flushInFlight = run;
    try {
      return await run;
    } finally {
      flushInFlight = null;
    }
  }

  function scheduleDebouncedFlush(): void {
    if (disposed || debounceTimer !== null) return;
    if (debounceMs === 0) {
      void flushDirtyWrites();
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushDirtyWrites();
    }, debounceMs);
    (debounceTimer as { unref?: () => void }).unref?.();
  }

  // Automatic urgent flush on pagehide / visibilitychange (hidden)
  const cleanups: Array<() => void> = [];
  if (typeof scopeObj.addEventListener === 'function') {
    const onPageHide = () => {
      if (dirtyQueue.size > 0) void flushDirtyWrites();
    };
    const onVisibilityChange = () => {
      const doc = scopeObj.document as { visibilityState?: string } | undefined;
      if (doc?.visibilityState === 'hidden' && dirtyQueue.size > 0) {
        void flushDirtyWrites();
      }
    };
    const add = scopeObj.addEventListener as (ev: string, fn: () => void) => void;
    const remove = scopeObj.removeEventListener as ((ev: string, fn: () => void) => void) | undefined;
    try {
      add('pagehide', onPageHide);
      if (remove) cleanups.push(() => remove('pagehide', onPageHide));
      const doc = scopeObj.document as {
        addEventListener?: (ev: string, fn: () => void) => void;
        removeEventListener?: (ev: string, fn: () => void) => void;
      } | undefined;
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
        if (typeof doc.removeEventListener === 'function') {
          cleanups.push(() => doc.removeEventListener?.('visibilitychange', onVisibilityChange));
        }
      }
    } catch {
      // Ignore in non-DOM runtimes.
    }
  }

  async function hydrateFromCloud(): Promise<SdkResult> {
    await ensureLocalGuestProfile();
    await loadLocalCacheForScope(activeScope());
    if (isLocalFallback || !runtime) {
      hydrated = true;
      return { ok: true, provider: 'local' };
    }
    await ensureBootstrap();
    // Respect Lazy Guest Creation: if no server token exists yet (brand-new guest),
    // local cache IS the hydrated baseline without hitting /v1/auth/guest.
    if (!runtimeToken) {
      hydrated = true;
      return { ok: true, provider: 'local' };
    }
    const res = await runtime.getAllKv(runtimeToken);
    if (!res.ok) {
      hydrated = true;
      setDegraded((readRuntimeErrorCode(res) as RuntimeDegradeCode) || 'OFFLINE_OR_UNAVAILABLE', false);
      return { ok: true, provider: 'local', code: degradeReason ?? undefined };
    }
    for (const [key, entry] of Object.entries(res.entries)) {
      const normalized: CachedSlotEntry = {
        value: entry.value,
        version: typeof entry.version === 'number' ? entry.version : 1,
        updatedAt: entry.updatedAt,
        visibility: entry.visibility === 'public' ? 'public' : 'private',
        summary: entry.summary,
      };
      cache.set(key, normalized);
      await persistLocalSlot(activeScope(), key, normalized);
    }
    hydrated = true;
    return { ok: true, provider: 'opengame-runtime' };
  }

  const auth: GameBridgeAuth = {
    get provider() {
      return isLocalFallback ? 'local' : 'opendesign';
    },

    async ready(): Promise<GamePlayerProfile> {
      const current = await ensureLocalGuestProfile();
      await loadLocalCacheForScope(current.playerId);
      if (isLocalFallback) {
        hydrated = true;
      } else {
        await ensureBootstrap();
        hydrated = true;
      }
      return current;
    },

    getPlayer(): GamePlayerProfile | null {
      return player;
    },

    async signIn(): Promise<SdkResult<CloudSignInResult>> {
      const current = await ensureLocalGuestProfile();
      if (isLocalFallback || !runtime) {
        return { ok: false, provider: 'local', code: 'CAPABILITY_DISABLED' };
      }
      await ensureBootstrap();
      if (!authEnabled) {
        return { ok: false, provider: 'opendesign', code: 'CAPABILITY_DISABLED' };
      }
      if (!options.shellBridge) {
        return { ok: false, provider: 'opendesign', code: 'SHELL_BRIDGE_UNAVAILABLE' };
      }

      // Flush local dirty saves before switching identity.
      await flushDirtyWrites();

      const shellRes = await options.shellBridge.requestSignIn({ gameId });
      if (!shellRes.ok || !shellRes.credential) {
        return {
          ok: false,
          provider: 'opendesign',
          code: shellRes.cancelled ? 'AUTH_CANCELLED' : (shellRes.code ?? 'AUTH_FAILED'),
        };
      }

      const credential = shellRes.credential;
      const hasLocalProgress = cache.size > 0;
      const oldGuestScope = current.playerId;

      // If guest has no local progress and no server guest token, exchange directly.
      if (!hasLocalProgress && !runtimeToken) {
        const ex = await runtime.exchangeAuth(gameId, credential);
        if (!ex.ok) {
          return { ok: false, provider: 'opendesign', code: readRuntimeErrorCode(ex) };
        }
        runtimeToken = ex.token;
        player = ex.player;
        hydrated = false;
        await hydrateFromCloud();
        notifyAuthChange(player);
        return {
          ok: true,
          provider: 'opendesign',
          data: { player: ex.player, mergedFromGuest: false },
        };
      }

      // Ensure guest exists on server & flush any un-synced local progress before merge-guest.
      const guestToken = await ensureRuntimeTokenForCloudOp();
      if (!guestToken) {
        const ex = await runtime.exchangeAuth(gameId, credential);
        if (!ex.ok) {
          return { ok: false, provider: 'opendesign', code: readRuntimeErrorCode(ex) };
        }
        runtimeToken = ex.token;
        player = ex.player;
        hydrated = false;
        await hydrateFromCloud();
        notifyAuthChange(player);
        return {
          ok: true,
          provider: 'opendesign',
          data: { player: ex.player, mergedFromGuest: false },
        };
      }

      // Sync any local-only guest entries to server prior to merge-guest transaction.
      for (const [k, entry] of cache.entries()) {
        if (entry.version === 0 && cloudWritable) {
          await flushSingleWrite(
            { key: k, value: entry.value, visibility: entry.visibility, summary: entry.summary, expectedVersion: 0 },
            guestToken,
          );
        }
      }

      // Step 1: preview merge transaction
      const preview = await runtime.mergeGuest({
        gameId,
        guestToken,
        amrCredential: credential,
        conflictStrategy: 'preview',
      });

      if (preview.ok) {
        runtimeToken = preview.token;
        player = preview.player;
        guestSecret = null;
        await localStore.remove(META_SCOPE, GUEST_SECRET_META_KEY);
        await localStore.clearScope(oldGuestScope);
        hydrated = false;
        await hydrateFromCloud();
        notifyAuthChange(player);
        return {
          ok: true,
          provider: 'opendesign',
          data: { player: preview.player, mergedFromGuest: true, mergeStrategy: 'in_place' },
        };
      }

      if (!('conflict' in preview) || !preview.conflict) {
        return { ok: false, provider: 'opendesign', code: readRuntimeErrorCode(preview) };
      }

      // Step 2: branch conflict -> game onMergeConflict (auto-merge) or shell chooser fallback
      const resolution = await resolveConflict({
        reason: 'sign_in_merge',
        cloud: preview.cloud,
        guest: preview.guest,
      });
      if (!resolution) {
        return { ok: false, provider: 'opendesign', code: 'MERGE_CONFLICT_CANCELLED' };
      }

      const finalMerge = await runtime.mergeGuest({
        gameId,
        guestToken,
        amrCredential: credential,
        conflictStrategy: resolution.strategy,
        ...(resolution.strategy === 'custom_merge' ? { entries: resolution.entries } : {}),
      });
      if (!finalMerge.ok) {
        return {
          ok: false,
          provider: 'opendesign',
          code: 'conflict' in finalMerge && finalMerge.conflict ? 'MERGE_CONFLICT' : readRuntimeErrorCode(finalMerge),
        };
      }

      runtimeToken = finalMerge.token;
      player = finalMerge.player;
      guestSecret = null;
      await localStore.remove(META_SCOPE, GUEST_SECRET_META_KEY);
      await localStore.clearScope(oldGuestScope);
      hydrated = false;
      await hydrateFromCloud();
      notifyAuthChange(player);
      return {
        ok: true,
        provider: 'opendesign',
        data: {
          player: finalMerge.player,
          mergedFromGuest: true,
          mergeStrategy: resolution.strategy,
        },
      };
    },

    async signOut(): Promise<SdkResult> {
      clearDebounce();
      if (dirtyQueue.size > 0 && cloudWritable && runtimeToken) {
        await flushDirtyWrites();
      }
      const prevScope = activeScope();
      // PRD 3.1 shared-device isolation: wipe local cache for the signed-out account
      // while preserving all cloud saves safely on the server.
      await localStore.clearScope(prevScope);
      await localStore.remove(META_SCOPE, GUEST_ID_META_KEY);
      await localStore.remove(META_SCOPE, GUEST_SECRET_META_KEY);
      cache.clear();
      dirtyQueue.clear();
      runtimeToken = null;
      guestSecret = null;
      player = null;

      const freshGuest = await ensureLocalGuestProfile();
      hydrated = true;
      notifyAuthChange(freshGuest);
      return { ok: true, provider: isLocalFallback ? 'local' : 'opendesign' };
    },

    onAuthChange(cb: (next: GamePlayerProfile | null) => void): () => void {
      authListeners.add(cb);
      return () => {
        authListeners.delete(cb);
      };
    },

    onMergeConflict(cb: MergeConflictHandler): () => void {
      mergeConflictHandler = cb;
      return () => {
        if (mergeConflictHandler === cb) {
          mergeConflictHandler = null;
        }
      };
    },
  };

  const storage: CloudStorageExtensions = {
    get provider() {
      return isLocalFallback || !cloudWritable ? 'local' : 'opengame-runtime';
    },
    get hydrated() {
      return hydrated;
    },
    get cloudWritable() {
      return cloudWritable;
    },
    getDegradeReason(): RuntimeDegradeCode | null {
      return degradeReason;
    },

    async getJson<T>(key: string, fallback: T): Promise<T> {
      const clean = sanitizeSlotKey(key);
      if (!clean) return fallback;
      await ensureLocalGuestProfile();
      if (!hydrated) {
        await hydrateFromCloud();
      }
      const hit = cache.get(clean);
      if (hit !== undefined) {
        return hit.value as T;
      }
      return fallback;
    },

    async setJson(
      key: string,
      value: unknown,
      opts: CloudStorageSaveOptions = {},
    ): Promise<SdkResult<CloudStorageSetResult>> {
      const clean = sanitizeSlotKey(key);
      if (!clean) {
        return { ok: false, provider: storage.provider, code: 'INVALID_SLOT_KEY' };
      }
      await ensureLocalGuestProfile();

      // Cold-start hydration barrier: never let an early empty write overwrite existing cloud saves.
      if (!hydrated) {
        return {
          ok: false,
          provider: storage.provider,
          code: 'NOT_HYDRATED',
          message: 'Wait for storage.hydrate() or auth.ready() before writing saves.',
        };
      }

      let serialized: string;
      try {
        serialized = JSON.stringify(value);
      } catch {
        return { ok: false, provider: storage.provider, code: 'SERIALIZE_FAILED' };
      }
      if (typeof serialized !== 'string') {
        return { ok: false, provider: storage.provider, code: 'SERIALIZE_FAILED' };
      }

      const existing = cache.get(clean);
      const visibility: CloudSaveVisibility = opts.visibility === 'public' ? 'public' : 'private';
      const summary = sanitizePlainText(opts.summary);
      const entryBytes = utf8ByteLength(serialized);

      // Guard 1: Hard per-player key cap (prevents AI dynamic-key write amplification).
      if (!existing && cache.size >= maxKeysPerPlayer) {
        setDegraded('MAX_KEYS_EXCEEDED', false);
        return {
          ok: true,
          provider: 'local',
          code: 'MAX_KEYS_EXCEEDED',
          data: { degradedToLocal: true, degradeCode: 'MAX_KEYS_EXCEEDED' },
        };
      }

      // Guard 2: 256 KiB silent payload protection (preserve last valid cloud save, zero player crash).
      if (entryBytes > maxEntryBytes) {
        setDegraded('PAYLOAD_TOO_LARGE', false);
        const localOnlyEntry: CachedSlotEntry = {
          value,
          version: existing?.version ?? 0,
          updatedAt: new Date(now()).toISOString(),
          visibility,
          summary,
        };
        cache.set(clean, localOnlyEntry);
        await persistLocalSlot(activeScope(), clean, localOnlyEntry);
        return {
          ok: true,
          provider: 'local',
          code: 'PAYLOAD_TOO_LARGE',
          data: { degradedToLocal: true, degradeCode: 'PAYLOAD_TOO_LARGE' },
        };
      }

      const nextEntry: CachedSlotEntry = {
        value,
        version: existing?.version ?? 0,
        updatedAt: new Date(now()).toISOString(),
        visibility,
        summary,
      };
      cache.set(clean, nextEntry);
      await persistLocalSlot(activeScope(), clean, nextEntry);

      // Local-only / suspended / quota-exceeded silent degradation
      if (isLocalFallback || !runtime || !cloudWritable) {
        return {
          ok: true,
          provider: 'local',
          ...(degradeReason ? { code: degradeReason } : {}),
          data: {
            degradedToLocal: true,
            ...(degradeReason ? { degradeCode: degradeReason } : {}),
          },
        };
      }

      const pending: PendingCloudWrite = {
        key: clean,
        value,
        visibility,
        summary,
        expectedVersion: opts.expectedVersion ?? existing?.version,
      };

      if (opts.immediate) {
        const token = await ensureRuntimeTokenForCloudOp();
        if (!token || !cloudWritable) {
          return {
            ok: true,
            provider: 'local',
            code: degradeReason ?? 'OFFLINE_OR_UNAVAILABLE',
            data: { degradedToLocal: true, degradeCode: degradeReason ?? 'OFFLINE_OR_UNAVAILABLE' },
          };
        }
        const res = await flushSingleWrite(pending, token);
        if (!res.ok) {
          return {
            ok: true,
            provider: 'local',
            code: res.degradeCode ?? degradeReason ?? 'OFFLINE_OR_UNAVAILABLE',
            data: { degradedToLocal: true, degradeCode: res.degradeCode ?? degradeReason ?? 'OFFLINE_OR_UNAVAILABLE' },
          };
        }
        return {
          ok: true,
          provider: 'opengame-runtime',
          data: { version: res.version, degradedToLocal: false },
        };
      }

      dirtyQueue.set(clean, pending);
      scheduleDebouncedFlush();
      return {
        ok: true,
        provider: 'opengame-runtime',
        data: { version: existing?.version, degradedToLocal: false },
      };
    },

    async remove(key: string): Promise<SdkResult> {
      const clean = sanitizeSlotKey(key);
      if (!clean) return { ok: false, provider: storage.provider, code: 'INVALID_SLOT_KEY' };
      await ensureLocalGuestProfile();
      dirtyQueue.delete(clean);
      cache.delete(clean);
      await localStore.remove(activeScope(), clean);
      if (isLocalFallback || !runtime || !cloudWritable || !runtimeToken) {
        return { ok: true, provider: 'local' };
      }
      const res = await runtime.deleteKv(runtimeToken, clean);
      if (!res.ok) {
        return { ok: false, provider: 'opengame-runtime', code: readRuntimeErrorCode(res) };
      }
      return { ok: true, provider: 'opengame-runtime' };
    },

    async getPublic<T>(targetPlayerId: string, key: string): Promise<T | null> {
      const clean = sanitizeSlotKey(key);
      const pid = typeof targetPlayerId === 'string' ? targetPlayerId.trim() : '';
      if (!clean || !pid || isLocalFallback || !runtime) return null;
      const token = await ensureRuntimeTokenForCloudOp();
      if (!token) return null;
      const res = await runtime.getPublicKv(token, pid, clean);
      if (!res.ok || !res.entry) return null;
      return res.entry.value as T;
    },

    hydrate: hydrateFromCloud,
    flush: flushDirtyWrites,
  };

  return {
    gameId,
    environment,
    isLocalFallback,
    auth,
    storage,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearDebounce();
      if (dirtyQueue.size > 0) {
        void flushDirtyWrites();
      }
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          // Ignore cleanup errors.
        }
      }
      cleanups.length = 0;
      authListeners.clear();
    },
  };
}
