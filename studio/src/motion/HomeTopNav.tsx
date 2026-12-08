import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { creativeStudios, type CreativeStudio } from '../../../shared/studio-catalog';
import { BrandLogo } from '../../../packages/design-system/react/BrandLogo';
import { brand } from '../../../packages/design-system/index.js';
import { useI18n } from '../i18n/I18n';
import { Tooltip } from '../components/ui/Tooltip';
import { RemixIcon } from '../icons/RemixIcons';
import type { AppNavigationProps } from './AppSidebar';
import { ApplicationAccountMenu } from './ApplicationChrome';
import { mediaEditorDestination, studioScenes, type StudioScene } from './creativeStudios';
import { send, slugField } from './reporting';
import { GitHubLink } from './GitHubLink';
import { useLocation } from 'react-router';
import { HOME_COMMUNITY_PATH } from './homeRoutes';
import { writeWorkspaceHistory } from '../utils/workspaceHistory';
import { workspacePageHref } from './workspacePageRouting';
import './homeLanding.css';

/**
 * The Community path. Built from the Explore link so it keeps what every workspace link keeps (embedding
 * parameters, the open project, session and project hash), with Explore filters cleared and the path swapped for Community.
 */
function communityTarget() {
  const explore = new URL(workspacePageHref(window.location.href, { explore: true, community: null, medium: null }), window.location.origin);
  explore.pathname = HOME_COMMUNITY_PATH;
  return explore.pathname + explore.search + explore.hash;
}

/** Studios shown on the home bar, in this order. Other studios are not on the bar this release. */
const PRIMARY_STUDIOS = ['game', 'motion', 'design'] as const;

/**
 * Horizontal navigation for landscape pages. The sidebar opens as a drawer so the page keeps its full width.
 */
export function HomeTopNav({
  destination,
  onOpenPage,
  onChooseStudio,
  onNavigate,
  openSettings,
  settings,
  trackingPage,
  onOpenSidebar,
}: Pick<AppNavigationProps, 'destination' | 'onOpenPage' | 'onChooseStudio' | 'onNavigate' | 'openSettings' | 'settings' | 'trackingPage'> & {
  onOpenSidebar: () => void;
}) {
  const { t } = useI18n();
  const pathname = useLocation().pathname.replace(/\/$/, '');
  const onCommunity = pathname === HOME_COMMUNITY_PATH;
  const onMcp = pathname.startsWith('/mcp-setup');
  const onSkills = pathname.startsWith('/skills');
  const createScene = pathname.startsWith('/create/') ? pathname.split('/')[2] : null;
  // From the parsed destination, so capability scenes (`/create/<capabilityId>`) count too.
  const createModality = createScene ? destination?.scene.modality : undefined;
  const onVideo = createModality === 'video';
  const onImage = createModality === 'image';
  const studioById = new Map<string, CreativeStudio>(creativeStudios.map(studio => [studio.id, studio]));
  const primary = PRIMARY_STUDIOS.map(id => studioById.get(id)).filter((studio): studio is CreativeStudio => Boolean(studio));
  const imageScene = studioScenes.find(scene => scene.id === 'text-to-image');
  const videoScene = studioScenes.find(scene => scene.id === 'text-to-video');
  // Like the sidebar: re-entering the current modality keeps its scene and model; another modality starts on its first scene.
  const openMedia = (scene: StudioScene) => onNavigate(destination?.landing && destination.scene.modality === scene.modality
    ? mediaEditorDestination(destination.scene, destination.model)
    : mediaEditorDestination(scene));
  // Same events as the sidebar, tagged nav_layout=top so the two layouts can be compared.
  const click = (element: 'nav_explore' | 'nav_studio' | 'nav_media' | 'nav_mcp' | 'nav_more', navTarget: string, inOverflow = false, studioId?: string) =>
    send('ui_click', { page_name: trackingPage, area: 'creative_nav', element, nav_layout: 'top', in_overflow: inOverflow, ...slugField('nav_target', navTarget), ...slugField('studio_id', studioId) });
  const chooseStudio = (studio: CreativeStudio, inOverflow = false) => {
    click('nav_studio', studio.id, inOverflow, studio.id);
    onChooseStudio(studio);
  };

  return (
    <header className="om-home-topnav" aria-label={t('Home navigation')}>
      <Tooltip label={t('Open sidebar')} side="bottom">
        <IconButton
          variant="ghost"
          type="button"
          className="motion-icon-button"
          aria-label={t('Open sidebar')}
          aria-haspopup="dialog"
          onClick={onOpenSidebar}
          icon={<RemixIcon name="side-bar-line" size={16} />}
        />
      </Tooltip>
      <Button variant="plain" type="button" className="om-nav-item om-home-topnav-brand" aria-label={brand.editorName} onClick={() => { click('nav_explore', 'explore'); onOpenPage('explore'); }}>
        <BrandLogo variant="editor" compact />
      </Button>
      <nav className="om-home-topnav-links" aria-label={t('Home navigation')}>
        <Button variant="plain" type="button" className="om-home-topnav-link" aria-current={onCommunity || onMcp || onSkills || onImage || onVideo ? undefined : 'page'} onClick={() => { click('nav_explore', 'explore'); onOpenPage('explore'); }}>
          {t('Explore')}
        </Button>
        <span className="om-home-topnav-divider" aria-hidden="true" />
        {primary.map(studio => (
          <Button key={studio.id} variant="plain" type="button" className="om-home-topnav-link" data-studio={studio.id} onClick={() => chooseStudio(studio)}>
            {t(studio.title)}
          </Button>
        ))}
        <span className="om-home-topnav-divider" aria-hidden="true" />
        {imageScene && (
          <Button variant="plain" type="button" className="om-home-topnav-link" aria-current={onImage ? 'page' : undefined} onClick={() => { click('nav_media', 'image'); openMedia(imageScene); }}>
            {t('Image')}
          </Button>
        )}
        {videoScene && (
          <Button variant="plain" type="button" className="om-home-topnav-link" aria-current={onVideo ? 'page' : undefined} onClick={() => { click('nav_media', 'video'); openMedia(videoScene); }}>
            {t('Video')}
          </Button>
        )}
        <span className="om-home-topnav-divider" aria-hidden="true" />
        <Button variant="plain" type="button" className="om-home-topnav-link" aria-current={onCommunity ? 'page' : undefined} onClick={() => { click('nav_more', 'community'); writeWorkspaceHistory(communityTarget()); }}>
          {t('Community', undefined, 'home nav')}
        </Button>
        <Button variant="plain" type="button" className="om-home-topnav-link" aria-current={onMcp ? 'page' : undefined} onClick={() => { click('nav_mcp', 'mcp'); onOpenPage('mcp'); }}>
          MCP
        </Button>
      </nav>
      <div className="om-home-topnav-actions">
        <GitHubLink />
        <ApplicationAccountMenu variant="header" settings={settings} openSettings={openSettings} trackingPage={trackingPage} />
      </div>
    </header>
  );
}
