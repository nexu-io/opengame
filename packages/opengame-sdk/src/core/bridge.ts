/**
 * Thin `@opengame/sdk` kernel (`SdkKernel`).
 * Owns plugin registration (`use()`), unified lifecycle (including OpenPaaS / MiniGame
 * `onShow` / `onHide` / `onAudioInterruption*` hooks and adapter lifecycle forwarding),
 * ref-counted `AudioGuard` mute locks, and a structured event bus.
 */
import { createSdkAbortController } from './abort.ts';
import { GAME_SDK_ALL_GLOBAL_NAMES, GAME_SDK_CONFIG } from './config.ts';
import { detectSdkEnvironment } from './env.ts';
import type {
  GameBridgeCore,
  GameBridgeLifecycle,
  LifecycleEventName,
  SdkAudioService,
  SdkEnvironment,
  SdkEvent,
  SdkHostPlatform,
  SdkModule,
  SdkModuleContext,
  SdkPauseHandler,
  SdkRuntimeMode,
} from './types.ts';

export const OPENGAME_SDK_VERSION = '0.1.0';

export interface CreateGameBridgeOptions {
  mode?: SdkRuntimeMode;
  host?: SdkHostPlatform;
  globalScope?: Record<string, unknown>;
  now?: () => number;
}

interface HostAudioCtrl {
  acquireMute?(source?: string): void;
  releaseMute?(source?: string): void;
  isMuted?(): boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function createAudioService(scope: Record<string, unknown>): SdkAudioService & { releaseAll(): void } {
  const localSources = new Map<string, Array<HostAudioCtrl | null>>();

  function hostCtrl(): HostAudioCtrl | null {
    const candidate = scope.__OM_AUDIO_GUARD_CTRL__;
    if (!isObject(candidate)) return null;
    if (typeof candidate.acquireMute !== 'function' || typeof candidate.releaseMute !== 'function') {
      return null;
    }
    return candidate as HostAudioCtrl;
  }

  return {
    acquireMute(source: string): boolean {
      const key = source.trim() || 'sdk';
      const ctrl = hostCtrl();
      if (ctrl) {
        try {
          ctrl.acquireMute?.(key);
        } catch {
          return false;
        }
      }
      const stack = localSources.get(key) ?? [];
      stack.push(ctrl);
      localSources.set(key, stack);
      return true;
    },
    releaseMute(source: string): void {
      const key = source.trim() || 'sdk';
      const stack = localSources.get(key);
      if (!stack || stack.length === 0) return;
      const originalCtrl = stack.pop() ?? null;
      if (stack.length === 0) localSources.delete(key);
      const targetCtrl = originalCtrl ?? hostCtrl();
      if (targetCtrl) {
        try {
          targetCtrl.releaseMute?.(key);
        } catch {
          // Ignore host release errors.
        }
      }
    },
    releaseAll(): void {
      for (const [key, stack] of [...localSources.entries()]) {
        localSources.delete(key);
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          const targetCtrl = stack[i] ?? hostCtrl();
          if (targetCtrl) {
            try {
              targetCtrl.releaseMute?.(key);
            } catch {
              // Ignore host release errors on teardown.
            }
          }
        }
      }
    },
    isMuted(): boolean {
      const ctrl = hostCtrl();
      if (ctrl && typeof ctrl.isMuted === 'function') {
        try {
          if (ctrl.isMuted()) return true;
        } catch {
          // Fall through to local count.
        }
      }
      for (const stack of localSources.values()) {
        if (stack.length > 0) return true;
      }
      return false;
    },
  };
}

