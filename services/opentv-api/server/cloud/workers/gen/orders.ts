import type { Pool } from 'pg';
import type { CanvasNode } from '../../../../../../packages/opentv-shared/types.ts';
import { digest, TransientAmrError, type Amr, type AmrMediaModality, type Attribution } from '../../auth/amr.ts';
import { normalizeGeneratedAssetId } from '../../routes/assets/media.ts';
import { writeTake, writeTextTake, type BlobInfo, type Media } from './media.ts';
import { orderKey, transaction, type Step, type StepInputRole } from './plan.ts';
import { advance, channel, sanitizeJobError, type JobErrorInfo, type Ticket, type Transport } from './queue.ts';

interface Order extends Attribution {
  job_id: string;
  run_id: string;
  project_id?: string;
  canvas_id?: string;
  node_id?: string;
  order_seq: string;
  idempotency_key: string;
  request_body_sha256: string;
  task_id: string | null;
  status: string;
}

export interface Services {
  bus: Transport;
  media: Media;
}

const columns = `o.*, o.workspace_id AS "workspaceId", j.run_id, j.node_id,
  r.project_id, r.canvas_id,
  j.amr_workspace_member_id AS "memberId", j.amr_workspace_role AS role`;

const MAX_429_RETRIES = 25;
const PERMANENT_429_CODES = new Set([
  'insufficient_balance',
  'quota_exceeded',
  'plan_limit_exceeded',
  'credit_limit_exceeded',
  'billing_past_due',
  'workspace_locked',
]);

interface FinishArtifact {
  modality?: AmrMediaModality;
  url?: string;
  bytes?: Uint8Array;
  contentType?: string;
  outputText?: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}

function extractErrorFromPayload(payload: Record<string, unknown> | null | undefined, fallbackCode: string, fallbackMsg?: string): JobErrorInfo {
  if (!payload || typeof payload !== 'object') {
    return sanitizeJobError(fallbackCode, fallbackMsg);
  }
  const nested = payload.error && typeof payload.error === 'object' ? (payload.error as Record<string, unknown>) : undefined;
  const code =
    (typeof nested?.code === 'string' && nested.code)
    || (typeof payload.error_code === 'string' && payload.error_code)
    || (typeof payload.code === 'string' && payload.code)
    || (typeof payload.error === 'string' && payload.error.length <= 64 ? payload.error : '')
    || fallbackCode;
  const msg =
    (typeof nested?.message === 'string' && nested.message)
    || (typeof payload.error_message === 'string' && payload.error_message)
    || (typeof payload.message === 'string' && payload.message)
    || (typeof payload.detail === 'string' && payload.detail)
    || (typeof payload.error === 'string' ? payload.error : '')
    || fallbackMsg
    || code;
  return sanitizeJobError(code, msg);
}

async function readHttpError(response: Response, fallbackCode?: string): Promise<JobErrorInfo> {
  const defaultCode = fallbackCode ?? `http_${response.status}`;
  let raw = '';
  try {
    raw = (await response.text()).slice(0, 4096);
  } catch {
    return sanitizeJobError(defaultCode, `Upstream HTTP ${response.status}`);
  }
  if (!raw.trim()) {
    return sanitizeJobError(defaultCode, `Upstream HTTP ${response.status}`);
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return extractErrorFromPayload(parsed, defaultCode, `Upstream HTTP ${response.status}`);
  } catch {
    return sanitizeJobError(defaultCode, raw);
  }
}

function isRetryable429(code: string | null | undefined): boolean {
  if (!code) return true;
  const normalized = code.trim().toLowerCase();
  if (PERMANENT_429_CODES.has(normalized)) return false;
  return true;
}

async function resolveOrderModality(order: Order, services?: Services): Promise<AmrMediaModality> {
  if (!services || !order.node_id) return 'video';
  try {
    const plan = await services.bus.load(order.workspaceId, order.run_id);
    const step = plan?.steps.find(s => s.nodeId === order.node_id);
    if (!step?.modality || step.modality === 'editor') return 'video';
    return step.modality;
  } catch {
    return 'video';
  }
}

function extractNodeAssetId(node: CanvasNode | undefined, preferredKind: 'image' | 'video' | 'audio'): string | null {
  if (!node?.data) return null;
  const data = node.data as Record<string, unknown>;
  const tryList = (raw: unknown): string | null => {
    if (!Array.isArray(raw)) return null;
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const kind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : '';
      if (kind && kind !== preferredKind) continue;
      const id =
        (typeof rec.id === 'string' && rec.id.trim())
        || (typeof rec.relativePath === 'string' && rec.relativePath.trim())
        || (typeof rec.assetId === 'string' && rec.assetId.trim())
        || '';
      if (id) return id;
    }
    return null;
  };
  const fromOutputs = tryList(data.outputAssets);
  if (fromOutputs) return fromOutputs;
  const takes = Array.isArray(data.takes) ? data.takes : Array.isArray(data.takeHistory) ? data.takeHistory : [];
  if (takes.length > 0) {
    const activeIdx = typeof data.activeTakeIndex === 'number' && data.activeTakeIndex >= 0 && data.activeTakeIndex < takes.length
      ? data.activeTakeIndex
      : takes.length - 1;
    const take = takes[activeIdx] as Record<string, unknown> | undefined;
    const fromTake = tryList(take?.outputAssets);
    if (fromTake) return fromTake;
  }
  if (preferredKind === 'image') {
    const fromInputs = tryList(data.inputAssets);
    if (fromInputs) return fromInputs;
  }
  return null;
}

