import type { Pool } from 'pg';
import { z } from 'zod';
import { TV_PROJECT_ASPECT_RATIOS } from '../../../../../../packages/opentv-contracts/canvas-nodes.ts';
import { projectAssets } from '../assets/project-assets.ts';
import type { Amr } from '../../auth/amr.ts';
import type { Media } from '../../pilot/media.ts';
import type { Storage } from '../../storage/index.ts';
import { canvases, selectCanvasNodeTake, type StitchQueueLike } from './canvases.ts';
import { body, name, router, transaction } from './common.ts';
import { exportCloudProjectBundle, type CloudProjectExportOptions } from './export.ts';
import { mediaDiagnostics } from './media-diagnostics.ts';
import { createCanvas, createProject, projectFields, templates } from './templates.ts';
import { recoverCloudVideoOrder } from './video-orders.ts';

const internalProjectId = 'adapt-studio';
const aspectRatio = z.enum(TV_PROJECT_ASPECT_RATIOS);
const projectKind = z.enum(['short-drama', 'comic-drama', 'video', 'commercial', 'music-video', 'custom']);
const projectCreate = z.object({
  title: name.optional(),
  name: name.optional(),
  aspectRatio: aspectRatio.optional(),
  kind: projectKind.optional(),
}).refine(input => Boolean(input.title || input.name), {
  message: 'title or name is required',
}).transform(input => ({
  title: (input.title ?? input.name)!,
  aspectRatio: input.aspectRatio,
  kind: input.kind,
}));
const projectPatch = z.object({
  title: name.optional(),
  name: name.optional(),
  aspectRatio: aspectRatio.optional(),
  canvasId: name.optional(),
}).refine(input => Boolean(input.title || input.name || input.aspectRatio), {
  message: 'At least one of title, name, or aspectRatio is required',
});

export interface ProjectRouteOptions {
  storage?: Storage;
  env?: NodeJS.ProcessEnv;
  stitchQueue?: StitchQueueLike;
  amr?: Amr;
}

