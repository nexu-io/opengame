import { motionLaneEnabled } from '../utils/motionLane';
import { dispatchPrivateAccountChanged } from './swrCache';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { isDesktopApp } from '../utils/platformHost';
import { getCachedCloudDisklessMode, isEmbeddedAuthEnabled } from '../utils/cloudRuntime';
import { EmbeddedLoginModal } from './EmbeddedLoginModal';
import { buildLoginUrl, probeHostedAccountAfterSignIn, syncHostedAccountAfterSignIn } from './AccountSettings';
import { buildCloudSubscriptionUrl } from './accountOffer';
import {
  clearAuthPendingDraft,
  clearAuthReturnExpectation,
  recordAuthReturnExpectation,
  saveAuthPendingDraft,
  type AuthPendingDraft,
} from './authRecoveryStore';
import { campaignPricingUrl, newCampaignEntryId, pricingLinkTargetProps, productCampaignSource, useBlackFridayActive } from './campaignAttribution';
import {
  entitlementAttributionFields,
  markExternalCheckoutPending,
  type EntitlementAttributionContext,
  type EntitlementHookId,
  type EntitlementModalMode,
} from './entitlementModalBus';
import { resolveTemplateAttribution, templateTrackingIds } from './entitlementAttribution';
import { EntitlementPromoView } from './EntitlementPromoView';
import { createAuthPopupAttemptId, openAuthPopup } from './popupAuth';
import { trackMotion } from './tracking';
import { trackV2ElementClicked } from './trackingV2';
import { useV2RouteContext } from '../router/V2RouteContext';
import { normalizeHookId } from '../../../tracking/v2/contract.ts';
import './EntitlementPromoModal.css';
import { publicUrl } from '../utils/publicBase';

const MEDIA_BASE = '/editor-assets/epm-';
const mediaUrl = (name: string) => `${MEDIA_BASE}${name}`;
export interface EntitlementPromoModalProps {
  open: boolean;
  mode: EntitlementModalMode;
  hookId: EntitlementHookId;
  entryId?: string;
  attribution?: EntitlementAttributionContext;
  returnTo?: string;
  preferPopup?: boolean;
  draftPreserved?: boolean;
  pendingRedirectDraft?: Omit<AuthPendingDraft, 'returnTo' | 'idempotencyKey' | 'savedAt' | 'homeDraftSnapshot'>;
  onBeforeAuthRedirect?: () => void;
  onAuthSuccess?: () => void | Promise<void>;
  onCompleted?: () => void;
  onClose: () => void;
}

export function EntitlementPromoModal(props: EntitlementPromoModalProps) {
  if (props.mode === 'guest' && isEmbeddedAuthEnabled() && !isDesktopApp()) return <EmbeddedLoginModal {...props} />;
  return <EntitlementMarketingModal {...props} />;
}

