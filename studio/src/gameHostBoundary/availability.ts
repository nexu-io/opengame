export const modelCatalogAvailable = true;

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
