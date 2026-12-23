import { Button } from 'open-design-ui/button';
import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { DesignProject } from '../../../shared/design-project';
import { designClient } from '../design/designClient';
import { useI18n } from '../i18n/I18n';
import type { AssetKind } from './AssetBrowser';
import { SettingsDialog } from './settingsPrimitives';
import {
  DesignProjectsGrid,
  DesignProjectsRow,
  MotionProjectsGrid,
  MotionProjectsRow,
  TrashedDesignProjectsSection,
  useMyDesignProjects,
  useMyMotionProjects,
  useTrashedDesignProjects,
  type AssetLibraryViewMode,
  type AssetVisibilityFilter,
} from './StudioProjectsSection';
import { TvAssetsGrid, TvProjectsRow, useMyTvWorkspace } from './tv/TvAssetsSection';
import './studioProjects.css';

export { DesignProjectsGrid, MotionProjectsGrid, TvAssetsGrid, type AssetLibraryViewMode, type AssetVisibilityFilter };

export type StudioProjectView = 'design' | 'motion' | 'games' | 'tv';

export function useStudioProjectCatalogs({
  active,
  cloudWeb,
  kind,
  studioProjectView,
  workspaceKey,
  externalWorkspaceId,
}: {
  active: boolean;
  cloudWeb: boolean;
  kind: AssetKind;
  studioProjectView: StudioProjectView | null;
  workspaceKey: string;
  externalWorkspaceId?: string | null;
}) {
  const showAll = kind === 'all' && !studioProjectView;
  const design = useMyDesignProjects(active && (studioProjectView === 'design' || showAll), workspaceKey);
  const motion = useMyMotionProjects(active && (studioProjectView === 'motion' || showAll), workspaceKey);
  const tv = useMyTvWorkspace(active && cloudWeb && (studioProjectView === 'tv' || showAll), workspaceKey, externalWorkspaceId);
  return { design, motion, tv };
}

export function useAssetsTabSync({
  enabled,
  setStudioProjectView,
  setKind,
}: {
  enabled: boolean;
  setStudioProjectView: Dispatch<SetStateAction<StudioProjectView | null>>;
  setKind: Dispatch<SetStateAction<AssetKind>>;
}) {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const tab = new URLSearchParams(window.location.search).get('tab');
    if (tab === 'design' || tab === 'motion' || tab === 'tv') {
      setStudioProjectView(tab);
      setKind(current => (current === 'trash' ? 'all' : current));
    }
  }, [enabled, setStudioProjectView, setKind]);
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
  const { t } = useI18n();
  const trashed = useTrashedDesignProjects(active, workspaceKey);
  const [deletingProject, setDeletingProject] = useState<DesignProject | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const handleRestore = async (project: DesignProject) => {
    try {
      await designClient.restoreProject(project.id);
      onToast(t('Restored "{title}"', { title: project.title }));
      trashed.refresh();
    } catch (error) {
      onError((error as Error).message || t('Failed to restore design project.'));
    }
  };

  const confirmDelete = async () => {
    if (!deletingProject || deletingBusy) return;
    setDeletingBusy(true);
    try {
      await designClient.deleteProject(deletingProject.id);
      onToast(t('Design project deleted permanently'));
      setDeletingProject(null);
      trashed.refresh();
    } catch (error) {
      onError((error as Error).message || t('Failed to delete design project.'));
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
          title={t('Delete design project permanently')}
        >
          <div className="om-asset-action-dialog">
            <p className="om-muted">
              {t('Permanently delete design project "{title}"? This action cannot be undone.', { title: deletingProject.title })}
            </p>
            <div className="om-asset-action-dialog-foot">
              <Button type="button" variant="ghost" disabled={deletingBusy} onClick={() => setDeletingProject(null)}>
                {t('Cancel')}
              </Button>
              <Button type="button" variant="danger" loading={deletingBusy} onClick={() => void confirmDelete()}>
                {t('Delete permanently')}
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
  onViewAllDesign,
  onViewAllMotion,
  onViewAllTv,
  extraRow,
}: {
  designData: ReturnType<typeof useMyDesignProjects>;
  motionData: ReturnType<typeof useMyMotionProjects>;
  tvData?: ReturnType<typeof useMyTvWorkspace>;
  isTeamWorkspace: boolean;
  onViewAllDesign: () => void;
  onViewAllMotion: () => void;
  onViewAllTv?: () => void;
  extraRow?: ReactNode;
}) {
  return (
    <>
      <DesignProjectsRow data={designData} isTeamWorkspace={isTeamWorkspace} onViewAll={onViewAllDesign} />
      <MotionProjectsRow data={motionData} onViewAll={onViewAllMotion} />
      {tvData && onViewAllTv && (
        <TvProjectsRow data={tvData} isTeamWorkspace={isTeamWorkspace} onViewAll={onViewAllTv} />
      )}
      {extraRow}
    </>
  );
}
