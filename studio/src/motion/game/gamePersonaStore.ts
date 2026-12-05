import { useSyncExternalStore } from 'react';
import {
  GAME_ACTION_HISTORY_LIMIT,
  GAME_CREDIT_REWARD_USD,
  defaultGamePersona,
  isGamePersonaConfigured,
  normalizeCreatorUsername,
  normalizeGameActionEvent,
  normalizeGamePersona,
  slugifyCreatorUsername,
  type GameActionEvent,
  type GameCreatorPersona,
} from '../../../../shared/game-persona-contract';
import type { AccountSummary } from '../../../../shared/provider-directory';

export const GAME_PERSONA_STORAGE_KEY = 'openmotion.game.persona.v1';
export const GAME_PERSONA_PROMPTED_STORAGE_KEY = 'openmotion.game.persona.auto-prompted.v1';
export const GAME_ACTIONS_STORAGE_KEY = 'openmotion.game.for-you.actions.v1';
export const GAME_PERSONA_ENDPOINT = '/motion-api/games/persona';
export const GAME_PERSONA_COMPLETE_ENDPOINT = '/motion-api/games/persona/complete';
export const GAME_PERSONA_USERNAME_CHECK_ENDPOINT = '/motion-api/games/persona/username-check';
export const GAME_CREATORS_ENDPOINT = '/motion-api/games/creators';
export const GAME_FOR_YOU_EVENTS_ENDPOINT = '/motion-api/games/for-you/events';

export type GamePersonaPlanTier = 'free' | 'paid' | 'max' | 'unknown';

const TOP_TIER_PLANS = new Set(['max', 'ultra', 'team', 'enterprise']);

type PersonaStoreState = {
  viewerId: string | null;
  persona: GameCreatorPersona;
  persisted: boolean;
  actions: GameActionEvent[];
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  version: number;
};

/** Classify an account's subscription tier for plan-aware onboarding and persona banners. */
export function resolveGamePersonaPlanTier(
  account: Pick<AccountSummary, 'state' | 'plan' | 'billingUnavailable'> | null | undefined,
): GamePersonaPlanTier {
  if (account?.state !== 'signed-in' || account.billingUnavailable) return 'unknown';
  const normalized = account.plan?.trim().toLowerCase() ?? '';
  if (!normalized) return 'unknown';
  if (TOP_TIER_PLANS.has(normalized)) return 'max';
  if (normalized === 'free') return 'free';
  return 'paid';
}

/** Only confirmed Free-plan accounts are eligible for the $0.10 starter test credit onboarding offer. */
export function isStarterCreditEligible(
  account: Pick<AccountSummary, 'state' | 'plan' | 'billingUnavailable'> | null | undefined,
): boolean {
  return resolveGamePersonaPlanTier(account) === 'free';
}

/** Build a stable per-account scope key so once-only auto-prompt tracking never leaks across users. */
export function personaAccountScopeKey(
  viewerId: string | null | undefined,
  account: Pick<AccountSummary, 'state' | 'user'> | null | undefined,
): string | null {
  if (account?.state !== 'signed-in') return null;
  if (typeof viewerId === 'string' && viewerId.trim() && viewerId !== 'local') {
    return viewerId.trim();
  }
  const email = account.user?.email?.trim().toLowerCase();
  if (email) return `email:${email}`;
  const name = account.user?.name?.trim().toLowerCase();
  if (name) return `name:${name}`;
  return 'signed-in';
}

