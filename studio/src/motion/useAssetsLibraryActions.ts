import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { assetMediaUrl, assetVersion, type LibraryAsset } from '../../../shared/asset-library';
import { buildSuperAgentHandoff } from '../../../shared/capability-hub';
import type { Locale, Translate } from '../i18n/I18n';
import type { AssetDraft } from './AssetComposer';
import type { AssetCardActions } from './AssetBrowserMenu';
import { assetRequest, deleteLibraryAssetVersion, importLibraryAssetFromUrl } from './assetClient';
import * as tracking from './pageTracking';

type ToastAction = { key: string; label: string; onClick: () => void };
export type BulkStudioProjectKind = 'design' | 'motion' | 'game' | 'tv';

function isPermanentBulkProjectKind(kind: BulkStudioProjectKind): boolean {
  return kind === 'game' || kind === 'tv';
}

function parseBulkProjectSelectionId(
  id: string,
): { kind: BulkStudioProjectKind; projectId: string } | null {
  const match = /^(design|motion|game|tv):(.+)$/.exec(id);
  if (!match) return null;
  return { kind: match[1] as BulkStudioProjectKind, projectId: match[2] };
}

export function summarizeBulkRemovalSelection(ids: readonly string[]): {
  trashCount: number;
  permanentCount: number;
  totalCount: number;
} {
  let trashCount = 0;
  let permanentCount = 0;
  for (const id of ids) {
    const parsed = parseBulkProjectSelectionId(id);
    if (parsed && isPermanentBulkProjectKind(parsed.kind)) permanentCount++;
    else trashCount++;
  }
  return { trashCount, permanentCount, totalCount: ids.length };
}

