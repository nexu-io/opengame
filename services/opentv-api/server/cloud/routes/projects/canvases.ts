import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { readCanvas } from '../../db/index.ts';
import { body, router } from './common.ts';

const positions = z.record(z.string().min(1), z.strictObject({ x: z.number(), y: z.number() }));
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(s => s.length < 19 || s <= '9223372036854775807');
const graph = z.record(z.string(), z.unknown());
export const canvasFields = 'canvas_id AS id, graph, node_positions AS "nodePositions", revision::text';

export function canvases(db: Pool) {
  const app = router();
  const list = '/:project/canvases';
  const item = '/:project/canvases/:canvas';

  app.get(list, async c => {
    const { rows } = await db.query(`SELECT c.canvas_id AS id, c.graph, c.node_positions AS "nodePositions",
      c.revision::text FROM tv_projects p LEFT JOIN tv_canvases c USING (workspace_id, project_id)
      WHERE p.workspace_id = $1 AND p.project_id = $2 ORDER BY c.canvas_id`,
      [c.get('actor').workspaceId, c.req.param('project')]);
    return rows.length ? c.json({ canvases: rows.filter(row => row.id !== null) }) : c.notFound();
  });

  app.post(list, async c => {
    const input = await body(c, z.object({ graph: graph.optional(), nodePositions: positions.optional() }));
    const { rows } = await db.query(`INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
      SELECT workspace_id, project_id, $3, $4, $5 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2
      RETURNING ${canvasFields}`, [c.get('actor').workspaceId, c.req.param('project'), randomUUID(),
      input.graph ?? {}, input.nodePositions ?? {}]);
    return rows.length ? c.json(rows[0], 201) : c.notFound();
  });

  app.get(item, async c => {
    const canvas = await readCanvas(db, c.get('actor').workspaceId, c.req.param('project'), c.req.param('canvas'));
    return canvas ? c.json({ id: c.req.param('canvas'), ...canvas }) : c.notFound();
  });

  app.post(item + '/duplicate', async c => {
    const { rows } = await db.query(`INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
      SELECT workspace_id, project_id, $4, graph, node_positions FROM tv_canvases
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 RETURNING ${canvasFields}`,
      [c.get('actor').workspaceId, c.req.param('project'), c.req.param('canvas'), randomUUID()]);
    return rows.length ? c.json(rows[0], 201) : c.notFound();
  });

  app.put(item, async c => {
    const input = await body(c, z.object({ revision, graph }));
    const key = [c.get('actor').workspaceId, c.req.param('project'), c.req.param('canvas')];
    // The trigger increments only for a changed graph. Never overwrite a concurrent drag.
    const { rows } = await db.query(`UPDATE tv_canvases SET graph = $5::jsonb
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 AND revision = $4::bigint
      RETURNING ${canvasFields}`, [...key, input.revision, input.graph]);
    if (rows.length) return c.json(rows[0]);
    const current = await db.query(`SELECT revision::text FROM tv_canvases
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`, key);
    return current.rows.length
      ? c.json({ error: 'canvas_revision_conflict', currentRevision: current.rows[0].revision }, 409)
      : c.notFound();
  });

  app.patch(item + '/positions', async c => {
    const input = await body(c, z.strictObject({ positions }));
    const { rows } = await db.query(`UPDATE tv_canvases SET node_positions = node_positions || $4::jsonb
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 RETURNING revision::text`,
      [c.get('actor').workspaceId, c.req.param('project'), c.req.param('canvas'), input.positions]);
    return rows.length ? c.json(rows[0]) : c.notFound();
  });

  app.delete(item, async c => {
    const { rowCount } = await db.query(`DELETE FROM tv_canvases
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
      [c.get('actor').workspaceId, c.req.param('project'), c.req.param('canvas')]);
    return rowCount ? c.body(null, 204) : c.notFound();
  });
  return app;
}
