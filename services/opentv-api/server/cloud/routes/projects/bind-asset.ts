import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  OPENTV_APP_PREFIX,
  TV_ASSET_SHA256_RE,
  isUnsafeExternalAssetRef,
  type TvInternalBindNodeAssetResponse,
} from '../../../../../../packages/opentv-contracts/index.ts';
import {
  INTERNAL_ADAPT_PROJECT_ID,
  extractCanvasAssetMetadata,
  normalizeGeneratedAssetId,
} from '../assets/media.ts';
import { applyNodeMutationWithDownstreamStale } from './canvas-mutations.ts';
import { transaction } from './common.ts';

const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export const bindNodeAssetInputSchema = z.object({
  assetId: z.string().trim().min(1).max(256).optional(),
  sourceProjectId: z.string().trim().min(1).max(128).optional(),
  blobSha256: z.string().trim().regex(TV_ASSET_SHA256_RE, 'blobSha256 must be a 64-char hex digest').optional(),
  expectedRevision: z.string().trim().min(1).max(64).optional(),
  kind: z.enum(['image', 'video', 'audio']).optional(),
  name: z.string().trim().min(1).max(256).optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
}).refine(v => Boolean(v.assetId || v.blobSha256), {
  message: 'assetId or blobSha256 is required',
});

export type BindNodeAssetInput = z.infer<typeof bindNodeAssetInputSchema>;

type NodeMediaKind = 'image' | 'video' | 'audio';
type ClassifiedMediaKind = NodeMediaKind | 'unsupported';

