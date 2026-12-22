import type { Pool } from 'pg';
import { sanitizeSafeText } from '../../../../../../packages/opentv-contracts/text-sanitize.ts';
import { digest, TransientAmrError, type Amr, type AmrMediaModality, type Attribution } from '../../auth/amr.ts';
import { resolveNodeOutputAssetId, writeTake, writeTextTake, type BlobInfo, type Media } from './media.ts';
import { orderKey, transaction, type Step, type StepModality } from './plan.ts';
import { advance, channel, type Ticket, type Transport } from './queue.ts';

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

export interface JobFailure {
  code: string;
  message?: string;
}

const columns = `o.*, o.workspace_id AS "workspaceId", j.run_id, j.node_id,
  j.amr_workspace_member_id AS "memberId", j.amr_workspace_role AS role`;

interface FinishArtifact {
  modality?: StepModality;
  url?: string;
  bytes?: Uint8Array;
  contentType?: string;
  outputText?: string;
}

const PRE_BILLING_429_CODES = new Set([
  'video_concurrency_limit_exceeded',
  'image_concurrency_limit_exceeded',
  'audio_concurrency_limit_exceeded',
  'concurrency_limit_exceeded',
  'rate_limit_exceeded',
  'too_many_requests',
  'quota_concurrency_limit',
]);

function normalizeFailure(failure?: JobFailure): { code: string | null; message: string | null } {
  if (!failure) return { code: null, message: null };
  const code = sanitizeSafeText(failure.code || 'GENERATION_FAILED').slice(0, 80) || 'GENERATION_FAILED';
  const message = failure.message ? sanitizeSafeText(failure.message).slice(0, 500) : null;
  return { code, message };
}

async function extractAmrError(response: Response): Promise<JobFailure> {
  const statusCode = `UPSTREAM_HTTP_${response.status}`;
  try {
    const text = await response.text();
    if (!text.trim()) return { code: statusCode, message: `Upstream media request rejected (HTTP ${response.status})` };
    try {
      const parsed = JSON.parse(text) as {
        code?: unknown;
        message?: unknown;
        detail?: unknown;
        error?: { code?: unknown; message?: unknown; type?: unknown } | string;
      };
      const rawCode =
        (typeof parsed.error === 'object' && parsed.error && typeof parsed.error.code === 'string' && parsed.error.code)
        || (typeof parsed.code === 'string' && parsed.code)
        || (typeof parsed.error === 'string' && parsed.error)
        || statusCode;
      const rawMsg =
        (typeof parsed.error === 'object' && parsed.error && typeof parsed.error.message === 'string' && parsed.error.message)
        || (typeof parsed.message === 'string' && parsed.message)
        || (typeof parsed.detail === 'string' && parsed.detail)
        || text.slice(0, 300);
      return {
        code: sanitizeSafeText(rawCode).slice(0, 80) || statusCode,
        message: sanitizeSafeText(rawMsg).slice(0, 500) || `HTTP ${response.status}`,
      };
    } catch {
      return { code: statusCode, message: sanitizeSafeText(text).slice(0, 500) || `HTTP ${response.status}` };
    }
  } catch {
    return { code: statusCode, message: `Upstream media request rejected (HTTP ${response.status})` };
  }
}

function extractPayloadFailure(payload: Record<string, unknown>, state: string): JobFailure {
  const errObj = payload.error && typeof payload.error === 'object'
    ? (payload.error as Record<string, unknown>)
    : undefined;
  const rawCode =
    (typeof errObj?.code === 'string' && errObj.code)
    || (typeof payload.error_code === 'string' && payload.error_code)
    || (typeof payload.code === 'string' && payload.code)
    || (state === 'expired' ? 'UPSTREAM_TASK_EXPIRED' : 'UPSTREAM_TASK_FAILED');
  const rawMsg =
    (typeof errObj?.message === 'string' && errObj.message)
    || (typeof payload.error === 'string' && payload.error)
    || (typeof payload.message === 'string' && payload.message)
    || (typeof payload.reason === 'string' && payload.reason)
    || `Upstream generation ${state}`;
  return {
    code: sanitizeSafeText(rawCode).slice(0, 80) || 'UPSTREAM_TASK_FAILED',
    message: sanitizeSafeText(rawMsg).slice(0, 500) || `Upstream generation ${state}`,
  };
}

