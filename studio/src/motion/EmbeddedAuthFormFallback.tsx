import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';

export type AuthProvider = 'email' | 'google' | 'github' | 'apple';
export type AuthProviders = { providers: AuthProvider[]; turnstile: { enabled: boolean; siteKey?: string } };
type AuthFlow = { kind: 'password' | 'register' | 'set_password'; flowId?: string };
export type EmbeddedAuthTransport = {
  start(input: { email: string; locale: string; turnstileToken?: string; flowId?: string }): Promise<AuthFlow>;
  verify(input: { flowId: string; otp: string }): Promise<{ stage: 'profile'; needsName: boolean }>;
  complete(input: { flowId: string; password: string; name?: string }): Promise<unknown>;
  password(input: { email: string; password: string; turnstileToken?: string }): Promise<unknown>;
};
export type EmbeddedAuthFormProps = {
  locale: string;
  providers: AuthProviders;
  transport: EmbeddedAuthTransport;
  onAuthenticated: () => void | Promise<void>;
  onProvider: (provider: Exclude<AuthProvider, 'email'>) => void | Promise<void>;
  onHostedRecovery: () => void;
  onRestart?: () => void;
  termsUrl: string;
  privacyUrl: string;
  renderGoogle?: ReactNode;
  hideGoogleFallback?: boolean;
  redirectProviders?: readonly Exclude<AuthProvider, 'email'>[];
  disabled?: boolean;
};

const messages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Incorrect email or password.',
  INVALID_OTP: 'Incorrect verification code.',
  OTP_RATE_LIMITED: 'Please wait before requesting another code.',
  RATE_LIMITED: 'Too many attempts. Try again later.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Request a new code.',
  EMAIL_FLOW_EXPIRED: 'Your sign-in attempt expired. Start again.',
  EMAIL_FLOW_INVALID: 'Your sign-in attempt expired. Start again.',
  EMAIL_DOMAIN_BLOCKED: 'This email domain is not eligible for sign-in.',
  EMAIL_DELIVERY_UNAVAILABLE: 'Could not send the verification email. Try again later.',
  EMAIL_DELIVERY_REJECTED: 'Could not send the verification email. Try another address.',
  ACCOUNT_BANNED: 'This account is suspended.',
  ACCOUNT_FROZEN: 'This account is frozen.',
  ACCOUNT_CHANGED: 'Your account changed. Start again.',
  PASSWORD_ALREADY_SET: 'A password is already set. Start again.',
};

/**
 * Temporary host-compatible form until AMR publishes @powerformer-internal/auth-ui.
 * Transport and lifecycle props mirror the shared package; the modal owns all navigation.
 */
