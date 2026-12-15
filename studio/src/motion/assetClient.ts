import { gatewayRequest } from './gatewayClient';
import type { LibraryAsset } from '../../../shared/asset-library';
import type { GenerationJob } from '../../../shared/gateway';
import { MAX_ASSET_BYTES } from '../../../shared/asset-limits';
import type { AssetChatSummary } from './assetTasks';
import { AssetUploadError, uploadResponseError } from './assetUploadError';
import { getCachedCloudDisklessMode, isKnownCloudGuest, resolvePendingCloudDisklessMode } from '../utils/cloudRuntime';
import {
  MULTIPART_DEFAULT_PART_BYTES,
  MULTIPART_THRESHOLD_BYTES,
  UPLOAD_COMMIT_MAX_WAIT_MS,
  abortUploadTicket,
  confirmUploadTicket,
  inferUploadMimeType,
  pollUploadConfirmation,
  requestUploadTicket,
  uploadMultipartPartsResumable,
  uploadSingleToTicket,
  type ConfirmUploadPayload,
} from '../hooks/cloudDirectUpload';
import { getPrivateCacheEpoch } from './swrCache';
import { isClientCacheEnabled } from '../utils/clientCacheMode';
import {
  assetListCacheKey,
  getFreshCachedAssetList,
  invalidateAssetHistoryCache,
  invalidateAssetListCache,
  peekCachedAssetHistory,
  peekCachedAssetList,
  runCachedAssetHistory,
  runCachedAssetList,
  saveCachedAssetHistory,
  type AssetHistorySnapshot,
  type AssetListArgs,
  type AssetListResult,
} from './assetCache';

export type { AssetHistorySnapshot, AssetListArgs, AssetListResult } from './assetCache';
export {
  assetListCacheKey,
  invalidateAssetHistoryCache,
  invalidateAssetListCache,
  peekCachedAssetHistory,
  peekCachedAssetList,
  saveCachedAssetHistory,
} from './assetCache';

export async function listAssetsCached(
  args: AssetListArgs,
  options?: { force?: boolean },
): Promise<AssetListResult> {
  return runCachedAssetList(
    args,
    normalized => assetRequest<AssetListResult>({ action: 'list', ...normalized }),
    options,
  );
}

export function prefetchAssetList(args: AssetListArgs): void {
  if (!isClientCacheEnabled() || isKnownCloudGuest()) return;
  if (getFreshCachedAssetList(args)) return;
  void listAssetsCached(args).catch(() => {});
}

export function prefetchAssetHistory(): void {
  if (getCachedCloudDisklessMode()) return;
  runCachedAssetHistory(async (): Promise<AssetHistorySnapshot> => {
    const [jobResult, chatResult] = await Promise.allSettled([
      assetRequest<{ jobs: GenerationJob[] }>({ action: 'jobs' }),
      gatewayRequest<{ conversations: AssetChatSummary[] }>('assets/conversations'),
    ]);
    return {
      jobs: jobResult.status === 'fulfilled' && Array.isArray(jobResult.value.jobs)
        ? jobResult.value.jobs
        : [],
      conversations: chatResult.status === 'fulfilled' && Array.isArray(chatResult.value.conversations)
        ? chatResult.value.conversations
        : [],
    };
  });
}

export async function assetRequest<T>(args: Record<string, unknown>): Promise<T> {
  const action = typeof args.action === 'string' ? args.action : '';
  const isRead = action === 'list' || action === 'get' || action === 'jobs';
  if (!isRead) {
    invalidateAssetListCache();
    invalidateAssetHistoryCache();
  }
  const epoch = getPrivateCacheEpoch();
  // Picker provenance belongs to the browser request, outside public MCP arguments.
  const { selectedReferenceVersions, ...toolArgs } = args;
  const result = await gatewayRequest<T>('phase1/call', 'POST', {
    name: 'openmotion_assets_use', arguments: toolArgs, channel: 'gui',
    ...(action === 'generate' && Array.isArray(selectedReferenceVersions) ? { selectedReferenceVersions } : {}),
  }, isRead ? { suppressAuthRecovery: true } : undefined);
  if (epoch !== getPrivateCacheEpoch()) throw new DOMException('The active workspace changed.', 'AbortError');
  return result;
}

type LibraryUploadOptions = { assetId?: string; parentVersionId?: string; modality?: 'video' };

function isConfirmedLibraryAsset(asset: LibraryAsset | undefined, modality?: 'video'): asset is LibraryAsset {
  return Boolean(asset?.id && asset.currentVersionId && Array.isArray(asset.versions)
    && (!modality || asset.modality === modality)
    && asset.versions.some(version => version?.id === asset.currentVersionId));
}

