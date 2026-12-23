import { useEffect, useSyncExternalStore } from 'react';
import { subscribeWorkspaceBlock, workspaceBlocked } from '../motion/workspaceTransition';
import { pinWorkspace } from '../motion/workspaceEditGuard';
import { guardLaneDraft } from '../utils/motionLane';

export const modelCatalogAvailable = true;

export function useGameDraftGuard(hasUnsavedInput: boolean, activeTask = false): boolean {
  useEffect(() => hasUnsavedInput || activeTask ? pinWorkspace() : undefined, [hasUnsavedInput, activeTask]);
  useEffect(() => hasUnsavedInput ? guardLaneDraft() : undefined, [hasUnsavedInput]);
  return useSyncExternalStore(subscribeWorkspaceBlock, workspaceBlocked, () => false);
}

// Standalone Studio owns its session and billing UI. The mounted Game product
// replaces these hooks with live snapshots from the shell.
export function useGameSessionRetry(): { pending: boolean; retry: () => void } | null {
  return null;
}

export function useGameDraftReady(): boolean {
  return false;
}

export function useGameBillingAvailable(): boolean {
  return true;
}
