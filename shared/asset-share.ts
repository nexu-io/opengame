/**
 * Shared contract for read-only cloud library asset version shares (OPEND-6768 / ASSET-17).
 *
 * Each share pins a single immutable `(assetId, versionId)` pair inside a workspace and
 * resolves publicly only via its revocable/rotatable `slug`. Public responses never grant
 * or expose source project, workspace, or other asset version access.
 */

export type AssetShareStatus = 'active' | 'stopped';
export type AssetShareMutationMode = 'create' | 'resume' | 'rotate';

export type AssetShareRecord = {
  id: string;
  assetId: string;
  versionId: string;
  slug: string;
  status: AssetShareStatus;
  /** Public viewer URL while active; null once disabled. */
  url: string | null;
  /** Public media streaming URL while active; null once disabled. */
  mediaUrl: string | null;
  rotationVersion: number;
  createdAt: number;
  updatedAt: number;
  stoppedAt: number | null;
};

export type AssetShareStatusResponse = {
  assetId: string;
  versionId: string;
  trashed: boolean;
  share: AssetShareRecord | null;
};

export type AssetShareMutationResponse = {
  assetId: string;
  versionId: string;
  share: AssetShareRecord;
  created?: boolean;
  rotated?: boolean;
};

export type PublicAssetShareMetadata = {
  slug: string;
  title: string;
  modality: 'image' | 'video' | 'audio';
  mimeType: string;
  filename: string;
  bytes: number;
  width?: number;
  height?: number;
  duration?: number;
  mediaUrl: string;
  downloadUrl: string;
  readOnly: true;
};

export const assetShareApiPath = (assetId: string, versionId: string): string =>
  `/motion-api/assets/${encodeURIComponent(assetId)}/versions/${encodeURIComponent(versionId)}/share`;

export const publicAssetSharePath = (slug: string): string =>
  `/share/asset/${encodeURIComponent(slug)}`;

export const publicAssetShareMediaPath = (slug: string): string =>
  `/share/asset/${encodeURIComponent(slug)}/media`;

export const publicAssetShareMetaPath = (slug: string): string =>
  `/share/asset/${encodeURIComponent(slug)}/meta`;