export function projects(
  db: Pool,
  fetchTemplates = fetch,
  cloudMedia?: Pick<Media, 'catalog'>,
  opts: ProjectRouteOptions = {},
) {
  const app = router();
  app.route('/', templates(db, fetchTemplates, cloudMedia));
  app.route('/', canvases(db, { env: opts.env, stitchQueue: opts.stitchQueue }));
  app.route('/', mediaDiagnostics(db, { storage: opts.storage }));
  app.route('/', projectAssets(db));

  app.get('/', async c => {
    const { rows } = await db.query(`SELECT ${projectFields} FROM tv_projects
      WHERE workspace_id = $1 AND project_id <> $2 ORDER BY created_at DESC, project_id`,
      [c.get('actor').workspaceId, internalProjectId]);
    return c.json({ projects: rows });
  });

  app.post('/', async c => {
    const { workspaceId, memberId } = c.get('actor');
    const value = await body(c, projectCreate);
    return transaction(db, async client => {
      const project = await createProject(client, workspaceId, memberId, value.title);
      const { canvas } = await createCanvas(client, workspaceId, project.id, undefined, undefined, {
        aspectRatio: value.aspectRatio,
        kind: value.kind,
      });
      return c.json({
        project: {
          ...project,
          ...(value.aspectRatio ? { aspectRatio: value.aspectRatio } : {}),
          ...(value.kind ? { kind: value.kind } : {}),
        },
        canvas,
      }, 201);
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
    const patch = await body(c, projectPatch);
    const nextTitle = patch.title ?? patch.name;
    const workspaceId = c.get('actor').workspaceId;
    return transaction(db, async client => {
      if (patch.aspectRatio && patch.canvasId) {
        const targetCanvas = await client.query(
          `SELECT 1 FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
          [workspaceId, projectId, patch.canvasId],
        );
        if (!targetCanvas.rowCount) return c.notFound();
      }
      const { rows } = nextTitle
        ? await client.query(`UPDATE tv_projects SET title = $3
            WHERE workspace_id = $1 AND project_id = $2 RETURNING ${projectFields}`,
            [workspaceId, projectId, nextTitle])
        : await client.query(`SELECT ${projectFields} FROM tv_projects
            WHERE workspace_id = $1 AND project_id = $2`,
            [workspaceId, projectId]);
      if (!rows.length) return c.notFound();
      if (patch.aspectRatio) {
        // The tv_canvas_revision BEFORE UPDATE trigger automatically bumps revision when graph changes.
        await client.query(
          `UPDATE tv_canvases
           SET graph = jsonb_set(COALESCE(graph, '{}'::jsonb), '{aspectRatio}', to_jsonb($3::text), true)
           WHERE workspace_id = $1 AND project_id = $2 AND ($4::text IS NULL OR canvas_id = $4)`,
          [workspaceId, projectId, patch.aspectRatio, patch.canvasId ?? null],
        );
      }
      return c.json({
        project: {
          ...rows[0],
          ...(patch.aspectRatio ? { aspectRatio: patch.aspectRatio } : {}),
        },
      });
    });
  });

  // Compatibility alias when callers omit the canvasId segment for node take switching.
  app.post('/:project/nodes/:node/takes/:index', async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const nodeId = c.req.param('node');
    const workspaceId = c.get('actor').workspaceId;
    const { rows } = await db.query<{ canvasId: string; graph: { nodes?: Array<{ id?: string }> } | null }>(
      `SELECT canvas_id AS "canvasId", graph FROM tv_canvases
       WHERE workspace_id = $1 AND project_id = $2
       ORDER BY canvas_id`,
      [workspaceId, projectId],
    );
    const match = rows.find(row =>
      Array.isArray(row.graph?.nodes) && row.graph.nodes.some(node => node?.id === nodeId),
    );
    if (!match) return c.notFound();
    return selectCanvasNodeTake(c, db, projectId, match.canvasId, nodeId, c.req.param('index'));
  });

  app.post('/:project/video-orders/:orderId/recover', c => {
    const projectId = c.req.param('project');
    const orderId = c.req.param('orderId');
    if (!projectId || !orderId || projectId === internalProjectId) return c.notFound();
    return recoverCloudVideoOrder(c, db, projectId, orderId, opts.amr);
  });

  app.on(['POST', 'GET'], '/:project/export', async c => {
    const projectId = c.req.param('project');
    if (projectId === internalProjectId) return c.notFound();
    const rawBody = c.req.method === 'POST'
      ? ((await c.req.json().catch(() => ({}))) as { mode?: unknown; includeSessions?: unknown })
      : {};
    const rawMode = rawBody.mode ?? c.req.query('mode');
    const rawIncludeSessions = rawBody.includeSessions ?? c.req.query('includeSessions');
    const exportOpts: CloudProjectExportOptions = {};
    if (rawMode === 'lightweight' || rawMode === 'full') exportOpts.mode = rawMode;
    if (typeof rawIncludeSessions === 'boolean') exportOpts.includeSessions = rawIncludeSessions;
    else if (rawIncludeSessions === '0' || rawIncludeSessions === 'false') exportOpts.includeSessions = false;
    else if (rawIncludeSessions === '1' || rawIncludeSessions === 'true') exportOpts.includeSessions = true;
    return exportCloudProjectBundle(c, db, projectId, exportOpts, opts.storage, opts.env);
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
      // Clean up child tables whose foreign keys do not specify ON DELETE CASCADE
      // (tv_video_orders -> tv_jobs -> tv_dag_runs -> tv_canvases, tv_quote_confirmations, tv_adapt_runs).
      await client.query(
        `DELETE FROM tv_video_orders
         WHERE workspace_id = $1 AND job_id IN (
           SELECT j.job_id FROM tv_jobs j
           JOIN tv_dag_runs r USING (workspace_id, run_id)
           WHERE r.workspace_id = $1 AND r.project_id = $2
         )`,
        key,
      );
      await client.query(
        `DELETE FROM tv_jobs
         WHERE workspace_id = $1 AND run_id IN (
           SELECT run_id FROM tv_dag_runs
           WHERE workspace_id = $1 AND project_id = $2
         )`,
        key,
      );
      await client.query(
        `DELETE FROM tv_dag_runs WHERE workspace_id = $1 AND project_id = $2`,
        key,
      );
      await client.query(
        `DELETE FROM tv_quote_confirmations WHERE workspace_id = $1 AND project_id = $2`,
        key,
      );
      await client.query(
        `DELETE FROM tv_adapt_runs WHERE workspace_id = $1 AND project_id = $2`,
        key,
      );
      await client.query('DELETE FROM tv_projects WHERE workspace_id = $1 AND project_id = $2', key);
      return c.body(null, 204);
    });
  });
  return app;
}
