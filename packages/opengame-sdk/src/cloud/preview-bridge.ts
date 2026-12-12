/**
 * Isolated Studio Preview Self-Check Bridge (OPEND-6750 PRD 5.2).
 *
 * Allows creators to verify all 4 Phase 1 value-added flows inside Studio preview within
 * 1 minute without publishing or polluting production analytics dashboards:
 * 1. Switch between Guest / Test Account A / Test Account B with isolated saves
 * 2. Simulate exit & reopen to verify cloud load restoration
 * 3. Simulate a branch merge conflict modal
 * 4. Capture and stream preview-only custom metrics (`environment: 'preview'`)
 */
import type { SdkResult } from '../core/types.ts';
import type {
  CloudSaveSnapshotEntry,
  CloudSignInResult,
  GamePlayerProfile,
  MergeConflictHandler,
  MergeConflictResolution,
  PreviewMetricEvent,
  PreviewSelfCheckBridge,
  PreviewSelfCheckMode,
} from './types.ts';

const PERSONA_PROFILES: Record<PreviewSelfCheckMode, GamePlayerProfile> = {
  guest: {
    playerId: 'preview_guest',
    playerType: 'guest',
    authProvider: 'guest',
    displayName: 'Preview Guest',
  },
  test_account_a: {
    playerId: 'preview_user_a',
    playerType: 'registered',
    authProvider: 'opendesign',
    displayName: 'Test Account A',
  },
  test_account_b: {
    playerId: 'preview_user_b',
    playerType: 'registered',
    authProvider: 'opendesign',
    displayName: 'Test Account B',
  },
};

export interface PreviewSelfCheckBridgeOptions {
  readonly now?: () => number;
  readonly onIdentitySwitched?: (profile: GamePlayerProfile, entries: Record<string, unknown>) => void | Promise<void>;
  readonly onReopenRequested?: (profile: GamePlayerProfile, entries: Record<string, unknown>) => void | Promise<void>;
  readonly onMergeConflict?: MergeConflictHandler;
}

export interface PreviewSelfCheckController extends PreviewSelfCheckBridge {
  /** Read/write isolated in-memory saves for the currently active preview persona. */
  getPersonaSave<T>(key: string, fallback: T): T;
  setPersonaSave(key: string, value: unknown): void;
  getAllPersonaSaves(): Record<string, unknown>;
  reset(): void;
}

