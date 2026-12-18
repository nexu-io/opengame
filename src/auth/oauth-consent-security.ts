import type { Context } from 'hono';
import { sha256Hex, timingSafeStringEqual } from './session.ts';
import type { AuthKeyValueCache } from './store.ts';

export const OAUTH_CONSENT_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export interface ValidatedAuthorizeConsentInput {
  readonly client: { readonly clientId: string };
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scope: string;
  readonly state?: string | null;
  readonly resource?: string | null;
}

export function computeOAuthConsentRequestDigest(input: ValidatedAuthorizeConsentInput): string {
  return sha256Hex(
    JSON.stringify({
      clientId: input.client.clientId,
      redirectUri: input.redirectUri,
      responseType: 'code',
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: 'S256',
      scope: input.scope,
      state: input.state ?? '',
      resource: input.resource ?? '',
    }),
  );
}

export function applyOAuthConsentSecurityHeaders(c: Context): void {
  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', OAUTH_CONSENT_CSP);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
}

export function applyOAuthRedirectSecurityHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
}

export async function storeOAuthConsentToken(
  cache: AuthKeyValueCache,
  consentToken: string,
  userId: string,
  workspaceId: string,
  validated: ValidatedAuthorizeConsentInput,
  ttlSec: number,
): Promise<void> {
  const requestDigest = computeOAuthConsentRequestDigest(validated);
  await cache.set(
    `om:oauth:consent:${sha256Hex(consentToken)}`,
    JSON.stringify({ userId, workspaceId, clientId: validated.client.clientId, requestDigest }),
    ttlSec,
  );
}

export async function verifyAndConsumeOAuthConsentToken(
  cache: AuthKeyValueCache,
  consentToken: string | undefined,
  userId: string,
  validated: ValidatedAuthorizeConsentInput,
): Promise<{ ok: true } | { ok: false; status: 400 | 403; error: string; description: string }> {
  if (!consentToken) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'Missing consent_token' };
  }
  const key = `om:oauth:consent:${sha256Hex(consentToken)}`;
  const stored = cache.getdel
    ? await cache.getdel(key)
    : await (async () => {
        const val = await cache.get(key);
        await cache.del(key);
        return val;
      })();
  if (!stored) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'Consent token expired or already used' };
  }
  const parsed = JSON.parse(stored) as { userId: string; clientId: string; requestDigest?: string };
  const submittedDigest = computeOAuthConsentRequestDigest(validated);
  if (
    !timingSafeStringEqual(parsed.userId, userId)
    || parsed.clientId !== validated.client.clientId
    || !parsed.requestDigest
    || !timingSafeStringEqual(parsed.requestDigest, submittedDigest)
  ) {
    return { ok: false, status: 403, error: 'access_denied', description: 'Consent token mismatch' };
  }
  return { ok: true };
}
