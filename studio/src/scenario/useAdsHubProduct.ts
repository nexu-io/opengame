import { useCallback, useEffect, useState, type ClipboardEvent, type DragEvent } from 'react';
import { assetMediaUrl } from '../../../shared/asset-library';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { inferUploadMimeType } from '../hooks/cloudDirectUpload';
import type { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { uploadLibraryAsset } from '../motion/assetClient';
import { AssetUploadError } from '../motion/assetUploadError';
import { openEntitlementModal, useCloudWebMode } from '../motion/entitlementModalBus';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from '../motion/swrCache';
import { useIsKnownCloudGuest } from '../utils/cloudRuntime';
import { sanitizePhotoTitle } from './adsHubOptions';
import type { StudioProduct } from './productLibrary';
import { consumePendingAdsProductSelection, saveStudioProduct } from './productStore';
import type { UploadedSeedReference } from './adsStudioSeed';

export type HeroProductPhoto = {
  previewUrl: string;
  uploaded: UploadedSeedReference | null;
  uploading: boolean;
  name: string;
};

/**
 * Manages product selection, drag/paste auto-persistence into My products, and
 * cross-surface handoff from Workspace Assets for the Marketing Studio hero composer.
 */
export function useAdsHubProduct({
  active,
  heroUrl,
  toast,
}: {
  active: boolean;
  heroUrl: string;
  toast: Pick<ReturnType<typeof useToast>, 'showToast'>;
}) {
  const { t } = useI18n();
  const cloudWeb = useCloudWebMode();
  const cloudGuest = useIsKnownCloudGuest();
  const [heroDragOver, setHeroDragOver] = useState(false);
  const [productDialogOpen, setProductDialogOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<StudioProduct | null>(null);
  const [heroPhoto, setHeroPhoto] = useState<HeroProductPhoto | null>(null);

  const handleSelectProduct = useCallback((product: StudioProduct) => {
    setSelectedProduct(product);
    const cover = product.images[0];
    setHeroPhoto(prev => {
      if (prev?.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      if (!cover) return null;
      return {
        previewUrl: assetMediaUrl(cover.assetId, cover.versionId),
        uploaded: {
          reference: { assetId: cover.assetId, versionId: cover.versionId },
          name: product.name || cover.name,
        },
        uploading: false,
        name: product.name || cover.name,
      };
    });
  }, []);

  const clearSelectedProduct = useCallback(() => {
    setSelectedProduct(null);
    setHeroPhoto(null);
  }, []);

  useEffect(() => subscribePrivateStorageInvalidation(() => {
    setProductDialogOpen(false);
    setSelectedProduct(null);
    setHeroPhoto(null);
  }), []);

  useEffect(() => {
    if (!active) return;
    const queued = consumePendingAdsProductSelection();
    if (queued) handleSelectProduct(queued);
  }, [active, handleSelectProduct]);

  useEffect(() => {
    return () => {
      if (heroPhoto?.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(heroPhoto.previewUrl);
      }
    };
  }, [heroPhoto?.previewUrl]);

  const uploadHeroPhotoFile = async (file: File) => {
    const mime = inferUploadMimeType(file);
    if (!mime.startsWith('image/')) {
      toast.showToast(
        t('Please drop or paste an image file (JPG, PNG, WebP)'),
        'error',
        'feedback',
      );
      return;
    }
    if (cloudWeb && cloudGuest) {
      openEntitlementModal({ mode: 'guest', hookId: 'studio_generate' });
      return;
    }
    if (heroPhoto?.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(heroPhoto.previewUrl);
    }
    const displayName = file.name?.trim() || t('pasted-product.png');
    const previewUrl = URL.createObjectURL(file);
    const uploadEpoch = getPrivateStorageEpoch();
    setSelectedProduct(null);
    setHeroPhoto({ previewUrl, uploaded: null, uploading: true, name: displayName });
    try {
      const asset = await uploadLibraryAsset(file);
      if (!isCurrentPrivateStorageEpoch(uploadEpoch)) return;
      const uploadedRef: UploadedSeedReference = {
        reference: { assetId: asset.id, versionId: asset.currentVersionId },
        name: asset.name || displayName,
      };
      const baseTitle = sanitizePhotoTitle(asset.name || displayName)
        || (asset.name || displayName).replace(/\.[^.]+$/, '').trim()
        || t('Untitled product');
      const trimmedInput = heroUrl.trim();
      const inputUrlMatch = trimmedInput.match(/https?:\/\/\S+|www\.\S+/i);
      const inputUrl = inputUrlMatch ? inputUrlMatch[0] : '';
      const inputDesc = inputUrl
        ? trimmedInput.replace(inputUrl, '').replace(/^[\s·—-]+/, '').trim()
        : trimmedInput;
      const savedProduct: StudioProduct = {
        id: crypto.randomUUID(),
        name: baseTitle.slice(0, 120),
        url: inputUrl.slice(0, 500),
        description: inputDesc.slice(0, 1200),
        images: [{ assetId: asset.id, versionId: asset.currentVersionId, name: asset.name || displayName }],
        createdAt: Date.now(),
      };
      let persistedProduct: StudioProduct | null = null;
      let persistFailed = false;
      try {
        await saveStudioProduct(savedProduct);
        if (isCurrentPrivateStorageEpoch(uploadEpoch)) {
          persistedProduct = savedProduct;
        }
      } catch (err) {
        // Fail-open: keep the uploaded reference usable for this run even if product library persistence fails.
        persistFailed = true;
        console.warn('[marketing-studio] Could not persist uploaded product to My products', err);
      }
      if (!isCurrentPrivateStorageEpoch(uploadEpoch)) return;
      setHeroPhoto(prev => {
        if (!prev || prev.previewUrl !== previewUrl) return prev;
        if (persistedProduct) {
          setSelectedProduct(persistedProduct);
          toast.showToast(t('Product saved to My products'), 'info', 'feedback');
        } else if (persistFailed) {
          toast.showToast(t('Could not save the product. Please try again.'), 'error', 'feedback');
        }
        return {
          ...prev,
          uploading: false,
          name: persistedProduct?.name ?? uploadedRef.name,
          uploaded: uploadedRef,
        };
      });
    } catch (err) {
      setHeroPhoto(prev => (prev && prev.previewUrl === previewUrl ? null : prev));
      if (cloudWeb && err instanceof AssetUploadError && err.httpStatus === 401) {
        openEntitlementModal({ mode: 'guest', hookId: 'studio_generate' });
        return;
      }
      toast.showToast(t('Could not upload {name}', { name: displayName }), 'error', 'feedback');
    }
  };

  const handleHeroPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(event.clipboardData?.items ?? []);
    const imageItem = items.find(item => item.kind === 'file' && item.type.startsWith('image/'));
    const pastedFile = imageItem?.getAsFile()
      ?? Array.from(event.clipboardData?.files ?? []).find(file => inferUploadMimeType(file).startsWith('image/'));
    if (!pastedFile) return;
    event.preventDefault();
    void uploadHeroPhotoFile(pastedFile);
  };

  const handleHeroDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!heroDragOver) setHeroDragOver(true);
  };

  const handleHeroDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setHeroDragOver(false);
    }
  };

  const handleHeroDrop = (event: DragEvent<HTMLDivElement>) => {
    setHeroDragOver(false);
    const file = Array.from(event.dataTransfer?.files ?? []).find(item => inferUploadMimeType(item).startsWith('image/'))
      ?? event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    void uploadHeroPhotoFile(file);
  };

  return {
    heroDragOver,
    productDialogOpen,
    setProductDialogOpen,
    selectedProduct,
    heroPhoto,
    handleSelectProduct,
    clearSelectedProduct,
    handleHeroPaste,
    handleHeroDragOver,
    handleHeroDragLeave,
    handleHeroDrop,
  };
}

