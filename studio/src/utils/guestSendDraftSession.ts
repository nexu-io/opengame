import { CARRY_GUEST_SEND_DRAFT_KEY as GUEST_SEND_DRAFT_KEY, STUDIO_LOGOUT_REVISION } from '../../../shared/draft-carry';
import { readStorage, storageLifetime, writeStorage } from '../gameHostBoundary/storage';
import { currentReturnToPath, matchesAuthReturnPath } from '../motion/authRecoveryStore';
import type { GuestSendDraft } from '../super-agent/guestSendDraft';
import { subscribePrivateStorageInvalidation } from '../motion/swrCache';

export type GuestDraftReturn = Partial<GuestSendDraft> & {
  text: string;
  returnTo: string;
  savedAt: number;
  logoutRevision?: string | null;
};

const RETURN_TTL_MS = 10 * 60_000;
let pendingReturn: GuestDraftReturn | null = null;

export function guestLogoutRevision() {
  // The mounted Game host already binds its pending intent to the session owner.
  try { return storageLifetime() ? null : readStorage('local', STUDIO_LOGOUT_REVISION); }
  catch {
    // fail-open: blocked local storage must not prevent sign-in.
    return null;
  }
}

// Call immediately before redirecting. The cancellation callback only removes this exact backup.
export function saveGuestSendDraft<T extends { text: string }>(draft: T) {
  const serialized = JSON.stringify({
    ...draft, savedAt: Date.now(), returnTo: currentReturnToPath(), logoutRevision: guestLogoutRevision(),
  });
  try {
    writeStorage('session', GUEST_SEND_DRAFT_KEY, serialized);
  } catch {
    // fail-open: a blocked store must not prevent sign-in.
    return;
  }
  return () => {
    try {
      if (readStorage('session', GUEST_SEND_DRAFT_KEY) === serialized) writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
    } catch {
      // fail-open: storage may have become unavailable while the modal was open.
    }
  };
}

function validReturn(draft: GuestDraftReturn | null): draft is GuestDraftReturn {
  if (!draft || typeof draft.text !== 'string' || !Number.isFinite(draft.savedAt)) return false;
  const age = Date.now() - draft.savedAt;
  return age >= 0 && age < RETURN_TTL_MS && typeof draft.returnTo === 'string'
    && draft.returnTo.startsWith('/') && matchesAuthReturnPath(draft.returnTo)
    && (draft.logoutRevision ?? null) === guestLogoutRevision();
}

// Consume the session entry before validation, even on the wrong route or an invalid return.
export function takeGuestSendDraft(): GuestDraftReturn | null {
  const claimed = pendingReturn;
  pendingReturn = null;
  try {
    const raw = readStorage('session', GUEST_SEND_DRAFT_KEY);
    if (raw !== null) writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
    const draft = raw === null ? claimed : JSON.parse(raw) as GuestDraftReturn;
    return validReturn(draft) ? draft : null;
  } catch {
    // fail-open: discard unreadable backups and continue with an empty composer.
    return null;
  }
}

// The first document must claim the return before any lazy studio route mounts.
export function claimGuestSendDraft() {
  pendingReturn = takeGuestSendDraft();
}

export function discardGuestSendDraft() {
  pendingReturn = null;
  try { writeStorage('session', GUEST_SEND_DRAFT_KEY, null); } catch {
    // fail-open: a blocked session store must not interrupt account teardown.
  }
}

subscribePrivateStorageInvalidation(leavingAccount => {
  if (leavingAccount) discardGuestSendDraft();
  else claimGuestSendDraft();
});
