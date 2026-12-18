import { useEffect } from 'react';
import { guardLaneDraft, trackPendingDraft } from '../utils/motionLane';

export function useGameDraftGuard(hasUnsavedInput: boolean): void {
  useEffect(() => {
    if (!hasUnsavedInput) return undefined;
    // The website exit link reads the pending draft; the unload prompt itself stays lane-only.
    const untrack = trackPendingDraft();
    const release = guardLaneDraft();
    return () => {
      untrack();
      release?.();
    };
  }, [hasUnsavedInput]);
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
