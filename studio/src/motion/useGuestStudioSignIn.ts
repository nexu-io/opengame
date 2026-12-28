import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { isDesktopApp } from '../utils/platformHost';
import { startAccountLogin } from './accountLogin';
import type { EntitlementHookId } from './entitlementModalBus';
import {
  armGuestStudioAutoSubmit,
  clearGuestStudioAutoSubmit,
  currentReturnToPath,
  hasPendingGuestStudioAutoSubmit,
} from './authRecoveryStore';

export interface GuestStudioSignInParams {
  active: boolean;
  isGuest: boolean;
  draftKey: string | undefined;
  cloudWeb: boolean;
  mountedRef: MutableRefObject<boolean>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  onError: (message: string) => void;
  errorMessage: string;
}

export interface StartGuestStudioSignInRequest {
  draftKey: string | undefined;
  shouldArm: boolean;
  armModelId?: string;
  hookId: EntitlementHookId;
  entryId: string;
  studioId?: string;
  modality?: 'image' | 'video' | 'audio';
  workType: string;
}

export function useGuestStudioSignIn({
  active,
  isGuest,
  draftKey,
  cloudWeb,
  mountedRef,
  setBusy,
  onError,
  errorMessage,
}: GuestStudioSignInParams) {
  const signInInFlightRef = useRef(false);
  const signInUnlockTimerRef = useRef<number | null>(null);
  const armedSignInRef = useRef<{ draftKey: string; returnTo: string } | null>(null);
  const isGuestRef = useRef(isGuest);
  isGuestRef.current = isGuest;

  const clearSignInUnlockTimer = useCallback(() => {
    if (signInUnlockTimerRef.current !== null) {
      window.clearTimeout(signInUnlockTimerRef.current);
      signInUnlockTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearSignInUnlockTimer();
    const armed = armedSignInRef.current;
    if (armed && isGuestRef.current && currentReturnToPath() !== armed.returnTo) {
      clearGuestStudioAutoSubmit(armed.draftKey);
    }
  }, [clearSignInUnlockTimer]);

  useEffect(() => {
    const armed = armedSignInRef.current;
    if (!isGuest && signInInFlightRef.current) {
      clearSignInUnlockTimer();
      signInInFlightRef.current = false;
      armedSignInRef.current = null;
      setBusy(false);
      return;
    }
    if (armed && isGuest && (!active || armed.draftKey !== draftKey)) {
      clearSignInUnlockTimer();
      clearGuestStudioAutoSubmit(armed.draftKey);
      armedSignInRef.current = null;
      signInInFlightRef.current = false;
      setBusy(false);
      return;
    }
    if (!isGuest || !draftKey || signInInFlightRef.current) return;
    clearGuestStudioAutoSubmit(draftKey);
  }, [active, isGuest, draftKey, clearSignInUnlockTimer, setBusy]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPageHide = () => {
      clearSignInUnlockTimer();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clearSignInUnlockTimer();
      signInInFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
      if (isGuestRef.current) {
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
  }, [draftKey, clearSignInUnlockTimer, mountedRef, setBusy]);

  const runGuestSignIn = async (request: StartGuestStudioSignInRequest) => {
    if (signInInFlightRef.current) return;
    if (request.draftKey) {
      if (request.shouldArm) {
        armGuestStudioAutoSubmit(request.draftKey, request.armModelId);
        armedSignInRef.current = { draftKey: request.draftKey, returnTo: currentReturnToPath() };
      } else {
        clearGuestStudioAutoSubmit(request.draftKey);
        armedSignInRef.current = null;
      }
    }
    let keepLocked = false;
    signInInFlightRef.current = true;
    setBusy(true);
    try {
      await startAccountLogin({
        hookId: request.hookId,
        entryId: request.entryId,
        studioId: request.studioId,
        modality: request.modality,
        workType: request.workType,
        onAuthCancel: () => {
          clearSignInUnlockTimer();
          armedSignInRef.current = null;
          signInInFlightRef.current = false;
          if (request.draftKey) clearGuestStudioAutoSubmit(request.draftKey);
          if (mountedRef.current) setBusy(false);
        },
      });
      keepLocked = cloudWeb && !isDesktopApp();
      if (keepLocked && typeof window !== 'undefined') {
        clearSignInUnlockTimer();
        // Unlock the CTA if the user aborts a slow navigation (e.g. Esc) while keeping
        // auto-submit armed for legitimate redirects that simply take >8s.
        signInUnlockTimerRef.current = window.setTimeout(() => {
          signInUnlockTimerRef.current = null;
          signInInFlightRef.current = false;
          if (mountedRef.current) setBusy(false);
        }, 8000);
      }
    } catch {
      clearSignInUnlockTimer();
      armedSignInRef.current = null;
      if (request.draftKey) clearGuestStudioAutoSubmit(request.draftKey);
      if (mountedRef.current) onError(errorMessage);
    } finally {
      if (!keepLocked) {
        clearSignInUnlockTimer();
        signInInFlightRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };

  return { signInInFlightRef, runGuestSignIn };
}

export function useGuestStudioAutoSubmit(params: {
  draftKey: string | undefined;
  ready: boolean;
  modelId: string | undefined;
  onTrack: (draftKey: string, modelId: string) => void;
  onSubmit: () => void | Promise<unknown>;
}) {
  const onTrackRef = useRef(params.onTrack);
  onTrackRef.current = params.onTrack;
  const onSubmitRef = useRef(params.onSubmit);
  onSubmitRef.current = params.onSubmit;

  useEffect(() => {
    if (!params.draftKey || !params.ready || !params.modelId) return;
    if (!hasPendingGuestStudioAutoSubmit(params.draftKey, Date.now(), params.modelId)) return;
    clearGuestStudioAutoSubmit(params.draftKey);
    onTrackRef.current(params.draftKey, params.modelId);
    void onSubmitRef.current();
  }, [params.draftKey, params.ready, params.modelId]);
}
