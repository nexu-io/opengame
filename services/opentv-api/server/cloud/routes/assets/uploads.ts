import { randomUUID } from 'node:crypto';
import { CopyObjectCommand, UploadPartCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { validUpload } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { blobKey, temporaryKey, type Storage } from '../../storage/index.ts';
import { body, digest, name, router, transaction } from '../projects/common.ts';
import { bucketOf, metadata, removeObject } from './objects.ts';

const partSizeBytes = 10 * 1024 * 1024;
const initSchema = z.object({
  projectId: name.nullish().transform(id => id ?? undefined),
  sizeBytes: z.int().positive().max(500 * 1024 * 1024),
  sha256: digest.optional(),
}).refine(validUpload);
const commitSchema = z.object({
  parts: z.array(z.object({
    partNumber: z.int().positive(),
    etag: z.string().regex(/^"?[a-fA-F0-9]{32}"?$/),
  })).min(1).max(50),
}).refine(({ parts }) => parts.every((p, i) => p.partNumber === i + 1));

async function bind(client: PoolClient, workspace: string, project: string | null | undefined, sha: string) {
  if (!project) return { blobSha256: sha };
  const assetId = randomUUID();
  await client.query(`INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256)
    VALUES ($1, $2, $3, $4)`, [workspace, project, assetId, sha]);
  return { blobSha256: sha, asset: { projectId: project, assetId, blobSha256: sha } };
}

export function uploads(db: Pool, store: Storage) {
  const app = router();
  app.post('/init', async c => {
    const { workspaceId, memberId } = c.get('actor');
    const { projectId, sizeBytes, sha256 } = await body(c, initSchema);
    if (projectId) {
      const project = await db.query('SELECT 1 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2',
        [workspaceId, projectId]);
      if (!project.rowCount) return c.notFound();
    }
    if (sha256) {
      const hit = await transaction(db, async client => {
        const { rowCount } = await client.query(`UPDATE tv_workspace_blobs
          SET unreferenced_at = CASE WHEN ref_count = 0 THEN now() END
          WHERE workspace_id = $1 AND sha256 = $2 AND size_bytes = $3`, [workspaceId, sha256, sizeBytes]);
        if (!rowCount || !await store.exists(blobKey(workspaceId, sha256))) return;
        return bind(client, workspaceId, projectId, sha256);
      });
      if (hit) return c.json({ deduplicated: true, ...hit });
    }
    const uploadId = randomUUID();
    const Key = temporaryKey(workspaceId, uploadId);
    const Bucket = await bucketOf(store);
    const UploadId = await store.begin(Key);
    try {
      // Bind each URL to its expected length, including the short last part.
      const expiresAt = new Date(Date.now() + 900000).toISOString();
      const parts = await Promise.all(Array.from({ length: Math.ceil(sizeBytes / partSizeBytes) }, async (_, i) => {
        const partNumber = i + 1;
        const ContentLength = Math.min(sizeBytes - i * partSizeBytes, partSizeBytes);
        const putUrl = await getSignedUrl(store.client, new UploadPartCommand({
          Bucket, Key, UploadId, PartNumber: partNumber, ContentLength,
        }), { expiresIn: 900, signableHeaders: new Set(['content-length']) });
        return { partNumber, putUrl, expiresAt };
      }));
      await db.query(`INSERT INTO tv_upload_sessions(workspace_id, upload_id, project_id, member_id,
        size_bytes, expected_sha256, multipart_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now() + interval '24 hours')`,
        [workspaceId, uploadId, projectId, memberId, sizeBytes, sha256, UploadId]);
      return c.json({ deduplicated: false, uploadId, partSizeBytes, parts }, 201);
    } catch (error) {
      await store.abort(Key, UploadId);
      throw error;
    }
  });

  app.post('/:upload/commit', async c => {
    const { workspaceId, memberId } = c.get('actor');
    const uploadId = c.req.param('upload');
    const { parts } = await body(c, commitSchema);
    const response = await transaction(db, async client => {
      const { rows: [session] } = await client.query(`SELECT * FROM tv_upload_sessions
        WHERE workspace_id = $1 AND upload_id = $2 AND member_id = $3 AND expires_at > clock_timestamp() FOR UPDATE`,
        [workspaceId, uploadId, memberId]);
      if (!session) return c.notFound();
      // A concurrent project deletion locks the project before its sessions.
      // Never wait in the opposite order or publish into a disappearing project.
      if (session.project_id) {
        await client.query(`SELECT 1 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2
          FOR KEY SHARE NOWAIT`, [workspaceId, session.project_id]);
      }
      const size = Number(session.size_bytes);
      if (parts.length !== Math.ceil(size / partSizeBytes)) return c.json({ error: 'invalid_parts' }, 400);
      const Key = temporaryKey(workspaceId, uploadId);
      const Bucket = await bucketOf(store);
      // A retry may find S3 already completed before a DB rollback.
      if (!await store.exists(Key)) {
        try {
          await store.complete(Key, session.multipart_id, parts.map(p => ({ PartNumber: p.partNumber, ETag: p.etag })));
        } catch (error) {
          if (error instanceof Error && ['InvalidPart', 'EntityTooSmall', 'InvalidPartOrder'].includes(error.name)) {
            return c.json({ error: 'invalid_parts' }, 400);
          }
          throw error;
        }
      }
      const head = await metadata(store, Bucket, Key);
      if (!head) throw new Error('Missing completed upload');
      const sha = head.ContentLength === size ? await store.hash(Key) : null;
      if (!sha || (session.expected_sha256 && session.expected_sha256 !== sha)) {
        await client.query('UPDATE tv_upload_sessions SET expires_at = now() WHERE workspace_id = $1 AND upload_id = $2',
          [workspaceId, uploadId]);
        return c.json({ error: 'upload_mismatch' }, 422);
      }
      const dest = blobKey(workspaceId, sha);
      // Acquire the digest row before publication to serialize against GC.
      await client.query(`INSERT INTO tv_workspace_blobs(workspace_id, sha256, s3_key, size_bytes)
        VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id, sha256) DO UPDATE
        SET unreferenced_at = CASE WHEN tv_workspace_blobs.ref_count = 0 THEN now() END`,
        [workspaceId, sha, dest, size]);
      const result = await bind(client, workspaceId, session.project_id, sha);
      await store.client.send(new CopyObjectCommand({ Bucket, Key: dest, CopySource: Bucket + '/' + Key }));
      // Keep the temporary object retryable until COMMIT. The expired row is
      // also a durable GC record if the following best-effort cleanup fails.
      await client.query('UPDATE tv_upload_sessions SET expires_at = now() WHERE workspace_id = $1 AND upload_id = $2',
        [workspaceId, uploadId]);
      return c.json(result);
    });
    if (response.ok) {
      try {
        await removeObject(store, await bucketOf(store), temporaryKey(workspaceId, uploadId));
        await db.query('DELETE FROM tv_upload_sessions WHERE workspace_id = $1 AND upload_id = $2 AND expires_at <= now()',
          [workspaceId, uploadId]);
      } catch {
        console.error('Committed upload cleanup deferred to GC');
      }
    }
    return response;
  });
  return app;
}
