/**
 * Cross-platform social sharing module (`GameBridge.share`).
 * Maps to `sud.shareAppMessage({ query })` on SUD OpenPaaS, `wx/tt.shareAppMessage` on
 * Mini Games, and `navigator.share` / clipboard copy fallback on Web.
 */
import type { SdkModule, SdkModuleContext, SdkResult } from '../core/types.ts';

export interface SharePayload {
  title?: string;
  text?: string;
  query?: string;
  url?: string;
  imageUrl?: string;
}

export interface GameBridgeShare {
  readonly provider: string;
  canShare(): boolean;
  share(payload?: SharePayload): Promise<SdkResult<{ method?: 'native' | 'web_share' | 'clipboard' }>>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

export function createShareModule(): SdkModule<'share', GameBridgeShare> {
  return {
    name: 'share',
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

      const api: GameBridgeShare = {
        get provider() {
          return provider;
        },

        canShare(): boolean {
          const mini = miniHostApi();
          if (mini && typeof mini.shareAppMessage === 'function') return true;
          const nav = host.navigator;
          if (isObject(nav)) {
            if (typeof nav.share === 'function') return true;
            if (isObject(nav.clipboard) && typeof nav.clipboard.writeText === 'function') return true;
          }
          return false;
        },

        async share(payload: SharePayload = {}): Promise<SdkResult<{ method?: 'native' | 'web_share' | 'clipboard' }>> {
          const mini = miniHostApi();
          if (mini && typeof mini.shareAppMessage === 'function') {
            if (ctx.env.host === 'openpaas') {
              return new Promise((resolve) => {
                let settled = false;
                const finish = (res: SdkResult<{ method?: 'native' }>) => {
                  if (settled) return;
                  settled = true;
                  resolve(res);
                };
                try {
                  (mini.shareAppMessage as (opts: Record<string, unknown>) => void)({
                    ...(payload.query ? { query: payload.query } : {}),
                    success: () => {
                      ctx.emit('share', 'completed', { provider, method: 'native' });
                      finish({ ok: true, provider, data: { method: 'native' } });
                    },
                    fail: (err?: { errMsg?: string }) => {
                      finish({ ok: false, provider, code: 'SHARE_FAILED', message: err?.errMsg });
                    },
                  });
                } catch (err) {
                  finish({ ok: false, provider, code: 'SHARE_FAILED', message: err instanceof Error ? err.message : String(err) });
                }
              });
            }
            try {
              (mini.shareAppMessage as (opts: Record<string, unknown>) => void)({
                ...(payload.title ? { title: payload.title } : {}),
                ...(payload.query ? { query: payload.query } : {}),
                ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
              });
              ctx.emit('share', 'completed', { provider, method: 'native' });
              return { ok: true, provider, data: { method: 'native' } };
            } catch (err) {
              return { ok: false, provider, code: 'SHARE_FAILED', message: err instanceof Error ? err.message : String(err) };
            }
          }

          const nav = host.navigator;
          const loc = isObject(host.location) ? host.location : null;
          const shareUrl = payload.url || (typeof loc?.href === 'string' ? loc.href : undefined);

          if (isObject(nav) && typeof nav.share === 'function') {
            try {
              await (nav.share as (data: Record<string, unknown>) => Promise<void>)({
                ...(payload.title ? { title: payload.title } : {}),
                ...(payload.text ? { text: payload.text } : {}),
                ...(shareUrl ? { url: shareUrl } : {}),
              });
              ctx.emit('share', 'completed', { provider, method: 'web_share' });
              return { ok: true, provider, data: { method: 'web_share' } };
            } catch (err) {
              const name = isObject(err) && typeof err.name === 'string' ? err.name : '';
              if (name === 'AbortError') {
                return { ok: false, provider, code: 'SHARE_CANCELLED' };
              }
            }
          }

          if (isObject(nav) && isObject(nav.clipboard) && typeof nav.clipboard.writeText === 'function') {
            const copyText = [payload.title, payload.text, shareUrl].filter(Boolean).join(' ') || payload.query || '';
            if (copyText) {
              try {
                await (nav.clipboard.writeText as (text: string) => Promise<void>)(copyText);
                ctx.emit('share', 'completed', { provider, method: 'clipboard' });
                return { ok: true, provider, data: { method: 'clipboard' } };
              } catch (err) {
                return { ok: false, provider, code: 'SHARE_FAILED', message: err instanceof Error ? err.message : String(err) };
              }
            }
          }

          return { ok: false, provider, code: 'SHARE_UNAVAILABLE' };
        },
      };

      return { api };
    },
  };
}
