import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import type { Hono } from 'hono';
import { resolveSessionSecret } from '../../auth/session.ts';
import type { Pool } from 'pg';
import { checkDeferredPrices, requirePaidCatalog } from '../../pilot/estimate-inputs.ts';
import { Denied } from '../../pilot/access.ts';
import { graphSchema, type CloudCatalogModelEntry, type Media } from '../../pilot/media.ts';
import { batchGenerateSchema, generateNodeSchema, renderVideosSchema } from './schema.ts';
import { digest } from '../../auth/amr.ts';
import { type CloudEnv } from '../../auth/session.ts';
import { fingerprint, planQuotedSteps } from '../../pilot/quotes.ts';
import { redis, runtime } from '../../runtime.ts';
import { orderKey } from '../../workers/gen/plan.ts';
import { advance, transport, type Transport } from '../../workers/gen/queue.ts';
import type { MediaJob } from '../../workers/media/jobs.ts';
import { name, transaction } from '../projects/common.ts';
import { canvas, findNode } from './canvas.ts';
import { fail, resolveMedia } from './media.ts';
import { input, item, read, workspace, type Request } from './stories.ts';

const confirmation = { quoteId: name.optional() };
const single = generateNodeSchema.extend(confirmation).strict();
const batch = batchGenerateSchema.extend(confirmation).strict();

export type GenerationMedia = Pick<Media, 'catalog'> & Partial<Pick<Media, 'estimateUnit'>>;

// Pilot confirmation already created the run and jobs. Attach video orders to
// those exact jobs, never spend a second time on an independent run.
async function generate(db: Pool, c: Request, bus: () => Transport, one: boolean, pricing?: GenerationMedia) {
  const ws = workspace(c);
  const options = one ? await input(c, single) : await input(c, batch);
  const { quoteId, target } = options;
  const cookie = resolveSessionSecret(c);
  const stage = (catalog?: readonly CloudCatalogModelEntry[]) => transaction(db, async tx => {
    const story = await read(tx, c, true);
    const project = story.projectId;
    const selected = 'nodeId' in options ? [findNode(story, options.nodeId)] :
      (options.nodeIds?.map(id => findNode(story, id)) ?? story.nodes)
        .filter(n => options.onlyMissing === false || n.media.kind !== 'video');
    if (!quoteId || !cookie) return;
    if (target !== 'video' || !selected.length) fail(422, 'video_nodes_required');
    const canvasId = selected[0].media.sourceCanvasId;
    const ids = new Set(selected.map(n => n.media.sourceCanvasNodeId));
    if (!canvasId || ids.has(undefined) || ids.size !== selected.length ||
        selected.some(n => n.media.sourceCanvasId !== canvasId)) fail(422, 'link_canvas_nodes_first');
    const { rows: [quote] } = await tx.query(`SELECT q.execution_id, q.input_fingerprint, q.batch_id, q.video_resolutions, q.node_id,
      c.revision::text, c.graph::text FROM tv_quote_confirmations q
      JOIN tv_auth_sessions s USING(workspace_id,auth_user_id)
      JOIN tv_dag_runs r ON r.workspace_id=q.workspace_id AND r.project_id=q.project_id AND r.run_id=q.execution_id
      JOIN tv_canvases c ON c.workspace_id=r.workspace_id AND c.project_id=r.project_id
        AND c.canvas_id=r.canvas_id AND c.revision=r.revision
      WHERE q.workspace_id=$1 AND q.project_id=$2 AND q.member_id=$3 AND q.quote_id=$4
        AND q.revoked_at IS NULL AND q.confirmed_at<=now() AND q.expires_at>now()
        AND s.session_sha256=$5 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND c.canvas_id=$6 FOR UPDATE OF q,c`,
      [ws, project, c.get('actor').memberId, quoteId, digest(cookie), canvasId]);
    if (!quote) return;
    const run: string = quote.execution_id;
    const { rows } = await tx.query(`SELECT job_id, node_id, status FROM tv_jobs
      WHERE workspace_id=$1 AND run_id=$2 AND amr_workspace_member_id=$3 FOR UPDATE`,
      [ws, run, c.get('actor').memberId]);
    const jobIds = new Set(rows.map(j => String(j.node_id)));
    if (rows.length !== ids.size || jobIds.size !== ids.size || rows.some(j => !ids.has(j.node_id))) fail(409, 'batch_mismatch');
    const prior = await tx.query('SELECT 1 FROM tv_video_orders WHERE workspace_id=$1 AND quote_id=$2 AND execution_id=$3',
      [ws, quoteId, run]);
    if (prior.rowCount) return run;
    const binding = { canvasId, expectedRevision: quote.revision, batchId: quote.batch_id,
      nodeId: quote.node_id ?? (one ? selected[0].media.sourceCanvasNodeId : undefined) };
    if (fingerprint(project, binding, quote.graph) !== quote.input_fingerprint) return;
    const graph = JSON.parse(quote.graph);
    if (!catalog) return { graph, jobIds, confirmed: quote.video_resolutions };
    const steps = planQuotedSteps(graph, jobIds, catalog, quote.video_resolutions);
    if (steps.length !== jobIds.size) fail(409, 'batch_mismatch');
    const latest = await tx.query(`SELECT COALESCE(max(order_seq),0) AS seq FROM tv_video_orders
      WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`, [ws, project, canvasId]);
    let seq = BigInt(latest.rows[0].seq);
    for (const step of steps) {
      const job = rows.find(j => j.node_id === step.nodeId)!;
      if (job.status !== 'queued') fail(409, 'job_not_queued');
      const order = String(++seq);
      await tx.query(`INSERT INTO tv_video_orders(workspace_id,project_id,canvas_id,node_id,job_id,order_seq,
        idempotency_key,request_body_sha256,quote_id,execution_id,batch_id,status,inspect_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued',now())`,
        [ws, project, canvasId, step.nodeId, job.job_id, order, orderKey(ws, job.job_id, order),
          digest(step.body), quoteId, run, quote.batch_id]);
    }
    await bus().save(ws, run, { steps, sessionHash: digest(cookie) });
    return run;
  });
  const first = await stage();
  let result = first;
  if (first && typeof first !== 'string') {
    const actor = c.get('actor');
    const catalog = await requirePaidCatalog(() => pricing?.catalog(actor));
    await checkDeferredPrices(graphSchema.parse(first.graph), first.jobIds, first.confirmed, catalog, async (node, entry) => {
      if (!pricing?.estimateUnit) throw new Denied(503, 'PRICING_UNAVAILABLE');
      return pricing.estimateUnit(actor, node.data, entry);
    });
    result = await stage(catalog);
  }
  if (result && typeof result !== 'string') throw new Denied(409, 'QUOTE_CHANGED');
  if (!result) return c.json({ error: 'quote_confirmation_required' }, 402);
  const jobs = await advance(db, bus(), ws, result);
  return c.json({ runId: result, jobs }, 202);
}

