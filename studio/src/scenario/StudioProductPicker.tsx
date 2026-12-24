import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { assetMediaUrl } from '../../../shared/asset-library';
import { FieldInput, FieldTextarea } from '../components/ui/FormField';
import { inferUploadMimeType } from '../hooks/cloudDirectUpload';
import type { useToast } from '../hooks/useToast';
import { ensureActiveLocaleNamespaces, useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { uploadLibraryAsset } from '../motion/assetClient';
import { AssetUploadError } from '../motion/assetUploadError';
import { openEntitlementModal, useCloudWebMode } from '../motion/entitlementModalBus';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from '../motion/swrCache';
import { useIsKnownCloudGuest } from '../utils/cloudRuntime';
import { sanitizePhotoTitle } from './adsHubOptions';
import { MAX_PRODUCT_IMAGES, type StudioProduct, type StudioProductImage } from './productLibrary';
import {
  currentStudioProducts,
  deleteStudioProduct,
  refreshStudioProducts,
  saveStudioProduct,
  subscribeStudioProducts,
  updateStudioProduct,
} from './productStore';
import './studioProductDialog.css';

type Draft = {
  key: string;
  id?: string;
  createdAt?: number;
  name: string;
  url: string;
  description: string;
  images: StudioProductImage[];
};

const newDraft = (): Draft => ({ key: crypto.randomUUID(), name: '', url: '', description: '', images: [] });

const draftFromProduct = (product: StudioProduct): Draft => ({
  key: crypto.randomUUID(),
  id: product.id,
  createdAt: product.createdAt,
  name: product.name,
  url: product.url,
  description: product.description,
  images: [...product.images],
});

const imageUrl = (image: StudioProductImage) => assetMediaUrl(image.assetId, image.versionId);

export type StudioProductDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  selected?: StudioProduct | null;
  onSelect?(product: StudioProduct): void;
  onSaved?(product: StudioProduct): void;
  onDeleted?(productId: string): void;
  initialMode?: 'list' | 'add' | 'edit';
  editingProduct?: StudioProduct | null;
  toast: Pick<ReturnType<typeof useToast>, 'showToast'>;
};

/**
 * Reusable "My products" dialog shared across Marketing Studio, scenario workflows, and
 * Workspace Assets: pick a saved product, add a new one with up to 8 photos, or edit/delete
 * existing products in place.
 */
