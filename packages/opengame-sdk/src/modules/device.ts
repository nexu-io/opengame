/**
 * Device, haptics, and safe-area capsule geometry module (`GameBridge.device`).
 * Exposes `vibrate()` and `getViewport()` (including `menuButton` capsule bounds from
 * `sud.getMenuButtonBoundingClientRect()` / `wx.getMenuButtonBoundingClientRect()` so
 * games automatically clear host system capsules required by OpenPaaS/WeChat review).
 */
import type { SdkModule, SdkModuleContext, SdkResult } from '../core/types.ts';

export type HapticStyle = 'light' | 'medium' | 'heavy';

export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface CapsuleMenuRect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface DeviceViewportInfo {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly safeArea: SafeAreaInsets;
  readonly menuButton: CapsuleMenuRect | null;
}

export interface GameBridgeDevice {
  readonly provider: string;
  vibrate(style?: HapticStyle): SdkResult;
  getViewport(): DeviceViewportInfo;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseMenuRect(raw: unknown): CapsuleMenuRect | null {
  if (!isObject(raw)) return null;
  const width = finiteNumber(raw.width, 0);
  const height = finiteNumber(raw.height, 0);
  if (width <= 0 || height <= 0) return null;
  const left = finiteNumber(raw.left, 0);
  const top = finiteNumber(raw.top, 0);
  const right = finiteNumber(raw.right, left + width);
  const bottom = finiteNumber(raw.bottom, top + height);
  return { top, right, bottom, left, width, height };
}

export function createDeviceModule(): SdkModule<'device', GameBridgeDevice> {
  return {
    name: 'device',
    version: '1.0.0',
    setup(ctx: SdkModuleContext) {
      const host = ctx.host;
      const provider = ctx.env.host;

      function miniHostApi(): Record<string, unknown> | null {
        if (ctx.env.host === 'openpaas' && isObject(host.sud)) return host.sud;
        if (ctx.env.host === 'douyin' && isObject(host.tt)) return host.tt;
        if (ctx.env.host === 'wechat' && isObject(host.wx)) return host.wx;
        return null;
      }

      const api: GameBridgeDevice = {
        get provider() {
          return provider;
        },

        vibrate(style: HapticStyle = 'light'): SdkResult {
          const mini = miniHostApi();
          if (mini) {
            try {
              if (style === 'heavy' && typeof mini.vibrateLong === 'function') {
                (mini.vibrateLong as () => void)();
                ctx.emit('device', 'vibrate', { style, provider });
                return { ok: true, provider };
              }
              if (typeof mini.vibrateShort === 'function') {
                (mini.vibrateShort as (opts?: { type?: HapticStyle }) => void)({ type: style });
                ctx.emit('device', 'vibrate', { style, provider });
                return { ok: true, provider };
              }
            } catch (err) {
              return { ok: false, provider, code: 'VIBRATE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }

          const nav = host.navigator;
          if (isObject(nav) && typeof nav.vibrate === 'function') {
            try {
              const duration = style === 'heavy' ? 80 : style === 'medium' ? 35 : 15;
              const ok = Boolean((nav.vibrate as (ms: number) => boolean)(duration));
              ctx.emit('device', 'vibrate', { style, provider });
              return { ok, provider };
            } catch {
              return { ok: false, provider, code: 'VIBRATE_FAILED' };
            }
          }

          return { ok: false, provider, code: 'VIBRATE_UNAVAILABLE' };
        },

        getViewport(): DeviceViewportInfo {
          const mini = miniHostApi();
          if (mini) {
            let width = 360;
            let height = 640;
            let pixelRatio = 2;
            let hasContainerSize = false;
            let hasPixelRatio = false;
            let winWidth = 0;
            let winHeight = 0;
            let sysWidth = 0;
            let sysHeight = 0;
            let rawSafe: Record<string, unknown> | null = null;
            let rawSafeW = 0;
            let rawSafeH = 0;

            try {
              if (typeof mini.getContainerInfo === 'function') {
                const info = (mini.getContainerInfo as () => unknown)();
                if (isObject(info)) {
                  const cw = finiteNumber(info.containerWidth ?? info.width, 0);
                  const ch = finiteNumber(info.containerHeight ?? info.height, 0);
                  if (cw > 0 && ch > 0) {
                    width = cw;
                    height = ch;
                    hasContainerSize = true;
                  }
                  const cpr = finiteNumber(info.pixelRatio, 0);
                  if (cpr > 0) {
                    pixelRatio = cpr;
                    hasPixelRatio = true;
                  }
                }
              }
              if (typeof mini.getWindowInfo === 'function') {
                const winInfo = (mini.getWindowInfo as () => unknown)();
                if (isObject(winInfo)) {
                  winWidth = finiteNumber(winInfo.windowWidth ?? winInfo.screenWidth, 0);
                  winHeight = finiteNumber(winInfo.windowHeight ?? winInfo.screenHeight, 0);
                  if (!hasContainerSize && winWidth > 0 && winHeight > 0) {
                    width = winWidth;
                    height = winHeight;
                  }
                  const wpr = finiteNumber(winInfo.pixelRatio, 0);
                  if (wpr > 0 && (!hasPixelRatio || pixelRatio <= 1)) {
                    pixelRatio = wpr;
                    hasPixelRatio = true;
                  }
                  if (isObject(winInfo.safeArea)) {
                    rawSafe = winInfo.safeArea;
                    rawSafeW = winWidth > 0 ? winWidth : width;
                    rawSafeH = winHeight > 0 ? winHeight : height;
                  }
                }
              }
              if (typeof mini.getSystemInfoSync === 'function') {
                const sys = (mini.getSystemInfoSync as () => unknown)();
                if (isObject(sys)) {
                  sysWidth = finiteNumber(sys.windowWidth ?? sys.screenWidth, 0);
                  sysHeight = finiteNumber(sys.windowHeight ?? sys.screenHeight, 0);
                  if (!hasContainerSize && winWidth <= 0 && sysWidth > 0 && sysHeight > 0) {
                    width = sysWidth;
                    height = sysHeight;
                  }
                  const spr = finiteNumber(sys.pixelRatio, 0);
                  if (spr > 0 && (!hasPixelRatio || pixelRatio <= 1)) {
                    pixelRatio = spr;
                    hasPixelRatio = true;
                  }
                  if (!rawSafe && isObject(sys.safeArea)) {
                    rawSafe = sys.safeArea;
                    rawSafeW = sysWidth > 0 ? sysWidth : width;
                    rawSafeH = sysHeight > 0 ? sysHeight : height;
                  }
                }
              }
            } catch {
              // Keep safe defaults.
            }

            let menuButton: CapsuleMenuRect | null = null;
            if (typeof mini.getMenuButtonBoundingClientRect === 'function') {
              try {
                menuButton = parseMenuRect((mini.getMenuButtonBoundingClientRect as () => unknown)());
              } catch {
                menuButton = null;
              }
            }

            // Normalize physical-pixel metrics returned by some hosts (e.g. iOS HelloPinK Runtime 3)
            // back into logical points without affecting compliant logical-pixel hosts or tablets.
            const screenPx = isObject(host.__OM_OPENPAAS_SCREEN_PX__) ? host.__OM_OPENPAAS_SCREEN_PX__ : null;
            const screenPxW = screenPx ? finiteNumber(screenPx.width, 0) : 0;
            let displayScale = pixelRatio > 1.25 ? pixelRatio : 1;
            if (displayScale <= 1.25 && menuButton && menuButton.height >= 52) {
              displayScale = Math.min(4, Math.max(2, Math.round(menuButton.height / 32)));
            }
            const isMenuPhysical = Boolean(
              menuButton
              && displayScale >= 1.5
              && menuButton.height >= 48
              && (menuButton.height / displayScale) >= 20
              && (menuButton.height / displayScale) <= 52,
            );
            const matchesScreenPx = Boolean(
              screenPxW > 0
              && displayScale >= 1.5
              && Math.abs(width - screenPxW) <= Math.max(4, screenPxW * 0.02)
              && (width / displayScale) >= 260,
            );
            const isViewportPhysical = Boolean(
              matchesScreenPx
              || (isMenuPhysical && displayScale >= 1.5 && width >= 640 && (width / displayScale) >= 260),
            );
            if (isViewportPhysical) {
              width = Math.max(1, Math.round(width / displayScale));
              height = Math.max(1, Math.round(height / displayScale));
              if (pixelRatio <= 1.25) pixelRatio = displayScale;
            }

            let safeArea: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
            if (rawSafe) {
              let saTop = Math.max(0, finiteNumber(rawSafe.top, 0));
              let saLeft = Math.max(0, finiteNumber(rawSafe.left, 0));
              let saRight = Math.max(0, rawSafeW - finiteNumber(rawSafe.right, rawSafeW));
              let saBottom = Math.max(0, rawSafeH - finiteNumber(rawSafe.bottom, rawSafeH));
              const safeIsPhysical = Boolean(
                displayScale >= 1.5
                && rawSafeW > 0
                && Math.abs((rawSafeW / width) - displayScale) <= 0.15,
              );
              if (safeIsPhysical) {
                saTop = Math.round(saTop / displayScale);
                saLeft = Math.round(saLeft / displayScale);
                saRight = Math.round(saRight / displayScale);
                saBottom = Math.round(saBottom / displayScale);
              }
              safeArea = { top: saTop, right: saRight, bottom: saBottom, left: saLeft };
            }

            if (menuButton) {
              if (isMenuPhysical || (displayScale >= 1.5 && menuButton.right > width * 1.25)) {
                menuButton = {
                  top: Math.round(menuButton.top / displayScale),
                  left: Math.round(menuButton.left / displayScale),
                  width: Math.round(menuButton.width / displayScale),
                  height: Math.round(menuButton.height / displayScale),
                  right: Math.round(menuButton.right / displayScale),
                  bottom: Math.round(menuButton.bottom / displayScale),
                };
              }
              if (safeArea.top < menuButton.bottom) {
                safeArea = { ...safeArea, top: menuButton.bottom };
              }
            }

            return { width, height, pixelRatio, safeArea, menuButton };
          }

          const win = isObject(host.window) ? host.window : host;
          const width = Math.max(1, finiteNumber(win.innerWidth, 390));
          const height = Math.max(1, finiteNumber(win.innerHeight, 844));
          const pixelRatio = Math.max(1, finiteNumber(win.devicePixelRatio, 1));
          return {
            width,
            height,
            pixelRatio,
            safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
            menuButton: null,
          };
        },
      };

      return { api };
    },
  };
}
