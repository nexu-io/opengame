import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../../../packages/design-system/react/RemixIcons';
import { useI18n } from '../i18n/I18n';
import {
  cssColorToHex,
  formatVisualColorInput,
  sanitizeVisualHref,
  sanitizeVisualImageSrc,
  type VisualElementPatch,
  type VisualSelectedElement,
} from './visualEditEngine';

export interface VisualEditPanelProps {
  selected: VisualSelectedElement | null;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  conflict: boolean;
  agentBusy?: boolean;
  onApplyPatch: (patch: VisualElementPatch) => void;
  onSelectAncestor?: (selector: string, elementId?: string) => void;
  onUploadImage?: (file: File) => Promise<string | null>;
  onUndo: () => void;
  onRedo: () => void;
  onSave: (overwrite?: boolean) => void;
  onDiscard: () => void;
  onClose: () => void;
}

function parsePx(val: string | undefined): string {
  if (!val) return '';
  const m = /^-?(\d+(?:\.\d+)?)px$/i.exec(val.trim());
  return m ? m[1]! : val.trim();
}

export function VisualEditPanel({
  selected,
  dirty,
  canUndo,
  canRedo,
  saving,
  conflict,
  agentBusy = false,
  onApplyPatch,
  onSelectAncestor,
  onUploadImage,
  onUndo,
  onRedo,
  onSave,
  onDiscard,
  onClose,
}: VisualEditPanelProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [hrefDraft, setHrefDraft] = useState<string>(selected?.href ?? '');
  const [imageSrcDraft, setImageSrcDraft] = useState<string>(selected?.imageSrc ?? '');

  useEffect(() => {
    setHrefDraft(selected?.href ?? '');
    setImageSrcDraft(selected?.imageSrc ?? '');
    setUrlError(null);
  }, [selected?.selector, selected?.elementId, selected?.href, selected?.imageSrc]);

  const disabled = saving || agentBusy;

  const handleImageFile = async (file: File) => {
    setUrlError(null);
    setUploadingImage(true);
    try {
      if (onUploadImage) {
        const assetPath = await onUploadImage(file);
        if (assetPath) onApplyPatch({ imageSrc: assetPath });
        return;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read image'));
        reader.readAsDataURL(file);
      });
      const safe = sanitizeVisualImageSrc(dataUrl);
      if (safe) onApplyPatch({ imageSrc: safe });
    } finally {
      setUploadingImage(false);
    }
  };

  return (
    <aside className="om-design-visual-panel" aria-label={t('Visual edit panel')}>
      <div className="om-design-visual-panel-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <RemixIcon name="magic-line" size={15} />
          <strong>{t('Visual Edit')}</strong>
          {dirty && <span className="om-design-badge">{t('Unsaved')}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <IconButton
            aria-label={t('Undo')}
            disabled={!canUndo || disabled}
            icon={<RemixIcon name="arrow-go-back-line" size={14} />}
            onClick={onUndo}
          />
          <IconButton
            aria-label={t('Redo')}
            disabled={!canRedo || disabled}
            icon={<RemixIcon name="arrow-go-forward-line" size={14} />}
            onClick={onRedo}
          />
          <IconButton
            aria-label={t('Close')}
            icon={<RemixIcon name="close-line" size={14} />}
            onClick={onClose}
          />
        </div>
      </div>

      {agentBusy && (
        <div className="om-design-visual-notice" role="status">
          {t('AI is currently editing this project. Visual editing will resume once it finishes.')}
        </div>
      )}

      {conflict && (
        <div className="om-design-visual-conflict" role="alert">
          <p>{t('Project changed externally since you started editing.')}</p>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button type="button" size="sm" variant="primary" disabled={disabled} onClick={() => onSave(true)}>
              {t('Overwrite with my edits')}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onDiscard}>
              {t('Discard & reload latest')}
            </Button>
          </div>
        </div>
      )}

      <div className="om-design-visual-panel-body">
        {!selected ? (
          <div className="om-design-visual-empty">
            <RemixIcon name="cursor-line" size={22} />
            <p>{t('Click any element on the canvas to edit its text, image, colors, spacing, radius or link.')}</p>
          </div>
        ) : (
          <>
            <div className="om-design-visual-el-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span className="om-design-badge">&lt;{selected.tagName}&gt;</span>
                <span className="om-design-visual-el-label" title={selected.label}>{selected.label}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled}
                icon={<RemixIcon name="delete-bin-line" size={14} />}
                onClick={() => onApplyPatch({ delete: true })}
              >
                {t('Delete')}
              </Button>
            </div>

            {selected.ancestors && selected.ancestors.length > 0 && onSelectAncestor && (
              <nav className="om-design-visual-breadcrumb" aria-label={t('Element hierarchy')}>
                {selected.ancestors.map((anc, idx) => (
                  <span key={`${anc.selector}-${idx}`} className="om-design-visual-crumb-item">
                    <button
                      type="button"
                      className="om-design-visual-crumb-btn"
                      disabled={disabled}
                      onClick={() => onSelectAncestor(anc.selector, anc.elementId)}
                    >
                      {anc.label}
                    </button>
                    <span className="om-design-visual-crumb-sep" aria-hidden="true">›</span>
                  </span>
                ))}
                <span className="om-design-visual-crumb-current">{selected.tagName}</span>
                <button
                  type="button"
                  className="om-design-visual-parent-btn"
                  disabled={disabled}
                  title={t('Select parent')}
                  onClick={() => {
                    const parent = selected.ancestors![selected.ancestors!.length - 1]!;
                    onSelectAncestor(parent.selector, parent.elementId);
                  }}
                >
                  ↑ {t('Select parent')}
                </button>
              </nav>
            )}

            {!selected.isImage && (
              <div className="om-design-visual-field">
                <label htmlFor="om-vis-text">{t('Text')}</label>
                <textarea
                  id="om-vis-text"
                  className="om-design-textarea"
                  rows={3}
                  disabled={disabled}
                  value={selected.text}
                  onChange={e => onApplyPatch({ text: e.target.value })}
                />
              </div>
            )}

            {selected.isImage && (
              <div className="om-design-visual-field">
                <label htmlFor="om-vis-img-src">{t('Image URL')}</label>
                <input
                  id="om-vis-img-src"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled || uploadingImage}
                  value={imageSrcDraft}
                  placeholder="https://... or assets/..."
                  onChange={e => {
                    const nextVal = e.target.value;
                    setImageSrcDraft(nextVal);
                    if (!nextVal.trim()) {
                      setUrlError(null);
                      return;
                    }
                    const safe = sanitizeVisualImageSrc(nextVal);
                    if (safe === null) {
                      setUrlError(t('Unsupported image URL scheme'));
                      return;
                    }
                    setUrlError(null);
                    onApplyPatch({ imageSrc: safe });
                  }}
                  onBlur={() => {
                    if (!imageSrcDraft.trim() && selected.imageSrc) {
                      onApplyPatch({ imageSrc: '' });
                    }
                  }}
                />
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={e => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleImageFile(f);
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={uploadingImage}
                    disabled={disabled}
                    icon={<RemixIcon name="upload-2-line" size={14} />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t('Upload image')}
                  </Button>
                </div>
                <label htmlFor="om-vis-img-alt" style={{ marginTop: 6 }}>{t('Alt text')}</label>
                <input
                  id="om-vis-img-alt"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={selected.imageAlt ?? ''}
                  onChange={e => onApplyPatch({ imageAlt: e.target.value })}
                />
              </div>
            )}

            {selected.isLinkOrButton && (
              <div className="om-design-visual-field">
                <label htmlFor="om-vis-href">{t('Link URL')}</label>
                <input
                  id="om-vis-href"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={hrefDraft}
                  placeholder="https://example.com"
                  onChange={e => {
                    const nextVal = e.target.value;
                    setHrefDraft(nextVal);
                    // Do not strip existing href mid-typing (e.g. clear-then-type) or on invalid schemes.
                    if (!nextVal.trim()) {
                      setUrlError(null);
                      return;
                    }
                    const safe = sanitizeVisualHref(nextVal);
                    if (safe === null) {
                      setUrlError(t('Unsupported link URL scheme'));
                      return;
                    }
                    setUrlError(null);
                    onApplyPatch({ href: safe });
                  }}
                  onBlur={() => {
                    if (!hrefDraft.trim() && selected.href) {
                      onApplyPatch({ href: '' });
                    }
                  }}
                />
              </div>
            )}

            {urlError && <p className="om-design-visual-error" role="alert">{urlError}</p>}

            <div className="om-design-visual-section-title">{t('Style')}</div>

            <div className="om-design-visual-grid">
              <div className="om-design-visual-field">
                <label htmlFor="om-vis-color">{t('Text color')}</label>
                <div className="om-design-visual-color-row">
                  <input
                    id="om-vis-color"
                    type="color"
                    disabled={disabled}
                    value={cssColorToHex(selected.styles.color, '#111827')}
                    onChange={e => onApplyPatch({ color: e.target.value })}
                  />
                  <input
                    type="text"
                    aria-label={t('Text color value')}
                    className="om-design-visual-input"
                    disabled={disabled}
                    value={formatVisualColorInput(selected.styles.color)}
                    onChange={e => onApplyPatch({ color: e.target.value })}
                  />
                </div>
              </div>

              <div className="om-design-visual-field">
                <label htmlFor="om-vis-bg">{t('Background')}</label>
                <div className="om-design-visual-color-row">
                  <input
                    id="om-vis-bg"
                    type="color"
                    disabled={disabled}
                    value={cssColorToHex(selected.styles.backgroundColor, '#ffffff')}
                    onChange={e => onApplyPatch({ backgroundColor: e.target.value })}
                  />
                  <input
                    type="text"
                    aria-label={t('Background value')}
                    className="om-design-visual-input"
                    disabled={disabled}
                    value={formatVisualColorInput(selected.styles.backgroundColor)}
                    onChange={e => onApplyPatch({ backgroundColor: e.target.value })}
                  />
                </div>
              </div>

              <div className="om-design-visual-field">
                <label htmlFor="om-vis-font-size">{t('Font size')}</label>
                <input
                  id="om-vis-font-size"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={parsePx(selected.styles.fontSize) ? `${parsePx(selected.styles.fontSize)}px` : selected.styles.fontSize}
                  placeholder="16px"
                  onChange={e => onApplyPatch({ fontSize: e.target.value })}
                />
              </div>

              <div className="om-design-visual-field">
                <label htmlFor="om-vis-radius">{t('Border radius')}</label>
                <input
                  id="om-vis-radius"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={selected.styles.borderRadius}
                  placeholder="8px"
                  onChange={e => onApplyPatch({ borderRadius: e.target.value })}
                />
              </div>

              <div className="om-design-visual-field">
                <label htmlFor="om-vis-padding">{t('Padding')}</label>
                <input
                  id="om-vis-padding"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={selected.styles.padding}
                  placeholder="12px 16px"
                  onChange={e => onApplyPatch({ padding: e.target.value })}
                />
              </div>

              <div className="om-design-visual-field">
                <label htmlFor="om-vis-margin">{t('Margin')}</label>
                <input
                  id="om-vis-margin"
                  type="text"
                  className="om-design-visual-input"
                  disabled={disabled}
                  value={selected.styles.margin}
                  placeholder="0px"
                  onChange={e => onApplyPatch({ margin: e.target.value })}
                />
              </div>
            </div>
          </>
        )}
      </div>

      <div className="om-design-visual-panel-foot">
        <Button type="button" size="sm" variant="ghost" disabled={!dirty || saving} onClick={onDiscard}>
          {t('Discard')}
        </Button>
        <Button type="button" size="sm" variant="primary" loading={saving} disabled={!dirty || disabled} onClick={() => onSave(false)}>
          {t('Save as new version')}
        </Button>
      </div>
    </aside>
  );
}
