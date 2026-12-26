import { z } from 'zod';

const accounts = z.array(z.object({
  userId: z.string().trim().min(1).max(128),
}).strict());

// Only server-configured application accounts may make moderation decisions.
export function reviewerAccounts(raw?: string) {
  if (!raw) return [];
  try {
    const rows = accounts.parse(JSON.parse(raw));
    if (new Set(rows.map(row => row.userId)).size !== rows.length) return [];
    return rows;
  } catch {
    return [];
  }
}
