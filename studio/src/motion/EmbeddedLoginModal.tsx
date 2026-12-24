import { useV2RouteContext } from '../router/V2RouteContext';
import { reportEntitlementPrimaryClick } from './entitlementPrimaryClick';
import { newCampaignEntryId } from './campaignAttribution';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../../../packages/design-system/react/RemixIcons';
import { useI18n } from '../i18n/I18n';
import { OpenDesignLoadingMark } from '../components/ui/OpenDesignLoadingMark';
import { buildLoginUrl, probeHostedAccountAfterSignIn, useAccountSummary } from './AccountSettings';
import { cancelAuthPendingIntent, clearGuestStudioAutoSubmit, currentReturnToPath, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';
import { EmbeddedAuthForm, type EmbeddedAuthFormProps } from './EmbeddedAuthForm';
import { SignInShowcase } from './SignInShowcase';
import { showcaseQuery } from './signInShowcaseLoader';
import { useShownStudioTheme } from '../utils/studioTheme';
import type { EntitlementPromoModalProps } from './EntitlementPromoModal';
import { MotionGoogleOneTap } from './googleOneTap';
import { startAmrSessionSync } from './amrSessionSync';
import './EmbeddedLoginModal.css';
import { hostedPopupApi } from '../utils/hostedPopup';
import { ProviderNetworkError } from '../api/hostedPopup';
import { directEmail } from '../api/directEmail';
import { beginStudioLogin } from './hostedPopupLogin';
import { publicUrl } from '../utils/publicBase';

// Keep every direct sign-in control inside the same private surface.
const directCaptureAttributes = hostedPopupApi ? {
  'data-studio-auth-private': '',
  'data-tracert-ignore': '',
  'data-tracert-mask': '',
  'data-ph-no-capture': '',
  'data-sentry-block': '',
  'data-sentry-mask': '',
  'data-clarity-mask': 'true',
} : undefined;

type Begin = EmbeddedAuthFormProps['providers'] & { attemptId?: string; embeddedEmailEnabled: boolean };
type Start = { kind: 'password' | 'register' | 'set_password' };
type Verify = { stage: 'profile'; needsName: boolean };

async function request<T>(action: string, body: object = {}, attemptId?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/auth/embedded/${action}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', ...(attemptId ? { 'x-embedded-attempt': attemptId } : {}) },
      body: JSON.stringify(body),
      ...(action === 'cancel' || action === 'finish' ? { keepalive: true } : {}),
    });
  } catch { throw { code: 'AUTH_UNAVAILABLE' }; }
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw { code: data?.code ?? 'AUTH_UNAVAILABLE', status: response.status, retryAfterSeconds: data?.retryAfterSeconds };
  return data as T;
}

const completeGoogleAttempt = (action: 'cancel' | 'finish', challengeId: string | null) => challengeId
  ? fetch(`/auth/one-tap/${action}`, { method: 'POST', credentials: 'same-origin', headers: { 'x-one-tap-challenge': challengeId }, keepalive: true, signal: AbortSignal.timeout(3000) }).catch(() => undefined)
  : Promise.resolve(undefined);

function isGameInteraction(pending: EntitlementPromoModalProps['pendingRedirectDraft']) {
  return pending?.action === 'game_reaction' || pending?.action === 'game_favorite';
}

function preserveDraft(props: EntitlementPromoModalProps, returnTo: string, savePending = !isGameInteraction(props.pendingRedirectDraft)) {
  clearGuestStudioAutoSubmit();
  const pending = props.pendingRedirectDraft;
  if (pending && savePending) saveAuthPendingDraft({ ...pending, returnTo, autoResume: false });
  props.onBeforeAuthRedirect?.();
  const draft = readAuthPendingDraft();
  if (draft?.autoResume) saveAuthPendingDraft({ ...draft, autoResume: false });
}

async function resumeGameInteraction(props: EntitlementPromoModalProps) {
  if (!isGameInteraction(props.pendingRedirectDraft) || !props.onAuthSuccess) return;
  try { await props.onAuthSuccess(); } catch {
    // fail-open: The interaction owns its error feedback and the account is already confirmed.
  }
}

