import { useCallback, useEffect, useRef, useState } from 'react';
import { isCurrentPrivateStorageEpoch } from './swrCache';
import { Button } from 'open-design-ui/button';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import { isDesktopApp, startDesktopBrowserLogin } from '../utils/platformHost';
import { WORKSPACE_LOCATION_CHANGED } from '../utils/workspaceHistory';
import { buildLoginUrl } from './AccountSettings';
import * as tracking from './pageTracking';
import {
  AUTH_PENDING_DRAFT_CHANGED_EVENT,
  AUTH_RECOVERY_EVENT,
  PENDING_DRAFT_TTL_MS,
  clearAuthPendingDraft,
  consumeAuthCancelledFromUrl,
  currentReturnToPath,
  hadAuthenticatedSession,
  hasPreservedUnsavedDraft,
  isHomeBriefDraftAction,
  matchesAuthReturnPath,
  readAuthPendingDraft,
  restoreHomeDraftIfMissing,
  saveAuthPendingDraft,
  type AuthPendingDraft,
  type AuthRecoveryDetail,
} from './authRecoveryStore';
import { publicUrl } from '../utils/publicBase';

export * from './authRecoveryStore';

export interface AuthRecoveryNoticeProps {
  readonly signedIn?: boolean;
  readonly opening?: { draft: AuthPendingDraft; epoch: number } | null;
  readonly onDismissOpening?: () => void;
  readonly onRetry?: () => void;
  readonly onResumePendingDraft?: (draft: AuthPendingDraft) => Promise<boolean> | boolean;
  readonly onLoginNavigate?: (url: string) => void;
}

/**
 * Global non-destructive auth recovery bar (A01 / A03 / A09):
 * - On `401 auth_required`: distinguishes first-time guest sign-in from real session
 *   expiration, only mentions preserved unsaved drafts when one actually exists, and
 *   never reports a failed action as saved if the user cancels.
 * - On `503 auth_unavailable`: preserves session and drafts without forcing sign-in,
 *   offering a retry action instead.
 * - After returning from login with a preserved pending draft: lets the user resume once
 *   using the exact saved idempotency key so at most one project is created.
 */
