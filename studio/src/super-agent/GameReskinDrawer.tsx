import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { GameCard } from '../../../shared/game-contract';
import { GAME_RESKIN_PRESETS, type GameReskinPreset } from '../../../shared/game-reskin';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { coverUrl, genreCovers, genreLabels } from '../motion/game/gameCatalog';
import { localizedGameTitle, type GameReskinSubmission } from '../motion/game/gameSuperAgent';
import { GAME_RESKIN_PRESET_ART } from './reskinPresetsArt';
import { uploadSuperAgentFile } from './superAgentClient';
import './GameReskinDrawer.css';

const MAX_CLOUD_REFERENCE_BYTES = 1_850_000;
const ACCEPTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ACCEPTED_IMAGE_EXT = /\.(?:png|jpe?g|webp)$/i;

export interface GameReskinDrawerProps {
  template: GameCard | null;
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (submission: GameReskinSubmission) => Promise<void> | void;
  onResourcesUploaded?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
}

function isSupportedReferenceImage(file: File): boolean {
  const mime = (file.type || '').toLowerCase().split(';')[0].trim();
  if (mime && ACCEPTED_IMAGE_MIME.has(mime)) return true;
  return ACCEPTED_IMAGE_EXT.test(file.name || '');
}

/**
 * Downscale oversized PNG/JPEG/WebP reference screenshots so they stay safely under
 * OpenDesign Cloud's 2 MiB reference-image limit without blocking the user.
 */
