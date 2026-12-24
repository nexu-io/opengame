import type { Context } from 'hono';
import { sanitizeAuthPopupAttemptId } from '../../shared/auth-popup.ts';
import { renderAuthPopupCallbackResponse } from './browser-handoff.ts';
import { requestAppOrigin } from './merged-site-auth.ts';
import type { AuthMiddlewareDeps } from './middleware.ts';
import { finishOidcProbe } from './oidc-diagnostics.ts';
import { hasActiveBrowserSessionToken, OIDC_INTENT_COOKIE_NAME, parseCookies, readBrowserSessionToken, silentSessionBinding } from './session.ts';
import { sha256Hex } from './store.ts';

// The hosted window proves the account. Only the originating page can start the
// matching silent exchange after it has checked that this attempt is still live.
export function hostedPopup(deps: AuthMiddlewareDeps, origin: string, cookies: Record<string, string>) {
  const enabled = deps.config.STUDIO_HOSTED_POPUP_ORIGIN === origin;
  const key = (id: string) => 'studio:popup:' + sha256Hex(JSON.stringify([origin, silentSessionBinding(cookies), id]));
  const accepts = (id?: string): id is string => enabled && Boolean(id?.startsWith('studio_') && sanitizeAuthPopupAttemptId(id));
  return {
    accepts,
    async record(id: string, userId: string) {
      if (!cookies[OIDC_INTENT_COOKIE_NAME] || !deps.cache?.getdel) return false;
      await deps.cache.set(key(id), userId, 120);
      return true;
    },
    async ready(id: string) {
      return Boolean(cookies[OIDC_INTENT_COOKIE_NAME] && await deps.cache?.get(key(id)));
    },
    async allows(returnTo: string, userId: string) {
      if (!enabled) return true;
      const target = new URL(returnTo, origin);
      if (target.pathname !== '/auth/silent-complete' || !target.searchParams.has('popup_id')) return true;
      const id = target.searchParams.get('popup_id') ?? '';
      return accepts(id) && await deps.cache?.getdel?.(key(id)) === userId;
    },
  };
}

/** Provider denial must never enter OIDC, even when a previous account is still signed in. */
export function hostedPopupError(deps: AuthMiddlewareDeps, c: Context) {
  const targetOrigin = requestAppOrigin(deps.config, c.req.raw);
  const attemptId = c.req.param('attemptId');
  if (!hostedPopup(deps, targetOrigin, {}).accepts(attemptId)) return c.notFound();
  const error = c.req.query('error');
  return renderAuthPopupCallbackResponse({
    status: error === 'access_denied' || error === 'user_cancelled_authorize' ? 'cancelled' : 'provider-error',
    attemptId, targetOrigin, returnTo: '/',
  });
}

export async function browserSessionStatus(deps: AuthMiddlewareDeps, c: Context) {
  c.header('Cache-Control', 'private, no-store');
  c.header('Vary', 'Cookie, Authorization');
  const authMode = deps.config.AUTH_MODE;
  if (authMode === 'dev') return c.json({ authenticated: true, authMode }, 200);
  const cookies = parseCookies(c.req.header('cookie'));
  const rawSession = readBrowserSessionToken(cookies);
  const authenticated = !!rawSession && await hasActiveBrowserSessionToken(deps.store, rawSession, { authMode, cache: deps.cache });
  const clearProbe = finishOidcProbe(deps.config, cookies, authenticated);
  if (clearProbe) c.header('Set-Cookie', clearProbe, { append: true });
  const id = c.req.header('x-studio-popup-id');
  if (id && deps.config.STUDIO_HOSTED_POPUP_ORIGIN) {
    const popup = hostedPopup(deps, requestAppOrigin(deps.config, c.req.raw), cookies);
    if (popup.accepts(id)) return c.json({ authenticated, authMode, popupReady: await popup.ready(id) }, 200);
  }
  return c.json({ authenticated, authMode }, 200);
}
