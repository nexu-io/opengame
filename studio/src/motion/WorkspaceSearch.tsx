import { useCloudDisklessMode } from '../utils/cloudRuntime';
import { CloudWorkspaceSearch } from './CloudWorkspaceSearch';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { CreativeStudio, ExploreCommunity } from '../../../shared/studio-catalog';
import type { ScenarioId } from '../../../shared/scenarios';
import { Tooltip } from '../components/ui/Tooltip';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { StudioDestination } from './creativeStudios';
import type { DesignSceneTarget, SettingsSection } from './workspacePageRouting';
import * as tracking from './pageTracking';
import { WorkspaceSearchResults, loadWorkspaceSearchResults, preloadOnIntent } from './workspaceFeatureImports';

function shortcutKeyLabel(): string {
  if (typeof navigator === 'undefined') return 'Ctrl+K';
  return /Mac|iP(?:hone|ad|od)/i.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl+K';
}

export type WorkspaceSearchProps = {
  onChoose?: () => void;
  onSkill: (id: string) => void;
  onScene: (scene: StudioDestination) => void;
  onStudio: (studio: CreativeStudio) => void;
  onAsset: (id: string, version: string) => void;
  onCommunity: (community: ExploreCommunity) => void;
  destination: StudioDestination | null;
  onLibrary: () => void;
  onAccount: () => void;
  onNewAgentChat?: () => void;
  onAgentChat?: (chatId: string) => void;
  onOpenDesignScene?: (scene: DesignSceneTarget) => void;
  onOpenDesignProject?: (id: string, scenario?: DesignSceneTarget) => void;
  onOpenMotionProject?: (id: string) => void;
  onOpenGame?: (gameId: string) => void;
  onOpenBrandKit?: (kitId?: string | null) => void;
  onOpenMcp?: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onOpenScenario?: (id: ScenarioId) => void;
  onOpenScenarioHub?: () => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
};

export function WorkspaceSearch(props: WorkspaceSearchProps) {
  return useCloudDisklessMode() ? <CloudWorkspaceSearch {...props} /> : <LocalWorkspaceSearch {...props} />;
}

function LocalWorkspaceSearch(props: WorkspaceSearchProps) {
  const { t } = useI18n();
  const { onChoose } = props;
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const shortcutLabel = shortcutKeyLabel();
  const openPalette = useCallback((method: 'pointer' | 'keyboard') => {
    setVisited(true);
    tracking.reportCommandPaletteOpened(method);
    setOpen(true);
  }, []);

  // Global Cmd/Ctrl+K toggle (yields when inside another modal <dialog open>, but opens over in-workspace gallery)
  useEffect(() => {
    if (onChoose) return;
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'k' || event.defaultPrevented) return;
      if (!open && document.querySelector('dialog[open]:not([data-workspace-gallery])')) return;
      event.preventDefault();
      if (!open) {
        openPalette('keyboard');
      } else {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [onChoose, open, openPalette]);

  const triggerButton = (
    <Button
      variant="plain"
      type="button"
      onPointerEnter={() => preloadOnIntent(loadWorkspaceSearchResults)}
      onFocus={() => preloadOnIntent(loadWorkspaceSearchResults)}
      onClick={() => openPalette('pointer')}
      className={onChoose ? 'om-nav-item om-workspace-search-trigger' : 'om-nav-item om-workspace-search-trigger om-header-icon'}
      aria-label={t('Search workspace')}
    >
      <RemixIcon name="search-line" size={17} />
      {onChoose && t('Search workspace')}
    </Button>
  );

  return (
    <>
      {onChoose ? triggerButton : (
        <Tooltip label={`${t('Search workspace')} (${shortcutLabel})`}>
          {triggerButton}
        </Tooltip>
      )}

      {visited && <Suspense fallback={null}><WorkspaceSearchResults {...props} open={open} setOpen={setOpen} /></Suspense>}
    </>
  );
}
