import { workspacePresentation } from '../../../shared/workspace-url';
import { gameShellTarget } from '../utils/gameShell';
import { armUnloadWarning, hasPendingDraft } from '../utils/motionLane';
import { siteLeaveBusy } from './siteLeaveBusy';

export type SiteExitVisibility = { website: boolean; download: boolean };

type ExitLocation = Pick<URL, 'pathname' | 'search' | 'hash'>;

/**
 * Where the website and download links appear. Embedded hosts and shell-mounted Game pages own
 * their own chrome, and the desktop client does not advertise its own download.
 */
export function siteExitVisibility(location: ExitLocation, desktopApp: boolean): SiteExitVisibility {
  const query = new URLSearchParams(location.search);
  const hidden = workspacePresentation(location.search).embedded
    || query.get('hostChrome') === '1'
    || gameShellTarget(location) !== null;
  if (hidden) return { website: false, download: false };
  return { website: true, download: !desktopApp };
}

type LeaveFlush = () => Promise<void>;
let leaveFlush: LeaveFlush | null = null;

/** The workspace registers how to send pending saves before the tab leaves for the website. */
export function registerSiteLeaveFlush(flush: LeaveFlush): () => void {
  leaveFlush = flush;
  return () => {
    if (leaveFlush === flush) leaveFlush = null;
  };
}

export const SITE_LEAVE_FLUSH_TIMEOUT_MS = 5000;

/** Document navigation used to leave for the website (replaceable in tests). */
export const siteNavigation = {
  assign(href: string) { window.location.assign(href); },
};

function flushWithin(ms: number): Promise<boolean> {
  const flush = leaveFlush;
  if (!flush) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ms);
    flush().then(
      () => { clearTimeout(timer); resolve(true); },
      () => { clearTimeout(timer); resolve(false); },
    );
  });
}

/**
 * Leave for the website in this tab. Pending saves are sent first; when a save could not finish,
 * a composer still holds unsent input or a task is running, the browser asks before leaving.
 * The warning disarms on the next interaction, after the visitor chose to stay.
 */
export async function leaveForWebsite(href: string): Promise<void> {
  const saved = await flushWithin(SITE_LEAVE_FLUSH_TIMEOUT_MS);
  if (!saved || siteLeaveBusy() || hasPendingDraft()) {
    const remove = armUnloadWarning();
    const disarm = () => {
      remove();
      window.removeEventListener('pointerdown', disarm, true);
      window.removeEventListener('keydown', disarm, true);
    };
    window.addEventListener('pointerdown', disarm, true);
    window.addEventListener('keydown', disarm, true);
  }
  siteNavigation.assign(href);
}
