import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import type { Context } from 'hono';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { CloudEnv } from '../../auth/session.ts';
import { readCanvas } from '../../db/index.ts';
import type { Media } from '../../pilot/media.ts';
import { redis } from '../../runtime.ts';
import type { MediaJob } from '../../workers/media/jobs.ts';
import { transport, type Transport } from '../../workers/gen/queue.ts';
import { normalizeGeneratedAssetId, signed, stores } from '../assets/media.ts';
import { bindNodeAssetInputSchema, bindVerifiedWorkspaceAssetToNode } from './bind-asset.ts';
import { applyNodeMutationWithDownstreamStale, publishCanvasUpdated } from './canvas-mutations.ts';
import { body, checkTvProjectAccess, router, transaction, tvProjectReadableSql } from './common.ts';
import { handleCloudRunReview } from './run-review.ts';

const positions = z.record(z.string().min(1), z.strictObject({ x: z.number(), y: z.number() }));
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(s => s.length < 19 || s <= '9223372036854775807');
const graph = z.record(z.string(), z.unknown());
export const canvasFields = 'canvas_id AS id, graph, node_positions AS "nodePositions", revision::text';

export interface StitchQueueLike {
  add(name: string, data: MediaJob, opts?: Record<string, unknown>): Promise<unknown>;
  close?(): Promise<unknown>;
}

export interface CanvasRouteOptions {
  env?: NodeJS.ProcessEnv;
  stitchQueue?: StitchQueueLike;
  bus?: Transport;
  cloudMedia?: Pick<Media, 'catalog'>;
}

type CanvasNodeLike = {
  id: string;
  type?: string;
  position?: { x?: number; y?: number };
  data?: Record<string, unknown>;
  [k: string]: unknown;
};

type CanvasEdgeLike = {
  source?: string;
  target?: string;
  [k: string]: unknown;
};

const selectTakeBody = z.object({
  expectedRevision: z.string().min(1).max(64).optional(),
  selectionSeq: z.number().int().nonnegative().optional(),
});

const subtitleCueSchema = z.object({
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().positive(),
  text: z.string().trim().min(1).max(2000),
});

const stitchBodySchema = z.object({
  nodeId: z.string().min(1).max(128).optional(),
  clipPaths: z.array(z.string().min(1).max(512)).max(64).optional(),
  audioPaths: z.array(z.string().min(1).max(512)).max(16).optional(),
  subtitles: z.array(subtitleCueSchema).max(5000).optional(),
  subtitlesSrt: z.string().max(256_000).optional(),
  burnSubtitles: z.boolean().optional(),
  outputName: z.string().max(128).optional(),
  downloadName: z.string().max(128).optional(),
  timeline: z.object({
    clips: z.array(z.object({
      track: z.string(),
      assetPath: z.string().min(1).max(512),
      startSec: z.number().finite().optional(),
      muted: z.boolean().optional(),
    })).max(128).optional(),
    subtitles: z.array(subtitleCueSchema).max(5000).optional(),
    burnSubtitles: z.boolean().optional(),
  }).optional(),
});

function parseSrtTimestamp(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function parseSrtToCues(srt: string): Array<{ startSec: number; endSec: number; text: string }> {
  const cues: Array<{ startSec: number; endSec: number; text: string }> = [];
  const blocks = srt.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const tsIdx = lines.findIndex(l => l.includes('-->'));
    if (tsIdx < 0) continue;
    const [rawStart, rawEnd] = lines[tsIdx].split('-->').map(s => s.trim().split(/\s+/)[0] ?? '');
    const startSec = parseSrtTimestamp(rawStart);
    const endSec = parseSrtTimestamp(rawEnd);
    const text = lines.slice(tsIdx + 1).join('\n').trim();
    if (startSec !== null && endSec !== null && endSec > startSec && text) {
      cues.push({ startSec, endSec, text });
    }
  }
  return cues;
}

function extractAssetIdFromRef(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  const leaf = withoutQuery.split('/').pop() ?? withoutQuery;
  const normalized = normalizeGeneratedAssetId(leaf);
  return normalized || null;
}