function EntitlementMarketingModal({
  open,
  mode,
  hookId,
  entryId: initialEntryId,
  attribution,
  returnTo,
  preferPopup = false,
  draftPreserved = false,
  pendingRedirectDraft,
  onBeforeAuthRedirect,
  onAuthSuccess,
  onCompleted,
  onClose,
}: EntitlementPromoModalProps) {
  const { t, locale } = useI18n();
  const routeCtx = useV2RouteContext({ page: 'studio' });
  const toast = useToast();
  const blackFridayActive = useBlackFridayActive();
  const mountedRef = useRef(true);
  const signInCommittedRef = useRef(false);
  const activeAttemptIdRef = useRef<string | null>(null);
  const activePopupAbortRef = useRef<AbortController | null>(null);
  const [fallbackEntryId, setFallbackEntryId] = useState(() => initialEntryId ?? newCampaignEntryId());
  const entryId = initialEntryId ?? fallbackEntryId;
  const mountedKeyRef = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        clearAuthReturnExpectation();
        setRedirecting(false);
        setBusy(false);
      }
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  const redirectForSignIn = (url: string) => {
    // Commit the existing shared loading surface before starting a document
    // navigation, including when the browser blocks an attempted popup.
    flushSync(() => setRedirecting(true));
    recordAuthReturnExpectation({ returnTo, hookId, action: pendingRedirectDraft?.action });
    try {
      window.location.assign(publicUrl(url));
    } catch {
      clearAuthReturnExpectation();
      setRedirecting(false);
      setBusy(false);
      toast.showToast(t('Sign-in failed. Please try again or choose another sign-in method.'), 'error');
    }
  };
  const attrFields = entitlementAttributionFields(attribution);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAttemptIdRef.current = null;
      activePopupAbortRef.current?.abort();
      activePopupAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      mountedKeyRef.current = null;
      setBusy(false);
      setRedirecting(false);
      return;
    }
    const openKey = `${mode}:${hookId}`;
    let nextEntry = entryId;
    if (mountedKeyRef.current !== null && mountedKeyRef.current !== openKey) {
      nextEntry = initialEntryId ?? newCampaignEntryId();
      if (!initialEntryId && nextEntry !== fallbackEntryId) setFallbackEntryId(nextEntry);
    }
    if (mountedKeyRef.current === openKey) return;
    mountedKeyRef.current = openKey;
    void trackMotion('surface_view', {
      page_name: 'studio',
      area: 'entitlement_modal',
      element: 'modal',
      hook_id: hookId,
      entry_id: nextEntry,
      ...attrFields,
    });
  }, [open, mode, hookId, initialEntryId]);

  if (!open) return null;

  const isGuest = mode === 'guest';
  const handleClose = (dismissMethod: 'close_button' | 'backdrop' | 'escape_key' = 'close_button') => {
    void trackMotion('ui_click', {
      page_name: 'studio',
      area: 'entitlement_modal',
      element: 'close_detail',
      hook_id: hookId,
      entry_id: entryId,
      ...attrFields,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'dismiss',
        option_value: dismissMethod,
        hook_id: normalizeHookId(hookId),
        entry_id: entryId,
        ...templateTrackingIds(attribution),
      },
      { studio: attribution?.studioId ?? routeCtx.studio },
    );
    // If popup sign-in has already succeeded and is finishing its async replay, close
    // visually without firing onAuthCancel / cancelling the committed login.
    if (signInCommittedRef.current) {
      (onCompleted ?? onClose)();
      return;
    }
    activeAttemptIdRef.current = null;
    activePopupAbortRef.current?.abort();
    activePopupAbortRef.current = null;
    onClose();
  };

  const handlePrimaryCta = () => {
    if (busy) return;
    setBusy(true);
    void trackMotion('ui_click', {
      page_name: 'studio',
      area: 'entitlement_modal',
      element: isGuest ? 'sign_in' : 'view_plans',
      hook_id: hookId,
      entry_id: entryId,
      ...attrFields,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: isGuest ? 'sign_in' : 'upgrade',
        hook_id: normalizeHookId(hookId),
        entry_id: entryId,
        ...templateTrackingIds(attribution),
      },
      { studio: attribution?.studioId ?? routeCtx.studio },
    );
    if (isGuest) {
      const fullPageUrl = buildLoginUrl(returnTo, { hookId, entryId });
      if (preferPopup && !isDesktopApp()) {
        const attemptId = createAuthPopupAttemptId();
        activePopupAbortRef.current?.abort();
        const controller = new AbortController();
        activePopupAbortRef.current = controller;
        activeAttemptIdRef.current = attemptId;
        let sessionAnnounced = false;
        let sessionVerified = false;
        let disconnected = false;
        let sessionProbe: Promise<boolean> | undefined;
        const announceSession = () => {
          if (sessionAnnounced) return;
          sessionAnnounced = true;
          clearAuthReturnExpectation();
          clearAuthPendingDraft();
          // The lane callback already published the cross-tab result, including same-account retries.
          dispatchPrivateAccountChanged(false, motionLaneEnabled());
        };
        const popupUrl = buildLoginUrl(returnTo, { hookId, entryId, popup: true, popupAttemptId: attemptId });
        void openAuthPopup(popupUrl, {
          attemptId,
          signal: controller.signal,
          verifySessionOnClose: () => {
            const probe = (async () => {
              const ok = Boolean(await probeHostedAccountAfterSignIn());
              sessionVerified ||= ok;
              // A superseded probe can commit the live account in the shared
              // cache. Announce it without replaying the cancelled intent.
              if (ok && (!mountedRef.current || activeAttemptIdRef.current !== attemptId)) announceSession();
              return ok;
            })();
            sessionProbe = probe;
            return probe.finally(() => {
              if (sessionProbe === probe) sessionProbe = undefined;
            });
          },
          onPopupDisconnected: () => {
            disconnected = true;
            if (mountedRef.current && activeAttemptIdRef.current === attemptId && !signInCommittedRef.current) {
              setBusy(false);
            }
          },
        }).then(async (outcome) => {
          if (activePopupAbortRef.current === controller) activePopupAbortRef.current = null;
          if (outcome.kind === 'blocked') {
            if (!mountedRef.current || activeAttemptIdRef.current !== attemptId) return;
            activeAttemptIdRef.current = null;
            // Persist fallback drafts only immediately before a full-page redirect.
            if (pendingRedirectDraft) {
              saveAuthPendingDraft({
                ...pendingRedirectDraft,
                returnTo,
                autoResume: true,
              });
            }
            onBeforeAuthRedirect?.();
            redirectForSignIn(fullPageUrl);
            return;
          }
          if (outcome.kind === 'success') {
            const ownsIntent = mountedRef.current && activeAttemptIdRef.current === attemptId;
            if (ownsIntent) {
              signInCommittedRef.current = true;
              setBusy(true);
            }
            // A correlated callback can race the close probe. Join it rather
            // than competing to synchronize the shared account summary.
            const probed = sessionProbe ? await sessionProbe.catch(() => false) : false;
            const account = outcome.verifiedViaSession || probed || sessionVerified || Boolean(await syncHostedAccountAfterSignIn());
            if (!account) {
              if (mountedRef.current && activeAttemptIdRef.current === attemptId) {
                signInCommittedRef.current = false;
                activeAttemptIdRef.current = null;
                setBusy(false);
                toast.showToast(t('Sign-in failed. Please try again or choose another sign-in method.'), 'error');
              }
              return;
            }
            // Notify the shell before replay so account-scoped consumers advance first.
            announceSession();
            if (ownsIntent) {
              try {
                await onAuthSuccess?.();
              } catch {
                // Resume callbacks surface their own user feedback; still finish closing the modal.
              }
            }
            if (!mountedRef.current || activeAttemptIdRef.current !== attemptId) return;
            activeAttemptIdRef.current = null;
            setBusy(false);
            (onCompleted ?? onClose)();
            return;
          }
          if (!mountedRef.current || activeAttemptIdRef.current !== attemptId) return;
          activeAttemptIdRef.current = null;
          setBusy(false);
          // A disconnected popup may have been manually closed, not failed.
          if (outcome.kind === 'error' || (outcome.kind === 'timeout' && !disconnected)) {
            toast.showToast(t('Sign-in failed. Please try again or choose another sign-in method.'), 'error');
          }
        });
        return;
      }
      if (pendingRedirectDraft) {
        saveAuthPendingDraft({
          ...pendingRedirectDraft,
          returnTo,
          autoResume: true,
        });
      }
      onBeforeAuthRedirect?.();
      redirectForSignIn(fullPageUrl);
      return;
    }
    markExternalCheckoutPending(hookId, entryId, attribution);
    const { gameId, templateId } = resolveTemplateAttribution(attribution) ?? {};
    const targetUrl = getCachedCloudDisklessMode()
      ? buildCloudSubscriptionUrl(
          {
            hookId,
            entryId,
            studioId: attribution?.studioId,
            modality: attribution?.modality,
            gameId,
            templateId,
          },
          undefined,
          { requireAuth: true },
        )
      : campaignPricingUrl(locale, productCampaignSource('header_pricing'), entryId, {
          gameId,
          templateId,
          studioId: attribution?.studioId,
          modality: attribution?.modality,
          hookId,
          persistAuthContext: true,
        });
    const page = window.open(targetUrl, '_blank');
    if (page) {
      try {
        page.opener = null;
      } catch {
        // fail-open: COOP or cross-origin windows can disallow mutating opener; the tab is already open.
      }
    } else if (!pricingLinkTargetProps().target) {
      window.location.assign(publicUrl(targetUrl));
    }
    setBusy(false);
    onClose();
  };

  return (
    <>
    <StudioToastViewport toasts={toast.toasts} dismissToast={toast.dismissToast} />
    <EntitlementPromoView
      open={open}
      isGuest={isGuest}
      draftPreserved={draftPreserved}
      blackFridayActive={blackFridayActive}
      busy={busy}
      redirecting={redirecting}
      media={mediaUrl}
      onPrimary={handlePrimaryCta}
      onDismiss={handleClose}
      onCancelRedirect={() => {
        setRedirecting(false);
        setBusy(false);
      }}
    />
    </>
  );
}
