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
  const user = candidate.user && typeof candidate.user === 'object' ? (candidate.user as Record<string, unknown>) : null;
  const authUserId =
    typeof candidate.authUserId === 'string' && candidate.authUserId
      ? candidate.authUserId
      : typeof user?.authUserId === 'string' && user.authUserId
        ? user.authUserId
        : typeof candidate.userId === 'string'
          ? candidate.userId
          : '';
  const appUserId =
    typeof candidate.appUserId === 'string' && candidate.appUserId
      ? candidate.appUserId
      : typeof user?.appUserId === 'string' && user.appUserId
        ? user.appUserId
        : authUserId;
  if (!authUserId) return null;
  const rawWorkspaces = Array.isArray(candidate.workspaces) ? candidate.workspaces : [];
  const workspaces = rawWorkspaces
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(item => {
      const lifecycleState = typeof item.lifecycleState === 'string' ? item.lifecycleState : undefined;
      const frozen = item.frozen === true || lifecycleState === 'locked' || lifecycleState === 'frozen';
      const effectiveWritable =
        typeof item.effectiveWriteAccess === 'string'
          ? item.effectiveWriteAccess === 'writable'
          : item.writable !== false;
      const memberId =
        typeof item.memberId === 'string'
          ? item.memberId
          : typeof item.workspaceMemberId === 'string'
            ? item.workspaceMemberId
            : undefined;
      return {
        workspaceId: String(item.workspaceId ?? item.id ?? ''),
        memberId,
        role: typeof item.role === 'string' ? item.role : undefined,
        writable: effectiveWritable && !frozen,
        frozen,
      };
    })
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
 * Resolves browser `om_session` via internal HTTP without touching the host DB.
 */
export function createOpengameSessionResolver(options: {
  baseUrl: string;
  serviceToken: string;
  allowedOrigins: readonly string[];
  amr?: Pick<Amr, 'membership'>;
  fetchImpl?: typeof fetch;
}): IdentityResolver {
  const endpoint = options.baseUrl.replace(/\/+$/, '') + HOST_SESSION_RESOLVE_PATH;
  const doFetch = options.fetchImpl ?? fetch;

  return {
    name: 'opengame-session-resolve',
    async resolve(c, requestedWorkspaceId) {
      const cookie = c.req.header('cookie')?.trim() || undefined;
      const authorization = c.req.header('authorization')?.trim() || undefined;
      if (!authorization && !verifySameOriginCsrf(c, options.allowedOrigins)) return null;

      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [INTERNAL_SERVICE_TOKEN_HEADER]: options.serviceToken,
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify({
            ...(cookie ? { cookie } : {}),
            ...(authorization ? { authorization } : {}),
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
      const omCookieMatch = cookie ? /(?:^|;\s*)(?:om_session|om_sso_session(?:_[a-f0-9]{32})?)=([^;]+)/.exec(cookie) : null;
      const sessionSeed = identity.sessionId || omCookieMatch?.[1];
      const sessionSecret = sessionSeed ? `om-session:${sessionSeed}` : undefined;
      if (matched) {
        return {
          actor: {
            appUserId: identity.appUserId,
            workspaceId: matched.workspaceId,
            memberId: matched.memberId ?? identity.appUserId,
            role: matched.role ?? 'member',
            writable: matched.writable && !identity.frozen && !matched.frozen,
          },
          authUserId: identity.authUserId,
          sessionSecret,
        };
      }

      if (!options.amr) return null;
      const actor = await options.amr.membership(identity.authUserId, targetWorkspaceId);
      if (!actor || actor.workspaceId !== targetWorkspaceId) return null;
      return {
        actor: {
          ...actor,
          writable: actor.writable && !identity.frozen,
        },
        authUserId: identity.authUserId,
        sessionSecret,
      };
    },
  };
}
