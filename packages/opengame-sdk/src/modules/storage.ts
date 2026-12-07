/**
 * Cross-platform persistence module (`GameBridge.storage`).
 * Supports SUD OpenPaaS (`sud.*StorageSync`), WeChat/Douyin (`wx/tt.*StorageSync`),
 * preinstalled Playgama/mock bridge storage, Web `localStorage` (quota-safe), and an
 * automatic in-memory fallback.
 */
import { GAME_SDK_ALL_GLOBAL_NAMES } from '../core/config.ts';
import type { SdkModule, SdkModuleContext, SdkResult } from '../core/types.ts';

export interface GameBridgeStorage {
  readonly provider: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<SdkResult>;
  remove(key: string): Promise<SdkResult>;
  clear(): Promise<SdkResult>;
  getJson<T>(key: string, fallback: T): Promise<T>;
  setJson(key: string, value: unknown): Promise<SdkResult>;
}

export interface StorageModuleOptions {
  /** Key namespace prefix so `clear()` never wipes unrelated host keys. Defaults to `'og:'`. */
  namespace?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function findPreinstalledBridgeStorage(host: Record<string, unknown>): GameBridgeStorage | null {
  const isMockHost = host.__omGameAdsMockInstalled === true;
  const isPlaygamaHost = host.__omPlaygamaBridgeInstalled === true;
  for (const name of GAME_SDK_ALL_GLOBAL_NAMES) {
    const candidate = host[name];
    if (!isObject(candidate) || !isObject(candidate.storage)) continue;
    const pre = candidate.storage;
    if (
      typeof pre.get !== 'function'
      || typeof pre.set !== 'function'
      || typeof pre.remove !== 'function'
      || typeof pre.clear !== 'function'
    ) {
      continue;
    }
    const provider = typeof pre.provider === 'string' ? pre.provider : '';
    const isMockStorage = provider === 'mock' || isMockHost;
    const isPlaygamaStorage = provider === 'playgama' || isPlaygamaHost;
    if (!isMockStorage && !isPlaygamaStorage) continue;

    const getProvider = () => (typeof pre.provider === 'string' && pre.provider ? pre.provider : isPlaygamaHost ? 'playgama' : 'mock');
    const api: GameBridgeStorage = {
      get provider() {
        return getProvider();
      },
      get: (key: string) => Promise.resolve((pre.get as (k: string) => Promise<string | null>)(key)),
      set: (key: string, value: string) => Promise.resolve((pre.set as (k: string, v: string) => Promise<SdkResult>)(key, value)),
      remove: (key: string) => Promise.resolve((pre.remove as (k: string) => Promise<SdkResult>)(key)),
      clear: () => Promise.resolve((pre.clear as () => Promise<SdkResult>)()),
      getJson: <T>(key: string, fallback: T) => {
        if (typeof pre.getJson === 'function') {
          return Promise.resolve((pre.getJson as <V>(k: string, fb: V) => Promise<V>)(key, fallback));
        }
        return api.get(key).then((raw) => {
          if (raw === null) return fallback;
          try { return JSON.parse(raw) as T; } catch { return fallback; }
        });
      },
      setJson: (key: string, value: unknown) => {
        if (typeof pre.setJson === 'function') {
          return Promise.resolve((pre.setJson as (k: string, v: unknown) => Promise<SdkResult>)(key, value));
        }
        let serialized: string;
        try {
          serialized = JSON.stringify(value);
        } catch {
          return Promise.resolve({ ok: false, provider: getProvider(), code: 'SERIALIZE_FAILED' });
        }
        if (typeof serialized !== 'string') {
          return Promise.resolve({ ok: false, provider: getProvider(), code: 'SERIALIZE_FAILED' });
        }
        return api.set(key, serialized);
      },
    };
    return api;
  }
  return null;
}

interface MiniGameStorageHost {
  getStorageSync?(key: string): unknown;
  setStorageSync?(key: string, data: string): void;
  removeStorageSync?(key: string): void;
  getStorageInfoSync?(): { keys?: string[] };
}

export function createStorageModule(options: StorageModuleOptions = {}): SdkModule<'storage', GameBridgeStorage> {
  const prefix = (options.namespace ?? 'og:').trim() || 'og:';

  return {
    name: 'storage',
    version: '1.0.0',
    setup(ctx: SdkModuleContext) {
      if (options.namespace === undefined) {
        const preinstalled = findPreinstalledBridgeStorage(ctx.host);
        if (preinstalled) {
          return { api: preinstalled };
        }
      }
      const memory = new Map<string, string>();

      // Resolve host backend once per setup.
      const host = ctx.host;
      let provider = 'memory';
      let miniHost: MiniGameStorageHost | null = null;
      let webStorage: Storage | null = null;

      if (ctx.env.host === 'openpaas' || ctx.env.host === 'wechat' || ctx.env.host === 'douyin') {
        const key = ctx.env.host === 'openpaas' ? 'sud' : ctx.env.host === 'douyin' ? 'tt' : 'wx';
        const candidate = host[key];
        if (isObject(candidate) && typeof candidate.getStorageSync === 'function' && typeof candidate.setStorageSync === 'function') {
          miniHost = candidate as MiniGameStorageHost;
          provider = ctx.env.host;
        }
      }

      if (!miniHost && isObject(host.localStorage)) {
        try {
          const candidate = host.localStorage as unknown as Storage;
          const probeKey = `${prefix}__probe__`;
          candidate.setItem(probeKey, '1');
          candidate.removeItem(probeKey);
          webStorage = candidate;
          provider = 'web';
        } catch {
          webStorage = null;
        }
      }

      function cleanKey(raw: string): string | null {
        if (typeof raw !== 'string') return null;
        const trimmed = raw.trim();
        return trimmed ? trimmed : null;
      }

      const api: GameBridgeStorage = {
        get provider() {
          return provider;
        },

        async get(key: string): Promise<string | null> {
          const clean = cleanKey(key);
          if (!clean) return null;
          if (miniHost) {
            try {
              const val = miniHost.getStorageSync?.(`${prefix}${clean}`);
              if (typeof val === 'string' && val.length > 0) return val;
              if (val === '' && memory.has(clean)) return '';
              return null;
            } catch {
              return memory.get(clean) ?? null;
            }
          }
          if (webStorage) {
            try {
              return webStorage.getItem(`${prefix}${clean}`);
            } catch {
              return memory.get(clean) ?? null;
            }
          }
          return memory.get(clean) ?? null;
        },

        async set(key: string, value: string): Promise<SdkResult> {
          const clean = cleanKey(key);
          if (!clean || typeof value !== 'string') {
            return { ok: false, provider, code: 'INVALID_ARGUMENT' };
          }
          memory.set(clean, value);
          if (miniHost) {
            try {
              miniHost.setStorageSync?.(`${prefix}${clean}`, value);
              ctx.emit('storage', 'set', { key: clean, provider });
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'STORAGE_WRITE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          if (webStorage) {
            try {
              webStorage.setItem(`${prefix}${clean}`, value);
              ctx.emit('storage', 'set', { key: clean, provider });
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'QUOTA_EXCEEDED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          ctx.emit('storage', 'set', { key: clean, provider });
          return { ok: true, provider };
        },

        async remove(key: string): Promise<SdkResult> {
          const clean = cleanKey(key);
          if (!clean) return { ok: false, provider, code: 'INVALID_ARGUMENT' };
          memory.delete(clean);
          if (miniHost) {
            try {
              miniHost.removeStorageSync?.(`${prefix}${clean}`);
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'STORAGE_WRITE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          if (webStorage) {
            try {
              webStorage.removeItem(`${prefix}${clean}`);
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'STORAGE_WRITE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          return { ok: true, provider };
        },

        async clear(): Promise<SdkResult> {
          memory.clear();
          if (miniHost) {
            try {
              const info = miniHost.getStorageInfoSync?.();
              const keys = Array.isArray(info?.keys) ? info.keys : [];
              for (const k of keys) {
                if (typeof k === 'string' && k.startsWith(prefix)) {
                  miniHost.removeStorageSync?.(k);
                }
              }
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'STORAGE_WRITE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          if (webStorage) {
            try {
              const toRemove: string[] = [];
              for (let i = 0; i < webStorage.length; i += 1) {
                const k = webStorage.key(i);
                if (k && k.startsWith(prefix)) toRemove.push(k);
              }
              for (const k of toRemove) webStorage.removeItem(k);
              return { ok: true, provider };
            } catch (err) {
              return { ok: false, provider, code: 'STORAGE_WRITE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }
          return { ok: true, provider };
        },

        async getJson<T>(key: string, fallback: T): Promise<T> {
          const raw = await api.get(key);
          if (raw === null) return fallback;
          try {
            return JSON.parse(raw) as T;
          } catch {
            return fallback;
          }
        },

        async setJson(key: string, value: unknown): Promise<SdkResult> {
          let serialized: string;
          try {
            serialized = JSON.stringify(value);
          } catch {
            return { ok: false, provider, code: 'SERIALIZE_FAILED' };
          }
          if (typeof serialized !== 'string') {
            return { ok: false, provider, code: 'SERIALIZE_FAILED' };
          }
          return api.set(key, serialized);
        },
      };

      return { api };
    },
  };
}
