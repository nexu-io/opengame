import { CARRY_STUDIO_DRAFTS_KEY, STUDIO_DRAFT_OWNER_KEY as ownerKey } from '../../../shared/draft-carry';
import { hostedPopupApi } from '../utils/hostedPopup';
import { guestDraftOwner, guestOwnerKey } from './studioDraftOwner';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { PRIVATE_SCOPE_STORAGE_KEY, STUDIO_LOGOUT_REVISION } from './privateAccountStorage';
import { getPrivateSwrIdentity, subscribePrivateStorageInvalidation } from './swrCache';

export const STUDIO_DRAFTS_STORAGE_KEY = CARRY_STUDIO_DRAFTS_KEY;
export const GUEST_STUDIO_AUTOSUBMIT_KEY = 'om:guest-studio-autosubmit';
const listeners = new Set<() => void>();

export function subscribeStudioDraftReset(listener: () => void, onDeparture: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // Login may have completed since this workspace mounted.
    const owner = getPrivateSwrIdentity();
    if (!owner || listeners.size) return;
    // A synchronous replacement (including Strict Mode) is still the same workspace.
    queueMicrotask(() => {
      if (!listeners.size && getPrivateSwrIdentity() === owner) onDeparture();
    });
  };
}

function removeStoredValue(storage: Storage, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    // A failed removal must not leave readable content under the next owner.
    storage.setItem(key, '');
  }
}

export function revokeStudioIntent(storage: Storage) {
  removeStoredValue(storage, GUEST_STUDIO_AUTOSUBMIT_KEY);
}

function readStudioIntent(storage: Storage) {
  const raw = storage.getItem(GUEST_STUDIO_AUTOSUBMIT_KEY);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as { ticket?: string; reviewOnly?: boolean; revision?: string | null } | null;
  } catch {
    // A damaged intent cannot authorize a send. Keep the separately stored draft.
    revokeStudioIntent(storage);
    return null;
  }
}

function discardSession(storage: Storage) {
  revokeStudioIntent(storage);
  removeStoredValue(storage, guestOwnerKey);
  removeStoredValue(storage, STUDIO_DRAFTS_STORAGE_KEY);
  removeStoredValue(storage, ownerKey);
}

/** Inspect the intent without binding a guest session to a cached account. */
export function needsStudioDraftAccount(): boolean {
  try {
    const storage = safeSessionStorage();
    if (!storage) return false;
    const pending = readStudioIntent(storage);
    return Boolean(pending?.ticket || (hostedPopupApi && storage.getItem(STUDIO_DRAFTS_STORAGE_KEY)));
  } catch {
    // fail-open: Without a readable intent there is no ticket to resume.
    return false;
  }
}

/** Also check ownership on cold loads, when the previous document missed storage events. */
export function studioSessionStorage(): Storage | null {
  const storage = safeSessionStorage();
  if (!storage) return null;
  const shared = safeLocalStorage();
  const scope = getPrivateSwrIdentity();
  const sharedScope = shared?.getItem(PRIVATE_SCOPE_STORAGE_KEY);
  if (sharedScope && sharedScope !== scope) return null;
  bindStudioStorage(storage, shared, scope);
  return storage;
}

/** Only an explicitly marked guest session may pass through first sign-in. */
export function bindStudioStorage(storage: Storage, shared: Storage | null, scope: string | null) {
  const revision = shared?.getItem(STUDIO_LOGOUT_REVISION);
  const guest = JSON.stringify([null, null, revision]);
  const binding = JSON.stringify([scope, shared?.getItem(PRIVATE_SCOPE_STORAGE_KEY), revision]);
  const owner = storage.getItem(ownerKey);
  if (owner === guest) {
    // Capture the receipt even if the summary currently says guest. The composer
    // may revoke auto-submit immediately, long before the next sign-in.
    const pending = readStudioIntent(storage);
    const expected = guestDraftOwner(storage, pending?.ticket);
    if (!scope) return;
    const abandoned = pending?.ticket && (pending.reviewOnly || pending.revision !== revision || !expected);
    if (abandoned || (expected && expected !== scope)) {
      discardSession(storage);
      // The guest may already be editing after a 401. Retire in-memory copies too.
      for (const listener of listeners) listener();
    } else {
      removeStoredValue(storage, guestOwnerKey);
    }
  } else if (owner === binding) return;
  else discardSession(storage);
  storage.setItem(ownerKey, binding);
}

function retireStudioDrafts() {
  try {
    const storage = safeSessionStorage();
    if (storage) discardSession(storage);
  } finally {
    for (const listener of listeners) listener();
  }
}

// Session storage outlives the workspace and must be retired even with no React subscribers.
subscribePrivateStorageInvalidation(leavingAccount => {
  if (leavingAccount) retireStudioDrafts();
  else studioSessionStorage(); // Adopt a guest's draft on first sign-in.
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key !== PRIVATE_SCOPE_STORAGE_KEY) return;
    if (event.storageArea && event.storageArea !== safeLocalStorage()) return;
    // Even if the final scope is unchanged, consent cannot span a queued logout or A → B → A.
    const scope = getPrivateSwrIdentity();
    if (scope && event.newValue !== scope && (!event.oldValue || event.oldValue === scope)) retireStudioDrafts();
  });
}
