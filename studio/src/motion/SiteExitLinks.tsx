import { useSyncExternalStore, type MouseEvent } from 'react';
import { Tooltip } from '../components/ui/Tooltip';
import { MenuItem } from '../components/ui/Menu';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import { isDesktopApp, openExternalUrl } from '../utils/platformHost';
import { openDesignSiteUrl } from '../utils/openDesignSite';
import './siteExitLinks.css';
import { useV2RouteContext } from '../router/V2RouteContext';
import { trackV2ElementClicked } from './trackingV2';
import { leaveForWebsite, siteExitVisibility } from './siteExit';

type SiteExitArea = 'header' | 'sidebar' | 'user_menu';
type SiteExitTarget = 'website' | 'download';

/** Tracking v2 values for the two website exits; final names await product confirmation. */
const TRACKING: Record<SiteExitTarget, { element: string; nav_target: string }> = {
  website: { element: 'open_official_site', nav_target: 'official_site' },
  download: { element: 'download_app', nav_target: 'download_page' },
};

// Keep in sync with the collapsed top-bar rule in siteExitLinks.css.
const NARROW_QUERY = '(max-width: 767px)';

function subscribeNarrow(notify: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
}
function readNarrow() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;
}

function isPlainClick(event: MouseEvent<HTMLElement>) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function useSiteExits(area: SiteExitArea) {
  const { t, locale } = useI18n();
  const desktopApp = isDesktopApp();
  // Embedding flags are fixed for the document; mounted Game routes never render this chrome.
  const visibility = siteExitVisibility(window.location, desktopApp);
  const routeCtx = useV2RouteContext();
  const links = {
    website: { href: openDesignSiteUrl(locale, '/'), label: t('Back to website'), icon: 'home-4-line' },
    download: { href: openDesignSiteUrl(locale, '/download/'), label: t('Download app'), icon: 'download-2-line' },
  } as const;
  const report = (target: SiteExitTarget) => {
    trackV2ElementClicked({
      page: routeCtx.page,
      ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
      area,
      ...TRACKING[target],
    }, { studio: routeCtx.studio });
  };
  const open = (target: SiteExitTarget, event: MouseEvent<HTMLElement>) => {
    report(target);
    const { href } = links[target];
    if (desktopApp) {
      // The desktop client keeps its window and opens the website in the system browser.
      event.preventDefault();
      void openExternalUrl(href);
      return;
    }
    // Download opens a new tab natively; modified clicks keep the browser's own behaviour.
    if (target === 'download' || !isPlainClick(event)) return;
    event.preventDefault();
    void leaveForWebsite(href);
  };
  const openAux = (target: SiteExitTarget, event: MouseEvent<HTMLElement>) => {
    if (event.button !== 1) return;
    report(target);
    if (desktopApp) {
      event.preventDefault();
      void openExternalUrl(links[target].href);
    }
  };
  const targets = (['website', 'download'] as const).filter(target => visibility[target]);
  return { links, targets, open, openAux };
}

/**
 * Links to the OpenDesign website and the client download page: icon buttons in Studio top bars,
 * or a labeled row in the sidebar.
 */
export function SiteExitLinks({ area, variant = 'icon' }: { area: Exclude<SiteExitArea, 'user_menu'>; variant?: 'icon' | 'row' }) {
  const { links, targets, open, openAux } = useSiteExits(area);
  if (!targets.length) return null;
  if (variant === 'row') {
    return (
      <nav className="om-site-exit-row" aria-label={links.website.label}>
        {targets.map(target => {
          const { href, label, icon } = links[target];
          return (
            <a
              key={target}
              className="om-site-exit-row-link"
              data-site-exit={target}
              href={href}
              {...(target === 'download' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              onClick={event => open(target, event)}
              onAuxClick={event => openAux(target, event)}
            >
              <RemixIcon name={icon} size={14} />
              <span>{label}</span>
            </a>
          );
        })}
      </nav>
    );
  }
  return (
    <>
      {targets.map(target => {
        const { href, label, icon } = links[target];
        const newTab = target === 'download';
        return (
          <Tooltip key={target} label={label} side="bottom">
            <a
              className="motion-icon-button"
              data-site-exit={target}
              href={href}
              aria-label={label}
              {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              onClick={event => open(target, event)}
              onAuxClick={event => openAux(target, event)}
            >
              <RemixIcon name={icon} size={16} />
            </a>
          </Tooltip>
        );
      })}
    </>
  );
}

/** Narrow layouts hide the top-bar links, so the account menu carries the same two exits. */
export function SiteExitMenuItems() {
  const narrow = useSyncExternalStore(subscribeNarrow, readNarrow, () => false);
  const { links, targets, open, openAux } = useSiteExits('user_menu');
  if (!narrow || !targets.length) return null;
  return (
    <>
      {targets.map(target => {
        const { href, label, icon } = links[target];
        const newTab = target === 'download';
        return (
          <MenuItem
            key={target}
            data-site-exit={target}
            render={<a href={href} {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})} onClick={event => open(target, event)} onAuxClick={event => openAux(target, event)} />}
          >
            <span className="om-menu-label">
              <RemixIcon name={icon} size={16} />
              {label}
              {newTab && <RemixIcon className="om-menu-external" name="external-link-line" size={14} />}
            </span>
          </MenuItem>
        );
      })}
    </>
  );
}
