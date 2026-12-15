import type { PendingIntent } from '@opendesignai/contracts';
import type { GameInteractionSignInOptions } from '../../../../../studio/src/motion/game/gameAuthPrompt.ts';
import type { gameApi } from '../../../../../studio/src/motion/game/gameCatalogRuntime.ts';
import { getGameHost, isCurrentGameHost } from '../binding.ts';
import { SIGN_IN_TIMEOUT_MS } from './signIn.ts';
import { currentReturnToPath, gameAccount, matchesAuthReturnPath } from './index.ts';

export const isConfirmedCloudGuest = () => gameAccount().read().state === 'signed-out';
export const canPromptGameInteractionSignIn = () => gameAccount().read().state !== 'unavailable';

export function requestInteractionSignIn(options: GameInteractionSignInOptions) {
  if (!canPromptGameInteractionSignIn()) return false;
  const { action, gameId, gameSource, reactionValue, favoriteValue, onAuthSuccess, onAuthCancel } = options;
  const returnTo = currentReturnToPath();
  const intent: PendingIntent = {
    action, returnTo, idempotencyKey: 'game:' + crypto.randomUUID(),
    data: {
      gameId, savedAt: Date.now(),
      ...(gameSource && { gameSource }),
      ...(reactionValue !== undefined && { reactionValue }),
      ...(favoriteValue !== undefined && { favoriteValue }),
    },
  };
  const account = gameAccount();
  const failed = account.failureHandler('sign-in');
  void account.login({
    mode: 'guest', hookId: 'header_signin', returnTo, intent, onAuthSuccess, onAuthCancel,
  }).catch(failed);
  return true;
}

// A full-page redirect has no surviving onAuthSuccess callback. Consume the shell's
// owner-bound intent before replay, just once for this mount.
const restoring = new WeakSet<object>();
export async function resumeGameInteraction(api: Pick<typeof gameApi, 'react' | 'favorite'>) {
  const host = getGameHost();
  const account = gameAccount();
  if (!account.owner() || restoring.has(account)) return false;
  restoring.add(account);
  const lifetime = account.lifetime();
  const active = () => isCurrentGameHost(host) && !lifetime.aborted;
  const result = await host.session.readPendingIntent();
  if (!active() || !result.ok) return false;
  const intent = result.data.intent;
  if (!intent?.idempotencyKey?.startsWith('game:') || !intent.data ||
      (intent.action !== 'game_reaction' && intent.action !== 'game_favorite')) return false;
  const { gameId, gameSource, reactionValue, favoriteValue, savedAt } = intent.data;
  const cleared = await host.session.clearPendingIntent();
  const now = Date.now();
  if (!active() || !cleared.ok || !matchesAuthReturnPath(intent.returnTo) ||
      host.route.current().searchParams.has('auth_cancelled') ||
      typeof savedAt !== 'number' || savedAt > now || now - savedAt > SIGN_IN_TIMEOUT_MS ||
      typeof gameId !== 'string' || !gameId ||
      (gameSource !== undefined && gameSource !== 'template' && gameSource !== 'community' && gameSource !== 'mine')) return false;
  const options = { suppressAuthRecovery: true };
  if (intent.action === 'game_reaction' && (reactionValue === 0 || reactionValue === 1 || reactionValue === -1)) {
    await api.react(gameId, reactionValue, gameSource, options);
  } else if (intent.action === 'game_favorite' && typeof favoriteValue === 'boolean') {
    await api.favorite(gameId, favoriteValue, gameSource, options);
  } else {
    return false;
  }
  if (active()) account.notify();
  return active();
}