function readAutoPromptedMap(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(GAME_PERSONA_PROMPTED_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.trim()) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Check whether onboarding has already been auto-prompted once for the given signed-in account scope. */
export function hasPersonaAutoPrompted(scopeKey: string | null): boolean {
  if (!scopeKey) return false;
  return Boolean(readAutoPromptedMap()[scopeKey]);
}

/** Record that onboarding has been auto-prompted once for the given signed-in account scope. */
export function markPersonaAutoPrompted(scopeKey: string | null): void {
  if (!scopeKey) return;
  try {
    const next = { ...readAutoPromptedMap(), [scopeKey]: new Date().toISOString() };
    globalThis.localStorage?.setItem(GAME_PERSONA_PROMPTED_STORAGE_KEY, JSON.stringify(next));
  } catch { /* private mode */ }
}

/** Clear recorded auto-prompt state (used in tests or explicit account reset). */
export function clearPersonaAutoPrompted(scopeKey?: string | null): void {
  try {
    if (!scopeKey) {
      globalThis.localStorage?.removeItem(GAME_PERSONA_PROMPTED_STORAGE_KEY);
      return;
    }
    const next = readAutoPromptedMap();
    delete next[scopeKey];
    globalThis.localStorage?.setItem(GAME_PERSONA_PROMPTED_STORAGE_KEY, JSON.stringify(next));
  } catch { /* private mode */ }
}

/** Pure state-machine predicate determining whether an unconfigured signed-in user should receive the once-only onboarding popup. */
export function shouldAutoPromptGamePersona(input: {
  account: AccountSummary | null | undefined;
  persona: GameCreatorPersona;
  status: PersonaStoreState['status'];
  viewerId: string | null;
  hasActiveGame?: boolean;
  suppressed?: boolean;
  modalOpen?: boolean;
}): boolean {
  if (input.suppressed || input.hasActiveGame || input.modalOpen) return false;
  if (input.account?.state !== 'signed-in') return false;
  if (input.status !== 'ready') return false;
  if (isGamePersonaConfigured(input.persona)) return false;
  if (input.persona.onboardingDismissedAt) return false;
  const scopeKey = personaAccountScopeKey(input.viewerId, input.account);
  if (hasPersonaAutoPrompted(scopeKey)) return false;
  return true;
}

function readLocalPersona(): { viewerId: string | null; persona: GameCreatorPersona; persisted: boolean } {
  try {
    const raw = globalThis.localStorage?.getItem(GAME_PERSONA_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'persona' in parsed) {
        const envelope = parsed as { viewerId?: unknown; persona?: unknown };
        const normalized = normalizeGamePersona(envelope.persona);
        if (normalized) {
          return {
            viewerId: typeof envelope.viewerId === 'string' && envelope.viewerId.trim() ? envelope.viewerId.trim() : null,
            persona: normalized,
            persisted: true,
          };
        }
      }
      const legacy = normalizeGamePersona(parsed);
      if (legacy) return { viewerId: null, persona: legacy, persisted: true };
    }
  } catch { /* ignore storage errors */ }
  return { viewerId: null, persona: defaultGamePersona(), persisted: false };
}

function writeLocalPersona(persona: GameCreatorPersona, viewerId: string | null = state.viewerId): void {
  try {
    globalThis.localStorage?.setItem(
      GAME_PERSONA_STORAGE_KEY,
      JSON.stringify({ viewerId, persona }),
    );
  } catch { /* private mode */ }
}