async function resolveOrderModality(order: Order, services?: Services): Promise<StepModality> {
  if (!services || !order.node_id) return 'video';
  try {
    const plan = await services.bus.load(order.workspaceId, order.run_id);
    const step = plan?.steps.find(s => s.nodeId === order.node_id);
    return step?.modality ?? 'video';
  } catch {
    return 'video';
  }
}

async function loadCanvasGraph(
  db: Pool,
  ws: string,
  order: Order,
): Promise<{ projectId: string; canvasId: string; nodes: Map<string, Record<string, unknown>> } | null> {
  let projectId = order.project_id;
  let canvasId = order.canvas_id;
  if (!projectId || !canvasId) {
    const { rows } = await db.query<{ project_id: string; canvas_id: string }>(
      'SELECT project_id, canvas_id FROM tv_dag_runs WHERE workspace_id=$1 AND run_id=$2 LIMIT 1',
      [ws, order.run_id],
    );
    projectId = projectId ?? rows[0]?.project_id;
    canvasId = canvasId ?? rows[0]?.canvas_id;
  }
  if (!projectId || !canvasId) return null;
  const { rows } = await db.query<{ graph: { nodes?: Array<{ id?: string; data?: Record<string, unknown> }> } }>(
    'SELECT graph FROM tv_canvases WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3 LIMIT 1',
    [ws, projectId, canvasId],
  );
  const rawNodes = rows[0]?.graph?.nodes;
  if (!Array.isArray(rawNodes)) return null;
  const nodes = new Map<string, Record<string, unknown>>();
  for (const n of rawNodes) {
    if (typeof n?.id === 'string' && n.data && typeof n.data === 'object') {
      nodes.set(n.id, n.data);
    }
  }
  return { projectId, canvasId, nodes };
}

