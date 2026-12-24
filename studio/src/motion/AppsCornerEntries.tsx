import { useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Menu, MenuItem } from '../components/ui/Menu';
import { useI18n } from '../i18n/I18n';
import { isDesktopApp, openExternalUrl } from '../utils/platformHost';
import { mapCreativePageToV2Page } from '../router/routeRegistry';
import { useV2RouteContext } from '../router/V2RouteContext';
import { CommunityLink, useCommunityLink } from './CommunityLink';
import { GitHubLink } from './GitHubLink';
import type { CreativePage } from './exploreTracking';
import { FeedbackPopover } from './FeedbackPopover';
import { PricingEntry } from './PricingEntry';
import { trackV2ElementClicked } from './trackingV2';
import { openDesignLocalizedUrl, routerUrl } from './navigationUrls';
import styles from './AppsCornerEntries.module.css';
import { RiBookOpenLine, RiChat1Line, RiDownload2Line, RiExternalLinkLine, RiQuestionLine, RiBuildingLine } from 'open-design-ui/icons';

function detectDesktopOs(): 'mac' | 'windows' | 'other' {
  if (typeof navigator === 'undefined') return 'other';
  const ua = `${navigator.userAgent} ${navigator.platform ?? ''}`.toLowerCase();
  if (ua.includes('mac')) return 'mac';
  if (ua.includes('win')) return 'windows';
  return 'other';
}

export function TopBarRouterLink({ trackingPage }: { trackingPage: CreativePage }) {
  const { locale, t } = useI18n();
  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(trackingPage) });
  const href = routerUrl(locale);
  if (!href) return null;

  return (
    <a
      className={styles.routerLink}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="topbar-router-link"
      aria-label={t('Enterprise API')}
      onClick={event => {
        trackV2ElementClicked({
          page: routeCtx.page,
          ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
          area: 'header',
          element: 'nav_item',
          nav_target: 'router',
        });
        if (isDesktopApp()) {
          event.preventDefault();
          void openExternalUrl(href);
        }
      }}
    >
      <RiBuildingLine size={14} aria-hidden="true" />
      <span>{t('Enterprise API')}</span>
    </a>
  );
}

/** Top-right stage cluster combining Router, the single Pricing/Upgrade pill, and trailing account trigger. */
export function StageTopRightBar({
  trackingPage,
  children,
}: {
  trackingPage: CreativePage;
  children?: ReactNode;
}) {
  return (
    <div className={styles.stageTopRightBar} data-testid="stage-topbar-monetization">
      <TopBarRouterLink trackingPage={trackingPage} />
      <PricingEntry trackingPage={trackingPage} layout="header" />
      {children}
    </div>
  );
}

/** Bottom-left permanent sidebar utility button for downloading the Mac/Windows desktop app. */
function SidebarDownloadDesktopLink({ trackingPage }: { trackingPage: CreativePage }) {
  const { locale, t } = useI18n();
  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(trackingPage) });
  if (isDesktopApp()) return null;

  const os = detectDesktopOs();
  const label = os === 'mac'
    ? t('Download for Mac')
    : os === 'windows'
      ? t('Download for Windows')
      : t('Download Desktop');
  const href = openDesignLocalizedUrl(locale, '/download/');

  return (
    <a
      className={styles.sidebarDownloadLink}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="sidebar-download-desktop"
      onClick={() => {
        trackV2ElementClicked({
          page: routeCtx.page,
          ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
          area: 'sidebar',
          element: 'nav_item',
          nav_target: 'download_desktop',
        });
      }}
    >
      <RiDownload2Line size={16} aria-hidden="true" />
      <span>{label}</span>
    </a>
  );
}

export function SidebarFooterLinks({ trackingPage, showHelp }: { trackingPage: CreativePage; showHelp: boolean }) {
  return (
    <>
      {showHelp && <HelpMenu inDrawer />}
      <SidebarDownloadDesktopLink trackingPage={trackingPage} />
      <div className="om-app-sidebar-links">
        <CommunityLink />
        <GitHubLink />
      </div>
    </>
  );
}

export function HelpMenu({ inDrawer = false }: { inDrawer?: boolean }) {
  const { locale, t } = useI18n();
  const community = useCommunityLink();
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  const helpHref = openDesignLocalizedUrl(locale, '/help/');
  const hasLiveChat = typeof window !== 'undefined'
    && Boolean((window as unknown as { $chatwoot?: { toggle?: (state?: 'open' | 'close') => void } }).$chatwoot?.toggle);
  const supportLabel = hasLiveChat ? t('Contact Support') : t('Send feedback');
  const communityLabel = community.platform === 'Discord' ? t('Join Discord') : t('Join Feishu group');

  const menu = (
    <>
      <Menu
        tooltip={inDrawer ? undefined : t('Help')}
        modal={false}
        side="top"
        align={inDrawer ? 'start' : 'end'}
        aria-label={t('Help')}
        className="om-selection-panel om-menu-panel"
        trigger={inDrawer ? (
          <Button variant="plain" type="button" className="om-app-sidebar-item">
            <RiQuestionLine size={18} />
            <span className="om-app-sidebar-item-label">{t('Help')}</span>
          </Button>
        ) : (
          <IconButton size="xs"
            variant="ghost"
            type="button"
            className={styles.floatingHelpFab}
            aria-label={t('Help')}
            icon={<RiQuestionLine size={18} />}
          />
        )}
      >
        <MenuItem
          render={<a href={helpHref} target="_blank" rel="noopener noreferrer" />}
          onClick={event => {
            if (isDesktopApp()) {
              event.preventDefault();
              void openExternalUrl(helpHref);
            }
          }}
        >
          <span className="om-menu-label">
            <RiBookOpenLine size={15} />
            {t('Help Center')}
            <RiExternalLinkLine className="om-menu-external" size={13} />
          </span>
        </MenuItem>
        <MenuItem
          render={<a href={community.href} target="_blank" rel="noopener noreferrer" />}
          onClick={event => {
            if (isDesktopApp()) {
              event.preventDefault();
              void openExternalUrl(community.href);
            }
          }}
        >
          <span className="om-menu-label">
            <img src={community.icon} width={15} height={15} alt="" />
            {communityLabel}
            <RiExternalLinkLine className="om-menu-external" size={13} />
          </span>
        </MenuItem>
        <MenuItem
          onClick={() => {
            const chatwoot = (window as unknown as { $chatwoot?: { toggle?: (state?: 'open' | 'close') => void } }).$chatwoot;
            if (chatwoot?.toggle) {
              chatwoot.toggle('open');
            } else {
              setFeedbackOpen(true);
            }
          }}
        >
          <span className="om-menu-label">
            <RiChat1Line size={15} />
            {supportLabel}
          </span>
        </MenuItem>
      </Menu>
      <FeedbackPopover open={feedbackOpen} onOpenChange={setFeedbackOpen} hideTrigger />
    </>
  );
  return inDrawer ? menu : (
    <div className={styles.floatingHelpRoot} data-testid="floating-help-widget">{menu}</div>
  );
}