function readLocalActions(): GameActionEvent[] {
  try {
    const raw = globalThis.localStorage?.getItem(GAME_ACTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: GameActionEvent[] = [];
    for (const item of parsed) {
      const normalized = normalizeGameActionEvent(item);
      if (normalized) out.push(normalized);
    }
    return out.slice(-GAME_ACTION_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function writeLocalActions(actions: readonly GameActionEvent[]): void {
  try {
    globalThis.localStorage?.setItem(
      GAME_ACTIONS_STORAGE_KEY,
      JSON.stringify(actions.slice(-GAME_ACTION_HISTORY_LIMIT)),
    );
  } catch { /* private mode */ }
}

function createInitialState(): PersonaStoreState {
  const local = readLocalPersona();
  return {
    viewerId: local.viewerId,
    persona: local.persona,
    persisted: local.persisted,
    actions: readLocalActions(),
    status: 'idle',
    version: 0,
  };
}

let state: PersonaStoreState = createInitialState();
let inflightLoad: Promise<void> | null = null;
let loadGeneration = 0;
let writeQueue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function publish(patch: Partial<PersonaStoreState>) {
  state = { ...state, ...patch, version: state.version + 1 };
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task);
  writeQueue = next.catch(() => {});
  return next;
}

/** Reactive hook exposing the current Game Creator Persona, behavior history, and derived sets. */
export function useGamePersona() {
  const version = useSyncExternalStore(subscribe, () => state.version, () => state.version);
  const notInterestedIds = new Set<string>();
  for (const event of state.actions) {
    if (event.action === 'not_interested') notInterestedIds.add(event.itemId);
  }
  return {
    viewerId: state.viewerId,
    persona: state.persona,
    persisted: state.persisted,
    configured: isGamePersonaConfigured(state.persona),
    actions: state.actions,
    notInterestedIds,
    status: state.status,
    version,
  };
}

/** Load persona and recent behavioral sequence from the local Studio server. */
export async function loadGamePersonaFromServer(options?: { force?: boolean }): Promise<void> {
  if (inflightLoad) {
    if (!options?.force) return inflightLoad;
    await inflightLoad.catch(() => {});
  } else if (!options?.force && state.status === 'ready') {
    return;
  }

  const generation = ++loadGeneration;
  publish({ status: 'loading' });

  const task = (async () => {
    try {
      const response = await fetch(GAME_PERSONA_ENDPOINT, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (generation !== loadGeneration) return;

      const serverViewerId = typeof payload?.viewerId === 'string' && payload.viewerId.trim()
        ? payload.viewerId.trim()
        : state.viewerId;
      const serverPersona = normalizeGamePersona(payload?.persona);
      const serverPersisted = Boolean(payload?.persisted);
      const serverActions: GameActionEvent[] = Array.isArray(payload?.actions)
        ? payload.actions.map(normalizeGameActionEvent).filter((entry: GameActionEvent | null): entry is GameActionEvent => Boolean(entry))
        : [];

      // Only merge local-only edits when they strictly belong to the same viewer scope.
      // For authenticated accounts, require an exact viewerId match so legacy/anonymous
      // localStorage entries never leak onboardingCompletedAt onto a newly signed-in account.
      const local = readLocalPersona();
      const isSignedInViewer = Boolean(serverViewerId && serverViewerId !== 'local');
      const sameViewerScope = isSignedInViewer
        ? local.viewerId === serverViewerId
        : (!local.viewerId || local.viewerId === 'local');
      const useLocal = !serverPersisted
        && sameViewerScope
        && local.persisted
        && isGamePersonaConfigured(local.persona);
      const finalPersona = useLocal ? local.persona : (serverPersona ?? state.persona);

      const viewerChanged = Boolean(serverViewerId && state.viewerId && serverViewerId !== state.viewerId);
      const mergedMap = new Map<string, GameActionEvent>();
      for (const item of [...(viewerChanged ? [] : state.actions), ...serverActions]) mergedMap.set(item.id, item);
      const mergedActions = [...mergedMap.values()]
        .sort((a, b) => a.ts.localeCompare(b.ts))
        .slice(-GAME_ACTION_HISTORY_LIMIT);

      writeLocalPersona(finalPersona, serverViewerId);
      writeLocalActions(mergedActions);
      publish({
        viewerId: serverViewerId,
        persona: finalPersona,
        persisted: serverPersisted || useLocal,
        actions: mergedActions,
        status: 'ready',
      });

      if (useLocal) {
        void fetch(GAME_PERSONA_ENDPOINT, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(finalPersona),
        }).catch(() => {});
      }
    } catch {
      if (generation === loadGeneration) {
        publish({ status: 'unavailable' });
      }
    } finally {
      if (generation === loadGeneration) inflightLoad = null;
    }
  })();

  inflightLoad = task;
  return task;
}

/** Check whether a creator username is valid and available on the server. */
export async function checkCreatorUsername(
  rawUsername: string,
): Promise<{ available: boolean; normalized: string | null; reason?: 'invalid' | 'taken' }> {
  const normalized = normalizeCreatorUsername(rawUsername);
  if (!normalized) {
    return { available: false, normalized: null, reason: 'invalid' };
  }
  try {
    const response = await fetch(
      `${GAME_PERSONA_USERNAME_CHECK_ENDPOINT}?username=${encodeURIComponent(normalized)}`,
      { headers: { Accept: 'application/json' } },
    );
    if (!response.ok) return { available: true, normalized };
    const payload = await response.json();
    return {
      available: Boolean(payload?.available),
      normalized: normalizeCreatorUsername(payload?.normalized) ?? normalized,
      ...(payload?.reason === 'invalid' || payload?.reason === 'taken' ? { reason: payload.reason } : {}),
    };
  } catch {
    return { available: true, normalized };
  }
}

/** Validate and save persona edits with explicit server uniqueness/format error surfacing. */
export async function saveGamePersonaChecked(
  patch: Partial<GameCreatorPersona>,
): Promise<{ ok: true; persona: GameCreatorPersona } | { ok: false; code?: string; error: string }> {
  const nextUsername = patch.username !== undefined
    ? patch.username
    : state.persona.username;
  const candidate: GameCreatorPersona = {
    ...state.persona,
    ...patch,
    username: normalizeCreatorUsername(nextUsername) ?? slugifyCreatorUsername(patch.displayName ?? state.persona.displayName),
    updatedAt: new Date().toISOString(),
  };
  if (patch.username !== undefined && !normalizeCreatorUsername(patch.username)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      error: 'Username must be 3–30 characters using lowercase letters, numbers, hyphens, or underscores.',
    };
  }

  return enqueue(async () => {
    try {
      const response = await fetch(GAME_PERSONA_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(candidate),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        return {
          ok: false as const,
          code: typeof payload?.code === 'string' ? payload.code : undefined,
          error: typeof payload?.error === 'string' ? payload.error : `Could not save username (HTTP ${response.status})`,
        };
      }
      const payload = await response.json();
      const serverViewerId = typeof payload?.viewerId === 'string' && payload.viewerId.trim()
        ? payload.viewerId.trim()
        : state.viewerId;
      const serverPersona = normalizeGamePersona(payload?.persona) ?? candidate;
      writeLocalPersona(serverPersona, serverViewerId);
      publish({ viewerId: serverViewerId, persona: serverPersona, persisted: true, status: 'ready' });
      return { ok: true as const, persona: serverPersona };
    } catch {
      writeLocalPersona(candidate);
      publish({ persona: candidate, persisted: true });
      return { ok: true as const, persona: candidate };
    }
  });
}

/** Optimistically save persona edits locally and persist them to the server. */
export async function saveGamePersona(patch: Partial<GameCreatorPersona>): Promise<GameCreatorPersona> {
  const nextDisplayName = patch.displayName ?? state.persona.displayName;
  const nextUsername = patch.username !== undefined
    ? (normalizeCreatorUsername(patch.username) ?? state.persona.username)
    : (state.persona.username || slugifyCreatorUsername(nextDisplayName));
  const next: GameCreatorPersona = {
    ...state.persona,
    ...patch,
    username: nextUsername,
    updatedAt: new Date().toISOString(),
  };
  writeLocalPersona(next);
  publish({ persona: next, persisted: true });

  await enqueue(async () => {
    try {
      const response = await fetch(GAME_PERSONA_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(next),
      });
      if (!response.ok) return;
      const payload = await response.json();
      const serverViewerId = typeof payload?.viewerId === 'string' && payload.viewerId.trim()
        ? payload.viewerId.trim()
        : state.viewerId;
      const serverPersona = normalizeGamePersona(payload?.persona);
      if (serverPersona) {
        writeLocalPersona(serverPersona, serverViewerId);
        publish({ viewerId: serverViewerId, persona: serverPersona, persisted: true, status: 'ready' });
      }
    } catch { /* local cache keeps working offline or in tests */ }
  });
  return state.persona;
}

/** Complete onboarding and idempotently claim the $0.10 test credit reward when eligible. */
export async function completeGamePersonaOnboarding(
  patch: Partial<GameCreatorPersona>,
  options?: { claimCreditReward?: boolean },
): Promise<{ persona: GameCreatorPersona; rewardGrantedNow: boolean; creditRewardUsd: number }> {
  const claimCreditReward = options?.claimCreditReward ?? true;
  const nowIso = new Date().toISOString();
  const alreadyClaimed = Boolean(state.persona.creditRewardClaimedAt);
  const nextDisplayName = patch.displayName ?? state.persona.displayName;
  const nextUsername = patch.username !== undefined
    ? (normalizeCreatorUsername(patch.username) ?? state.persona.username)
    : (state.persona.username || slugifyCreatorUsername(nextDisplayName));
  const nextCreditClaimedAt = claimCreditReward
    ? (state.persona.creditRewardClaimedAt ?? nowIso)
    : (state.persona.creditRewardClaimedAt ?? null);
  const nextCreditRewardUsd = nextCreditClaimedAt ? GAME_CREDIT_REWARD_USD : 0;
  const next: GameCreatorPersona = {
    ...state.persona,
    ...patch,
    username: nextUsername,
    onboardingCompletedAt: state.persona.onboardingCompletedAt ?? nowIso,
    onboardingDismissedAt: null,
    creditRewardClaimedAt: nextCreditClaimedAt,
    creditRewardUsd: nextCreditRewardUsd,
    updatedAt: nowIso,
  };
  writeLocalPersona(next);
  publish({ persona: next, persisted: true });

  let rewardGrantedNow = claimCreditReward && !alreadyClaimed;
  let grantedAmountUsd = claimCreditReward ? GAME_CREDIT_REWARD_USD : nextCreditRewardUsd;
  await enqueue(async () => {
    try {
      const response = await fetch(GAME_PERSONA_COMPLETE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ persona: next, claimCreditReward }),
      });
      if (!response.ok) return;
      const payload = await response.json();
      const serverViewerId = typeof payload?.viewerId === 'string' && payload.viewerId.trim()
        ? payload.viewerId.trim()
        : state.viewerId;
      const serverPersona = normalizeGamePersona(payload?.persona);
      if (typeof payload?.rewardGrantedNow === 'boolean') {
        rewardGrantedNow = payload.rewardGrantedNow;
      }
      if (typeof payload?.creditRewardUsd === 'number' && Number.isFinite(payload.creditRewardUsd)) {
        grantedAmountUsd = payload.creditRewardUsd;
      }
      if (serverPersona) {
        writeLocalPersona(serverPersona, serverViewerId);
        publish({ viewerId: serverViewerId, persona: serverPersona, persisted: true, status: 'ready' });
      }
    } catch { /* offline / test fallback */ }
  });

  return {
    persona: state.persona,
    rewardGrantedNow,
    creditRewardUsd: grantedAmountUsd,
  };
}

