import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Storage } from '../../storage/index.ts';
import { body, digest, name, router, tvProjectReadableSql } from '../projects/common.ts';
import { assetFile, listAssets, normalizeGeneratedAssetId, signed, stores, type Media } from './media.ts';
import { scheduleCleanup } from './objects.ts';
import { uploads } from './uploads.ts';

export function assets(db: Pool, storage: Storage) {
  const app = router();
  const current = stores.get(db);
  if (current && current !== storage) throw new Error('Pool already bound to another storage client');
  if (!current) {
    stores.set(db, storage);
    scheduleCleanup(db, storage);
  }
  app.route('/uploads', uploads(db, storage));
  app.get('/', async c => c.json({ assets: await listAssets(db, c.get('actor'), undefined, c.get('publicPagePrefix')) }));

  app.post('/sign', async c => {
    const actor = c.get('actor');
    const { workspaceId } = actor;
    const { projectId, assetIds, download, filename } = await body(c, z.object({
      projectId: name,
      assetIds: z.array(name).min(1).max(100),
      download: z.boolean().optional(),
      filename: z.string().trim().min(1).max(256).optional(),
    }));
    if (projectId === 'adapt-studio') return c.notFound();
    const uniqueIds = [...new Set(assetIds)];
    const lookupIds = [...new Set(uniqueIds.flatMap(id => {
      const normalized = normalizeGeneratedAssetId(id);
      return normalized !== id ? [id, normalized] : [id];
    }))];
    const { rows } = await db.query<Media & { asset_id: string }>(
      `SELECT a.asset_id, a.blob_sha256, a.remote_cdn_url
      FROM tv_project_assets a
      JOIN tv_projects p ON p.workspace_id = a.workspace_id AND p.project_id = a.project_id
      WHERE a.workspace_id = $1 AND a.project_id = $2 AND a.asset_id = ANY($3::text[])
        AND ${tvProjectReadableSql('p.', '$4', '$5')}`,
      [workspaceId, projectId, lookupIds, actor.workspaceType ?? 'personal', actor.memberId],
    );
    const byId = new Map(rows.map(row => [row.asset_id, row]));
    const resolved = uniqueIds.map(id => [id, byId.get(id) ?? byId.get(normalizeGeneratedAssetId(id))] as const);
    if (resolved.some(([, row]) => !row)) return c.notFound();
    const entries = await Promise.all(resolved.map(async ([id, row]) => {
      const downloadFilename = download ? (filename || id) : undefined;
      return [id, await signed(storage, workspaceId, row!, downloadFilename ? { downloadFilename } : undefined)] as const;
    }));
    if (entries.some(([, value]) => !value)) return c.notFound();
    return c.json({ urls: Object.fromEntries(entries) });
  });

  app.post('/adapt-sources', async c => {
    const { blobSha256 } = await body(c, z.object({ blobSha256: digest }));
    const sourceId = randomUUID();
    const { rowCount } = await db.query(`INSERT INTO tv_adapt_sources(workspace_id, source_id, blob_sha256)
      SELECT workspace_id, $2, sha256 FROM tv_workspace_blobs WHERE workspace_id = $1 AND sha256 = $3`,
      [c.get('actor').workspaceId, sourceId, blobSha256]);
    return rowCount ? c.json({ sourceId, blobSha256 }, 201) : c.notFound();
  });

  app.on('GET', ['/:project/:asset', '/:project/:asset/file', '/:project/:asset/thumb'],
    c => assetFile(c, db, c.req.param('project'), c.req.param('asset')));
  return app;
}