export function jobs(app: Hono<CloudEnv>, db: Pool, gen?: Transport, media?: Queue<MediaJob>, pricing?: GenerationMedia) {
  function bus() {
    if (!gen) {
      gen = transport(runtime(process).env);
      process.once('SIGTERM', () => gen?.close());
    }
    return gen;
  }
  function queue() {
    if (!media) {
      media = new Queue<MediaJob>('tv-worker-media', { connection: redis(runtime(process).env) });
      process.once('SIGTERM', () => media?.close());
    }
    return media;
  }
  app.post(item + '/generate-node', c => generate(db, c, bus, true, pricing));
  app.post(item + '/generate-batch', c => generate(db, c, bus, false, pricing));
  app.post(item + '/render-videos', async c => {
    const { nodeIds } = await input(c, renderVideosSchema.strict());
    const { workspaceId, role, memberId } = c.get('actor');
    const jobId = randomUUID();
    const runId = randomUUID();
    const job = await transaction(db, async tx => {
      const story = await read(tx, c, true);
      const { projectId } = story;
      const selected = nodeIds?.map(id => findNode(story, id)) ?? story.nodes;
      const clips = selected.map(n => {
        if (n.media.kind !== 'video' || !n.media.assetPath || n.media.assetPath.startsWith('data:')) fail(422, 'video_assets_required');
        return n.media.assetPath;
      });
      if (!clips.length || clips.length > 60) fail(422, 'invalid_clip_count');
      let offset = 0;
      const subtitles = selected.flatMap(n => {
        const cues = (n.subtitles ?? []).map(({ startMs, endMs, text }) => {
          if (startMs < 0 || endMs <= startMs || text.length > 4096) fail(422, 'invalid_subtitles');
          const start = Math.round(offset + startMs);
          const end = Math.round(offset + endMs);
          if (end <= start) fail(422, 'invalid_subtitles');
          return { start, end, text };
        });
        offset += n.media.durationMs;
        return cues;
      });
      if (subtitles.length > 5000) fail(422, 'invalid_subtitles');
      await resolveMedia(tx, workspaceId, story, true);
      const target = await canvas(tx, workspaceId, projectId, story.sourceCanvasId);
      await tx.query(`INSERT INTO tv_dag_runs(workspace_id,project_id,canvas_id,run_id,revision)
        VALUES ($1,$2,$3,$4,$5)`, [workspaceId, projectId, target.id, runId, target.revision]);
      await tx.query(`INSERT INTO tv_jobs(workspace_id,job_id,run_id,node_id,amr_workspace_member_id,amr_workspace_role)
        VALUES ($1,$2,$3,$4,$5,$6)`, [workspaceId, jobId, runId, 'interactive/' + story.id, memberId, role]);
      return { workspaceId, projectId, jobId, clips, subtitles, kind: 'stitch' as const };
    });
    try {
      await queue().add(job.kind, job, { jobId, removeOnComplete: { age: 86400 }, removeOnFail: 100 });
    } catch (error) {
      await db.query("UPDATE tv_jobs SET status='failed', error_code='MEDIA_STITCH_ENQUEUE_FAILED', error_message='Could not queue media stitching.' WHERE workspace_id=$1 AND job_id=$2 AND status='queued'",
        [workspaceId, jobId]);
      throw error;
    }
    return c.json({ jobId, runId }, 202);
  });
  app.get(item + '/render-videos/:job', async c => {
    const story = await read(db, c);
    const id = name.parse(c.req.param('job'));
    const { rows: [job] } = await db.query(`SELECT j.status FROM tv_jobs j JOIN tv_dag_runs r USING(workspace_id,run_id)
      WHERE j.workspace_id=$1 AND j.job_id=$2 AND r.project_id=$3 AND j.node_id=$4`,
      [workspace(c), id, story.projectId, 'interactive/' + story.id]);
    if (!job) return c.notFound();
    const task = await queue().getJob(id);
    if (!task) return c.json({ jobId: id, status: job.status });
    if (task.data.workspaceId !== workspace(c) || task.data.projectId !== story.projectId) return c.notFound();
    return c.json({ jobId: id, status: job.status, outputs: task.returnvalue?.outputs });
  });
}