export function createGameBridge(options: CreateGameBridgeOptions = {}): GameBridgeCore {
  const scope = options.globalScope ?? (globalThis as unknown as Record<string, unknown>);
  const now = options.now ?? (() => Date.now());
  const env: SdkEnvironment = detectSdkEnvironment({
    mode: options.mode,
    host: options.host,
    globalScope: scope,
  });
  const audio = createAudioService(scope);

  type LifecycleListener = (event: LifecycleEventName) => void | boolean | Promise<void | boolean>;
  const eventListeners = new Set<(event: SdkEvent) => void>();
  const lifecycleListeners = new Set<LifecycleListener>();
  const readyRetryListeners = new Set<LifecycleListener>();
  const suspendListeners = new Set<() => void>();
  const resumeListeners = new Set<() => void>();
  const moduleNames: string[] = [];
  const moduleDisposers: Array<{ name: string; dispose: () => void }> = [];
  const hostCleanups: Array<() => void> = [];

  let firstFrameSent = false;
  let readySent = false;
  let gameplayActive = false;
  let disposed = false;
  let pauseHandler: SdkPauseHandler | null = null;

  function emit(module: string, type: string, payload: Record<string, unknown> = {}): void {
    if (disposed) return;
    const event: SdkEvent = { module, type, timestamp: now(), payload };
    for (const listener of [...eventListeners]) {
      try {
        listener(event);
      } catch {
        // Never let telemetry listeners break SDK execution.
      }
    }
  }

  function invokeLifecycleListener(listener: LifecycleListener, event: LifecycleEventName): void {
    try {
      const outcome = listener(event);
      if (event === 'ready') {
        if (outcome === false) {
          if (!disposed && lifecycleListeners.has(listener)) readyRetryListeners.add(listener);
        } else if (outcome && typeof (outcome as Promise<unknown>).then === 'function') {
          void (outcome as Promise<unknown>).then(
            (val) => {
              if (val === false && !disposed && lifecycleListeners.has(listener)) {
                readyRetryListeners.add(listener);
              }
            },
            () => {
              if (!disposed && lifecycleListeners.has(listener)) {
                readyRetryListeners.add(listener);
              }
            },
          );
        }
      }
    } catch {
      if (event === 'ready' && !disposed && lifecycleListeners.has(listener)) {
        readyRetryListeners.add(listener);
      }
    }
  }

  function dispatchLifecycle(event: LifecycleEventName): void {
    emit('core', event, {});
    for (const listener of [...lifecycleListeners]) {
      invokeLifecycleListener(listener, event);
    }
  }

  function triggerSuspend(reason: LifecycleEventName): void {
    if (disposed) return;
    dispatchLifecycle(reason);
    for (const fn of [...suspendListeners]) {
      try { fn(); } catch { /* ignore */ }
    }
    try { pauseHandler?.onPause?.(); } catch { /* ignore */ }
  }

  function triggerResume(reason: LifecycleEventName): void {
    if (disposed) return;
    dispatchLifecycle(reason);
    for (const fn of [...resumeListeners]) {
      try { fn(); } catch { /* ignore */ }
    }
    try { pauseHandler?.onResume?.(); } catch { /* ignore */ }
  }

  // Bind host-native suspend/resume & audio interruption hooks automatically.
  function bindHostLifecycle(): void {
    if (env.host === 'openpaas' || env.host === 'wechat' || env.host === 'douyin') {
      const hostKey = env.host === 'openpaas' ? 'sud' : env.host === 'douyin' ? 'tt' : 'wx';
      const api = scope[hostKey];
      if (isObject(api)) {
        const onHide = () => triggerSuspend('hostHide');
        const onShow = () => triggerResume('hostShow');
        const onIntBegin = () => {
          audio.acquireMute('host_interrupt');
          triggerSuspend('audioInterruptBegin');
        };
        const onIntEnd = () => {
          audio.releaseMute('host_interrupt');
          triggerResume('audioInterruptEnd');
        };
        if (typeof api.onHide === 'function') {
          api.onHide(onHide);
          if (typeof api.offHide === 'function') hostCleanups.push(() => (api.offHide as (fn: () => void) => void)(onHide));
        }
        if (typeof api.onShow === 'function') {
          api.onShow(onShow);
          if (typeof api.offShow === 'function') hostCleanups.push(() => (api.offShow as (fn: () => void) => void)(onShow));
        }
        if (typeof api.onAudioInterruptionBegin === 'function') {
          api.onAudioInterruptionBegin(onIntBegin);
          if (typeof api.offAudioInterruptionBegin === 'function') {
            hostCleanups.push(() => (api.offAudioInterruptionBegin as (fn: () => void) => void)(onIntBegin));
          }
        }
        if (typeof api.onAudioInterruptionEnd === 'function') {
          api.onAudioInterruptionEnd(onIntEnd);
          if (typeof api.offAudioInterruptionEnd === 'function') {
            hostCleanups.push(() => (api.offAudioInterruptionEnd as (fn: () => void) => void)(onIntEnd));
          }
        }
      }
    }
  }
  bindHostLifecycle();

  const lifecycle: GameBridgeLifecycle = {
    firstFrameReady() {
      if (disposed || firstFrameSent) return;
      firstFrameSent = true;
      dispatchLifecycle('firstFrameReady');
    },
    ready() {
      if (disposed) return;
      if (readySent) {
        if (readyRetryListeners.size > 0) {
          const pending = [...readyRetryListeners];
          readyRetryListeners.clear();
          for (const listener of pending) {
            invokeLifecycleListener(listener, 'ready');
          }
        }
        return;
      }
      if (!firstFrameSent) {
        firstFrameSent = true;
        dispatchLifecycle('firstFrameReady');
      }
      readySent = true;
      dispatchLifecycle('ready');
    },
    gameplayStart() {
      if (disposed || gameplayActive) return;
      gameplayActive = true;
      dispatchLifecycle('gameplayStart');
    },
    gameplayStop() {
      if (disposed || !gameplayActive) return;
      gameplayActive = false;
      dispatchLifecycle('gameplayStop');
    },
    onSuspend(listener: () => void) {
      suspendListeners.add(listener);
      return () => { suspendListeners.delete(listener); };
    },
    onResume(listener: () => void) {
      resumeListeners.add(listener);
      return () => { resumeListeners.delete(listener); };
    },
  };

  const ctx: SdkModuleContext = {
    env,
    host: scope,
    now,
    audio,
    createAbortController: createSdkAbortController,
    emit,
    onLifecycle(listener) {
      lifecycleListeners.add(listener);
      return () => {
        lifecycleListeners.delete(listener);
        readyRetryListeners.delete(listener);
      };
    },
    getPauseHandler: () => pauseHandler,
  };

  const bridge: GameBridgeCore & Record<string, unknown> = {
    sdkVersion: OPENGAME_SDK_VERSION,
    env,
    lifecycle,
    get capabilities() {
      return [...moduleNames];
    },
    has(moduleName: string) {
      return moduleNames.includes(moduleName);
    },
    setPauseHandler(handler: SdkPauseHandler | null) {
      pauseHandler = handler
        ? {
            onPause: typeof handler.onPause === 'function' ? handler.onPause : undefined,
            onResume: typeof handler.onResume === 'function' ? handler.onResume : undefined,
          }
        : null;
    },
    onEvent(listener: (event: SdkEvent) => void) {
      eventListeners.add(listener);
      return () => { eventListeners.delete(listener); };
    },
    use<TName extends string, TApi>(module: SdkModule<TName, TApi>) {
      if (disposed) {
        throw new Error(`Cannot register module "${module.name}" after GameBridge has been disposed`);
      }
      if (!module.name || typeof module.name !== 'string') {
        throw new Error('SDK module name must be a non-empty string');
      }
      if (moduleNames.includes(module.name)) {
        throw new Error(`SDK module "${module.name}" is already registered`);
      }
      const { api, dispose } = module.setup(ctx);
      moduleNames.push(module.name);
      if (dispose) moduleDisposers.push({ name: module.name, dispose });
      bridge[module.name] = api;
      emit('core', 'module_registered', { name: module.name, version: module.version });
      return bridge as unknown as typeof bridge & Record<TName, TApi>;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of [...moduleDisposers].reverse()) {
        try { entry.dispose(); } catch { /* ignore */ }
      }
      moduleDisposers.length = 0;
      for (const cleanup of [...hostCleanups]) {
        try { cleanup(); } catch { /* ignore */ }
      }
      hostCleanups.length = 0;
      audio.releaseAll();
      eventListeners.clear();
      lifecycleListeners.clear();
      readyRetryListeners.clear();
      suspendListeners.clear();
      resumeListeners.clear();
      pauseHandler = null;
    },
  };

  return bridge;
}

/**
 * Installs the bridge onto `globalScope[GAME_SDK_CONFIG.globalName]` (default `OpenDesignGameSDK`)
 * and mirrors every backwards-compatible alias (`OpenGameSDK`, `GameBridge`, `OpenGamePlaygama`)
 * to the same instance while preserving unrelated existing properties and live getters.
 */
export function installGameBridge<T extends GameBridgeCore>(
  bridge: T,
  globalScope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
  globalName: string = GAME_SDK_CONFIG.globalName,
): T {
  const names = [globalName, ...GAME_SDK_ALL_GLOBAL_NAMES].filter(
    (name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx,
  );
  for (const name of names) {
    const existing = isObject(globalScope[name]) ? globalScope[name] : null;
    if (existing && existing !== (bridge as unknown)) {
      for (const key of Object.keys(existing)) {
        if (!(key in bridge)) {
          (bridge as Record<string, unknown>)[key] = existing[key];
        }
      }
    }
  }
  for (const name of names) {
    globalScope[name] = bridge;
  }
  return bridge;
}
