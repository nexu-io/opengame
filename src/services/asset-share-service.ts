import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  publicAssetShareMediaPath,
  publicAssetSharePath,
  type AssetShareMutationMode,
  type AssetShareMutationResponse,
  type AssetShareRecord,
  type AssetShareStatusResponse,
  type PublicAssetShareMetadata,
} from '../../shared/asset-share.ts';
import { isUuid } from '../../shared/project-validation.ts';
import { assertWorkspaceWritable, hasMinRole, hasScope, type AuthContext } from '../contracts/auth.ts';
import { CloudError, isCloudError } from '../contracts/errors.ts';
import type { Database, DbExecutor } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { assets, assetShares, assetVersions, type AssetModality } from '../db/schema/blobs-assets.ts';
import type { AssetFileMetadata, AssetLibraryService, OpenedAssetFile } from './asset-library-service.ts';

const SYNTHETIC_STORAGE_FILENAME_RE = /^media\.([a-z0-9]+)$/i;

export interface AssetShareServiceDeps {
  readonly db: Database;
  readonly assetService: Pick<
    AssetLibraryService,
    'buildAssetFileMetadata' | 'openAssetVersionFile'
  >;
  readonly origin: string;
}

export interface ResolvedActiveAssetShare {
  readonly internalRef: {
    readonly workspaceId: string;
    readonly assetId: string;
    readonly versionId: string;
  };
  readonly internalMetadata: AssetFileMetadata;
  readonly publicMeta: PublicAssetShareMetadata;
}

function shareNotFound(): CloudError {
  return new CloudError('NOT_FOUND', 'Shared asset was not found.', { status: 404, applied: false });
}

function requireShareUuid(value: unknown, label: string): string {
  if (!isUuid(value)) {
    throw new CloudError('ASSET_NOT_FOUND', `${label} must be a valid UUID`, { status: 404, applied: false });
  }
  return value.toLowerCase();
}

function assertShareAccess(ctx: AuthContext, write: boolean): void {
  if (!ctx || !ctx.workspaceId) {
    throw new CloudError('UNAUTHORIZED', 'Authentication required', { status: 401, applied: false });
  }
  if (ctx.authMethod === 'preview_token' || ctx.authMethod === 'pilot_turn') {
    throw new CloudError('FORBIDDEN', 'This credential cannot manage asset shares', { status: 403, applied: false });
  }
  if (write) {
    assertWorkspaceWritable(ctx);
  }
  const requiredScope = write ? 'assets:write' : 'assets:read';
  if (!hasScope(ctx, requiredScope)) {
    throw new CloudError('INSUFFICIENT_SCOPE', `Missing required scope: ${requiredScope}`, {
      status: 403,
      applied: false,
    });
  }
  if (write && !hasMinRole(ctx, 'editor')) {
    throw new CloudError('FORBIDDEN', 'Workspace editor role or higher is required', {
      status: 403,
      applied: false,
    });
  }
}

/**
 * Produces a clean download basename without exposing internal storage keys.
 * Synthetic `media.<ext>` names inherit the asset title while preserving the file extension.
 */
