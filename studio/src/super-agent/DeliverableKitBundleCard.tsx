import { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import { sanitizeSnakeEnum, sanitizeV2EntityId } from '../../../tracking/v2/contract';
import type { V2WorkType } from '../../../tracking/v2/enums';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { handleMonetizationGateError } from '../motion/monetization/monetizationGateBus';
import { trackV2ElementClicked } from '../motion/trackingV2';
import {
  ArtifactDeliverableCard,
  artifactDeliverableMeta,
  safeFilenameSlug,
  triggerFetchDownload,
  type ArtifactDeliverableCardProps,
} from './ArtifactDeliverableCard';
import { resolveArtifactMediaUrl } from './MediaPreviewLightbox';
import { SupportingAssetsSection } from './SupportingAssetsSection';
import './deliverableKitBundle.css';

function isZipBundleArtifact(artifact: SuperAgentArtifact): boolean {
  if (artifact.kind !== 'workspace-file' || !artifact.downloadUrl) return false;
  const lower = (artifact.filePath ?? artifact.title).toLowerCase();
  return lower.endsWith('.zip');
}

function isScenarioBundleUrl(url: string): boolean {
  return /\/scenarios\/bundles\//.test(url);
}

function resolveArtifactWorkType(artifact: SuperAgentArtifact | undefined): V2WorkType {
  switch (artifact?.kind) {
    case 'design-project':
    case 'asset-image':
      return 'design';
    case 'web':
      return 'website';
    case 'motion-project':
    case 'motion-export':
    case 'asset-video':
      return 'motion';
    case 'game-project':
      return 'game';
    default:
      return 'other';
  }
}

/**
 * Activates the unified 1-click Full-Kit Deliverable Sheet when a turn delivers
 * a multi-deliverable kit (e.g. Marketing Studio full kit with a ZIP package
 * or cross-modality landing page + motion video deliverables).
 */
export function shouldRenderDeliverableKitBundle(
  heroDeliverables: SuperAgentArtifact[],
): boolean {
  if (heroDeliverables.length < 2) return false;
  const hasZip = heroDeliverables.some(isZipBundleArtifact);
  const hasDesign = heroDeliverables.some(a => a.kind === 'design-project' || a.kind === 'web');
  const hasMotion = heroDeliverables.some(a => a.kind === 'motion-project' || a.kind === 'motion-export');
  const hasPrimary = hasDesign || hasMotion || heroDeliverables.some(a => a.kind === 'game-project');
  if (hasZip && hasPrimary) return true;
  return hasDesign && hasMotion;
}

export type DeliverablesTurnGroupProps = Omit<
  ArtifactDeliverableCardProps,
  'artifact' | 'previewGallery' | 'layout' | 'isActiveInViewer'
> & {
  deliverableArtifacts: SuperAgentArtifact[];
  heroDeliverables: SuperAgentArtifact[];
  supportingAssets: SuperAgentArtifact[];
  heroPreviewGallery: SuperAgentArtifact[];
  useHeroSingleLayout: boolean;
  chatTitle?: string;
  activeViewerArtifactId?: string | null;
};

function DeliverableKitBundleCard({
  heroDeliverables,
  supportingAssets,
  chatTitle,
  activeViewerArtifactId,
  onOpenArtifactId,
  onNotify,
  onOpenInDesignStudio,
  onOpenInMotionStudio,
}: {
  heroDeliverables: SuperAgentArtifact[];
  supportingAssets: SuperAgentArtifact[];
  chatTitle?: string;
  activeViewerArtifactId?: string | null;
  onOpenArtifactId: (artifactId: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onOpenInDesignStudio?: (projectId: string) => void;
  onOpenInMotionStudio?: (projectId: string) => void;
}) {
  const { t } = useI18n();
  const [downloadingZip, setDownloadingZip] = useState(false);

  const zipArtifact = useMemo(
    () => heroDeliverables.find(isZipBundleArtifact) ?? null,
    [heroDeliverables],
  );
  const listedDeliverables = useMemo(
    () => (zipArtifact ? heroDeliverables.filter(item => item.id !== zipArtifact.id) : heroDeliverables),
    [heroDeliverables, zipArtifact],
  );
  const visualThumbs = useMemo(() => {
    const candidates = supportingAssets.filter(
      item => item.kind === 'asset-image' || item.kind === 'asset-video',
    );
    const items: { artifact: SuperAgentArtifact; url: string; isVideo: boolean }[] = [];
    for (const artifact of candidates) {
      const url = resolveArtifactMediaUrl(artifact);
      if (url) {
        items.push({ artifact, url, isVideo: artifact.kind === 'asset-video' });
      }
    }
    return items;
  }, [supportingAssets]);

  const primaryProject = listedDeliverables[0] ?? heroDeliverables[0];
  const kitTitle = chatTitle?.trim() || primaryProject?.title || t('Full-channel kit');
  const totalAssets = listedDeliverables.length + supportingAssets.length;

  const editableProject = useMemo(
    () => listedDeliverables.find(
      item => (item.kind === 'design-project' || item.kind === 'motion-project') && Boolean(item.projectId),
    ) ?? null,
    [listedDeliverables],
  );

  const retryDownloadRef = useRef<(() => Promise<void>) | null>(null);
  const executeZipDownload = useCallback(async () => {
    if (!zipArtifact?.downloadUrl || downloadingZip) return;
    setDownloadingZip(true);
    try {
      const fallback = zipArtifact.title.toLowerCase().endsWith('.zip')
        ? zipArtifact.title
        : `${safeFilenameSlug(kitTitle, zipArtifact.id)}.zip`;
      const filename = await triggerFetchDownload(zipArtifact.downloadUrl, fallback);
      onNotify?.(t('Downloaded {name}', { name: filename }), 'info');
    } catch (error) {
      const workType = resolveArtifactWorkType(primaryProject);
      const onRecovered = () => retryDownloadRef.current?.();
      const gateContext = isScenarioBundleUrl(zipArtifact.downloadUrl)
        ? { pageName: 'creative_studio' as const, studioId: 'ads', workType, modality: 'all' as const, onRecovered }
        : { pageName: 'creative_studio' as const, workType, modality: 'all' as const, onRecovered };
      if (!handleMonetizationGateError(error, gateContext)) {
        onNotify?.(error instanceof Error ? error.message : t('Download failed'), 'error');
      }
    } finally {
      setDownloadingZip(false);
    }
  }, [downloadingZip, kitTitle, onNotify, primaryProject, t, zipArtifact]);
  retryDownloadRef.current = executeZipDownload;

  const handleDownloadZip = useCallback(async () => {
    if (!zipArtifact?.downloadUrl || downloadingZip) return;
    const primaryWorkId = sanitizeV2EntityId(primaryProject?.projectId);
    trackV2ElementClicked(
      {
        page: 'chat',
        area: 'chat_action_card',
        element: 'download_package',
        option_value: 'kit_zip',
        ...(primaryWorkId ? { work_id: primaryWorkId } : {}),
      },
      { studio: 'super_agent', workType: resolveArtifactWorkType(primaryProject) },
    );
    await executeZipDownload();
  }, [downloadingZip, executeZipDownload, primaryProject, zipArtifact]);

  const handleOpenEditor = useCallback((artifact: SuperAgentArtifact) => {
    const workId = sanitizeV2EntityId(artifact.projectId);
    const optionValue = sanitizeSnakeEnum(artifact.kind);
    trackV2ElementClicked(
      {
        page: 'chat',
        area: 'chat_action_card',
        element: 'open_in_editor',
        ...(optionValue ? { option_value: optionValue } : {}),
        ...(workId ? { work_id: workId } : {}),
      },
      { studio: 'super_agent', workType: resolveArtifactWorkType(artifact) },
    );
    if (!artifact.projectId) {
      onOpenArtifactId(artifact.id);
      return;
    }
    if (artifact.kind === 'design-project' && onOpenInDesignStudio) {
      onOpenInDesignStudio(artifact.projectId);
      return;
    }
    if (artifact.kind === 'motion-project' && onOpenInMotionStudio) {
      onOpenInMotionStudio(artifact.projectId);
      return;
    }
    onOpenArtifactId(artifact.id);
  }, [onOpenArtifactId, onOpenInDesignStudio, onOpenInMotionStudio]);

  const hasZip = Boolean(zipArtifact?.downloadUrl);

  return (
    <div className="om-sa-kit-bundle-host">
      <section
        className="om-sa-kit-bundle"
        data-kit-bundle-card=""
        data-has-zip={hasZip ? 'true' : 'false'}
        aria-label={t('Full-kit deliverables')}
      >
        <header className="om-sa-kit-bundle-head">
          <div className="om-sa-kit-bundle-head-copy">
            <h3 className="om-sa-kit-bundle-title" title={kitTitle}>{kitTitle}</h3>
            <span className="om-sa-kit-bundle-sub">
              {t('Full kit · {count} items', { count: totalAssets })}
            </span>
          </div>

          {hasZip ? (
            <Button
              type="button"
              variant="plain"
              size="sm"
              className="om-sa-kit-bundle-cta"
              loading={downloadingZip}
              disabled={downloadingZip}
              onClick={() => void handleDownloadZip()}
            >
              <RemixIcon name="download-2-line" size={13} aria-hidden="true" />
              <span className="om-sa-kit-bundle-cta-full">
                {downloadingZip ? t('Downloading…') : t('Download ZIP')}
              </span>
              <span className="om-sa-kit-bundle-cta-short">
                {downloadingZip ? t('Downloading…') : 'ZIP'}
              </span>
            </Button>
          ) : editableProject ? (
            <Button
              type="button"
              variant="plain"
              size="sm"
              className="om-sa-kit-bundle-cta om-sa-kit-bundle-cta--subtle"
              onClick={() => handleOpenEditor(editableProject)}
            >
              <span className="om-sa-kit-bundle-cta-full">{t('Open editor')}</span>
              <span className="om-sa-kit-bundle-cta-short">{t('Edit')}</span>
              <RemixIcon name="arrow-right-up-line" size={13} aria-hidden="true" />
            </Button>
          ) : null}
        </header>

        {visualThumbs.length > 0 && (
          <div className="om-sa-kit-bundle-thumbs" aria-label={t('Kit visual previews')}>
            {visualThumbs.slice(0, 4).map((entry, index) => {
              const extraCount = index === 3 && visualThumbs.length > 4 ? visualThumbs.length - 4 : 0;
              return (
                <Button
                  key={entry.artifact.id}
                  type="button"
                  variant="plain"
                  className="om-sa-kit-bundle-thumb"
                  aria-label={entry.artifact.title}
                  onClick={() => {
                    const workId = sanitizeV2EntityId(entry.artifact.projectId);
                    const optionValue = sanitizeSnakeEnum(entry.artifact.kind);
                    trackV2ElementClicked(
                      {
                        page: 'chat',
                        area: 'chat_action_card',
                        element: 'open_detail',
                        position: index + 1,
                        ...(optionValue ? { option_value: optionValue } : {}),
                        ...(workId ? { work_id: workId } : {}),
                      },
                      { studio: 'super_agent', workType: resolveArtifactWorkType(entry.artifact) },
                    );
                    onOpenArtifactId(entry.artifact.id);
                  }}
                >
                  {entry.isVideo ? (
                    <video src={entry.url} muted playsInline preload="metadata" />
                  ) : (
                    <img src={entry.url} alt="" loading="lazy" decoding="async" />
                  )}
                  {entry.isVideo && !extraCount && (
                    <span className="om-sa-kit-bundle-thumb-play" aria-hidden="true">
                      <RemixIcon name="play-fill" size={10} />
                    </span>
                  )}
                  {extraCount > 0 && (
                    <span className="om-sa-kit-bundle-thumb-more">+{extraCount}</span>
                  )}
                </Button>
              );
            })}
          </div>
        )}

        <div className="om-sa-kit-bundle-list" role="list">
          {listedDeliverables.map((artifact, index) => {
            const meta = artifactDeliverableMeta(artifact);
            const isActive = Boolean(activeViewerArtifactId && activeViewerArtifactId === artifact.id);
            const isEditable =
              (artifact.kind === 'design-project' && Boolean(artifact.projectId && onOpenInDesignStudio))
              || (artifact.kind === 'motion-project' && Boolean(artifact.projectId && onOpenInMotionStudio));
            return (
              <div
                key={artifact.id}
                role="listitem"
                className="om-sa-kit-bundle-row"
                data-kind={artifact.kind}
                data-artifact-id={artifact.id}
                data-active={isActive ? 'true' : undefined}
              >
                <Button
                  type="button"
                  variant="plain"
                  className="om-sa-kit-bundle-row-main"
                  onClick={() => {
                    const workId = sanitizeV2EntityId(artifact.projectId);
                    const optionValue = sanitizeSnakeEnum(artifact.kind);
                    trackV2ElementClicked(
                      {
                        page: 'chat',
                        area: 'chat_action_card',
                        element: 'open_detail',
                        position: index + 1,
                        ...(optionValue ? { option_value: optionValue } : {}),
                        ...(workId ? { work_id: workId } : {}),
                      },
                      { studio: 'super_agent', workType: resolveArtifactWorkType(artifact) },
                    );
                    onOpenArtifactId(artifact.id);
                  }}
                >
                  <span className="om-sa-kit-bundle-row-icon" aria-hidden="true">
                    <RemixIcon name={meta.icon} size={15} />
                  </span>
                  <span className="om-sa-kit-bundle-row-name" title={artifact.title}>
                    {artifact.title}
                  </span>
                  <span className="om-sa-kit-bundle-row-kind">
                    {isActive ? t('Previewing') : t(meta.typeLabel)}
                  </span>
                </Button>
                {isEditable && (
                  <Button
                    type="button"
                    variant="plain"
                    className="om-sa-kit-bundle-row-edit"
                    aria-label={`${t('Open editor')}: ${artifact.title}`}
                    onClick={() => handleOpenEditor(artifact)}
                  >
                    <RemixIcon name="arrow-right-up-line" size={13} aria-hidden="true" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

export function DeliverablesTurnGroup({
  deliverableArtifacts,
  heroDeliverables,
  supportingAssets,
  heroPreviewGallery,
  useHeroSingleLayout,
  chatId,
  chatTitle,
  activeViewerArtifactId,
  onOpenArtifactId,
  onCopyText,
  onNotify,
  onOpenAccountSettings,
  onOpenInDesignStudio,
  onOpenInMotionStudio,
  onOpenInAssets,
  onOpenInBrandKit,
}: DeliverablesTurnGroupProps) {
  if (deliverableArtifacts.length === 0) return null;
  const useKitBundle = shouldRenderDeliverableKitBundle(heroDeliverables);

  return (
    <div
      className="om-sa-deliverables-group"
      data-layout={useHeroSingleLayout ? 'hero' : useKitBundle ? 'kit-bundle' : undefined}
    >
      {useKitBundle ? (
        <DeliverableKitBundleCard
          heroDeliverables={heroDeliverables}
          supportingAssets={supportingAssets}
          chatTitle={chatTitle}
          activeViewerArtifactId={activeViewerArtifactId}
          onOpenArtifactId={onOpenArtifactId}
          onNotify={onNotify}
          onOpenInDesignStudio={onOpenInDesignStudio}
          onOpenInMotionStudio={onOpenInMotionStudio}
        />
      ) : heroDeliverables.length > 0 ? (
        <div
          className="om-sa-deliverables"
          data-count={heroDeliverables.length === 1 ? 'single' : 'multi'}
          data-layout={useHeroSingleLayout ? 'hero' : undefined}
        >
          {heroDeliverables.map(artifact => (
            <ArtifactDeliverableCard
              key={artifact.id}
              artifact={artifact}
              previewGallery={heroPreviewGallery}
              chatId={chatId}
              layout={useHeroSingleLayout ? 'hero' : 'default'}
              isActiveInViewer={Boolean(activeViewerArtifactId && activeViewerArtifactId === artifact.id)}
              onOpenArtifactId={onOpenArtifactId}
              onCopyText={onCopyText}
              onNotify={onNotify}
              onOpenAccountSettings={onOpenAccountSettings}
              onOpenInDesignStudio={onOpenInDesignStudio}
              onOpenInMotionStudio={onOpenInMotionStudio}
              onOpenInAssets={onOpenInAssets}
              onOpenInBrandKit={onOpenInBrandKit}
            />
          ))}
        </div>
      ) : null}

      {supportingAssets.length > 0 && (
        <SupportingAssetsSection
          assets={supportingAssets}
          onOpenArtifactId={onOpenArtifactId}
          onNotify={onNotify}
          onOpenInAssets={onOpenInAssets}
        />
      )}
    </div>
  );
}
