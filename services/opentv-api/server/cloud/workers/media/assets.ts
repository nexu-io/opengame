import type { Pool } from 'pg';
import { register, transaction, type Scope } from './db.ts';
import { download } from './fetch.ts';
import { probe } from './ffmpeg.ts';
import type { MediaObjects } from './objects.ts';
import type { Sandbox } from './runtime.ts';

export function projectAssets(s: Sandbox, db: Pool, store: MediaObjects, scope: Scope, fetchFile = download) {
  const { workspaceId, projectId } = scope;
  const files = new Map<string, string>();
  return async (assetId: string, script = false) => {
    const cached = files.get(assetId);
    if (cached) return cached;
    const ids = [workspaceId, projectId, assetId];
    const { rows: [asset] } = await db.query('SELECT blob_sha256, remote_cdn_url FROM tv_project_assets ' +
      'WHERE workspace_id = $1 AND project_id = $2 AND asset_id = $3', ids);
    if (!asset) throw new Error('Missing project asset');
    const name = 'input-' + files.size;
    let file: string;
    if (asset.blob_sha256) {
      file = await store.get(s, workspaceId, asset.blob_sha256, name);
    } else {
      if (script || !asset.remote_cdn_url) throw new Error('Missing asset data');
      file = await fetchFile(s, asset.remote_cdn_url, name, false);
      await probe(s, file);
      const ref = await store.put(s, workspaceId, file, 'application/octet-stream');
      await transaction(db, async tx => {
        await register(tx, workspaceId, ref);
        // Only the winner binds the reference. The migration's trigger counts it once.
        const result = await tx.query('UPDATE tv_project_assets SET blob_sha256 = $4 ' +
          'WHERE workspace_id = $1 AND project_id = $2 AND asset_id = $3 ' +
          'AND blob_sha256 IS NULL AND remote_cdn_url = $5', [...ids, ref.blobSha256, asset.remote_cdn_url]);
        if (!result.rowCount) {
          const current = await tx.query('SELECT 1 FROM tv_project_assets WHERE workspace_id = $1 ' +
            'AND project_id = $2 AND asset_id = $3 AND blob_sha256 = $4', [...ids, ref.blobSha256]);
          if (!current.rowCount) throw new Error('Template changed');
        }
      });
    }
    files.set(assetId, file);
    return file;
  };
}
