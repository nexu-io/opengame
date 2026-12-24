import { useCallback, useMemo, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import {
  ArtifactDeliverableCard,
  artifactDeliverableMeta,
  safeFilenameSlug,
  triggerFetchDownload,
  type ArtifactDeliverableCardProps,
} from './ArtifactDeliverableCard';
import {
  downloadDeliverableKitZip,
  resolveDeliverableDownloadSpec,
} from './deliverableKitZip';
import { resolveArtifactMediaUrl } from './MediaPreviewLightbox';
import { SupportingAssetsSection } from './SupportingAssetsSection';
import './deliverableKitBundle.css';
import { RiArrowRightUpLine, RiDownload2Line, RiPlayFill } from 'open-design-ui/icons';

function isZipBundleArtifact(artifact: SuperAgentArtifact): boolean {
  if (artifact.kind !== 'workspace-file' || !artifact.downloadUrl) return false;
  const lower = (artifact.filePath ?? artifact.title).toLowerCase();
  return lower.endsWith('.zip');
}

const STANDALONE_MEDIA_KIT_KINDS = new Set<SuperAgentArtifact['kind']>([
  'asset-image',
  'asset-video',
  'asset-audio',
  'asset-3d',
]);

/**
 * Activates the unified 1-click Full-Kit Deliverable Sheet when a turn delivers
 * a multi-deliverable kit:
 * - a turn containing a pre-packaged `.zip` bundle alongside other deliverables,
 * - cross-modality primary projects (Design landing page + Motion film), or
 * - a standalone multi-asset media kit (mixed modalities like images + video/audio,
 *   or 3+ generated media deliverables in a single turn).
 */
export function shouldRenderDeliverableKitBundle(
  heroDeliverables: SuperAgentArtifact[],
  supportingAssets: SuperAgentArtifact[] = [],
  options: { preserveIndividualCards?: boolean } = {},
): boolean {
  if (options.preserveIndividualCards) return false;
  if (heroDeliverables.length < 2) return false;
  const hasZip = heroDeliverables.some(isZipBundleArtifact);
  const hasDesign = heroDeliverables.some(a => a.kind === 'design-project' || a.kind === 'web');
  const hasMotion = heroDeliverables.some(a => a.kind === 'motion-project' || a.kind === 'motion-export');
  const hasPrimary = hasDesign || hasMotion || heroDeliverables.some(a => a.kind === 'game-project');
  if (hasZip && (hasPrimary || heroDeliverables.length >= 2)) return true;
  if (hasDesign && hasMotion) return true;

  if (!hasPrimary) {
    const mediaItems = [...heroDeliverables, ...supportingAssets].filter(item =>
      STANDALONE_MEDIA_KIT_KINDS.has(item.kind),
    );
    if (mediaItems.length >= 2) {
      const distinctMediaKinds = new Set(mediaItems.map(item => item.kind));
      if (distinctMediaKinds.size >= 2 || mediaItems.length >= 3) {
        return true;
      }
    }
  }

  return false;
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
  preserveIndividualCards?: boolean;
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
  const cloud = useCloudDisklessMode();
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [downloadingItemId, setDownloadingItemId] = useState<string | null>(null);

  const zipArtifact = useMemo(
    () => heroDeliverables.find(isZipBundleArtifact) ?? null,
    [heroDeliverables],
  );
  const listedDeliverables = useMemo(
    () => (zipArtifact ? heroDeliverables.filter(item => item.id !== zipArtifact.id) : heroDeliverables),
    [heroDeliverables, zipArtifact],
  );
  const allKitArtifacts = useMemo(() => {
    const seen = new Set<string>();
    const combined: SuperAgentArtifact[] = [];
    for (const item of [...listedDeliverables, ...supportingAssets]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
    }
    return combined;
  }, [listedDeliverables, supportingAssets]);

  const visualThumbs = useMemo(() => {
    const candidates = allKitArtifacts.filter(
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
  }, [allKitArtifacts]);

  const packableArtifacts = useMemo(
    () => allKitArtifacts.filter(item => resolveDeliverableDownloadSpec(item, { cloud }) !== null),
    [allKitArtifacts, cloud],
  );

  const primaryProject = listedDeliverables[0] ?? heroDeliverables[0];
  const kitTitle = chatTitle?.trim() || primaryProject?.title || t('Full-channel kit');
  const totalAssets = allKitArtifacts.length;

  const editableProject = useMemo(
    () => listedDeliverables.find(
      item => (item.kind === 'design-project' || item.kind === 'motion-project') && Boolean(item.projectId),
    ) ?? null,
    [listedDeliverables],
  );

  const hasServerZip = Boolean(zipArtifact?.downloadUrl);
  const canClientPackZip = !hasServerZip && packableArtifacts.length >= 2;
  const hasZip = hasServerZip || canClientPackZip;

  const handleDownloadZip = useCallback(async () => {
    if (!hasZip || downloadingZip) return;
    setDownloadingZip(true);
    try {
      if (zipArtifact?.downloadUrl) {
        const fallback = zipArtifact.title.toLowerCase().endsWith('.zip')
          ? zipArtifact.title
          : `${safeFilenameSlug(kitTitle, zipArtifact.id)}.zip`;
        const filename = await triggerFetchDownload(zipArtifact.downloadUrl, fallback);
        onNotify?.(t('Downloaded {name}', { name: filename }), 'info');
      } else {
        const result = await downloadDeliverableKitZip(packableArtifacts, { kitTitle, cloud });
        if (result.failedCount > 0) {
          onNotify?.(
            t('Downloaded {name} ({included} included, {failed} failed)', {
              name: result.filename,
              included: result.includedCount,
              failed: result.failedCount,
            }),
            'error',
          );
        } else {
          onNotify?.(t('Downloaded {name}', { name: result.filename }), 'info');
        }
      }
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : t('Download failed'), 'error');
    } finally {
      setDownloadingZip(false);
    }
  }, [cloud, downloadingZip, hasZip, kitTitle, onNotify, packableArtifacts, t, zipArtifact]);

  const handleDownloadSingleItem = useCallback(async (artifact: SuperAgentArtifact) => {
    if (downloadingItemId) return;
    const spec = resolveDeliverableDownloadSpec(artifact, { cloud });
    if (!spec || spec.method !== 'GET') return;
    setDownloadingItemId(artifact.id);
    try {
      const fallback = `${safeFilenameSlug(artifact.title, artifact.id)}.${spec.defaultExtension}`;
      const filename = await triggerFetchDownload(spec.url, fallback);
      onNotify?.(t('Downloaded {name}', { name: filename }), 'info');
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : t('Download failed'), 'error');
    } finally {
      setDownloadingItemId(null);
    }
  }, [cloud, downloadingItemId, onNotify, t]);

  const handleOpenEditor = useCallback((artifact: SuperAgentArtifact) => {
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
              <RiDownload2Line size={13} aria-hidden="true" />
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
              <RiArrowRightUpLine size={13} aria-hidden="true" />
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
                  onClick={() => onOpenArtifactId(entry.artifact.id)}
                >
                  {entry.isVideo ? (
                    <video src={entry.url} muted playsInline preload="metadata" />
                  ) : (
                    <img src={entry.url} alt="" loading="lazy" decoding="async" />
                  )}
                  {entry.isVideo && !extraCount && (
                    <span className="om-sa-kit-bundle-thumb-play" aria-hidden="true">
                      <RiPlayFill size={10} />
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
          {listedDeliverables.map(artifact => {
            const meta = artifactDeliverableMeta(artifact);
            const isActive = Boolean(activeViewerArtifactId && activeViewerArtifactId === artifact.id);
            const isEditable =
              (artifact.kind === 'design-project' && Boolean(artifact.projectId && onOpenInDesignStudio))
              || (artifact.kind === 'motion-project' && Boolean(artifact.projectId && onOpenInMotionStudio));
            const rowDownloadSpec = !isEditable ? resolveDeliverableDownloadSpec(artifact, { cloud }) : null;
            const canRowDownload = Boolean(rowDownloadSpec && rowDownloadSpec.method === 'GET');
            const isRowDownloading = downloadingItemId === artifact.id;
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
                  onClick={() => onOpenArtifactId(artifact.id)}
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
                {isEditable ? (
                  <Button
                    type="button"
                    variant="plain"
                    className="om-sa-kit-bundle-row-edit"
                    aria-label={`${t('Open editor')}: ${artifact.title}`}
                    onClick={() => handleOpenEditor(artifact)}
                  >
                    <RiArrowRightUpLine size={13} aria-hidden="true" />
                  </Button>
                ) : canRowDownload ? (
                  <Button
                    type="button"
                    variant="plain"
                    className="om-sa-kit-bundle-row-edit"
                    aria-label={`${t('Download')}: ${artifact.title}`}
                    loading={isRowDownloading}
                    disabled={Boolean(downloadingItemId)}
                    onClick={() => void handleDownloadSingleItem(artifact)}
                  >
                    <RemixIcon name="download-2-line" size={13} aria-hidden="true" />
                  </Button>
                ) : null}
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
  generating,
  preserveIndividualCards = false,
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
  const useKitBundle = shouldRenderDeliverableKitBundle(heroDeliverables, supportingAssets, {
    preserveIndividualCards,
  });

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
              generating={generating}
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