/** Collects all product image references from a saved product or one-off uploaded hero photo. */
export function resolveHeroProductImages(
  selectedProduct: StudioProduct | null,
  heroPhoto: HeroProductPhoto | null,
): UploadedSeedReference[] {
  if (selectedProduct?.images.length) {
    return selectedProduct.images.map(image => ({
      reference: { assetId: image.assetId, versionId: image.versionId },
      name: image.name || selectedProduct.name,
    }));
  }
  return heroPhoto?.uploaded ? [heroPhoto.uploaded] : [];
}

/** Builds Super Agent attachments for either a structured saved product or raw product photos. */
export function buildHeroProductAttachments(
  selectedProduct: StudioProduct | null,
  productImages: UploadedSeedReference[],
  fallbackSubtitle: string,
): SuperAgentResourceAttachment[] {
  if (selectedProduct) {
    const cover = selectedProduct.images[0];
    return [{
      id: selectedProduct.id,
      kind: 'product',
      title: selectedProduct.name,
      subtitle: selectedProduct.url || selectedProduct.description || fallbackSubtitle,
      previewUrl: cover ? assetMediaUrl(cover.assetId, cover.versionId) : undefined,
      productUrl: selectedProduct.url || undefined,
      productDescription: selectedProduct.description || undefined,
      productImages: selectedProduct.images.map(image => ({
        assetId: image.assetId,
        versionId: image.versionId,
        name: image.name,
      })),
    }];
  }
  return productImages.map(item => ({
    id: item.reference.assetId,
    kind: 'asset',
    title: item.name,
    subtitle: fallbackSubtitle,
    modality: 'image',
    versionId: item.reference.versionId,
    previewUrl: assetMediaUrl(item.reference.assetId, item.reference.versionId),
  }));
}
