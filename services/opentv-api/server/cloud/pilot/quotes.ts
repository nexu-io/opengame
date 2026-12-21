import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { CanvasEdge, CanvasNode } from '../../../../../packages/opentv-shared/types.ts';
import { digest, type Amr } from '../auth/amr.ts';
import { orderKey, planSteps, type Step } from '../workers/gen/plan.ts';
import { advance, type Transport } from '../workers/gen/queue.ts';
import { cookieHash, Denied, id, revision, router, sameSecret, transaction, verifyWriter } from './access.ts';
import { graphSchema, type Media } from './media.ts';

export const batch = z.strictObject({ canvasId: id, expectedRevision: revision, batchId: id, nodeId: id.optional() });
type Batch = z.infer<typeof batch>;
const retake = batch.extend({ requestId: id, targetNodeId: id });
const quotePath = '/projects/:project/quote-confirmations';

// The deployed ledger has no separate batch, fingerprint or run columns.
// The quote key commits to the exact graph version, batch and priced node set.
// A batch's run ID excludes price and member so a second card cannot
// mint a new budget for the same inputs after a price or membership change.
export function fingerprint(project: string, input: Batch, graphText: string) {
  return digest(
    JSON.stringify([project, input.canvasId, input.expectedRevision, input.batchId, input.nodeId, graphText]),
  );
}

export function selectQuotedNodes<T extends { id: string; data: Record<string, unknown> }>(
  nodes: readonly T[],
  nodeId?: string,
): T[] {
  const selected = nodes.filter((n) => (nodeId ? n.id === nodeId : Boolean(n.data?.model)));
  if (!selected.length || selected.length > 100 || new Set(selected.map((n) => n.id)).size !== selected.length) {
    throw new Denied(400, 'INVALID_BATCH');
  }
  return selected;
}

export function signQuoteCard(
  secret: string,
  actor: Pick<WorkspaceActor, 'workspaceId' | 'memberId'>,
  inputFingerprint: string,
  costs: ReadonlyMap<string, bigint>,
): string {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'quote-v1',
        actor.workspaceId,
        actor.memberId,
        inputFingerprint,
        [...costs].map(([key, v]) => [key, String(v)]),
      ]),
    )
    .digest('hex');
}

async function price(db: Pool, media: Media, secret: string, actor: WorkspaceActor, project: string, input: Batch) {
  const {
    rows: [canvas],
  } = await db.query(
    `SELECT graph::text, revision::text FROM tv_canvases
    WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [actor.workspaceId, project, input.canvasId],
  );
  if (!canvas || canvas.revision !== input.expectedRevision) throw new Denied(409, 'REVISION_CONFLICT');
  const { nodes } = graphSchema.parse(JSON.parse(canvas.graph));
  const selected = selectQuotedNodes(nodes, input.nodeId);
  const costs = new Map<string, bigint>();
  let baseline = 0n;
  for (const item of selected) {
    const cost = await media.estimate(actor, {
      ...item.data,
      ...(item.type ? { nodeType: item.type } : {}),
    });
    costs.set(item.id, cost);
    baseline += cost;
  }
  const inputFingerprint = fingerprint(project, input, canvas.graph);
  const signature = signQuoteCard(secret, actor, inputFingerprint, costs);
  const card = {
    quoteId: inputFingerprint + signature,
    inputFingerprint,
    baselineCost: String(baseline),
    retakeCap: String(baseline / 5n),
    ...input,
  };
  return { card, costs, graphText: canvas.graph as string };
}

async function queue(
  client: PoolClient,
  actor: WorkspaceActor,
  project: string,
  input: Batch,
  runId: string,
  nodeIds: string[],
) {
  const created = await client.query(
    `INSERT INTO tv_dag_runs (workspace_id,project_id,canvas_id,run_id,revision)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [actor.workspaceId, project, input.canvasId, runId, input.expectedRevision],
  );
  if (created.rowCount) {
    await client.query(
      `INSERT INTO tv_jobs (workspace_id,job_id,run_id,node_id,amr_workspace_member_id,amr_workspace_role)
      SELECT $1,gen_random_uuid()::text,$2,node_id,$3,$4 FROM unnest($5::text[]) AS node_id`,
      [actor.workspaceId, runId, actor.memberId, actor.role, nodeIds],
    );
  }
  return Boolean(created.rowCount);
}

