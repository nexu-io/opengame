import { hasMinRole, hasScope, type AuthContext } from '../contracts/auth.ts';
import type { AppConfig } from '../infra/config.ts';
import { intersectScopesWithRole, sha256Hex, type AuthStore, type PatRecord } from './store.ts';

// Pin the exact HTTPS origin from the fixed Test chart without publishing an internal URL.
// Changes require a coordinated chart review. Request headers and roster data cannot set this pin.
export const fixedTestOrigin = {
  matches(origin: string) {
    return sha256Hex(origin) === '005285490eb0c954eab66669f8b7f9af93c69219d06b506fb62c7b633fe443a4';
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Subject = Pick<PatRecord, 'userId' | 'workspaceId'>;
export type PatConfig = Partial<Pick<AppConfig, 'APP_PRODUCT' | 'APP_DEPLOYMENT_MODE' | 'AUTH_MODE' |
  'APP_PUBLIC_ORIGIN' | 'APP_TRACKING_ENV' | 'PAT_AUTH_ENABLED' | 'PAT_ALLOWLIST_REQUIRED' | 'PAT_ALLOWLIST'>>;

function parseSubjects(raw: string | undefined): Map<string, number> | undefined {
  // The three fields use ASCII literals only. Count keys before JSON.parse collapses duplicates.
  if (!raw || raw.includes('\\')) return;
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || !rows.length || raw.match(/"\s*:/g)?.length !== rows.length * 3) return;
    const subjects = new Map<string, number>();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Object.keys(row).length !== 3) return;
      const { userId, workspaceId, issuedAfter } = row;
      if (typeof userId !== 'string' || typeof workspaceId !== 'string' || !UUID.test(userId) || !UUID.test(workspaceId)) return;
      if (typeof issuedAfter !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(issuedAfter)) return;
      const cutoff = Date.parse(issuedAfter);
      const key = userId + '/' + workspaceId;
      if (new Date(cutoff).toISOString() !== issuedAfter.replace('Z', '.000Z') || subjects.has(key)) return;
      subjects.set(key, cutoff);
    }
    return subjects;
  } catch {
    return;
  }
}

export function patPolicy(config: PatConfig) {
  const origin = config.APP_PUBLIC_ORIGIN;
  const host = origin && new URL(origin).hostname.replace(/\.$/, '');
  const fixed = config.APP_PRODUCT === 'opengame' && config.APP_DEPLOYMENT_MODE === 'cloud'
    && !!host && (host === 'apps.open-design.ai' || fixedTestOrigin.matches('https://' + host));
  const restricted = fixed || config.PAT_ALLOWLIST_REQUIRED !== undefined || config.PAT_ALLOWLIST !== undefined;
  const enabled = config.PAT_AUTH_ENABLED === true;
  const subjects = enabled && config.PAT_ALLOWLIST_REQUIRED === 'true' && fixed
    && config.APP_TRACKING_ENV === 'test' && origin && fixedTestOrigin.matches(origin) && config.AUTH_MODE === 'oidc'
    ? parseSubjects(config.PAT_ALLOWLIST) : undefined;

  function allows(subject: Subject, at: number): boolean {
    if (!restricted) return enabled;
    const cutoff = subjects?.get(subject.userId + '/' + subject.workspaceId);
    return cutoff !== undefined && at > cutoff && Date.now() > cutoff;
  }
  return {
    restricted,
    visible(auth?: AuthContext) {
      return restricted ? !!auth && auth.authMethod === 'session_cookie' && allows(auth, Date.now()) : enabled;
    },
    accepts(row: PatRecord) {
      return allows(row, row.createdAt.getTime());
    },
  };
}

export type PatPolicy = ReturnType<typeof patPolicy>;

export async function pilotPatAccess(
  store: Pick<AuthStore, 'findActivePatById' | 'findMembership'>,
  policy: PatPolicy,
  tokenId: string,
  owner?: Subject,
) {
  const row = await store.findActivePatById(tokenId);
  if (!row || !policy.accepts(row)) return null;
  if (owner && (row.userId !== owner.userId || row.workspaceId !== owner.workspaceId)) return null;
  const membership = await store.findMembership(row.workspaceId, row.userId);
  if (!membership || !hasMinRole(membership, 'editor')) return null;
  const scopes = intersectScopesWithRole(row.scopes, membership.role);
  if (!hasScope({ scopes }, 'projects:write') || !hasScope({ scopes }, 'mcp:tools')) return null;
  return { membership, scopes };
}
