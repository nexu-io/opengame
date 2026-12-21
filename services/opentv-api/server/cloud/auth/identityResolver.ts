import { createHmac, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import {
  HOST_SESSION_RESOLVE_PATH,
  INTERNAL_SERVICE_TOKEN_HEADER,
  type TvSessionResolveIdentity,
} from '../../../../../packages/opentv-contracts/index.ts';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { Amr } from './amr.ts';

export type ResolvedIdentity = {
  actor: WorkspaceActor;
  authUserId?: string;
  sessionSecret?: string;
  projectId?: string;
};

export interface IdentityResolver {
  readonly name: string;
  resolve(c: Context, workspaceId?: string): Promise<ResolvedIdentity | null>;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function verifySameOriginCsrf(c: Context, allowedOrigins: readonly string[]): boolean {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) return true;
  const origin = c.req.header('origin');
  if (origin) return allowedOrigins.includes(origin);
  const referer = c.req.header('referer');
  if (!referer) return false;
  try {
    return allowedOrigins.includes(new URL(referer).origin);
  } catch {
    return false;
  }
}

function normalizeResolvedIdentity(payload: unknown): TvSessionResolveIdentity | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const candidate = (root.identity && typeof root.identity === 'object' ? root.identity : root) as Record<string, unknown>;
  if (candidate.authenticated === false) return null;
  const authUserId = typeof candidate.authUserId === 'string' ? candidate.authUserId
    : typeof candidate.userId === 'string' ? candidate.userId : '';
  const appUserId = typeof candidate.appUserId === 'string' ? candidate.appUserId : authUserId;
  if (!authUserId) return null;
  const rawWorkspaces = Array.isArray(candidate.workspaces) ? candidate.workspaces : [];
  const workspaces = rawWorkspaces
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(item => ({
      workspaceId: String(item.workspaceId ?? item.id ?? ''),
      memberId: typeof item.memberId === 'string' ? item.memberId : undefined,
      role: typeof item.role === 'string' ? item.role : undefined,
      writable: item.writable !== false && item.frozen !== true,
      frozen: item.frozen === true,
    }))
    .filter(item => Boolean(item.workspaceId));
  return {
    authenticated: true,
    authUserId,
    appUserId,
    activeWorkspaceId: typeof candidate.activeWorkspaceId === 'string' ? candidate.activeWorkspaceId : workspaces[0]?.workspaceId,
    workspaces,
    frozen: candidate.frozen === true,
    sessionId: typeof candidate.sessionId === 'string' && candidate.sessionId.trim() ? candidate.sessionId.trim() : undefined,
  };
}

/**
 * Contract ① (`opentv-api` -> `opengame-api`):
 * Resolves browser `om_session` cookies (with strict same-origin CSRF enforcement) or
 * Personal Access Tokens (`Authorization: Bearer`) via internal HTTP without touching the host DB.
 */
export function createOpengameSessionResolver(options: {
  baseUrl: string;
  serviceToken: string;
  allowedOrigins: readonly string[];
  sessionSecretKey?: string;
  amr?: Pick<Amr, 'membership'>;
  fetchImpl?: typeof fetch;
}): IdentityResolver {
  const endpoint = options.baseUrl.replace(/\/+$/, '') + HOST_SESSION_RESOLVE_PATH;
  const doFetch = options.fetchImpl ?? fetch;
  // Server-only HMAC key so PAT-backed session secrets are never derivable from public PatSummary.id.
  const patSessionHmacKey = options.sessionSecretKey?.trim() || randomBytes(32).toString('hex');

  return {
    name: 'opengame-session-resolve',
    async resolve(c, requestedWorkspaceId) {
      const cookie = c.req.header('cookie');
      const hasOmCookie = Boolean(cookie && cookie.includes('om_session='));
      const authorization = c.req.header('authorization')?.trim();
      const bearerMatch = !hasOmCookie && authorization ? /^Bearer\s+(\S+)$/i.exec(authorization) : null;

      if (hasOmCookie) {
        if (!verifySameOriginCsrf(c, options.allowedOrigins)) return null;
      } else if (!bearerMatch) {
        return null;
      }

      const forwardHeaders: Record<string, string> = {
        'content-type': 'application/json',
        [INTERNAL_SERVICE_TOKEN_HEADER]: options.serviceToken,
      };
      if (hasOmCookie && cookie) {
        forwardHeaders.cookie = cookie;
      } else if (authorization) {
        forwardHeaders.authorization = authorization;
      }

      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: forwardHeaders,
          body: JSON.stringify({
            ...(requestedWorkspaceId ? { workspaceId: requestedWorkspaceId } : {}),
          }),
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;

      const identity = normalizeResolvedIdentity(await response.json().catch(() => null));
      if (!identity) return null;

      const targetWorkspaceId = requestedWorkspaceId || identity.activeWorkspaceId;
      if (!targetWorkspaceId || !/^[\w-]+$/.test(targetWorkspaceId)) return null;

      const matched = identity.workspaces.find(ws => ws.workspaceId === targetWorkspaceId);
      const deriveCookieSessionSecret = (): string | undefined => {
        if (!hasOmCookie || !cookie) return undefined;
        const omCookieMatch = /(?:^|;\s*)om_session=([^;]+)/.exec(cookie);
        const sessionSeed = identity.sessionId || omCookieMatch?.[1];
        return sessionSeed ? `om-session:${sessionSeed}` : undefined;
      };

      if (matched) {
        const writable = matched.writable && !identity.frozen && !matched.frozen;
        // Read-only PATs never receive a sessionSecret so they cannot seed a fallback cookie row in tv_auth_sessions.
        const sessionSecret = hasOmCookie
          ? deriveCookieSessionSecret()
          : writable && bearerMatch?.[1]
            ? `om-pat:${createHmac('sha256', patSessionHmacKey)
                .update(JSON.stringify(['om-pat-v1', matched.workspaceId, bearerMatch[1]]))
                .digest('hex')}`
            : undefined;
        return {
          actor: {
            appUserId: identity.appUserId,
            workspaceId: matched.workspaceId,
            memberId: matched.memberId ?? identity.appUserId,
            role: matched.role ?? 'member',
            writable,
          },
          authUserId: identity.authUserId,
          ...(sessionSecret ? { sessionSecret } : {}),
        };
      }

      // Never widen a workspace-scoped Bearer PAT to another workspace via AMR fallback.
      if (!hasOmCookie || !options.amr) return null;
      const actor = await options.amr.membership(identity.authUserId, targetWorkspaceId);
      if (!actor || actor.workspaceId !== targetWorkspaceId) return null;
      const sessionSecret = deriveCookieSessionSecret();
      return {
        actor: {
          ...actor,
          writable: actor.writable && !identity.frozen,
        },
        authUserId: identity.authUserId,
        ...(sessionSecret ? { sessionSecret } : {}),
      };
    },
  };
}
