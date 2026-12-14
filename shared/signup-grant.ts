// AMR owns the grant and its funding rules. This projection never authorizes a request.
export type SignupGrant = {
  status: 'active' | 'exhausted' | 'expired';
  remainingUsd: string;
  expiresAt: string;
  allowedModels: string[];
};

export type SignupGrantState = SignupGrant['status'] | 'none' | 'unknown';

export const NB3_LITE_MODEL = 'nano-banana-3-lite';
export const NB3_FLAGSHIP_MODEL = 'nano-banana-3';

export function parseSignupGrant(value: unknown): SignupGrant | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.status !== 'active' && row.status !== 'exhausted' && row.status !== 'expired') return undefined;
  if (typeof row.remainingUsd !== 'string' || !/^\d+(?:\.\d+)?$/.test(row.remainingUsd) || !Number.isFinite(Number(row.remainingUsd))) return undefined;
  if (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt))) return undefined;
  if (!Array.isArray(row.allowedModels) || !row.allowedModels.every(model => typeof model === 'string' && model.length > 0)) return undefined;
  return { status: row.status, remainingUsd: row.remainingUsd, expiresAt: row.expiresAt, allowedModels: row.allowedModels };
}

export function signupGrantState(grant: SignupGrant | null | undefined, now = Date.now()): SignupGrantState {
  if (grant === undefined) return 'unknown';
  if (grant === null) return 'none';
  if (grant.status !== 'active') return grant.status;
  if (Date.parse(grant.expiresAt) <= now) return 'expired';
  return Number(grant.remainingUsd) > 0 ? 'active' : 'exhausted';
}
