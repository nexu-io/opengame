import { createHash, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import {
  HOST_SESSION_RESOLVE_PATH,
  INTERNAL_SERVICE_TOKEN_HEADER,
  type TvSessionResolveIdentity,
  type TvSessionResolveWorkspace,
} from '../../packages/opentv-contracts/index.ts';
import { resolveNodeProductId } from '../../shared/product-identity.ts';
import { runtimeEnv } from '../../shared/runtime-env.ts';
import type { AmrIdentityClient } from '../auth/amr-identity.ts';
import { isPatToken, verifyPat } from '../auth/pat.ts';
import { parseCookies, readBrowserSessionToken, resolveBrowserSession } from '../auth/session.ts';
import type { AuthKeyValueCache, AuthStore } from '../auth/store.ts';
import { hasScope, type AuthContext, type AuthMode } from '../contracts/auth.ts';

function verifyServiceToken(actual: string | undefined, expected: string | undefined): boolean {
  if (!actual || !expected) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function readBearerToken(authorization: string | undefined): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1] ?? null;
}

export interface OpentvSessionResolveOptions {
  authStore: AuthStore;
  authCache?: AuthKeyValueCache;
  authMode: AuthMode;
  amrIdentity?: AmrIdentityClient;
  serviceToken?: string;
}

/**
 * Contract ① (`opentv-api` -> `opengame-api`):
 * Resolves a browser `om_session` cookie or Personal Access Token (`Authorization: Bearer`)
 * into normalized user + workspace membership metadata over internal service HTTP so
 * `opentv-api` never touches the host database directly.
 */
