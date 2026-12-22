import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readPublicBase } from '../../../shared/public-base';
import { isEditorSpaPath } from '../../../shared/spa-routes';
import { studioPathname } from '../utils/publicBase';
import { redirectAfterLogout } from '../utils/motionLane';
import { useIsKnownCloudGuest } from '../utils/cloudRuntime';
import type { AssetDraft } from './AssetComposer';
import { getPrivateAccountLeaveEpoch, getPrivateSwrIdentity, isVerifyingPrivateOwner, subscribePrivateSwrIdentity, subscribePrivateStorageInvalidation } from './swrCache';
import { clearGuestStudioAutoSubmit, retireUnclaimedStudioIntent } from './authRecoveryStore';
import { activeWorkspaceInterval, watchWorkspaceRead } from './workspaceRefresh';
import { subscribeStudioDraftReset } from './studioDraftSession';

/** Retire uncontrolled editors and route-local drafts together on verified account departure. */
function usePrivateAccountLeaveEpoch() {
  return useSyncExternalStore(subscribePrivateStorageInvalidation, getPrivateAccountLeaveEpoch, () => 0);
}

// MotionApp holds the resolved project above WorkspaceFrame. Remounting the frame
// alone would pass the old project and timeline straight back to its children.
export function useWorkspaceOwner(projectId?: string): number | null {
  const epoch = usePrivateAccountLeaveEpoch();
  const scope = useSyncExternalStore(subscribePrivateSwrIdentity, getPrivateSwrIdentity, () => null);
  const guest = useIsKnownCloudGuest();
  const editor = Boolean(projectId && readPublicBase() && isEditorSpaPath(studioPathname(), location.search, location.hash));
  const previous = useRef({ epoch, scope, editor, guest, retired: false });
  const retired = previous.current.editor && editor &&
    (previous.current.retired || previous.current.epoch !== epoch ||
      (previous.current.scope !== null && scope !== previous.current.scope) || (guest && !previous.current.guest));
  useLayoutEffect(() => {
    const navigate = retired && !previous.current.retired;
    previous.current = { epoch, scope, editor, guest, retired };
    if (navigate) redirectAfterLogout();
  }, [retired, epoch, scope, editor, guest]);
  return retired ? null : epoch;
}

/** A guest navigation into login must keep the one-shot intent until the account is known. */
function leaveSignedInPage() {
  if (getPrivateSwrIdentity()) clearGuestStudioAutoSubmit();
}

export function useStudioDraftBoundary(pathname = window.location.pathname) {
  const previousPath = useRef(pathname);
  useLayoutEffect(() => {
    if (previousPath.current !== pathname) leaveSignedInPage();
    previousPath.current = pathname;
  }, [pathname]);
  useEffect(() => {
    window.addEventListener('pagehide', leaveSignedInPage);
    return () => window.removeEventListener('pagehide', leaveSignedInPage);
  }, []);
  const studioDrafts = useRef(new Map<string, AssetDraft>());
  const [studioVisit, setStudioVisit] = useState(0);
  // Opening a seeded Studio scene changes studioVisit but must preserve the library draft.
  const [assetLibraryEpoch, setAssetLibraryEpoch] = useState(0);
  useEffect(() => subscribeStudioDraftReset(() => {
    studioDrafts.current.clear();
    setAssetLibraryEpoch(epoch => epoch + 1);
    setStudioVisit(visit => visit + 1);
  }, retireUnclaimedStudioIntent), []);
  return { studioDrafts, studioVisit, setStudioVisit, assetLibraryEpoch };
}

// The account event starts the initial read. Keep recovery outside the hidden
// Activity so a failed or superseded read cannot strand the workspace.
export function useOwnerVerification(refresh: (billing: boolean, coalesce: boolean) => Promise<unknown>) {
  const checking = useSyncExternalStore(subscribePrivateSwrIdentity, isVerifyingPrivateOwner, () => false);
  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    let delay = activeWorkspaceInterval;
    watchWorkspaceRead(controller.signal, async () => {
      if (!isVerifyingPrivateOwner()) return Infinity;
      await refresh(false, true);
      delay = Math.min(30_000, delay * 2);
      return isVerifyingPrivateOwner() ? delay : Infinity;
    }, () => {}, activeWorkspaceInterval);
    return () => controller.abort();
  }, [checking, refresh]);
  return checking;
}
