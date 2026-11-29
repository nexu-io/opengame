import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameCloudStorageBucket, GameCloudStorageObject } from '../../../../shared/game-contract';
import { Tooltip } from '../../components/ui/Tooltip';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { gameBackendApi } from '../../motion/game/gameCatalog';
import { formatBytes, formatShortTime } from './cloudTypes';

export interface GameCloudStorageViewProps {
  gameId: string;
  gameTitle: string;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onSendAgentPrompt?: (prompt: string) => void;
  onOpenSecurity?: () => void;
  onOpenSettings?: () => void;
}

export function GameCloudStorageView({
  gameId,
  gameTitle,
  onNotify,
  onSendAgentPrompt,
  onOpenSecurity,
  onOpenSettings,
}: GameCloudStorageViewProps) {
  const { t } = useI18n();
  const [buckets, setBuckets] = useState<GameCloudStorageBucket[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [creatingBucket, setCreatingBucket] = useState(false);
  const [newBucketName, setNewBucketName] = useState('');
  const [newBucketPublic, setNewBucketPublic] = useState(true);

  const [selectedBucket, setSelectedBucket] = useState<string | null>(null);
  const [prefix, setPrefix] = useState('');
  const [objects, setObjects] = useState<GameCloudStorageObject[]>([]);
  const [bucketTotalBytes, setBucketTotalBytes] = useState(0);
  const [bucketFileCount, setBucketFileCount] = useState(0);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderNameDraft, setFolderNameDraft] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBuckets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await gameBackendApi.storageBuckets(gameId);
      setBuckets(res.buckets ?? []);
    } catch {
      setBuckets([]);
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  const loadObjects = useCallback(async (bucketName: string, nextPrefix = prefix) => {
    setBusy(true);
    try {
      const res = await gameBackendApi.storageObjects(gameId, bucketName, nextPrefix);
      setObjects(res.objects ?? []);
      setBucketTotalBytes(res.totalBytes ?? 0);
      setBucketFileCount(res.fileCount ?? 0);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Failed to load bucket contents'), 'error');
    } finally {
      setBusy(false);
    }
  }, [gameId, onNotify, prefix, t]);

  useEffect(() => {
    void loadBuckets();
  }, [loadBuckets]);

  useEffect(() => {
    if (selectedBucket) {
      void loadObjects(selectedBucket, prefix);
    }
  }, [selectedBucket, prefix, loadObjects]);

  const handleCreateBucket = async () => {
    const clean = newBucketName.trim().toLowerCase();
    if (!clean) return;
    setBusy(true);
    try {
      const created = await gameBackendApi.createBucket(gameId, {
        name: clean,
        public: newBucketPublic,
      });
      setNewBucketName('');
      setCreatingBucket(false);
      await loadBuckets();
      setSelectedBucket(created.name);
      setPrefix('');
      onNotify?.(t('Created bucket "{name}"', { name: created.name }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not create bucket'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBucket = async (name: string) => {
    setBusy(true);
    try {
      await gameBackendApi.deleteBucket(gameId, name);
      if (selectedBucket === name) setSelectedBucket(null);
      await loadBuckets();
      onNotify?.(t('Deleted bucket "{name}"', { name }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not delete bucket'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFolder = async () => {
    if (!selectedBucket) return;
    const clean = folderNameDraft.trim().replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    const targetPath = prefix ? `${prefix}/${clean}` : clean;
    setBusy(true);
    try {
      await gameBackendApi.createStorageFolder(gameId, selectedBucket, targetPath);
      setFolderNameDraft('');
      setCreatingFolder(false);
      await loadObjects(selectedBucket, prefix);
      await loadBuckets();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not create folder'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!selectedBucket) return;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i]!);
      }
      const base64 = btoa(binary);
      const targetPath = prefix ? `${prefix}/${file.name}` : file.name;
      await gameBackendApi.uploadObject(gameId, {
        bucket: selectedBucket,
        path: targetPath,
        contentBase64: base64,
        mimeType: file.type || undefined,
      });
      await loadObjects(selectedBucket, prefix);
      await loadBuckets();
      onNotify?.(t('Uploaded "{name}"', { name: file.name }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Upload failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteObject = async (objPath: string) => {
    if (!selectedBucket) return;
    setBusy(true);
    try {
      await gameBackendApi.deleteStorageObject(gameId, selectedBucket, objPath);
      await loadObjects(selectedBucket, prefix);
      await loadBuckets();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Delete failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (selectedBucket) {
    return (
      <div className="om-sa-cloud-section">
        <div className="om-sa-cloud-page-head">
          <div>
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-back-link"
              onClick={() => {
                if (prefix) {
                  const parts = prefix.split('/');
                  parts.pop();
                  setPrefix(parts.join('/'));
                } else {
                  setSelectedBucket(null);
                }
              }}
            >
              <RemixIcon name="arrow-left-line" size={14} />
              <span>{prefix ? prefix : t('Overview')}</span>
            </Button>
            <h2>{selectedBucket}</h2>
            <p className="om-muted">{t('View and manage files stored in this bucket.')}</p>
          </div>
          <div className="om-sa-cloud-toolbar-right">
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={busy}
              onClick={() => void loadObjects(selectedBucket, prefix)}
            >
              <RemixIcon name="refresh-line" size={14} />
              <span>{t('Reload')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <RemixIcon name="upload-2-line" size={14} />
              <span>{t('Upload')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={busy}
              onClick={() => setCreatingFolder(v => !v)}
            >
              <RemixIcon name="folder-add-line" size={14} />
              <span>{t('Create folder')}</span>
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void handleUploadFile(file);
              }}
            />
          </div>
        </div>

        {creatingFolder && (
          <div className="om-sa-cloud-inline-form">
            <input
              value={folderNameDraft}
              onChange={e => setFolderNameDraft(e.target.value)}
              placeholder={t('Folder name (e.g. avatars)')}
              aria-label={t('Folder name')}
            />
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={busy || !folderNameDraft.trim()}
              onClick={() => void handleCreateFolder()}
            >
              <span>{t('Create folder')}</span>
            </Button>
            <IconButton
              variant="plain"
              aria-label={t('Cancel')}
              onClick={() => setCreatingFolder(false)}
              icon={<RemixIcon name="close-line" size={14} />}
            />
          </div>
        )}

        <div className="om-sa-cloud-table-card">
          {objects.length === 0 ? (
            <div className="om-sa-cloud-empty">
              <strong>{t('This folder is currently empty')}</strong>
              <p className="om-muted">{t('Upload assets or ask Super Agent to store player uploads in this bucket.')}</p>
            </div>
          ) : (
            <div className="om-sa-cloud-table-wrap">
              <table className="om-sa-cloud-table">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Size')}</th>
                    <th>{t('Type')}</th>
                    <th>{t('Last modified')}</th>
                    <th aria-label={t('Actions')} />
                  </tr>
                </thead>
                <tbody>
                  {objects.map(obj => (
                    <tr key={obj.path}>
                      <td>
                        {obj.kind === 'folder' ? (
                          <Button
                            variant="plain"
                            type="button"
                            className="om-sa-cloud-inline-link"
                            onClick={() => setPrefix(obj.path)}
                          >
                            <RemixIcon name="folder-line" size={14} />
                            <span>{obj.name}</span>
                          </Button>
                        ) : (
                          <span className="om-sa-cloud-file-cell">
                            <RemixIcon name="file-line" size={14} />
                            <span>{obj.name}</span>
                          </span>
                        )}
                      </td>
                      <td>{obj.kind === 'folder' ? '—' : formatBytes(obj.size)}</td>
                      <td><code>{obj.kind === 'folder' ? t('Folder') : obj.mimeType}</code></td>
                      <td>{formatShortTime(obj.updatedAt)}</td>
                      <td className="om-sa-cloud-cell-actions">
                        {obj.kind === 'file' && (
                          <Tooltip label={t('Download')}>
                            <a
                              className="om-sa-cloud-download-link"
                              href={`/motion-api/games/${encodeURIComponent(gameId)}/backend/storage/object?bucket=${encodeURIComponent(selectedBucket)}&path=${encodeURIComponent(obj.path)}`}
                              download={obj.name}
                              aria-label={t('Download')}
                            >
                              <RemixIcon name="download-2-line" size={14} />
                            </a>
                          </Tooltip>
                        )}
                        <IconButton
                          variant="plain"
                          aria-label={t('Delete')}
                          disabled={busy}
                          onClick={() => void handleDeleteObject(obj.path)}
                          icon={<RemixIcon name="delete-bin-line" size={14} />}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="om-sa-cloud-storage-foot">
          <small className="om-muted">
            {t('{size} for {count} files', { size: formatBytes(bucketTotalBytes), count: bucketFileCount })}
          </small>
        </div>
      </div>
    );
  }

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('Storage')}</h2>
          <p className="om-muted">{t('View and manage the files stored in your project.')}</p>
        </div>
        <div className="om-sa-cloud-toolbar-right">
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            aria-label={t('Refresh')}
            disabled={loading || busy}
            onClick={() => void loadBuckets()}
            icon={<RemixIcon name="refresh-line" size={15} />}
          />
          {onOpenSecurity && (
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={onOpenSecurity}>
              <RemixIcon name="shield-check-line" size={14} />
              <span>{t('Policies')}</span>
            </Button>
          )}
          {onOpenSettings && (
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={onOpenSettings}>
              <RemixIcon name="settings-3-line" size={14} />
              <span>{t('Settings')}</span>
            </Button>
          )}
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-btn om-sa-cloud-btn-primary"
            onClick={() => setCreatingBucket(v => !v)}
          >
            <RemixIcon name="add-line" size={14} />
            <span>{t('New bucket')}</span>
          </Button>
        </div>
      </div>

      {creatingBucket && (
        <div className="om-sa-cloud-inline-form">
          <input
            value={newBucketName}
            onChange={e => setNewBucketName(e.target.value)}
            placeholder="game-assets"
            aria-label={t('Bucket name')}
          />
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-cap-pill"
            data-active={newBucketPublic || undefined}
            onClick={() => setNewBucketPublic(v => !v)}
          >
            <span>{newBucketPublic ? t('Public') : t('Private')}</span>
          </Button>
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-btn om-sa-cloud-btn-primary"
            disabled={busy || !newBucketName.trim()}
            onClick={() => void handleCreateBucket()}
          >
            <span>{t('Create')}</span>
          </Button>
          <IconButton
            variant="plain"
            aria-label={t('Cancel')}
            onClick={() => setCreatingBucket(false)}
            icon={<RemixIcon name="close-line" size={14} />}
          />
        </div>
      )}

      {!loading && buckets.length === 0 ? (
        <div className="om-sa-cloud-empty">
          <RemixIcon name="folder-3-line" size={24} />
          <strong>{t('No buckets yet')}</strong>
          <p className="om-muted">{t('Buckets appear when your app stores uploaded files.')}</p>
          {onSendAgentPrompt && (
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              onClick={() => onSendAgentPrompt(
                `Create a project storage bucket and wire file upload/download for "${gameTitle}" using Cloud Storage APIs.`,
              )}
            >
              <RemixIcon name="sparkling-line" size={14} />
              <span>{t('Ask Agent')}</span>
            </Button>
          )}
        </div>
      ) : (
        <div className="om-sa-cloud-card">
          <div className="om-sa-cloud-flat-list">
            {buckets.map(bucket => (
              <div key={bucket.name} className="om-sa-cloud-flat-row">
                <div className="om-sa-cloud-row-copy">
                  <div className="om-sa-cloud-fn-title">
                    <RemixIcon name="folder-3-line" size={15} />
                    <strong>{bucket.name}</strong>
                    <span className="om-sa-cloud-badge" data-tone={bucket.public ? 'ok' : 'neutral'}>
                      {bucket.public ? t('Public') : t('Private')}
                    </span>
                  </div>
                  <small>
                    {t('{count} files · {size}', { count: bucket.fileCount, size: formatBytes(bucket.totalBytes) })}
                  </small>
                </div>
                <div className="om-sa-cloud-fn-actions">
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn"
                    onClick={() => {
                      setSelectedBucket(bucket.name);
                      setPrefix('');
                    }}
                  >
                    <span>{t('Open')}</span>
                  </Button>
                  <IconButton
                    variant="plain"
                    aria-label={t('Delete bucket')}
                    disabled={busy}
                    onClick={() => void handleDeleteBucket(bucket.name)}
                    icon={<RemixIcon name="delete-bin-line" size={14} />}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
