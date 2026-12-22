import { Hono } from 'hono';
import { imageResolutionCapForPlan } from '../../shared/image-resolution-cap.ts';
import { buildCloudIntegrationInfo } from '../../shared/integration.ts';
import { cloudPhase1Tools } from '../../shared/cloud-phase1-tools.ts';
import { isUuid } from '../../shared/project-validation.ts';
import { VERSION } from '../../shared/version.ts';
import { syncAmrPilotSessionWorkspaceCache } from '../auth/amr-pilot-auth.ts';
import type { AmrIdentityClient } from '../auth/amr-identity.ts';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import { buildOAuth21Config } from '../auth/oauth21.ts';
import { sessionCacheKey } from '../auth/session.ts';
import type { AuthKeyValueCache, AuthStore } from '../auth/store.ts';
import type { Logger } from '../infra/logger.ts';
import { CloudError, isCloudError } from '../contracts/errors.ts';
import { isCloudBridgeEnabled, type AppConfig } from '../infra/config.ts';
import { clearMediaBalanceCircuit, type MediaBalanceCircuitRedis } from '../services/media-balance-circuit.ts';
import {
  gatewayCallContextFromAuth,
  hasSpendableWalletBalance,
  type PlatformModelGateway,
} from '../services/model-gateway.ts';

export interface AccountRoutesDeps {
  config: AppConfig;
  authStore: AuthStore;
  gateway: PlatformModelGateway;
  amrIdentity?: AmrIdentityClient;
  cache?: AuthKeyValueCache;
  logger?: Logger;
  upgradeHandoffEnabled?: boolean;
  balanceCircuitRedis?: MediaBalanceCircuitRedis;
}

/**
 * Hono routes mounted at `/motion-api/account`.
 * Exposes cloud user identity, workspace switcher, OpenDesign billing/console link,
 * and Streamable HTTP `/mcp` integration metadata.
 */
