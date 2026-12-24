import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from 'open-design-ui/button';
import { useDialogBehavior } from '../components/ui/useDialogBehavior';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { prepareSocialPreview } from './socialPreview';

export function HomeSocialDialog({ card, onClose, onRemix }: {
  card: ReturnType<typeof prepareSocialPreview>['card'];
  onClose: () => void;
  onRemix: (idea: string) => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const title = zh ? card.titleZh : card.titleEn;
  const copy = zh ? card.zh : card.en;
  const [idea, setIdea] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const hintId = useId();
  useDialogBehavior({ open: true, containerRef, onClose });
  return createPortal(
    <div className="om-hub-lightbox-backdrop" ref={containerRef} tabIndex={-1}
      role="dialog" aria-modal="true" aria-labelledby={titleId}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="om-hub-lightbox-shell">
        <div className="om-hub-lightbox">
          <img className="om-hub-lightbox-aura" src={card.poster} alt="" aria-hidden="true" />
          <div className="om-hub-lightbox-stage">
            <div className="om-hub-lightbox-media" data-portrait="true" style={{ aspectRatio: '9 / 16' }}>
              <video className="om-hub-lightbox-video" src={card.previewVideo} poster={card.poster}
                controls autoPlay loop playsInline aria-label={title} />
            </div>
          </div>
          <aside className="om-hub-lightbox-panel">
            <div className="om-hub-lightbox-top">
              <span className="om-hub-lightbox-index">{zh ? '社媒爆款' : 'Viral on Social'}</span>
              <Button type="button" variant="plain" className="om-hub-lightbox-close" aria-label={t('Close')} onClick={onClose}>
                <RemixIcon name="close-line" size={18} />
              </Button>
            </div>
            <div className="om-hub-lightbox-heading">
              <h2 className="om-hub-lightbox-title" id={titleId}>{title}</h2>
              <div className="om-hub-lightbox-chips">
                <span>{copy.scene}</span><span>{card.aspect}</span><span>{card.seconds}{zh ? ' 秒' : 's'}</span>
              </div>
              <span className="om-hub-lightbox-prompt-head" id={hintId}>
                {copy.hint}
              </span>
            </div>
            <label className="om-hub-lightbox-prompt-box">
              <span className="om-hub-lightbox-prompt-head">{zh ? '创意备注（可选）' : 'Creative notes (optional)'}</span>
              <span className="om-hub-lightbox-prompt-field">
                <textarea className="om-hub-lightbox-prompt" value={idea} onChange={event => setIdea(event.target.value)}
                  placeholder={copy.example}
                  rows={5} aria-describedby={hintId} />
              </span>
            </label>
            <div className="om-hub-lightbox-actions">
              <Button type="button" variant="plain" className="om-hub-lightbox-cta" onClick={() => onRemix(idea.trim())}>
                {zh ? '一键做同款' : 'Remix this look'}
              </Button>
            </div>
          </aside>
        </div>
      </div>
    </div>, document.body,
  );
}
