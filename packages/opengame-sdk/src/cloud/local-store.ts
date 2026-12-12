/**
 * Scoped local persistence adapter for `@opendesignai/game-sdk/cloud`.
 *
 * Isolation & resilience guarantees:
 * - Prefixes every key by `og_cloud:<gameId>:<scope>:` so switching or signing out of an
 *   account wipes ONLY that account's local state on shared devices (PRD 3.1).
 * - Prefers same-origin ShellAuthBridge storage (when inside strict null-origin `/play/:slug`
 *   sandboxes), then browser `localStorage`, and silently degrades to an in-memory Map in
 *   strict incognito/sandbox environments without ever throwing.
 */
import type { ShellAuthBridge } from './types.ts';

export interface ScopedLocalStore {
  readonly backing: 'shell' | 'localStorage' | 'memory';
  get(scope: string, key: string): Promise<string | null>;
  set(scope: string, key: string, value: string): Promise<void>;
  remove(scope: string, key: string): Promise<void>;
  listKeys(scope: string): Promise<string[]>;
  clearScope(scope: string): Promise<void>;
}

function resolveBrowserLocalStorage(scope: Record<string, unknown>): Storage | null {
  try {
    const candidate = scope.localStorage as Storage | undefined;
    if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
      return null;
    }
    const probe = '__og_cloud_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

export function createScopedLocalStore(opts: {
  gameId: string;
  globalScope?: Record<string, unknown>;
  shellBridge?: ShellAuthBridge;
}): ScopedLocalStore {
  const rootPrefix = `og_cloud:${opts.gameId}:`;
  const memory = new Map<string, string>();
  const scopeObj = opts.globalScope ?? (typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {});
  const shell = opts.shellBridge;
  const hasShellStorage = Boolean(
    shell
      && typeof shell.readLocal === 'function'
      && typeof shell.writeLocal === 'function'
      && typeof shell.removeLocal === 'function',
  );
  const webStorage = hasShellStorage ? null : resolveBrowserLocalStorage(scopeObj);
  const backing: ScopedLocalStore['backing'] = hasShellStorage ? 'shell' : webStorage ? 'localStorage' : 'memory';

  function fullKey(scope: string, key: string): string {
    return `${rootPrefix}${scope}:${key}`;
  }

  function scopePrefix(scope: string): string {
    return `${rootPrefix}${scope}:`;
  }

  return {
    backing,

    async get(scope: string, key: string): Promise<string | null> {
      const fk = fullKey(scope, key);
      if (hasShellStorage && shell?.readLocal) {
        try {
          const val = await shell.readLocal(fk);
          if (typeof val === 'string') {
            memory.set(fk, val);
            return val;
          }
          return null;
        } catch {
          return memory.get(fk) ?? null;
        }
      }
      if (webStorage) {
        try {
          const val = webStorage.getItem(fk);
          if (typeof val === 'string') memory.set(fk, val);
          return val;
        } catch {
          return memory.get(fk) ?? null;
        }
      }
      return memory.get(fk) ?? null;
    },

    async set(scope: string, key: string, value: string): Promise<void> {
      const fk = fullKey(scope, key);
      memory.set(fk, value);
      if (hasShellStorage && shell?.writeLocal) {
        try {
          await shell.writeLocal(fk, value);
        } catch {
          // Keep memory copy; never throw into game code.
        }
        return;
      }
      if (webStorage) {
        try {
          webStorage.setItem(fk, value);
        } catch {
          // Quota or private-mode restriction: keep in memory silently.
        }
      }
    },

    async remove(scope: string, key: string): Promise<void> {
      const fk = fullKey(scope, key);
      memory.delete(fk);
      if (hasShellStorage && shell?.removeLocal) {
        try {
          await shell.removeLocal(fk);
        } catch {
          // Ignore host storage cleanup error.
        }
        return;
      }
      if (webStorage) {
        try {
          webStorage.removeItem(fk);
        } catch {
          // Ignore.
        }
      }
    },

    async listKeys(scope: string): Promise<string[]> {
      const prefix = scopePrefix(scope);
      const keys = new Set<string>();
      for (const fk of memory.keys()) {
        if (fk.startsWith(prefix)) keys.add(fk.slice(prefix.length));
      }
      if (hasShellStorage && shell?.listLocalKeys) {
        try {
          const listed = await shell.listLocalKeys(prefix);
          for (const fk of listed) {
            if (typeof fk === 'string' && fk.startsWith(prefix)) {
              keys.add(fk.slice(prefix.length));
            }
          }
        } catch {
          // Use memory keys.
        }
      } else if (webStorage) {
        try {
          for (let i = 0; i < webStorage.length; i += 1) {
            const fk = webStorage.key(i);
            if (fk && fk.startsWith(prefix)) {
              keys.add(fk.slice(prefix.length));
            }
          }
        } catch {
          // Use memory keys.
        }
      }
      return [...keys];
    },

    async clearScope(scope: string): Promise<void> {
      const keys = await this.listKeys(scope);
      for (const k of keys) {
        await this.remove(scope, k);
      }
    },
  };
}
