import type { Context } from 'hono';
import type { Pool } from 'pg';
import type { CloudEnv } from '../../auth/session.ts';
import { blobKey, type Storage } from '../../storage/index.ts';

// Only assets(db, storage) receives the store in the fixed route registry.
// Scope the sibling project/material file handlers to that same application pool.
export const stores = new WeakMap<Pool, Storage>();

export type Media = { blob_sha256: string | null; remote_cdn_url?: string | null; size_bytes?: string };

function remote(media: Media) {
  const url = media.remote_cdn_url && URL.parse(media.remote_cdn_url);
  return url && url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

export async function signed(store: Storage, workspace: string, media: Media) {
  const url = media.blob_sha256 ? await store.signGet(blobKey(workspace, media.blob_sha256)) : remote(media);
  if (!url) return;
  const seconds = media.blob_sha256 ? Number(new URL(url).searchParams.get('X-Amz-Expires')) : 900;
  return { url, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() };
}

export async function file(c: Context<CloudEnv>, db: Pool, media?: Media) {
  if (!media) return c.body(null, 404);
  const workspace = c.get('actor').workspaceId;
  const store = stores.get(db);
  if (!store) throw new Error('Missing application storage');
  // Hono dispatches HEAD through GET. A CDN-only row denotes an available
  // catalog reference. Do not turn existence checks into server-side URL fetches.
  if (c.req.method === 'HEAD') {
    if (!media.blob_sha256) return c.body(null, remote(media) ? 200 : 404);
    if (!await store.exists(blobKey(workspace, media.blob_sha256))) return c.body(null, 404);
    if (media.size_bytes) c.header('Content-Length', media.size_bytes);
    c.header('Content-Type', 'application/octet-stream');
    return c.body(null, 200);
  }
  const target = await signed(store, workspace, media);
  return target ? c.redirect(target.url) : c.body(null, 404);
}

const internalProjectId = 'adapt-studio';
const generatedAssetExtRe = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(?:mp4|png|jpe?g|webp|mp3|wav|m4a)$/i;

export function normalizeGeneratedAssetId(assetId: string) {
  return assetId.replace(generatedAssetExtRe, '$1');
}

export async function assetFile(c: Context<CloudEnv>, db: Pool, project: string, asset?: string) {
  if (!asset || project === internalProjectId) return c.body(null, 404);
  const normalized = normalizeGeneratedAssetId(asset);
  const { rows } = await db.query<Media & { exact?: boolean }>(`SELECT a.blob_sha256, a.remote_cdn_url, b.size_bytes::text,
      (a.asset_id = $3) AS exact
    FROM tv_project_assets a LEFT JOIN tv_workspace_blobs b
    ON b.workspace_id = a.workspace_id AND b.sha256 = a.blob_sha256
    WHERE a.workspace_id = $1 AND a.project_id = $2 AND (a.asset_id = $3 OR a.asset_id = $4)
    ORDER BY exact DESC LIMIT 1`, [c.get('actor').workspaceId, project, asset, normalized]);
  return file(c, db, rows[0]);
}

export async function listAssets(db: Pool, workspace: string, project?: string) {
  if (project === internalProjectId) return [];
  const { rows } = await db.query(`SELECT a.project_id AS "projectId", p.title AS "projectName",
    a.asset_id AS "assetId", a.blob_sha256 AS "blobSha256", a.remote_cdn_url AS "remoteCdnUrl",
    b.size_bytes::text AS "sizeBytes", p.created_at AS "createdAt"
    FROM tv_project_assets a
    JOIN tv_projects p ON p.workspace_id = a.workspace_id AND p.project_id = a.project_id
    LEFT JOIN tv_workspace_blobs b ON b.workspace_id = a.workspace_id AND b.sha256 = a.blob_sha256
    WHERE a.workspace_id = $1 AND a.project_id <> $3 AND ($2::text IS NULL OR a.project_id = $2)
    ORDER BY p.created_at DESC, a.project_id, a.asset_id`,
    [workspace, project ?? null, internalProjectId]);
  return rows;
}