export function createPreviewSelfCheckBridge(
  options: PreviewSelfCheckBridgeOptions = {},
): PreviewSelfCheckController {
  const now = options.now ?? (() => Date.now());
  let currentMode: PreviewSelfCheckMode = 'guest';
  const personaStores: Record<PreviewSelfCheckMode, Map<string, CloudSaveSnapshotEntry>> = {
    guest: new Map(),
    test_account_a: new Map(),
    test_account_b: new Map(),
  };
  const metricCounts = new Map<string, number>();
  const capturedMetrics: PreviewMetricEvent[] = [];
  const metricListeners = new Set<(event: PreviewMetricEvent) => void>();

  function exportPersonaPlainValues(mode: PreviewSelfCheckMode): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, entry] of personaStores[mode].entries()) {
      out[k] = entry.value;
    }
    return out;
  }

  function exportPersonaSnapshots(mode: PreviewSelfCheckMode): Record<string, CloudSaveSnapshotEntry> {
    const out: Record<string, CloudSaveSnapshotEntry> = {};
    for (const [k, entry] of personaStores[mode].entries()) {
      out[k] = { ...entry };
    }
    return out;
  }

  return {
    environment: 'preview',

    getMode(): PreviewSelfCheckMode {
      return currentMode;
    },

    async switchIdentity(mode: PreviewSelfCheckMode): Promise<GamePlayerProfile> {
      currentMode = mode;
      const profile = PERSONA_PROFILES[mode];
      await options.onIdentitySwitched?.(profile, exportPersonaPlainValues(mode));
      return profile;
    },

    async simulateReopen(): Promise<SdkResult> {
      const profile = PERSONA_PROFILES[currentMode];
      await options.onReopenRequested?.(profile, exportPersonaPlainValues(currentMode));
      return { ok: true, provider: 'preview-self-check' };
    },

    async simulateMergeConflict(opts?: {
      cloudEntries?: Readonly<Record<string, CloudSaveSnapshotEntry>>;
    }): Promise<SdkResult<CloudSignInResult>> {
      const isoNow = new Date(now()).toISOString();
      const cloudEntries: Readonly<Record<string, CloudSaveSnapshotEntry>> = opts?.cloudEntries ?? {
        progress: {
          value: { level: 10, coins: 2450, branch: 'A' },
          updatedAt: isoNow,
          version: 12,
          summary: 'Level 10 · 2,450 coins (Cloud)',
        },
      };
      const guestSnapshots = exportPersonaSnapshots('guest');
      const guestEntries: Readonly<Record<string, CloudSaveSnapshotEntry>> =
        Object.keys(guestSnapshots).length > 0
          ? guestSnapshots
          : {
              progress: {
                value: { level: 3, coins: 360, branch: 'B' },
                updatedAt: isoNow,
                version: 1,
                summary: 'Level 3 · 360 coins (Local Guest)',
              },
            };

      let resolution: MergeConflictResolution | null | undefined = null;
      if (options.onMergeConflict) {
        resolution = await options.onMergeConflict({
          reason: 'sign_in_merge',
          cloud: cloudEntries,
          guest: guestEntries,
        });
      }
      if (!resolution) {
        return { ok: false, provider: 'preview-self-check', code: 'MERGE_CONFLICT_CANCELLED' };
      }

      currentMode = 'test_account_a';
      const targetStore = personaStores.test_account_a;
      targetStore.clear();

      if (resolution.strategy === 'keep_cloud') {
        for (const [k, entry] of Object.entries(cloudEntries)) {
          targetStore.set(k, { ...entry });
        }
      } else if (resolution.strategy === 'keep_guest') {
        for (const [k, entry] of Object.entries(guestEntries)) {
          targetStore.set(k, { ...entry });
        }
      } else if (resolution.strategy === 'custom_merge') {
        for (const [k, val] of Object.entries(resolution.entries)) {
          targetStore.set(k, { value: val, updatedAt: isoNow, version: 13 });
        }
      }

      const profile = PERSONA_PROFILES.test_account_a;
      await options.onIdentitySwitched?.(profile, exportPersonaPlainValues('test_account_a'));
      return {
        ok: true,
        provider: 'preview-self-check',
        data: {
          player: profile,
          mergedFromGuest: true,
          mergeStrategy: resolution.strategy,
        },
      };
    },

    recordPreviewMetric(name: string, properties: Record<string, unknown> = {}): void {
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName) return;
      const nextCount = (metricCounts.get(cleanName) ?? 0) + 1;
      metricCounts.set(cleanName, nextCount);
      const event: PreviewMetricEvent = {
        name: cleanName,
        properties: { ...properties, environment: 'preview' },
        count: nextCount,
        occurredAt: new Date(now()).toISOString(),
      };
      capturedMetrics.push(event);
      for (const listener of metricListeners) {
        try {
          listener(event);
        } catch {
          // Never throw into game code.
        }
      }
    },

    getCapturedMetrics(): readonly PreviewMetricEvent[] {
      return [...capturedMetrics];
    },

    onPreviewMetricCaptured(cb: (event: PreviewMetricEvent) => void): () => void {
      metricListeners.add(cb);
      return () => {
        metricListeners.delete(cb);
      };
    },

    getPersonaSave<T>(key: string, fallback: T): T {
      const entry = personaStores[currentMode].get(key);
      return entry ? (entry.value as T) : fallback;
    },

    setPersonaSave(key: string, value: unknown): void {
      const existing = personaStores[currentMode].get(key);
      personaStores[currentMode].set(key, {
        value,
        version: (existing?.version ?? 0) + 1,
        updatedAt: new Date(now()).toISOString(),
      });
    },

    getAllPersonaSaves(): Record<string, unknown> {
      return exportPersonaPlainValues(currentMode);
    },

    reset(): void {
      currentMode = 'guest';
      personaStores.guest.clear();
      personaStores.test_account_a.clear();
      personaStores.test_account_b.clear();
      metricCounts.clear();
      capturedMetrics.length = 0;
    },
  };
}