export function createAccountRoutes(deps: AccountRoutesDeps): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();
  const consoleUrl = deps.config.OPENDESIGN_CONSOLE_URL;
  const oauthCfg = buildOAuth21Config(deps.config);

  app.get('/signup-grant-usage', async (c) => {
    c.header('Cache-Control', 'no-store');
    const offer = await deps.gateway.getSignupGrantOffer?.(c.req.raw.signal);
    return c.json(offer ?? { enabled: false, defaultImageModelId: null, models: [] });
  });

  app.get('/summary', async (c) => {
    try {
      const auth = getAuthContext(c);
      c.header('Cache-Control', 'private, no-store');
      c.header('Vary', 'Cookie, Authorization');
      const refresh = c.req.query('refresh') === 'true';
      const gatewayCtx = gatewayCallContextFromAuth(auth, { signal: c.req.raw.signal });
      const [user, activeWorkspace, workspaces, billing, availableModels] = await Promise.all([
        deps.authStore.findUserById(auth.userId),
        deps.authStore.findWorkspaceById(auth.workspaceId),
        deps.config.AUTH_MODE === 'oidc' && deps.amrIdentity
          ? deps.amrIdentity.syncAndListLiveWorkspaces(deps.authStore, auth, { bypassCache: true })
          : deps.authStore.listUserWorkspaces(auth.userId),
        deps.gateway.getBillingSummary
          ? deps.gateway.getBillingSummary(gatewayCtx, { refresh })
          : Promise.resolve(null),
        deps.gateway.listMediaModels(gatewayCtx, { refresh }).catch(() => null),
      ]);

      let resolvedActiveWorkspace = activeWorkspace;
      let resolvedRole = auth.role;
      if (
        deps.config.AUTH_MODE === 'oidc' &&
        deps.amrIdentity &&
        workspaces.length > 0 &&
        !workspaces.some((ws) => ws.id === auth.workspaceId)
      ) {
        const fallbackWs = workspaces.find((ws) => ws.workspaceType !== 'team') ?? workspaces[0]!;
        if (auth.authMethod === 'session_cookie' && auth.sessionId) {
          await deps.authStore.updateSessionWorkspace(auth.sessionId, fallbackWs.id, auth.workspaceId).catch(() => {});
          const sessionTokenHash = c.get('sessionTokenHash');
          if (deps.cache && sessionTokenHash) {
            await deps.cache.del(sessionCacheKey(sessionTokenHash)).catch(() => {});
            await syncAmrPilotSessionWorkspaceCache(deps.cache, sessionTokenHash, fallbackWs.externalWorkspaceId);
          }
        }
        resolvedActiveWorkspace = (await deps.authStore.findWorkspaceById(fallbackWs.id)) ?? activeWorkspace;
        resolvedRole = fallbackWs.role;
      }

      if (hasSpendableWalletBalance(billing)) {
        await clearMediaBalanceCircuit(auth.workspaceId, { redis: deps.balanceCircuitRedis });
      }

      return c.json({
        authenticated: true,
        authMode: auth.authMode,
        authMethod: auth.authMethod,
        upgradeHandoffEnabled: Boolean(deps.upgradeHandoffEnabled),
        patAuthEnabled: Boolean(deps.config.PAT_AUTH_ENABLED),
        consoleUrl,
        user: {
          id: auth.userId,
          appUserId: user?.appUserId ?? auth.appUserId ?? null,
          email: user?.email ?? auth.email ?? null,
          displayName: user?.displayName ?? auth.displayName ?? 'User',
          avatarUrl: user?.avatarUrl ?? null,
          planTier: billing?.plan ?? user?.planTier ?? null,
        },
        activeWorkspace: resolvedActiveWorkspace
          ? {
              id: resolvedActiveWorkspace.id,
              slug: resolvedActiveWorkspace.slug,
              name: resolvedActiveWorkspace.name,
              role: resolvedRole,
              externalWorkspaceId: resolvedActiveWorkspace.externalWorkspaceId,
              workspaceType: resolvedActiveWorkspace.workspaceType === 'team' ? 'team' : 'personal',
            }
          : {
              id: auth.workspaceId,
              slug: 'workspace',
              name: 'Workspace',
              role: resolvedRole,
              externalWorkspaceId: auth.externalWorkspaceId ?? null,
              workspaceType: auth.workspaceType === 'team' ? 'team' : 'personal',
            },
        workspaces,
        billing: billing ?? {
          plan: 'cloud',
          mediaEntitlement: 'unknown',
          unavailable: true,
        },
        ...(billing?.errorStatus ? { billingError: { status: billing.errorStatus } } : {}),
        modelGateway: {
          provider: deps.gateway.providerId,
          mode: deps.gateway.mode,
          ...(availableModels !== null ? { availableModelCount: availableModels.length } : {}),
        },
      });
    } catch (error) {
      if (isCloudError(error)) {
        return c.json(error.toJSON(), error.status as 400 | 401 | 403 | 404 | 500);
      }
      throw error;
    }
  });

  app.get('/resolution-cap', async (c) => {
    const auth = getAuthContext(c);
    const ctx = gatewayCallContextFromAuth(auth, { signal: c.req.raw.signal });
    // fail-open: return null cap when billing summary lookup fails
    const billing = await deps.gateway.getBillingSummary?.(ctx).catch(() => {
      deps.logger?.warn('Billing unavailable for account resolution cap');
      return null;
    });
    const cap = billing && !billing.unavailable
      ? imageResolutionCapForPlan(billing.plan, c.req.query('modelId'))
      : undefined;
    c.header('Cache-Control', 'private, no-store');
    c.header('Vary', 'Cookie, Authorization');
    return c.json({ cap: cap ?? null });
  });

  app.get('/workspaces', async (c) => {
    try {
      const auth = getAuthContext(c);
      c.header('Cache-Control', 'private, no-store');
      c.header('Vary', 'Cookie, Authorization');
      const workspaces =
        deps.config.AUTH_MODE === 'oidc' && deps.amrIdentity
          ? await deps.amrIdentity.syncAndListLiveWorkspaces(deps.authStore, auth, { bypassCache: true })
          : await deps.authStore.listUserWorkspaces(auth.userId);
      return c.json({
        activeWorkspaceId: auth.workspaceId,
        workspaces,
      });
    } catch (error) {
      if (isCloudError(error)) {
        return c.json(error.toJSON(), error.status as 400 | 401 | 403 | 404 | 500 | 503);
      }
      throw error;
    }
  });

  app.post('/workspaces/switch', async (c) => {
    const auth = getAuthContext(c);
    if (auth.authMethod !== 'session_cookie' || !auth.sessionId) {
      return c.json(
        {
          code: 'FORBIDDEN',
          error: 'Workspace switching requires an interactive browser cookie session.',
        },
        403,
      );
    }

    const body = (await c.req.json().catch(() => null)) as { workspaceId?: unknown } | null;
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : '';
    if (!isUuid(workspaceId)) {
      return c.json({ code: 'INVALID_ARGUMENT', error: 'workspaceId must be a valid UUID' }, 400);
    }

    let membership = await deps.authStore.findMembership(workspaceId, auth.userId);
    if (!membership) {
      return c.json(
        { code: 'WORKSPACE_FORBIDDEN', error: 'You do not belong to the requested workspace.' },
        403,
      );
    }

    // Re-verify target membership live against AMR in OIDC mode so stale local projections
    // for removed team workspaces can never be switched into (OPEND-7962).
    if (deps.config.AUTH_MODE === 'oidc' && deps.amrIdentity && membership.workspace.externalWorkspaceId) {
      const targetExternalId = membership.workspace.externalWorkspaceId;
      try {
        const verified = await deps.amrIdentity.verifyAndEnrichAuthContext(deps.authStore, auth, {
          requestedExternalWorkspaceId: targetExternalId,
          bypassCache: true,
          validateIdentity(data) {
            if (
              data.status !== 'active' ||
              data.authUserId !== auth.authUserId ||
              (auth.appUserId && data.appUserId !== auth.appUserId) ||
              data.workspace?.workspaceId !== targetExternalId
            ) {
              throw new CloudError('WORKSPACE_FORBIDDEN', 'You do not belong to the requested workspace.', {
                status: 403,
              });
            }
          },
        });
        const refreshed = await deps.authStore.findMembership(verified.workspaceId, auth.userId);
        if (!refreshed) {
          return c.json(
            { code: 'WORKSPACE_FORBIDDEN', error: 'You do not belong to the requested workspace.' },
            403,
          );
        }
        membership = { ...refreshed, role: verified.role };
      } catch (error) {
        if (isCloudError(error)) {
          if (error.code === 'PROJECT_NOT_FOUND' || error.code === 'WORKSPACE_FORBIDDEN') {
            await deps.amrIdentity.syncAndListLiveWorkspaces(deps.authStore, auth, { bypassCache: true }).catch(() => {});
            return c.json(
              { code: 'WORKSPACE_FORBIDDEN', error: 'You do not belong to the requested workspace.' },
              403,
            );
          }
          return c.json(error.toJSON(), error.status as 400 | 401 | 403 | 404 | 500 | 503);
        }
        throw error;
      }
    }

    await deps.authStore.updateSessionWorkspace(auth.sessionId, workspaceId);
    const sessionTokenHash = c.get('sessionTokenHash');
    if (deps.cache && sessionTokenHash) {
      await deps.cache.del(sessionCacheKey(sessionTokenHash));
      await syncAmrPilotSessionWorkspaceCache(deps.cache, sessionTokenHash, membership.workspace.externalWorkspaceId);
    }

    return c.json({
      ok: true,
      activeWorkspace: {
        id: membership.workspace.id,
        slug: membership.workspace.slug,
        name: membership.workspace.name,
        role: membership.role,
        externalWorkspaceId: membership.workspace.externalWorkspaceId ?? null,
        workspaceType: membership.workspace.workspaceType === 'team' ? 'team' : 'personal',
      },
    });
  });

  app.get('/integration', (c) => {
    const auth = getAuthContext(c);
    const info = buildCloudIntegrationInfo({
      product: deps.config.APP_PRODUCT,
      publicOrigin: deps.config.APP_PUBLIC_ORIGIN,
      version: VERSION,
      workspaceId: auth.workspaceId,
      authMode: deps.config.AUTH_MODE,
      oauth2Enabled: true,
      patEnabled: deps.config.PAT_AUTH_ENABLED,
      authorizationServerUrl: oauthCfg.issuer,
      resourceMetadataUrl: oauthCfg.resourceMetadataUrl,
      tools: cloudPhase1Tools(deps.config.APP_PUBLIC_ORIGIN, isCloudBridgeEnabled(deps.config)).map(tool => ({ name: tool.name, description: tool.description })),
    });
    return c.json(info);
  });

  return app;
}