export function AuthRecoveryNotice({
  signedIn = true,
  opening,
  onDismissOpening,
  onRetry,
  onResumePendingDraft,
  onLoginNavigate,
}: AuthRecoveryNoticeProps) {
  const { t } = useI18n();
  const [recovery, setRecovery] = useState<AuthRecoveryDetail | null>(null);
  const [storedDraft, setPendingDraft] = useState<AuthPendingDraft | null>(() => {
    const draft = readAuthPendingDraft();
    restoreHomeDraftIfMissing(draft);
    return draft;
  });
  const pendingDraft = recovery ? storedDraft : opening?.draft ?? storedDraft;
  const openingDeadline = opening ? opening.draft.savedAt + PENDING_DRAFT_TTL_MS : null;
  useEffect(() => {
    if (openingDeadline === null || !onDismissOpening) return;
    const remaining = openingDeadline - Date.now();
    if (remaining <= 0) return onDismissOpening();
    const timer = window.setTimeout(onDismissOpening, remaining);
    return () => window.clearTimeout(timer);
  }, [openingDeadline, onDismissOpening]);
  const submitting = useRef(false);
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    if (consumeAuthCancelledFromUrl()) {
      tracking.reportSettingsClick('account', 'cancel_sign_in');
      setRecovery(null);
      setPendingDraft(readAuthPendingDraft());
    }
  }, []);

  useEffect(() => {
    const onRecovery = (event: Event) => {
      const detail = (event as CustomEvent<AuthRecoveryDetail>).detail;
      if (!detail) return;
      setRecovery(detail);
      if (detail.draft) {
        setPendingDraft(detail.draft);
      }
    };
    const onAccountChanged = () => {
      setRecovery(null);
      const draft = readAuthPendingDraft();
      restoreHomeDraftIfMissing(draft);
      setPendingDraft(draft);
    };
    const onLocationChanged = () => {
      setRecovery(null);
      setPendingDraft(readAuthPendingDraft());
    };
    const onPendingDraftChanged = () => {
      const draft = readAuthPendingDraft();
      restoreHomeDraftIfMissing(draft);
      setPendingDraft(draft);
    };
    window.addEventListener(AUTH_RECOVERY_EVENT, onRecovery);
    window.addEventListener('motion:account-changed', onAccountChanged);
    window.addEventListener(AUTH_PENDING_DRAFT_CHANGED_EVENT, onPendingDraftChanged);
    window.addEventListener(WORKSPACE_LOCATION_CHANGED, onLocationChanged);
    window.addEventListener('popstate', onLocationChanged);
    return () => {
      window.removeEventListener(AUTH_RECOVERY_EVENT, onRecovery);
      window.removeEventListener('motion:account-changed', onAccountChanged);
      window.removeEventListener(AUTH_PENDING_DRAFT_CHANGED_EVENT, onPendingDraftChanged);
      window.removeEventListener(WORKSPACE_LOCATION_CHANGED, onLocationChanged);
      window.removeEventListener('popstate', onLocationChanged);
    };
  }, []);

  const handleSignIn = useCallback(() => {
    const targetReturnTo = recovery?.returnTo ?? pendingDraft?.returnTo ?? currentReturnToPath();
    if (!readAuthPendingDraft() && hasPreservedUnsavedDraft(recovery, pendingDraft)) {
      saveAuthPendingDraft({
        action: pendingDraft?.action ?? 'save_edit',
        returnTo: targetReturnTo,
        templateId: pendingDraft?.templateId,
        instruction: pendingDraft?.instruction,
        projectId: pendingDraft?.projectId,
      });
    }
    const url = buildLoginUrl(targetReturnTo, tracking.reportSignInClick('session_expired_401', 'banner'));
    if (onLoginNavigate) {
      onLoginNavigate(url);
    } else if (isDesktopApp()) {
      void startDesktopBrowserLogin({ loginUrl: url, returnTo: targetReturnTo });
    } else {
      window.location.assign(publicUrl(url));
    }
  }, [recovery, pendingDraft, onLoginNavigate]);

  const handleDismiss = useCallback(() => {
    // Cancelling re-login closes the prompt while keeping local drafts preserved
    // and never marking the blocked operation as succeeded.
    setRecovery(null);
  }, []);

  const handleRetry = useCallback(() => {
    setRecovery(null);
    onRetry?.();
  }, [onRetry]);

  const handleResumeDraft = useCallback(async () => {
    if (!pendingDraft || submitting.current || !matchesAuthReturnPath(pendingDraft.returnTo)) return;
    // Background timers can run late. Check the deadline again before any write.
    if ((openingDeadline !== null && Date.now() >= openingDeadline) ||
        (opening && !isCurrentPrivateStorageEpoch(opening.epoch))) return onDismissOpening?.();
    submitting.current = true;
    setResuming(true);
    try {
      const ok = onResumePendingDraft ? await onResumePendingDraft(pendingDraft) : true;
      if (ok && opening) onDismissOpening?.();
      else if (ok) {
        clearAuthPendingDraft();
        setPendingDraft(null);
      }
    } finally {
      submitting.current = false;
      setResuming(false);
    }
  }, [pendingDraft, opening, openingDeadline, onDismissOpening, onResumePendingDraft]);

  const handleDiscardDraft = useCallback(() => {
    if (opening) return onDismissOpening?.();
    clearAuthPendingDraft();
    setPendingDraft(null);
  }, [opening, onDismissOpening]);

  if (recovery) {
    const isUnavailable = recovery.kind === 'auth_unavailable';
    const isSessionExpired =
      recovery.sessionExpired !== undefined
        ? recovery.sessionExpired
        : /session expired|revoked/i.test(recovery.message) || hadAuthenticatedSession();
    const hasDraft = hasPreservedUnsavedDraft(recovery, pendingDraft);
    const noticeMessage = isUnavailable
      ? t('Temporarily unable to verify your login status. Your session and drafts are preserved — please retry shortly.')
      : isSessionExpired
        ? hasDraft
          ? t('Your session has expired. Your unsaved draft is preserved — sign in again to continue.')
          : t('Your session has expired. Sign in again to continue.')
        : hasDraft
          ? t('Sign in with OpenDesign to continue. Your unsaved input is preserved.')
          : t('Sign in with OpenDesign to continue.');
    const signInLabel = isSessionExpired ? t('Sign in again') : t('Sign in with OpenDesign');
    return (
      <div
        className="om-auth-recovery-banner"
        role="alert"
        data-kind={recovery.kind}
        data-auth-state={isUnavailable ? 'unavailable' : isSessionExpired ? 'expired' : 'guest'}
      >
        <div className="om-auth-recovery-lead">
          <span className="om-auth-recovery-badge" aria-hidden="true">
            <RemixIcon name={isUnavailable ? 'wifi-off-line' : 'lock-line'} size={12} />
          </span>
          <span className="om-auth-recovery-message">{noticeMessage}</span>
        </div>
        <div className="om-auth-recovery-actions">
          {isUnavailable ? (
            <Button variant="ghost" className="om-button om-auth-recovery-primary h-auto" data-primary onClick={handleRetry}>
              {t('Retry')}
            </Button>
          ) : (
            <Button variant="ghost" className="om-button om-auth-recovery-primary h-auto" data-primary onClick={handleSignIn}>
              {signInLabel}
            </Button>
          )}
          <Button variant="ghost" className="om-button om-auth-recovery-dismiss h-auto" onClick={handleDismiss}>
            {t('Cancel')}
          </Button>
        </div>
      </div>
    );
  }

  const canManuallyResume = Boolean(
    pendingDraft && !isHomeBriefDraftAction(pendingDraft.action) && matchesAuthReturnPath(pendingDraft.returnTo) &&
      (pendingDraft.templateId ||
        pendingDraft.instruction ||
        pendingDraft.action === 'create_project' ||
        pendingDraft.action === 'open_editor'),
  );
  if (signedIn && pendingDraft && !pendingDraft.autoResume && onResumePendingDraft && canManuallyResume) {
    return (
      <div
        className="om-auth-recovery-banner"
        role="status"
        data-kind="pending_draft"
      >
        <div className="om-auth-recovery-lead">
          <span className="om-auth-recovery-badge" aria-hidden="true">
            <RemixIcon name="history-line" size={12} />
          </span>
          <span className="om-auth-recovery-message">{t('Your saved input is ready to resume after signing in.')}</span>
        </div>
        <div className="om-auth-recovery-actions">
          <Button variant="ghost" className="om-button om-auth-recovery-primary h-auto" data-primary disabled={resuming} onClick={() => void handleResumeDraft()}>
            {t(resuming ? 'Resuming…' : 'Continue')}
          </Button>
          <Button variant="ghost" className="om-button om-auth-recovery-dismiss h-auto" disabled={resuming} onClick={handleDiscardDraft}>
            {t('Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  return null;
}