async function resolveHydratedBody(
  db: Pool,
  api: Amr,
  order: Order,
  step: Step,
  services: Services,
): Promise<{ body: string; error?: JobErrorInfo }> {
  const hasImageRefs = Boolean(step.imageRefs?.length || step.directInputAssetIds?.length);
  if (!hasImageRefs || (step.modality !== 'image' && step.modality !== 'video')) {
    return { body: step.body };
  }
  if (!services.media.readAsset || !api.uploadImage) {
    return { body: step.body };
  }
  const projectId = order.project_id;
  const canvasId = order.canvas_id;
  if (!projectId || !canvasId) {
    return { body: step.body };
  }

  const { rows: [canvasRow] } = await db.query<{ graph: { nodes?: CanvasNode[] } }>(
    `SELECT graph FROM tv_canvases WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [order.workspaceId, projectId, canvasId],
  );
  const nodeMap = new Map<string, CanvasNode>(
    (Array.isArray(canvasRow?.graph?.nodes) ? canvasRow.graph.nodes : []).map(n => [n.id, n]),
  );

  const candidates: Array<{ assetId: string; role: StepInputRole; sourceNodeId?: string }> = [];
  const seen = new Set<string>();

  for (const ref of step.imageRefs ?? []) {
    const srcNode = nodeMap.get(ref.sourceNodeId);
    const assetId = extractNodeAssetId(srcNode, 'image');
    if (!assetId) {
      return {
        body: step.body,
        error: sanitizeJobError(
          'missing_upstream_reference',
          `Upstream image node "${ref.sourceNodeId}" has no generated or attached reference image`,
        ),
      };
    }
    const key = `${normalizeGeneratedAssetId(assetId)}:${ref.role}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ assetId, role: ref.role, sourceNodeId: ref.sourceNodeId });
    }
  }

  for (const assetId of step.directInputAssetIds ?? []) {
    const role: StepInputRole = step.modality === 'video' && !candidates.some(c => c.role === 'first_frame')
      ? 'first_frame'
      : 'reference';
    const key = `${normalizeGeneratedAssetId(assetId)}:${role}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ assetId, role });
    }
  }

  if (!candidates.length) {
    return { body: step.body };
  }

  const uploadedCache = new Map<string, string>();
  const uploaded: Array<{ assetId: string; role: StepInputRole }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const norm = normalizeGeneratedAssetId(item.assetId);
    let remoteId = uploadedCache.get(norm);
    if (!remoteId) {
      const assetData = await services.media.readAsset(db, order.workspaceId, projectId, item.assetId);
      if (!assetData) {
        return {
          body: step.body,
          error: sanitizeJobError(
            'missing_upstream_reference',
            `Reference image asset "${item.assetId}" not found in project storage`,
          ),
        };
      }
      remoteId = await api.uploadImage(
        order,
        `${order.idempotency_key}-ref-${i}-${Date.now().toString(36)}`,
        assetData.bytes,
        assetData.mimeType,
      );
      uploadedCache.set(norm, remoteId);
    }
    uploaded.push({ assetId: remoteId, role: item.role });
  }

  const parsed = JSON.parse(step.body) as Record<string, unknown>;
  if (step.modality === 'image') {
    parsed.images = uploaded.map(u => u.assetId);
  } else {
    parsed.images = uploaded.map(u => ({ asset_id: u.assetId, role: u.role }));
  }
  return { body: JSON.stringify(parsed) };
}

async function finish(
  db: Pool,
  order: Order,
  state: string,
  task: string | null,
  services?: Services,
  artifact?: FinishArtifact,
) {
  const { workspaceId: ws, job_id: job, order_seq: seq } = order;
  const modality = artifact?.modality ?? 'video';
  // Persist the provider ID before potentially slow object storage I/O. An interrupted
  // download resumes by task ID, even if the fingerprint receipt has since expired.
  if (task && state === 'succeeded') {
    const claimed = await db.query(`UPDATE tv_video_orders SET task_id=$2,inspect_at=now()+interval '150 seconds'
      WHERE idempotency_key=$1 AND status IN ('submitting','running','queued','cancelling')
      AND (task_id IS NULL OR task_id=$2) AND inspect_at<now()+interval '120 seconds'`,
    [order.idempotency_key, task]);
    if (!claimed.rowCount) return;
  }
  let blob: BlobInfo | undefined;
  if (state === 'succeeded' && services && modality !== 'text') {
    if (artifact?.bytes && services.media.saveBytes) {
      blob = await services.media.saveBytes(order, artifact.bytes, artifact.contentType ?? (modality === 'audio' ? 'audio/mpeg' : 'image/png'));
    } else if (artifact?.url && services.media.saveUrl) {
      blob = await services.media.saveUrl(order, artifact.url, artifact.contentType ?? (modality === 'audio' ? 'audio/mpeg' : 'image/png'));
    } else if (task && modality === 'video') {
      blob = await services.media.save(order, task);
    }
  }
  const errInfo = state === 'failed'
    ? sanitizeJobError(artifact?.errorCode ?? 'generation_failed', artifact?.errorMessage ?? null)
    : { errorCode: null, errorMessage: null };
  let updatedCanvas: { projectId: string; canvasId: string } | undefined;
  const changed = await transaction(db, async cx => {
    const { rows: [current] } = await cx.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE', [ws, job]);
    if (order.status === 'queued' && !order.task_id && current.status !== 'queued') return false;
    const result = await cx.query(`UPDATE tv_video_orders SET status=$2, task_id=$3
      WHERE idempotency_key=$1 AND status IN ('submitting','running','queued','cancelling')
      AND (task_id IS NULL OR task_id=$3) RETURNING status`, [order.idempotency_key, state, task]);
    if (!result.rowCount) return false;
    if (state === 'failed') {
      await cx.query(
        'UPDATE tv_jobs SET status=$3, error_code=$4, error_message=$5 WHERE workspace_id=$1 AND job_id=$2',
        [ws, job, state, errInfo.errorCode, errInfo.errorMessage],
      );
    } else {
      await cx.query('UPDATE tv_jobs SET status=$3 WHERE workspace_id=$1 AND job_id=$2', [ws, job, state]);
    }
    if (state === 'succeeded') {
      if (modality === 'text' && typeof artifact?.outputText === 'string') {
        updatedCanvas = await writeTextTake(cx, ws, job, seq, artifact.outputText);
      } else {
        const takeKind = modality === 'image' ? 'image' : modality === 'audio' ? 'audio' : 'video';
        updatedCanvas = await writeTake(cx, ws, job, seq, blob, takeKind);
      }
    }
    return true;
  });
  if (changed && services) {
    if (updatedCanvas) {
      await services.bus.client.publish(
        channel(ws) + 'proj:' + updatedCanvas.projectId,
        JSON.stringify({
          type: 'canvas:updated',
          projectId: updatedCanvas.projectId,
          canvasId: updatedCanvas.canvasId,
          timestamp: new Date().toISOString(),
        }),
      ).catch(() => {});
    }
    await services.bus.release(ws, job);
    await services.bus.clearRetry429?.(ws, job);
    await advance(db, services.bus, ws, order.run_id);
  }
}

async function persist(
  db: Pool,
  order: Order,
  response: Response,
  services?: Services,
  modality: AmrMediaModality = 'video',
) {
  if (!response.ok) {
    // 404/409 or a gateway failure is not evidence that no money changed hands for paid media,
    // except permanent 4xx errors on non-billed text completions which must fail cleanly instead of hanging in submitting.
    if (modality === 'text' && response.status >= 400 && response.status < 500) {
      const err = await readHttpError(response);
      await finish(db, order, 'failed', order.task_id, services, { modality, ...err });
      return;
    }
    await response.body?.cancel();
    return;
  }
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  // Sync binary audio response (e.g. /v1/media/audio/speech returning audio/mpeg directly).
  if (modality === 'audio' && (contentType.startsWith('audio/') || contentType.includes('octet-stream'))) {
    const buf = new Uint8Array(await response.arrayBuffer());
    await finish(db, order, 'succeeded', order.task_id ?? `sync-${order.job_id}`, services, {
      modality: 'audio',
      bytes: buf,
      contentType: contentType.split(';')[0] || 'audio/mpeg',
    });
    return;
  }

  const payload = (await response.json()) as Record<string, unknown>;

  // Sync text/chat completion response.
  if (modality === 'text') {
    const choices = Array.isArray(payload.choices) ? (payload.choices as Array<{ message?: { content?: unknown } }>) : [];
    const content = choices[0]?.message?.content;
    const outputText = typeof content === 'string' ? content : JSON.stringify(content ?? '');
    await finish(db, order, 'succeeded', typeof payload.id === 'string' ? payload.id : `chat-${order.job_id}`, services, {
      modality: 'text',
      outputText,
    });
    return;
  }

  const assets = Array.isArray(payload.assets)
    ? (payload.assets as Array<{ url?: string; content_type?: string }>)
    : Array.isArray(payload.data)
      ? (payload.data as Array<{ url?: string; b64_json?: string; content_type?: string }>)
      : [];
  const firstAsset = assets[0] as { url?: string; b64_json?: string; content_type?: string } | undefined;

  // Immediate sync image/audio asset response without async task_id.
  if (!payload.task_id && !order.task_id && firstAsset && (typeof firstAsset.url === 'string' || typeof firstAsset.b64_json === 'string')) {
    const bytes = typeof firstAsset.b64_json === 'string' ? Uint8Array.from(Buffer.from(firstAsset.b64_json, 'base64')) : undefined;
    await finish(db, order, 'succeeded', `sync-${order.job_id}`, services, {
      modality,
      ...(typeof firstAsset.url === 'string' ? { url: firstAsset.url } : {}),
      ...(bytes ? { bytes } : {}),
      ...(typeof firstAsset.content_type === 'string' ? { contentType: firstAsset.content_type } : {}),
    });
    return;
  }

  const id = (typeof payload.task_id === 'string' ? payload.task_id : undefined) ?? order.task_id;
  const status = typeof payload.status === 'string' ? payload.status : undefined;
  if (typeof id !== 'string' || !id || id === '.' || id === '..' || (order.task_id && order.task_id !== id)) return;
  const state = status === 'expired' ? 'failed' : status === 'canceled' ? 'cancelled' : status ?? 'queued';
  if (['succeeded', 'failed', 'cancelled'].includes(state)) {
    const failErr = state === 'failed'
      ? extractErrorFromPayload(payload, status === 'expired' ? 'upstream_task_expired' : 'upstream_task_failed')
      : undefined;
    const artifact: FinishArtifact = {
      modality,
      ...(typeof firstAsset?.url === 'string' ? { url: firstAsset.url } : {}),
      ...(typeof firstAsset?.b64_json === 'string' ? { bytes: Uint8Array.from(Buffer.from(firstAsset.b64_json, 'base64')) } : {}),
      ...(typeof firstAsset?.content_type === 'string' ? { contentType: firstAsset.content_type } : {}),
      ...(failErr ?? {}),
    };
    await finish(db, order, state, id, services, artifact);
    return;
  }
  if (!['queued', 'running', 'pending', 'processing', 'submitted'].includes(state)) return;
  const normalizedState = state === 'queued' || state === 'pending' || state === 'submitted' ? 'queued' : 'running';

  // Keep a late task ID even if cancel raced the POST. Never revive a cancelled job.
  await db.query(`WITH locked AS (
    SELECT j.workspace_id, j.job_id FROM tv_jobs j JOIN tv_video_orders o USING (workspace_id,job_id)
    WHERE o.idempotency_key=$1 FOR UPDATE OF j
  ), changed AS (
    UPDATE tv_video_orders o SET task_id=$2, status=CASE WHEN o.status='cancelling' THEN o.status ELSE $3 END,
      inspect_at=now()+interval '2.5 seconds'
    FROM locked l WHERE o.workspace_id=l.workspace_id AND o.job_id=l.job_id AND o.idempotency_key=$1
      AND (o.status=$4 OR o.status='cancelling') AND (o.task_id IS NULL OR o.task_id=$2)
    RETURNING o.workspace_id,o.job_id
  )
  UPDATE tv_jobs j SET status='running' FROM changed c
    WHERE j.workspace_id=c.workspace_id AND j.job_id=c.job_id AND j.status='submitting'`,
    [order.idempotency_key, id, normalizedState, order.status]);
  if (services && !order.task_id) await advance(db, services.bus, order.workspaceId, order.run_id);
}

function parseRetryAfterSeconds(header: string | null, defaultSec = 4): number {
  if (!header) return defaultSec;
  const parsed = Number(header);
  if (Number.isFinite(parsed) && parsed > 0) return Math.min(30, Math.max(2, Math.ceil(parsed)));
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const delta = Math.ceil((dateMs - Date.now()) / 1000);
    if (delta > 0) return Math.min(30, Math.max(2, delta));
  }
  return defaultSec;
}

export interface Submission extends Ticket {
  orderSeq: string;
  body: string;
  batchId?: string;
  quoteId?: string;
  executionId?: string;
  authUserId?: string;
  retryReason?: 'user_confirmed_regenerate';
}

export interface SubmitOutcome {
  jobId: string;
  submitted: boolean;
  deduplicated?: boolean;
  rejected?: 'quote_invalid' | 'membership_revoked' | 'upstream_rejected';
  retryAfterSec?: number;
}

async function send(
  db: Pool,
  api: Amr,
  order: Order,
  body: string,
  services?: Services,
  modality: AmrMediaModality = 'video',
  plannedBodySha?: string,
): Promise<number | SubmitOutcome | undefined> {
  const response = await api.submit(order, order.idempotency_key, body, modality);
  if ([400, 401, 402, 403, 422].includes(response.status)) {
    const err = await readHttpError(response);
    await finish(db, order, 'failed', null, services, { modality, ...err });
    return services ? undefined : { jobId: order.job_id, submitted: false, rejected: 'upstream_rejected' };
  }
  if (response.status === 429) {
    const retry = response.headers.get('retry-after');
    if (services) {
      const err = await readHttpError(response, 'concurrency_limit_exceeded');
      if (!isRetryable429(err.errorCode)) {
        await finish(db, order, 'failed', null, services, { modality, ...err });
        return undefined;
      }
      const attempts = (await services.bus.bumpRetry429?.(order.workspaceId, order.job_id)) ?? 1;
      if (attempts > MAX_429_RETRIES) {
        await finish(db, order, 'failed', null, services, {
          modality,
          errorCode: err.errorCode ?? 'concurrency_limit_exceeded',
          errorMessage: err.errorMessage ?? 'Upstream rate/concurrency limit persisted after retries',
        });
        return undefined;
      }
      const seconds = parseRetryAfterSeconds(retry, Math.min(12, 3 + attempts));
      const delay = Math.max(1500, Math.ceil(seconds * 1000) + Math.floor(Math.random() * 500));
      const { workspaceId: ws, job_id: job } = order;
      const restoreSha = plannedBodySha ?? order.request_body_sha256;
      const next = await transaction(db, async cx => {
        const { rows: [row] } = await cx.query(`UPDATE tv_jobs SET status=CASE WHEN status='cancelling'
          THEN 'cancelled' ELSE 'queued' END WHERE workspace_id=$1 AND job_id=$2
          AND status IN ('submitting','cancelling') RETURNING status`, [ws, job]);
        if (row) {
          await cx.query(
            `UPDATE tv_video_orders SET status=$2, request_body_sha256=$4, inspect_at=now()+$3*interval '1 ms'
             WHERE idempotency_key=$1`,
            [order.idempotency_key, row.status, delay, restoreSha],
          );
        }
        return row?.status;
      });
      await services.bus.release(ws, job);
      await advance(db, services.bus, ws, order.run_id);
      if (next === 'queued') return delay;
      return undefined;
    }
    const retryAfterSec = parseRetryAfterSeconds(retry, 30);
    await response.body?.cancel();
    await transaction(db, async cx => {
      await cx.query(
        `UPDATE tv_video_orders SET status='failed' WHERE idempotency_key=$1 AND status='submitting'`,
        [order.idempotency_key],
      );
      await cx.query(
        `UPDATE tv_jobs SET status='queued' WHERE workspace_id=$1 AND job_id=$2 AND status='submitting'`,
        [order.workspaceId, order.job_id],
      );
    });
    return { jobId: order.job_id, submitted: false, retryAfterSec };
  }
  await persist(db, order, response, services, modality);
  return services ? undefined : { jobId: order.job_id, submitted: true };
}

// Low-level submission for previously persisted jobs. BullMQ tickets always use dispatch below.
export async function submitVideo(db: Pool, api: Amr, input: Submission): Promise<SubmitOutcome> {
  const { workspaceId: ws, jobId, orderSeq, body, batchId, quoteId, executionId, authUserId, retryReason } = input;
  const bodySha = digest(body);

  if (executionId || quoteId) {
    const quoteRes = await db.query<{
      auth_user_id: string | null;
      input_fingerprint: string | null;
      member_id: string;
    }>(
      `SELECT auth_user_id, input_fingerprint, member_id FROM tv_quote_confirmations
       WHERE workspace_id = $1
         AND ($2::text IS NULL OR execution_id = $2)
         AND ($3::text IS NULL OR quote_id = $3)
         AND revoked_at IS NULL AND expires_at > now()`,
      [ws, executionId ?? null, quoteId ?? null],
    );
    const quote = quoteRes.rows[0];
    if (!quote || (quote.input_fingerprint && quote.input_fingerprint !== bodySha)) {
      await db.query(
        `UPDATE tv_jobs SET status = 'failed', error_code = 'quote_invalid', error_message = 'Quote invalid or expired'
         WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
        [ws, jobId],
      );
      return { jobId, submitted: false, rejected: 'quote_invalid' };
    }
    const verifyUser = authUserId ?? quote.auth_user_id;
    if (verifyUser) {
      const liveActor = await api.membership(verifyUser, ws);
      if (!liveActor || !liveActor.writable || liveActor.memberId !== quote.member_id) {
        await db.query(
          `UPDATE tv_jobs SET status = 'failed', error_code = 'membership_revoked', error_message = 'Workspace write permission revoked'
           WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
          [ws, jobId],
        );
        return { jobId, submitted: false, rejected: 'membership_revoked' };
      }
    }
  } else if (authUserId) {
    const liveActor = await api.membership(authUserId, ws);
    if (!liveActor || !liveActor.writable) {
      await db.query(
        `UPDATE tv_jobs SET status = 'failed', error_code = 'membership_revoked', error_message = 'Workspace write permission revoked'
         WHERE workspace_id = $1 AND job_id = $2 AND status IN ('queued','submitting')`,
        [ws, jobId],
      );
      return { jobId, submitted: false, rejected: 'membership_revoked' };
    }
  }

  const key = orderKey(ws, jobId, orderSeq);
  const order = await transaction(db, async cx => {
    const result = await cx.query(`SELECT 1 FROM tv_jobs
      WHERE workspace_id=$1 AND job_id=$2 AND status IN ('queued','submitting') FOR UPDATE`, [ws, jobId]);
    if (!result.rowCount) return;
    const { rows } = await cx.query<Order>(`WITH inserted AS (
      INSERT INTO tv_video_orders(
        workspace_id, job_id, project_id, canvas_id, node_id, order_seq,
        idempotency_key, request_body_sha256, batch_id, quote_id, execution_id, retry_reason
      )
      SELECT j.workspace_id, j.job_id, r.project_id, r.canvas_id, j.node_id, $3,
             $4, $5, $6, $7, $8, $9
      FROM tv_jobs j
      JOIN tv_dag_runs r ON r.workspace_id = j.workspace_id AND r.run_id = j.run_id
      WHERE j.workspace_id=$1 AND j.job_id=$2
      ON CONFLICT DO NOTHING RETURNING *
    ) SELECT ${columns} FROM inserted o JOIN tv_jobs j USING (workspace_id,job_id) JOIN tv_dag_runs r USING (workspace_id,run_id)`,
    [ws, jobId, orderSeq, key, bodySha, batchId ?? null, quoteId ?? null, executionId ?? null, retryReason ?? null]);
    if (rows.length) await cx.query("UPDATE tv_jobs SET status='submitting' WHERE workspace_id=$1 AND job_id=$2", [ws, jobId]);
    return rows[0];
  });
  if (!order) return { jobId, submitted: false, deduplicated: true };
  const outcome = await send(db, api, order, body);
  return (outcome && typeof outcome === 'object') ? outcome : { jobId, submitted: true };
}

async function dispatchEditorStep(
  db: Pool,
  order: Order,
  step: Step,
  services: Services,
  sessionHash: string,
): Promise<void> {
  const { workspaceId: ws, job_id: jobId } = order;
  const projectId = order.project_id;
  const canvasId = order.canvas_id;
  if (!projectId || !canvasId || !step.editorInputs?.videoNodeIds?.length) {
    await finish(db, order, 'failed', null, services, {
      errorCode: 'invalid_editor_inputs',
      errorMessage: 'Editor node has no connected upstream video clips',
    });
    return;
  }

  const { rows: [canvasRow] } = await db.query<{ graph: { nodes?: CanvasNode[] } }>(
    `SELECT graph FROM tv_canvases WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3`,
    [ws, projectId, canvasId],
  );
  const nodeMap = new Map<string, CanvasNode>(
    (Array.isArray(canvasRow?.graph?.nodes) ? canvasRow.graph.nodes : []).map(n => [n.id, n]),
  );

  const clips: string[] = [];
  for (const vidNodeId of step.editorInputs.videoNodeIds) {
    const assetId = extractNodeAssetId(nodeMap.get(vidNodeId), 'video');
    if (!assetId) {
      await finish(db, order, 'failed', null, services, {
        errorCode: 'missing_upstream_clip',
        errorMessage: `Upstream video node "${vidNodeId}" has no generated MP4 output`,
      });
      return;
    }
    clips.push(normalizeGeneratedAssetId(assetId));
  }

  const audio: string[] = [];
  const voiceoverLines: string[] = [];
  for (const audNodeId of step.editorInputs.audioNodeIds) {
    const audNode = nodeMap.get(audNodeId);
    const assetId = extractNodeAssetId(audNode, 'audio');
    if (!assetId) {
      await finish(db, order, 'failed', null, services, {
        errorCode: 'missing_upstream_audio',
        errorMessage: `Upstream audio node "${audNodeId}" has no generated audio output`,
      });
      return;
    }
    audio.push(normalizeGeneratedAssetId(assetId));
    const audData = (audNode?.data ?? {}) as Record<string, unknown>;
    const line = (typeof audData.dialogueText === 'string' && audData.dialogueText.trim())
      || (typeof audData.prompt === 'string' && audData.prompt.trim())
      || '';
    if (line && String(audData.mode ?? '').toLowerCase() !== 'text-to-sfx') {
      voiceoverLines.push(line);
    }
  }

  const bgmAudio: string[] = [];
  for (const bgmNodeId of step.editorInputs.bgmNodeIds ?? []) {
    const assetId = extractNodeAssetId(nodeMap.get(bgmNodeId), 'audio');
    if (assetId) bgmAudio.push(normalizeGeneratedAssetId(assetId));
  }

  const mediaTaskId = `media:${jobId}`;
  const claimed = await transaction(db, async cx => {
    const result = await cx.query(`UPDATE tv_jobs SET status='running'
      WHERE workspace_id=$1 AND job_id=$2 AND status='queued' AND EXISTS (
        SELECT 1 FROM tv_auth_sessions WHERE workspace_id=$1 AND session_sha256=$3
          AND revoked_at IS NULL AND expires_at>now())
      RETURNING job_id`, [ws, jobId, sessionHash]);
    if (!result.rowCount) return false;
    const updated = await cx.query(
      `UPDATE tv_video_orders SET status='running', task_id=$2, inspect_at=now()+interval '10 minutes'
       WHERE idempotency_key=$1 AND status='queued' AND task_id IS NULL`,
      [order.idempotency_key, mediaTaskId],
    );
    if (!updated.rowCount) throw new Error('Editor order not claimable');
    return true;
  });

  if (!claimed) {
    const current = await db.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2', [ws, jobId]);
    if (current.rows[0]?.status === 'queued') {
      await finish(db, order, 'failed', null, services, {
        errorCode: 'session_revoked',
        errorMessage: 'Session expired before editor stitch dispatch',
      });
    } else {
      await services.bus.release(ws, jobId);
    }
    return;
  }

  // Release the AMR generation slot immediately — FFmpeg runs on tv-worker-media, not AMR.
  await services.bus.release(ws, jobId);

  try {
    if (!services.bus.enqueueMedia) {
      throw new Error('Media stitch queue unavailable');
    }
    await services.bus.enqueueMedia({
      kind: 'stitch',
      workspaceId: ws,
      projectId,
      canvasId,
      jobId,
      runId: order.run_id,
      orderSeq: order.order_seq,
      idempotencyKey: order.idempotency_key,
      canvasEditor: true,
      clips,
      audio,
      ...(bgmAudio.length ? { bgmAudio } : {}),
      ...(step.editorInputs.subtitles?.length ? { subtitles: step.editorInputs.subtitles } : {}),
      ...(voiceoverLines.length ? { voiceoverLines } : {}),
    });
    await advance(db, services.bus, ws, order.run_id);
  } catch (error) {
    order.status = 'running';
    await finish(db, order, 'failed', mediaTaskId, services, {
      errorCode: 'editor_enqueue_failed',
      errorMessage: error instanceof Error ? error.message : 'Failed to enqueue cloud editor stitch job',
    });
  }
}

export async function dispatch(db: Pool, api: Amr, services: Services, ticket: Ticket) {
  const { bus } = services;
  const { workspaceId: ws, jobId } = ticket;
  const { rows: [order] } = await db.query<Order & { node_id: string; wait: number }>(`
    SELECT ${columns}, extract(epoch from (o.inspect_at-now()))*1000 AS wait
    FROM tv_video_orders o JOIN tv_jobs j USING (workspace_id,job_id) JOIN tv_dag_runs r USING (workspace_id,run_id)
    WHERE o.workspace_id=$1 AND o.job_id=$2 AND j.status='queued' AND o.status='queued' AND o.task_id IS NULL`,
    [ws, jobId]);
  if (!order) return;
  if (order.wait > 0) return Math.ceil(order.wait);
  const plan = await bus.load(ws, order.run_id);
  const step = plan?.steps.find(s => s.nodeId === order.node_id);
  if (!plan || !step || digest(step.body) !== order.request_body_sha256) throw new Error('Invalid generation plan');
  const parents = await db.query(`SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2
    AND node_id=ANY($3) AND status='succeeded'`, [ws, order.run_id, step.parents]);
  if (parents.rowCount !== step.parents.length) return;

  // Reserve workspace concurrency slot BEFORE external identity/upload calls so queued jobs
  // do not stampede AMR identity or reference-upload endpoints while waiting for a slot.
  if (!await bus.reserve(ws, jobId)) return 2000 + Math.floor(Math.random() * 1000);

  const { rows: [session] } = await db.query(`SELECT auth_user_id,app_user_id FROM tv_auth_sessions
    WHERE session_sha256=$1 AND workspace_id=$2 AND revoked_at IS NULL AND expires_at>now()`, [plan.sessionHash, ws]);
  if (!session) {
    await finish(db, order, 'failed', null, services, {
      errorCode: 'session_revoked',
      errorMessage: 'Workspace login session expired or was revoked before dispatch',
    });
    return;
  }

  let actor: Awaited<ReturnType<Amr['membership']>>;
  try {
    actor = api.membershipStrict
      ? await api.membershipStrict(session.auth_user_id, ws)
      : await api.membership(session.auth_user_id, ws);
  } catch (error) {
    await bus.release(ws, jobId);
    if (error instanceof TransientAmrError) {
      return Math.max(2500, (error.retryAfterSec ?? 3) * 1000);
    }
    throw error;
  }

  if (!actor?.writable || actor.memberId !== order.memberId || actor.appUserId !== session.app_user_id ||
      actor.role !== order.role || actor.workspaceId !== ws) {
    await finish(db, order, 'failed', null, services, {
      errorCode: 'membership_revoked',
      errorMessage: 'Workspace write access is no longer valid for this job',
    });
    return;
  }

  if (step.modality === 'editor') {
    await dispatchEditorStep(db, order, step, services, plan.sessionHash);
    return;
  }

  const plannedBodySha = digest(step.body);
  let effectiveBody = step.body;
  try {
    const hydrated = await resolveHydratedBody(db, api, order, step, services);
    if (hydrated.error) {
      await finish(db, order, 'failed', null, services, {
        modality: step.modality ?? 'video',
        ...hydrated.error,
      });
      return;
    }
    effectiveBody = hydrated.body;
  } catch (error) {
    await bus.release(ws, jobId);
    if (error instanceof TransientAmrError) {
      return Math.max(2500, (error.retryAfterSec ?? 3) * 1000);
    }
    await finish(db, order, 'failed', null, services, {
      modality: step.modality ?? 'video',
      errorCode: 'reference_upload_failed',
      errorMessage: error instanceof Error ? error.message : 'Failed to upload upstream reference image to AMR',
    });
    return;
  }

  const effectiveSha = digest(effectiveBody);
  const claimed = await transaction(db, async cx => {
    const result = await cx.query(`UPDATE tv_jobs SET status='submitting'
      WHERE workspace_id=$1 AND job_id=$2 AND status='queued' AND EXISTS (
        SELECT 1 FROM tv_auth_sessions WHERE workspace_id=$1 AND session_sha256=$3
          AND revoked_at IS NULL AND expires_at>now())
      RETURNING job_id`, [ws, jobId, plan.sessionHash]);
    if (!result.rowCount) return false;
    const updated = await cx.query(`UPDATE tv_video_orders SET status='submitting', request_body_sha256=$2, inspect_at=now()+interval '30 seconds'
      WHERE idempotency_key=$1 AND status='queued' AND task_id IS NULL AND inspect_at<=now()`, [order.idempotency_key, effectiveSha]);
    if (!updated.rowCount) throw new Error('Order not claimable');
    return true;
  });
  if (!claimed) {
    // A duplicate delivery must not free a slot owned by an in-flight submission.
    const current = await db.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2', [ws, jobId]);
    if (current.rows[0]?.status === 'queued') {
      await finish(db, order, 'failed', null, services, {
        modality: step.modality ?? 'video',
        errorCode: 'session_revoked',
        errorMessage: 'Session expired before job claim',
      });
    } else if (!['submitting', 'running', 'cancelling'].includes(current.rows[0]?.status)) {
      await bus.release(ws, jobId);
    }
    return;
  }
  order.status = 'submitting';
  order.request_body_sha256 = effectiveSha;
  const delay = await send(db, api, order, effectiveBody, services, step.modality ?? 'video', plannedBodySha);
  return typeof delay === 'number' ? delay : undefined;
}

export async function inspectDue(db: Pool, api: Amr, services?: Services, pollOnly = false) {
  // Commit leases before network I/O. Queued jobs without an ID have never been dispatched.
  const { rows } = await db.query<Order>(`
    WITH due AS (
      SELECT idempotency_key FROM tv_video_orders
      WHERE status IN ('submitting','queued','running','cancelling') AND inspect_at<=now()
        AND (status<>'queued' OR task_id IS NOT NULL)
        AND (task_id IS NULL OR task_id NOT LIKE 'media:%')
        ${pollOnly ? 'AND task_id IS NOT NULL' : ''}
      ORDER BY inspect_at LIMIT 16 FOR UPDATE SKIP LOCKED
    )
    UPDATE tv_video_orders o SET inspect_at=now()+interval '30 seconds'
    FROM due,tv_jobs j,tv_dag_runs r WHERE o.idempotency_key=due.idempotency_key
      AND j.workspace_id=o.workspace_id AND j.job_id=o.job_id
      AND r.workspace_id=j.workspace_id AND r.run_id=j.run_id RETURNING ${columns}`);
  const results = await Promise.allSettled(rows.map(async order => {
    if (order.task_id?.startsWith('media:')) return;
    const modality = await resolveOrderModality(order, services);
    if (services) await services.bus.reserve(order.workspaceId, order.job_id);
    if (order.task_id && order.status === 'cancelling' && services) {
      // A cancellation transport error must not hide an already paid result.
      try {
        await services.media.cancel(order, order.task_id);
      } catch (error) {
        await persist(db, order, await api.inspect(order, order.task_id, modality), services, modality);
        throw error;
      }
    }
    const response = order.task_id ? await api.inspect(order, order.task_id, modality)
      : await api.receipt(order, order.idempotency_key, order.request_body_sha256, modality);
    await persist(db, order, response, services, modality);
  }));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return rows.length;
}
