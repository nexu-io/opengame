import { STUDIO_PRODUCT_LIMITS } from '../../../shared/studio-products.ts';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent.ts';
import type { PilotAttachmentSources, ShelfLocation } from './attachments.ts';

export type StoredProductImageFile = {
  shelf: (ShelfLocation & { revision?: string; etag?: string }) | null;
  mimeType: string;
  sizeBytes: number;
  target: string;
};

export type ResolvedProductImage = {
  assetId: string;
  versionId: string;
  name: string;
  file: StoredProductImageFile;
};

export type ResolvedProductAttachment = {
  kind: 'product';
  productId: string;
  name: string;
  url?: string;
  description?: string;
  images: ResolvedProductImage[];
  unavailableImageCount: number;
};

/** Resolves a saved product attachment's pinned library images into sandbox-mountable files. */
export async function resolveProductAttachment(
  attachment: SuperAgentResourceAttachment,
  sources: Pick<PilotAttachmentSources, 'libraryVersion'>,
  targetPath: (assetId: string, versionId: string, filename: string) => string,
): Promise<ResolvedProductAttachment> {
  const rawImages = Array.isArray(attachment.productImages)
    ? attachment.productImages.slice(0, STUDIO_PRODUCT_LIMITS.images)
    : [];
  const images: ResolvedProductImage[] = [];
  let unavailableImageCount = 0;
  if (sources.libraryVersion) {
    for (const img of rawImages) {
      if (!img || typeof img.assetId !== 'string' || !img.assetId || typeof img.versionId !== 'string' || !img.versionId) {
        unavailableImageCount += 1;
        continue;
      }
      try {
        const version = await sources.libraryVersion(img.assetId, img.versionId);
        if (!version) {
          unavailableImageCount += 1;
          continue;
        }
        images.push({
          assetId: img.assetId,
          versionId: img.versionId,
          name: (typeof img.name === 'string' && img.name) || version.filename,
          file: {
            shelf: version.shelf,
            mimeType: version.mimeType,
            sizeBytes: version.sizeBytes,
            target: targetPath(img.assetId, img.versionId, version.filename),
          },
        });
      } catch {
        // fail-open: keep remaining product images and metadata even if one historical image is unavailable.
        unavailableImageCount += 1;
      }
    }
  } else {
    unavailableImageCount = rawImages.length;
  }
  return {
    kind: 'product',
    productId: attachment.id,
    name: attachment.title,
    ...(attachment.productUrl ? { url: attachment.productUrl } : {}),
    ...(attachment.productDescription ? { description: attachment.productDescription } : {}),
    images,
    unavailableImageCount,
  };
}

/** Formats a resolved saved product attachment for the `<opendesign_turn_attachments>` block. */
export function renderProductAttachmentEntry(
  item: ResolvedProductAttachment,
  placedFields: (file: StoredProductImageFile) => Record<string, unknown>,
  clip: (value: string | undefined, max: number) => string | undefined,
  max: number,
): Record<string, unknown> {
  const labelCap = Math.min(max, 200);
  const urlCap = Math.min(max, 500);
  return {
    type: 'product',
    productId: item.productId,
    name: clip(item.name, labelCap),
    ...(item.url ? { url: clip(item.url, urlCap) } : {}),
    ...(item.description ? { description: clip(item.description, max) } : {}),
    ...(item.unavailableImageCount > 0 ? { unavailableImageCount: item.unavailableImageCount } : {}),
    images: item.images.map(image => ({
      assetId: image.assetId,
      versionId: image.versionId,
      name: clip(image.name, labelCap),
      mimeType: image.file.mimeType,
      sizeBytes: image.file.sizeBytes,
      ...placedFields(image.file),
    })),
  };
}
