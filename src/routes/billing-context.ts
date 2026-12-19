import type { Handler } from 'hono';
import { z } from 'zod';
import { isAmrOneTapError, type AmrIdentityClient } from '../auth/amr-identity.ts';
import { parseCookies, readBrowserSessionToken, resolveBrowserSession, verifyCsrfOrigin } from '../auth/session.ts';
import type { AuthStore } from '../auth/store.ts';
import type { AppConfig } from '../infra/config.ts';

const requestSchema = z.object({
  expectedAppUserId: z.string().regex(/^\S+$/),
  expectedWorkspaceId: z.string().uuid(),
  billingReturnTo: z.string().max(512),
}).strict();

const keys = new Set(['game', 'id', 'project', 'task', 'chat', 'model', 'template', 'view', 'section', 'tab', 'scene', 'skill', 'mode']);
const segment = /^(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/;

function validReturn(raw: string, webUrl: string): boolean {
  // Check the original spelling before URL parsing can collapse dot segments or backslashes.
  if (/[\\%#\s\p{Cc}]/u.test(raw) || !/^https:\/\/[^/?@]+\//.test(raw) || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  if (url.origin !== new URL(webUrl).origin || raw.slice(raw.indexOf('/', 8)).split('?')[0] !== url.pathname) return false;
  const match = /^\/studio\/(?:(?:game|motion)\/|(?:(?:game|motion)\/)?editor\/([^/]+))$/.exec(url.pathname);
  if (!match || (match[1] && !segment.test(match[1]))) return false;
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || (key === 'billingReturn' ? value !== '1' : !keys.has(key) || !segment.test(value))) return false;
    seen.add(key);
  }
  return true;
}

export function billingContextHandler(
  config: Pick<AppConfig, 'AUTH_MODE' | 'APP_PUBLIC_ORIGIN' | 'APP_MERGED_SITE_ORIGIN' | 'WEB_URL'>,
  store: AuthStore,
  amr?: AmrIdentityClient,
): Handler {
  return async c => {
    c.header('Cache-Control', 'no-store');
    const unavailable = () => c.json({ code: 'BILLING_UNAVAILABLE' }, 503);
    const conflict = () => c.json({ code: 'IDENTITY_CONFLICT' }, 409);
    const forbidden = () => c.json({ code: 'FORBIDDEN' }, 403);
    try {
      const token = readBrowserSessionToken(parseCookies(c.req.header('cookie')));
      if (!token || config.AUTH_MODE !== 'oidc' || c.req.header('authorization')) return c.json({ code: 'UNAUTHORIZED' }, 401);
      const session = await resolveBrowserSession(store, token, { authMode: config.AUTH_MODE });
      if (!session) return c.json({ code: 'UNAUTHORIZED' }, 401);
      if (!verifyCsrfOrigin(c.req.raw, config.APP_PUBLIC_ORIGIN)) return forbidden();
      if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ code: 'INVALID_ARGUMENT' }, 400);
      let input: unknown;
      try {
        input = await c.req.json();
      } catch {
        return c.json({ code: 'INVALID_ARGUMENT' }, 400);
      }
      const body = requestSchema.safeParse(input);
      const webUrl = config.WEB_URL ?? config.APP_MERGED_SITE_ORIGIN;
      if (!webUrl || !amr?.isOneTapConfigured()) return unavailable();
      if (!body.success || !validReturn(body.data.billingReturnTo, webUrl)) return c.json({ code: 'INVALID_ARGUMENT' }, 400);

      const { authUserId, appUserId, workspaceId, externalWorkspaceId } = session.auth;
      if (!authUserId || !externalWorkspaceId?.trim() || appUserId !== body.data.expectedAppUserId ||
          workspaceId !== body.data.expectedWorkspaceId) return conflict();
      const identity = await amr.lookupIdentity(authUserId, { externalWorkspaceId, strictGame: true });
      if (identity.kind === 'workspace_not_found') return forbidden();
      if (identity.kind !== 'ok') return c.json({ code: 'UNAUTHORIZED' }, 401);
      const ws = identity.data.workspace;
      if (identity.data.authUserId !== authUserId || identity.data.appUserId !== appUserId ||
          ws?.workspaceId !== externalWorkspaceId) return conflict();
      // Identity snapshots may omit permissions. AMR rechecks current membership and billing permission at issuance.
      if (ws.role !== 'owner' || !['active', 'billing_past_due', 'locked'].includes(ws.lifecycleState) ||
          (ws.memberStatus !== undefined && ws.memberStatus !== 'active') ||
          (ws.permissions !== undefined && ws.permissions?.canManageBilling !== true)) return forbidden();

      const result = await amr.issueBillingContext({
        authUserId, appUserId, workspaceId: externalWorkspaceId, billingReturnTo: body.data.billingReturnTo,
      });
      const { billingReturnContext } = result;
      if (typeof result.appUserId !== 'string' || typeof result.workspaceId !== 'string' ||
          typeof billingReturnContext !== 'string' || !billingReturnContext.trim()) return unavailable();
      if (result.appUserId !== appUserId || result.workspaceId !== externalWorkspaceId) return conflict();
      return c.json({ appUserId, workspaceId, externalWorkspaceId, billingReturnContext });
    } catch (error) {
      if (isAmrOneTapError(error)) {
        if (error.status === 403) return forbidden();
        if (error.status === 409) return conflict();
        if (error.status === 400) return c.json({ code: 'INVALID_ARGUMENT' }, 400);
      }
      return unavailable();
    }
  };
}
