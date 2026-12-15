import type { V2ElementClickedProps } from '../../../tracking/v2/contract.ts';
import { isKnownCloudGuest } from '../utils/cloudRuntime';
import { isHomeBriefDraftAction, matchesAuthReturnPath, readAuthPendingDraft } from './authRecoveryStore';
import { newTrackingId } from './reporting';
import type { WorkspaceChrome } from './WorkspaceChromeContext';

/** Reserve the draft's existing business key before opening login. Nothing is saved until auth starts. */
export function prepareHomeBrief(
  prompt: string,
  chrome: WorkspaceChrome | null | undefined,
  source: 'home_brief' | 'hero_brief' | 'dock_brief',
  reservedRequestId?: string,
) {
  const pending = readAuthPendingDraft();
  const saved = isHomeBriefDraftAction(pending?.action) && matchesAuthReturnPath(pending?.returnTo ?? '') ? pending : null;
  const requestId = saved?.instruction?.trim() === prompt ? saved.idempotencyKey : reservedRequestId ?? crypto.randomUUID();
  const entryId = chrome?.startGuestSignIn && (chrome.guestMode || isKnownCloudGuest()) ? newTrackingId() : undefined;
  const click: V2ElementClickedProps = {
    page: 'explore',
    area: 'composer',
    element: 'try_prompt',
    ...(entryId
      ? { option_value: `${source}_guest`, hook_id: 'onboarding_signin', entry_id: entryId }
      : { option_value: source, nav_target: 'home' }),
  };
  return { saved, requestId, entryId, click };
}
