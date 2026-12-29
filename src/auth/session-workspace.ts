import { and, eq, exists, gt, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { asUpdate } from '../db/helpers.ts';
import { authSessions } from '../db/schema/auth.ts';

export interface SessionWorkspace {
  workspaceId: string;
  revision: number;
}

export interface AuthSessionRecord {
  id: string;
  userId: string;
  workspaceId: string;
  workspaceRevision: number;
  tokenHash: string;
  csrfTokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date;
  createdAt: Date;
}

export type CachedWorkspace = Pick<AuthSessionRecord, 'id' | 'workspaceId' | 'workspaceRevision'>;

// Check a cache hit in the existing membership query, including when Redis
// retained both a stale payload and its matching marker during an outage.
export function matchesCachedWorkspace(db: Database, userId: string, cached: CachedWorkspace) {
  return exists(db.select({ id: authSessions.id }).from(authSessions).where(and(
    eq(authSessions.id, cached.id),
    eq(authSessions.userId, userId),
    isNull(authSessions.revokedAt),
    gt(authSessions.expiresAt, sql`clock_timestamp()`),
    eq(authSessions.workspaceId, cached.workspaceId),
    eq(authSessions.workspaceRevision, cached.workspaceRevision),
  )));
}

// Comparing only the workspace would miss a switch away and back during the request.
export async function updatePgSessionWorkspace(
  db: Database, sessionId: string, workspaceId: string, expected: SessionWorkspace,
): Promise<boolean> {
  return db.transaction(async tx => {
    // An UPDATE can evaluate its predicate before waiting for a row lock.
    const [locked] = await tx.select({ id: authSessions.id }).from(authSessions)
      .where(eq(authSessions.id, sessionId)).for('update');
    if (!locked) return false;
    const rows = await tx.update(authSessions)
      .set(asUpdate(authSessions, {
        workspaceId,
        workspaceRevision: sql`${authSessions.workspaceRevision} + 1`,
        lastSeenAt: sql`clock_timestamp()`,
      }))
      .where(and(
        eq(authSessions.id, sessionId),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, sql`clock_timestamp()`),
        eq(authSessions.workspaceId, expected.workspaceId),
        eq(authSessions.workspaceRevision, expected.revision),
      ))
      .returning({ id: authSessions.id });
    return rows.length > 0;
  });
}
