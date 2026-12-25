import { and, eq } from 'drizzle-orm';
import { CloudError } from '../contracts/errors.ts';
import type { Database, DbExecutor } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { idempotencyReceipts as receipts } from '../db/schema/jobs.ts';

interface ImportKey {
  workspaceId: string;
  userId: string;
  requestId: string;
  inputHash: string;
  leaseMs: number;
}

function keyWhere(key: ImportKey, scope: string) {
  return and(eq(receipts.workspaceId, key.workspaceId), eq(receipts.scope, scope), eq(receipts.requestId, key.requestId));
}

function busy(requestId: string) {
  return new CloudError('REQUEST_ID_CONFLICT',
    `Import request "${requestId}" is already in progress. Retry shortly with the same requestId.`,
    { status: 409, applied: 'unknown' });
}

// Keep the original key for rolling upgrades. Only its recorded importer may reuse it.
// Look for an existing private receipt even after the original key expires.
export async function lookupImport(db: DbExecutor, key: ImportKey, lock = false) {
  const read = async (scope: string) => {
    const query = db.select().from(receipts).where(keyWhere(key, scope));
    const [row] = await (lock ? query.for('update') : query);
    return row;
  };
  const active = (receipt: typeof receipts.$inferSelect) =>
    receipt.state === 'pending' && new Date(receipt.updatedAt).getTime() >= Date.now() - key.leaseMs;
  const shared = 'archive:import';
  const personal = `${shared}:${key.userId}`;
  let scope = shared;
  let row = await read(shared);
  if (row?.responsePayload?.ownerUserId !== key.userId) {
    const fallback = await read(personal);
    // Older replicas publish the importer only on completion. Do not race an active writer.
    if (!fallback && row && !row.responsePayload?.ownerUserId && active(row)) throw busy(key.requestId);
    if (row || fallback) scope = personal;
    row = fallback;
  }
  if (row) {
    if (row.responsePayload?.ownerUserId !== key.userId) throw busy(key.requestId);
    if (row.inputHash.trim() !== key.inputHash) {
      throw new CloudError('REQUEST_ID_CONFLICT', `requestId "${key.requestId}" was used for a different import.`,
        { status: 409, applied: false });
    }
    if (active(row)) throw busy(key.requestId);
  }
  return { scope, row };
}

export function claimImport(db: Database, key: ImportKey, leaseToken: string) {
  return db.transaction(async tx => {
    // Validation can overlap another claimant. Recheck ownership under a row lock before resuming.
    for (let attempt = 0; attempt < 3; attempt++) {
      const { scope, row } = await lookupImport(tx, key, true);
      if (row?.state === 'completed') return row;
      const lease = { state: 'pending' as const, resourceId: leaseToken, updatedAt: new Date() };
      if (row) {
        const [resumed] = await tx.update(receipts).set(asUpdate(receipts, lease))
          .where(keyWhere(key, scope)).returning();
        return resumed;
      }
      const [created] = await tx.insert(receipts).values(asInsert(receipts, {
        ...lease, workspaceId: key.workspaceId, scope, requestId: key.requestId, inputHash: key.inputHash,
        responsePayload: { ownerUserId: key.userId, imported: [] },
      })).onConflictDoNothing({ target: [receipts.workspaceId, receipts.scope, receipts.requestId] }).returning();
      if (created) return created;
      // A concurrent insert won the empty shared or personal key. Read its owner on the next pass.
    }
    throw busy(key.requestId);
  });
}
