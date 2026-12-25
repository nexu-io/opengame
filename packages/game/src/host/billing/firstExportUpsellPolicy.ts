import { normalizePlanTier } from '../../../../../studio/src/motion/yearEndFlagships.ts';

export type GameExportUpsellTargetTier = 'plus' | 'pro' | 'max';

export const GAME_EXPORT_UPSELL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

interface LifetimeUpsellState {
  dismissed: boolean;
  lastShownAt: number | null;
  activeSlot: { slotId: string; claimedAt: number } | null;
  listeners: Set<() => void>;
}

// Per-account/workspace session state keyed by AbortSignal so dismissal, 7-day cooldown,
// and single-slot mutual exclusion survive panel remounts without retaining a user ID or
// writing browser storage.
const stateByLifetime = new WeakMap<AbortSignal, LifetimeUpsellState>();
let nextSlotSeq = 0;

function getLifetimeState(lifetime: AbortSignal): LifetimeUpsellState {
  let state = stateByLifetime.get(lifetime);
  if (!state) {
    state = { dismissed: false, lastShownAt: null, activeSlot: null, listeners: new Set() };
    stateByLifetime.set(lifetime, state);
  }
  return state;
}

function notifyLifetime(state: LifetimeUpsellState): void {
  for (const listener of state.listeners) listener();
}

export function createGameExportUpsellSlotId(): string {
  return `game-e15-slot-${++nextSlotSeq}`;
}

/**
 * Resolves the E15 tier ladder for mounted Game accounts:
 * Free/Go -> Plus, Plus -> Pro, Pro -> Max; Max/Ultra/Team/Enterprise/unknown/missing -> null (fail-closed).
 */
export function resolveGameExportUpsellTarget(account: {
  state?: string;
  plan?: string | null;
  billingUnavailable?: boolean;
} | null | undefined): GameExportUpsellTargetTier | null {
  if (!account || account.state !== 'signed-in' || account.billingUnavailable) return null;
  const tier = normalizePlanTier(account.plan);
  if (tier === 'free' || tier === 'go') return 'plus';
  if (tier === 'plus') return 'pro';
  if (tier === 'pro') return 'max';
  return null;
}

export function isGameExportUpsellSlotOwner(lifetime: AbortSignal, slotId: string): boolean {
  const state = stateByLifetime.get(lifetime);
  return Boolean(state && !state.dismissed && state.activeSlot?.slotId === slotId);
}

export function claimGameExportUpsellSlot(lifetime: AbortSignal, slotId: string, now = Date.now()): boolean {
  const state = getLifetimeState(lifetime);
  if (state.dismissed) {
    if (state.activeSlot?.slotId === slotId) state.activeSlot = null;
    return false;
  }
  if (state.activeSlot) {
    if (state.activeSlot.slotId === slotId) return true;
    if (now - state.activeSlot.claimedAt < GAME_EXPORT_UPSELL_COOLDOWN_MS) return false;
    state.activeSlot = null;
  }
  if (state.lastShownAt !== null && now - state.lastShownAt < GAME_EXPORT_UPSELL_COOLDOWN_MS) {
    return false;
  }
  state.activeSlot = { slotId, claimedAt: now };
  state.lastShownAt = now;
  notifyLifetime(state);
  return true;
}

export function dismissGameExportUpsell(lifetime: AbortSignal): void {
  const state = getLifetimeState(lifetime);
  state.dismissed = true;
  state.activeSlot = null;
  notifyLifetime(state);
}

export function subscribeGameExportUpsell(lifetime: AbortSignal, listener: () => void): () => void {
  const state = getLifetimeState(lifetime);
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}
