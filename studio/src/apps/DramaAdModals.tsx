import { Dialog } from '@base-ui/react/dialog';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { DramaAdModelPreset, WorkflowAppRunRecord } from '../../../shared/workflow-apps';
import { Checkbox } from '../components/ui/Checkbox';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import {
  buildExportTreePreview,
  CLONE_PERSONA_POOL,
  CLONE_SCENE_POOL,
  fmtUsd,
  type PricingComparisonRow,
} from './dramaAdHelpers';
import { workflowExportZipUrl } from './workflowAppsClient';

interface DramaAdModalsProps {
  readonly activeSlug: string;
  readonly selectedRun: WorkflowAppRunRecord | null;
  readonly selectedRunPreset: DramaAdModelPreset;
  readonly concurrencyLimit: number;
  readonly pricingRows: readonly PricingComparisonRow[];
  readonly cloneModalOpen: boolean;
  readonly cloneCount: number;
  readonly cloneScenes: readonly string[];
  readonly clonePersonas: readonly string[];
  readonly exportModalOpen: boolean;
  readonly exportIncludes: readonly string[];
  readonly pricingModalOpen: boolean;
  readonly lightboxUrl: string | null;
  readonly onCloneModalOpenChange: (open: boolean) => void;
  readonly onCloneCountChange: (count: number) => void;
  readonly onToggleCloneScene: (scene: string) => void;
  readonly onToggleClonePersona: (persona: string) => void;
  readonly onSubmitCloneVariants: () => void;
  readonly onExportModalOpenChange: (open: boolean) => void;
  readonly onToggleExportInclude: (key: string, enabled: boolean) => void;
  readonly onPricingModalOpenChange: (open: boolean) => void;
  readonly onCloseLightbox: () => void;
}

