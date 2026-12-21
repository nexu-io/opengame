import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { digest } from '../../auth/amr.ts';
import { register, type Output } from '../../workers/media/db.ts';
import { transaction } from '../projects/common.ts';
import { draftSchema, mediaUrl, save, session, validDraft, type Reference } from './store.ts';

export type Kind = 'adapt_analyze' | 'adapt_regenerate_suggestions' | 'adapt_draft_script'
  | 'adapt_replan' | 'adapt_revise_shot' | 'adapt_cast_generate';
export interface Ticket {
  kind: Kind;
  workspaceId: string;
  jobId: string;
  sessionHash: string;
  analysisId?: string;
  runId?: string;
  revision?: number;
  ref?: Pick<Reference, 'sha' | 'videoUrl'>;
  input: Record<string, unknown>;
}
export type Enqueue = (ticket: Ticket) => Promise<void>;
export interface Services {
  media: (ticket: Ticket) => Promise<Record<string, Output>>;
  authorize: (ticket: Ticket) => Promise<WorkspaceActor>;
  generate: (ticket: Ticket, actor: WorkspaceActor, data: object, sheet?: string) => Promise<Record<string, unknown>>;
  cast: (ticket: Ticket, actor: WorkspaceActor) => Promise<Output>;
}

// 0003 requires a canvas FK even for workspace jobs. Share one job container,
// never bind a user's adaptation to it or run it through the video-order worker.
const container = 'adapt-studio';
export async function reserve(tx: PoolClient, actor: WorkspaceActor, cookie: string,
  job: Omit<Ticket, 'workspaceId' | 'jobId' | 'sessionHash'>): Promise<Ticket> {
  const { workspaceId: ws, memberId, role } = actor;
  const jobId = randomUUID();
  await tx.query(`INSERT INTO tv_projects(workspace_id,project_id,owner_member_id,title)
    VALUES ($1,$2,$3,'AdaptStudio') ON CONFLICT DO NOTHING`, [ws, container, memberId]);
  await tx.query(`INSERT INTO tv_canvases(workspace_id,project_id,canvas_id)
    VALUES ($1,$2,$2) ON CONFLICT DO NOTHING`, [ws, container]);
  // Separate DAG per operation so generation cancellation targets only this job.
  await tx.query(`INSERT INTO tv_dag_runs(workspace_id,project_id,canvas_id,run_id,revision)
    VALUES ($1,$2,$2,$3,1)`, [ws, container, jobId]);
  await tx.query(`INSERT INTO tv_jobs(workspace_id,job_id,run_id,node_id,amr_workspace_member_id,amr_workspace_role)
    VALUES ($1,$2,$2,$3,$4,$5)`, [ws, jobId, job.kind, memberId, role]);
  return { ...job, workspaceId: ws, jobId, sessionHash: digest(cookie) };
}

export async function failed(db: Pool, ticket: Ticket) {
  const { workspaceId: ws, jobId, runId, analysisId } = ticket;
  await transaction(db, async tx => {
    const { rows: [row] } = await tx.query(`UPDATE tv_jobs SET status=CASE WHEN status='cancelling'
      THEN 'cancelled' ELSE 'failed' END WHERE workspace_id=$1 AND job_id=$2 AND status IN ('queued','running','cancelling')
      RETURNING status`, [ws, jobId]);
    if (!row) return;
    await tx.query('UPDATE tv_dag_runs SET status=$3 WHERE workspace_id=$1 AND run_id=$2', [ws, jobId, row.status]);
    await tx.query(`UPDATE tv_adapt_runs SET status=$4 WHERE workspace_id=$1 AND run_id=$2 AND source_id=$3
      AND status='queued'`, [ws, runId, analysisId, row.status]);
  });
}

