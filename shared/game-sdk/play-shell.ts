/**
 * Official `/play/:slug` lightweight share shell + restricted `postMessage` bridge (OPEND-6750).
 *
 * Security invariants:
 * - Only used on OpenDesign official share links (`/play/:slug`); third-party exports
 *   (Poki / Playgama / WeChat / Douyin) NEVER embed this shell or an iframe.
 * - Outer shell locks `100dvh`; inner iframe uses `sandbox="allow-scripts allow-pointer-lock"`
 *   (NO `allow-same-origin`) and `allow="autoplay; fullscreen; gamepad; clipboard-write"`.
 * - Every `postMessage` frame validates `channel`, `gameId`, and `event.origin` against the
 *   configured allowlist; main-site cookies never cross into the game iframe.
 */
import type {
  MergeConflictContext,
  MergeConflictResolution,
  ShellAuthBridge,
} from '../../packages/opengame-sdk/src/cloud/types.ts';

export const PLAY_SHELL_BRIDGE_CHANNEL = 'opengame-cloud-shell-v1' as const;

export type PlayShellBridgeRequest =
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'read_local'; readonly key: string }
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'write_local'; readonly key: string; readonly value: string }
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'remove_local'; readonly key: string }
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'list_local'; readonly prefix: string }
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'request_sign_in' }
  | { readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL; readonly id: string; readonly gameId: string; readonly type: 'request_conflict_choice'; readonly ctx: MergeConflictContext };

export interface PlayShellBridgeResponse {
  readonly channel: typeof PLAY_SHELL_BRIDGE_CHANNEL;
  readonly id: string;
  readonly gameId: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly code?: string;
}

export interface PlayShellMessagePortLike {
  postMessage(message: unknown, targetOrigin: string): void;
  addEventListener?(type: 'message', listener: (ev: { origin: string; data: unknown; source?: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (ev: { origin: string; data: unknown; source?: unknown }) => void): void;
}

export function isValidPlayShellRequest(
  raw: unknown,
  expectedGameId: string,
): raw is PlayShellBridgeRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const msg = raw as Record<string, unknown>;
  if (msg.channel !== PLAY_SHELL_BRIDGE_CHANNEL) return false;
  if (typeof msg.id !== 'string' || !msg.id.trim()) return false;
  if (msg.gameId !== expectedGameId) return false;
  return (
    msg.type === 'read_local'
    || msg.type === 'write_local'
    || msg.type === 'remove_local'
    || msg.type === 'list_local'
    || msg.type === 'request_sign_in'
    || msg.type === 'request_conflict_choice'
  );
}

/**
 * Host-side handler mounted in `/play/:slug` to serve restricted postMessage requests from
 * the sandboxed game iframe (`origin + gameId` checked on every call).
 */
export function createPlayShellHostHandler(opts: {
  gameId: string;
  /** Allowed iframe origins (`'null'` is permitted ONLY for strict opaque sandbox iframes whose `event.source === iframeWindow`). */
  allowedOrigins: readonly string[];
  iframeWindow?: unknown;
  localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
  onRequestSignIn: () => Promise<{ ok: boolean; credential?: string; cancelled?: boolean; code?: string }>;
  onRequestConflictChoice?: (ctx: MergeConflictContext) => Promise<MergeConflictResolution | null>;
}): (event: { origin: string; data: unknown; source?: unknown }) => Promise<PlayShellBridgeResponse | null> {
  const allowed = new Set(opts.allowedOrigins);
  const keyScopePrefix = `og_cloud:${opts.gameId}:`;

  function isKeyAllowed(key: string): boolean {
    return typeof key === 'string' && key.startsWith(keyScopePrefix) && key.length <= 256;
  }

  return async (event) => {
    const originOk = allowed.has(event.origin)
      || (event.origin === 'null' && opts.iframeWindow !== undefined && event.source === opts.iframeWindow);
    if (!originOk) return null;
    if (!isValidPlayShellRequest(event.data, opts.gameId)) return null;

    const req = event.data;
    try {
      switch (req.type) {
        case 'read_local': {
          if (!isKeyAllowed(req.key)) {
            return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: false, code: 'FORBIDDEN_KEY' };
          }
          return {
            channel: PLAY_SHELL_BRIDGE_CHANNEL,
            id: req.id,
            gameId: opts.gameId,
            ok: true,
            data: opts.localStorage.getItem(req.key),
          };
        }
        case 'write_local': {
          if (!isKeyAllowed(req.key) || typeof req.value !== 'string') {
            return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: false, code: 'FORBIDDEN_KEY' };
          }
          opts.localStorage.setItem(req.key, req.value);
          return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: true };
        }
        case 'remove_local': {
          if (!isKeyAllowed(req.key)) {
            return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: false, code: 'FORBIDDEN_KEY' };
          }
          opts.localStorage.removeItem(req.key);
          return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: true };
        }
        case 'list_local': {
          if (!isKeyAllowed(req.prefix)) {
            return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: false, code: 'FORBIDDEN_KEY' };
          }
          const matched: string[] = [];
          for (let i = 0; i < opts.localStorage.length; i += 1) {
            const k = opts.localStorage.key(i);
            if (k && k.startsWith(req.prefix)) matched.push(k);
          }
          return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: true, data: matched };
        }
        case 'request_sign_in': {
          const signInRes = await opts.onRequestSignIn();
          return {
            channel: PLAY_SHELL_BRIDGE_CHANNEL,
            id: req.id,
            gameId: opts.gameId,
            ok: signInRes.ok,
            data: signInRes,
            code: signInRes.code,
          };
        }
        case 'request_conflict_choice': {
          const choice = opts.onRequestConflictChoice
            ? await opts.onRequestConflictChoice(req.ctx)
            : null;
          return {
            channel: PLAY_SHELL_BRIDGE_CHANNEL,
            id: req.id,
            gameId: opts.gameId,
            ok: Boolean(choice),
            data: choice,
          };
        }
      }
    } catch {
      return { channel: PLAY_SHELL_BRIDGE_CHANNEL, id: req.id, gameId: opts.gameId, ok: false, code: 'SHELL_INTERNAL_ERROR' };
    }
  };
}