function classifyAssetHint(hint: string | undefined): ClassifiedMediaKind | undefined {
  if (!hint) return undefined;
  const clean = hint.split(/[?#]/)[0]?.toLowerCase() ?? '';
  if (/\.(?:png|jpe?g|webp|gif)$/.test(clean)) return 'image';
  if (/\.(?:mp4|webm|mov)$/.test(clean)) return 'video';
  if (/\.(?:mp3|wav|m4a|aac|ogg|flac)$/.test(clean)) return 'audio';
  // Any other explicit file extension (e.g. .svg, .txt, .json, .srt, .glb) is not bindable to image/video/audio slots.
  if (/\.[a-z0-9]{1,8}$/.test(clean)) return 'unsupported';
  return undefined;
}

function inferExtFromHints(hints: Array<string | undefined>, kind: NodeMediaKind): string {
  for (const hint of hints) {
    if (!hint) continue;
    const clean = hint.split(/[?#]/)[0]?.toLowerCase() ?? '';
    const match = /\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a|aac|ogg)$/.exec(clean);
    if (!match) continue;
    const ext = `.${match[1]}`;
    if (kind === 'image' && /\.(png|jpe?g|webp|gif)$/.test(ext)) return ext;
    if (kind === 'video' && /\.(mp4|webm|mov)$/.test(ext)) return ext;
    if (kind === 'audio' && /\.(mp3|wav|m4a|aac|ogg)$/.test(ext)) return ext;
  }
  return kind === 'image' ? '.png' : kind === 'audio' ? '.mp3' : '.mp4';
}

export type BindNodeAssetOutcome =
  | { ok: true; status: 200; body: TvInternalBindNodeAssetResponse; canvas: Record<string, unknown>; node: Record<string, unknown> }
  | { ok: false; status: 400 | 404 | 409; error: string; details?: Record<string, unknown> };

/**
 * Controlled, workspace-authenticated binding of an existing real workspace asset
 * onto a target TV canvas node's output slot (OPEND-8432).
 *
 * Security invariants:
 * - Strictly rejects external URLs (`http(s)://`, `data:`, etc.) and path traversal —
 *   callers can only bind assets verified in `tv_project_assets`, `tv_materials`, or
 *   `tv_workspace_blobs` for `workspaceId`.
 * - Enforces media-kind parity against the target node type (`image`/`video`/`audio`).
 * - Enforces optimistic CAS (`expectedRevision`) when supplied.
 * - Registers a UUID-addressed asset reference in the target project's `tv_project_assets`
 *   so frontend thumbnail rendering (`assetFile`) and downstream `readAsset` (`OPEND-8354`),
 *   export, and stitch all resolve it deterministically without cross-project collisions.
 */
export async function bindVerifiedWorkspaceAssetToNode(
  db: Pool,
  scope: {
    workspaceId: string;
    projectId: string;
    canvasId?: string;
    nodeId: string;
  },
  input: BindNodeAssetInput,
): Promise<BindNodeAssetOutcome> {
  if (scope.projectId === INTERNAL_ADAPT_PROJECT_ID) {
    return { ok: false, status: 404, error: 'CANVAS_NOT_FOUND' };
  }
  if (input.sourceProjectId === INTERNAL_ADAPT_PROJECT_ID) {
    return {
      ok: false,
      status: 404,
      error: 'WORKSPACE_ASSET_NOT_FOUND',
      details: { message: 'Referenced asset was not found in this workspace.' },
    };
  }
  if (input.assetId && isUnsafeExternalAssetRef(input.assetId)) {
    return {
      ok: false,
      status: 400,
      error: 'TV_UNVERIFIED_EXTERNAL_ASSET_FORBIDDEN',
      details: { message: 'Only verified workspace assets (assetId or blobSha256) may be bound to a canvas node.' },
    };
  }

  return transaction(db, async client => {
    // 1. Lock target canvas row
    const canvasRes = await client.query<{
      id: string;
      graph: Record<string, unknown> | null;
      nodePositions: Record<string, { x: number; y: number }> | null;
      revision: string;
    }>(
      `SELECT canvas_id AS id, graph, node_positions AS "nodePositions", revision::text
       FROM tv_canvases
       WHERE workspace_id = $1 AND project_id = $2 AND ($3::text IS NULL OR canvas_id = $3)
       ORDER BY canvas_id
       LIMIT 1
       FOR UPDATE`,
      [scope.workspaceId, scope.projectId, scope.canvasId ?? null],
    );
    if (!canvasRes.rows.length) {
      return { ok: false, status: 404, error: 'CANVAS_NOT_FOUND' };
    }
    const current = canvasRes.rows[0];
    if (input.expectedRevision && input.expectedRevision !== current.revision) {
      return {
        ok: false,
        status: 409,
        error: 'REVISION_CONFLICT',
        details: { currentRevision: current.revision },
      };
    }

    const baseGraph = current.graph && typeof current.graph === 'object' ? current.graph : {};
    const nodes = Array.isArray(baseGraph.nodes) ? (baseGraph.nodes as Array<Record<string, unknown>>) : [];
    const edges = Array.isArray(baseGraph.edges) ? (baseGraph.edges as Array<Record<string, unknown>>) : [];
    const targetIdx = nodes.findIndex(n => n && typeof n === 'object' && n.id === scope.nodeId);
    if (targetIdx < 0) {
      return { ok: false, status: 404, error: 'NODE_NOT_FOUND' };
    }
    const targetNode = nodes[targetIdx];
    const nodeType = typeof targetNode.type === 'string' ? targetNode.type.toLowerCase() : '';
    if (nodeType !== 'image' && nodeType !== 'video' && nodeType !== 'audio') {
      return {
        ok: false,
        status: 400,
        error: 'NODE_TYPE_NOT_BINDABLE',
        details: { nodeType, message: 'Only image, video, and audio canvas nodes accept bound media assets.' },
      };
    }
    const expectedKind = nodeType as NodeMediaKind;

    // 2. Verify asset exists in this workspace (`tv_project_assets`, `tv_materials`, or `tv_workspace_blobs`)
    let resolvedSourceProjectId: string | null = null;
    let resolvedSourceAssetId: string | null = null;
    let resolvedSourceName: string | undefined;
    let resolvedBlobSha256: string | null = null;
    let resolvedRemoteCdnUrl: string | null = null;

    if (input.assetId) {
      const leaf = input.assetId.split('/').pop() ?? input.assetId;
      const normalized = normalizeGeneratedAssetId(leaf);
      const assetLookup = await client.query<{
        project_id: string;
        asset_id: string;
        blob_sha256: string | null;
        remote_cdn_url: string | null;
      }>(
        `SELECT project_id, asset_id, blob_sha256, remote_cdn_url
         FROM tv_project_assets
         WHERE workspace_id = $1
           AND project_id <> $6
           AND ($2::text IS NULL OR project_id = $2)
           AND (asset_id = $3 OR asset_id = $4)
         ORDER BY (project_id = $5) DESC, (asset_id = $3) DESC
         LIMIT 1`,
        [scope.workspaceId, input.sourceProjectId ?? null, leaf, normalized, scope.projectId, INTERNAL_ADAPT_PROJECT_ID],
      );
      if (assetLookup.rows.length) {
        const hit = assetLookup.rows[0];
        resolvedSourceProjectId = hit.project_id;
        resolvedSourceAssetId = hit.asset_id;
        resolvedBlobSha256 = hit.blob_sha256;
        resolvedRemoteCdnUrl = hit.remote_cdn_url;
      } else if (!input.sourceProjectId) {
        const materialLookup = await client.query<{
          material_id: string;
          blob_sha256: string;
          name: string;
        }>(
          `SELECT material_id, blob_sha256, name
           FROM tv_materials
           WHERE workspace_id = $1 AND (material_id = $2 OR material_id = $3)
           LIMIT 1`,
          [scope.workspaceId, leaf, normalized],
        );
        if (materialLookup.rows.length) {
          const hit = materialLookup.rows[0];
          resolvedSourceAssetId = hit.material_id;
          resolvedSourceName = hit.name;
          resolvedBlobSha256 = hit.blob_sha256;
        }
      }
    }

    if (!resolvedBlobSha256 && !resolvedRemoteCdnUrl && input.blobSha256) {
      const sha = input.blobSha256.toLowerCase();
      const blobLookup = await client.query<{ sha256: string }>(
        `SELECT sha256 FROM tv_workspace_blobs WHERE workspace_id = $1 AND sha256 = $2 LIMIT 1`,
        [scope.workspaceId, sha],
      );
      if (blobLookup.rows.length) {
        resolvedBlobSha256 = blobLookup.rows[0].sha256;
        resolvedSourceAssetId = input.assetId
          ? normalizeGeneratedAssetId(input.assetId.split('/').pop() ?? input.assetId)
          : randomUUID();
      }
    }

    if (!resolvedSourceAssetId || (!resolvedBlobSha256 && !resolvedRemoteCdnUrl)) {
      return {
        ok: false,
        status: 404,
        error: 'WORKSPACE_ASSET_NOT_FOUND',
        details: { message: 'Referenced asset was not found in this workspace.' },
      };
    }

    // 3. Validate media kind from verified server metadata BEFORE trusting caller hints.
    let verifiedKind: ClassifiedMediaKind | undefined;
    if (resolvedSourceProjectId) {
      const sourceCanvases = await client.query<{
        projectId: string;
        canvasId: string;
        graph: Record<string, unknown> | null;
      }>(
        `SELECT project_id AS "projectId", canvas_id AS "canvasId", graph
         FROM tv_canvases
         WHERE workspace_id = $1 AND project_id = $2`,
        [scope.workspaceId, resolvedSourceProjectId],
      );
      const metaIndex = extractCanvasAssetMetadata(sourceCanvases.rows);
      const normId = normalizeGeneratedAssetId(resolvedSourceAssetId);
      const meta =
        metaIndex.get(`${resolvedSourceProjectId}:${resolvedSourceAssetId}`)
        ?? metaIndex.get(`${resolvedSourceProjectId}:${normId}`);
      if (meta) {
        if (meta.kind === 'image' || meta.kind === 'video' || meta.kind === 'audio') {
          verifiedKind = meta.kind;
        } else if (meta.kind !== 'other') {
          verifiedKind = 'unsupported';
        }
      }
    }
    const serverHintKind =
      verifiedKind
      ?? classifyAssetHint(resolvedSourceName)
      ?? classifyAssetHint(resolvedSourceAssetId)
      ?? classifyAssetHint(resolvedRemoteCdnUrl ?? undefined);
    const callerHintKind =
      classifyAssetHint(input.name)
      ?? classifyAssetHint(input.assetId);

    if (serverHintKind === 'unsupported' || callerHintKind === 'unsupported') {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_MISMATCH',
        details: { expectedKind, actualKind: 'unsupported' },
      };
    }
    if (serverHintKind && input.kind && input.kind !== serverHintKind) {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_MISMATCH',
        details: { expectedKind, actualKind: serverHintKind, requestedKind: input.kind },
      };
    }
    if (serverHintKind && callerHintKind && callerHintKind !== serverHintKind) {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_MISMATCH',
        details: { expectedKind, actualKind: serverHintKind, requestedKind: callerHintKind },
      };
    }
    if (input.kind && callerHintKind && input.kind !== callerHintKind) {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_MISMATCH',
        details: { expectedKind, actualKind: callerHintKind, requestedKind: input.kind },
      };
    }

    const resolvedKind = serverHintKind ?? input.kind ?? callerHintKind;
    if (!resolvedKind) {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_UNKNOWN',
        details: {
          expectedKind,
          message: 'Could not verify asset media kind from workspace metadata; provide an explicit kind or media filename extension.',
        },
      };
    }
    if (resolvedKind !== expectedKind) {
      return {
        ok: false,
        status: 400,
        error: 'ASSET_KIND_MISMATCH',
        details: { expectedKind, actualKind: resolvedKind },
      };
    }

    // 4. Bind asset row into target project under a UUID-compatible asset_id so both
    // `GET /projects/:project/assets/:file` (assetFile) and downstream `readAsset` resolve reliably.
    const candidateUuid = UUID_RE.test(resolvedSourceAssetId) ? resolvedSourceAssetId : null;
    let targetAssetId: string;
    if (candidateUuid) {
      const existingTarget = await client.query<{
        blob_sha256: string | null;
        remote_cdn_url: string | null;
      }>(
        `SELECT blob_sha256, remote_cdn_url
         FROM tv_project_assets
         WHERE workspace_id = $1 AND project_id = $2 AND asset_id = $3
         LIMIT 1`,
        [scope.workspaceId, scope.projectId, candidateUuid],
      );
      if (!existingTarget.rows.length) {
        targetAssetId = candidateUuid;
        await client.query(
          `INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256, remote_cdn_url)
           VALUES ($1, $2, $3, $4, $5)`,
          [scope.workspaceId, scope.projectId, targetAssetId, resolvedBlobSha256, resolvedRemoteCdnUrl],
        );
      } else if (
        existingTarget.rows[0].blob_sha256 === resolvedBlobSha256
        && existingTarget.rows[0].remote_cdn_url === resolvedRemoteCdnUrl
      ) {
        targetAssetId = candidateUuid;
      } else {
        targetAssetId = randomUUID();
        await client.query(
          `INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256, remote_cdn_url)
           VALUES ($1, $2, $3, $4, $5)`,
          [scope.workspaceId, scope.projectId, targetAssetId, resolvedBlobSha256, resolvedRemoteCdnUrl],
        );
      }
    } else {
      targetAssetId = randomUUID();
      await client.query(
        `INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256, remote_cdn_url)
         VALUES ($1, $2, $3, $4, $5)`,
        [scope.workspaceId, scope.projectId, targetAssetId, resolvedBlobSha256, resolvedRemoteCdnUrl],
      );
    }

    // 5. Write bound asset into node outputAssets & takeHistory/takes, mark completed, clear stale,
    //    and mark downstream nodes with existing output stale so DAG freshness stays consistent.
    const existingData = targetNode.data && typeof targetNode.data === 'object'
      ? (targetNode.data as Record<string, unknown>)
      : {};
    const ext = inferExtFromHints(
      [input.name, resolvedSourceName, input.assetId, resolvedSourceAssetId, resolvedRemoteCdnUrl ?? undefined],
      expectedKind,
    );
    const relativePath = `${targetAssetId}${ext}`;
    const displayName = input.name || resolvedSourceName || relativePath;
    const createdAt = new Date().toISOString();
    const boundAsset = {
      id: targetAssetId,
      projectId: scope.projectId,
      kind: expectedKind,
      name: displayName,
      relativePath,
      source: 'bound_workspace_asset',
      createdAt,
    };
    const prevHistory = Array.isArray(existingData.takeHistory)
      ? (existingData.takeHistory as Array<Record<string, unknown>>)
      : Array.isArray(existingData.takes)
        ? (existingData.takes as Array<Record<string, unknown>>)
        : [];
    const newTake = {
      id: `bind-${randomUUID()}`,
      createdAt,
      source: 'bound_workspace_asset',
      outputAssets: [boundAsset],
    };
    const nextHistory = [...prevHistory, newTake];
    const activeTakeIndex = nextHistory.length - 1;
    const nextNodeData: Record<string, unknown> = {
      ...existingData,
      outputAssets: [boundAsset],
      takeHistory: nextHistory,
      takes: nextHistory,
      activeTakeIndex,
      status: 'completed',
      stale: false,
    };
    delete nextNodeData.staleReason;
    delete nextNodeData.errorMessage;

    const nextNode: { id: string; data: Record<string, unknown>; [k: string]: unknown } = {
      ...targetNode,
      id: scope.nodeId,
      data: nextNodeData,
    };

    const nodeLabel = (typeof existingData.label === 'string' && existingData.label.trim())
      || nodeType
      || scope.nodeId;
    const staleReason = `上游节点「${nodeLabel}」已绑定新资产 (v${activeTakeIndex + 1})`;
    const nextNodes = applyNodeMutationWithDownstreamStale(
      nodes as Array<{ id: string; data?: Record<string, unknown>; [k: string]: unknown }>,
      edges,
      targetIdx,
      nextNode,
      staleReason,
    );
    const nextGraph = { ...baseGraph, nodes: nextNodes };

    const updated = await client.query<{
      id: string;
      graph: Record<string, unknown>;
      nodePositions: Record<string, { x: number; y: number }>;
      revision: string;
    }>(
      `UPDATE tv_canvases SET graph = $4::jsonb
       WHERE workspace_id = $1 AND project_id = $2 AND canvas_id = $3
       RETURNING canvas_id AS id, graph, node_positions AS "nodePositions", revision::text`,
      [scope.workspaceId, scope.projectId, current.id, nextGraph],
    );
    const saved = updated.rows[0] ?? current;

    return {
      ok: true,
      status: 200,
      canvas: saved,
      node: nextNode,
      body: {
        projectId: scope.projectId,
        canvasId: current.id,
        nodeId: scope.nodeId,
        revision: saved.revision,
        assetId: targetAssetId,
        kind: expectedKind,
        activeTakeIndex,
        embedPath: `${OPENTV_APP_PREFIX}/projects/${encodeURIComponent(scope.projectId)}/canvas/${encodeURIComponent(current.id)}?cloud=1&embed=studio`,
      },
    };
  });
}
