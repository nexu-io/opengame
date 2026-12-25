import { useEffect, useRef, type RefObject } from 'react';
import { useI18n } from '../i18n/I18n';
import { isDesktopApp } from '../utils/platformHost';
import { startAccountLogin } from './accountLogin';
import { clearGuestStudioAutoSubmit, currentReturnToPath } from './authRecoveryStore';
import type { GenerationResume } from './studioGenerationResume';

type GenerationLoginOptions = {
  active: boolean;
  guest: boolean;
  draftKey?: string;
  cloudWeb: boolean;
  mounted: RefObject<boolean>;
  setBusy: (busy: boolean) => void;
  onError: (message: string) => void;
};

export function useGenerationLogin({ active, guest, draftKey, cloudWeb, mounted, setBusy, onError }: GenerationLoginOptions) {
  const { t } = useI18n();
  const signInInFlightRef = useRef(false);
  const signInUnlockTimerRef = useRef<number | null>(null);
  const armedSignInRef = useRef<{ draftKey: string; returnTo: string } | null>(null);
  const guestRef = useRef(guest);
  guestRef.current = guest;
  const clearSignInUnlockTimer = () => {
    if (signInUnlockTimerRef.current !== null) {
      window.clearTimeout(signInUnlockTimerRef.current);
      signInUnlockTimerRef.current = null;
    }
  };
  useEffect(() => () => {
    clearSignInUnlockTimer();
    const armed = armedSignInRef.current;
    if (armed && guestRef.current && currentReturnToPath() !== armed.returnTo) {
      clearGuestStudioAutoSubmit(armed.draftKey);
    }
  }, []);
  useEffect(() => {
    const armed = armedSignInRef.current;
    if (armed && guest && (!active || armed.draftKey !== draftKey)) {
      clearSignInUnlockTimer();
      clearGuestStudioAutoSubmit(armed.draftKey);
      armedSignInRef.current = null;
      signInInFlightRef.current = false;
      setBusy(false);
      return;
    }
    if (!guest || !draftKey || signInInFlightRef.current) return;
    clearGuestStudioAutoSubmit(draftKey);
  }, [active, guest, draftKey, setBusy]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPageHide = () => {
      clearSignInUnlockTimer();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clearSignInUnlockTimer();
      signInInFlightRef.current = false;
      if (mounted.current) setBusy(false);
      if (guestRef.current) {
        const keyToClear = armedSignInRef.current?.draftKey ?? draftKey;
        if (keyToClear) clearGuestStudioAutoSubmit(keyToClear);
        armedSignInRef.current = null;
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [draftKey, mounted, setBusy]);

  async function login(attribution: Parameters<typeof startAccountLogin>[0], armedKey?: string, resume?: GenerationResume) {
    if (resume) {
      const prepare = resume;
      resume = (mode, account) => {
        const ticket = prepare(mode, account);
        if (ticket === false) onError(t('Could not save your draft. Keep this page open and try again.'));
        return ticket;
      };
    }
    let keepLocked = false;
    signInInFlightRef.current = true;
    setBusy(true);
    try {
      await startAccountLogin(attribution, ...(resume ? [resume] as const : []));
      keepLocked = !resume && cloudWeb && !isDesktopApp();
      if (keepLocked && typeof window !== 'undefined') {
        clearSignInUnlockTimer();
        // Unlock the CTA if the user aborts a slow navigation (e.g. Esc) while keeping
        // auto-submit armed for legitimate redirects that simply take >8s.
        signInUnlockTimerRef.current = window.setTimeout(() => {
          signInUnlockTimerRef.current = null;
          signInInFlightRef.current = false;
          if (mounted.current) setBusy(false);
        }, 8000);
      }
    } catch {
      clearSignInUnlockTimer();
      armedSignInRef.current = null;
      if (armedKey) clearGuestStudioAutoSubmit(armedKey);
      if (mounted.current) onError(t('Could not update account'));
    } finally {
      if (!keepLocked) {
        clearSignInUnlockTimer();
        signInInFlightRef.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  }

  return { signInInFlightRef, armedSignInRef, login };
}
