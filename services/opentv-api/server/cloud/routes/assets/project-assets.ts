import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { body, digest, name, router } from '../projects/common.ts';
import { assetDownloadUrl, assetFile, listAssets } from './media.ts';

export function projectAssets(db: Pool) {
  const app = router();
  const base = '/:project/assets';
  const internalProjectId = 'adapt-studio';
  app.get(base, async c => {
    const workspace = c.get('actor').workspaceId;
    const id = c.req.param('project');
    if (id === internalProjectId) return c.notFound();
    const project = await db.query('SELECT 1 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2', [workspace, id]);
    return project.rowCount ? c.json({ assets: await listAssets(db, workspace, id) }) : c.notFound();
  });

  app.post(base, async c => {
    const { blobSha256 } = await body(c, z.object({ blobSha256: digest }));
    const assetId = randomUUID();
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const { rowCount } = await db.query(`INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256)
      SELECT workspace_id, project_id, $3, sha256 FROM tv_projects JOIN tv_workspace_blobs USING (workspace_id)
      WHERE workspace_id = $1 AND project_id = $2 AND sha256 = $4`,
      [c.get('actor').workspaceId, projectId, assetId, blobSha256]);
    return rowCount ? c.json({ assetId, projectId, blobSha256 }, 201) : c.notFound();
  });

  app.post(base + '/copy', async c => {
    const { sourceProjectId, assetId } = await body(c, z.object({ sourceProjectId: name, assetId: name }));
    const targetProject = c.req.param('project');
    if (sourceProjectId === internalProjectId || targetProject === internalProjectId) return c.notFound();
    const id = randomUUID();
    const { rowCount } = await db.query(`INSERT INTO tv_project_assets
      SELECT a.workspace_id, p.project_id, $5, a.blob_sha256, a.remote_cdn_url FROM tv_project_assets a
      JOIN tv_projects p USING (workspace_id)
      WHERE a.workspace_id = $1 AND a.project_id = $2 AND a.asset_id = $3 AND p.project_id = $4`,
      [c.get('actor').workspaceId, sourceProjectId, assetId, targetProject, id]);
    return rowCount ? c.json({ assetId: id }, 201) : c.notFound();
  });

  app.get(base + '/download-url', c =>
    assetDownloadUrl(c, db, c.req.param('project')!, c.req.query('path'), c.req.query('filename')));

  app.on('GET', [base + '/:asset/file', base + '/:asset/thumb', base + '/file', base + '/thumb'],
    c => assetFile(c, db, c.req.param('project')!, c.req.param('asset') ?? c.req.query('path')));

  app.on('DELETE', [base + '/:asset', base], async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const asset = c.req.param('asset') ?? c.req.query('path');
    const { rowCount } = await db.query(`DELETE FROM tv_project_assets
      WHERE workspace_id = $1 AND project_id = $2 AND asset_id = $3`,
      [c.get('actor').workspaceId, projectId, asset]);
    return rowCount ? c.body(null, 204) : c.notFound();
  });
  return app;
}
