import { useCallback, useEffect, useState } from 'react';
import { buildSuperAgentHandoff, type SuperAgentHandoffPayload } from '../../../../shared/capability-hub';
import type { GameCard } from '../../../../shared/game-contract';
import type { GameCreatorPersona } from '../../../../shared/game-persona-contract';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type { ModeComposerOptions } from '../../super-agent/ModeComposerControls';
import { useI18n } from '../../i18n/I18n';
import { openExternalUrl } from '../../utils/platformHost';
import { useAccountSummary } from '../AccountSettings';
import { campaignPricingUrl } from '../campaignAttribution';
import { newTrackingId } from '../reporting';
import { getMotionSignedIn } from '../trackingContext';
import { openPlansDialogWith } from '../upgradeRouting';
import { bundledGames, coverUrl, gameApi, genreCovers } from './gameCatalog';
import {
  getActiveGamePersonaActions,
  type GamePersonaModalRequestedMode,
} from './gamePersonaModalBus';
import { GamePersonaOnboardingDialog } from './GamePersonaOnboardingDialog';
import { loadGamePersonaFromServer, useGamePersona } from './gamePersonaStore';
import { localizedGameTitle } from './gameSuperAgent';

const EMPTY_GAMES: GameCard[] = [];

type SharedModalProps = {
  mode: 'onboarding' | 'edit';
  persona: GameCreatorPersona;
  account?: AccountSummary | null;
  games: GameCard[];
  onClose: () => void;
  onDismissOnboarding?: () => void;
  onNavigateGameForYou: () => void;
  onPlayGame: (gameId: string) => void;
  onFillPrompt: (payload: SuperAgentHandoffPayload) => void;
};

function PersonaDialogAdapter({
  mode,
  persona,
  account,
  games,
  onClose,
  onDismissOnboarding,
  onNavigateGameForYou,
  onPlayGame,
  onFillPrompt,
}: SharedModalProps) {
  const { locale } = useI18n();

  const defaultUpgradeMax = useCallback(() => {
    const entryId = newTrackingId();
    const pricingHref = campaignPricingUrl(locale, 'opengame_agent_upgrade', entryId, {
      studioId: 'game',
      modality: 'all',
    });
    if (getMotionSignedIn() !== true) {
      void openExternalUrl(pricingHref);
      return;
    }
    void openPlansDialogWith({
      hookId: 'studio_free_gate',
      entryId,
      studioId: 'game',
      modality: 'all',
    }).catch(() => openExternalUrl(pricingHref));
  }, [locale]);

  const getGameTitle = useCallback(
    (game: GameCard) => localizedGameTitle(game, locale),
    [locale],
  );

  const handleRemixGame = useCallback(
    (game: GameCard) => {
      const activeActions = getActiveGamePersonaActions();
      if (activeActions) {
        activeActions.onRemixGame(game);
        return;
      }
      const title = localizedGameTitle(game, locale);
      onFillPrompt(
        buildSuperAgentHandoff(
          {
            kind: 'game-project',
            id: game.id,
            title,
            subtitle: game.description,
            genre: game.genre,
            playUrl: game.playUrl,
            coverUrl: coverUrl(game) ?? genreCovers[game.genre] ?? undefined,
          },
          { locale },
        ),
      );
    },
    [locale, onFillPrompt],
  );

  const handleFillPrompt = useCallback(
    (prompt: string, optionsPatch?: Partial<ModeComposerOptions>) => {
      const activeActions = getActiveGamePersonaActions();
      if (activeActions) {
        activeActions.onFillPrompt(prompt, optionsPatch);
        return;
      }
      onFillPrompt({ prompt, mode: 'game' });
    },
    [onFillPrompt],
  );

  const handlePlayGame = useCallback(
    (game: GameCard) => {
      const activeActions = getActiveGamePersonaActions();
      if (activeActions) {
        activeActions.onPlayGame(game);
        return;
      }
      onPlayGame(game.id);
    },
    [onPlayGame],
  );

  const handleExploreForYou = useCallback(() => {
    const activeActions = getActiveGamePersonaActions();
    if (activeActions) {
      activeActions.onExploreForYou();
      return;
    }
    onNavigateGameForYou();
  }, [onNavigateGameForYou]);

  const handleUpgradeMax = useCallback(() => {
    const activeActions = getActiveGamePersonaActions();
    if (activeActions) {
      activeActions.onUpgradeMax();
      return;
    }
    defaultUpgradeMax();
  }, [defaultUpgradeMax]);

  return (
    <GamePersonaOnboardingDialog
      open
      mode={mode}
      persona={persona}
      account={account}
      games={games}
      getGameTitle={getGameTitle}
      onClose={onClose}
      onDismissOnboarding={onDismissOnboarding}
      onRemixGame={handleRemixGame}
      onFillPrompt={handleFillPrompt}
      onPlayGame={handlePlayGame}
      onExploreForYou={handleExploreForYou}
      onUpgradeMax={handleUpgradeMax}
    />
  );
}