export function useAssetsLibraryActions({
  studio,
  kind,
  gamesView,
  designView,
  motionView,
  tvView = false,
  workspaceReadOnly,
  visibleAssets,
  selectableIds,
  onBulkRemoveProject,
  onAfterBulkRemoveProjects,
  selected,
  selectedAssetRef,
  versionId,
  setSelected,
  setVersionId,
  onAssetRoute,
  closePreview,
  refresh,
  update,
  startDraft,
  openInSuperAgent,
  locale,
  t,
  showToast,
  onError,
}: {
  studio: boolean;
  kind: string;
  gamesView: boolean;
  designView: boolean;
  motionView: boolean;
  tvView?: boolean;
  workspaceReadOnly: boolean;
  visibleAssets: LibraryAsset[];
  selectableIds?: string[];
  onBulkRemoveProject?: (kind: BulkStudioProjectKind, projectId: string) => Promise<void>;
  onAfterBulkRemoveProjects?: (kinds: ReadonlySet<BulkStudioProjectKind>) => void;
  selected: LibraryAsset | undefined;
  selectedAssetRef: MutableRefObject<LibraryAsset | undefined>;
  versionId: string;
  setSelected: (asset: LibraryAsset | undefined) => void;
  setVersionId: (versionId: string) => void;
  onAssetRoute?: (assetId: string | null, versionId: string | null) => void;
  closePreview: () => void;
  refresh: () => void;
  update: (assetId: string, changes: Record<string, unknown>) => Promise<boolean>;
  startDraft: (next: AssetDraft) => void;
  openInSuperAgent?: (handoff: ReturnType<typeof buildSuperAgentHandoff>) => void;
  locale: Locale;
  t: Translate;
  showToast: (message: string, tone: 'info' | 'error', layer?: 'feedback', action?: ToastAction) => void;
  onError: (message: string) => void;
}) {
  const [renamingAsset, setRenamingAsset] = useState<LibraryAsset | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deletingAsset, setDeletingAsset] = useState<LibraryAsset | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [trashingAsset, setTrashingAsset] = useState<LibraryAsset | null>(null);
  const [trashingBulk, setTrashingBulk] = useState(false);
  const [trashingBusy, setTrashingBusy] = useState(false);
  const [importUrlOpen, setImportUrlOpen] = useState(false);
  const [importUrlValue, setImportUrlValue] = useState('');
  const [importUrlName, setImportUrlName] = useState('');
  const [importUrlBusy, setImportUrlBusy] = useState(false);
  const [importUrlError, setImportUrlError] = useState<string | null>(null);
  const [bulkSelecting, setBulkSelecting] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([]);
  const bulkSelectedIdSet = useMemo(() => new Set(bulkSelectedIds), [bulkSelectedIds]);
  const [bulkDeleteMode, setBulkDeleteMode] = useState<'selected' | 'all' | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkActionBusy, setBulkActionBusy] = useState(false);

  const trashAssets = useMemo(
    () => (kind === 'trash' ? visibleAssets : []),
    [kind, visibleAssets],
  );

  const effectiveSelectableIds = useMemo(
    () => selectableIds ?? visibleAssets.map(item => item.id),
    [selectableIds, visibleAssets],
  );

  useEffect(() => {
    if (workspaceReadOnly) {
      setBulkSelecting(false);
      setBulkSelectedIds([]);
      setBulkDeleteMode(null);
      setRenamingAsset(null);
      setTrashingAsset(null);
      setTrashingBulk(false);
      setDeletingAsset(null);
      setImportUrlOpen(false);
      return;
    }
    if (gamesView || designView || motionView || tvView) {
      setBulkSelecting(false);
      setBulkSelectedIds([]);
      setBulkDeleteMode(null);
      return;
    }
    const validIds = new Set(effectiveSelectableIds);
    setBulkSelectedIds(prev => (prev.every(id => validIds.has(id)) ? prev : prev.filter(id => validIds.has(id))));
    if (effectiveSelectableIds.length === 0) setBulkSelecting(false);
  }, [workspaceReadOnly, kind, gamesView, designView, motionView, tvView, effectiveSelectableIds]);

  useEffect(() => {
    setBulkSelectedIds([]);
    setBulkDeleteMode(null);
  }, [kind]);

  const toggleBulkSelectId = useCallback((id: string) => {
    if (workspaceReadOnly) return;
    setBulkSelectedIds(prev => (
      prev.includes(id)
        ? prev.filter(item => item !== id)
        : [...prev, id]
    ));
  }, [workspaceReadOnly]);

  const toggleBulkSelect = useCallback((asset: LibraryAsset) => {
    toggleBulkSelectId(asset.id);
  }, [toggleBulkSelectId]);

  const runBulkTrashOrRestore = async (
    trashed: boolean,
    options?: { allowPermanentProjectDelete?: boolean },
  ) => {
    if (workspaceReadOnly || !bulkSelectedIds.length || bulkActionBusy) return;
    setBulkActionBusy(true);
    let trashedCount = 0;
    let permanentlyDeletedCount = 0;
    let restoredCount = 0;
    let failed = 0;
    let touchedAssets = false;
    const skippedPermanentIds: string[] = [];
    const touchedProjects = new Set<BulkStudioProjectKind>();
    try {
      for (const selectionId of bulkSelectedIds) {
        const parsedProject = trashed ? parseBulkProjectSelectionId(selectionId) : null;
        if (parsedProject && isPermanentBulkProjectKind(parsedProject.kind) && !options?.allowPermanentProjectDelete) {
          skippedPermanentIds.push(selectionId);
          continue;
        }
        try {
          if (parsedProject && onBulkRemoveProject) {
            await onBulkRemoveProject(parsedProject.kind, parsedProject.projectId);
            touchedProjects.add(parsedProject.kind);
            if (isPermanentBulkProjectKind(parsedProject.kind)) permanentlyDeletedCount++;
            else trashedCount++;
          } else if (!parsedProject) {
            await assetRequest({ action: 'update', assetId: selectionId, changes: { trashed } });
            touchedAssets = true;
            if (trashed) trashedCount++;
            else restoredCount++;
            if (selectedAssetRef.current?.id === selectionId) closePreview();
          }
        } catch {
          failed++;
        }
      }
      setBulkSelectedIds(skippedPermanentIds);
      if (failed === 0 && skippedPermanentIds.length === 0) setBulkSelecting(false);
      if (trashed) {
        if (trashedCount > 0 && permanentlyDeletedCount > 0) {
          showToast(
            t('Moved {trashed} items to trash and permanently deleted {deleted} projects', {
              trashed: trashedCount,
              deleted: permanentlyDeletedCount,
            }),
            failed > 0 ? 'error' : 'info',
          );
        } else if (permanentlyDeletedCount > 0) {
          showToast(
            t('Permanently deleted {count} projects', { count: permanentlyDeletedCount }),
            failed > 0 ? 'error' : 'info',
          );
        } else if (trashedCount > 0) {
          showToast(
            t('Moved {count} assets to trash', { count: trashedCount }),
            failed > 0 ? 'error' : 'info',
          );
        } else if (failed > 0) {
          onError(t('Bulk action failed. Please try again.'));
        }
      } else if (restoredCount > 0) {
        showToast(
          t('Restored {count} assets', { count: restoredCount }),
          failed > 0 ? 'error' : 'info',
        );
      } else if (failed > 0) {
        onError(t('Bulk action failed. Please try again.'));
      }
      if (touchedAssets) refresh();
      if (touchedProjects.size > 0) onAfterBulkRemoveProjects?.(touchedProjects);
    } finally {
      setBulkActionBusy(false);
    }
  };

  const libraryCardActions = useMemo<AssetCardActions | undefined>(() => {
    if (studio) return undefined;
    return {
      onDownload: asset => {
        const current = assetVersion(asset);
        if (!current) return;
        const link = document.createElement('a');
        link.href = assetMediaUrl(asset.id, current.id);
        link.download = asset.name;
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
        tracking.reportAssetsClick('assets_library', 'download_asset', { modality: asset.modality });
        showToast(t('Download started'), 'info');
      },
      onRename: workspaceReadOnly ? undefined : asset => {
        setRenamingAsset(asset);
        setRenameDraft(asset.name);
      },
      onReuse: workspaceReadOnly ? undefined : asset => {
        const current = assetVersion(asset);
        if (!current) return;
        tracking.reportAssetsClick('assets_library', 'create_asset', { modality: asset.modality });
        if (openInSuperAgent) {
          openInSuperAgent(buildSuperAgentHandoff({
            kind: 'asset',
            id: asset.id,
            title: asset.name,
            modality: asset.modality,
            versionId: current.id,
            previewUrl: assetMediaUrl(asset.id, current.id),
            model: current.model,
            prompt: current.prompt,
          }, {
            locale,
            newChat: true,
            autoSend: false,
          }));
          return;
        }
        if (asset.modality === '3d') return;
        startDraft({
          modality: asset.modality,
          prompt: current.prompt ?? '',
          model: current.model,
          parameters: current.parameters,
          target: { asset, versionId: current.id },
          references: asset.modality === 'image' ? [{ reference: { assetId: asset.id, versionId: current.id }, name: asset.name }] : [],
        });
      },
      onTrash: workspaceReadOnly ? undefined : asset => { setTrashingAsset(asset); },
      onRestore: workspaceReadOnly ? undefined : asset => { void update(asset.id, { trashed: false }); },
      onDeletePermanently: workspaceReadOnly ? undefined : asset => { setDeletingAsset(asset); },
    };
  }, [studio, t, openInSuperAgent, locale, workspaceReadOnly, showToast, startDraft, update]);

  const submitRename = async () => {
    if (workspaceReadOnly || !renamingAsset) return;
    const nextName = renameDraft.trim();
    if (!nextName || nextName === renamingAsset.name) {
      setRenamingAsset(null);
      return;
    }
    const ok = await update(renamingAsset.id, { name: nextName });
    if (ok) setRenamingAsset(null);
  };

  const confirmMoveSingleToTrash = async () => {
    if (workspaceReadOnly || !trashingAsset || trashingBusy) return;
    const target = trashingAsset;
    setTrashingBusy(true);
    try {
      await assetRequest({ action: 'update', assetId: target.id, changes: { trashed: true } });
      if (selectedAssetRef.current?.id === target.id) closePreview();
      setTrashingAsset(null);
      refresh();
      showToast(
        t('Moved to trash — you can restore it there'),
        'info',
        'feedback',
        { key: 'undo', label: t('Undo'), onClick: () => { void update(target.id, { trashed: false }); } },
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setTrashingBusy(false);
    }
  };

  const confirmPermanentDelete = async () => {
    if (workspaceReadOnly || !deletingAsset || deletingBusy) return;
    setDeletingBusy(true);
    try {
      await assetRequest({ action: 'delete', assetId: deletingAsset.id });
      if (selectedAssetRef.current?.id === deletingAsset.id) closePreview();
      showToast(t('Asset deleted permanently'), 'info');
      setDeletingAsset(null);
      refresh();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setDeletingBusy(false);
    }
  };

  const submitImportUrl = async () => {
    if (workspaceReadOnly || importUrlBusy) return;
    const rawUrl = importUrlValue.trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      setImportUrlError(t('Please enter a valid http:// or https:// URL.'));
      return;
    }
    setImportUrlBusy(true);
    setImportUrlError(null);
    try {
      await importLibraryAssetFromUrl({
        url: rawUrl,
        name: importUrlName.trim() || undefined,
      });
      tracking.reportLibraryImport('library_button', 1, 1);
      showToast(t('Imported asset from URL'), 'info');
      setImportUrlOpen(false);
      setImportUrlValue('');
      setImportUrlName('');
      refresh();
    } catch (error) {
      setImportUrlError((error as Error).message || t('Import failed. Check that the URL is publicly reachable.'));
    } finally {
      setImportUrlBusy(false);
    }
  };

  const confirmBulkPermanentDelete = async () => {
    if (workspaceReadOnly || !bulkDeleteMode || bulkDeleting) return;
    const targetIds = bulkDeleteMode === 'all'
      ? trashAssets.map(item => item.id)
      : bulkSelectedIds;
    if (!targetIds.length) {
      setBulkDeleteMode(null);
      return;
    }
    setBulkDeleting(true);
    let deleted = 0;
    let failed = 0;
    try {
      for (const assetId of targetIds) {
        try {
          await assetRequest({ action: 'delete', assetId });
          deleted++;
          if (selectedAssetRef.current?.id === assetId) closePreview();
        } catch {
          failed++;
        }
      }
      setBulkDeleteMode(null);
      setBulkSelectedIds([]);
      if (bulkDeleteMode === 'all' || failed === 0) setBulkSelecting(false);
      if (deleted > 0) {
        showToast(
          failed > 0
            ? t('Deleted {deleted} assets ({failed} failed)', { deleted, failed })
            : t('Permanently deleted {count} assets', { count: deleted }),
          failed > 0 ? 'error' : 'info',
        );
      } else if (failed > 0) {
        onError(t('Failed to permanently delete selected assets.'));
      }
      refresh();
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleDeleteAssetVersion = async (targetVersionId: string): Promise<boolean> => {
    if (workspaceReadOnly || !selected) return false;
    try {
      await deleteLibraryAssetVersion(selected.id, targetVersionId);
      const { asset: fresh } = await assetRequest<{ asset: LibraryAsset }>({ action: 'get', assetId: selected.id });
      const nextVersionId = targetVersionId === versionId || !assetVersion(fresh, versionId)
        ? fresh.currentVersionId
        : versionId;
      selectedAssetRef.current = fresh;
      setSelected(fresh);
      setVersionId(nextVersionId);
      onAssetRoute?.(fresh.id, nextVersionId);
      showToast(t('Version deleted'), 'info');
      refresh();
      return true;
    } catch (error) {
      onError((error as Error).message || t('Failed to delete version.'));
      return false;
    }
  };

  return {
    renamingAsset,
    setRenamingAsset,
    renameDraft,
    setRenameDraft,
    deletingAsset,
    setDeletingAsset,
    deletingBusy,
    trashingAsset,
    setTrashingAsset,
    trashingBulk,
    setTrashingBulk,
    trashingBusy,
    importUrlOpen,
    setImportUrlOpen,
    importUrlValue,
    setImportUrlValue,
    importUrlName,
    setImportUrlName,
    importUrlBusy,
    importUrlError,
    setImportUrlError,
    bulkSelecting,
    setBulkSelecting,
    bulkSelectedIds,
    setBulkSelectedIds,
    bulkSelectedIdSet,
    bulkDeleteMode,
    setBulkDeleteMode,
    bulkDeleting,
    bulkActionBusy,
    trashAssets,
    toggleBulkSelect,
    toggleBulkSelectId,
    runBulkTrashOrRestore,
    libraryCardActions,
    submitRename,
    confirmMoveSingleToTrash,
    confirmPermanentDelete,
    submitImportUrl,
    confirmBulkPermanentDelete,
    handleDeleteAssetVersion,
  };
}
