import { z } from 'zod';
import { CloudError } from '../contracts/errors.ts';
import type { AppConfig } from '../infra/config.ts';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const amrPilotIdentitySchema = z.object({ actor: id, workspace: id });
export type AmrPilotIdentity = z.infer<typeof amrPilotIdentitySchema>;
export const PAT_PILOT_SESSION_PREFIX = 'pat:';

/**
 * A browser or PAT session whose AMR identity is checked before its Pilot grants are issued, renewed or taken
 * over. `readIdentity()` gives null only once the session ended (signed out or expired), and `unknown` while the
 * session is active but its AMR identity is missing from the auth cache, which is not a sign-out (OPEND-6259).
 */
export interface AmrPilotSession {
  key: string;
  readIdentity(): Promise<AmrPilotIdentity | 'unknown' | null>;
}

const resolvedIdentity = amrPilotIdentitySchema.extend({ status: z.string() });
const renewedGrant = amrPilotIdentitySchema.extend({
  id,
  expires: z.iso.datetime({ offset: true }),
});
export type AmrPilotRenewedGrant = z.infer<typeof renewedGrant>;
const issuedGrant = renewedGrant.extend({
  token: z.string().regex(/^amr-grant-[A-Za-z0-9_-]{43}$/),
});
export type AmrPilotGrant = z.infer<typeof issuedGrant>;

type Operation = 'resolve-identity' | 'issue-grant' | 'renew-grant' | 'revoke-grant';
type Failure = 'request_failed' | 'unexpected_status' | 'invalid_response';

export class AmrPilotAuthError extends Error {
  readonly operation: Operation;
  readonly code: Failure;
  readonly status?: number;

  constructor(operation: Operation, code: Failure, status?: number) {
    super(`AMR Pilot authorization: ${operation} failed (${code}${status === undefined ? '' : `, HTTP ${status}`})`);
    this.name = 'AmrPilotAuthError';
    this.operation = operation;
    this.code = code;
    this.status = status;
  }

  /** True when AMR explicitly rejected the request with a 4xx status. */
  get rejected(): boolean {
    return this.code === 'unexpected_status' && this.status !== undefined && this.status >= 400 && this.status < 500;
  }

  /** True when the failure is transient (network/timeout, 5xx, or invalid response) and may succeed on retry. */
  get retryable(): boolean {
    return !this.rejected;
  }
}

export interface AmrPilotAuthOptions {
  baseUrl: string;
  serviceToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export class AmrPilotAuthClient {
  readonly #options: AmrPilotAuthOptions;

  constructor(options: AmrPilotAuthOptions) {
    this.#options = options;
  }

  private now(): number {
    return (this.#options.now ?? Date.now)();
  }

  private async request(
    operation: Operation,
    path: string,
    method: 'POST' | 'DELETE',
    input: object,
    expected: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    let response: Response;
    const timeout = AbortSignal.timeout(this.#options.timeoutMs ?? 5_000);
    try {
      response = await (this.#options.fetch ?? fetch)(new URL(path, this.#options.baseUrl), {
        method,
        headers: {
          'content-type': 'application/json',
          'x-opengame-service-token': this.#options.serviceToken,
        },
        body: JSON.stringify(input),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new AmrPilotAuthError(operation, 'request_failed');
    }
    if (response.status !== expected) {
      void response.body?.cancel().catch(() => {});
      throw new AmrPilotAuthError(operation, 'unexpected_status', response.status);
    }
    return response;
  }

  private async decode<T>(response: Response, schema: z.ZodType<T>, operation: Operation): Promise<T> {
    const result = schema.safeParse(await response.json().catch(() => null));
    if (!result.success) throw new AmrPilotAuthError(operation, 'invalid_response', response.status);
    return result.data;
  }

  async resolveIdentity(authUserId: string): Promise<AmrPilotIdentity> {
    try {
      const response = await this.request('resolve-identity', '/api/internal/opengame/resolve-identity',
        'POST', { authUserId }, 200);
      const { actor, workspace, status } = await this.decode(response, resolvedIdentity, 'resolve-identity');
      if (status !== 'active') throw new CloudError('FORBIDDEN', 'Your AMR account is inactive.', { status: 403 });
      return { actor, workspace };
    } catch (error) {
      if (!(error instanceof AmrPilotAuthError)) throw error;
      if (error.status === 403 || error.status === 404) {
        throw new CloudError('FORBIDDEN', 'Your AMR account is unavailable.', { status: 403 });
      }
      throw new CloudError('AUTH_UNAVAILABLE', 'Unable to verify your AMR account.', { status: 503 });
    }
  }

  async issuePilotGrant({ actor, workspace }: AmrPilotIdentity): Promise<AmrPilotGrant> {
    const response = await this.request('issue-grant', '/api/internal/pilot/authorizations',
      'POST', { actor, workspace }, 201);
    const grant = await this.decode(response, issuedGrant, 'issue-grant');
    if (grant.actor !== actor || grant.workspace !== workspace || !(Date.parse(grant.expires) > this.now())) {
      // The response identifies a grant even when it cannot be used for the requested scope.
      await this.revokePilotGrant(grant);
      throw new AmrPilotAuthError('issue-grant', 'invalid_response', response.status);
    }
    return grant;
  }

  async renewPilotGrant(
    { id, actor, workspace }: Pick<AmrPilotGrant, 'id' | 'actor' | 'workspace'>,
    options?: { signal?: AbortSignal },
  ): Promise<AmrPilotRenewedGrant> {
    const response = await this.request(
      'renew-grant',
      `/api/internal/pilot/authorizations/${encodeURIComponent(id)}/renew`,
      'POST',
      { actor },
      200,
      options?.signal,
    );
    const renewed = await this.decode(response, renewedGrant, 'renew-grant');
    if (
      renewed.id !== id
      || renewed.actor !== actor
      || renewed.workspace !== workspace
      || !(Date.parse(renewed.expires) > this.now())
    ) {
      throw new AmrPilotAuthError('renew-grant', 'invalid_response', response.status);
    }
    return renewed;
  }

  async revokePilotGrant({ id, actor }: Pick<AmrPilotGrant, 'id' | 'actor'>): Promise<void> {
    await this.request('revoke-grant', `/api/internal/pilot/authorizations/${encodeURIComponent(id)}`,
      'DELETE', { actor }, 204);
  }
}

export function amrPilotAuthFromConfig(
  config: Pick<AppConfig, 'AMR_API_INTERNAL_URL' | 'OPENDESIGN_API_URL' | 'OPENGAME_INTERNAL_API_TOKEN'>,
  fetchFn?: typeof fetch,
): AmrPilotAuthClient | undefined {
  if (!config.OPENGAME_INTERNAL_API_TOKEN) return undefined;
  return new AmrPilotAuthClient({
    baseUrl: config.AMR_API_INTERNAL_URL ?? config.OPENDESIGN_API_URL,
    serviceToken: config.OPENGAME_INTERNAL_API_TOKEN,
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
}
