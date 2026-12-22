import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TV_PROJECT_ASPECT_RATIOS } from '../../../../../../packages/opentv-contracts/canvas-nodes.ts';
import { BUILTIN_WORKFLOW_TEMPLATES } from '../../../../../../packages/opentv-shared/builtin-workflow-templates.ts';
import {
  WORKFLOW_TEMPLATE_CATEGORIES,
  type AspectRatio,
  type CanvasEdge,
  type CanvasNode,
  type WorkflowTemplate,
  type WorkflowTemplateCategory,
} from '../../../../../../packages/opentv-shared/types.ts';
import { body, router, transaction } from '../projects/common.ts';

export const MAX_CUSTOM_TEMPLATES_PER_WORKSPACE = 200;
export const MAX_CUSTOM_TEMPLATE_NODES = 500;
export const MAX_CUSTOM_TEMPLATE_EDGES = 2000;
export const MAX_CUSTOM_TEMPLATE_BYTES = 2 * 1024 * 1024;

const TEMPLATE_ID_RE = /^[\w-]{1,128}$/;
const BUILTIN_TEMPLATE_IDS = new Set(BUILTIN_WORKFLOW_TEMPLATES.map((t) => t.id));

const templateIdSchema = z.string().trim().regex(TEMPLATE_ID_RE);
const aspectRatioSchema = z.enum(TV_PROJECT_ASPECT_RATIOS);
const categorySchema = z.enum(WORKFLOW_TEMPLATE_CATEGORIES);

const canvasNodeSchema = z.looseObject({
  id: z.string().trim().min(1).max(128),
  type: z.string().trim().min(1).max(64),
  position: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});

const canvasEdgeSchema = z.looseObject({
  id: z.string().trim().min(1).max(128).optional(),
  source: z.string().trim().min(1).max(128),
  target: z.string().trim().min(1).max(128),
});

const createTemplateSchema = z.object({
  id: templateIdSchema.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine((v) => !v.includes('\0')),
  description: z
    .string()
    .trim()
    .max(1000)
    .refine((v) => !v.includes('\0'))
    .optional(),
  category: categorySchema.optional(),
  aspectRatio: aspectRatioSchema.optional(),
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(48)
        .refine((v) => !v.includes('\0')),
    )
    .max(20)
    .optional(),
  nodes: z.array(canvasNodeSchema).max(MAX_CUSTOM_TEMPLATE_NODES).default([]),
  edges: z.array(canvasEdgeSchema).max(MAX_CUSTOM_TEMPLATE_EDGES).default([]),
});

interface CustomTemplateRow {
  template_id: string;
  name: string;
  description: string;
  category: string;
  aspect_ratio: string;
  tags: unknown;
  nodes: unknown;
  edges: unknown;
  created_by: string;
  created_at: Date | string;
}

function stripEphemeralAssetUrls(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  return list.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const rec = { ...(item as Record<string, unknown>) };
    // Never persist short-lived signed S3 URLs or local filesystem paths inside saved templates.
    delete rec.url;
    delete rec.filePath;
    delete rec.localPath;
    return rec;
  });
}

/**
 * Normalizes canvas nodes before storing them as a reusable workspace workflow template,
 * matching desktop `TemplateStore.saveTemplate` semantics while stripping ephemeral URLs.
 */
export function sanitizeCustomTemplateNodes(nodes: readonly CanvasNode[]): CanvasNode[] {
  return nodes.map((node) => {
    const cloned = structuredClone(node);
    const data = { ...(cloned.data ?? {}) } as Record<string, unknown>;
    data.status = 'idle';
    data.stale = false;
    delete data.staleReason;
    delete data.staleSince;
    delete data.lastJobId;
    delete data.errorMessage;
    delete data.uploadState;
    if (Array.isArray(data.inputAssets)) {
      data.inputAssets = stripEphemeralAssetUrls(data.inputAssets);
    }
    if (Array.isArray(data.outputAssets)) {
      data.outputAssets = stripEphemeralAssetUrls(data.outputAssets);
    }
    if (Array.isArray(data.takeHistory)) {
      data.takeHistory = data.takeHistory.map((take) => {
        if (!take || typeof take !== 'object') return take;
        const t = { ...(take as Record<string, unknown>) };
        if (Array.isArray(t.outputAssets)) {
          t.outputAssets = stripEphemeralAssetUrls(t.outputAssets);
        }
        return t;
      });
    }
    return {
      ...cloned,
      position: cloned.position ?? { x: 0, y: 0 },
      data: data as unknown as CanvasNode['data'],
    };
  });
}

