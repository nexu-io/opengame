import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';
import type { Database } from '../db/client.ts';
import { createPgStudioProductStore } from '../services/studio-products.ts';

/**
 * Read-only handler for `openmotion_assets_use(action="products")` so Cloud Agents can
 * discover and inspect the user's saved Marketing Studio products and their pinned asset references.
 */
export async function runCloudProductsTool(
  db: Database,
  auth: AuthContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const store = createPgStudioProductStore(db);
  const owner = { workspaceId: auth.workspaceId, userId: auth.userId };
  const all = await store.list(owner);

  const productId = typeof args.productId === 'string' ? args.productId.trim() : '';
  if (productId) {
    const product = all.find(item => item.id === productId);
    if (!product) {
      throw new CloudError('NOT_FOUND', `Product '${productId}' not found`, { status: 404, applied: false });
    }
    return { product };
  }

  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const filtered = query
    ? all.filter(item =>
      item.name.toLowerCase().includes(query)
      || item.url.toLowerCase().includes(query)
      || item.description.toLowerCase().includes(query))
    : all;

  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
    ? Math.max(1, Math.min(100, Math.floor(args.limit)))
    : 50;
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0;

  return {
    products: filtered.slice(offset, offset + limit),
    total: filtered.length,
  };
}
