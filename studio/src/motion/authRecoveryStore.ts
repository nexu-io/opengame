import { V2_UUID_RE } from '../../../tracking/v2/contract.ts';
import { localizedModelHubRedirect, parseLocalizedModelHubPath } from '../../../shared/localized-model-hub';

export const AUTH_PENDING_DRAFT_KEY = 'openmotion.auth.pending-draft.v1';
export const HOME_DRAFT_STORAGE_KEY = 'motion.home.draft.v1';
export const STUDIO_DRAFTS_STORAGE_KEY = 'openmotion.studio.drafts.v1';
export const HAD_AUTH_SESSION_KEY = 'openmotion.auth.had-session.v1';
export const AUTH_RECOVERY_EVENT = 'motion:auth-recovery';
export const AUTH_PENDING_DRAFT_CHANGED_EVENT = 'motion:auth-pending-draft-changed';
const PENDING_DRAFT_TTL_MS = 30 * 60_000;

function notifyAuthPendingDraftChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(AUTH_PENDING_DRAFT_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch failures.
  }
}

export type AuthRecoveryKind = 'auth_required' | 'auth_unavailable';

export type PendingGameInteractionSource = 'template' | 'mine' | 'community';

export interface AuthPendingDraft {
  readonly returnTo: string;
  readonly action:
    | 'create_project'
    | 'create_brief'
    | 'create_game'
    | 'start_session'
    | 'use_template'
    | 'open_editor'
    | 'save_edit'
    | 'game_reaction'
    | 'game_favorite'
    | 'generic';
  readonly idempotencyKey: string;
  readonly templateId?: string;
  readonly instruction?: string;
  readonly projectId?: string;
  readonly gameId?: string;
  readonly gameSource?: PendingGameInteractionSource;
  readonly reactionValue?: -1 | 0 | 1;
  readonly favoriteValue?: boolean;
  readonly homeDraftSnapshot?: string | null;
  readonly autoResume?: boolean;
  readonly savedAt: number;
}

export interface AuthRecoveryDetail {
  readonly kind: AuthRecoveryKind;
  readonly status: number;
  readonly message: string;
  readonly returnTo?: string;
  readonly draft?: AuthPendingDraft | null;
  readonly sessionExpired?: boolean;
  readonly hasDraft?: boolean;
}

export function isHomeBriefDraftAction(action?: AuthPendingDraft['action'] | null): boolean {
  return action === 'create_brief' || action === 'create_game';
}