/** Isolate account + catalog fetches strictly to onboarding launchpad mode so Edit mode opens instantaneously. */
function OnboardingPersonaModalBridge({
  persona,
  onClose,
  onDismissOnboarding,
  onNavigateGameForYou,
  onPlayGame,
  onFillPrompt,
}: Omit<SharedModalProps, 'mode' | 'account' | 'games'>) {
  const accountState = useAccountSummary();
  const [games, setGames] = useState<GameCard[]>(bundledGames);

  useEffect(() => {
    if (accountState.account?.state === 'signed-in' && !accountState.account.plan && !accountState.account.billingUnavailable) {
      void accountState.refresh(true);
    }
  }, [accountState.account?.state, accountState.account?.plan, accountState.account?.billingUnavailable, accountState.refresh]);

  useEffect(() => {
    let active = true;
    void gameApi
      .catalog()
      .then(result => {
        if (active && Array.isArray(result.games)) {
          setGames(result.games);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <PersonaDialogAdapter
      mode="onboarding"
      persona={persona}
      account={accountState.account}
      games={games}
      onClose={onClose}
      onDismissOnboarding={onDismissOnboarding}
      onNavigateGameForYou={onNavigateGameForYou}
      onPlayGame={onPlayGame}
      onFillPrompt={onFillPrompt}
    />
  );
}

export function GlobalGamePersonaModal({
  mode,
  onClose,
  onDismissOnboarding,
  onNavigateGameForYou,
  onPlayGame,
  onFillPrompt,
}: {
  mode: GamePersonaModalRequestedMode;
  onClose: () => void;
  onDismissOnboarding?: () => void;
  onNavigateGameForYou: () => void;
  onPlayGame: (gameId: string) => void;
  onFillPrompt: (payload: SuperAgentHandoffPayload) => void;
}) {
  const personaState = useGamePersona();

  useEffect(() => {
    if (personaState.status === 'idle') {
      void loadGamePersonaFromServer();
    }
  }, [personaState.status]);

  const resolvedMode: 'onboarding' | 'edit' =
    mode === 'auto'
      ? personaState.configured
        ? 'edit'
        : 'onboarding'
      : mode;

  if (resolvedMode === 'edit') {
    return (
      <PersonaDialogAdapter
        mode="edit"
        persona={personaState.persona}
        games={EMPTY_GAMES}
        onClose={onClose}
        onNavigateGameForYou={onNavigateGameForYou}
        onPlayGame={onPlayGame}
        onFillPrompt={onFillPrompt}
      />
    );
  }

  return (
    <OnboardingPersonaModalBridge
      persona={personaState.persona}
      onClose={onClose}
      onDismissOnboarding={onDismissOnboarding}
      onNavigateGameForYou={onNavigateGameForYou}
      onPlayGame={onPlayGame}
      onFillPrompt={onFillPrompt}
    />
  );
}

export default GlobalGamePersonaModal;