function publicDownloadFilename(assetName: string, versionFilename: string): string {
  const syntheticMatch = SYNTHETIC_STORAGE_FILENAME_RE.exec(versionFilename.trim());
  if (syntheticMatch) {
    const ext = syntheticMatch[1].toLowerCase();
    const cleanedTitle = assetName.trim().replace(/[/\\:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').slice(0, 120);
    if (cleanedTitle) {
      return cleanedTitle.toLowerCase().endsWith(`.${ext}`) ? cleanedTitle : `${cleanedTitle}.${ext}`;
    }
  }
  const safe = versionFilename.trim().replace(/[/\\\x00-\x1f]+/g, '_');
  return safe || 'asset';
}

function toTimestampMs(value: Date | string | number): number {
  if (value instanceof Date) return value.getTime();
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export class AssetShareService {
  readonly origin: string;
  private readonly db: Database;
  private readonly assetService: AssetShareServiceDeps['assetService'];

  constructor(deps: AssetShareServiceDeps) {
    this.db = deps.db;
    this.assetService = deps.assetService;
    this.origin = new URL(deps.origin).origin;
  }

  private toRecord(row: typeof assetShares.$inferSelect): AssetShareRecord {
    const active = row.status === 'active';
    const url = active ? `${this.origin}${publicAssetSharePath(row.slug)}` : null;
    const mediaUrl = active ? `${this.origin}${publicAssetShareMediaPath(row.slug)}` : null;
    return {
      id: row.id,
      assetId: row.assetId,
      versionId: row.versionId,
      slug: row.slug,
      status: row.status,
      url,
      mediaUrl,
      rotationVersion: Number(row.rotationVersion),
      createdAt: toTimestampMs(row.createdAt),
      updatedAt: toTimestampMs(row.updatedAt),
      stoppedAt: row.stoppedAt ? toTimestampMs(row.stoppedAt) : null,
    };
  }

  private async loadOwnedAssetVersion(
    executor: DbExecutor,
    workspaceId: string,
    assetId: string,
    versionId: string,
    options: { lockParentAsset?: boolean } = {},
  ): Promise<{ assetId: string; versionId: string; trashed: boolean; modality: AssetModality }> {
    if (options.lockParentAsset) {
      // Acquire FOR SHARE on the parent asset row so share writes serialize cleanly against
      // concurrent `updateAsset({ trashed: true })` (FOR UPDATE) and can never commit an active
      // share after trash sweeps `asset_shares` (which would otherwise resurrect on restore).
      const lockedAssets = await executor
        .select({
          assetId: assets.id,
          trashed: assets.trashed,
          modality: assets.modality,
        })
        .from(assets)
        .where(and(eq(assets.workspaceId, workspaceId), eq(assets.id, assetId)))
        .for('share')
        .limit(1);

      if (lockedAssets.length === 0) {
        throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'Asset version not found', { status: 404, applied: false });
      }

      const versionRows = await executor
        .select({ versionId: assetVersions.id })
        .from(assetVersions)
        .where(
          and(
            eq(assetVersions.workspaceId, workspaceId),
            eq(assetVersions.assetId, assetId),
            eq(assetVersions.id, versionId),
          ),
        )
        .limit(1);

      if (versionRows.length === 0) {
        throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'Asset version not found', { status: 404, applied: false });
      }

      return {
        assetId: lockedAssets[0].assetId,
        versionId: versionRows[0].versionId,
        trashed: Boolean(lockedAssets[0].trashed),
        modality: lockedAssets[0].modality,
      };
    }

    const rows = await executor
      .select({
        assetId: assets.id,
        trashed: assets.trashed,
        modality: assets.modality,
        versionId: assetVersions.id,
      })
      .from(assetVersions)
      .innerJoin(
        assets,
        and(eq(assets.id, assetVersions.assetId), eq(assets.workspaceId, assetVersions.workspaceId)),
      )
      .where(
        and(
          eq(assetVersions.workspaceId, workspaceId),
          eq(assetVersions.assetId, assetId),
          eq(assetVersions.id, versionId),
        ),
      )
      .limit(1);

    if (rows.length === 0) {
      throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'Asset version not found', { status: 404, applied: false });
    }
    return {
      assetId: rows[0].assetId,
      versionId: rows[0].versionId,
      trashed: Boolean(rows[0].trashed),
      modality: rows[0].modality,
    };
  }

  private async findShareRow(
    executor: DbExecutor,
    workspaceId: string,
    assetId: string,
    versionId: string,
  ): Promise<typeof assetShares.$inferSelect | null> {
    const rows = await executor
      .select()
      .from(assetShares)
      .where(
        and(
          eq(assetShares.workspaceId, workspaceId),
          eq(assetShares.assetId, assetId),
          eq(assetShares.versionId, versionId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /** Read the current share state for a workspace-owned `(assetId, versionId)`. */
  async getShare(ctx: AuthContext, rawAssetId: string, rawVersionId: string): Promise<AssetShareStatusResponse> {
    assertShareAccess(ctx, false);
    const assetId = requireShareUuid(rawAssetId, 'assetId');
    const versionId = requireShareUuid(rawVersionId, 'versionId');

    const owned = await this.loadOwnedAssetVersion(this.db, ctx.workspaceId, assetId, versionId);
    const existing = await this.findShareRow(this.db, ctx.workspaceId, assetId, versionId);
    const share = existing
      ? this.toRecord(owned.trashed && existing.status === 'active' ? { ...existing, status: 'stopped' } : existing)
      : null;

    return {
      assetId,
      versionId,
      trashed: owned.trashed,
      share,
    };
  }

  /** Create, resume, or rotate a read-only share link pinned to `(assetId, versionId)`. */
  async createOrUpdateShare(
    ctx: AuthContext,
    rawAssetId: string,
    rawVersionId: string,
    mode: AssetShareMutationMode = 'create',
  ): Promise<AssetShareMutationResponse> {
    assertShareAccess(ctx, true);
    if (mode !== 'create' && mode !== 'resume' && mode !== 'rotate') {
      throw new CloudError('INVALID_ARGUMENT', 'Unknown asset share mode', { status: 400, applied: false });
    }
    const assetId = requireShareUuid(rawAssetId, 'assetId');
    const versionId = requireShareUuid(rawVersionId, 'versionId');

    return this.db.transaction(async (tx) => {
      const owned = await this.loadOwnedAssetVersion(tx, ctx.workspaceId, assetId, versionId, {
        lockParentAsset: true,
      });
      const lockKey = `asset-share:${ctx.workspaceId}:${assetId}:${versionId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

      if (owned.trashed) {
        throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'Restore this asset before sharing.', {
          status: 400,
          applied: false,
        });
      }

      const previous = await this.findShareRow(tx, ctx.workspaceId, assetId, versionId);
      const now = new Date();

      if (!previous) {
        if (mode === 'resume') {
          throw new CloudError('NOT_FOUND', 'Share link was not found.', { status: 404, applied: false });
        }
        const inserted: typeof assetShares.$inferSelect = {
          id: randomUUID(),
          workspaceId: ctx.workspaceId,
          assetId,
          versionId,
          createdByUserId: ctx.userId,
          slug: randomUUID(),
          status: 'active',
          rotationVersion: 1,
          createdAt: now,
          updatedAt: now,
          stoppedAt: null,
        };
        await tx.insert(assetShares).values(asInsert(assetShares, inserted));
        return {
          assetId,
          versionId,
          share: this.toRecord(inserted),
          created: true,
          rotated: false,
        };
      }

      if (mode === 'rotate') {
        let nextSlug = randomUUID();
        while (nextSlug === previous.slug) nextSlug = randomUUID();
        const nextRotation = Number(previous.rotationVersion) + 1;
        await tx
          .update(assetShares)
          .set(
            asUpdate(assetShares, {
              slug: nextSlug,
              status: 'active',
              rotationVersion: nextRotation,
              stoppedAt: null,
              updatedAt: now,
            }),
          )
          .where(and(eq(assetShares.id, previous.id), eq(assetShares.workspaceId, ctx.workspaceId)));
        return {
          assetId,
          versionId,
          share: this.toRecord({
            ...previous,
            slug: nextSlug,
            status: 'active',
            rotationVersion: nextRotation,
            stoppedAt: null,
            updatedAt: now,
          }),
          created: false,
          rotated: true,
        };
      }

      if (previous.status === 'active') {
        return {
          assetId,
          versionId,
          share: this.toRecord(previous),
          created: false,
          rotated: false,
        };
      }

      await tx
        .update(assetShares)
        .set(
          asUpdate(assetShares, {
            status: 'active',
            stoppedAt: null,
            updatedAt: now,
          }),
        )
        .where(and(eq(assetShares.id, previous.id), eq(assetShares.workspaceId, ctx.workspaceId)));

      return {
        assetId,
        versionId,
        share: this.toRecord({
          ...previous,
          status: 'active',
          stoppedAt: null,
          updatedAt: now,
        }),
        created: false,
        rotated: false,
      };
    });
  }

  /** Immediately disable an active share link pinned to `(assetId, versionId)`. */
  async stopShare(ctx: AuthContext, rawAssetId: string, rawVersionId: string): Promise<AssetShareMutationResponse> {
    assertShareAccess(ctx, true);
    const assetId = requireShareUuid(rawAssetId, 'assetId');
    const versionId = requireShareUuid(rawVersionId, 'versionId');

    return this.db.transaction(async (tx) => {
      await this.loadOwnedAssetVersion(tx, ctx.workspaceId, assetId, versionId, {
        lockParentAsset: true,
      });
      const lockKey = `asset-share:${ctx.workspaceId}:${assetId}:${versionId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

      const previous = await this.findShareRow(tx, ctx.workspaceId, assetId, versionId);
      if (!previous) {
        throw new CloudError('NOT_FOUND', 'Share link was not found.', { status: 404, applied: false });
      }
      if (previous.status === 'stopped') {
        return {
          assetId,
          versionId,
          share: this.toRecord(previous),
          created: false,
          rotated: false,
        };
      }

      const now = new Date();
      await tx
        .update(assetShares)
        .set(
          asUpdate(assetShares, {
            status: 'stopped',
            stoppedAt: now,
            updatedAt: now,
          }),
        )
        .where(and(eq(assetShares.id, previous.id), eq(assetShares.workspaceId, ctx.workspaceId)));

      return {
        assetId,
        versionId,
        share: this.toRecord({
          ...previous,
          status: 'stopped',
          stoppedAt: now,
          updatedAt: now,
        }),
        created: false,
        rotated: false,
      };
    });
  }

  /**
   * Resolve an active, non-trashed public share by `slug`.
   * Returns only sanitized public display metadata plus an internal storage pointer
   * scoped strictly to the single pinned `(workspaceId, assetId, versionId)`.
   */
  async resolveActiveShare(rawSlug: string): Promise<ResolvedActiveAssetShare | null> {
    if (!isUuid(rawSlug)) return null;
    const slug = rawSlug.toLowerCase();

    const rows = await this.db
      .select({
        workspaceId: assetShares.workspaceId,
        assetId: assetShares.assetId,
        versionId: assetShares.versionId,
        assetName: assets.name,
        modality: assets.modality,
        trashed: assets.trashed,
        filename: assetVersions.filename,
        mimeType: assetVersions.mimeType,
        sizeBytes: assetVersions.sizeBytes,
        sha256: assetVersions.sha256,
        shelfProjectId: assetVersions.shelfProjectId,
        shelfPath: assetVersions.shelfPath,
        shelfRevision: assetVersions.shelfRevision,
        shelfEtag: assetVersions.shelfEtag,
        width: assetVersions.width,
        height: assetVersions.height,
        durationSec: assetVersions.durationSec,
      })
      .from(assetShares)
      .innerJoin(
        assetVersions,
        and(
          eq(assetVersions.id, assetShares.versionId),
          eq(assetVersions.assetId, assetShares.assetId),
          eq(assetVersions.workspaceId, assetShares.workspaceId),
        ),
      )
      .innerJoin(
        assets,
        and(eq(assets.id, assetShares.assetId), eq(assets.workspaceId, assetShares.workspaceId)),
      )
      .where(
        and(
          eq(assetShares.slug, slug),
          eq(assetShares.status, 'active'),
          eq(assets.trashed, false),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row || row.trashed) return null;

    const internalMetadata = this.assetService.buildAssetFileMetadata(
      { workspaceId: row.workspaceId },
      {
        assetId: row.assetId,
        versionId: row.versionId,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: Number(row.sizeBytes),
        sha256: row.sha256,
        shelfProjectId: row.shelfProjectId,
        shelfPath: row.shelfPath,
        shelfRevision: row.shelfRevision,
        shelfEtag: row.shelfEtag,
      },
    );

    const mediaUrl = `${this.origin}${publicAssetShareMediaPath(slug)}`;
    const downloadUrl = `${mediaUrl}?download=1`;
    const filename = publicDownloadFilename(row.assetName, row.filename);

    return {
      internalRef: {
        workspaceId: row.workspaceId,
        assetId: row.assetId,
        versionId: row.versionId,
      },
      internalMetadata,
      publicMeta: {
        slug,
        title: row.assetName,
        modality: row.modality,
        mimeType: row.mimeType,
        filename,
        bytes: Number(row.sizeBytes),
        ...(row.width !== null && row.width !== undefined ? { width: Number(row.width) } : {}),
        ...(row.height !== null && row.height !== undefined ? { height: Number(row.height) } : {}),
        ...(row.durationSec !== null && row.durationSec !== undefined
          ? { duration: Number(row.durationSec) }
          : {}),
        mediaUrl,
        downloadUrl,
        readOnly: true,
      },
    };
  }

  /** Fetch pinned media metadata for `HEAD /share/asset/:slug/media`. */
  async headPublicShareMedia(
    rawSlug: string,
  ): Promise<{ metadata: AssetFileMetadata; publicMeta: PublicAssetShareMetadata }> {
    const resolved = await this.resolveActiveShare(rawSlug);
    if (!resolved) throw shareNotFound();
    return { metadata: resolved.internalMetadata, publicMeta: resolved.publicMeta };
  }

  /** Stream pinned media bytes (with `Range` support) for `GET /share/asset/:slug/media`. */
  async openPublicShareMedia(
    rawSlug: string,
    options: { range?: string } = {},
  ): Promise<{ opened: OpenedAssetFile; publicMeta: PublicAssetShareMetadata }> {
    const resolved = await this.resolveActiveShare(rawSlug);
    if (!resolved) throw shareNotFound();
    try {
      const opened = await this.assetService.openAssetVersionFile(
        { workspaceId: resolved.internalRef.workspaceId },
        { assetId: resolved.internalRef.assetId, versionId: resolved.internalRef.versionId },
        {
          range: options.range,
          allowTrash: false,
          moveToShelf: false,
          preloadedMetadata: resolved.internalMetadata,
        },
      );
      return { opened, publicMeta: resolved.publicMeta };
    } catch (error) {
      if (isCloudError(error) && error.status === 404) throw shareNotFound();
      throw error;
    }
  }
}
