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
import './studioProjects.css';

export { DesignProjectsGrid, MotionProjectsGrid, useMyDesignProjects, useMyMotionProjects, type AssetLibraryViewMode, type AssetVisibilityFilter };

export function useAssetsTabSync({
  enabled,
  setDesignView,
  setMotionView,
  setGamesView,
  setKind,
}: {
  enabled: boolean;
  setDesignView: Dispatch<SetStateAction<boolean>>;
  setMotionView: Dispatch<SetStateAction<boolean>>;
  setGamesView: Dispatch<SetStateAction<boolean>>;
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
      setKind(current => (current === 'trash' ? 'all' : current));
    } else if (tab === 'motion') {
      setMotionView(true);
      setDesignView(false);
      setGamesView(false);
      setKind(current => (current === 'trash' ? 'all' : current));
    }
  }, [enabled, setDesignView, setMotionView, setGamesView, setKind]);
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
  isTeamWorkspace,
  onViewAllDesign,
  onViewAllMotion,
  extraRow,
}: {
  designData: ReturnType<typeof useMyDesignProjects>;
  motionData: ReturnType<typeof useMyMotionProjects>;
  isTeamWorkspace: boolean;
  onViewAllDesign: () => void;
  onViewAllMotion: () => void;
  extraRow?: ReactNode;
}) {
  return (
    <>
      <DesignProjectsRow data={designData} isTeamWorkspace={isTeamWorkspace} onViewAll={onViewAllDesign} />
      <MotionProjectsRow data={motionData} onViewAll={onViewAllMotion} />
      {extraRow}
    </>
  );
}
