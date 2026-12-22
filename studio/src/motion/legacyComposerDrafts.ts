import {
  CARRY_HOME_DRAFT_KEY, CARRY_PRIVATE_SCOPE_KEY, STUDIO_DRAFT_OWNER_KEY, STUDIO_LOGOUT_REVISION, draftCarryArea,
} from '../../../shared/draft-carry';
import { safeSessionStorage } from '../utils/safeStorage';

export function composerStorageKey(key: string, owner: string | null): string {
  return owner ? `${key}:${encodeURIComponent(owner)}` : key;
}

function moveDraft(storage: Storage, key: string, scope: string, value: string): boolean {
  const target = composerStorageKey(key, scope);
  if (storage.getItem(key) !== value || storage.getItem(target) !== null) return false;
  storage.setItem(target, value);
  if (storage.getItem(target) !== value) return false;
  if (storage.getItem(key) === value) storage.removeItem(key);
  return true;
}

export function guestHomeDraft(storage: Storage): string | null {
  const revision = storage.getItem(STUDIO_LOGOUT_REVISION);
  const owner = safeSessionStorage()?.getItem(STUDIO_DRAFT_OWNER_KEY);
  if (owner !== JSON.stringify([null, null, revision]) || storage.getItem(CARRY_PRIVATE_SCOPE_KEY)) return null;
  return storage.getItem(CARRY_HOME_DRAFT_KEY);
}

export function adoptGuestHomeDraft(storage: Storage, scope: string, value: string): void {
  try {
    if (storage.getItem(CARRY_PRIVATE_SCOPE_KEY) === scope) moveDraft(storage, CARRY_HOME_DRAFT_KEY, scope, value);
  } catch {
    console.warn('[studio] Could not move the guest home draft');
  }
}

// Capture the old tab's evidence before Studio can bind session storage to the
// account currently loading. A new binding cannot prove who wrote old text.
export function legacyComposerMigration(storage: Storage, scope: string): (() => boolean) | null {
  try {
    const session = safeSessionStorage();
    if (!session) return null;
    const revision = storage.getItem(STUDIO_LOGOUT_REVISION);
    const owner = session.getItem(STUDIO_DRAFT_OWNER_KEY);
    const binding = JSON.stringify([scope, scope, revision]);
    if (owner !== binding) return null;
    const drafts = new Map<string, string>();
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || key === CARRY_PRIVATE_SCOPE_KEY || draftCarryArea(key) !== 'localStorage') continue;
      const value = storage.getItem(key);
      if (value) drafts.set(key, value);
    }
    if (!drafts.size) return null;
    return () => {
      let changed = false;
      for (const [key, value] of drafts) {
        try {
          const current = session.getItem(STUDIO_DRAFT_OWNER_KEY);
          if (current !== binding || storage.getItem(CARRY_PRIVATE_SCOPE_KEY) !== scope ||
              storage.getItem(STUDIO_LOGOUT_REVISION) !== revision) break;
          if (moveDraft(storage, key, scope, value)) changed = true;
        } catch {
          // Keep the original when storage is full or unavailable.
          break;
        }
      }
      return changed;
    };
  } catch {
    console.warn('[studio] Skipped legacy draft migration because storage was unavailable');
    return null;
  }
}