async function prepareReferenceImageFile(file: File): Promise<File> {
  if (file.size <= MAX_CLOUD_REFERENCE_BYTES || typeof document === 'undefined' || typeof Image === 'undefined') {
    return file;
  }
  const objectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(file)
    : null;
  if (!objectUrl) return file;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });
    const maxEdge = 1536;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    for (const [mime, ext, quality] of [
      ['image/webp', '.webp', 0.86],
      ['image/jpeg', '.jpg', 0.84],
      ['image/jpeg', '.jpg', 0.72],
    ] as const) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality));
      if (blob && blob.size > 0 && blob.size <= MAX_CLOUD_REFERENCE_BYTES) {
        const stem = (file.name || 'style-reference').replace(/\.[^.]+$/, '');
        return new File([blob], `${stem}${ext}`, { type: mime });
      }
    }
    return file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function GameReskinDrawer({
  template,
  submitting = false,
  onClose,
  onSubmit,
  onResourcesUploaded,
  onNotify,
}: GameReskinDrawerProps) {
  const { t, locale } = useI18n();
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [customPrompt, setCustomPrompt] = useState('');
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [referenceAttachment, setReferenceAttachment] = useState<SuperAgentResourceAttachment | null>(null);
  const [uploadingRef, setUploadingRef] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevTemplateIdRef = useRef<string | null>(null);

  useEffect(() => {
    const nextId = template?.id ?? null;
    if (nextId !== prevTemplateIdRef.current) {
      prevTemplateIdRef.current = nextId;
      setSelectedPresetId(null);
      setCustomPrompt('');
      setNotesExpanded(false);
      setReferenceAttachment(null);
      setUploadingRef(false);
      setDragOver(false);
    }
  }, [template?.id]);

  if (!template) return null;

  const selectedPreset: GameReskinPreset | null =
    GAME_RESKIN_PRESETS.find(item => item.id === selectedPresetId) ?? null;
  const displayTitle = localizedGameTitle(template, locale).trim() || template.title;
  const templateCover = coverUrl(template) ?? genreCovers[template.genre];
  const hasSelection = Boolean(selectedPreset || customPrompt.trim() || referenceAttachment);
  const canLaunch = hasSelection && !uploadingRef && !submitting;

  const handleUploadFile = async (file: File | null | undefined) => {
    if (!file || uploadingRef) return;
    if (!isSupportedReferenceImage(file)) {
      onNotify?.(t('Please upload a PNG, JPEG, or WebP reference image.'), 'error');
      return;
    }
    setUploadingRef(true);
    try {
      const prepared = await prepareReferenceImageFile(file);
      const uploaded = await uploadSuperAgentFile(prepared);
      setReferenceAttachment(uploaded);
      if (uploaded.kind === 'asset') onResourcesUploaded?.();
    } catch (error) {
      onNotify?.(
        error instanceof Error ? error.message : t('Could not upload reference image'),
        'error',
      );
    } finally {
      setUploadingRef(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirm = async () => {
    if (!canLaunch) return;
    await onSubmit({
      template,
      preset: selectedPreset,
      customPrompt: customPrompt.trim(),
      referenceAttachment,
    });
  };

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !submitting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="om-sa-reskin-backdrop" />
        <Dialog.Popup
          className="om-sa-reskin-drawer"
          aria-label={t('One-click reskin')}
          onKeyDown={event => {
            event.stopPropagation();
          }}
          onPaste={event => {
            const items = Array.from(event.clipboardData?.items ?? []);
            const imgItem = items.find(item => item.kind === 'file' && item.type.startsWith('image/'));
            const pastedFile = imgItem?.getAsFile();
            if (pastedFile) {
              event.preventDefault();
              void handleUploadFile(pastedFile);
            }
          }}
        >
          <header className="om-sa-reskin-header">
            <div className="om-sa-reskin-title-group">
              <Dialog.Title className="om-sa-reskin-title">
                <RemixIcon name="palette-line" size={16} />
                <span>{t('One-click reskin')}</span>
              </Dialog.Title>
            </div>
            <IconButton
              variant="plain"
              type="button"
              aria-label={t('Close')}
              disabled={submitting}
              onClick={onClose}
              icon={<RemixIcon name="close-line" size={16} />}
            />
          </header>

          <div className="om-sa-reskin-body">
            <div className="om-sa-reskin-template-card">
              <div className="om-sa-reskin-template-thumb" aria-hidden="true">
                {templateCover ? (
                  <img src={templateCover} alt="" />
                ) : (
                  <RemixIcon name="gamepad-line" size={20} />
                )}
              </div>
              <div className="om-sa-reskin-template-meta">
                <div className="om-sa-reskin-template-name">{displayTitle}</div>
                <div className="om-sa-reskin-template-tags">
                  <span>{t(genreLabels[template.genre])}</span>
                  <span>·</span>
                  <span>{template.orientation === 'portrait' ? '9:16' : '16:9'}</span>
                </div>
              </div>
              <div className="om-sa-reskin-lock-note">
                <span>
                  {!template.external
                    ? t('Core gameplay & controls stay locked — only visuals, UI & audio are restyled.')
                    : t('Core gameplay & controls are faithfully recreated in your chosen visual style as an editable game.')}
                </span>
              </div>
            </div>

            <section className="om-sa-reskin-section" aria-labelledby="om-sa-reskin-styles-heading">
              <div className="om-sa-reskin-section-head">
                <h3 id="om-sa-reskin-styles-heading">{t('Choose a visual style')}</h3>
                {selectedPreset && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-reskin-clear-btn"
                    onClick={() => setSelectedPresetId(null)}
                  >
                    {t('Clear style')}
                  </Button>
                )}
              </div>
              <div className="om-sa-reskin-preset-grid" role="radiogroup" aria-label={t('Choose a visual style')}>
                {GAME_RESKIN_PRESETS.map(preset => {
                  const active = selectedPresetId === preset.id;
                  const previewArt = GAME_RESKIN_PRESET_ART[preset.id];
                  return (
                    <Button
                      key={preset.id}
                      variant="plain"
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-active={active || undefined}
                      className="om-sa-reskin-preset-card"
                      onClick={() => setSelectedPresetId(active ? null : preset.id)}
                    >
                      <div className="om-sa-reskin-preset-media" aria-hidden="true">
                        <img src={previewArt} alt="" loading="lazy" decoding="async" />
                        <span className="om-sa-reskin-preset-check">
                          {active && <RemixIcon name="check-line" size={12} />}
                        </span>
                      </div>
                      <div className="om-sa-reskin-preset-body">
                        <strong className="om-sa-reskin-preset-name" title={t(preset.name)}>
                          {t(preset.name)}
                        </strong>
                        <span className="om-sa-reskin-preset-tag" title={t(preset.tag)}>
                          {t(preset.tag)}
                        </span>
                      </div>
                    </Button>
                  );
                })}
              </div>
            </section>

            <section className="om-sa-reskin-section" aria-labelledby="om-sa-reskin-ref-heading">
              <div className="om-sa-reskin-section-head">
                <h3 id="om-sa-reskin-ref-heading">{t('Upload visual reference image (optional)')}</h3>
              </div>

              <div className="om-sa-reskin-field">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="om-sa-reskin-file-input"
                  onChange={event => void handleUploadFile(event.target.files?.[0])}
                />
                {referenceAttachment ? (
                  <div className="om-sa-reskin-ref-preview">
                    <div className="om-sa-reskin-ref-thumb">
                      {referenceAttachment.previewUrl ? (
                        <img src={referenceAttachment.previewUrl} alt={referenceAttachment.title} />
                      ) : (
                        <RemixIcon name="image-line" size={20} />
                      )}
                    </div>
                    <div className="om-sa-reskin-ref-info">
                      <strong>{referenceAttachment.title}</strong>
                      <span>{t('Uploaded to workspace assets · used as visual style reference')}</span>
                    </div>
                    <div className="om-sa-reskin-ref-actions">
                      <Button
                        variant="plain"
                        type="button"
                        className="om-sa-reskin-ref-replace"
                        disabled={uploadingRef || submitting}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {t('Replace')}
                      </Button>
                      <IconButton
                        variant="plain"
                        type="button"
                        aria-label={t('Remove reference image')}
                        disabled={uploadingRef || submitting}
                        onClick={() => setReferenceAttachment(null)}
                        icon={<RemixIcon name="delete-bin-line" size={14} />}
                      />
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-reskin-upload-zone"
                    data-drag-over={dragOver || undefined}
                    disabled={uploadingRef || submitting}
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={event => {
                      event.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={event => {
                      event.preventDefault();
                      setDragOver(false);
                      void handleUploadFile(event.dataTransfer?.files?.[0]);
                    }}
                  >
                    <span className="om-sa-reskin-upload-icon" aria-hidden="true">
                      <RemixIcon name={uploadingRef ? 'loader-4-line' : 'upload-2-line'} size={18} />
                    </span>
                    <span className="om-sa-reskin-upload-text">
                      <strong>{uploadingRef ? t('Uploading reference image…') : t('Upload style reference image')}</strong>
                      <span>{t('PNG, JPEG, or WebP · click, drop, or paste an image')}</span>
                    </span>
                  </Button>
                )}
              </div>

              <div className="om-sa-reskin-notes-box" data-expanded={notesExpanded || undefined}>
                <Button
                  variant="plain"
                  type="button"
                  className="om-sa-reskin-notes-toggle"
                  aria-expanded={notesExpanded}
                  disabled={submitting}
                  onClick={() => setNotesExpanded(prev => !prev)}
                >
                  <span className="om-sa-reskin-notes-toggle-left">
                    <RemixIcon name="edit-2-line" size={14} />
                    <span>{t('Add theme or character details')}</span>
                    {!notesExpanded && customPrompt.trim() && (
                      <span className="om-sa-reskin-notes-filled">{t('Added')}</span>
                    )}
                  </span>
                  <span className="om-sa-reskin-notes-toggle-right">
                    <span className="om-sa-reskin-optional">{t('Optional')}</span>
                    <RemixIcon name={notesExpanded ? 'arrow-up-s-line' : 'arrow-down-s-line'} size={15} />
                  </span>
                </Button>

                {notesExpanded && (
                  <div className="om-sa-reskin-notes-panel">
                    <textarea
                      className="om-sa-reskin-textarea"
                      rows={2}
                      value={customPrompt}
                      disabled={submitting}
                      aria-label={t('Add theme or character details')}
                      placeholder={t('e.g. Swap hero to a corgi, holiday red-gold palette, snowy backdrop…')}
                      onChange={event => setCustomPrompt(event.target.value)}
                    />
                  </div>
                )}
              </div>
            </section>
          </div>

          <footer className="om-sa-reskin-footer">
            <div className="om-sa-reskin-footer-actions">
              <Button
                variant="plain"
                type="button"
                className="om-sa-reskin-cancel-btn"
                disabled={submitting}
                onClick={onClose}
              >
                {t('Cancel')}
              </Button>
              <Button
                variant="primary"
                type="button"
                className="om-sa-reskin-submit-btn"
                loading={submitting}
                disabled={!canLaunch}
                icon={<RemixIcon name="sparkling-line" size={14} />}
                onClick={() => void handleConfirm()}
              >
                {t('Start reskin')}
              </Button>
            </div>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