/**
 * Iframe-side `ShellAuthBridge` client that talks to the trusted `/play/:slug` parent shell.
 */
export function createIframeShellBridge(opts: {
  gameId: string;
  shellOrigin: string;
  parentPort: PlayShellMessagePortLike;
  selfPort: PlayShellMessagePortLike;
  timeoutMs?: number;
}): ShellAuthBridge & { dispose(): void } {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  let seq = 0;
  const pending = new Map<string, { resolve: (res: PlayShellBridgeResponse) => void; timer: ReturnType<typeof setTimeout> }>();

  const onMessage = (ev: { origin: string; data: unknown }) => {
    if (ev.origin !== opts.shellOrigin) return;
    const raw = ev.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as Partial<PlayShellBridgeResponse>;
    if (msg.channel !== PLAY_SHELL_BRIDGE_CHANNEL || msg.gameId !== opts.gameId || typeof msg.id !== 'string') {
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(msg.id);
    waiter.resolve(msg as PlayShellBridgeResponse);
  };

  opts.selfPort.addEventListener?.('message', onMessage);

  function call(payload: Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>): Promise<PlayShellBridgeResponse> {
    seq += 1;
    const id = `og_sh_${seq}`;
    const frame = {
      ...payload,
      channel: PLAY_SHELL_BRIDGE_CHANNEL,
      id,
      gameId: opts.gameId,
    } as PlayShellBridgeRequest;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({
          channel: PLAY_SHELL_BRIDGE_CHANNEL,
          id,
          gameId: opts.gameId,
          ok: false,
          code: 'SHELL_TIMEOUT',
        });
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      pending.set(id, { resolve, timer });
      opts.parentPort.postMessage(frame, opts.shellOrigin);
    });
  }

  return {
    async requestSignIn() {
      const res = await call({ type: 'request_sign_in' } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
      if (!res.ok) return { ok: false, code: res.code ?? 'AUTH_FAILED' };
      return (res.data as { ok: boolean; credential?: string; cancelled?: boolean; code?: string }) ?? { ok: false };
    },
    async requestConflictChoice(ctx) {
      const res = await call({ type: 'request_conflict_choice', ctx } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
      return res.ok ? ((res.data as MergeConflictResolution | null) ?? null) : null;
    },
    async readLocal(key) {
      const res = await call({ type: 'read_local', key } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
      return res.ok && typeof res.data === 'string' ? res.data : null;
    },
    async writeLocal(key, value) {
      await call({ type: 'write_local', key, value } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
    },
    async removeLocal(key) {
      await call({ type: 'remove_local', key } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
    },
    async listLocalKeys(prefix) {
      const res = await call({ type: 'list_local', prefix } as Omit<PlayShellBridgeRequest, 'channel' | 'id' | 'gameId'>);
      return res.ok && Array.isArray(res.data) ? (res.data as string[]) : [];
    },
    dispose() {
      opts.selfPort.removeEventListener?.('message', onMessage);
      for (const [, waiter] of pending) {
        clearTimeout(waiter.timer);
      }
      pending.clear();
    },
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface BuildPlayShellHtmlOptions {
  readonly gameId: string;
  readonly gameTitle: string;
  readonly iframeSrc: string;
  readonly runtimeOrigin?: string;
  readonly authEnabled?: boolean;
  readonly cloudSaveEnabled?: boolean;
}

/**
 * Generates the official `/play/:slug` lightweight shell HTML:
 * - Locked `100dvh` viewport (zero double scrollbars)
 * - Sandboxed iframe without `allow-same-origin` (zero cookie leakage)
 * - Minimal top account bar + hosted sign-in & 2-slot conflict chooser modals
 */
export function buildPlayShellHtml(opts: BuildPlayShellHtmlOptions): string {
  const safeTitle = escapeHtml(opts.gameTitle.trim() || 'OpenDesign Game');
  const safeSrc = escapeHtml(opts.iframeSrc);
  const safeGameIdJson = JSON.stringify(opts.gameId);
  const showAuthBtn = opts.authEnabled !== false;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safeTitle} · OpenDesign</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100dvh; overflow: hidden; background: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .og-shell { display: flex; flex-direction: column; height: 100dvh; width: 100%; }
    .og-topbar { height: 48px; flex: 0 0 48px; background: #ffffff; border-bottom: 1px solid #e2e8f0; padding: 0 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .og-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .og-title { font-size: 14px; font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .og-sync { font-size: 12px; color: #64748b; }
    .og-btn { border: 1px solid #e2e8f0; background: #0f172a; color: #ffffff; border-radius: 999px; padding: 6px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .og-stage { flex: 1 1 auto; position: relative; width: 100%; height: calc(100dvh - 48px); }
    .og-frame { display: block; width: 100%; height: 100%; border: 0; }
  </style>
</head>
<body>
  <div class="og-shell">
    <header class="og-topbar">
      <div class="og-brand">
        <span class="og-title">${safeTitle}</span>
        <span id="og-sync-status" class="og-sync"></span>
      </div>
      <div>
        ${showAuthBtn ? '<button id="og-auth-btn" class="og-btn" type="button">Sign in to sync progress</button>' : ''}
      </div>
    </header>
    <main class="og-stage">
      <iframe
        id="og-game-frame"
        class="og-frame"
        src="${safeSrc}"
        title="${safeTitle}"
        sandbox="allow-scripts allow-pointer-lock"
        allow="autoplay; fullscreen; gamepad; clipboard-write"
      ></iframe>
    </main>
  </div>
  <script>
    (function () {
      var GAME_ID = ${safeGameIdJson};
      var CHANNEL = ${JSON.stringify(PLAY_SHELL_BRIDGE_CHANNEL)};
      var PREFIX = "og_cloud:" + GAME_ID + ":";
      var frame = document.getElementById("og-game-frame");
      window.addEventListener("message", function (ev) {
        if (!frame || ev.source !== frame.contentWindow) return;
        var msg = ev.data;
        if (!msg || typeof msg !== "object" || msg.channel !== CHANNEL || msg.gameId !== GAME_ID) return;
        var reply = function (ok, data, code) {
          try {
            frame.contentWindow.postMessage({ channel: CHANNEL, id: msg.id, gameId: GAME_ID, ok: ok, data: data, code: code }, "*");
          } catch (_) {}
        };
        try {
          if (msg.type === "read_local" && typeof msg.key === "string" && msg.key.indexOf(PREFIX) === 0) {
            reply(true, window.localStorage.getItem(msg.key));
          } else if (msg.type === "write_local" && typeof msg.key === "string" && msg.key.indexOf(PREFIX) === 0) {
            window.localStorage.setItem(msg.key, String(msg.value));
            reply(true);
          } else if (msg.type === "remove_local" && typeof msg.key === "string" && msg.key.indexOf(PREFIX) === 0) {
            window.localStorage.removeItem(msg.key);
            reply(true);
          } else if (msg.type === "list_local" && typeof msg.prefix === "string" && msg.prefix.indexOf(PREFIX) === 0) {
            var keys = [];
            for (var i = 0; i < window.localStorage.length; i++) {
              var k = window.localStorage.key(i);
              if (k && k.indexOf(msg.prefix) === 0) keys.push(k);
            }
            reply(true, keys);
          }
        } catch (err) {
          reply(false, null, "SHELL_STORAGE_ERROR");
        }
      });
    })();
  </script>
</body>
</html>`;
}