export function EmbeddedLoginModal(props: EntitlementPromoModalProps) {
  const { locale, t } = useI18n();
  const theme = useShownStudioTheme();
  const { account, error: accountError } = useAccountSummary({ enabled: !hostedPopupApi });
  const dialog = useRef<HTMLDialogElement>(null);
  const [showcaseVisible, setShowcaseVisible] = useState(() => window.matchMedia?.(showcaseQuery).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(showcaseQuery);
    if (!query) return;
    const update = () => setShowcaseVisible(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [configuration, setConfiguration] = useState<Begin | null>(null);
  const [failed, setFailed] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [attemptVersion, setAttemptVersion] = useState(0);
  const [emailExpired, setEmailExpired] = useState(false);
  const [savedEmail, setSavedEmail] = useState('');
  const [googleError, setGoogleError] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const [googleNode, setGoogleNode] = useState<HTMLDivElement | null>(null);
  const [emailStarted, setEmailStarted] = useState(false);
  const closed = useRef(false);
  const committed = useRef(false);
  // A restarted attempt in this dialog must never reclaim the original guest click.
  const interactionCancelled = useRef(false);
  const cancelInteraction = () => {
    if (!isGameInteraction(props.pendingRedirectDraft)) return;
    interactionCancelled.current = true;
    cancelAuthPendingIntent();
  };
  const redirectIntent = useRef(false);
  const activeId = useRef<string | null>(null);
  const googleChallenge = useRef<string | null>(null);
  const returnTo = props.returnTo ?? currentReturnToPath();
  const [direct, setDirect] = useState<ReturnType<typeof beginStudioLogin> & ReturnType<typeof directEmail>>();
  const routeCtx = useV2RouteContext({ page: 'studio' });
  const [fallbackEntry] = useState(() => hostedPopupApi && !props.entryId ? newCampaignEntryId() : undefined);
  const entryId = props.entryId ?? fallbackEntry;
  const reported = useRef(false);
  useEffect(() => { reported.current = false; }, [props.open, entryId]);
  const reportPrimaryClick = () => {
    if (reported.current || props.attribution?.signInClickReported || !entryId) return;
    reported.current = true;
    reportEntitlementPrimaryClick(true, props.hookId, entryId, props.attribution, routeCtx);
  };
  const latest = useRef(props);
  latest.current = props;
  const saveForRedirect = useRef<() => void>(() => {});
  const supportsFedCM = !hostedPopupApi && typeof window !== 'undefined' && 'IdentityCredential' in window;
  useLayoutEffect(() => {
    if (props.open && !dialog.current?.open) dialog.current?.showModal();
  }, [props.open]);
  useEffect(() => {
    setEmailExpired(false);
    if (!props.open) { interactionCancelled.current = false; setSavedEmail(''); return; }
    setConfiguration(null);
    setFailed(false);
    setGoogleError(false);
    setGoogleReady(false);
    setEmailStarted(false);
    setRedirecting(false);
    let disposed = false;
    closed.current = false;
    committed.current = false;
    activeId.current = null;
    googleChallenge.current = null;
    clearGuestStudioAutoSubmit();
    if (hostedPopupApi) {
      const attempt = beginStudioLogin({
        returnTo, hookId: props.hookId, entryId, studioId: props.attribution?.studioId, workType: props.attribution?.workType,
        onEmailExpired: () => setEmailExpired(true),
        onExchanging: () => setRedirecting(true),
        beforeRedirect: () => { setRedirecting(true); saveForRedirect.current(); },
        cancel: () => latest.current.onClose(),
        disconnect: () => setRedirecting(false),
        complete: async () => {
          if (closed.current || committed.current) return;
          committed.current = true;
          const current = latest.current;
          // Home composers provide their draft only through the save callback.
          try { preserveDraft(current, returnTo); } catch {
            // fail-open: A draft storage error cannot undo a confirmed session or block the original action.
          }
          if (!interactionCancelled.current) await resumeGameInteraction(current);
          if (!closed.current) (current.onCompleted ?? current.onClose)();
        },
      });
      setDirect({ ...attempt, ...directEmail(attempt) });
      void attempt.providers().then(result => {
        if (attempt.current()) setConfiguration({ ...result, embeddedEmailEnabled: result.providers.includes('email') });
      }).catch(error => {
        if (!attempt.current()) return;
        if (error instanceof ProviderNetworkError) setFailed(true);
        else attempt.fallback();
      });
      return () => { closed.current = true; attempt.abort(); };
    }
    void request<Begin>('begin').then(result => {
      if (disposed) { void request('cancel', {}, result.attemptId).catch(() => undefined); return; }
      activeId.current = result.attemptId ?? null;
      setConfiguration(result);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      closed.current = true;
      redirectIntent.current = false;
      if (!committed.current) {
        if (activeId.current) void request('cancel', {}, activeId.current).catch(() => undefined);
        void completeGoogleAttempt('cancel', googleChallenge.current);
      }
    };
  }, [attemptVersion, props.open, props.hookId, entryId, props.attribution?.studioId, props.attribution?.workType, returnTo]);

  const saveInteraction = () => {
    const pending = props.pendingRedirectDraft;
    const saved = readAuthPendingDraft();
    if (pending && isGameInteraction(pending) && (!saved || isGameInteraction(saved))) {
      saveAuthPendingDraft({ ...pending, returnTo, autoResume: true });
    }
  };
  saveForRedirect.current = () => {
    preserveDraft(props, returnTo);
    if (interactionCancelled.current) cancelAuthPendingIntent();
    else saveInteraction();
  };
  const restart = (address?: string) => {
    if (direct && savedEmail) cancelInteraction();
    setSavedEmail(address ?? '');
    direct?.abort();
    setConfiguration(null);
    setFailed(false);
    setEmailStarted(false);
    setAttemptVersion(value => value + 1);
  };
  const close = () => {
    direct?.abort();
    closed.current = true;
    redirectIntent.current = false;
    if (direct && committed.current) (props.onCompleted ?? props.onClose)();
    else props.onClose();
  };
  const hosted = async () => {
    if (redirectIntent.current || closed.current || committed.current) return;
    preserveDraft(props, returnTo);
    setRedirecting(true);
    redirectIntent.current = true;
    closed.current = true;
    await completeGoogleAttempt('cancel', googleChallenge.current);
    if (!redirectIntent.current) return;
    // Restore only explicit game clicks on a full-page redirect, without replacing
    // a saved authoring draft. In that case the player can repeat the click on return.
    saveInteraction();
    // The hosted login route independently invalidates the embedded and One Tap attempts.
    window.location.assign(publicUrl(buildLoginUrl(returnTo, { hookId: props.hookId, entryId: props.entryId })));
  };
  const authenticated = async (options: { viaGoogle?: boolean } = {}) => {
    if (closed.current || committed.current) return;
    const resumeInteraction = isGameInteraction(props.pendingRedirectDraft) && props.onAuthSuccess;
    // Same-page game interactions use their live callback, not the redirect recovery store.
    preserveDraft(props, returnTo, !resumeInteraction);
    const confirmed = await probeHostedAccountAfterSignIn();
    if (closed.current || committed.current) return;
    if (!confirmed) throw { code: 'AUTH_UNAVAILABLE' };
    committed.current = true;
    if (activeId.current) void request('finish', {}, activeId.current).catch(() => undefined);
    const googleFinished = completeGoogleAttempt('finish', googleChallenge.current);
    // A Google sign-in may restore the AMR browser session only after the account was confirmed.
    if (options.viaGoogle) void googleFinished.then(() => startAmrSessionSync());
    window.dispatchEvent(new Event('motion:account-changed'));
    // Only replay explicit reaction/favorite clicks after account-scoped consumers advance.
    // Creation, remixing, and other authoring callbacks must remain user-initiated.
    if (resumeInteraction) await resumeGameInteraction(props);
    if (closed.current) return;
    (props.onCompleted ?? props.onClose)();
  };
  const transport: EmbeddedAuthFormProps['transport'] = {
    start: async ({ email, locale: language, turnstileToken, resend }) => {
      setEmailStarted(true);
      await completeGoogleAttempt('cancel', googleChallenge.current);
      return request<Start>(resend ? 'resend' : 'start',
        { ...(resend ? {} : { email }), locale: language, ...(turnstileToken ? { turnstileToken } : {}) }, activeId.current!);
    },
    verify: ({ otp }) => request<Verify>('verify', { otp }, activeId.current!),
    complete: ({ password, name }) => request('complete', { password, ...(name ? { name } : {}) }, activeId.current!),
    password: ({ password, turnstileToken }) => request('password', { password, ...(turnstileToken ? { turnstileToken } : {}) }, activeId.current!),
  };
  if (!props.open) return null;
  return <dialog ref={dialog} className="om-dialog om-embedded-auth" data-theme={theme}
    {...directCaptureAttributes}
    data-challenge-required={configuration?.embeddedEmailEnabled && configuration.turnstile.enabled ? true : undefined} aria-label={t('Welcome to OpenDesign')}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="om-embedded-auth-layout">
      <IconButton type="button" variant="ghost" className="om-embedded-auth-close" aria-label={t('Close')} icon={<RemixIcon name="close-line" size={18} />} onClick={close} />
      <div className="om-embedded-auth-form-pane">
        {(!configuration || redirecting) && <div className="om-embedded-auth-heading">
          <h1>{t('Welcome to OpenDesign')}</h1>
        </div>}
        {redirecting && <div className="om-embedded-auth-loading" role="status"><OpenDesignLoadingMark height={28} /><span>{t('Connecting…')}</span></div>}
        {!redirecting && !configuration && !failed && <div className="om-embedded-auth-loading" role="status"><OpenDesignLoadingMark height={28} /><span>{t('Connecting…')}</span></div>}
        {failed && !redirecting && direct && <div className="om-auth-surface">
          <p role="alert">{t('Check your internet connection and try again.')}</p>
          <Button variant="primary" type="button" onClick={() => restart(savedEmail)}>{t('Retry')}</Button>
          <Button variant="ghost" type="button" onClick={direct.fallback}>{t('Go to sign-in page')}</Button>
        </div>}
        {failed && !redirecting && !direct && <>
          <p role="alert">{t('Sign-in failed. Please try again or choose another sign-in method.')}</p>
          <Button variant="primary" type="button" onClick={hosted}>{t('Continue on OpenDesign')}</Button>
        </>}
        {configuration && !redirecting && <EmbeddedAuthForm key={emailExpired ? 'expired' : attemptVersion}
          expired={emailExpired} initialEmail={savedEmail} locale={locale} providers={{
          ...configuration,
          // Match hosted provider order without hiding or inventing configured methods.
          providers: (['google', 'github', 'apple', 'email'] as const).filter(provider =>
            configuration.providers.includes(provider) && (provider !== 'email' || configuration.embeddedEmailEnabled)),
        }} transport={direct?.transport ?? transport}
          theme={theme} compact={!showcaseVisible}
          onAuthenticated={direct?.finish ?? authenticated}
          onEmailStart={direct ? address => {
            cancelInteraction();
            setSavedEmail(address);
            reportPrimaryClick();
          } : undefined}
          onProvider={direct ? provider => {
            reportPrimaryClick();
            setRedirecting(true);
            void direct.popup(provider);
          } : hosted}
          onHostedRecovery={direct?.fallback ?? hosted}
          hostedRecoveryNotice={!configuration.embeddedEmailEnabled && configuration.providers.includes('email') ? t('Email sign-in continues on OpenDesign.') : undefined}
          onRestart={restart}
          termsUrl="https://open-design.ai/terms" privacyUrl="https://open-design.ai/privacy"
          hideGoogleFallback={googleReady && !googleError && !emailStarted}
          renderGoogle={!emailStarted && supportsFedCM && <>
            {!googleError && <div className="om-embedded-auth-google" ref={setGoogleNode} />}
            {googleReady && !googleError && <p className="sr-only">{t('Google may open an account selection or provider window.')}</p>}
            {googleError && <p role="alert">{t('Sign-in failed. Please try again or choose another sign-in method.')}</p>}
          </>} />}
        {configuration?.providers.includes('google') && googleNode && supportsFedCM && !googleError && !emailStarted && !redirecting && <MotionGoogleOneTap
          account={account} accountError={accountError} bfBannerVisible={false} stayOnPage explicitButton={googleNode}
          onChallengeReady={challengeId => { googleChallenge.current = challengeId; }} onButtonReady={() => setGoogleReady(true)}
          refreshAccount={async () => {}} onSuccess={async () => { try { await authenticated({ viaGoogle: true }); } catch { setGoogleError(true); } }}
          onError={() => setGoogleError(true)} locale={locale} />}
      </div>
      {showcaseVisible && <div className="om-embedded-auth-showcase">
        <SignInShowcase />
      </div>}
    </div>
  </dialog>;
}
