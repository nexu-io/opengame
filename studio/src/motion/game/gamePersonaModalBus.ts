import { useSyncExternalStore } from 'react';
import type { GameCard } from '../../../../shared/game-contract';
import type { ModeComposerOptions } from '../../super-agent/ModeComposerControls';

export type GamePersonaModalRequestedMode = 'auto' | 'onboarding' | 'edit';
export type GamePersonaModalSource = 'manual' | 'auto';

export type GamePersonaModalState = {
  open: boolean;
  mode: GamePersonaModalRequestedMode;
  source: GamePersonaModalSource;
};

export type GamePersonaActiveHandlers = {
  onRemixGame: (game: GameCard) => void;
  onFillPrompt: (prompt: string, optionsPatch?: Partial<ModeComposerOptions>) => void;
  onPlayGame: (game: GameCard) => void;
  onExploreForYou: () => void;
  onUpgradeMax: () => void;
};

let modalState: GamePersonaModalState = { open: false, mode: 'auto', source: 'manual' };
let activeHandlers: GamePersonaActiveHandlers | null = null;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Reactive hook subscribed by WorkspaceFrame to render the global full-screen Game Persona modal. */
export function useGamePersonaModalState(): GamePersonaModalState {
  return useSyncExternalStore(subscribe, () => modalState, () => modalState);
}

/** Open the global full-screen Game Persona modal from any route or menu. */
export function openGamePersonaModal(
  mode: GamePersonaModalRequestedMode = 'auto',
  options?: { source?: GamePersonaModalSource },
): void {
  modalState = { open: true, mode, source: options?.source ?? 'manual' };
  notify();
}

/** Close the global full-screen Game Persona modal cleanly. */
export function closeGamePersonaModal(): void {
  if (!modalState.open) return;
  modalState = { ...modalState, open: false };
  notify();
}

/** Reset modal bus state between unit tests. */
export function resetGamePersonaModalForTests(): void {
  modalState = { open: false, mode: 'auto', source: 'manual' };
  activeHandlers = null;
  notify();
}

/** Register active Game Studio handlers so launchpad actions apply in-place when already on Game Studio. */
export function registerGamePersonaActions(handlers: GamePersonaActiveHandlers | null): () => void {
  activeHandlers = handlers;
  return () => {
    if (activeHandlers === handlers) activeHandlers = null;
  };
}

/** Read currently registered active Game Studio handlers (if mounted). */
export function getActiveGamePersonaActions(): GamePersonaActiveHandlers | null {
  return activeHandlers;
}
