import { useCallback, useEffect, useRef } from 'react';
import type { GameCard } from '../../../../shared/game-contract';
import { warmExternalGameOrigins } from './externalPlayableGames';
import { prefetchPublicTrialFrame, publicTrialFrameOptions } from './gameCatalog';

/** Wait for deliberate hover or keyboard focus before signing a public preview URL. */
export function useTrialPlayIntent(preloadViewer?: () => void) {
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel]);
  const warm = (game: GameCard) => {
    cancel();
    preloadViewer?.();
    if (game.external?.embeddable) {
      warmExternalGameOrigins(game.external.url, { includeGameSubdomain: true });
    } else if (publicTrialFrameOptions(game)) {
      timer.current = window.setTimeout(() => prefetchPublicTrialFrame(game), 100);
    }
  };
  return { warm, cancel };
}
