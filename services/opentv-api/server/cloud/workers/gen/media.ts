import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { Pool, PoolClient } from 'pg';
import { standaloneApiPrefix } from '../../../../../../packages/opentv-shared/api-prefix.ts';
import type { Attribution } from '../../auth/amr.ts';
import { normalizeGeneratedAssetId } from '../../routes/assets/media.ts';
import { blobKey, type Storage } from '../../storage/index.ts';
import { checkSize, resolvePublicUrl } from '../../../remake/url-ingest.ts';

export interface BlobInfo {
  sha: string;
  size: number;
}

export interface ProjectAssetData {
  bytes: Uint8Array;
  mimeType: string;
}

export interface Media {
  cancel(actor: Attribution, taskId: string): Promise<void>;
  save(actor: Attribution, taskId: string): Promise<BlobInfo>;
  saveUrl?(actor: Attribution, url: string, contentType: string): Promise<BlobInfo>;
  saveBytes?(actor: Attribution, bytes: Uint8Array, contentType: string): Promise<BlobInfo>;
  readAsset?(db: Pool, workspaceId: string, projectId: string, assetId: string): Promise<ProjectAssetData | null>;
}

const MAX_REF_IMAGE_BYTES = 20 * 1024 * 1024;

export function detectImageMime(bytes: Uint8Array, assetId = ''): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  const ext = extname(assetId).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

// Use a new request with pinned public DNS and no upstream headers.
async function download(location: string, signal: AbortSignal): Promise<import('node:stream').Readable> {
  const { url, address } = await resolvePublicUrl(location);
  if (url.protocol !== 'https:') throw new Error('Invalid content redirect');
  return new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(url, { signal, agent: false, family: address.includes(':') ? 6 : 4,
      lookup: (_host, _opts, done) => done(null, address, address.includes(':') ? 6 : 4) },
    response => {
      if (response.statusCode === 200) resolve(response);
      else {
        response.destroy();
        reject(new Error('Media download failed'));
      }
    }).on('error', reject);
  });
}

async function collectBounded(stream: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new Error('Reference asset exceeds size limit');
    chunks.push(Buffer.from(chunk));
  }
  return new Uint8Array(Buffer.concat(chunks, total));
}