function resolveNodeAssetIds(node: CanvasNodeLike): string[] {
  const data = node.data && typeof node.data === 'object' ? node.data : {};
  const list = Array.isArray(data.outputAssets) && data.outputAssets.length > 0
    ? data.outputAssets
    : Array.isArray(data.inputAssets)
      ? data.inputAssets
      : [];
  const ids: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const candidate =
      (typeof rec.relativePath === 'string' && rec.relativePath)
      || (typeof rec.id === 'string' && rec.id)
      || '';
    const extracted = extractAssetIdFromRef(candidate);
    if (extracted) ids.push(extracted);
  }
  return ids;
}

export async function selectCanvasNodeTake(
  c: Context<CloudEnv>,
  db: Pool,
  projectId: string,
  canvasId: string,
  nodeId: string,
  rawIndex: string,
) {
  const index = Number.parseInt(rawIndex, 10);
  if (!/^\d+$/.test(rawIndex) || !Number.isSafeInteger(index) || index < 0) {
    return c.json({ error: 'Invalid take index' }, 400);
  }
  const actor = c.get('actor');
  if (!actor.writable) return c.json({ error: 'read_only' }, 403);
  const input = await body(c, selectTakeBody).catch(() => ({} as z.infer<typeof selectTakeBody>));
  const workspaceId = actor.workspaceId;

  return transaction(db, async client => {
    const access = await checkTvProjectAccess(client, actor, projectId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const { rows } = await client.query<{
      id: string;
      graph: Record<string, unknown> | null;
      nodePositions: Record<string, { x: number; y: number }> | null;
      revision: string;
    }>(
      `SELECT ${canvasFields}
       FROM tv_canvases
       WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3
       FOR UPDATE`,
      [workspaceId, projectId, canvasId],
    );
    if (!rows.length) return c.notFound();
    const current = rows[0];
    if (input.expectedRevision && input.expectedRevision !== current.revision) {
      return c.json({ error: 'canvas_revision_conflict', currentRevision: current.revision }, 409);
    }

    const baseGraph = current.graph && typeof current.graph === 'object' ? current.graph : {};
    const nodes = Array.isArray(baseGraph.nodes) ? (baseGraph.nodes as CanvasNodeLike[]) : [];
    const edges = Array.isArray(baseGraph.edges) ? (baseGraph.edges as CanvasEdgeLike[]) : [];
    const targetIdx = nodes.findIndex(n => n && typeof n === 'object' && n.id === nodeId);
    if (targetIdx < 0) {
      return c.json({ error: `Node not found: ${nodeId}` }, 404);
    }

    const existing = nodes[targetIdx];
    const existingData = existing.data && typeof existing.data === 'object' ? existing.data : {};
    const lastSeq = typeof existingData.takeSelectionSeq === 'number' ? existingData.takeSelectionSeq : 0;
    if (input.selectionSeq !== undefined && input.selectionSeq < lastSeq) {
      return c.json({ node: existing, canvas: current, ignored: true });
    }

    const takes = Array.isArray(existingData.takeHistory)
      ? (existingData.takeHistory as Array<Record<string, unknown>>)
      : [];
    const chosen = takes[index];
    if (!chosen || typeof chosen !== 'object') {
      return c.json({ error: `Invalid take index: ${index}` }, 400);
    }

    const dataPatch: Record<string, unknown> = {
      activeTakeIndex: index,
      ...(input.selectionSeq !== undefined ? { takeSelectionSeq: input.selectionSeq } : {}),
      ...(Array.isArray(chosen.outputAssets) ? { outputAssets: chosen.outputAssets } : {}),
      ...(chosen.textContent !== undefined ? { outputText: chosen.textContent } : {}),
      ...(chosen.costUsd !== undefined ? { lastCostUsd: chosen.costUsd } : {}),
      ...(chosen.durationMs !== undefined ? { lastDurationMs: chosen.durationMs } : {}),
    };
    if (existing.type !== 'image' && existing.type !== 'video') {
      if (typeof chosen.modelId === 'string' && chosen.modelId) {
        dataPatch.model = chosen.modelId;
        if (typeof chosen.providerId === 'string') dataPatch.providerId = chosen.providerId;
      }
      if (chosen.aspectRatio !== undefined) dataPatch.aspectRatio = chosen.aspectRatio;
      if (chosen.resolution !== undefined) dataPatch.resolution = chosen.resolution;
      if (chosen.durationSec !== undefined) dataPatch.durationSec = chosen.durationSec;
    }

    const nextNode: CanvasNodeLike = {
      ...existing,
      data: {
        ...existingData,
        ...dataPatch,
      },
    };
    const label = (typeof existingData.label === 'string' && existingData.label.trim()) || existing.type || nodeId;
    const staleReason = `上游节点「${label}」已切换至版本 v${index + 1}`;
    const nextNodes = applyNodeMutationWithDownstreamStale(nodes, edges, targetIdx, nextNode, staleReason);

    const nextGraph = { ...baseGraph, nodes: nextNodes };
    const updated = await client.query(
      `UPDATE tv_canvases SET graph = $4::jsonb
       WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3
       RETURNING ${canvasFields}`,
      [workspaceId, projectId, canvasId, nextGraph],
    );
    return c.json({ node: nextNode, canvas: updated.rows[0] ?? current });
  });
}

export function canvases(db: Pool, opts: CanvasRouteOptions = {}) {
  const app = router();
  const list = '/:project/canvases';
  const item = '/:project/canvases/:canvas';
  let sharedBus: Transport | undefined = opts.bus;
  const getBus = (): Transport | null => {
    if (sharedBus) return sharedBus;
    const env = opts.env ?? process.env;
    if (!env.REDIS_URL) return null;
    try {
      sharedBus = transport(env);
      return sharedBus;
    } catch {
      return null;
    }
  };
  let sharedStitchQueue: StitchQueueLike | undefined = opts.stitchQueue;
  const getStitchQueue = (): StitchQueueLike | null => {
    if (sharedStitchQueue) return sharedStitchQueue;
    const env = opts.env ?? process.env;
    if (!env.REDIS_URL) return null;
    try {
      const q = new Queue<MediaJob>('tv-worker-media', { connection: redis(env) });
      process.once('SIGTERM', () => {
        void q.close();
      });
      sharedStitchQueue = q;
      return q;
    } catch {
      return null;
    }
  };

  const checkProjectAccess = (
    workspaceId: string,
    projectId: string,
    workspaceType: 'personal' | 'team' | undefined,
    memberId: string,
  ) => checkTvProjectAccess(db, { workspaceId, workspaceType, memberId }, projectId);

  app.get(list, async c => {
    const actor = c.get('actor');
    const { rows } = await db.query(
      `SELECT c.canvas_id AS id, c.graph, c.node_positions AS "nodePositions",
      c.revision::text FROM tv_projects p LEFT JOIN tv_canvases c USING (workspace_id, project_id)
      WHERE p.workspace_id = $1 AND p.project_id = $2
        AND ${tvProjectReadableSql('p.', '$3', '$4')}
      ORDER BY c.canvas_id`,
      [actor.workspaceId, c.req.param('project'), actor.workspaceType ?? 'personal', actor.memberId],
    );
    return rows.length ? c.json({ canvases: rows.filter(row => row.id !== null) }) : c.notFound();
  });

  app.post(list, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const input = await body(
      c,
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        graph: graph.optional(),
        nodePositions: positions.optional(),
      }),
    );
    const workspaceId = actor.workspaceId;
    const rawGraph = input.graph ?? {};
    const providedName =
      typeof rawGraph.name === 'string' && rawGraph.name.trim()
        ? rawGraph.name.trim()
        : input.name;
    let resolvedName = providedName;
    if (!resolvedName) {
      const existing = await db.query<{ graph: { name?: unknown } | null }>(
        `SELECT graph FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2`,
        [workspaceId, projectId],
      );
      const usedNames = new Set(
        existing.rows
          .map(row => (typeof row.graph?.name === 'string' ? row.graph.name.trim().toLowerCase() : ''))
          .filter(Boolean),
      );
      let index = Math.max(1, existing.rows.length + 1);
      while (usedNames.has(`canvas ${index}`)) {
        index += 1;
      }
      resolvedName = `Canvas ${index}`;
    }
    const nextGraph = { ...rawGraph, name: resolvedName };
    const { rows } = await db.query(`INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
      SELECT workspace_id, project_id, $3, $4, $5 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2
      RETURNING ${canvasFields}`, [workspaceId, projectId, randomUUID(),
      nextGraph, input.nodePositions ?? {}]);
    return rows.length ? c.json(rows[0], 201) : c.notFound();
  });

  app.get(item, async c => {
    const actor = c.get('actor');
    const projectId = c.req.param('project');
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    const canvas = await readCanvas(db, actor.workspaceId, projectId, c.req.param('canvas'));
    return canvas ? c.json({ id: c.req.param('canvas'), ...canvas }) : c.notFound();
  });

  app.post(`${item}/run-review`, async c => {
    const actor = c.get('actor');
    const projectId = c.req.param('project');
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    return handleCloudRunReview(c, db, projectId, c.req.param('canvas'), opts.cloudMedia);
  });

  app.post(`${item}/duplicate`, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    if (!projectId) return c.notFound();
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const { rows } = await db.query(
      `INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
      SELECT workspace_id, project_id, $4, graph, node_positions FROM tv_canvases
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 RETURNING ${canvasFields}`,
      [actor.workspaceId, projectId, c.req.param('canvas'), randomUUID()],
    );
    return rows.length ? c.json(rows[0], 201) : c.notFound();
  });

  app.put(item, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const input = await body(c, z.object({ revision, graph }));
    const key = [actor.workspaceId, projectId, c.req.param('canvas')];
    // The trigger increments only for a changed graph. Never overwrite a concurrent drag.
    const { rows } = await db.query(
      `UPDATE tv_canvases SET graph = $5::jsonb
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 AND revision = $4::bigint
      RETURNING ${canvasFields}`,
      [...key, input.revision, input.graph],
    );
    if (rows.length) return c.json(rows[0]);
    const current = await db.query(
      `SELECT revision::text FROM tv_canvases
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
      key,
    );
    return current.rows.length
      ? c.json({ error: 'canvas_revision_conflict', currentRevision: current.rows[0].revision }, 409)
      : c.notFound();
  });

  app.patch(`${item}/positions`, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    if (!projectId) return c.notFound();
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const input = await body(c, z.strictObject({ positions }));
    const { rows } = await db.query(
      `UPDATE tv_canvases SET node_positions = node_positions || $4::jsonb
      WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3 RETURNING revision::text`,
      [actor.workspaceId, projectId, c.req.param('canvas'), input.positions],
    );
    return rows.length ? c.json(rows[0]) : c.notFound();
  });

  app.post(item + '/nodes/:node/takes/:index', c => {
    const projectId = c.req.param('project');
    const canvasId = c.req.param('canvas');
    const nodeId = c.req.param('node');
    const rawIndex = c.req.param('index');
    if (!projectId || !canvasId || !nodeId || !rawIndex) return c.notFound();
    return selectCanvasNodeTake(c, db, projectId, canvasId, nodeId, rawIndex);
  });

  app.post(`${item}/stitch`, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    const canvasId = c.req.param('canvas');
    if (!projectId || !canvasId) return c.notFound();
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const input = await body(c, stitchBodySchema).catch(() => ({} as z.infer<typeof stitchBodySchema>));
    const canvas = await readCanvas(db, actor.workspaceId, projectId, canvasId);
    if (!canvas) return c.notFound();

    const baseGraph = canvas.graph && typeof canvas.graph === 'object' ? (canvas.graph as Record<string, unknown>) : {};
    const nodes = Array.isArray(baseGraph.nodes) ? (baseGraph.nodes as CanvasNodeLike[]) : [];
    const edges = Array.isArray(baseGraph.edges) ? (baseGraph.edges as CanvasEdgeLike[]) : [];
    const nodePositions = (canvas.nodePositions && typeof canvas.nodePositions === 'object'
      ? canvas.nodePositions
      : {}) as Record<string, { x?: number; y?: number }>;

    const clips: string[] = [];
    const audio: string[] = [];

    if (input.timeline?.clips?.length) {
      const sorted = [...input.timeline.clips].sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
      for (const cl of sorted) {
        if (cl.muted) continue;
        const assetId = extractAssetIdFromRef(cl.assetPath);
        if (!assetId) continue;
        if (cl.track === 'video') clips.push(assetId);
        else if (
          cl.track === 'audio'
          || cl.track.startsWith('audio-')
          || cl.track === 'voiceover'
          || cl.track === 'bgm'
          || cl.track === 'music'
          || cl.track === 'sfx'
        ) {
          audio.push(assetId);
        }
      }
    } else if (input.clipPaths?.length) {
      for (const p of input.clipPaths) {
        const assetId = extractAssetIdFromRef(p);
        if (assetId) clips.push(assetId);
      }
      for (const p of input.audioPaths ?? []) {
        const assetId = extractAssetIdFromRef(p);
        if (assetId) audio.push(assetId);
      }
    } else {
      const byId = new Map(nodes.map(n => [n.id, n]));
      const posSort = (a: CanvasNodeLike, b: CanvasNodeLike) => {
        const pa = nodePositions[a.id] ?? a.position ?? {};
        const pb = nodePositions[b.id] ?? b.position ?? {};
        return (pa.x ?? 0) - (pb.x ?? 0) || (pa.y ?? 0) - (pb.y ?? 0) || a.id.localeCompare(b.id);
      };
      const upstreamNodes = input.nodeId
        ? edges
            .filter(e => e.target === input.nodeId && typeof e.source === 'string')
            .map(e => byId.get(e.source!))
            .filter((n): n is CanvasNodeLike => Boolean(n))
        : nodes;
      const ordered = [...upstreamNodes].sort(posSort);
      for (const node of ordered) {
        const ids = resolveNodeAssetIds(node);
        if (!ids.length) continue;
        if (node.type === 'video' || node.type === 'editor' || node.type === 'image') clips.push(ids[0]);
        else if (node.type === 'audio') audio.push(ids[0]);
      }
    }

    const dedupedClips = clips.slice(0, 64);
    const dedupedAudio = [...new Set(audio)].slice(0, 16);
    if (!dedupedClips.length) {
      return c.json({ error: 'No generated video clips available to stitch.' }, 400);
    }

    const lookupIds = [...new Set([...dedupedClips, ...dedupedAudio])];
    const assetRows = await db.query<{ asset_id: string }>(
      `SELECT asset_id FROM tv_project_assets
       WHERE workspace_id = $1 AND project_id = $2 AND asset_id = ANY($3::text[])`,
      [actor.workspaceId, projectId, lookupIds],
    );
    const existingSet = new Set(assetRows.rows.map(r => r.asset_id));
    const missingClips = dedupedClips.filter(id => !existingSet.has(id));
    if (missingClips.length) {
      return c.json({ error: 'Some referenced video assets are not stored in this cloud project.', missingAssets: missingClips }, 404);
    }
    const validAudio = dedupedAudio.filter(id => existingSet.has(id));

    const editorNode = input.nodeId ? nodes.find(n => n.id === input.nodeId) : undefined;
    const editorData = (editorNode?.data ?? {}) as Record<string, unknown>;
    const editorTimelineData =
      editorData.editorTimeline && typeof editorData.editorTimeline === 'object'
        ? (editorData.editorTimeline as Record<string, unknown>)
        : undefined;
    const burn =
      input.burnSubtitles !== false
      && input.timeline?.burnSubtitles !== false
      && editorTimelineData?.burnSubtitles !== false
      && editorData.burnSubtitles !== false;
    const normalizeRawCues = (raw: unknown): Array<{ startSec: number; endSec: number; text: string }> => {
      if (!Array.isArray(raw)) return [];
      const out: Array<{ startSec: number; endSec: number; text: string }> = [];
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const text = typeof rec.text === 'string' ? rec.text.trim() : '';
        if (!text) continue;
        const hasSec = typeof rec.startSec === 'number' || typeof rec.endSec === 'number';
        const startSec = hasSec ? Number(rec.startSec) : Number(rec.start ?? rec.startMs) / 1000;
        const endSec = hasSec ? Number(rec.endSec) : Number(rec.end ?? rec.endMs) / 1000;
        if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) {
          out.push({ startSec: Math.max(0, startSec), endSec, text });
        }
      }
      return out;
    };
    const fallbackNodeSubtitles =
      normalizeRawCues(editorTimelineData?.subtitles).length > 0
        ? normalizeRawCues(editorTimelineData?.subtitles)
        : normalizeRawCues(editorData.subtitles).length > 0
          ? normalizeRawCues(editorData.subtitles)
          : normalizeRawCues(editorData.cues).length > 0
            ? normalizeRawCues(editorData.cues)
            : typeof editorData.subtitlesSrt === 'string' && editorData.subtitlesSrt.trim()
              ? parseSrtToCues(editorData.subtitlesSrt)
              : [];
    const explicitSubtitles =
      input.subtitles
      ?? input.timeline?.subtitles
      ?? (input.subtitlesSrt ? parseSrtToCues(input.subtitlesSrt) : undefined);
    const rawSubtitles = burn ? (explicitSubtitles ?? fallbackNodeSubtitles) : [];
    // MediaJob subtitle cues use integer milliseconds ({ start, end, text }).
    const subtitles = rawSubtitles
      .map(cue => ({
        start: Math.max(0, Math.round(cue.startSec * 1000)),
        end: Math.round(cue.endSec * 1000),
        text: cue.text.trim(),
      }))
      .filter(cue => cue.end > cue.start && cue.text.length > 0);

    const queue = getStitchQueue();
    if (!queue) {
      return c.json({ error: 'Cloud media stitch worker is not configured.' }, 503);
    }

    const runId = randomUUID();
    const jobId = randomUUID();
    const targetNodeId = input.nodeId || '__stitch__';
    await transaction(db, async tx => {
      await tx.query(
        `INSERT INTO tv_dag_runs(workspace_id, project_id, canvas_id, run_id, revision)
         VALUES ($1, $2, $3, $4, $5)`,
        [actor.workspaceId, projectId, canvasId, runId, canvas.revision],
      );
      await tx.query(
        `INSERT INTO tv_jobs(workspace_id, job_id, run_id, node_id, amr_workspace_member_id, amr_workspace_role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [actor.workspaceId, jobId, runId, targetNodeId, actor.memberId, actor.role],
      );
    });

    const payload: MediaJob = {
      kind: 'stitch',
      workspaceId: actor.workspaceId,
      projectId,
      jobId,
      clips: dedupedClips,
      audio: validAudio,
      subtitles,
      adaptFilm: true,
    };
    try {
      await queue.add('stitch', payload, {
        jobId,
        removeOnComplete: { age: 86400 },
        removeOnFail: 100,
      });
    } catch (error) {
      await db.query(
        `UPDATE tv_jobs SET status = 'failed', error_code='MEDIA_STITCH_ENQUEUE_FAILED', error_message='Could not queue media stitching.' WHERE workspace_id = $1 AND job_id = $2 AND status = 'queued'`,
        [actor.workspaceId, jobId],
      );
      throw error;
    }

    return c.json(
      {
        jobId,
        status: 'queued',
        nodeId: input.nodeId,
        downloadName: input.downloadName || input.outputName,
      },
      202,
    );
  });

  app.get(`${item}/stitch/:job`, async c => {
    const actor = c.get('actor');
    const projectId = c.req.param('project');
    const canvasId = c.req.param('canvas');
    const jobId = c.req.param('job');
    if (!projectId || !canvasId || !jobId) return c.notFound();
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();

    const { rows } = await db.query<{ status: string; nodeId: string }>(
      `SELECT j.status, j.node_id AS "nodeId"
       FROM tv_jobs j
       JOIN tv_dag_runs r USING (workspace_id, run_id)
       WHERE j.workspace_id = $1 AND r.project_id = $2 AND r.canvas_id = $3 AND j.job_id = $4`,
      [actor.workspaceId, projectId, canvasId, jobId],
    );
    if (!rows.length) return c.notFound();
    const row = rows[0];

    if (row.status === 'succeeded') {
      const assetRes = await db.query<{ blob_sha256: string | null; remote_cdn_url: string | null; size_bytes: string | null }>(
        `SELECT a.blob_sha256, a.remote_cdn_url, b.size_bytes::text
         FROM tv_project_assets a
         LEFT JOIN tv_workspace_blobs b ON b.workspace_id = a.workspace_id AND b.sha256 = a.blob_sha256
         WHERE a.workspace_id = $1 AND a.project_id = $2 AND a.asset_id = $3`,
        [actor.workspaceId, projectId, jobId],
      );
      const stored = assetRes.rows[0];
      const store = stores.get(db);
      const signedEntry = stored && store
        ? await signed(store, actor.workspaceId, {
            blob_sha256: stored.blob_sha256,
            remote_cdn_url: stored.remote_cdn_url,
            size_bytes: stored.size_bytes ?? undefined,
          }).catch(() => undefined)
        : undefined;
      const asset = {
        id: jobId,
        projectId,
        relativePath: `${jobId}.mp4`,
        name: `${jobId}.mp4`,
        kind: 'video' as const,
        category: 'final' as const,
        mimeType: 'video/mp4',
        sizeBytes: stored?.size_bytes ? Number(stored.size_bytes) : undefined,
        source: 'generated' as const,
        createdAt: new Date().toISOString(),
        ...(signedEntry?.url ? { url: signedEntry.url } : {}),
      };
      return c.json({
        job: { id: jobId, projectId, canvasId, nodeId: row.nodeId === '__stitch__' ? undefined : row.nodeId, kind: 'stitch', status: 'completed', progress: 100 },
        asset,
      });
    }

    if (row.status === 'failed' || row.status === 'cancelled') {
      return c.json({
        job: {
          id: jobId,
          projectId,
          canvasId,
          nodeId: row.nodeId === '__stitch__' ? undefined : row.nodeId,
          kind: 'stitch',
          status: row.status === 'cancelled' ? 'cancelled' : 'error',
          progress: 0,
          error: row.status === 'cancelled' ? 'Export cancelled' : 'Cloud stitch job failed',
        },
      });
    }

    return c.json({
      job: {
        id: jobId,
        projectId,
        canvasId,
        nodeId: row.nodeId === '__stitch__' ? undefined : row.nodeId,
        kind: 'stitch',
        status: row.status === 'running' ? 'running' : 'queued',
        progress: row.status === 'running' ? 50 : 10,
      },
    });
  });

  app.post(item + '/nodes/:node/bind-asset', async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const input = await body(c, bindNodeAssetInputSchema);
    const workspaceId = actor.workspaceId;
    const projectId = c.req.param('project') ?? '';
    const canvasId = c.req.param('canvas') ?? '';
    const nodeId = c.req.param('node') ?? '';
    if (!projectId || !canvasId || !nodeId) return c.notFound();
    const access = await checkProjectAccess(workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    if (input.sourceProjectId && input.sourceProjectId !== projectId) {
      const sourceAccess = await checkProjectAccess(workspaceId, input.sourceProjectId, actor.workspaceType, actor.memberId);
      if (sourceAccess === 'hidden') return c.json({ error: 'WORKSPACE_ASSET_NOT_FOUND', code: 'WORKSPACE_ASSET_NOT_FOUND' }, 404);
    }
    const outcome = await bindVerifiedWorkspaceAssetToNode(
      db,
      { workspaceId, projectId, canvasId, nodeId },
      input,
    );
    if (!outcome.ok) {
      return c.json(
        { error: outcome.error, code: outcome.error, ...(outcome.details ?? {}) },
        outcome.status,
      );
    }
    await publishCanvasUpdated(getBus(), {
      workspaceId,
      projectId,
      canvasId: outcome.body.canvasId,
      revision: outcome.body.revision,
      nodeId,
    });
    return c.json({ ...outcome.body, node: outcome.node, canvas: outcome.canvas }, 200);
  });

  app.delete(item, async c => {
    const actor = c.get('actor');
    if (!actor.writable) return c.json({ error: 'read_only' }, 403);
    const projectId = c.req.param('project');
    const access = await checkProjectAccess(actor.workspaceId, projectId, actor.workspaceType, actor.memberId);
    if (access === 'hidden') return c.notFound();
    if (access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    const key = [actor.workspaceId, projectId, c.req.param('canvas')];
    return transaction(db, async client => {
      await client.query(
        `DELETE FROM tv_video_orders
         WHERE workspace_id = $1 AND job_id IN (
           SELECT j.job_id FROM tv_jobs j
           JOIN tv_dag_runs r USING (workspace_id, run_id)
           WHERE r.workspace_id = $1 AND r.project_id = $2 AND r.canvas_id = $3
         )`,
        key,
      );
      await client.query(
        `DELETE FROM tv_jobs
         WHERE workspace_id = $1 AND run_id IN (
           SELECT run_id FROM tv_dag_runs
           WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3
         )`,
        key,
      );
      await client.query(
        `DELETE FROM tv_dag_runs WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
        key,
      );
      const { rowCount } = await client.query(
        `DELETE FROM tv_canvases WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3`,
        key,
      );
      return rowCount ? c.body(null, 204) : c.notFound();
    });
  });
  return app;
}