async function stageOrders(
  client: PoolClient,
  actor: WorkspaceActor,
  project: string,
  input: Batch,
  quote: string,
  runId: string,
  steps: Step[],
) {
  const { rows: jobRows } = await client.query<{ job_id: string; node_id: string }>(
    `SELECT job_id, node_id FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2`,
    [actor.workspaceId, runId],
  );
  if (!jobRows.length) return false;
  const byNode = new Map(jobRows.map(r => [r.node_id, r.job_id]));
  const latest = await client.query<{ seq: string }>(
    `SELECT COALESCE(max(order_seq), 0)::text AS seq FROM tv_video_orders
     WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [actor.workspaceId, project, input.canvasId],
  );
  let seq = BigInt(latest.rows[0]?.seq ?? '0');
  let inserted = false;
  for (const step of steps) {
    const jobId = byNode.get(step.nodeId);
    if (!jobId) continue;
    const orderSeq = String(++seq);
    const res = await client.query(
      `INSERT INTO tv_video_orders(workspace_id,project_id,canvas_id,node_id,job_id,order_seq,
         idempotency_key,request_body_sha256,quote_id,execution_id,batch_id,status,inspect_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued',now())
       ON CONFLICT DO NOTHING`,
      [
        actor.workspaceId, project, input.canvasId, step.nodeId, jobId, orderSeq,
        orderKey(actor.workspaceId, jobId, orderSeq), digest(step.body), quote, runId, input.batchId,
      ],
    );
    if (res.rowCount) inserted = true;
  }
  return inserted;
}

export function quotes(db: Pool, amr: Amr, media: Media, secret: string, getBus?: () => Transport | null) {
  return router()
    .post(quotePath, async (c) => {
      cookieHash(c);
      const input = batch.parse(await c.req.json());
      const { card } = await price(db, media, secret, c.get('actor'), id.parse(c.req.param('project')), input);
      return c.json(card);
    })
    .post(`${quotePath}/:quote/:action`, async (c) => {
      const { project, quote, action } = c.req.param();
      if (action !== 'confirm' && action !== 'retakes') return c.notFound();
      const actor = c.get('actor');
      const sessionHash = cookieHash(c);
      const body = await c.req.json();
      const order = action === 'retakes' ? retake.parse(body) : undefined;
      const input = order ?? batch.parse(body);
      const { card, costs, graphText } = await price(db, media, secret, actor, project, input);
      if (!sameSecret(quote, card.quoteId)) throw new Denied(409, 'QUOTE_CHANGED');
      const { workspaceId, memberId } = actor;
      const session = await db.query(
        `SELECT auth_user_id FROM tv_auth_sessions WHERE workspace_id=$1 AND app_user_id=$2 AND session_sha256=$3
          AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
        [workspaceId, actor.appUserId, sessionHash],
      );
      if (!session.rowCount) throw new Denied(403, 'SESSION_REVOKED');
      await verifyWriter(amr, session.rows[0].auth_user_id, actor);
      const parsedGraph = JSON.parse(graphText) as { nodes: CanvasNode[]; edges?: CanvasEdge[] };
      const dispatchRef: { current: { runId: string; steps: Step[] } | null } = { current: null };
      const result = await transaction(db, async (client) => {
        // No network calls under row locks. Recheck the snapshot after pricing.
        const current = await client.query(
          `SELECT 1 FROM tv_canvases c JOIN tv_auth_sessions s USING (workspace_id)
          WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3 AND revision=$4 AND graph::text=$5
          AND s.session_sha256=$6 AND s.app_user_id=$7 AND s.revoked_at IS NULL
          AND s.expires_at>clock_timestamp() FOR SHARE`,
          [workspaceId, project, input.canvasId, input.expectedRevision, graphText, sessionHash, actor.appUserId],
        );
        if (!current.rowCount) throw new Denied(409, 'REVISION_CONFLICT');
        const scope = [workspaceId, quote, project, memberId];
        if (order) {
          const cost = costs.get(order.targetNodeId);
          if (cost === undefined) throw new Denied(400, 'INVALID_RETAKE');
          const runId = digest(JSON.stringify(['retake', quote, order.requestId]));
          // Insert and reserve in one transaction. A replay never consumes budget twice.
          if (await queue(client, actor, project, input, runId, [order.targetNodeId])) {
            const reserved = await client.query(
              `UPDATE tv_quote_confirmations SET reserved_cost=reserved_cost+$5
              WHERE workspace_id=$1 AND quote_id=$2 AND project_id=$3 AND member_id=$4
                AND revoked_at IS NULL AND expires_at>clock_timestamp()
                AND $5::bigint>=0 AND ($5::bigint=0 OR $5<=baseline_cost/5-reserved_cost)`,
              [...scope, cost],
            );
            if (!reserved.rowCount) throw new Denied(409, 'RETAKE_BUDGET_EXCEEDED');
            const retakeSteps = planSteps(parsedGraph, order.targetNodeId);
            if (await stageOrders(client, actor, project, input, quote, runId, retakeSteps)) {
              dispatchRef.current = { runId, steps: retakeSteps };
            }
          } else {
            const prior = await client.query(
              'SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2 AND node_id=$3',
              [workspaceId, runId, order.targetNodeId],
            );
            if (!prior.rowCount) throw new Denied(409, 'REQUEST_ID_CONFLICT');
          }
          return { executedRunId: runId };
        }
        const inserted = await client.query(
          `INSERT INTO tv_quote_confirmations
          (workspace_id,quote_id,project_id,member_id,baseline_cost,expires_at,batch_id,input_fingerprint,execution_id,auth_user_id,node_id)
          VALUES ($1,$2,$3,$4,$5,clock_timestamp()+interval '1 hour',$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
          [...scope, card.baselineCost, input.batchId, card.inputFingerprint, card.inputFingerprint, session.rows[0].auth_user_id, input.nodeId ?? null],
        );
        const confirmed = await client.query(
          `SELECT 1 FROM tv_quote_confirmations WHERE workspace_id=$1
          AND quote_id=$2 AND project_id=$3 AND member_id=$4 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`,
          scope,
        );
        if (!confirmed.rowCount) throw new Denied(409, 'QUOTE_EXPIRED');
        if (
          inserted.rowCount &&
          !(await queue(client, actor, project, input, card.inputFingerprint, [...costs.keys()]))
        ) {
          throw new Denied(409, 'BATCH_ALREADY_CONFIRMED');
        }
        if (inserted.rowCount && getBus) {
          const allSteps = planSteps(parsedGraph, input.nodeId);
          const quotedSteps = allSteps.filter(s => costs.has(s.nodeId));
          if (quotedSteps.length > 0 && await stageOrders(client, actor, project, input, quote, card.inputFingerprint, quotedSteps)) {
            dispatchRef.current = { runId: card.inputFingerprint, steps: quotedSteps };
          }
        }
        return { executedRunId: card.inputFingerprint };
      });
      const dispatchPlan = dispatchRef.current;
      if (dispatchPlan && getBus) {
        const bus = getBus();
        if (bus) {
          await bus.save(workspaceId, dispatchPlan.runId, { sessionHash, steps: dispatchPlan.steps });
          await advance(db, bus, workspaceId, dispatchPlan.runId);
        }
      }
      return c.json(result);
    });
}
