import { useMemo } from 'react';
import { Button } from 'open-design-ui/button';
import type { PersonalAgentArtifactItem } from '../../../../shared/personal-agent';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';

const FALLBACK_ASSET_URL_RE = /(?:https?:\/\/[^\s)"'\]]+)?(\/(?:motion-api|cloud-api|api)\/assets\/([a-zA-Z0-9_-]{6,120})\/versions\/([a-zA-Z0-9_-]{6,120})\/(?:file|media))(?:\?[^\s)"'\]]*)?/g;

function extractLegacyAssetItems(text?: string): PersonalAgentArtifactItem[] {
  if (!text) return [];
  const items: PersonalAgentArtifactItem[] = [];
  const seen = new Set<string>();
  FALLBACK_ASSET_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FALLBACK_ASSET_URL_RE.exec(text)) !== null) {
    const basePath = match[1];
    const assetId = match[2];
    const versionId = match[3];
    if (!basePath || !assetId || !versionId) continue;
    const key = `${assetId}:${versionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: `asset-${assetId}-${versionId}`,
      kind: 'asset-image',
      assetId,
      versionId,
      previewUrl: basePath,
      downloadUrl: `${basePath}?download=1`,
      url: basePath,
    });
  }
  return items;
}

function isImageArtifact(item: PersonalAgentArtifactItem): boolean {
  return item.kind === 'asset-image' || Boolean(item.mimeType?.startsWith('image/'));
}

function isVideoArtifact(item: PersonalAgentArtifactItem): boolean {
  return item.kind === 'asset-video' || item.kind === 'motion-export' || Boolean(item.mimeType?.startsWith('video/'));
}

function isAudioArtifact(item: PersonalAgentArtifactItem): boolean {
  return item.kind === 'asset-audio' || Boolean(item.mimeType?.startsWith('audio/'));
}

function isProjectArtifact(item: PersonalAgentArtifactItem): boolean {
  return (item.kind === 'game-project' || item.kind === 'design-project' || item.kind === 'motion-project')
    && Boolean(item.projectId);
}

function projectRoute(item: PersonalAgentArtifactItem): string | null {
  if (!item.projectId) return null;
  if (item.kind === 'game-project') return `/studios/game?game=${encodeURIComponent(item.projectId)}`;
  if (item.kind === 'design-project') return `/design/projects/${encodeURIComponent(item.projectId)}`;
  if (item.kind === 'motion-project') return `/editor/${encodeURIComponent(item.projectId)}`;
  return null;
}

function projectSubtitle(item: PersonalAgentArtifactItem, t: (key: string) => string): string {
  if (item.kind === 'game-project') return t('Playable game');
  if (item.kind === 'design-project') return t('Design');
  if (item.kind === 'motion-project') return t('Motion video');
  return t('Output');
}

function projectIcon(kind: string): 'gamepad-line' | 'clapperboard-line' | 'palette-line' {
  if (kind === 'game-project') return 'gamepad-line';
  if (kind === 'motion-project') return 'clapperboard-line';
  return 'palette-line';
}

function isDeckArtifact(item: PersonalAgentArtifactItem): boolean {
  const haystack = `${item.kind} ${item.title ?? ''} ${item.mimeType ?? ''} ${item.url ?? ''} ${item.downloadUrl ?? ''}`;
  return /(ppt|pptx|presentation|slide|deck)/i.test(haystack);
}

function resolveCopyUrl(rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (typeof window !== 'undefined' && rawUrl.startsWith('/')) {
    return `${window.location.origin}${rawUrl}`;
  }
  return rawUrl;
}

export type PersonalAgentArtifactsProps = {
  artifacts?: PersonalAgentArtifactItem[];
  fallbackText?: string;
  onOpenInternal: (path: string) => void;
  onCopyLink?: (url: string) => void;
};

type ArtifactActionButtonsProps = {
  openHref?: string;
  onOpenInternal?: () => void;
  copyUrl?: string | null;
  downloadHref?: string;
  downloadName?: string;
  onCopyLink?: (url: string) => void;
  t: (key: string) => string;
};

function ArtifactActionButtons({
  openHref,
  onOpenInternal,
  copyUrl,
  downloadHref,
  downloadName,
  onCopyLink,
  t,
}: ArtifactActionButtonsProps) {
  return (
    <span className="om-pa-art-actions">
      {openHref && (
        <a
          className="om-pa-art-btn"
          href={openHref}
          target="_blank"
          rel="noopener noreferrer"
        >
          <RemixIcon name="external-link-line" size={12} />
          <span>{t('Open')}</span>
        </a>
      )}
      {onCopyLink && copyUrl && (
        <Button
          variant="plain"
          type="button"
          className="om-pa-art-btn"
          onClick={() => onCopyLink(resolveCopyUrl(copyUrl))}
        >
          <RemixIcon name="link" size={12} />
          <span>{t('Copy link')}</span>
        </Button>
      )}
      {onOpenInternal && (
        <Button
          variant="plain"
          type="button"
          className="om-pa-art-btn"
          onClick={onOpenInternal}
        >
          <RemixIcon name="arrow-right-up-line" size={12} />
          <span>{t('Open')}</span>
        </Button>
      )}
      {downloadHref && (
        <a
          className="om-pa-art-btn"
          href={downloadHref}
          download={downloadName || ''}
        >
          <RemixIcon name="download-2-line" size={12} />
          <span>{t('Download')}</span>
        </a>
      )}
    </span>
  );
}

type ArtifactMediaFooterProps = {
  as?: 'div' | 'figcaption';
  tone: 'image' | 'video' | 'audio';
  icon: 'image-line' | 'file-video-line' | 'music-2-line';
  title: string;
  dims?: string | null;
  openHref?: string;
  copyUrl: string;
  downloadHref?: string;
  downloadName?: string;
  onCopyLink?: (url: string) => void;
  t: (key: string) => string;
};

function ArtifactMediaFooter({
  as = 'div',
  tone,
  icon,
  title,
  dims,
  openHref,
  copyUrl,
  downloadHref,
  downloadName,
  onCopyLink,
  t,
}: ArtifactMediaFooterProps) {
  const Tag = as;
  return (
    <Tag className="om-pa-art-foot">
      <span className="om-pa-art-meta">
        <span className="om-pa-art-meta-icon" data-tone={tone} aria-hidden="true">
          <RemixIcon name={icon} size={13} />
        </span>
        <span className="om-pa-art-title">{title}</span>
        {dims && <span className="om-pa-art-dim">{dims}</span>}
      </span>
      <ArtifactActionButtons
        openHref={openHref}
        copyUrl={copyUrl}
        downloadHref={downloadHref}
        downloadName={downloadName}
        onCopyLink={onCopyLink}
        t={t}
      />
    </Tag>
  );
}

export function PersonalAgentArtifacts({
  artifacts,
  fallbackText,
  onOpenInternal,
  onCopyLink,
}: PersonalAgentArtifactsProps) {
  const { t } = useI18n();

  const items = useMemo(() => {
    const merged: PersonalAgentArtifactItem[] = [];
    const seen = new Set<string>();
    const add = (item: PersonalAgentArtifactItem) => {
      const key = item.assetId && item.versionId
        ? `${item.assetId}:${item.versionId}`
        : item.projectId
          ? `${item.kind}:${item.projectId}`
          : item.id || `${item.kind}:${item.previewUrl || item.downloadUrl || item.url || ''}`;
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push(item);
    };
    for (const art of artifacts ?? []) add(art);
    for (const fallback of extractLegacyAssetItems(fallbackText)) add(fallback);
    return merged;
  }, [artifacts, fallbackText]);

  if (items.length === 0) return null;

  return (
    <div className="om-pa-artifacts">
      {items.map((item) => {
        const mediaSrc = item.previewUrl || item.url;
        const downloadHref = item.downloadUrl || (mediaSrc ? `${mediaSrc}${mediaSrc.includes('?') ? '&' : '?'}download=1` : undefined);
        const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;

        if (isImageArtifact(item) && mediaSrc) {
          return (
            <figure key={item.id} className="om-pa-art-media">
              <a
                className="om-pa-art-img-link"
                href={mediaSrc}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={item.title || t('Open')}
              >
                <img
                  className="om-pa-art-img"
                  src={mediaSrc}
                  alt={item.title || t('Generated image')}
                  loading="lazy"
                />
              </a>
              <ArtifactMediaFooter
                as="figcaption"
                tone="image"
                icon="image-line"
                title={item.title || t('Generated image')}
                dims={dims}
                openHref={mediaSrc}
                copyUrl={mediaSrc}
                downloadHref={downloadHref}
                downloadName={item.title}
                onCopyLink={onCopyLink}
                t={t}
              />
            </figure>
          );
        }

        if (isVideoArtifact(item) && mediaSrc) {
          return (
            <div key={item.id} className="om-pa-art-media">
              <video
                className="om-pa-art-video"
                src={mediaSrc}
                controls
                playsInline
                preload="metadata"
              />
              <ArtifactMediaFooter
                tone="video"
                icon="file-video-line"
                title={item.title || t('Video')}
                copyUrl={mediaSrc}
                downloadHref={downloadHref}
                downloadName={item.title}
                onCopyLink={onCopyLink}
                t={t}
              />
            </div>
          );
        }

        if (isAudioArtifact(item) && mediaSrc) {
          return (
            <div key={item.id} className="om-pa-art-audio-card">
              <ArtifactMediaFooter
                tone="audio"
                icon="music-2-line"
                title={item.title || t('Audio')}
                copyUrl={mediaSrc}
                downloadHref={downloadHref}
                downloadName={item.title}
                onCopyLink={onCopyLink}
                t={t}
              />
              <audio className="om-pa-art-audio" src={mediaSrc} controls preload="metadata" />
            </div>
          );
        }

        if (isProjectArtifact(item)) {
          const internalPath = projectRoute(item);
          const shareUrl = item.url || internalPath;
          return (
            <div key={item.id} className="om-pa-art-project-card">
              <span className="om-pa-art-project-icon" data-kind={item.kind} aria-hidden="true">
                <RemixIcon name={projectIcon(item.kind)} size={15} />
              </span>
              <div className="om-pa-art-project-copy">
                <span className="om-pa-art-title">{item.title || projectSubtitle(item, t)}</span>
                <span className="om-pa-art-sub">{projectSubtitle(item, t)}</span>
              </div>
              <ArtifactActionButtons
                copyUrl={shareUrl}
                onOpenInternal={internalPath ? () => onOpenInternal(internalPath) : undefined}
                onCopyLink={onCopyLink}
                t={t}
              />
            </div>
          );
        }

        const genericHref = item.previewUrl || item.url || item.downloadUrl;
        if (genericHref) {
          const isDeck = isDeckArtifact(item);
          return (
            <div key={item.id} className="om-pa-art-project-card">
              <span className="om-pa-art-project-icon" data-kind={isDeck ? 'deck' : 'file'} aria-hidden="true">
                <RemixIcon name={isDeck ? 'slideshow-line' : 'file-text-line'} size={15} />
              </span>
              <div className="om-pa-art-project-copy">
                <span className="om-pa-art-title">{item.title || (isDeck ? t('Presentation / Deck') : t('Saved file'))}</span>
                <span className="om-pa-art-sub">{isDeck ? t('Presentation / Deck') : t('Saved file')}</span>
              </div>
              <ArtifactActionButtons
                openHref={genericHref}
                copyUrl={genericHref}
                downloadHref={item.downloadUrl}
                downloadName={item.title}
                onCopyLink={onCopyLink}
                t={t}
              />
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
