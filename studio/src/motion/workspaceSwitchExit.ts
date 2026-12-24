import { studioHref } from '../utils/publicBase';
import { safeSessionStorage } from '../utils/safeStorage';
import { navigateWorkspaceHistory } from '../utils/workspaceHistory';
import type { CloudAccountSummary } from './cloudAccountTypes';

// A different bootstrap request can finish the session repair before the menu mounts.
// This tab-local hint only controls navigation. The live directory remains authoritative.
const teamKey = 'studio:last-verified-team';

export function rememberVerifiedTeam(account: CloudAccountSummary | null) {
  if (!account) return;
  try {
    const storage = safeSessionStorage();
    const team = account.activeWorkspace;
    if (account.state === 'signed-in' && account.userId && team?.workspaceType === 'team') {
      storage?.setItem(teamKey, JSON.stringify({ user: account.userId, team: team.id }));
    } else {
      storage?.removeItem(teamKey);
    }
  } catch {
    // fail-open: the server still reports recovery when storage is unavailable.
  }
}

export function coldTeamRecovery(account: CloudAccountSummary, serverRecovered?: boolean): boolean {
  if (account.state !== 'signed-in' || !account.userId || account.activeWorkspace?.workspaceType !== 'personal') return false;
  if (serverRecovered === true) return true;
  if (!account.workspaces?.some(ws => ws.id === account.activeWorkspace?.id)) return false;
  try {
    const saved = JSON.parse(safeSessionStorage()?.getItem(teamKey) ?? 'null');
    return saved?.user === account.userId && typeof saved.team === 'string' && Boolean(saved.team) &&
      !account.workspaces.some(ws => ws.id === saved.team);
  } catch {
    // fail-open: a malformed hint cannot establish a team removal.
    return false;
  }
}

export function recoveredFromRemovedTeam(previous: CloudAccountSummary | null, current: CloudAccountSummary | null) {
  if (!previous && current?.recoveredFromTeam) return true;
  const team = previous?.activeWorkspace;
  return team?.workspaceType === 'team' && previous?.userId && previous.userId === current?.userId &&
    current.state === 'signed-in' && current.activeWorkspace?.workspaceType === 'personal' &&
    current.workspaces && !current.workspaces.some(ws => ws.id === team.id);
}

/**
 * Resolve a safe workspace-level destination when switching workspaces from a
 * workspace-scoped entity route (e.g. `/agent/<chatId>`, `/design/projects/<id>`,
 * `/editor/<id>`) so the app exits the previous workspace's entity cleanly instead
 * of refetching it under the new workspace and showing a load failure (OPEND-8451).
 */
export function workspaceSwitchExitHref(href: string): string | null {
  try {
    const url = new URL(studioHref(href), 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (/^\/agent\/.+/.test(path)) return '/agent';
    if (/^\/design\/projects\/.+/.test(path)) return '/design';
    if (/^\/editor\/.+/.test(path)) return '/motion';
    if (/^\/assets\/.+/.test(path)) return '/assets';
    if (/^\/scenarios\/[^/]+\/.+/.test(path)) return '/scenarios';
    if (/^\/studios\/tv\/.+/.test(path)) return '/studios/tv';
    if (path === '/studios/game' && (url.searchParams.has('game') || url.searchParams.has('project'))) {
      return '/studios/game';
    }
    if (url.searchParams.has('chat')) return '/agent';
    if (url.searchParams.has('designProject')) return '/design';
    if (url.searchParams.has('project') || /^#project\/.+/.test(url.hash)) return '/explore';
    return null;
  } catch {
    // fail-open: malformed locations have no safe exit target.
    return null;
  }
}

export async function exitWorkspaceEntityRoute() {
  const exit = workspaceSwitchExitHref(window.location.href);
  if (exit) await navigateWorkspaceHistory(exit, true).catch(() => {
    // fail-open: a navigation failure must not prevent clearing the previous team's account state.
  });
}