/**
 * Clones a saved custom workflow template graph with fresh node/edge IDs so instantiating
 * the same template multiple times produces independent canvases with valid cloud node IDs.
 */
export function cloneCustomTemplateGraph(template: Pick<WorkflowTemplate, 'nodes' | 'edges'>): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
} {
  const idMap = new Map<string, string>();
  const nodes: CanvasNode[] = (template.nodes ?? []).map((node) => {
    const nextId = `node-${randomUUID().slice(0, 8)}`;
    idMap.set(node.id, nextId);
    const cloned = structuredClone(node);
    const data = { ...(cloned.data ?? {}) } as Record<string, unknown>;
    data.status = 'idle';
    delete data.lastJobId;
    delete data.errorMessage;
    delete data.uploadState;
    return {
      ...cloned,
      id: nextId,
      position: cloned.position ?? { x: 0, y: 0 },
      data: data as unknown as CanvasNode['data'],
    };
  });

  const edges: CanvasEdge[] = (template.edges ?? [])
    .filter((edge) => idMap.has(edge.source) && idMap.has(edge.target))
    .map((edge) => ({
      ...structuredClone(edge),
      id: `edge-${randomUUID().slice(0, 8)}`,
      source: idMap.get(edge.source)!,
      target: idMap.get(edge.target)!,
      animated: false,
    }));

  return { nodes, edges };
}

function rowToWorkflowTemplate(row: CustomTemplateRow): WorkflowTemplate {
  const nodes = Array.isArray(row.nodes) ? (row.nodes as CanvasNode[]) : [];
  const edges = Array.isArray(row.edges) ? (row.edges as CanvasEdge[]) : [];
  const tags = Array.isArray(row.tags)
    ? row.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
    : [];
  const category: WorkflowTemplateCategory = (WORKFLOW_TEMPLATE_CATEGORIES as readonly string[]).includes(row.category)
    ? (row.category as WorkflowTemplateCategory)
    : 'custom';
  const aspectRatio: AspectRatio = (TV_PROJECT_ASPECT_RATIOS as readonly string[]).includes(row.aspect_ratio)
    ? (row.aspect_ratio as AspectRatio)
    : '9:16';
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : typeof row.created_at === 'string'
        ? row.created_at
        : new Date().toISOString();

  return {
    id: row.template_id,
    name: row.name,
    description: row.description,
    category,
    aspectRatio,
    tags: tags.length > 0 ? tags : ['自定义'],
    builtin: false,
    source: 'custom',
    nodeCount: nodes.length,
    canvasCount: 1,
    nodes,
    edges,
    createdAt,
  };
}

export async function listWorkspaceCustomTemplates(
  db: Pool,
  workspaceId: string,
): Promise<WorkflowTemplate[]> {
  if (typeof db?.query !== 'function') return [];
  const { rows } = await db.query<CustomTemplateRow>(
    `SELECT template_id, name, description, category, aspect_ratio, tags, nodes, edges, created_by, created_at
     FROM tv_custom_templates
     WHERE workspace_id = $1
     ORDER BY created_at DESC, template_id ASC`,
    [workspaceId],
  );
  return rows.map(rowToWorkflowTemplate);
}

export async function getWorkspaceCustomTemplate(
  db: Pool,
  workspaceId: string,
  templateId: string,
): Promise<WorkflowTemplate | undefined> {
  if (typeof db?.query !== 'function' || !TEMPLATE_ID_RE.test(templateId)) return undefined;
  const { rows } = await db.query<CustomTemplateRow>(
    `SELECT template_id, name, description, category, aspect_ratio, tags, nodes, edges, created_by, created_at
     FROM tv_custom_templates
     WHERE workspace_id = $1 AND template_id = $2
     LIMIT 1`,
    [workspaceId, templateId],
  );
  return rows[0] ? rowToWorkflowTemplate(rows[0]) : undefined;
}

