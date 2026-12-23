import { safeLocalStorage } from '../utils/safeStorage';
import {
  AUTH_PENDING_DRAFT_CHANGED_EVENT, PENDING_DRAFT_TTL_MS, subscribeStudioDrafts, hasPersistedStudioDraft, readAuthPendingDraft,
} from './authRecoveryStore';

export const WORKSPACE_LOCK = 'om:workspace-session';
let holds = 0;
const idleListeners = new Set<() => void>();
export function subscribeWorkspaceIdle(listener: () => void) {
  idleListeners.add(listener);
  return () => { idleListeners.delete(listener); };
}

/** A session cookie is shared with other Studio tabs. Keep it pinned while a
 * project, running conversation, attachment or unsent composer is in use. */
export function pinWorkspace() {
  holds++;
  const controller = new AbortController();
  const { signal } = controller;
  void navigator.locks?.request(WORKSPACE_LOCK, { mode: 'shared', signal }, () => {
    if (!signal.aborted) return new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  }).catch(() => {
    if (!signal.aborted) console.warn('Workspace edit lock unavailable');
  });
  return () => {
    holds--;
    controller.abort();
    if (!holds) for (const notify of idleListeners) notify();
  };
}

export function idleWorkspaceRoute({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  const path = pathname.replace(/^\/studio(?=\/|$)/, '') || '/';
  if (hash || !/^\/(?:explore|projects|studios\/game|game|agent|settings(?:\/(?:account|subscription))?)?\/?$/.test(path)) return false;
  const query = new URLSearchParams(search);
  return [...query.keys()].every(key => ['mode', 'tab', 'view', 'lang', 'entry'].includes(key));
}

function hasStoredDraft() {
  return hasPersistedStudioDraft() || Boolean(readAuthPendingDraft());
}

// A hidden composer can outlive its route. Keep its tab in the shared lock
// until the last draft is consumed, including drafts restored on reload.
export function guardStoredDrafts() {
  let release: (() => void) | undefined;
  let expiry: number | undefined;
  const update = () => {
    window.clearTimeout(expiry);
    const pending = readAuthPendingDraft();
    if (pending) expiry = window.setTimeout(update, Math.max(1, pending.savedAt + PENDING_DRAFT_TTL_MS + 1 - Date.now()));
    if (pending || hasPersistedStudioDraft()) release ??= pinWorkspace();
    else {
      release?.();
      release = undefined;
    }
  };
  update();
  const unsubscribe = subscribeStudioDrafts(update);
  window.addEventListener(AUTH_PENDING_DRAFT_CHANGED_EVENT, update);
  return () => {
    window.clearTimeout(expiry);
    unsubscribe();
    window.removeEventListener(AUTH_PENDING_DRAFT_CHANGED_EVENT, update);
    release?.();
  };
}

export function canChangeWorkspace() {
  if (holds || hasStoredDraft() || !idleWorkspaceRoute(location)) return false;
  if (document.querySelector('iframe, [data-easter-playing="true"], [role="dialog"]') ||
      Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio')).some(media => !media.paused && !media.ended) ||
      Array.from(document.querySelectorAll('*')).some(node => node.scrollTop || node.scrollLeft)) return false;
  // Private scope invalidation retires stored drafts. Do not initiate it while
  // there is unsent work, including work in a retained, hidden composer.
  if (Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).some(element =>
    element instanceof HTMLTextAreaElement ? element.value : element.textContent)) return false;
  const storage = safeLocalStorage();
  return storage !== null && !Object.keys(storage).some(key =>
    (key === 'motion.home.draft.v1' || key.startsWith('motion.conversation.draft.v1:')) && storage.getItem(key));
}
