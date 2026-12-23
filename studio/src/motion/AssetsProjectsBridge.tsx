import { Button } from 'open-design-ui/button';
import { useCallback, useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { DesignProject } from '../../../shared/design-project';
import type { GameCard } from '../../../shared/game-contract';
import { designClient } from '../design/designClient';
import { useI18n } from '../i18n/I18n';
import type { AssetKind } from './AssetBrowser';
import { gameApi } from './game/gameCatalogRuntime';
import { ProjectDeleteDialog, ProjectRenameDialog, type ProjectOwnerFallback } from './ProjectCardPrimitives';
import { SettingsDialog } from './settingsPrimitives';
import {
  DesignProjectsGrid,
  DesignProjectsRow,
  MotionProjectsGrid,
  MotionProjectsRow,
  TrashedDesignProjectsSection,
  TvProjectsGrid,
  TvProjectsRow,
  useMyDesignProjects,
  useMyMotionProjects,
  useMyTvProjects,
  useTrashedDesignProjects,
  type AssetLibraryViewMode,
  type AssetVisibilityFilter,
  type StudioProjectCardActions,
  type TvProjectSummary,
} from './StudioProjectsSection';
import { motionApi, type SavedProject } from './useWorkspace';
import './studioProjects.css';

export {
  DesignProjectsGrid,
  MotionProjectsGrid,
  TvProjectsGrid,
  useMyDesignProjects,
  useMyMotionProjects,
  useMyTvProjects,
  type AssetLibraryViewMode,
  type AssetVisibilityFilter,
  type ProjectOwnerFallback,
  type StudioProjectCardActions,
  type TvProjectSummary,
};

export function useAssetsTabSync({
  enabled,
  setDesignView,
  setMotionView,
  setGamesView,
  setTvView,
  setKind,
}: {
  enabled: boolean;
  setDesignView: Dispatch<SetStateAction<boolean>>;
  setMotionView: Dispatch<SetStateAction<boolean>>;
  setGamesView: Dispatch<SetStateAction<boolean>>;
  setTvView?: Dispatch<SetStateAction<boolean>>;
  setKind: Dispatch<SetStateAction<AssetKind>>;
}) {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab === 'design') {
      setDesignView(true);
      setMotionView(false);
      setGamesView(false);
      setTvView?.(false);
      setKind(current => (current === 'trash' ? 'all' : current));
    } else if (tab === 'motion') {
      setMotionView(true);
      setDesignView(false);
      setGamesView(false);
      setTvView?.(false);
      setKind(current => (current === 'trash' ? 'all' : current));
    } else if (tab === 'games') {
      setGamesView(true);
      setDesignView(false);
      setMotionView(false);
      setTvView?.(false);
      setKind(current => (current === 'trash' ? 'all' : current));
    } else if (tab === 'tv') {
      setTvView?.(true);
      setDesignView(false);
      setMotionView(false);
      setGamesView(false);
      setKind(current => (current === 'trash' ? 'all' : current));
    }
  }, [enabled, setDesignView, setMotionView, setGamesView, setTvView, setKind]);
}

type ManagedProjectTarget =
  | { kind: 'design'; project: DesignProject }
  | { kind: 'motion'; project: SavedProject }
  | { kind: 'game'; project: GameCard }
  | { kind: 'tv'; project: TvProjectSummary };

async function requestTvJson(path: string, init: RequestInit, tvWorkspaceId?: string) {
  const headers: Record<string, string> = {
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(tvWorkspaceId ? { 'x-od-workspace-id': tvWorkspaceId } : {}),
  };
  const res = await fetch(path, { ...init, credentials: 'include', headers });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const payload = (await res.json()) as { message?: string; error?: string };
      if (typeof payload?.message === 'string' && payload.message.trim()) message = payload.message;
      else if (typeof payload?.error === 'string' && payload.error.trim()) message = payload.error;
    } catch { /* ignore non-JSON body */ }
    throw new Error(message);
  }
  return res;
}

