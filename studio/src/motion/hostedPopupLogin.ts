import { claimHostedPopup, hostedPopupApi } from '../utils/hostedPopup';
import { hostedPopupClient, socialProviders, type Provider } from '../api/hostedPopup';
import { buildLoginUrl } from './accountLogin';
import { cancelAuthPendingIntent } from './authRecoveryStore';
import { markOdSilentSignInResolved, odSilentSignInFrame, silentSignInFrameUrl } from './odSilentSignIn';
import { createAuthPopupAttemptId, openAuthPopup } from './popupAuth';
import { getV2ActivePageContext } from './trackingV2';
import { dispatchPrivateAccountChanged, subscribePrivateAccountChanged } from './swrCache';

interface Options {
  returnTo: string;
  hookId: string;
  entryId?: string;
  studioId?: string;
  workType?: string;
  onExchanging?: () => void;
  disconnect: () => void;
  beforeRedirect: () => void;
  complete: () => void;
  cancel: () => void;
}

/** Own a single guest dialog, including any later silent exchange or redirect. */
export function beginStudioLogin(options: Options) {
  const api = hostedPopupApi;
  const attribution = {
    hookId: options.hookId, entryId: options.entryId ?? crypto.randomUUID(),
    studioId: options.studioId ?? getV2ActivePageContext()?.studio, workType: options.workType,
  };
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  const cancel = () => {
    if (signal.aborted) return;
    abort();
    options.cancel();
  };
  let current = () => !signal.aborted;
  const fallback = () => {
    if (!current()) return;
    abort();
    cancelAuthPendingIntent();
    options.beforeRedirect();
    window.location.assign(buildLoginUrl(options.returnTo, attribution));
  };
  try {
    if (!api) throw new Error('Login unavailable');
    current = claimHostedPopup(cancel, signal);
  } catch {
    queueMicrotask(fallback);
  }
  markOdSilentSignInResolved();
  cancelAuthPendingIntent();
  const unsubscribe = subscribePrivateAccountChanged(cancel);
  const deadline = window.setTimeout(cancel, 10 * 60_000);
  signal.addEventListener('abort', () => {
    unsubscribe();
    window.clearTimeout(deadline);
  }, { once: true });

  const client = hostedPopupClient(signal);
  async function providers() {
    const data = await client.providers();
    const providers = socialProviders.filter(p => Array.isArray(data.providers) && data.providers.includes(p));
    if (!providers.length) throw new Error('No providers');
    return { providers, turnstile: { enabled: false } };
  }

  let activePopup: AbortController | undefined;
  let waitingForProvider = false;
  function retirePopup() {
    waitingForProvider = false;
    activePopup?.abort();
    activePopup = undefined;
  }
  let exchanging = false;
  async function exchangeSession(expectedEmail?: string, popupId?: string) {
    if (!current() || exchanging) return;
    exchanging = true;
    options.onExchanging?.();
    retirePopup();
    const timer = window.setTimeout(fallback, 45_000);
    try {
      const expected = await client.account(expectedEmail);
      if (!current()) return;
      if (!await odSilentSignInFrame.run(silentSignInFrameUrl(popupId), 12_000, signal, popupId)) return fallback();
      if (!current()) return;
      const actual = await client.account(expectedEmail);
      if (actual.appUserId !== expected.appUserId || actual.sessionId !== expected.sessionId) return fallback();
      const { syncHostedAccountAfterSignIn } = await import('./AccountSettings');
      if (!current()) return;
      const confirmed = await syncHostedAccountAfterSignIn(account => current() && account.appUserId === actual.appUserId);
      if (!confirmed) return fallback();
      if (!current()) return;
      abort();
      cancelAuthPendingIntent();
      dispatchPrivateAccountChanged(false);
      options.complete();
    } catch {
      fallback();
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function popup(provider: Provider) {
    if (!current() || exchanging || waitingForProvider) return;
    retirePopup();
    waitingForProvider = true;
    activePopup = new AbortController();
    const popupSignal = AbortSignal.any([signal, activePopup.signal]);
    const providerClient = hostedPopupClient(popupSignal);
    const id = 'studio_' + createAuthPopupAttemptId();
    const owns = () => current() && !popupSignal.aborted;
    const callback = new URL(buildLoginUrl(options.returnTo, {
      ...attribution, popup: true, popupAttemptId: id,
    }), location.origin);
    callback.searchParams.set('prompt', 'none');
    const ready = async () => owns() && await providerClient.ready(id) && owns();
    let disconnected = false;
    const unlock = () => {
      if (!owns()) return;
      waitingForProvider = false;
      options.disconnect();
    };
    try {
      const outcome = await openAuthPopup(callback.href, {
        attemptId: id, signal: popupSignal, requireWindowSource: true, timeoutMs: 8 * 60_000,
        prepareUrl: () => providerClient.authorization(provider, callback, id),
        verifySessionOnClose: ready, focusVerifyCooldownMs: 0,
        onPopupDisconnected: () => { disconnected = true; unlock(); },
      });
      if (!owns()) return;
      if (outcome.kind === 'cancelled' || outcome.kind === 'closed' || (outcome.kind === 'timeout' && disconnected)) {
        unlock();
        return;
      }
      if (outcome.kind !== 'success') return fallback();
      const confirmed = outcome.verifiedViaSession || await ready();
      if (!owns()) return;
      if (!confirmed) return fallback();
      await exchangeSession(undefined, id);
    } catch {
      if (owns()) fallback();
    }
  }

  return { signal, current, abort, fallback, providers, popup, retirePopup, exchange: (expectedEmail: string) => exchangeSession(expectedEmail) };
}
