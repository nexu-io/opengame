import type { CloudWorkspaceSummary } from './cloudAccountTypes';

export function canInviteWorkspaceMembers(
  signedIn: boolean,
  activeWorkspace?: Pick<CloudWorkspaceSummary, 'role' | 'effectiveWriteAccess'> | null,
): boolean {
  return (
    signedIn &&
    activeWorkspace?.effectiveWriteAccess !== 'read_only' &&
    (!activeWorkspace || activeWorkspace.role === 'owner' || activeWorkspace.role === 'admin')
  );
}

export function openWorkspaceInvite(
  consoleUrl: string | undefined,
  activeWorkspace: Pick<CloudWorkspaceSummary, 'externalWorkspaceId'> | null | undefined,
  onFallback: () => void,
): void {
  const rawBase = consoleUrl?.trim();
  const externalWsId = activeWorkspace?.externalWorkspaceId?.trim();
  if (rawBase && externalWsId) {
    try {
      const url = new URL(rawBase);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        url.pathname = url.pathname.replace(/\/(?:settings|team)\/?$/, '').replace(/\/?$/, '/team');
        url.search = new URLSearchParams({
          workspaceId: externalWsId,
          invite: 'auto',
          workspaceScope: 'invite',
        }).toString();
        url.hash = '';
        window.open(url.href, '_blank', 'noopener,noreferrer');
        return;
      }
    } catch {
      // fail-open: invalid consoleUrl falls through to account settings.
    }
  }
  onFallback();
}