export function markAuthenticatedSession(authenticated: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (authenticated) {
      window.sessionStorage.setItem(HAD_AUTH_SESSION_KEY, '1');
    } else {
      clearGuestStudioAutoSubmit();
      window.sessionStorage.removeItem(HAD_AUTH_SESSION_KEY);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function hadAuthenticatedSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(HAD_AUTH_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function readPersistedStudioDrafts<T = Record<string, unknown>>(): Record<string, T> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(STUDIO_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function hasMeaningfulStudioDraft(draft: unknown): boolean {
  if (!draft || typeof draft !== 'object') return false;
  const record = draft as {
    prompt?: unknown;
    references?: unknown;
    relight?: unknown;
    videoChoices?: unknown;
    preferredModel?: unknown;
    parameters?: unknown;
    batchCount?: unknown;
  };
  if (typeof record.prompt === 'string' && record.prompt.trim().length > 0) return true;
  if (typeof record.preferredModel === 'string' && record.preferredModel.startsWith('hub:')) return true;
  if (Array.isArray(record.references) && record.references.length > 0) return true;
  if (record.relight && typeof record.relight === 'object' && Object.keys(record.relight).length > 0) return true;
  if (record.videoChoices && typeof record.videoChoices === 'object' && Object.keys(record.videoChoices).length > 0) return true;
  if (record.parameters && typeof record.parameters === 'object' && !Array.isArray(record.parameters) && Object.keys(record.parameters).length > 0) return true;
  if (typeof record.batchCount === 'number' && Number.isInteger(record.batchCount) && record.batchCount > 1 && record.batchCount <= 4) return true;
  return false;
}

export function savePersistedStudioDraft(key: string, draft: unknown): void {
  if (typeof window === 'undefined' || !key) return;
  try {
    const current = readPersistedStudioDrafts<Record<string, unknown>>();
    if (!hasMeaningfulStudioDraft(draft)) {
      if (!(key in current)) return;
      delete current[key];
    } else {
      const record = draft as Record<string, unknown>;
      // Persist only serializable creation fields (drop heavy Asset objects in `target`).
      const serializable: Record<string, unknown> = {
        modality: record.modality,
        prompt: typeof record.prompt === 'string' ? record.prompt : '',
        references: Array.isArray(record.references) ? record.references : [],
      };
      if (record.capabilityOptions !== undefined) serializable.capabilityOptions = record.capabilityOptions;
      if (record.relight !== undefined) serializable.relight = record.relight;
      if (record.videoChoices !== undefined) serializable.videoChoices = record.videoChoices;
      if (record.shotPreferences !== undefined) serializable.shotPreferences = record.shotPreferences;
      if (typeof record.preferredModel === 'string') serializable.preferredModel = record.preferredModel;
      if (typeof record.model === 'string') serializable.model = record.model;
      if (record.parameters !== undefined) serializable.parameters = record.parameters;
      if (typeof record.batchCount === 'number' && Number.isInteger(record.batchCount) && record.batchCount >= 1 && record.batchCount <= 4) {
        serializable.batchCount = record.batchCount;
      }
      current[key] = serializable;
    }
    if (Object.keys(current).length === 0) {
      window.sessionStorage.removeItem(STUDIO_DRAFTS_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(STUDIO_DRAFTS_STORAGE_KEY, JSON.stringify(current));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function clearPersistedStudioDraft(key: string): void {
  if (typeof window === 'undefined' || !key) return;
  try {
    const current = readPersistedStudioDrafts<Record<string, unknown>>();
    if (!(key in current)) return;
    delete current[key];
    if (Object.keys(current).length === 0) {
      window.sessionStorage.removeItem(STUDIO_DRAFTS_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(STUDIO_DRAFTS_STORAGE_KEY, JSON.stringify(current));
    }
  } catch {
    // Ignore storage failures.
  }
}

export function hasPersistedStudioDraft(): boolean {
  const drafts = readPersistedStudioDrafts();
  return Object.values(drafts).some(hasMeaningfulStudioDraft);
}

export function hasPreservedUnsavedDraft(
  detail?: AuthRecoveryDetail | null,
  pendingDraft?: AuthPendingDraft | null,
): boolean {
  if (detail?.hasDraft) return true;
  if (pendingDraft?.instruction?.trim()) return true;
  if (pendingDraft?.templateId) return true;
  if (pendingDraft?.homeDraftSnapshot?.trim()) return true;
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage.getItem(HOME_DRAFT_STORAGE_KEY)?.trim()) return true;
    } catch {
      // Ignore storage failures.
    }
  }
  return hasPersistedStudioDraft();
}

export function consumeAuthCancelledFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const url = new URL(window.location.href);
  if (url.searchParams.get('auth_cancelled') !== '1') return false;
  url.searchParams.delete('auth_cancelled');
  const nextHref = `${url.pathname}${url.search}${url.hash}`;
  try {
    window.history.replaceState(window.history.state, '', nextHref);
  } catch {
    // Ignore history API restrictions in embedded frames.
  }
  cancelAuthPendingIntent();
  return true;
}

/**
 * The user declined to sign in (cancelled the OIDC page or dismissed the sign-in prompt).
 * A later, unrelated sign-in must never auto-submit or auto-create a project, while
 * user-entered drafts stay available for a manual resume.
 */
export function cancelAuthPendingIntent(): void {
  clearGuestStudioAutoSubmit();
  const existing = readAuthPendingDraft();
  if (!existing) return;
  if (existing.instruction?.trim() || existing.homeDraftSnapshot?.trim()) {
    const preserved: AuthPendingDraft = { ...existing, autoResume: false };
    try {
      window.sessionStorage.setItem(AUTH_PENDING_DRAFT_KEY, JSON.stringify(preserved));
    } catch {
      // Ignore storage failures.
    }
    notifyAuthPendingDraftChanged();
  } else {
    clearAuthPendingDraft();
  }
}

export function currentReturnToPath(): string {
  if (typeof window === 'undefined') return '/';
  const target = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return target.startsWith('/') ? target : '/';
}

/** A sign-in draft belongs to the page that originally requested authentication. */
export function matchesAuthReturnPath(returnTo: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const origin = window.location.origin;
    const expected = new URL(returnTo, origin);
    const actual = new URL(window.location.href);
    if (expected.origin !== origin) return false;
    for (const url of [expected, actual]) url.searchParams.delete('auth_cancelled');
    const localized = parseLocalizedModelHubPath(actual.pathname);
    // Old NB3 sign-in returns keep the exact intent after the pathname-only redirect.
    const samePath = expected.pathname === actual.pathname || (localized !== null
      && localizedModelHubRedirect(expected.pathname, '', '', localized.locale) === actual.pathname);
    return samePath && expected.search === actual.search && expected.hash === actual.hash;
  } catch {
    return false;
  }
}

export function saveAuthPendingDraft(
  input: Omit<AuthPendingDraft, 'returnTo' | 'idempotencyKey' | 'savedAt' | 'homeDraftSnapshot'> & {
    returnTo?: string;
    idempotencyKey?: string;
    homeDraftSnapshot?: string | null;
  },
): AuthPendingDraft {
  let homeDraftSnapshot = input.homeDraftSnapshot;
  if (homeDraftSnapshot === undefined && typeof window !== 'undefined') {
    try {
      homeDraftSnapshot = window.localStorage.getItem(HOME_DRAFT_STORAGE_KEY);
    } catch {
      homeDraftSnapshot = null;
    }
  }
  const existing = readAuthPendingDraft();
  const sameIntent =
    existing &&
    existing.action === input.action &&
    existing.templateId === input.templateId &&
    existing.instruction === input.instruction &&
    existing.projectId === input.projectId &&
    existing.gameId === input.gameId &&
    existing.gameSource === input.gameSource &&
    existing.reactionValue === input.reactionValue &&
    existing.favoriteValue === input.favoriteValue;

  const draft: AuthPendingDraft = {
    returnTo: input.returnTo ?? currentReturnToPath(),
    action: input.action,
    idempotencyKey: input.idempotencyKey ?? (sameIntent ? existing.idempotencyKey : crypto.randomUUID()),
    ...(input.templateId ? { templateId: input.templateId } : {}),
    ...(input.instruction ? { instruction: input.instruction } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.gameId ? { gameId: input.gameId } : {}),
    ...(input.gameSource ? { gameSource: input.gameSource } : {}),
    ...(input.reactionValue !== undefined ? { reactionValue: input.reactionValue } : {}),
    ...(input.favoriteValue !== undefined ? { favoriteValue: input.favoriteValue } : {}),
    ...(homeDraftSnapshot !== undefined ? { homeDraftSnapshot } : {}),
    ...(input.autoResume && !isHomeBriefDraftAction(input.action) ? { autoResume: true } : {}),
    savedAt: Date.now(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(AUTH_PENDING_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // Ignore storage quota / private mode failures.
    }
    notifyAuthPendingDraftChanged();
  }
  return draft;
}

export function readAuthPendingDraft(nowMs = Date.now()): AuthPendingDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(AUTH_PENDING_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthPendingDraft>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.idempotencyKey !== 'string') return null;
    if (typeof parsed.savedAt !== 'number' || nowMs - parsed.savedAt > PENDING_DRAFT_TTL_MS) {
      window.sessionStorage.removeItem(AUTH_PENDING_DRAFT_KEY);
      return null;
    }
    const validGameSource =
      parsed.gameSource === 'template' || parsed.gameSource === 'mine' || parsed.gameSource === 'community'
        ? parsed.gameSource
        : undefined;
    const validReactionValue =
      parsed.reactionValue === -1 || parsed.reactionValue === 0 || parsed.reactionValue === 1
        ? parsed.reactionValue
        : undefined;
    return {
      returnTo: typeof parsed.returnTo === 'string' && parsed.returnTo.startsWith('/') ? parsed.returnTo : '/',
      action: parsed.action ?? 'generic',
      idempotencyKey: parsed.idempotencyKey,
      ...(typeof parsed.templateId === 'string' ? { templateId: parsed.templateId } : {}),
      ...(typeof parsed.instruction === 'string' ? { instruction: parsed.instruction } : {}),
      ...(typeof parsed.projectId === 'string' ? { projectId: parsed.projectId } : {}),
      ...(typeof parsed.gameId === 'string' && parsed.gameId.trim() ? { gameId: parsed.gameId.trim() } : {}),
      ...(validGameSource ? { gameSource: validGameSource } : {}),
      ...(validReactionValue !== undefined ? { reactionValue: validReactionValue } : {}),
      ...(typeof parsed.favoriteValue === 'boolean' ? { favoriteValue: parsed.favoriteValue } : {}),
      ...(parsed.homeDraftSnapshot !== undefined ? { homeDraftSnapshot: parsed.homeDraftSnapshot } : {}),
      ...(parsed.autoResume === true && !isHomeBriefDraftAction(parsed.action) ? { autoResume: true } : {}),
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function restoreHomeDraftIfMissing(draft: AuthPendingDraft | null): void {
  if (!draft?.homeDraftSnapshot || typeof window === 'undefined') return;
  try {
    if (!window.localStorage.getItem(HOME_DRAFT_STORAGE_KEY)) {
      window.localStorage.setItem(HOME_DRAFT_STORAGE_KEY, draft.homeDraftSnapshot);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function clearAuthPendingDraft(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(AUTH_PENDING_DRAFT_KEY);
  } catch {
    // Ignore storage failures.
  }
  notifyAuthPendingDraftChanged();
}

const GUEST_STUDIO_AUTOSUBMIT_KEY = 'om:guest-studio-autosubmit';

interface GuestStudioAutoSubmitEntry {
  draftKey: string;
  savedAt: number;
  requestId?: string;
}

export function armGuestStudioAutoSubmit(draftKey: string, reservedRequestId?: string): string | undefined {
  if (typeof window === 'undefined' || !draftKey) return;
  try {
    const requestId = reservedRequestId && V2_UUID_RE.test(reservedRequestId) ? reservedRequestId : crypto.randomUUID();
    const entry: GuestStudioAutoSubmitEntry = { draftKey, savedAt: Date.now(), requestId };
    window.sessionStorage.setItem(GUEST_STUDIO_AUTOSUBMIT_KEY, JSON.stringify(entry));
    return requestId;
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function clearGuestStudioAutoSubmit(draftKey?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (draftKey) {
      const raw = window.sessionStorage.getItem(GUEST_STUDIO_AUTOSUBMIT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<GuestStudioAutoSubmitEntry>;
      if (parsed.draftKey !== draftKey) return;
    }
    window.sessionStorage.removeItem(GUEST_STUDIO_AUTOSUBMIT_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function pendingGuestStudioAutoSubmit(draftKey: string, nowMs = Date.now()): GuestStudioAutoSubmitEntry | undefined {
  if (typeof window === 'undefined' || !draftKey) return undefined;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('auth_cancelled') === '1') {
      clearGuestStudioAutoSubmit(draftKey);
      return undefined;
    }
    const raw = window.sessionStorage.getItem(GUEST_STUDIO_AUTOSUBMIT_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<GuestStudioAutoSubmitEntry>;
    if (parsed.draftKey !== draftKey) return undefined;
    if (typeof parsed.savedAt !== 'number' || nowMs - parsed.savedAt > PENDING_DRAFT_TTL_MS) {
      window.sessionStorage.removeItem(GUEST_STUDIO_AUTOSUBMIT_KEY);
      return undefined;
    }
    return { draftKey, savedAt: parsed.savedAt, requestId: parsed.requestId };
  } catch {
    return undefined;
  }
}

export function hasPendingGuestStudioAutoSubmit(draftKey: string, nowMs = Date.now()): boolean {
  return Boolean(pendingGuestStudioAutoSubmit(draftKey, nowMs));
}

export function consumeGuestStudioAutoSubmit(draftKey: string): string | undefined {
  const pending = pendingGuestStudioAutoSubmit(draftKey);
  if (!pending) return;
  clearGuestStudioAutoSubmit(draftKey);
  // Older tabs may have saved a draft without a request ID. Never forward arbitrary storage values.
  const id = pending.requestId;
  return typeof id === 'string' && V2_UUID_RE.test(id) ? id : crypto.randomUUID();
}

export function classifyAuthHttpError(
  status: number,
  payload: Record<string, unknown>,
  fallbackMessage?: string,
): AuthRecoveryDetail | null {
  const errorCode = typeof payload.errorCode === 'string' ? payload.errorCode : undefined;
  const code = typeof payload.code === 'string' ? payload.code : undefined;
  const message =
    typeof payload.error === 'string'
      ? payload.error
      : fallbackMessage || (status === 503 ? 'Temporarily unable to verify login status.' : 'Sign in required.');

  if (status === 503 && (errorCode === 'auth_unavailable' || code === 'AUTH_UNAVAILABLE')) {
    return { kind: 'auth_unavailable', status: 503, message };
  }
  if (status === 401 && (errorCode === 'auth_required' || code === 'UNAUTHORIZED')) {
    const serverSessionExpired =
      typeof payload.sessionExpired === 'boolean' ? payload.sessionExpired : undefined;
    const inferredExpired = /session expired|revoked/i.test(message);
    const sessionExpired =
      serverSessionExpired === true || inferredExpired || hadAuthenticatedSession();
    return {
      kind: 'auth_required',
      status: 401,
      message,
      sessionExpired,
    };
  }
  return null;
}

export function notifyAuthRecovery(detail: AuthRecoveryDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AuthRecoveryDetail>(AUTH_RECOVERY_EVENT, { detail }));
}
