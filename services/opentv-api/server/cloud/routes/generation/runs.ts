import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { CanvasNode } from '../../../../../../packages/opentv-shared/types.ts';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { digest } from '../../auth/amr.ts';
import type { CloudCatalogModelEntry, Media } from '../../pilot/media.ts';
import { isSpeechNode, orderKey, planSteps, transaction } from '../../workers/gen/plan.ts';
import { advance, jobView, type JobView, type Transport } from '../../workers/gen/queue.ts';

interface Start {
  project: string;
  canvas: string;
  node?: string;
  quoteId: string;
  revision?: string;
  sessionHash: string;
  media?: Pick<Media, 'catalog'>;
}

export async function start(db: Pool, bus: Transport, actor: WorkspaceActor, input: Start) {
  const { workspaceId: ws, memberId, role } = actor;
  const { project, canvas, node, quoteId, sessionHash } = input;
  // The merged schema has no executed_run_id. A confirmation maps to exactly one run.
  const run = digest(JSON.stringify([ws, quoteId]));
  const stage = (catalog?: CloudCatalogModelEntry[]) => transaction(db, async cx => {
    const quote = await cx.query(`SELECT 1 FROM tv_quote_confirmations WHERE workspace_id=$1
      AND project_id=$2 AND quote_id=$3 AND member_id=$4 AND revoked_at IS NULL
      AND confirmed_at<=now() AND expires_at>now()
      FOR UPDATE`, [ws, project, quoteId, memberId]);
    if (!quote.rowCount) return { error: 'Quote confirmation required', code: 402 } as const;
    const prior = await cx.query<JobView>(jobView + ' AND j.run_id=$2', [ws, run]);
    if (prior.rowCount) {
      if (prior.rows[0].canvasId !== canvas || (node && (prior.rows.length !== 1 || prior.rows[0].nodeId !== node))) {
        return { error: 'Quote already used', code: 409 } as const;
      }
      return { jobs: prior.rows };
    }

    // tv_active_order protects a job. Lock the canvas to also serialize *different*
    // jobs competing for the same node, and allocate monotonic per-canvas sequences.
    const { rows: [row] } = await cx.query(`SELECT graph, revision::text FROM tv_canvases
      WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3 FOR UPDATE`, [ws, project, canvas]);
    if (!row) return { error: 'Canvas not found', code: 404 } as const;
    if (!catalog && input.media && Array.isArray(row.graph?.nodes) && row.graph.nodes.some((n: CanvasNode) => {
      if (node && n?.id !== node) return false;
      if (isSpeechNode(n)) return true;
      const kind = String(n?.type ?? (n?.data as Record<string, unknown> | undefined)?.nodeType ?? '').trim().toLowerCase();
      return kind === 'image' || kind === 'video' || kind === 'audio';
    })) return null;
    const steps = planSteps(row.graph, node, catalog);
    const existing = await cx.query<JobView>(jobView + ` AND r.project_id=$2 AND r.canvas_id=$3
      AND j.node_id=ANY($4) AND j.status IN ('queued','running','submitting','cancelling')`,
      [ws, project, canvas, steps.map(s => s.nodeId)]);
    if (existing.rowCount) {
      if (node) return { jobs: existing.rows };
      return { error: 'Active generation', code: 409, jobId: existing.rows[0].id } as const;
    }
    if (input.revision !== undefined && row.revision !== input.revision) {
      return { error: 'canvas_revision_conflict', code: 409 } as const;
    }
    const latest = await cx.query(`SELECT COALESCE(max(o.order_seq),0)::text AS seq FROM tv_video_orders o
      JOIN tv_jobs j USING (workspace_id, job_id) JOIN tv_dag_runs r USING (workspace_id, run_id)
      WHERE r.workspace_id=$1 AND r.project_id=$2 AND r.canvas_id=$3`, [ws, project, canvas]);
    let seq = BigInt(latest.rows[0].seq);
    await cx.query(`INSERT INTO tv_dag_runs(workspace_id,project_id,canvas_id,run_id,revision)
      VALUES ($1,$2,$3,$4,$5)`, [ws, project, canvas, run, row.revision]);
    for (const step of steps) {
      const count = step.batchCount ?? 1;
      for (let i = 0; i < count; i++) {
        const id = randomUUID();
        const orderSeq = String(++seq);
        await cx.query(`INSERT INTO tv_jobs(workspace_id,job_id,run_id,node_id,amr_workspace_member_id,amr_workspace_role)
          VALUES ($1,$2,$3,$4,$5,$6)`, [ws, id, run, step.nodeId, memberId, role]);
        await cx.query(`INSERT INTO tv_video_orders(workspace_id,job_id,project_id,canvas_id,node_id,order_seq,idempotency_key,request_body_sha256,quote_id,modality,status,inspect_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',now())`, [ws, id, project, canvas, step.nodeId, orderSeq, orderKey(ws, id, orderSeq), digest(step.body), quoteId, step.modality ?? 'video']);
      }
    }
    await bus.save(ws, run, { steps, sessionHash });
    return { jobs: (await cx.query<JobView>(jobView + ' AND j.run_id=$2', [ws, run])).rows };
  });
  // Fetch live dynamic model capabilities/voices outside DB locks, then recheck the quote and canvas.
  const result = await stage() ?? await stage(await input.media!.catalog(actor));
  if (!result) throw new Error('Missing model catalog');
  if (result.jobs) await advance(db, bus, ws, result.jobs[0].runId);
  return result;
}

export async function cancel(db: Pool, bus: Transport, ws: string, jobId: string) {
  const { rows: [job] } = await db.query<JobView>(jobView + ' AND j.job_id=$2', [ws, jobId]);
  if (!job) return;
  const jobs = await advance(db, bus, ws, job.runId, jobId);
  return jobs.find(j => j.id === jobId);
}