/** Mark onboarding dismissed without claiming the reward so auto-prompt won't repeat again. */
export function dismissGamePersonaOnboarding(account?: Pick<AccountSummary, 'state' | 'user'> | null): void {
  const scopeKey = personaAccountScopeKey(state.viewerId, account) ?? (state.viewerId && state.viewerId !== 'local' ? state.viewerId : null);
  markPersonaAutoPrompted(scopeKey);
  if (state.persona.onboardingCompletedAt || state.persona.onboardingDismissedAt) return;
  void saveGamePersona({ onboardingDismissedAt: new Date().toISOString() });
}

function newActionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `act-${crypto.randomUUID()}`;
  }
  return `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Record an implicit or explicit user interaction signal to personalize "For you". */
export function recordGameForYouAction(
  input: Omit<GameActionEvent, 'id' | 'ts'>,
): GameActionEvent | null {
  const event = normalizeGameActionEvent({
    ...input,
    id: newActionId(),
    ts: new Date().toISOString(),
  });
  if (!event) return null;

  const nextActions = [...state.actions, event].slice(-GAME_ACTION_HISTORY_LIMIT);
  writeLocalActions(nextActions);
  publish({ actions: nextActions });

  void enqueue(async () => {
    try {
      await fetch(GAME_FOR_YOU_EVENTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ events: [event] }),
      });
    } catch { /* offline / test fallback */ }
  });

  return event;
}

/** Restore an item after the user clicks Undo on a "Not interested" Toast. */
export function undoNotInterestedAction(itemId: string): void {
  const nextActions = state.actions.filter(
    event => !(event.itemId === itemId && event.action === 'not_interested'),
  );
  if (nextActions.length === state.actions.length) return;
  writeLocalActions(nextActions);
  publish({ actions: nextActions });
}

/** Reset the viewer's saved game persona and behavioral history locally and on the server. */
export async function resetGamePersona(): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(GAME_PERSONA_STORAGE_KEY);
    globalThis.localStorage?.removeItem(GAME_ACTIONS_STORAGE_KEY);
  } catch { /* private mode */ }
  publish({
    persona: defaultGamePersona(),
    persisted: false,
    actions: [],
    status: 'ready',
  });

  await enqueue(async () => {
    try {
      const response = await fetch(GAME_PERSONA_ENDPOINT, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return;
      const payload = await response.json();
      const serverViewerId = typeof payload?.viewerId === 'string' && payload.viewerId.trim()
        ? payload.viewerId.trim()
        : state.viewerId;
      const nextPersona = normalizeGamePersona(payload?.persona) ?? defaultGamePersona();
      publish({
        viewerId: serverViewerId,
        persona: nextPersona,
        persisted: Boolean(payload?.persisted),
        actions: [],
        status: 'ready',
      });
    } catch { /* local cache keeps working offline or in tests */ }
  });
}

/** Reset module-level store between unit tests. */
export function resetGamePersonaForTests(): void {
  loadGeneration += 1;
  inflightLoad = null;
  writeQueue = Promise.resolve();
  state = createInitialState();
  listeners.forEach(listener => listener());
}
