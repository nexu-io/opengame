import { z } from 'zod';

const accounts = z.array(z.object({
  userId: z.string().trim().min(1).max(128),
  openId: z.string().regex(/^ou_[0-9a-f]{32}$/).optional(),
}).strict());

// Only server-configured application accounts may make moderation decisions.
export function reviewerAccounts(raw?: string) {
  if (!raw) return [];
  try {
    const rows = accounts.parse(JSON.parse(raw));
    if (new Set(rows.map(row => row.userId)).size !== rows.length) return [];
    const ids = rows.flatMap(row => row.openId ? [row.openId] : []);
    if (new Set(ids).size !== ids.length) return [];
    return rows;
  } catch {
    return [];
  }
}