export function StudioProductDialog({
  open,
  onOpenChange,
  selected = null,
  onSelect,
  onSaved,
  onDeleted,
  initialMode = 'list',
  editingProduct = null,
  toast,
}: StudioProductDialogProps) {
  const { t } = useI18n();
  const cloudWeb = useCloudWebMode();
  const knownCloudGuest = useIsKnownCloudGuest();
  const [products, setProducts] = useState<StudioProduct[]>(currentStudioProducts);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const draftKeyRef = useRef<string | null>(null);
  draftKeyRef.current = draft?.key ?? null;
  const epoch = getPrivateStorageEpoch();
  const openedDirectlyIntoForm = initialMode === 'add' || (initialMode === 'edit' && Boolean(editingProduct));

  useEffect(() => subscribePrivateStorageInvalidation(() => {
    onOpenChange(false);
    setProducts([]);
    setDraft(null);
    setUploading(false);
    setDeletingId(null);
  }), [onOpenChange]);

  useEffect(() => subscribeStudioProducts(() => setProducts(currentStudioProducts())), []);

  useEffect(() => {
    if (!open) return;
    void ensureActiveLocaleNamespaces(['scenario']).catch(() => {
      // fail-open: English product labels remain legible if the optional locale chunk fails to load.
    });
    setProducts(currentStudioProducts());
    setUploadError(null);
    if (initialMode === 'edit' && editingProduct) {
      setDraft(draftFromProduct(editingProduct));
    } else if (initialMode === 'add') {
      setDraft(newDraft());
    } else {
      setDraft(null);
    }
    const opened = getPrivateStorageEpoch();
    setLoading(true);
    refreshStudioProducts()
      .then(list => { if (isCurrentPrivateStorageEpoch(opened)) setProducts(list); })
      .catch((error: unknown) => console.warn('[products] Could not load My products', error))
      .finally(() => { if (isCurrentPrivateStorageEpoch(opened)) setLoading(false); });
  }, [open, initialMode, editingProduct]);

  const requireSignInForUpload = () => {
    if (!cloudWeb || !knownCloudGuest) return false;
    onOpenChange(false);
    openEntitlementModal({ mode: 'guest', hookId: 'studio_generate' });
    return true;
  };

  const triggerPhotoPicker = () => {
    if (requireSignInForUpload()) return;
    fileInput.current?.click();
  };

  const addImages = async (files: File[]) => {
    if (requireSignInForUpload()) return;
    const images = files.filter(file => file.type.startsWith('image/') || inferUploadMimeType(file).startsWith('image/'));
    if (!images.length || !draft) return;
    const draftKey = draft.key;
    const startEpoch = getPrivateStorageEpoch();
    const room = MAX_PRODUCT_IMAGES - draft.images.length;
    setUploadError(null);
    if (images.length > room) toast.showToast(t('Up to {count} product photos', { count: MAX_PRODUCT_IMAGES }), 'error', 'feedback');
    setUploading(true);
    try {
      const added: StudioProductImage[] = [];
      let failedMessage: string | null = null;
      for (const file of images.slice(0, Math.max(0, room))) {
        if (!isCurrentPrivateStorageEpoch(startEpoch) || draftKeyRef.current !== draftKey) break;
        try {
          const asset = await uploadLibraryAsset(file);
          if (!isCurrentPrivateStorageEpoch(startEpoch) || draftKeyRef.current !== draftKey) break;
          added.push({ assetId: asset.id, versionId: asset.currentVersionId, name: asset.name || file.name });
        } catch (error) {
          if (!isCurrentPrivateStorageEpoch(startEpoch)) return;
          if (cloudWeb && error instanceof AssetUploadError && error.httpStatus === 401) {
            onOpenChange(false);
            openEntitlementModal({ mode: 'guest', hookId: 'studio_generate' });
            return;
          }
          failedMessage = t('Could not upload {name}', { name: file.name });
          toast.showToast(failedMessage, 'error', 'feedback');
        }
      }
      if (!isCurrentPrivateStorageEpoch(startEpoch)) return;
      if (failedMessage && !added.length) setUploadError(failedMessage);
      // Photos land only in the draft that started the upload, never in one opened after cancelling it.
      setDraft(current => {
        if (!current || current.key !== draftKey) return current;
        const nextImages = [...current.images, ...added].slice(0, MAX_PRODUCT_IMAGES);
        const inferredName = !current.name.trim() && added[0]
          ? sanitizePhotoTitle(added[0].name)
          : '';
        return {
          ...current,
          ...(inferredName ? { name: inferredName } : {}),
          images: nextImages,
        };
      });
    } finally {
      if (isCurrentPrivateStorageEpoch(startEpoch)) setUploading(false);
    }
  };

  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void addImages(files);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    void addImages(Array.from(event.dataTransfer.files));
  };

  const choose = (product: StudioProduct) => {
    onOpenChange(false);
    onSelect?.(product);
  };

  const handleDelete = async (product: StudioProduct) => {
    if (deletingId || !isCurrentPrivateStorageEpoch(epoch)) return;
    setDeletingId(product.id);
    try {
      const list = await deleteStudioProduct(product.id);
      if (!isCurrentPrivateStorageEpoch(epoch)) return;
      setProducts(list);
      onDeleted?.(product.id);
      toast.showToast(t('Product deleted'), 'info', 'feedback');
    } catch (error) {
      console.warn('[products] Could not delete the product', error);
      toast.showToast(t('Could not delete the product. Please try again.'), 'error', 'feedback');
    } finally {
      setDeletingId(null);
    }
  };

  const save = async () => {
    const saveEpoch = getPrivateStorageEpoch();
    if (!draft || saving || !isCurrentPrivateStorageEpoch(saveEpoch)) return;
    if (!draft.images.length) { toast.showToast(t('Add at least one product photo'), 'error', 'feedback'); return; }
    if (!draft.name.trim()) { toast.showToast(t('Fill in {field} first', { field: t('Product name') }), 'error', 'feedback'); return; }
    const saveDraftKey = draft.key;
    const isEditing = Boolean(draft.id);
    const product: StudioProduct = {
      id: draft.id ?? crypto.randomUUID(),
      name: draft.name.trim(),
      url: draft.url.trim(),
      description: draft.description.trim(),
      images: draft.images,
      createdAt: draft.createdAt ?? Date.now(),
    };
    setSaving(true);
    try {
      const list = isEditing ? await updateStudioProduct(product) : await saveStudioProduct(product);
      if (!isCurrentPrivateStorageEpoch(saveEpoch)) return;
      setProducts(list);
    } catch (error) {
      if (!isCurrentPrivateStorageEpoch(saveEpoch)) return;
      console.warn('[products] Could not save the product', error);
      toast.showToast(t('Could not save the product. Please try again.'), 'error', 'feedback');
      return;
    } finally {
      if (isCurrentPrivateStorageEpoch(saveEpoch)) setSaving(false);
    }
    toast.showToast(t(isEditing ? 'Product updated' : 'Product saved to My products'), 'info', 'feedback');
    onSaved?.(product);
    if (draftKeyRef.current !== saveDraftKey) return;
    if (isEditing && !openedDirectlyIntoForm) {
      setDraft(null);
      if (selected?.id === product.id) onSelect?.(product);
      return;
    }
    choose(product);
  };

  const cover = draft?.images[0];
  const dialogMode = draft ? (draft.id ? 'edit' : 'add') : 'list';
  const dialogTitle = draft
    ? t(draft.id ? 'Edit product' : 'Add a product')
    : t('My products');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="hf-overlay-backdrop om-scenario-backdrop" />
        <Dialog.Popup
          className="om-dialog om-studio-product-dialog"
          data-product-dialog={dialogMode}
          onKeyDown={event => event.stopPropagation()}
        >
          <header className="om-studio-product-dialog-head">
            {draft && !openedDirectlyIntoForm && (
              <IconButton
                variant="ghost"
                size="sm"
                aria-label={t('Back')}
                icon={<RemixIcon name="arrow-left-line" size={16} />}
                onClick={() => setDraft(null)}
              />
            )}
            <Dialog.Title className="om-subtitle">{dialogTitle}</Dialog.Title>
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={t('Close')}
              icon={<RemixIcon name="close-line" size={18} />}
              onClick={() => onOpenChange(false)}
            />
          </header>

          {draft ? (
            <div className="om-studio-product-form">
              <div className="om-studio-product-media">
                <Button
                  variant="plain"
                  className="om-studio-product-drop"
                  data-dragging={dragging ? 'true' : undefined}
                  data-has-image={cover ? 'true' : undefined}
                  disabled={uploading}
                  onClick={triggerPhotoPicker}
                  onDragOver={event => { event.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                >
                  {cover ? <img src={imageUrl(cover)} alt="" /> : (
                    <span className="om-studio-product-drop-empty">
                      <RemixIcon name="upload-2-line" size={24} />
                      <strong>{uploading ? t('Uploading…') : t('Upload product photos')}</strong>
                      <span>{t('Drag photos here · up to {count}', { count: MAX_PRODUCT_IMAGES })}</span>
                    </span>
                  )}
                </Button>
                {draft.images.length > 0 && (
                  <div className="om-studio-product-strip">
                    {draft.images.map(image => (
                      <span key={`${image.assetId}:${image.versionId}`} className="om-studio-product-strip-item">
                        <img src={imageUrl(image)} alt="" />
                        <IconButton
                          variant="secondary"
                          size="sm"
                          className="om-studio-product-strip-remove"
                          aria-label={t('Remove {name}', { name: image.name })}
                          icon={<RemixIcon name="close-line" size={12} />}
                          onClick={() => setDraft({ ...draft, images: draft.images.filter(item => item.assetId !== image.assetId || item.versionId !== image.versionId) })}
                        />
                      </span>
                    ))}
                    {draft.images.length < MAX_PRODUCT_IMAGES && (
                      <Button
                        variant="plain"
                        className="om-studio-product-strip-add"
                        aria-label={t('Upload product photos')}
                        disabled={uploading}
                        onClick={triggerPhotoPicker}
                      >
                        <RemixIcon name="add-line" size={16} />
                      </Button>
                    )}
                  </div>
                )}
                {uploadError && (
                  <p className="om-studio-product-upload-error" role="alert">{uploadError}</p>
                )}
                <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={onFiles} />
              </div>
              <div className="om-studio-product-fields">
                <label>
                  <span>{t('Product name')}</span>
                  <FieldInput
                    maxLength={120}
                    placeholder={t('Holiday Weekender Tote')}
                    value={draft.name}
                    onChange={event => setDraft({ ...draft, name: event.target.value })}
                  />
                </label>
                <label>
                  <span>{t('Product link (optional)')}</span>
                  <FieldInput
                    type="url"
                    maxLength={500}
                    placeholder="https://"
                    value={draft.url}
                    onChange={event => setDraft({ ...draft, url: event.target.value })}
                  />
                </label>
                <label>
                  <span>{t('Product details (optional)')}</span>
                  <FieldTextarea
                    rows={4}
                    maxLength={1200}
                    placeholder={t('Materials, standout features and why shoppers buy it')}
                    value={draft.description}
                    onChange={event => setDraft({ ...draft, description: event.target.value })}
                  />
                </label>
                <div className="om-studio-product-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (openedDirectlyIntoForm) onOpenChange(false);
                      else setDraft(null);
                    }}
                  >
                    {t('Cancel')}
                  </Button>
                  <Button variant="primary" size="sm" disabled={uploading || saving} onClick={() => { void save(); }}>
                    {t('Save product')}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="om-studio-product-grid">
              <Button
                variant="plain"
                className="om-studio-product-card om-studio-product-card-add"
                data-product-add
                onClick={() => setDraft(newDraft())}
              >
                <span className="om-studio-product-card-art">
                  <span className="om-studio-product-entry-icon">
                    <RemixIcon name="add-line" size={18} />
                  </span>
                </span>
                <strong>{t('Add a product')}</strong>
              </Button>
              {products.map(product => (
                <div key={product.id} className="om-studio-product-card-shell">
                  <Button
                    variant="plain"
                    className="om-studio-product-card"
                    data-product-item={product.id}
                    aria-pressed={selected?.id === product.id}
                    onClick={() => choose(product)}
                  >
                    <span className="om-studio-product-card-art">
                      {product.images[0] ? <img src={imageUrl(product.images[0])} alt="" loading="lazy" /> : <RemixIcon name="box-3-line" size={20} />}
                      {product.images.length > 1 && (
                        <span className="om-studio-product-card-count">
                          {t('{count} photos', { count: product.images.length })}
                        </span>
                      )}
                    </span>
                    <strong>{product.name}</strong>
                  </Button>
                  <div className="om-studio-product-card-actions">
                    <IconButton
                      variant="plain"
                      size="sm"
                      className="om-studio-product-card-action"
                      aria-label={t('Edit product')}
                      icon={<RemixIcon name="edit-line" size={13} />}
                      onClick={event => {
                        event.stopPropagation();
                        setDraft(draftFromProduct(product));
                      }}
                    />
                    <IconButton
                      variant="plain"
                      size="sm"
                      className="om-studio-product-card-action"
                      aria-label={t('Delete product')}
                      disabled={deletingId === product.id}
                      icon={<RemixIcon name="delete-bin-line" size={13} />}
                      onClick={event => {
                        event.stopPropagation();
                        void handleDelete(product);
                      }}
                    />
                  </div>
                </div>
              ))}
              {!products.length && !loading && (
                <div className="om-studio-product-empty">
                  <RemixIcon name="box-3-line" size={22} />
                  <strong>{t('No products yet')}</strong>
                  <span>{t('Products you add appear here and work in every product studio.')}</span>
                </div>
              )}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Product studios start from a product. Like Higgsfield's product picker: a dialog of
 * product cards led by "Add product"; a product added once stays in My products.
 */
export function StudioProductPicker({ selected, onSelect, toast }: {
  selected: StudioProduct | null;
  onSelect(product: StudioProduct): void;
  toast: Pick<ReturnType<typeof useToast>, 'showToast'>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <>
      {selected ? (
        <div className="om-studio-product-selected" data-product-state="selected">
          <span className="om-studio-product-cover" aria-hidden="true">
            {selected.images[0] ? <img src={imageUrl(selected.images[0])} alt="" /> : <RemixIcon name="box-3-line" size={20} />}
          </span>
          <span className="om-studio-product-copy">
            <small>{t('Product')}</small>
            <strong>{selected.name}</strong>
            <span>{selected.url || t('{count} photos', { count: selected.images.length })}</span>
          </span>
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>{t('Change')}</Button>
        </div>
      ) : (
        <Button variant="plain" className="om-studio-product-entry" data-product-state="empty" onClick={() => setOpen(true)}>
          <span className="om-studio-product-entry-icon" aria-hidden="true"><RemixIcon name="add-line" size={18} /></span>
          <span className="om-studio-product-copy">
            <strong>{t('Add a product')}</strong>
            <span>{t('Start with your product: upload its photos once and reuse them.')}</span>
          </span>
        </Button>
      )}

      <StudioProductDialog
        open={open}
        onOpenChange={setOpen}
        selected={selected}
        onSelect={onSelect}
        toast={toast}
      />
    </>
  );
}
