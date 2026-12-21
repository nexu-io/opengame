import type { Pool } from 'pg';
import { z } from 'zod';
import { projectAssets } from '../assets/project-assets.ts';
import { canvases } from './canvases.ts';
import { body, name, router, transaction } from './common.ts';
import { createCanvas, createProject, projectFields, templates } from './templates.ts';

const internalProjectId = 'adapt-studio';
const title = z.object({ title: name }).transform(input => input.title)
  .or(z.object({ name }).transform(input => input.name));

export function projects(db: Pool) {
  const app = router();
  app.route('/', templates(db));
  app.route('/', canvases(db));
  app.route('/', projectAssets(db));

  app.get('/', async c => {
    const { rows } = await db.query(`SELECT ${projectFields} FROM tv_projects
      WHERE workspace_id = $1 AND project_id <> $2 ORDER BY created_at DESC, project_id`,
      [c.get('actor').workspaceId, internalProjectId]);
    return c.json({ projects: rows });
  });

  app.post('/', async c => {
    const { workspaceId, memberId } = c.get('actor');
    const value = await body(c, title);
    return transaction(db, async client => {
      const project = await createProject(client, workspaceId, memberId, value);
      const { canvas } = await createCanvas(client, workspaceId, project.id);
      return c.json({ project, canvas }, 201);
    });
  });

  app.get('/:project', async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const { rows } = await db.query(`SELECT ${projectFields} FROM tv_projects
      WHERE workspace_id = $1 AND project_id = $2`, [c.get('actor').workspaceId, projectId]);
    return rows.length ? c.json({ project: rows[0] }) : c.notFound();
  });

  app.on(['PUT', 'PATCH'], '/:project', async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const value = await body(c, title);
    const { rows } = await db.query(`UPDATE tv_projects SET title = $3
      WHERE workspace_id = $1 AND project_id = $2 RETURNING ${projectFields}`,
      [c.get('actor').workspaceId, projectId, value]);
    return rows.length ? c.json({ project: rows[0] }) : c.notFound();
  });

  app.delete('/:project', async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const key = [c.get('actor').workspaceId, projectId];
    return transaction(db, async client => {
      // Keep multipart IDs for GC instead of losing them to ON DELETE CASCADE.
      const project = await client.query(`SELECT 1 FROM tv_projects
        WHERE workspace_id = $1 AND project_id = $2 FOR UPDATE`, key);
      if (!project.rowCount) return c.notFound();
      await client.query(`UPDATE tv_upload_sessions SET project_id = NULL, expires_at = now()
        WHERE workspace_id = $1 AND project_id = $2`, key);
      await client.query('DELETE FROM tv_projects WHERE workspace_id = $1 AND project_id = $2', key);
      return c.body(null, 204);
    });
  });
  return app;
}