async function buildRuntimeMediaBody(
  db: Pool,
  api: Amr,
  services: Services,
  order: Order,
  step: Step,
): Promise<{ body: string } | { failure: JobFailure }> {
  const hasDynamic = Boolean(step.mediaInputs?.length);
  const hasStatic = Boolean(step.staticAssets?.length);
  if ((!hasDynamic && !hasStatic) || (step.modality !== 'image' && step.modality !== 'video')) {
    return { body: step.body };
  }
  if (!services.media.readAsset || typeof api.uploadMedia !== 'function') {
    return { body: step.body };
  }

  const canvas = await loadCanvasGraph(db, order.workspaceId, order);
  if (!canvas) {
    if (hasDynamic) {
      return {
        failure: {
          code: 'MISSING_UPSTREAM_CANVAS',
          message: 'Unable to resolve upstream canvas assets before generation dispatch.',
        },
      };
    }
    return { body: step.body };
  }

  const pendingAssets: Array<{ assetId: string; role: 'first_frame' | 'last_frame' | 'reference' | 'video_ref'; slot: string }> = [];
  const seenKey = new Set<string>();
  const addRef = (assetId: string, role: 'first_frame' | 'last_frame' | 'reference' | 'video_ref', slot: string) => {
    const key = `${role}:${assetId}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    pendingAssets.push({ assetId, role, slot });
  };

  for (const [idx, input] of (step.mediaInputs ?? []).entries()) {
    const srcData = canvas.nodes.get(input.sourceNodeId);
    const resolved = resolveNodeOutputAssetId(srcData);
    if (!resolved) {
      return {
        failure: {
          code: 'MISSING_UPSTREAM_ASSET',
          message: `Upstream node "${input.sourceNodeId}" has no generated media asset for "${input.role}".`,
        },
      };
    }
    addRef(resolved.assetId, input.role, `edge-${idx}-${input.role}`);
  }
  for (const [idx, item] of (step.staticAssets ?? []).entries()) {
    addRef(item.assetId, item.role, `static-${idx}-${item.role}`);
  }

  if (pendingAssets.length === 0) return { body: step.body };

  const uploadedImageIds: string[] = [];
  const uploadedVideoImages: Array<{ asset_id: string; role: string }> = [];
  const uploadedVideos: Array<{ asset_id: string; role: string }> = [];

  for (const ref of pendingAssets) {
    const assetData = await services.media.readAsset(db, order.workspaceId, canvas.projectId, ref.assetId);
    if (!assetData) {
      return {
        failure: {
          code: 'UPSTREAM_ASSET_NOT_FOUND',
          message: `Referenced asset "${ref.assetId}" was not found in project storage.`,
        },
      };
    }
    const amrAssetId = await api.uploadMedia(
      order,
      assetData.bytes,
      assetData.contentType,
      `${order.idempotency_key}:${ref.slot}:${ref.assetId}`,
    );
    if (step.modality === 'image') {
      if (ref.role !== 'video_ref') uploadedImageIds.push(amrAssetId);
    } else if (ref.role === 'video_ref') {
      uploadedVideos.push({ asset_id: amrAssetId, role: 'reference' });
    } else {
      uploadedVideoImages.push({ asset_id: amrAssetId, role: ref.role });
    }
  }

  const parsed = JSON.parse(step.body) as Record<string, unknown>;
  if (step.modality === 'image' && uploadedImageIds.length > 0) {
    parsed.images = uploadedImageIds;
  } else if (step.modality === 'video') {
    if (uploadedVideoImages.length > 0) parsed.images = uploadedVideoImages;
    if (uploadedVideos.length > 0) parsed.videos = uploadedVideos;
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
  failure?: JobFailure,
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
  if (state === 'succeeded' && services && modality !== 'text' && modality !== 'editor') {
    if (artifact?.bytes && services.media.saveBytes) {
      blob = await services.media.saveBytes(order, artifact.bytes, artifact.contentType ?? (modality === 'audio' ? 'audio/mpeg' : 'image/png'));
    } else if (artifact?.url && services.media.saveUrl) {
      blob = await services.media.saveUrl(order, artifact.url, artifact.contentType ?? (modality === 'audio' ? 'audio/mpeg' : 'image/png'));
    } else if (task && modality === 'video') {
      blob = await services.media.save(order, task);
    }
  }
  const { code: errCode, message: errMsg } = state === 'failed'
    ? normalizeFailure(failure ?? { code: 'GENERATION_FAILED' })
    : { code: null, message: null };
  let updatedCanvas: { projectId: string; canvasId: string } | undefined;
  const changed = await transaction(db, async cx => {
    const { rows: [current] } = await cx.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2 FOR UPDATE', [ws, job]);
    if (order.status === 'queued' && !order.task_id && current.status !== 'queued') return false;
    const result = await cx.query(`UPDATE tv_video_orders SET status=$2, task_id=$3
      WHERE idempotency_key=$1 AND status IN ('submitting','running','queued','cancelling')
      AND (task_id IS NULL OR task_id=$3) RETURNING status`, [order.idempotency_key, state, task]);
    if (!result.rowCount) return false;
    await cx.query(
      'UPDATE tv_jobs SET status=$3, error_code=$4, error_message=$5 WHERE workspace_id=$1 AND job_id=$2',
      [ws, job, state, errCode, errMsg],
    );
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
      const failure = await extractAmrError(response);
      await finish(db, order, 'failed', order.task_id, services, { modality }, failure);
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
    const artifact: FinishArtifact = {
      modality,
      ...(typeof firstAsset?.url === 'string' ? { url: firstAsset.url } : {}),
      ...(typeof firstAsset?.b64_json === 'string' ? { bytes: Uint8Array.from(Buffer.from(firstAsset.b64_json, 'base64')) } : {}),
      ...(typeof firstAsset?.content_type === 'string' ? { contentType: firstAsset.content_type } : {}),
    };
    const failure = state === 'failed' ? extractPayloadFailure(payload, status ?? state) : undefined;
    await finish(db, order, state, id, services, artifact, failure);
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

function parseRetryAfterSeconds(header: string | null): number {
  if (!header) return 30;
  const parsed = Number(header);
  if (Number.isFinite(parsed) && parsed > 0) return Math.min(300, Math.max(5, Math.ceil(parsed)));
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const delta = Math.ceil((dateMs - Date.now()) / 1000);
    if (delta > 0) return Math.min(300, Math.max(5, delta));
  }
  return 30;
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
): Promise<number | SubmitOutcome | undefined> {
  const response = await api.submit(order, order.idempotency_key, body, modality);
  if ([400, 401, 402, 403, 422].includes(response.status)) {
    const failure = await extractAmrError(response);
    await finish(db, order, 'failed', null, services, { modality }, failure);
    return services ? undefined : { jobId: order.job_id, submitted: false, rejected: 'upstream_rejected' };
  }
  if (response.status === 429) {
    const retry = response.headers.get('retry-after');
    if (services) {
      let data: { error?: { code?: string }; code?: string } | undefined;
      try {
        data = await response.json();
      } catch {
        // empty or non-JSON 429 body
      }
      const code = String(data?.error?.code ?? data?.code ?? '').trim().toLowerCase();
      // Support pre-billing concurrency/rate-limit backoff across all modalities (OPEND-8353).
      const isRetryable429 = PRE_BILLING_429_CODES.has(code) || !order.task_id;
      if (!isRetryable429) return undefined;
      const seconds = Number(retry) || (Date.parse(retry ?? '') - Date.now()) / 1000 || 5;
      const delay = Math.min(60_000, Math.max(1500, Math.ceil(seconds * 1000)));
      const { workspaceId: ws, job_id: job } = order;
      const next = await transaction(db, async cx => {
        const { rows: [row] } = await cx.query(`UPDATE tv_jobs SET status=CASE WHEN status='cancelling'
          THEN 'cancelled' ELSE 'queued' END WHERE workspace_id=$1 AND job_id=$2
          AND status IN ('submitting','cancelling') RETURNING status`, [ws, job]);
        if (row) await cx.query(`UPDATE tv_video_orders SET status=$2,inspect_at=now()+$3*interval '1 ms'
          WHERE idempotency_key=$1`, [order.idempotency_key, row.status, delay]);
        return row?.status;
      });
      await services.bus.release(ws, job);
      if (next === 'cancelled') {
        await advance(db, services.bus, ws, order.run_id);
        return undefined;
      }
      if (next === 'queued') return delay;
      return undefined;
    }
    const retryAfterSec = parseRetryAfterSeconds(retry);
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
        `UPDATE tv_jobs SET status = 'failed', error_code = 'QUOTE_INVALID', error_message = 'Quote confirmation invalid or expired'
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
          `UPDATE tv_jobs SET status = 'failed', error_code = 'MEMBERSHIP_REVOKED', error_message = 'Workspace membership revoked or read-only'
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
        `UPDATE tv_jobs SET status = 'failed', error_code = 'MEMBERSHIP_REVOKED', error_message = 'Workspace membership revoked or read-only'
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
    ) SELECT ${columns} FROM inserted o JOIN tv_jobs j USING (workspace_id,job_id)`,
    [ws, jobId, orderSeq, key, bodySha, batchId ?? null, quoteId ?? null, executionId ?? null, retryReason ?? null]);
    if (rows.length) await cx.query("UPDATE tv_jobs SET status='submitting' WHERE workspace_id=$1 AND job_id=$2", [ws, jobId]);
    return rows[0];
  });
  if (!order) return { jobId, submitted: false, deduplicated: true };
  const outcome = await send(db, api, order, body);
  return (outcome && typeof outcome === 'object') ? outcome : { jobId, submitted: true };
}

async function dispatchEditorStitch(
  db: Pool,
  services: Services,
  order: Order,
  step: Step,
): Promise<void> {
  const { workspaceId: ws, job_id: jobId } = order;
  const canvas = await loadCanvasGraph(db, ws, order);
  if (!canvas) {
    await finish(db, order, 'failed', null, services, { modality: 'editor' }, {
      code: 'EDITOR_CANVAS_NOT_FOUND',
      message: 'Canvas not found when preparing final editor stitch.',
    });
    return;
  }
  const editorInputs = step.editorInputs ?? { videoNodeIds: [], audioNodeIds: [] };
  const clips: string[] = [];
  const missingVideoIds: string[] = [];
  for (const vidNodeId of editorInputs.videoNodeIds) {
    const resolved = resolveNodeOutputAssetId(canvas.nodes.get(vidNodeId));
    if (resolved) clips.push(resolved.assetId);
    else missingVideoIds.push(vidNodeId);
  }
  const audio: string[] = [];
  const missingAudioIds: string[] = [];
  for (const audNodeId of editorInputs.audioNodeIds) {
    const resolved = resolveNodeOutputAssetId(canvas.nodes.get(audNodeId));
    if (resolved) audio.push(resolved.assetId);
    else missingAudioIds.push(audNodeId);
  }
  if (missingVideoIds.length > 0 || missingAudioIds.length > 0) {
    const missing = [...missingVideoIds, ...missingAudioIds];
    await finish(db, order, 'failed', null, services, { modality: 'editor' }, {
      code: 'EDITOR_MISSING_UPSTREAM_MEDIA',
      message: `Wired upstream media asset(s) missing for final stitch: ${missing.join(', ')}`,
    });
    return;
  }
  if (clips.length === 0) {
    await finish(db, order, 'failed', null, services, { modality: 'editor' }, {
      code: 'EDITOR_NO_VIDEO_CLIPS',
      message: 'No upstream video clips are available for final stitch.',
    });
    return;
  }
  if (typeof services.bus.enqueueMedia !== 'function') {
    await finish(db, order, 'failed', null, services, { modality: 'editor' }, {
      code: 'MEDIA_WORKER_UNAVAILABLE',
      message: 'Cloud media stitch queue is not configured.',
    });
    return;
  }
  const mediaTaskId = `media:${jobId}`;
  await transaction(db, async cx => {
    await cx.query(
      `UPDATE tv_video_orders SET status='running', task_id=$2, inspect_at=now()+interval '10 minutes'
       WHERE idempotency_key=$1`,
      [order.idempotency_key, mediaTaskId],
    );
    // Keep tv_jobs in 'queued' so tv-worker-media's claim() transitions it cleanly to 'running'.
    await cx.query(
      `UPDATE tv_jobs SET status='queued' WHERE workspace_id=$1 AND job_id=$2 AND status='submitting'`,
      [ws, jobId],
    );
  });
  await services.bus.release(ws, jobId);
  try {
    await services.bus.enqueueMedia({
      kind: 'stitch',
      workspaceId: ws,
      projectId: canvas.projectId,
      jobId,
      canvasId: canvas.canvasId,
      nodeId: order.node_id,
      runId: order.run_id,
      orderSeq: order.order_seq,
      writeToCanvas: true,
      clips,
      audio,
      subtitles: editorInputs.subtitles ?? [],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to enqueue media stitch job';
    await finish(db, order, 'failed', mediaTaskId, services, { modality: 'editor' }, {
      code: 'MEDIA_STITCH_ENQUEUE_FAILED',
      message: msg,
    });
  }
}

export async function dispatch(db: Pool, api: Amr, services: Services, ticket: Ticket) {
  const { bus } = services;
  const { workspaceId: ws, jobId } = ticket;
  const { rows: [order] } = await db.query<Order & { node_id: string; wait: number }>(`
    SELECT ${columns}, j.node_id, extract(epoch from (o.inspect_at-now()))*1000 AS wait
    FROM tv_video_orders o JOIN tv_jobs j USING (workspace_id,job_id)
    WHERE o.workspace_id=$1 AND o.job_id=$2 AND j.status='queued' AND o.status='queued' AND o.task_id IS NULL`,
    [ws, jobId]);
  if (!order) return;
  if (order.wait > 0) return Math.ceil(order.wait);
  const plan = await bus.load(ws, order.run_id);
  const step = plan?.steps.find(s => s.nodeId === order.node_id);
  if (!plan || !step || digest(step.body) !== order.request_body_sha256) throw new Error('Invalid generation plan');
  if (step.parents.length > 0) {
    const parents = await db.query(`SELECT 1 FROM tv_jobs WHERE workspace_id=$1 AND run_id=$2
      AND node_id=ANY($3) GROUP BY node_id
      HAVING bool_or(status='succeeded')
        AND NOT bool_or(status IN ('queued','submitting','running','cancelling'))`,
      [ws, order.run_id, step.parents]);
    if (parents.rowCount !== step.parents.length) return;
  }

  // Reserve a workspace concurrency slot BEFORE calling AMR identity/upload/submit (OPEND-8353).
  // Jobs beyond the slot limit cleanly yield back to BullMQ delayed queue without stampeding AMR.
  if (!await bus.reserve(ws, jobId)) return 2500;

  let actor: Awaited<ReturnType<Amr['membership']>> | null = null;
  let session: { auth_user_id: string; app_user_id: string } | undefined;
  try {
    const res = await db.query<{ auth_user_id: string; app_user_id: string }>(
      `SELECT auth_user_id,app_user_id FROM tv_auth_sessions
       WHERE session_sha256=$1 AND workspace_id=$2 AND revoked_at IS NULL AND expires_at>now()`,
      [plan.sessionHash, ws],
    );
    session = res.rows[0];
    actor = session ? await api.membership(session.auth_user_id, ws) : null;
  } catch (err) {
    // Transient AMR identity 429/5xx or network timeout must back off and retry, never kill the DAG.
    await bus.release(ws, jobId);
    if (err instanceof TransientAmrError || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.name === 'TypeError'))) {
      return 2500;
    }
    throw err;
  }

  if (!session || !actor?.writable || actor.memberId !== order.memberId || actor.appUserId !== session.app_user_id ||
      actor.role !== order.role || actor.workspaceId !== ws) {
    await finish(db, order, 'failed', null, services, { modality: step.modality }, {
      code: !session ? 'SESSION_EXPIRED' : 'MEMBERSHIP_REVOKED',
      message: !session
        ? 'Session expired or revoked before job dispatch.'
        : 'Workspace membership revoked or read-only.',
    });
    return;
  }

  const claimed = await transaction(db, async cx => {
    const result = await cx.query(`UPDATE tv_jobs SET status='submitting'
      WHERE workspace_id=$1 AND job_id=$2 AND status='queued' AND EXISTS (
        SELECT 1 FROM tv_auth_sessions WHERE workspace_id=$1 AND session_sha256=$3
          AND revoked_at IS NULL AND expires_at>now())
      RETURNING job_id`, [ws, jobId, plan.sessionHash]);
    if (!result.rowCount) return false;
    const updated = await cx.query(`UPDATE tv_video_orders SET status='submitting',inspect_at=now()+interval '30 seconds'
      WHERE idempotency_key=$1 AND status='queued' AND task_id IS NULL AND inspect_at<=now()`, [order.idempotency_key]);
    if (!updated.rowCount) throw new Error('Order not claimable');
    return true;
  });
  if (!claimed) {
    // A duplicate delivery must not free a slot owned by an in-flight submission.
    const current = await db.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2', [ws, jobId]);
    if (current.rows[0]?.status === 'queued') {
      await finish(db, order, 'failed', null, services, { modality: step.modality }, {
        code: 'SESSION_EXPIRED',
        message: 'Session expired while claiming generation job.',
      });
    } else if (!['submitting', 'running', 'cancelling'].includes(current.rows[0]?.status)) {
      await bus.release(ws, jobId);
    }
    return;
  }
  order.status = 'submitting';

  if (step.modality === 'editor') {
    await dispatchEditorStitch(db, services, order, step);
    return;
  }

  let outgoingBody = step.body;
  try {
    const resolved = await buildRuntimeMediaBody(db, api, services, order, step);
    if ('failure' in resolved) {
      await finish(db, order, 'failed', null, services, { modality: step.modality }, resolved.failure);
      return;
    }
    outgoingBody = resolved.body;
  } catch (err) {
    if (
      err instanceof TransientAmrError
      || (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.name === 'TypeError'))
    ) {
      // Pre-submission media upload hiccup: safely requeue without billing.
      await transaction(db, async cx => {
        await cx.query(`UPDATE tv_jobs SET status='queued' WHERE workspace_id=$1 AND job_id=$2 AND status='submitting'`, [ws, jobId]);
        await cx.query(`UPDATE tv_video_orders SET status='queued', inspect_at=now()+interval '3 seconds' WHERE idempotency_key=$1 AND status='submitting' AND task_id IS NULL`, [order.idempotency_key]);
      });
      await bus.release(ws, jobId);
      return 3000;
    }
    const msg = err instanceof Error ? err.message : 'Failed to upload upstream reference media';
    await finish(db, order, 'failed', null, services, { modality: step.modality }, {
      code: 'UPSTREAM_MEDIA_UPLOAD_FAILED',
      message: msg,
    });
    return;
  }

  const delay = await send(db, api, order, outgoingBody, services, (step.modality ?? 'video') as AmrMediaModality);
  return typeof delay === 'number' ? delay : undefined;
}

export async function inspectDue(db: Pool, api: Amr, services?: Services, pollOnly = false) {
  // Commit leases before network I/O. Queued jobs without an ID have never been dispatched.
  // Skip media-worker-owned editor stitch orders (task_id LIKE 'media:%').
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
    FROM due,tv_jobs j WHERE o.idempotency_key=due.idempotency_key
      AND j.workspace_id=o.workspace_id AND j.job_id=o.job_id RETURNING ${columns}`);
  const results = await Promise.allSettled(rows.map(async order => {
    const modality = await resolveOrderModality(order, services);
    if (modality === 'editor') return;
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
