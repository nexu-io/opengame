import { useEffect, useState } from 'react';
import { useAccountSummary } from '../AccountSettings';
import { isMagi2ModalOpen, MAGI2_MODAL_OPEN_EVENT } from '../magi2LaunchModalConfig';
import { openGamePersonaModal, useGamePersonaModalState } from './gamePersonaModalBus';
import {
  hasPersonaAutoPrompted,
  loadGamePersonaFromServer,
  markPersonaAutoPrompted,
  personaAccountScopeKey,
  shouldAutoPromptGamePersona,
  useGamePersona,
} from './gamePersonaStore';

const INITIAL_SETTLE_MS = 220;
const MODAL_CLEAR_RETRY_MS = 240;

function hasBlockingDialogOpen(): boolean {
  if (isMagi2ModalOpen()) return true;
  if (typeof document === 'undefined') return false;
  const dialogs = document.querySelectorAll('dialog[open], [role="dialog"]');
  for (const node of dialogs) {
    if (node.classList.contains('om-game-modal')) continue;
    if (node.getAttribute('aria-hidden') === 'true') continue;
    if (node.getAttribute('role') === 'region' || node.hasAttribute('data-workspace-gallery')) continue;
    if (node.getAttribute('aria-modal') === 'false') continue;
    if (node.hasAttribute('hidden') || node.closest('[hidden], [inert]')) continue;
    return true;
  }
  return false;
}

/**
 * Global post-login coordinator for Game Persona onboarding.
 *
 * When a signed-in user has never configured their Game Persona and has not been
 * auto-prompted yet for this account, this state machine:
 * 1. Syncs the account's live plan status and server-persisted persona.
 * 2. Waits politely if another modal (such as a launch campaign dialog) is open,
 *    then triggers onboarding right after the blocking dialog closes.
 * 3. Records the once-only prompt per account so dismissing it never nags again.
 */
export function GamePersonaAutoPrompt({
  suppressed = false,
  hasActiveGame = false,
}: {
  suppressed?: boolean;
  hasActiveGame?: boolean;
}) {
  const { account, refresh } = useAccountSummary({ eager: !suppressed });
  const personaState = useGamePersona();
  const modalState = useGamePersonaModalState();
  const [billingSettledIdentity, setBillingSettledIdentity] = useState<string | null>(null);
  const [personaSyncedIdentity, setPersonaSyncedIdentity] = useState<string | null>(null);

  const signedInIdentity = !suppressed && account?.state === 'signed-in'
    ? (account.user?.email?.trim().toLowerCase()
      || account.user?.name?.trim().toLowerCase()
      || 'signed-in')
    : null;

  const hasPlanInfo = Boolean(account?.plan || account?.billingUnavailable);

  // Sync server-persisted persona whenever the signed-in account changes.
  // Kept isolated from billing/plan updates and without sticky refs so React StrictMode
  // remounts and concurrent plan refreshes never cancel personaSyncedIdentity.
  useEffect(() => {
    if (!signedInIdentity) {
      setPersonaSyncedIdentity(null);
      return;
    }
    let active = true;
    void loadGamePersonaFromServer({ force: true }).finally(() => {
      if (active) setPersonaSyncedIdentity(signedInIdentity);
    });
    return () => {
      active = false;
    };
  }, [signedInIdentity]);

  // Refresh live billing/plan status once per signed-in identity before auto-prompting
  // so Free / Paid / Max copy and starter credit eligibility are accurate.
  useEffect(() => {
    if (!signedInIdentity) {
      setBillingSettledIdentity(null);
      return;
    }
    if (hasPlanInfo) {
      setBillingSettledIdentity(signedInIdentity);
      return;
    }
    let active = true;
    void refresh(true).finally(() => {
      if (active) setBillingSettledIdentity(signedInIdentity);
    });
    return () => {
      active = false;
    };
  }, [signedInIdentity, hasPlanInfo, refresh]);

  const planReady = Boolean(
    signedInIdentity
    && personaSyncedIdentity === signedInIdentity
    && (hasPlanInfo || billingSettledIdentity === signedInIdentity),
  );

  const accountScopeKey = personaAccountScopeKey(personaState.viewerId, account);

  const eligible = planReady && shouldAutoPromptGamePersona({
    account,
    persona: personaState.persona,
    status: personaState.status,
    viewerId: personaState.viewerId,
    hasActiveGame,
    suppressed,
    modalOpen: modalState.open,
  });

  useEffect(() => {
    if (!eligible || !accountScopeKey) return;
    if (hasPersonaAutoPrompted(accountScopeKey)) return;

    let cancelled = false;
    let timer: number | null = null;
    let bodyObserver: MutationObserver | null = null;
    let rootObserver: MutationObserver | null = null;

    const cleanupObservers = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener(MAGI2_MODAL_OPEN_EVENT, scheduleRetry);
      bodyObserver?.disconnect();
      bodyObserver = null;
      rootObserver?.disconnect();
      rootObserver = null;
    };

    const tryOpen = () => {
      if (cancelled) return;
      if (hasPersonaAutoPrompted(accountScopeKey)) {
        cleanupObservers();
        return;
      }
      if (hasBlockingDialogOpen()) return;
      cleanupObservers();
      markPersonaAutoPrompted(accountScopeKey);
      openGamePersonaModal('onboarding', { source: 'auto' });
    };

    function scheduleRetry() {
      if (cancelled) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        tryOpen();
      }, MODAL_CLEAR_RETRY_MS);
    }

    timer = window.setTimeout(() => {
      timer = null;
      if (cancelled) return;
      if (!hasBlockingDialogOpen()) {
        tryOpen();
        return;
      }
      // Another modal (e.g. Black Friday or upgrade gate) is currently visible;
      // wait until it leaves the DOM and then surface persona onboarding once.
      window.addEventListener(MAGI2_MODAL_OPEN_EVENT, scheduleRetry);
      if (typeof MutationObserver === 'function') {
        if (document.body) {
          bodyObserver = new MutationObserver(() => {
            if (!hasBlockingDialogOpen()) scheduleRetry();
          });
          bodyObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['open', 'aria-modal', 'aria-hidden', 'role', 'hidden', 'inert'],
          });
        }
        if (document.documentElement) {
          rootObserver = new MutationObserver(() => {
            if (!hasBlockingDialogOpen()) scheduleRetry();
          });
          rootObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-magi2-modal-open'],
          });
        }
      }
    }, INITIAL_SETTLE_MS);

    return () => {
      cancelled = true;
      cleanupObservers();
    };
  }, [eligible, accountScopeKey]);

  return null;
}

export default GamePersonaAutoPrompt;
