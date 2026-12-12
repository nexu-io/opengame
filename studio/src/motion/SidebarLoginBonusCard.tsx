import { useState, type MouseEvent } from 'react';
import { Button } from 'open-design-ui/button';
import type { AccountSummary } from '../../../shared/provider-directory';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useAccountSummary } from './AccountSettings';
import type { CreativePage } from './exploreTracking';
import { gatewayRequest } from './gatewayClient';
import { newTrackingId } from './reporting';
import { trackMotion } from './tracking';
import { notifyProvidersChanged } from './useProviderDirectory';
import { hasLiveSignInPerk, signInPerkText } from './signInPerks';
import styles from './SidebarLoginBonusCard.module.css';

/**
 * Home-page floating sign-in perk card (Feishu sign-in modal spec, row 29). Ported from Chen545-ENG's #539; the copy
 * now states the either-or perk from `signInPerks.ts`. Signing in starts in place, so the visitor stays on the page.
 */
export function SidebarLoginBonusCard({
  trackingPage,
  openAccount,
}: {
  trackingPage: CreativePage;
  openAccount: () => void;
}) {
  const { t } = useI18n();
  const { account } = useAccountSummary();
  const [busy, setBusy] = useState(false);

  const signedOut = Boolean(account && account.state !== 'signed-in');
  if (!signedOut || !account || !hasLiveSignInPerk('both')) return null;
  const title = signInPerkText('both', t);

  const authorizing = account?.state === 'authorizing';
  const syncing = Boolean(authorizing && account?.syncing);
  const activationUrl = authorizing && !syncing ? account?.authorizationUrl : undefined;

  async function handleStart(event: MouseEvent) {
    const interactionMethod = event.detail === 0 ? 'keyboard' : 'pointer';
    if (authorizing) {
      if (activationUrl) {
        window.open(activationUrl, '_blank', 'noopener,noreferrer');
      } else {
        openAccount();
      }
      return;
    }
    const entryId = newTrackingId();
    void trackMotion('ui_click', {
      page_name: trackingPage,
      area: 'header',
      element: 'start_sign_in',
      hook_id: 'header_signin',
      entry_id: entryId,
      interaction_method: interactionMethod,
    });
    setBusy(true);
    try {
      const started = await gatewayRequest<AccountSummary>('settings/account/login', 'POST', {
        hookId: 'header_signin',
        entryId,
      });
      notifyProvidersChanged();
      window.dispatchEvent(new Event('motion:account-changed'));
      if (started?.authorizationUrl && started.browserOpened === false) {
        window.open(started.authorizationUrl, '_blank', 'noopener,noreferrer');
      }
      if (started?.errorCode && started.state !== 'authorizing' && started.state !== 'signed-in') {
        openAccount();
      }
    } catch {
      openAccount();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={styles.card}
      aria-label={title}
      data-testid="sidebar-login-bonus-card"
    >
      <div className={styles.body}>
        <h3 className={styles.title}>{title}</h3>
        <p className={styles.subtitle}>
          {t('Pick one after you sign in')}
        </p>
      </div>
      <Button
        variant="plain"
        type="button"
        className={styles.cta}
        disabled={busy || syncing}
        onClick={event => void handleStart(event)}
      >
        <span>{t(syncing ? 'Finishing sign-in' : authorizing ? 'Signing in…' : 'Go to sign in')}</span>
        <RemixIcon name="arrow-right-line" size={13} className={styles.ctaArrow} />
      </Button>
    </section>
  );
}