export function mountOpentvSessionResolve<TEnv extends { Variables: Record<string, unknown> }>(
  app: Hono<TEnv>,
  options: OpentvSessionResolveOptions,
): void {
  app.post(HOST_SESSION_RESOLVE_PATH, async (c) => {
    const productTokenKey = `${resolveNodeProductId().toUpperCase()}_SESSION_RESOLVE_TOKEN`;
    const expectedToken =
      options.serviceToken ??
      runtimeEnv.get('sessionResolveToken') ??
      runtimeEnv.source[productTokenKey]?.trim();
    if (!expectedToken) {
      return c.json({ error: 'session_resolve_disabled' }, 503);
    }
    const provided = c.req.header(INTERNAL_SERVICE_TOKEN_HEADER);
    if (!verifyServiceToken(provided, expectedToken)) {
      return c.json({ error: 'unauthorized' }, 401);
    }

    const cookies = parseCookies(c.req.header('cookie'));
    const rawCookieToken = readBrowserSessionToken(cookies);
    const bearerToken = rawCookieToken ? null : readBearerToken(c.req.header('authorization'));

    let resolvedAuth: AuthContext | null = null;
    let sessionId: string | undefined;
    let isPatAuth = false;

    if (rawCookieToken) {
      const resolved = await resolveBrowserSession(options.authStore, rawCookieToken, {
        authMode: options.authMode,
        cache: options.authCache,
      });
      if (!resolved) {
        return c.json({ authenticated: false }, 401);
      }
      resolvedAuth = resolved.auth;
      sessionId = resolved.auth.sessionId ?? resolved.tokenHash;
    } else if (bearerToken && isPatToken(bearerToken)) {
      const patAuth = await verifyPat(options.authStore, bearerToken, {
        authMode: options.authMode,
        cache: options.authCache,
      });
      if (!patAuth) {
        return c.json({ authenticated: false }, 401);
      }
      resolvedAuth = patAuth;
      isPatAuth = true;
      sessionId = patAuth.tokenId
        ? `pat:${patAuth.tokenId}`
        : `pat:${createHash('sha256').update(bearerToken).digest('hex')}`;
    } else {
      return c.json({ authenticated: false }, 401);
    }

    const body = (await c.req.json().catch(() => {
      // fail-open: empty or non-JSON body defaults to resolving the active workspace
      return null;
    })) as { workspaceId?: unknown } | null;
    const requestedWorkspaceId =
      typeof body?.workspaceId === 'string' && /^[\w-]+$/.test(body.workspaceId)
        ? body.workspaceId
        : undefined;

    const activeWorkspaceId = resolvedAuth.externalWorkspaceId ?? resolvedAuth.workspaceId;
    const authUserId = resolvedAuth.authUserId ?? resolvedAuth.userId;
    const appUserId = resolvedAuth.appUserId ?? resolvedAuth.userId;

    const workspaces: TvSessionResolveWorkspace[] = [];
    const seen = new Set<string>();
    const addWorkspace = (entry: TvSessionResolveWorkspace) => {
      if (!entry.workspaceId || seen.has(entry.workspaceId)) return;
      seen.add(entry.workspaceId);
      workspaces.push(entry);
    };

    const baseWritable =
      resolvedAuth.role !== 'viewer' &&
      resolvedAuth.effectiveWriteAccess !== 'read_only' &&
      resolvedAuth.amrWorkspaceLifecycleState !== 'locked' &&
      (!isPatAuth || hasScope(resolvedAuth, 'projects:write'));

    // Add the active session/PAT workspace first so its authoritative AMR memberId/writable state wins.
    if (activeWorkspaceId) {
      addWorkspace({
        workspaceId: activeWorkspaceId,
        memberId: resolvedAuth.amrWorkspaceMemberId ?? appUserId,
        role: resolvedAuth.role,
        writable: baseWritable,
        frozen: resolvedAuth.amrWorkspaceLifecycleState === 'locked',
      });
    }
    // For PATs, strictly scope to the PAT's bound workspace (plus its internal ID alias when distinct) —
    // never widen a workspace-scoped PAT to other workspaces the user belongs to.
    if (isPatAuth) {
      if (resolvedAuth.workspaceId && resolvedAuth.workspaceId !== activeWorkspaceId) {
        addWorkspace({
          workspaceId: resolvedAuth.workspaceId,
          memberId: resolvedAuth.amrWorkspaceMemberId ?? appUserId,
          role: resolvedAuth.role,
          writable: baseWritable,
          frozen: resolvedAuth.amrWorkspaceLifecycleState === 'locked',
        });
      }
      if (requestedWorkspaceId && !workspaces.some((w) => w.workspaceId === requestedWorkspaceId)) {
        return c.json({ authenticated: false }, 403);
      }
    } else {
      const userWorkspaces = await options.authStore.listUserWorkspaces(resolvedAuth.userId);
      for (const ws of userWorkspaces) {
        const writable = ws.role !== 'viewer';
        if (ws.externalWorkspaceId) {
          addWorkspace({
            workspaceId: ws.externalWorkspaceId,
            memberId: appUserId,
            role: ws.role,
            writable,
            frozen: false,
          });
        }
        addWorkspace({
          workspaceId: ws.id,
          memberId: appUserId,
          role: ws.role,
          writable,
          frozen: false,
        });
      }
    }

    // If AMR identity lookup is wired and a workspace is targeted, check live AMR revocation / write status.
    let frozen = false;
    const targetWs = requestedWorkspaceId ?? activeWorkspaceId;
    if (options.amrIdentity && resolvedAuth.authUserId && targetWs) {
      try {
        const lookup = await options.amrIdentity.lookupIdentity(resolvedAuth.authUserId, {
          externalWorkspaceId: targetWs,
        });
        if (lookup.kind !== 'ok') {
          return c.json({ authenticated: false }, 401);
        }
        const amrRecord = lookup.data;
        if (amrRecord.active !== true || amrRecord.status !== 'active' || amrRecord.accessRevokedAt != null) {
          return c.json({ authenticated: false }, 401);
        }
        const liveWs = amrRecord.workspace;
        if (liveWs && liveWs.workspaceId === targetWs) {
          const isLocked = liveWs.lifecycleState === 'locked';
          const liveWritable = !isLocked && liveWs.effectiveWriteAccess === 'writable' && (!isPatAuth || hasScope(resolvedAuth, 'projects:write'));
          const existing = workspaces.find((w) => w.workspaceId === targetWs);
          if (existing) {
            existing.memberId = liveWs.workspaceMemberId || existing.memberId;
            existing.role = liveWs.role || existing.role;
            existing.writable = existing.writable && liveWritable;
            existing.frozen = isLocked;
          } else if (!isPatAuth) {
            addWorkspace({
              workspaceId: liveWs.workspaceId,
              memberId: liveWs.workspaceMemberId || appUserId,
              role: liveWs.role || 'member',
              writable: liveWritable,
              frozen: isLocked,
            });
          }
        }
      } catch {
        // fail-closed for writes if AMR live check cannot confirm status
        frozen = true;
      }
    }

    const identity: TvSessionResolveIdentity = {
      authenticated: true,
      authUserId,
      appUserId,
      activeWorkspaceId,
      workspaces,
      frozen,
      sessionId,
    };
    return c.json(identity, 200);
  });
}