export function EmbeddedAuthFormFallback(props: EmbeddedAuthFormProps) {
  const { t } = useI18n();
  const [step, setStep] = useState<'email' | 'password' | 'verify' | 'profile'>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [name, setName] = useState('');
  const [flowId, setFlowId] = useState('');
  const [flowKind, setFlowKind] = useState<AuthFlow['kind']>('password');
  const [needsName, setNeedsName] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const [restartRequired, setRestartRequired] = useState(false);
  const run = async (action: () => Promise<void>) => {
    if (busy || props.disabled) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) {
      const detail = failure as { code?: string; status?: number; retryAfterSeconds?: number };
      setError(t(messages[detail.code ?? ''] ?? 'Sign-in failed. Please try again or choose another sign-in method.'));
      if (detail.retryAfterSeconds) setRetryAt(Date.now() + detail.retryAfterSeconds * 1000);
      if (['EMAIL_FLOW_EXPIRED', 'EMAIL_FLOW_INVALID', 'ACCOUNT_CHANGED', 'PASSWORD_ALREADY_SET', 'AUTH_UNAVAILABLE'].includes(detail.code ?? '')) setRestartRequired(true);
    } finally {
      setBusy(false);
      setPassword('');
      setOtp('');
    }
  };
  const start = async (resend = false) => {
    const result = await props.transport.start({ email, locale: props.locale, ...(resend ? { flowId } : {}) });
    setFlowKind(result.kind);
    if (result.kind === 'password') setStep('password');
    else if (result.flowId) { setFlowId(result.flowId); setStep('verify'); }
    else throw { code: 'AUTH_UNAVAILABLE' };
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void run(async () => {
      if (step === 'email') await start();
      else if (step === 'verify') {
        const result = await props.transport.verify({ flowId, otp });
        setNeedsName(result.needsName);
        setStep('profile');
      } else if (step === 'profile') {
        await props.transport.complete({ flowId, password, ...(needsName ? { name } : {}) });
        await props.onAuthenticated();
      } else {
        await props.transport.password({ email, password });
        await props.onAuthenticated();
      }
    });
  };
  const isDisabled = busy || props.disabled || restartRequired;
  const emailEnabled = props.providers.providers.includes('email') && !props.providers.turnstile.enabled;
  const providerLabels: Record<Exclude<AuthProvider, 'email'>, string> = { google: 'Google', github: 'GitHub', apple: 'Apple' };
  return <div className="om-embedded-auth-form">
    {step === 'email' && <>
      {props.providers.providers.includes('google') && props.renderGoogle}
      {(['google', 'github', 'apple'] as const).filter(provider => props.providers.providers.includes(provider) && !(provider === 'google' && props.hideGoogleFallback)).map(provider => (
        <Button key={provider} className="om-auth-control" variant="secondary" type="button" disabled={isDisabled} onClick={() => void props.onProvider(provider)}>
          {t('Continue with')} {providerLabels[provider]}{(props.redirectProviders ?? ['github', 'apple']).includes(provider) && <> · {t('Opens provider page')}</>}
        </Button>
      ))}
      {props.providers.providers.some(provider => provider !== 'email') && <p className="om-muted">{t('Choose a provider on OpenDesign to continue.')}</p>}
    </>}
    {emailEnabled && <form className="om-embedded-auth-form" onSubmit={submit}>
      {step === 'email'
        ? <label>{t('Email')}<input className="om-field om-auth-control" type="email" name="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={isDisabled} /></label>
        : <div className="om-embedded-auth-account"><span>{email}</span><Button variant="ghost" type="button" disabled={isDisabled} onClick={() => { if (props.onRestart) { props.onRestart(); return; } setStep('email'); setFlowId(''); setError(''); setPassword(''); setOtp(''); }}>{t('Change')}</Button></div>}
      {step === 'verify' && <>
        <p>{t('Enter the verification code sent to your email.')}</p>
        <label>{t('Verification code')}<input className="om-field om-auth-control" name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} value={otp} onChange={event => setOtp(event.target.value)} disabled={isDisabled} /></label>
        <Button type="button" variant="ghost" disabled={isDisabled} onClick={() => {
          if (Date.now() < retryAt) { setError(t('Please wait before requesting another code.')); return; }
          void run(() => start(true));
        }}>{t('Resend code')}</Button>
      </>}
      {step === 'profile' && needsName && <label>{t('Your name')}<input className="om-field om-auth-control" name="name" autoComplete="name" required maxLength={128} value={name} onChange={event => setName(event.target.value)} disabled={isDisabled} /></label>}
      {(step === 'password' || step === 'profile') && <>
        <label>{t('Password')}<input className="om-field om-auth-control" type={showPassword ? 'text' : 'password'} name="password" autoComplete={step === 'profile' ? 'new-password' : 'current-password'} required minLength={step === 'profile' ? 8 : 1} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} disabled={isDisabled} /></label>
        <Button type="button" variant="ghost" onClick={() => setShowPassword(value => !value)}>{t(showPassword ? 'Hide password' : 'Show password')}</Button>
      </>}
      {error && <p className="om-embedded-auth-error" role="alert">{error}</p>}
      {restartRequired && <Button type="button" variant="secondary" onClick={props.onRestart}>{t('Start again')}</Button>}
      <Button type="submit" className="om-auth-control" variant="primary" loading={busy} disabled={isDisabled}>
        {t(step === 'profile' ? (flowKind === 'set_password' ? 'Set password' : 'Create account') : step === 'password' ? 'Sign in' : step === 'verify' ? 'Verify' : 'Continue')}
      </Button>
    </form>}
    <Button type="button" variant="ghost" disabled={busy || props.disabled} onClick={props.onHostedRecovery}>{t('Continue on OpenDesign')}</Button>
    <p className="om-muted">{t('By continuing, you agree to the')} <a href={props.termsUrl} target="_blank" rel="noreferrer">{t('Terms of Service')}</a> {t('and')} <a href={props.privacyUrl} target="_blank" rel="noreferrer">{t('Privacy Policy')}</a>.</p>
  </div>;
}
