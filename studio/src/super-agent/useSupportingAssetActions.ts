import { useCallback, useState } from 'react';
import { SUPER_AGENT_API, type SuperAgentArtifact } from '../../../shared/super-agent';
import { useI18n } from '../i18n/I18n';
import { appendDownloadParam, safeFilenameSlug, triggerFetchDownload } from './ArtifactDeliverableCard';

function downloadExtFor(kind: SuperAgentArtifact['kind']): string {
  if (kind === 'asset-video') return 'mp4';
  if (kind === 'asset-audio') return 'mp3';
  if (kind === 'asset-3d') return 'glb';
  return 'png';
}

export function useSupportingAssetDownload(
  artifact: SuperAgentArtifact | null,
  onNotify?: (message: string, tone?: 'info' | 'error') => void,
) {
  const { t } = useI18n();
  const [downloadBusy, setDownloadBusy] = useState(false);
  const mediaDownloadUrl = artifact?.downloadUrl || (artifact?.url ? appendDownloadParam(artifact.url) : undefined);

  const handleDownload = async () => {
    if (!artifact || !mediaDownloadUrl || downloadBusy) return;
    setDownloadBusy(true);
    try {
      const filename = await triggerFetchDownload(
        mediaDownloadUrl,
        `${safeFilenameSlug(artifact.title, artifact.id)}.${downloadExtFor(artifact.kind)}`,
      );
      onNotify?.(t('Downloaded {name}', { name: filename }), 'info');
    } catch (error) {
      onNotify?.(error instanceof Error ? error.message : t('Download failed'), 'error');
    } finally {
      setDownloadBusy(false);
    }
  };

  return { downloadBusy, mediaDownloadUrl, handleDownload };
}

export function useLiveWorkspaceImages() {
  // A live job can finish before its workspace file is committed. Only
  // expose actions for the exact image version the browser has loaded.
  const [readableImages, setReadableImages] = useState<ReadonlySet<string>>(() => new Set());
  const markReadable = useCallback((url: string) => {
    setReadableImages(prev => prev.has(url) ? prev : new Set(prev).add(url));
  }, []);
  const pendingImage = useCallback((art: SuperAgentArtifact) => {
    if (art.kind !== 'asset-image' || !art.url?.startsWith(`${SUPER_AGENT_API}/file-content?`)) return false;
    const params = new URLSearchParams(art.url.slice(art.url.indexOf('?') + 1));
    return params.get('rootKey')?.startsWith('workspace:') === true && !readableImages.has(art.url);
  }, [readableImages]);

  return { pendingImage, markReadable };
}
