import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { assertWorkspaceWritable, hasMinRole, hasScope, type AuthContext } from '../contracts/auth.ts';
import { CloudError, isCloudError } from '../contracts/errors.ts';

export interface WorkspaceRouteAuthOptions {
  readonly write: boolean;
  readonly requireMediaGenerate?: boolean;
}

export function authorizeWorkspaceAssetAccess(
  c: Context,
  getAuth: ((c: Context) => AuthContext | undefined) | undefined,
  options: WorkspaceRouteAuthOptions,
): AuthContext {
  const auth = getAuth ? getAuth(c) : ((c.get as (key: string) => unknown)('auth') as AuthContext | undefined);
  if (!auth?.workspaceId || !auth.userId) {
    throw new CloudError('UNAUTHORIZED', 'Authentication required', { status: 401 });
  }
  if (options.write) assertWorkspaceWritable(auth);
  const scope = options.write ? 'assets:write' : 'assets:read';
  if (!hasScope(auth, scope)) {
    throw new CloudError('INSUFFICIENT_SCOPE', `Missing required scope: ${scope}`, { status: 403 });
  }
  if (options.requireMediaGenerate && !hasScope(auth, 'media:generate')) {
    throw new CloudError('INSUFFICIENT_SCOPE', 'Missing required scope: media:generate', { status: 403 });
  }
  if (options.write && !hasMinRole(auth, 'editor')) {
    throw new CloudError('FORBIDDEN', 'Workspace editor role or higher is required', { status: 403 });
  }
  return auth;
}

export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new CloudError('INVALID_ARGUMENT', 'Invalid JSON request body', { status: 400 });
  }
}

export async function readOptionalJsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const raw = await c.req.json();
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    // fail-open: action endpoints such as confirm/reroll allow an empty body.
    return {};
  }
}

export const payloadTooLargeResponse = (c: Context) =>
  c.json({ code: 'PAYLOAD_TOO_LARGE', error: 'Request body is too large' }, 413);

export function workspaceOwner(auth: AuthContext): { workspaceId: string; userId: string } {
  return { workspaceId: auth.workspaceId, userId: auth.userId };
}

export function createPrivateWorkspaceRouter(): Hono {
  const app = new Hono();
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'private, no-store');
    }
  });
  app.onError((error, c) => {
    if (isCloudError(error)) {
      c.header('Cache-Control', 'private, no-store');
      return c.json(error.toJSON(), error.status as ContentfulStatusCode);
    }
    throw error;
  });
  return app;
}