export function media(env: NodeJS.ProcessEnv, store: Storage, request = fetch, external = download): Media {
  function call(actor: Attribution, id: string, action: 'cancel' | 'content', signal: AbortSignal) {
    const path = standaloneApiPrefix + '/v1/media/videos/tasks/' + encodeURIComponent(id) + '/' + action;
    return request(new URL(path, env.AMR_API_INTERNAL_URL), {
      method: action === 'cancel' ? 'POST' : 'GET', redirect: 'manual', signal,
      headers: {
        'x-internal-token': env.AMR_INTERNAL_TOKEN!,
        'x-workspace-team-id': actor.workspaceId,
        'x-workspace-member-id': actor.memberId,
        'x-workspace-role': actor.role,
      },
    });
  }
  async function streamToStore(actor: Attribution, body: AsyncIterable<Uint8Array>, contentType: string, signal: AbortSignal): Promise<BlobInfo> {
    const dir = await mkdtemp(join(tmpdir(), 'opentv-gen-'));
    const file = join(dir, 'asset');
    try {
      const hash = createHash('sha256');
      let size = 0;
      await pipeline(body, async function* (chunks) {
        for await (const chunk of chunks) {
          checkSize(size += chunk.length);
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(file, { flags: 'wx' }), { signal });
      if (!size) throw new Error('Empty media content');
      const sha = hash.digest('hex');
      await store.client.send(new PutObjectCommand({
        Bucket: env.S3_BUCKET, Key: blobKey(actor.workspaceId, sha), Body: createReadStream(file),
        ContentLength: size, ContentType: contentType,
      }), { abortSignal: signal });
      return { sha, size };
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }
  return {
    async cancel(actor, taskId) {
      const result = await call(actor, taskId, 'cancel', AbortSignal.timeout(5000));
      // Only the subsequent task inspection can confirm cancellation.
      await result.body?.cancel();
    },
    async save(actor, taskId) {
      const signal = AbortSignal.timeout(120000);
      const response = await call(actor, taskId, 'content', signal);
      const redirect = response.headers.get('location');
      if (response.status !== 200) await response.body?.cancel();
      const body = response.status === 302 && redirect ? await external(redirect, signal) : response.body;
      if (!body || ![200, 302].includes(response.status) || (response.status === 302 && !redirect)) {
        throw new Error('Missing video content');
      }
      return streamToStore(actor, body as AsyncIterable<Uint8Array>, 'video/mp4', signal);
    },
    async saveUrl(actor, location, contentType) {
      const signal = AbortSignal.timeout(120000);
      const body = await external(location, signal);
      return streamToStore(actor, body as AsyncIterable<Uint8Array>, contentType, signal);
    },
    async saveBytes(actor, bytes, contentType) {
      const signal = AbortSignal.timeout(60000);
      checkSize(bytes.byteLength);
      if (!bytes.byteLength) throw new Error('Empty media content');
      const sha = createHash('sha256').update(bytes).digest('hex');
      await store.client.send(new PutObjectCommand({
        Bucket: env.S3_BUCKET, Key: blobKey(actor.workspaceId, sha), Body: bytes,
        ContentLength: bytes.byteLength, ContentType: contentType,
      }), { abortSignal: signal });
      return { sha, size: bytes.byteLength };
    },
    async readAsset(db, workspaceId, projectId, assetId) {
      const trimmed = assetId.trim();
      if (!trimmed) return null;
      const normalized = normalizeGeneratedAssetId(trimmed);
      const { rows } = await db.query<{ blob_sha256: string | null; remote_cdn_url: string | null }>(
        `SELECT blob_sha256, remote_cdn_url, (asset_id = $3) AS exact
         FROM tv_project_assets
         WHERE workspace_id = $1 AND project_id = $2 AND (asset_id = $3 OR asset_id = $4)
         ORDER BY exact DESC LIMIT 1`,
        [workspaceId, projectId, trimmed, normalized],
      );
      const row = rows[0];
      if (!row) return null;
      const signal = AbortSignal.timeout(60000);
      if (row.blob_sha256) {
        const res = await store.client.send(new GetObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: blobKey(workspaceId, row.blob_sha256),
        }), { abortSignal: signal });
        if (!res.Body) return null;
        const bytes = await collectBounded(res.Body.transformToWebStream() as AsyncIterable<Uint8Array>, MAX_REF_IMAGE_BYTES);
        if (!bytes.byteLength) return null;
        return { bytes, mimeType: detectImageMime(bytes, trimmed) };
      }
      if (row.remote_cdn_url) {
        const parsed = URL.parse(row.remote_cdn_url);
        if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
        const stream = await external(parsed.href, signal);
        const bytes = await collectBounded(stream as AsyncIterable<Uint8Array>, MAX_REF_IMAGE_BYTES);
        if (!bytes.byteLength) return null;
        return { bytes, mimeType: detectImageMime(bytes, trimmed) };
      }
      return null;
    },
  };
}

export async function writeTake(
  cx: PoolClient,
  ws: string,
  job: string,
  seq: string,
  blob?: BlobInfo,
  kind: 'video' | 'image' | 'audio' = 'video',
): Promise<{ projectId: string; canvasId: string }> {
  const { rows: [row] } = await cx.query(`SELECT r.project_id, r.canvas_id, j.node_id
    FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id)
    WHERE j.workspace_id=$1 AND j.job_id=$2`, [ws, job]);
  const { project_id: project, canvas_id: canvas, node_id: node } = row;
  if (blob) {
    await cx.query(`INSERT INTO tv_workspace_blobs(workspace_id,sha256,s3_key,size_bytes)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [ws, blob.sha, blobKey(ws, blob.sha), blob.size]);
    await cx.query(`INSERT INTO tv_project_assets(workspace_id,project_id,asset_id,blob_sha256)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [ws, project, job, blob.sha]);
  }
  const createdAt = new Date().toISOString();
  const ext = kind === 'image' ? '.png' : kind === 'audio' ? '.mp3' : '.mp4';
  const take = { id: job, createdAt, orderSeq: seq, outputAssets: [
    { id: job, kind, name: job + ext, relativePath: job + ext, createdAt },
  ] };
  // Patch the locked JSONB value in SQL. Do not round-trip unrelated bigint fields through JS.
  await cx.query(`WITH target AS (
    SELECT (n.idx-1)::text AS idx, n.item->'data' AS data,
      COALESCE(n.item->'data'->'takes', n.item->'data'->'takeHistory', '[]'::jsonb) AS history
    FROM tv_canvases c, jsonb_array_elements(c.graph->'nodes') WITH ORDINALITY n(item,idx)
    WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3 AND n.item->>'id'=$4 FOR UPDATE OF c
  )
  UPDATE tv_canvases c SET graph=jsonb_set(c.graph, ARRAY['nodes',t.idx,'data'],
    t.data || jsonb_build_object('takes', t.history || $5::jsonb, 'takeHistory', t.history || $5::jsonb)
    || CASE WHEN $6::bigint >= COALESCE((t.data->>'activeOrderSeq')::bigint,0) THEN
       jsonb_build_object('activeOrderSeq',$6::bigint,'activeTakeIndex',jsonb_array_length(t.history),
         'outputAssets',$5::jsonb->'outputAssets','lastJobId',$7::text,'status','completed')
       ELSE '{}'::jsonb END)
    FROM target t WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.canvas_id=$3`,
    [ws, project, canvas, node, take, seq, job]);
  return { projectId: project, canvasId: canvas };
}

export async function writeTextTake(
  cx: PoolClient,
  ws: string,
  job: string,
  seq: string,
  outputText: string,
): Promise<{ projectId: string; canvasId: string }> {
  const { rows: [row] } = await cx.query(`SELECT r.project_id, r.canvas_id, j.node_id
    FROM tv_jobs j JOIN tv_dag_runs r USING (workspace_id, run_id)
    WHERE j.workspace_id=$1 AND j.job_id=$2`, [ws, job]);
  const { project_id: project, canvas_id: canvas, node_id: node } = row;
  await cx.query(`WITH target AS (
    SELECT (n.idx-1)::text AS idx, n.item->'data' AS data
    FROM tv_canvases c, jsonb_array_elements(c.graph->'nodes') WITH ORDINALITY n(item,idx)
    WHERE workspace_id=$1 AND project_id=$2 AND canvas_id=$3 AND n.item->>'id'=$4 FOR UPDATE OF c
  )
  UPDATE tv_canvases c SET graph=jsonb_set(c.graph, ARRAY['nodes',t.idx,'data'],
    t.data || jsonb_build_object('outputText', $5::text, 'activeOrderSeq', $6::bigint, 'lastJobId', $7::text, 'status', 'completed'))
    FROM target t WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.canvas_id=$3`,
    [ws, project, canvas, node, outputText, seq, job]);
  return { projectId: project, canvasId: canvas };
}
