import { CARRY_GUEST_SEND_DRAFT_KEY, CARRY_PENDING_DRAFT_KEY, CARRY_STUDIO_DRAFTS_KEY, STUDIO_DRAFT_OWNER_KEY as ownerKey } from '../../../shared/draft-carry';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { PRIVATE_SCOPE_STORAGE_KEY, STUDIO_LOGOUT_REVISION } from './privateAccountStorage';
import { getPrivateSwrIdentity, isVerifyingPrivateOwner, subscribePrivateStorageInvalidation } from './swrCache';

export const STUDIO_DRAFTS_STORAGE_KEY = CARRY_STUDIO_DRAFTS_KEY;
export const AUTH_PENDING_DRAFT_KEY = CARRY_PENDING_DRAFT_KEY;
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

function discardSession(storage: Storage) {
  revokeStudioIntent(storage);
  removeStoredValue(storage, CARRY_GUEST_SEND_DRAFT_KEY);
  removeStoredValue(storage, AUTH_PENDING_DRAFT_KEY);
  removeStoredValue(storage, STUDIO_DRAFTS_STORAGE_KEY);
  removeStoredValue(storage, ownerKey);
}

/** Also check ownership on cold loads, when the previous document missed storage events. */
export function studioSessionStorage(previousSessionKey?: string): Storage | null {
  const storage = safeSessionStorage();
  if (!storage || isVerifyingPrivateOwner()) return null;
  const shared = safeLocalStorage();
  const scope = getPrivateSwrIdentity();
  const sharedScope = shared?.getItem(PRIVATE_SCOPE_STORAGE_KEY);
  if (!shared || (sharedScope ?? null) !== scope) return null;
  bindStudioStorage(storage, shared, scope, previousSessionKey);
  return storage;
}

// Legacy Home sign-in requests may restore text, never an action or project.
function legacyGuestBrief(storage: Storage): string | null {
  const raw = storage.getItem(AUTH_PENDING_DRAFT_KEY);
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw);
    if (draft?.autoResume !== true || !['create_game', 'create_brief'].includes(draft.action) ||
        !['/', '/explore'].includes(draft.returnTo) || typeof draft.instruction !== 'string' ||
        typeof draft.idempotencyKey !== 'string' || typeof draft.savedAt !== 'number' ||
        draft.projectId || draft.templateId || draft.gameId) return null;
    const { action, returnTo, instruction, idempotencyKey, savedAt } = draft;
    return JSON.stringify({ action, returnTo, instruction, idempotencyKey, savedAt });
  } catch {
    console.warn('[studio] Discarded a malformed legacy Home request');
    return null;
  }
}

/** A fresh binding must not authorize drafts from an earlier account. */
export function bindStudioStorage(storage: Storage, shared: Storage | null, scope: string | null, previousSessionKey?: string) {
  const revision = shared?.getItem(STUDIO_LOGOUT_REVISION);
  const guest = JSON.stringify([null, null, revision]);
  const sharedScope = shared?.getItem(PRIVATE_SCOPE_STORAGE_KEY) ?? null;
  // Fresh bindings must never become evidence of ownership for pre-existing unscoped drafts.
  const binding = JSON.stringify([scope, sharedScope, revision, 'scoped']);
  const owner = storage.getItem(ownerKey);
  if (owner === binding || owner === JSON.stringify([scope, sharedScope, revision])) return;
  if (owner !== guest && owner !== JSON.stringify([null, null, revision, 'scoped'])) {
    const firstGuest = owner === null && shared && revision === null && !scope && !sharedScope &&
      previousSessionKey && storage.getItem(previousSessionKey) === null;
    const brief = firstGuest && legacyGuestBrief(storage);
    const send = firstGuest && storage.getItem(CARRY_GUEST_SEND_DRAFT_KEY);
    discardSession(storage);
    if (brief) storage.setItem(AUTH_PENDING_DRAFT_KEY, brief);
    if (send) storage.setItem(CARRY_GUEST_SEND_DRAFT_KEY, send);
  }
  storage.setItem(ownerKey, binding);
}

export function markGuestHomeDraft(storage: Storage, session = studioSessionStorage()) {
  if (!session || storage.getItem(PRIVATE_SCOPE_STORAGE_KEY)) return;
  bindStudioStorage(session, storage, null);
  session.setItem(ownerKey, JSON.stringify([null, null, storage.getItem(STUDIO_LOGOUT_REVISION)]));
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