export async function uploadLibraryAsset(file: File, { assetId, parentVersionId, modality }: LibraryUploadOptions = {}) {
  if (file.size > MAX_ASSET_BYTES) throw new AssetUploadError('rejected', 'size');
  if (!file.size) throw new AssetUploadError('rejected', 'unreadable');
  if (file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name)) {
    throw new AssetUploadError('rejected', 'unsupported');
  }
  // The cloud API has no single-request library upload; it stores bytes through upload tickets.
  if (await resolvePendingCloudDisklessMode()) return uploadCloudLibraryAsset(file, { assetId, parentVersionId, modality });
  const query = new URLSearchParams({ requestId: crypto.randomUUID() });
  if (assetId) query.set('assetId', assetId);
  if (parentVersionId) query.set('parentVersionId', parentVersionId);
  if (modality) query.set('modality', modality);
  try {
    const response = await fetch('/motion-api/assets/upload?' + query, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file });
    if (response.status === 413) throw uploadResponseError(413);
    const data = await response.json();
    if (!response.ok) throw uploadResponseError(response.status, data);
    if (!isConfirmedLibraryAsset(data?.asset, modality)) throw new AssetUploadError('unknown');
    invalidateAssetListCache();
    return data.asset as LibraryAsset;
  } catch (error) {
    if (error instanceof AssetUploadError) throw error;
    throw new AssetUploadError('unknown');
  }
}

/** A ticket that never reached /confirm cannot commit, so every failure before it is a refusal. */
function ticketRefusal(status: number, data?: { error?: unknown }) {
  return uploadResponseError(status, { error: data?.error, applied: false });
}

function committedFailure(data: ConfirmUploadPayload) {
  return ticketRefusal(400, { error: data.result?.error || data.error });
}

/**
 * Cloud library upload: mint a `library_asset` ticket, send the bytes straight to storage
 * (multipart from MULTIPART_THRESHOLD_BYTES), confirm, wait for the media worker to commit,
 * then read the committed asset back so callers get the same value as the local route.
 * A commit that is still pending when polling gives up stays `unknown`: the caller asks the
 * user to check the library later instead of uploading the same file again.
 */
async function uploadCloudLibraryAsset(file: File, { assetId, parentVersionId, modality }: LibraryUploadOptions): Promise<LibraryAsset> {
  const requestId = crypto.randomUUID();
  const mimeType = inferUploadMimeType(file);
  const multipart = file.size >= MULTIPART_THRESHOLD_BYTES;

  let ticket: Awaited<ReturnType<typeof requestUploadTicket>>;
  try {
    ticket = await requestUploadTicket({
      purpose: 'library_asset',
      filename: file.name,
      mimeType,
      sizeBytes: file.size,
      requestId,
      ...(assetId ? { targetAssetId: assetId } : {}),
      ...(modality ? { expectedModality: modality } : {}),
      ...(multipart ? { multipart: true, partSize: MULTIPART_DEFAULT_PART_BYTES } : {}),
    });
  } catch {
    throw new AssetUploadError('rejected');
  }
  if (!ticket.ok) throw ticketRefusal(ticket.status, ticket.data);
  const uploadId = ticket.data.uploadId ?? ticket.data.ticketId;
  const multipartTicket = ticket.data.mode === 'multipart' && ticket.data.partSize && ticket.data.totalParts;
  if (!uploadId || (!multipartTicket && !ticket.data.uploadUrl)) throw new AssetUploadError('rejected');

  const transfer = multipartTicket
    ? await uploadMultipartPartsResumable({ uploadId, file, partSize: ticket.data.partSize!, totalParts: ticket.data.totalParts! })
    : await uploadSingleToTicket({ ticket: ticket.data, file, mimeType });
  if (!transfer.ok) {
    abortUploadTicket(uploadId);
    throw new AssetUploadError('rejected', transfer.category === 'too_large' ? 'size' : undefined);
  }

  const confirmBody = { name: file.name, requestId, ...(parentVersionId ? { parentVersionId } : {}) };
  const deadline = Date.now() + UPLOAD_COMMIT_MAX_WAIT_MS;
  let committed: ConfirmUploadPayload;
  try {
    const confirm = await confirmUploadTicket(uploadId, confirmBody);
    if (!confirm.ok) throw uploadResponseError(confirm.status, confirm.data);
    if (confirm.data.state === 'failed') throw committedFailure(confirm.data);
    if (confirm.data.state === 'committed') committed = confirm.data;
    else {
      const poll = await pollUploadConfirmation({ uploadId, body: confirmBody, deadline });
      if (poll.state === 'failed') throw committedFailure(poll.data);
      if (poll.state !== 'committed') throw new AssetUploadError('unknown');
      committed = poll.data;
    }
  } catch (error) {
    if (error instanceof AssetUploadError) throw error;
    throw new AssetUploadError('unknown');
  }

  invalidateAssetListCache();
  const committedAssetId = committed.result?.assetId, versionId = committed.result?.versionId;
  if (!committedAssetId || !versionId) throw new AssetUploadError('unknown');
  try {
    const { asset } = await assetRequest<{ asset: LibraryAsset }>({ action: 'get', assetId: committedAssetId, versionId });
    if (!isConfirmedLibraryAsset(asset, modality)) throw new AssetUploadError('unknown');
    return asset;
  } catch {
    throw new AssetUploadError('unknown');
  }
}
