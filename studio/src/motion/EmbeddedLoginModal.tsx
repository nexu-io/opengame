import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';
import { OpenDesignLoadingMark } from '../components/ui/OpenDesignLoadingMark';
import { buildLoginUrl, probeHostedAccountAfterSignIn, useAccountSummary } from './AccountSettings';
import { clearGuestStudioAutoSubmit, currentReturnToPath, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';
import { EmbeddedAuthFormFallback, type AuthProviders, type EmbeddedAuthTransport } from './EmbeddedAuthFormFallback';
import type { EntitlementPromoModalProps } from './EntitlementPromoModal';
import { MotionGoogleOneTap } from './googleOneTap';
import './EmbeddedLoginModal.css';

type Begin = AuthProviders & { attemptId: string; embeddedEmailEnabled: boolean };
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

export function EmbeddedLoginModal(props: EntitlementPromoModalProps) {
  const { locale, t } = useI18n();
  const { account, error: accountError } = useAccountSummary();
  const dialog = useRef<HTMLDialogElement>(null);
  const [configuration, setConfiguration] = useState<Begin | null>(null);
  const [failed, setFailed] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [attemptVersion, setAttemptVersion] = useState(0);
  const [googleError, setGoogleError] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const [googleNode, setGoogleNode] = useState<HTMLDivElement | null>(null);
  const [emailStarted, setEmailStarted] = useState(false);
  const closed = useRef(false);
  const committed = useRef(false);
  const redirectIntent = useRef(false);
  const activeId = useRef<string | null>(null);
  const googleChallenge = useRef<string | null>(null);
  const returnTo = props.returnTo ?? currentReturnToPath();
  const supportsFedCM = typeof window !== 'undefined' && 'IdentityCredential' in window;
  useLayoutEffect(() => {
    if (props.open && !dialog.current?.open) dialog.current?.showModal();
  }, [props.open]);
  useEffect(() => {
    if (!props.open) return;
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
    void request<Begin>('begin').then(result => {
      if (disposed) { void request('cancel', {}, result.attemptId).catch(() => undefined); return; }
      activeId.current = result.attemptId;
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
  }, [attemptVersion, props.open]);

  const preserveDraft = (saveRedirectIntent = true) => {
    clearGuestStudioAutoSubmit();
    if (saveRedirectIntent && props.pendingRedirectDraft) saveAuthPendingDraft({ ...props.pendingRedirectDraft, returnTo, autoResume: false });
    props.onBeforeAuthRedirect?.();
    const draft = readAuthPendingDraft();
    if (draft?.autoResume) saveAuthPendingDraft({ ...draft, autoResume: false });
  };
  const close = () => {
    closed.current = true;
    redirectIntent.current = false;
    props.onClose();
  };
  const hosted = async () => {
    if (redirecting) return;
    const pending = props.pendingRedirectDraft;
    const gameInteraction = pending?.action === 'game_reaction' || pending?.action === 'game_favorite';
    preserveDraft(!gameInteraction);
    setRedirecting(true);
    redirectIntent.current = true;
    closed.current = true;
    await completeGoogleAttempt('cancel', googleChallenge.current);
    if (!redirectIntent.current) return;
    // Restore only explicit game clicks on a full-page redirect, without replacing
    // a saved authoring draft. In that case the player can repeat the click on return.
    const saved = readAuthPendingDraft();
    if (gameInteraction && (!saved || saved.action === 'game_reaction' || saved.action === 'game_favorite')) {
      saveAuthPendingDraft({ ...pending, returnTo, autoResume: true });
    }
    // The hosted login route independently invalidates the embedded and One Tap attempts.
    window.location.assign(buildLoginUrl(returnTo, { hookId: props.hookId, entryId: props.entryId }));
  };
  const authenticated = async () => {
    if (closed.current || committed.current) return;
    const action = props.pendingRedirectDraft?.action;
    const resumeInteraction = (action === 'game_reaction' || action === 'game_favorite') && props.onAuthSuccess;
    // Same-page game interactions use their live callback, not the redirect recovery store.
    preserveDraft(!resumeInteraction);
    const confirmed = await probeHostedAccountAfterSignIn();
    if (closed.current || committed.current) return;
    if (!confirmed) throw { code: 'AUTH_UNAVAILABLE' };
    committed.current = true;
    if (activeId.current) void request('finish', {}, activeId.current).catch(() => undefined);
    void completeGoogleAttempt('finish', googleChallenge.current);
    window.dispatchEvent(new Event('motion:account-changed'));
    // Only replay explicit reaction/favorite clicks after account-scoped consumers advance.
    // Creation, remixing, and other authoring callbacks must remain user-initiated.
    if (resumeInteraction) {
      try { await resumeInteraction(); } catch { /* The interaction owns its error feedback. */ }
    }
    if (closed.current) return;
    (props.onCompleted ?? props.onClose)();
  };
  const transport: EmbeddedAuthTransport = {
    start: async ({ email, locale: language, turnstileToken, flowId }) => {
      setEmailStarted(true);
      await completeGoogleAttempt('cancel', googleChallenge.current);
      const result = await request<Start>(flowId ? 'resend' : 'start',
        { ...(flowId ? {} : { email }), locale: language, ...(turnstileToken ? { turnstileToken } : {}) }, activeId.current!);
      return { ...result, ...(result.kind === 'password' ? {} : { flowId: activeId.current! }) };
    },
    verify: ({ otp }) => request<Verify>('verify', { otp }, activeId.current!),
    complete: ({ password, name }) => request('complete', { password, ...(name ? { name } : {}) }, activeId.current!),
    password: ({ password, turnstileToken }) => request('password', { password, ...(turnstileToken ? { turnstileToken } : {}) }, activeId.current!),
  };
  if (!props.open) return null;
  return <dialog ref={dialog} className="om-dialog om-embedded-auth" aria-labelledby="om-embedded-auth-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="om-embedded-auth-heading">
      <Button type="button" variant="ghost" className="om-embedded-auth-close" aria-label={t('Close')} onClick={close}>×</Button>
      <h1 id="om-embedded-auth-title">{t('Welcome to OpenDesign')}</h1>
      <p className="om-muted">{t('Turn your ideas into designs.')}</p>
    </div>
    {redirecting && <div className="om-embedded-auth-loading" role="status"><OpenDesignLoadingMark height={28} /><span>{t('Connecting…')}</span></div>}
    {!redirecting && !configuration && !failed && <div className="om-embedded-auth-loading" role="status"><OpenDesignLoadingMark height={28} /><span>{t('Connecting…')}</span></div>}
    {failed && !redirecting && <>
      <p role="alert">{t('Sign-in failed. Please try again or choose another sign-in method.')}</p>
      <Button variant="primary" type="button" onClick={hosted}>{t('Continue on OpenDesign')}</Button>
    </>}
    {configuration && !redirecting && !configuration.embeddedEmailEnabled && configuration.providers.includes('email') && <p className="om-muted">{t('Email sign-in continues on OpenDesign.')}</p>}
    {configuration && !redirecting && <EmbeddedAuthFormFallback key={attemptVersion} locale={locale} providers={{
      ...configuration,
      providers: configuration.embeddedEmailEnabled ? configuration.providers : configuration.providers.filter(provider => provider !== 'email'),
    }} transport={transport}
      onAuthenticated={authenticated} onProvider={hosted} onHostedRecovery={hosted}
      onRestart={() => { setConfiguration(null); setFailed(false); setEmailStarted(false); setAttemptVersion(value => value + 1); }}
      redirectProviders={['google', 'github', 'apple']} termsUrl="https://open-design.ai/terms" privacyUrl="https://open-design.ai/privacy"
      hideGoogleFallback={googleReady && !googleError && !emailStarted}
      renderGoogle={!emailStarted && supportsFedCM && <>
        {!googleError && <div className="om-embedded-auth-google" ref={setGoogleNode} />}
        {googleReady && !googleError && <p className="om-muted">{t('Google may open an account selection or provider window.')}</p>}
        {googleError && <p role="alert">{t('Sign-in failed. Please try again or choose another sign-in method.')}</p>}
      </>} />}
    {configuration?.providers.includes('google') && googleNode && supportsFedCM && !googleError && !emailStarted && !redirecting && <MotionGoogleOneTap
      account={account} accountError={accountError} bfBannerVisible={false} stayOnPage explicitButton={googleNode}
      onChallengeReady={challengeId => { googleChallenge.current = challengeId; }} onButtonReady={() => setGoogleReady(true)}
      refreshAccount={async () => {}} onSuccess={async () => { try { await authenticated(); } catch { setGoogleError(true); } }}
      onError={() => setGoogleError(true)} locale={locale} />}
  </dialog>;
}
