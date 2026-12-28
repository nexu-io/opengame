import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { isKnownCloudGuest } from '../../utils/cloudRuntime';
import { isOdSilentSignInPending } from '../odSilentSignIn';
import {
  getPrivateSwrIdentity,
  isPrivateAccountSignOutDispatch,
  subscribePrivateAccountChanged,
  subscribePrivateSwrIdentity,
} from '../swrCache';

export function useChannelWorkspaceSync(params: {
  mountedRef: MutableRefObject<boolean>;
  editingIdRef: MutableRefObject<string | null | undefined>;
  activeWorkspaceId: string | null;
  cloudDiskless: boolean;
  authRequired: boolean;
  cloudGuestBlocked: boolean;
  cloudAuthHydrating: boolean;
  abortInflightLoad: () => void;
  handleAuthRequired: () => void;
  resetWorkspaceScopedState: () => void;
  resetFormState: () => void;
  onSignedOut: () => void;
  onWorkspaceReset: (blocked: boolean) => void;
  onTriggerReload: () => void;
  refreshHostedAccount: (billing?: boolean, coalesce?: boolean) => Promise<unknown>;
}) {
  const {
    mountedRef,
    editingIdRef,
    activeWorkspaceId,
    cloudDiskless,
    authRequired,
    cloudGuestBlocked,
    cloudAuthHydrating,
    abortInflightLoad,
    handleAuthRequired,
    resetWorkspaceScopedState,
    resetFormState,
    onSignedOut,
    onWorkspaceReset,
    onTriggerReload,
    refreshHostedAccount,
  } = params;

  const lastAccountIdentityRef = useRef<string | null>(getPrivateSwrIdentity());
  const prevWorkspaceIdRef = useRef<string | null>(activeWorkspaceId);

  useEffect(() => {
    const handleAccountOrWorkspaceBoundary = () => {
      if (!mountedRef.current) return;
      const guest = isKnownCloudGuest();
      const blocked = guest || isOdSilentSignInPending();
      const signedOut = isPrivateAccountSignOutDispatch();
      const nextIdentity = getPrivateSwrIdentity();
      const identityChanged = nextIdentity !== lastAccountIdentityRef.current;
      lastAccountIdentityRef.current = nextIdentity;
      if (signedOut || guest) {
        abortInflightLoad();
        handleAuthRequired();
        resetFormState();
        onSignedOut();
        return;
      }
      if (identityChanged) {
        abortInflightLoad();
        resetWorkspaceScopedState();
        resetFormState();
        onWorkspaceReset(blocked);
      } else if (editingIdRef.current) {
        resetFormState();
      }
      if (blocked) return;
      onTriggerReload();
    };
    const unsubAccount = subscribePrivateAccountChanged(handleAccountOrWorkspaceBoundary);
    const unsubIdentity = subscribePrivateSwrIdentity(handleAccountOrWorkspaceBoundary);
    return () => {
      unsubAccount();
      unsubIdentity();
    };
  }, [
    abortInflightLoad,
    editingIdRef,
    handleAuthRequired,
    mountedRef,
    onSignedOut,
    onTriggerReload,
    onWorkspaceReset,
    resetFormState,
    resetWorkspaceScopedState,
  ]);

  useEffect(() => {
    const previous = prevWorkspaceIdRef.current;
    prevWorkspaceIdRef.current = activeWorkspaceId;
    if (!previous || !activeWorkspaceId || previous === activeWorkspaceId) return;
    if (!mountedRef.current) return;
    abortInflightLoad();
    resetWorkspaceScopedState();
    resetFormState();
    onWorkspaceReset(false);
    onTriggerReload();
  }, [
    abortInflightLoad,
    activeWorkspaceId,
    mountedRef,
    onTriggerReload,
    onWorkspaceReset,
    resetFormState,
    resetWorkspaceScopedState,
  ]);

  useEffect(() => {
    if (!cloudDiskless || authRequired || cloudGuestBlocked || cloudAuthHydrating) return;
    const syncWorkspaceOnReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void refreshHostedAccount(false, true);
    };
    document.addEventListener('visibilitychange', syncWorkspaceOnReturn);
    return () => document.removeEventListener('visibilitychange', syncWorkspaceOnReturn);
  }, [authRequired, cloudAuthHydrating, cloudDiskless, cloudGuestBlocked, refreshHostedAccount]);
}

export function useSequencedLoadAbort() {
  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const abortInflightLoad = useCallback(() => {
    seqRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortInflightLoad();
    };
  }, [abortInflightLoad]);

  const beginLoad = useCallback((externalSignal?: AbortSignal) => {
    abortInflightLoad();
    const seq = seqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
        return null;
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    return {
      signal: controller.signal,
      isCurrent: () => mountedRef.current && seq === seqRef.current && !controller.signal.aborted,
      isLatest: () => mountedRef.current && seq === seqRef.current,
      release: () => {
        externalSignal?.removeEventListener('abort', onExternalAbort);
        if (abortRef.current === controller) abortRef.current = null;
      },
    };
  }, [abortInflightLoad]);

  return { mountedRef, abortInflightLoad, beginLoad };
}