export function useStudioProjectCardManager({
  tvWorkspaceId,
  refreshDesign,
  refreshMotion,
  refreshGames,
  refreshTv,
  onToast,
  onError,
}: {
  tvWorkspaceId?: string;
  refreshDesign: () => void;
  refreshMotion: () => void;
  refreshGames?: () => void;
  refreshTv: () => void;
  onToast: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { locale } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<ManagedProjectTarget | null>(null);
  const [deleting, setDeleting] = useState<ManagedProjectTarget | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const toggleVisibility = useCallback(async (target: ManagedProjectTarget, nextVisibility: 'private' | 'team') => {
    const id = target.project.id;
    setBusyId(id);
    try {
      if (target.kind === 'design') {
        await designClient.updateProjectVisibility(id, nextVisibility);
        refreshDesign();
      } else if (target.kind === 'motion') {
        await motionApi(`/projects/${encodeURIComponent(id)}/visibility`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ visibility: nextVisibility }),
        });
        refreshMotion();
      } else if (target.kind === 'game') {
        await gameApi.updateVisibility(id, nextVisibility);
        refreshGames?.();
      } else {
        await requestTvJson(
          `/api/opentv/projects/${encodeURIComponent(id)}/visibility`,
          { method: 'PATCH', body: JSON.stringify({ visibility: nextVisibility }) },
          tvWorkspaceId,
        );
        refreshTv();
      }
      onToast(
        nextVisibility === 'team'
          ? (isZh ? '已设为团队可见' : 'Shared with team')
          : (isZh ? '已设为仅自己可见' : 'Set to private'),
      );
    } catch (error) {
      onError((error as Error).message || (isZh ? '修改可见范围失败' : 'Failed to update visibility.'));
    } finally {
      setBusyId(current => (current === id ? null : current));
    }
  }, [isZh, onError, onToast, refreshDesign, refreshGames, refreshMotion, refreshTv, tvWorkspaceId]);

  const submitRename = useCallback(async (nextTitle: string) => {
    if (!renaming || dialogBusy) return;
    setDialogBusy(true);
    setDialogError(null);
    try {
      const id = renaming.project.id;
      if (renaming.kind === 'design') {
        await designClient.renameProject(id, nextTitle);
        refreshDesign();
      } else if (renaming.kind === 'motion') {
        await motionApi(`/projects/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nextTitle }),
        });
        refreshMotion();
      } else if (renaming.kind === 'game') {
        await gameApi.rename(id, nextTitle);
        refreshGames?.();
      } else {
        await requestTvJson(
          `/api/opentv/projects/${encodeURIComponent(id)}`,
          { method: 'PATCH', body: JSON.stringify({ title: nextTitle }) },
          tvWorkspaceId,
        );
        refreshTv();
      }
      setRenaming(null);
      onToast(isZh ? '已重命名项目' : 'Project renamed');
    } catch (error) {
      setDialogError((error as Error).message || (isZh ? '重命名失败' : 'Failed to rename project.'));
    } finally {
      setDialogBusy(false);
    }
  }, [dialogBusy, isZh, onToast, refreshDesign, refreshGames, refreshMotion, refreshTv, renaming, tvWorkspaceId]);

  const confirmDelete = useCallback(async () => {
    if (!deleting || dialogBusy) return;
    setDialogBusy(true);
    setDialogError(null);
    try {
      const id = deleting.project.id;
      if (deleting.kind === 'design') {
        await designClient.trashProject(id);
        refreshDesign();
        onToast(isZh ? '已移入回收站，可在回收站恢复' : 'Moved to trash');
      } else if (deleting.kind === 'motion') {
        await motionApi(`/projects/${encodeURIComponent(id)}/trash`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        refreshMotion();
        onToast(isZh ? '已移入回收站' : 'Moved to trash');
      } else if (deleting.kind === 'game') {
        await gameApi.delete(id);
        refreshGames?.();
        onToast(isZh ? '已删除游戏项目' : 'Game deleted');
      } else {
        await requestTvJson(
          `/api/opentv/projects/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
          tvWorkspaceId,
        );
        refreshTv();
        onToast(isZh ? '已删除 TV 项目' : 'TV project deleted');
      }
      setDeleting(null);
    } catch (error) {
      setDialogError((error as Error).message || (isZh ? '删除项目失败' : 'Failed to delete project.'));
    } finally {
      setDialogBusy(false);
    }
  }, [deleting, dialogBusy, isZh, onToast, refreshDesign, refreshGames, refreshMotion, refreshTv, tvWorkspaceId]);

  const designActions = useMemo<StudioProjectCardActions<DesignProject>>(() => ({
    busyId,
    onToggleVisibility: (project, next) => void toggleVisibility({ kind: 'design', project }, next),
    onRename: project => { setDialogError(null); setRenaming({ kind: 'design', project }); },
    onDelete: project => { setDialogError(null); setDeleting({ kind: 'design', project }); },
  }), [busyId, toggleVisibility]);

  const motionActions = useMemo<StudioProjectCardActions<SavedProject>>(() => ({
    busyId,
    onToggleVisibility: (project, next) => void toggleVisibility({ kind: 'motion', project }, next),
    onRename: project => { setDialogError(null); setRenaming({ kind: 'motion', project }); },
    onDelete: project => { setDialogError(null); setDeleting({ kind: 'motion', project }); },
  }), [busyId, toggleVisibility]);

  const gameActions = useMemo<StudioProjectCardActions<GameCard>>(() => ({
    busyId,
    onToggleVisibility: (project, next) => void toggleVisibility({ kind: 'game', project }, next),
    onRename: project => { setDialogError(null); setRenaming({ kind: 'game', project }); },
    onDelete: project => { setDialogError(null); setDeleting({ kind: 'game', project }); },
  }), [busyId, toggleVisibility]);

  const tvActions = useMemo<StudioProjectCardActions<TvProjectSummary>>(() => ({
    busyId,
    onToggleVisibility: (project, next) => void toggleVisibility({ kind: 'tv', project }, next),
    onRename: project => { setDialogError(null); setRenaming({ kind: 'tv', project }); },
    onDelete: project => { setDialogError(null); setDeleting({ kind: 'tv', project }); },
  }), [busyId, toggleVisibility]);

  const dialogs = (
    <>
      {renaming && (
        <ProjectRenameDialog
          title={isZh ? '重命名项目' : 'Rename project'}
          initialValue={renaming.project.title}
          busy={dialogBusy}
          error={dialogError}
          onClose={() => { setRenaming(null); setDialogError(null); }}
          onSubmit={nextTitle => void submitRename(nextTitle)}
        />
      )}
      {deleting && (
        <ProjectDeleteDialog
          title={
            deleting.kind === 'design' || deleting.kind === 'motion'
              ? (isZh ? '移入回收站？' : 'Move to trash?')
              : (isZh ? '删除项目？' : 'Delete project?')
          }
          description={
            deleting.kind === 'design' || deleting.kind === 'motion'
              ? (isZh
                  ? `确定要将「${deleting.project.title}」移入回收站吗？`
                  : `Move "${deleting.project.title}" to trash?`)
              : (isZh
                  ? `确定要删除「${deleting.project.title}」吗？此操作无法撤销。`
                  : `Delete "${deleting.project.title}"? This action cannot be undone.`)
          }
          confirmLabel={
            deleting.kind === 'design' || deleting.kind === 'motion'
              ? (isZh ? '移入回收站' : 'Move to trash')
              : (isZh ? '删除' : 'Delete')
          }
          busy={dialogBusy}
          error={dialogError}
          onClose={() => { setDeleting(null); setDialogError(null); }}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </>
  );

  return { designActions, motionActions, gameActions, tvActions, dialogs };
}

export function TrashedDesignProjectsPanel({
  active,
  workspaceKey = '',
  readOnly,
  onToast,
  onError,
}: {
  active: boolean;
  workspaceKey?: string;
  readOnly: boolean;
  onToast: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const trashed = useTrashedDesignProjects(active, workspaceKey);
  const [deletingProject, setDeletingProject] = useState<DesignProject | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const handleRestore = async (project: DesignProject) => {
    try {
      await designClient.restoreProject(project.id);
      onToast(isZh ? `已恢复设计项目「${project.title}」` : `Restored "${project.title}"`);
      trashed.refresh();
    } catch (error) {
      onError((error as Error).message || (isZh ? '恢复设计项目失败' : 'Failed to restore design project.'));
    }
  };

  const confirmDelete = async () => {
    if (!deletingProject || deletingBusy) return;
    setDeletingBusy(true);
    try {
      await designClient.deleteProject(deletingProject.id);
      onToast(isZh ? '已彻底删除设计项目' : 'Design project deleted permanently');
      setDeletingProject(null);
      trashed.refresh();
    } catch (error) {
      onError((error as Error).message || (isZh ? '删除设计项目失败' : 'Failed to delete design project.'));
    } finally {
      setDeletingBusy(false);
    }
  };

  return (
    <>
      {active && trashed.projects.length > 0 && (
        <TrashedDesignProjectsSection
          projects={trashed.projects}
          readOnly={readOnly}
          onRestore={project => void handleRestore(project)}
          onDeletePermanently={project => setDeletingProject(project)}
        />
      )}
      {deletingProject && (
        <SettingsDialog
          onClose={() => { if (!deletingBusy) setDeletingProject(null); }}
          title={isZh ? '彻底删除设计项目' : 'Delete design project permanently'}
        >
          <div className="om-asset-action-dialog">
            <p className="om-muted">
              {isZh
                ? `确定要彻底删除设计项目「${deletingProject.title}」吗？此操作无法撤销。`
                : `Permanently delete design project "${deletingProject.title}"? This action cannot be undone.`}
            </p>
            <div className="om-asset-action-dialog-foot">
              <Button type="button" variant="ghost" disabled={deletingBusy} onClick={() => setDeletingProject(null)}>
                {t('Cancel')}
              </Button>
              <Button type="button" variant="danger" loading={deletingBusy} onClick={() => void confirmDelete()}>
                {isZh ? '彻底删除' : 'Delete permanently'}
              </Button>
            </div>
          </div>
        </SettingsDialog>
      )}
    </>
  );
}

export function AllStudioProjectsShelf({
  designData,
  motionData,
  tvData,
  isTeamWorkspace,
  readOnly = false,
  currentUser,
  designActions,
  motionActions,
  tvActions,
  onViewAllDesign,
  onViewAllMotion,
  onViewAllTv,
  extraRow,
}: {
  designData: ReturnType<typeof useMyDesignProjects>;
  motionData: ReturnType<typeof useMyMotionProjects>;
  tvData?: ReturnType<typeof useMyTvProjects>;
  isTeamWorkspace: boolean;
  readOnly?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  designActions?: StudioProjectCardActions<DesignProject>;
  motionActions?: StudioProjectCardActions<SavedProject>;
  tvActions?: StudioProjectCardActions<TvProjectSummary>;
  onViewAllDesign: () => void;
  onViewAllMotion: () => void;
  onViewAllTv?: () => void;
  extraRow?: ReactNode;
}) {
  return (
    <>
      <DesignProjectsRow
        data={designData}
        isTeamWorkspace={isTeamWorkspace}
        readOnly={readOnly}
        currentUser={currentUser}
        actions={designActions}
        onViewAll={onViewAllDesign}
      />
      <MotionProjectsRow
        data={motionData}
        isTeamWorkspace={isTeamWorkspace}
        readOnly={readOnly}
        currentUser={currentUser}
        actions={motionActions}
        onViewAll={onViewAllMotion}
      />
      {extraRow}
      {tvData && onViewAllTv && (
        <TvProjectsRow
          data={tvData}
          isTeamWorkspace={isTeamWorkspace}
          readOnly={readOnly}
          currentUser={currentUser}
          actions={tvActions}
          onViewAll={onViewAllTv}
        />
      )}
    </>
  );
}
