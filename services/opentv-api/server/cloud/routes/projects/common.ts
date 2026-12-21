import { Hono, type Context } from 'hono';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { CloudEnv } from '../../auth/session.ts';

export const name = z.string().trim().min(1).max(256).refine(s => !s.includes('\0'));
export const digest = z.string().regex(/^[a-f0-9]{64}$/);

class InvalidJson extends Error {}

export function router() {
  const app = new Hono<CloudEnv>();
  app.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof InvalidJson) return c.json({ error: 'invalid_request' }, 400);
    if ('code' in error && (error.code === '23503' || error.code === '23505' || error.code === '55P03')) {
      return c.json({ error: 'resource_conflict' }, 409);
    }
    throw error;
  });
  return app;
}

export async function body<T>(c: Context<CloudEnv>, schema: z.ZodType<T>) {
  return schema.parse(await c.req.json().catch(cause => {
    throw new InvalidJson('Invalid JSON body', { cause });
  }));
}

export async function transaction<T>(db: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