export function customTemplates(db: Pool) {
  const app = router();

  app.get('/', async (c) => {
    const actor = c.get('actor');
    const templates = await listWorkspaceCustomTemplates(db, actor.workspaceId);
    return c.json({ templates });
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    if (!actor.writable) {
      return c.json({ error: 'read_only', message: 'Workspace membership is read-only' }, 403);
    }
    const contentLength = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_CUSTOM_TEMPLATE_BYTES) {
      return c.json({ error: 'template_too_large', message: 'Template payload exceeds 2 MiB limit' }, 413);
    }

    const input = await body(c, createTemplateSchema);
    const templateId = input.id || `tpl-${randomUUID().slice(0, 8)}`;
    if (BUILTIN_TEMPLATE_IDS.has(templateId)) {
      return c.json(
        { error: 'cannot_overwrite_builtin_template', message: 'Cannot overwrite built-in workflow template' },
        403,
      );
    }

    const sanitizedNodes = sanitizeCustomTemplateNodes(input.nodes as unknown as CanvasNode[]);
    const validNodeIds = new Set(sanitizedNodes.map((n) => n.id));
    const sanitizedEdges: CanvasEdge[] = (input.edges as unknown as CanvasEdge[])
      .filter((edge) => validNodeIds.has(edge.source) && validNodeIds.has(edge.target))
      .map((edge, idx) => ({
        ...structuredClone(edge),
        id: edge.id?.trim() || `edge-${idx + 1}`,
        animated: false,
      }));

    const aspectRatio = input.aspectRatio ?? '9:16';
    const rawTags = input.tags?.length ? input.tags : ['自定义'];
    const dedupedTags = [...new Set(rawTags.filter((tag) => tag && tag !== aspectRatio))];
    const tags = dedupedTags.length > 0 ? dedupedTags : ['自定义'];
    const description =
      input.description?.trim() || `自定义工作流模板（包含 ${sanitizedNodes.length} 个节点）`;
    const category = input.category ?? 'custom';

    const serializedBytes = Buffer.byteLength(
      JSON.stringify({ nodes: sanitizedNodes, edges: sanitizedEdges, tags }),
      'utf8',
    );
    if (serializedBytes > MAX_CUSTOM_TEMPLATE_BYTES) {
      return c.json({ error: 'template_too_large', message: 'Template payload exceeds 2 MiB limit' }, 413);
    }

    const saved = await transaction(db, async (client) => {
      const existing = await client.query<{ cnt: string; exists: boolean }>(
        `SELECT count(*)::text AS cnt,
                bool_or(template_id = $2) AS exists
         FROM tv_custom_templates
         WHERE workspace_id = $1`,
        [actor.workspaceId, templateId],
      );
      const count = Number(existing.rows[0]?.cnt ?? 0);
      const isUpdate = Boolean(existing.rows[0]?.exists);
      if (!isUpdate && count >= MAX_CUSTOM_TEMPLATES_PER_WORKSPACE) {
        return { limitExceeded: true as const };
      }
      const { rows } = await client.query<CustomTemplateRow>(
        `INSERT INTO tv_custom_templates (
           workspace_id, template_id, name, description, category, aspect_ratio,
           tags, nodes, edges, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
         ON CONFLICT (workspace_id, template_id) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           category = EXCLUDED.category,
           aspect_ratio = EXCLUDED.aspect_ratio,
           tags = EXCLUDED.tags,
           nodes = EXCLUDED.nodes,
           edges = EXCLUDED.edges,
           updated_at = now()
         RETURNING template_id, name, description, category, aspect_ratio, tags, nodes, edges, created_by, created_at`,
        [
          actor.workspaceId,
          templateId,
          input.name,
          description,
          category,
          aspectRatio,
          JSON.stringify(tags),
          JSON.stringify(sanitizedNodes),
          JSON.stringify(sanitizedEdges),
          actor.memberId,
        ],
      );
      return { template: rowToWorkflowTemplate(rows[0]) };
    });

    if ('limitExceeded' in saved) {
      return c.json(
        {
          error: 'template_limit_reached',
          message: `Workspace custom template limit (${MAX_CUSTOM_TEMPLATES_PER_WORKSPACE}) reached`,
        },
        409,
      );
    }
    return c.json({ template: saved.template }, 201);
  });

  app.delete('/:id', async (c) => {
    const actor = c.get('actor');
    if (!actor.writable) {
      return c.json({ error: 'read_only', message: 'Workspace membership is read-only' }, 403);
    }
    const rawId = c.req.param('id')?.trim() ?? '';
    if (!TEMPLATE_ID_RE.test(rawId)) {
      return c.json({ error: 'invalid_request', message: 'Invalid template ID' }, 400);
    }
    if (BUILTIN_TEMPLATE_IDS.has(rawId)) {
      return c.json(
        { error: 'cannot_delete_builtin_template', message: 'Cannot delete built-in workflow template' },
        403,
      );
    }
    const result = await db.query(
      `DELETE FROM tv_custom_templates
       WHERE workspace_id = $1 AND template_id = $2
       RETURNING template_id`,
      [actor.workspaceId, rawId],
    );
    if (!result.rowCount) {
      return c.json({ error: 'template_not_found', message: 'Custom template not found' }, 404);
    }
    return c.json({ ok: true });
  });

  return app;
}