async function attachMedia(tx: PoolClient, ticket: Ticket, outputs: Record<string, Output>) {
  const { workspaceId: ws, jobId, analysisId } = ticket;
  const manifest: Record<string, string> = {};
  for (const [filename, ref] of Object.entries(outputs)) {
    if (!/^(source|contact\.jpg|frame-\d+\.jpg)$/.test(filename)) throw new Error('Invalid media manifest');
    manifest[filename] = ref.blobSha256;
    if (filename !== 'source') {
      await tx.query(`INSERT INTO tv_project_assets(workspace_id,project_id,asset_id,blob_sha256)
        VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [ws, container, analysisId + '-' + filename, ref.blobSha256]);
    }
  }
  // Lane C publishes a blob-backed staging source. Transfer its reference to
  // the nullable original without changing its source key or source kind.
  await tx.query('UPDATE tv_adapt_sources SET blob_sha256=$3 WHERE workspace_id=$1 AND source_id=$2',
    [ws, analysisId, outputs.source.blobSha256]);
  await tx.query('DELETE FROM tv_adapt_sources WHERE workspace_id=$1 AND source_id=$2 AND source_key IS NULL',
    [ws, 'media-' + jobId]);
  return manifest;
}

async function complete(tx: PoolClient, ticket: Ticket, result: Record<string, unknown>) {
  const { workspaceId: ws, analysisId, runId, kind, revision } = ticket;
  const state = await session(tx, ws, analysisId!, runId, true);
  if (!state || !runId) throw new Error('Adaptation missing');
  const { doc, detail } = state;
  if (kind === 'adapt_analyze' || kind === 'adapt_regenerate_suggestions') {
    if (!Array.isArray(result.suggestions)) throw new Error('Invalid suggestions');
    doc.analysis = kind === 'adapt_analyze' ? { ...result, ...doc.analysis, suggestions: result.suggestions }
      : { ...doc.analysis, suggestions: result.suggestions, modelUsed: result.modelUsed };
    if (doc.media['contact.jpg']) doc.analysis.contactSheetUrl = mediaUrl(analysisId!, 'contact.jpg');
  } else {
    if ((detail.draft?.revision ?? 0) !== revision) throw new Error('Draft changed during generation');
    if (detail.workflow) throw new Error('Workflow already built');
    let value = result;
    if (kind === 'adapt_revise_shot') {
      const shots = detail.draft?.shots;
      if (!shots?.some(s => s.index === ticket.input.index)) throw new Error('Shot missing');
      value = { ...detail.draft, shots: shots.map(s => s.index === ticket.input.index
        ? { ...s, ...result, index: s.index } : s) };
    }
    const draft = draftSchema.parse({ ...value, analysisId, runId, revision: (revision ?? 0) + 1 });
    if (!draft.shots?.length || !await validDraft(tx, ws, doc, runId, draft)) throw new Error('Invalid generated draft');
    doc.runs[runId] = { draft };
  }
  await save(tx, ws, doc);
  await tx.query(`UPDATE tv_adapt_runs SET status=$4 WHERE workspace_id=$1 AND source_id=$2 AND run_id=$3`,
    [ws, analysisId, runId, detail.workflow ? 'ready' : doc.runs[runId]?.draft ? 'drafted' : 'analyzed']);
}

export async function execute(db: Pool, ticket: Ticket, services: Services) {
  const { workspaceId: ws, jobId, analysisId, runId, kind, ref } = ticket;
  const claim = await db.query(`UPDATE tv_jobs SET status='running' WHERE workspace_id=$1 AND job_id=$2
    AND node_id=$3 AND status='queued' RETURNING amr_workspace_member_id,amr_workspace_role`, [ws, jobId, kind]);
  if (!claim.rowCount) {
    // A queued job may have been cancelled through /generation before delivery.
    await db.query(`UPDATE tv_adapt_runs SET status='cancelled'
      WHERE workspace_id=$1 AND source_id=$2 AND run_id=$3 AND status='queued'
      AND EXISTS (SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND job_id=$4 AND status='cancelled')`,
      [ws, analysisId, runId, jobId]);
    return;
  }
  try {
    const state = analysisId ? await session(db, ws, analysisId, runId) : undefined;
    if (analysisId && !state) throw new Error('Missing source');
    if (ref && (ref.videoUrl || ref.sha)) {
      const outputs = await services.media(ticket);
      await transaction(db, async tx => {
        const current = await session(tx, ws, analysisId!, runId, true);
        if (!current) throw new Error('Missing source');
        Object.assign(current.doc.media, await attachMedia(tx, ticket, outputs));
        await save(tx, ws, current.doc);
        Object.assign(state!.doc.media, current.doc.media);
      });
    }
    const actor = await services.authorize(ticket);
    if (!actor.writable || actor.workspaceId !== ws || actor.memberId !== claim.rows[0].amr_workspace_member_id ||
      actor.role !== claim.rows[0].amr_workspace_role) throw new Error('Membership changed');
    const active = await db.query("SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 AND status='running'", [ws, jobId]);
    if (!active.rowCount) throw new Error('Job cancelled');
    const cast = kind === 'adapt_cast_generate' ? await services.cast(ticket, actor) : undefined;
    const result = cast ? {} : await services.generate(ticket, actor, {
      storyText: state?.doc.storyText, analysis: state?.doc.analysis, draft: state?.detail.draft, request: ticket.input,
    }, state?.doc.media['contact.jpg']);
    await transaction(db, async tx => {
      const done = await tx.query(`UPDATE tv_jobs SET status='succeeded' WHERE workspace_id=$1 AND job_id=$2
        AND status='running'`, [ws, jobId]);
      if (!done.rowCount) throw new Error('Job cancelled');
      if (cast) {
        await register(tx, ws, cast);
        await tx.query(`INSERT INTO tv_materials(workspace_id,material_id,blob_sha256,name) VALUES ($1,$2,$3,$4)`,
          [ws, 'cast-' + jobId, cast.blobSha256, ticket.input.name || 'Cast']);
      } else await complete(tx, ticket, result);
      await tx.query("UPDATE tv_dag_runs SET status='succeeded' WHERE workspace_id=$1 AND run_id=$2", [ws, jobId]);
    });
  } catch (error) {
    await failed(db, ticket);
    throw error;
  }
}
