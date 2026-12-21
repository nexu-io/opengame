import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { planSteps } from '../../workers/gen/plan.ts';
import { createProject } from '../projects/templates.ts';
import { save, type Document, type Draft } from './store.ts';

export async function build(tx: PoolClient, actor: WorkspaceActor, doc: Document, run: string,
  draft: Draft, videoModel?: string) {
  const { workspaceId: ws, memberId } = actor;
  const adaptedTitle = draft.adaptedTitle ?? doc.analysis.sourceTitle;
  const model = videoModel || draft.recommendedVideoModel || 'auto';
  const nodes = (draft.shots ?? []).map((shot, i) => ({
    id: 'shot-' + (i + 1), type: 'video' as const, position: { x: 360 * i, y: 0 },
    data: {
      nodeType: 'video' as const, label: shot.title ?? String(shot.index), status: 'idle' as const,
      model, prompt: [shot.visualPrompt, shot.motionPrompt, shot.dialogue, shot.title].filter(Boolean).join('\n'),
      durationSec: shot.durationSec, aspectRatio: draft.aspectRatio ?? doc.analysis.aspectRatio,
    },
  }));
  const edges = nodes.slice(1).map((node, i) => ({ id: 'cut-' + i, source: nodes[i].id, target: node.id }));
  const graph = { nodes, edges };
  planSteps(graph);
  const project = await createProject(tx, ws, memberId, adaptedTitle);
  const canvasId = randomUUID();
  await tx.query('INSERT INTO tv_canvases(workspace_id,project_id,canvas_id,graph) VALUES ($1,$2,$3,$4)',
    [ws, project.id, canvasId, graph]);
  // Retain the reference video and selected character sheets independently
  // of later changes to the workspace library.
  const cast = (draft.characters ?? []).map(c => c.libraryItemId).filter(Boolean);
  await tx.query(`INSERT INTO tv_project_assets(workspace_id,project_id,asset_id,blob_sha256)
    SELECT workspace_id,$2,'reference',blob_sha256 FROM tv_adapt_sources
      WHERE workspace_id=$1 AND source_id=$3 AND blob_sha256 IS NOT NULL
    UNION ALL SELECT workspace_id,$2,material_id,blob_sha256 FROM tv_materials
      WHERE workspace_id=$1 AND material_id=ANY($4) AND material_id LIKE 'cast-%'`, [ws, project.id, doc.analysis.id, cast]);
  await tx.query(`UPDATE tv_adapt_runs SET project_id=$4,status='ready'
    WHERE workspace_id=$1 AND source_id=$2 AND run_id=$3`, [ws, doc.analysis.id, run, project.id]);
  const workflow = { ...draft, runId: run, projectId: project.id, canvasId, adaptedTitle,
    videoModel: model, nodeCount: nodes.length, edgeCount: edges.length };
  doc.runs[run] = { draft, workflow };
  await save(tx, ws, doc);
  return workflow;
}