export function DramaAdModals({
  activeSlug,
  selectedRun,
  selectedRunPreset,
  concurrencyLimit,
  pricingRows,
  cloneModalOpen,
  cloneCount,
  cloneScenes,
  clonePersonas,
  exportModalOpen,
  exportIncludes,
  pricingModalOpen,
  lightboxUrl,
  onCloneModalOpenChange,
  onCloneCountChange,
  onToggleCloneScene,
  onToggleClonePersona,
  onSubmitCloneVariants,
  onExportModalOpenChange,
  onToggleExportInclude,
  onPricingModalOpenChange,
  onCloseLightbox,
}: DramaAdModalsProps) {
  const { t } = useI18n();
  const exportTreePreview = buildExportTreePreview(selectedRun, exportIncludes);

  return (
    <>
      <Dialog.Root open={cloneModalOpen && Boolean(selectedRun)} onOpenChange={onCloneModalOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop className="od-wa-dialog-backdrop" />
          <Dialog.Popup className="od-wa-dialog-popup" aria-label={t('Clone variants')}>
            <div className="od-wa-modal-hd">
              <Dialog.Title className="od-wa-modal-title">
                {t('Clone Winning Ad Variants (Locked Dialogue)')}
              </Dialog.Title>
              <IconButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label={t('Close')}
                icon={<RemixIcon name="close-line" size={15} />}
                onClick={() => onCloneModalOpenChange(false)}
              />
            </div>
            <div className="od-wa-modal-bd">
              <div>
                <div className="od-wa-field-lbl">{t('Variant count')}</div>
                <div className="od-wa-chip-wrap">
                  {[3, 5].map((cnt) => (
                    <Button
                      key={cnt}
                      variant="plain"
                      type="button"
                      className={cloneCount === cnt ? 'od-wa-chip-opt od-wa-chip-opt-active' : 'od-wa-chip-opt'}
                      onClick={() => onCloneCountChange(cnt)}
                    >
                      {t('Clone {count}', { count: cnt })}
                    </Button>
                  ))}
                </div>
              </div>
              <div>
                <div className="od-wa-field-lbl">{t('Scene pool (auto-rotated)')}</div>
                <div className="od-wa-chip-wrap">
                  {CLONE_SCENE_POOL.map((scene) => {
                    const active = cloneScenes.includes(scene);
                    return (
                      <Button
                        key={scene}
                        variant="plain"
                        type="button"
                        className={active ? 'od-wa-chip-opt od-wa-chip-opt-active' : 'od-wa-chip-opt'}
                        onClick={() => onToggleCloneScene(scene)}
                      >
                        {t(scene)}
                      </Button>
                    );
                  })}
                </div>
              </div>
              <div>
                <div className="od-wa-field-lbl">{t('Persona & voice pool')}</div>
                <div className="od-wa-chip-wrap">
                  {CLONE_PERSONA_POOL.map((persona) => {
                    const active = clonePersonas.includes(persona);
                    return (
                      <Button
                        key={persona}
                        variant="plain"
                        type="button"
                        className={active ? 'od-wa-chip-opt od-wa-chip-opt-active' : 'od-wa-chip-opt'}
                        onClick={() => onToggleClonePersona(persona)}
                      >
                        {t(persona)}
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="od-wa-modal-ft">
              <span className="od-wa-mono">
                {t('Est. {usd}', {
                  usd: fmtUsd(cloneCount * (selectedRunPreset.castUsd + selectedRunPreset.videoUsd)),
                })}
              </span>
              <div className="od-wa-head-actions">
                <Button variant="secondary" size="sm" type="button" onClick={() => onCloneModalOpenChange(false)}>
                  {t('Cancel')}
                </Button>
                <Button variant="primary" size="sm" type="button" onClick={onSubmitCloneVariants}>
                  {t('Queue {count} variants', { count: cloneCount })}
                </Button>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={exportModalOpen && Boolean(selectedRun)} onOpenChange={onExportModalOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop className="od-wa-dialog-backdrop" />
          <Dialog.Popup className="od-wa-dialog-popup" aria-label={t('Export ZIP')}>
            <div className="od-wa-modal-hd">
              <Dialog.Title className="od-wa-modal-title">
                {t('Export Editor Handoff Pack (.zip)')}
              </Dialog.Title>
              <IconButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label={t('Close')}
                icon={<RemixIcon name="close-line" size={15} />}
                onClick={() => onExportModalOpenChange(false)}
              />
            </div>
            <div className="od-wa-modal-bd">
              {[
                { key: 'clean', label: t('Clean cut clean.mp4 (subtitle-free, editor primary)') },
                { key: 'raw_clips', label: t('All raw clips (raw_clips/01..06.mp4)') },
                { key: 'film', label: t('Final subtitled reference film.mp4') },
                { key: 'subs', label: t('Timecoded subtitles subs.srt') },
                { key: 'cast', label: t('3:2 turnaround sheet cast.png') },
                { key: 'plan', label: t('Director storyboard plan.json') },
              ].map((item) => {
                const checked = exportIncludes.includes(item.key);
                return (
                  <label key={item.key} className="od-wa-check-row">
                    <Checkbox
                      checked={checked}
                      aria-label={item.label}
                      onCheckedChange={(on) => onToggleExportInclude(item.key, on)}
                    />
                    <span>{item.label}</span>
                  </label>
                );
              })}
              <pre className="od-wa-code-box">{exportTreePreview}</pre>
            </div>
            <div className="od-wa-modal-ft">
              <span className="od-wa-field-dim">{selectedRun?.title}</span>
              <div className="od-wa-head-actions">
                <Button variant="secondary" size="sm" type="button" onClick={() => onExportModalOpenChange(false)}>
                  {t('Cancel')}
                </Button>
                {selectedRun && (
                  <a
                    href={workflowExportZipUrl(activeSlug, selectedRun.runId, exportIncludes)}
                    className={buttonClasses('primary', buttonSizes.sm)}
                    download
                    onClick={() => onExportModalOpenChange(false)}
                  >
                    <RemixIcon name="download-2-line" size={13} />
                    <span>{t('Download .zip')}</span>
                  </a>
                )}
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={pricingModalOpen} onOpenChange={onPricingModalOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop className="od-wa-dialog-backdrop" />
          <Dialog.Popup className="od-wa-dialog-popup od-wa-dialog-popup-wide" aria-label={t('Compare pricing')}>
            <div className="od-wa-modal-hd">
              <Dialog.Title className="od-wa-modal-title">
                {t('Workspace Shared Concurrency & Model Pricing (USD)')}
              </Dialog.Title>
              <IconButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label={t('Close')}
                icon={<RemixIcon name="close-line" size={15} />}
                onClick={() => onPricingModalOpenChange(false)}
              />
            </div>
            <div className="od-wa-modal-bd">
              <div className="od-wa-price-wrap">
                <table className="od-wa-price-tbl">
                  <thead>
                    <tr>
                      <th scope="col">{t('Video engine')}</th>
                      <th scope="col">{t('Est. per ad')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pricingRows.map(({ key, label, translateLabel, isSelected, preset, description }) => (
                      <tr key={key} className={isSelected ? 'od-wa-price-row-active' : undefined}>
                        <td>
                          <strong>{translateLabel ? t(label) : label}</strong>
                          <div className="od-wa-field-dim">
                            {preset ? `${t(preset.discountBadge)} · ${t(preset.useCase)}` : description}
                          </div>
                        </td>
                        <td>
                          {preset
                            ? <span className="od-wa-mono">{fmtUsd(preset.castUsd + preset.videoUsd)}</span>
                            : <span className="od-wa-field-dim">{t('Estimate unavailable')}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="od-wa-modal-ft">
              <span className="od-wa-field-dim">
                {t('Workspace concurrency limit: {limit}', { limit: concurrencyLimit })}
              </span>
              <Button variant="primary" size="sm" type="button" onClick={() => onPricingModalOpenChange(false)}>
                {t('Close')}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(lightboxUrl)} onOpenChange={(open) => { if (!open) onCloseLightbox(); }}>
        <Dialog.Portal>
          <Dialog.Backdrop className="od-wa-dialog-backdrop" />
          <Dialog.Popup className="od-wa-lightbox-popup" aria-label={t('Zoom preview')}>
            {lightboxUrl && (
              <img
                src={lightboxUrl}
                alt={t('Zoom preview')}
                className="od-wa-lightbox-img"
                onClick={onCloseLightbox}
              />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
