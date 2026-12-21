import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { file } from '../assets/media.ts';
import { body, digest, name, router } from '../projects/common.ts';

const fields = 'material_id, name, blob_sha256';

export function materials(db: Pool) {
  const app = router();
  app.get('/', async c => {
    const { rows } = await db.query(`SELECT ${fields} FROM tv_materials WHERE workspace_id = $1 ORDER BY name, material_id`,
      [c.get('actor').workspaceId]);
    return c.json({ materials: rows });
  });
  app.post('/', async c => {
    const input = await body(c, z.object({ name, blobSha256: digest }));
    const { rows } = await db.query(`INSERT INTO tv_materials(workspace_id, material_id, blob_sha256, name)
      SELECT workspace_id, $2, sha256, $4 FROM tv_workspace_blobs WHERE workspace_id = $1 AND sha256 = $3
      RETURNING ${fields}`, [c.get('actor').workspaceId, randomUUID(), input.blobSha256, input.name]);
    return rows.length ? c.json(rows[0], 201) : c.notFound();
  });
  app.on('GET', ['/:id', '/:id/file'], async c => {
    const { rows } = await db.query(`SELECT ${fields} FROM tv_materials WHERE workspace_id = $1 AND material_id = $2`,
      [c.get('actor').workspaceId, c.req.param('id')]);
    if (!rows.length) return c.notFound();
    return c.req.path.endsWith('/file') ? file(c, db, rows[0]) : c.json(rows[0]);
  });
  app.delete('/:id', async c => {
    const { rowCount } = await db.query('DELETE FROM tv_materials WHERE workspace_id = $1 AND material_id = $2',
      [c.get('actor').workspaceId, c.req.param('id')]);
    return rowCount ? c.body(null, 204) : c.notFound();
  });
  return app;
}
