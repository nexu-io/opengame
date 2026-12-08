import { Button } from 'open-design-ui/button';
import { defaultSignupGrantImageModel } from '../../../shared/signup-grant';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { openEntitlementModal } from './entitlementModalBus';
import { useSignupGrantOffer } from './useSignupGrantOffer';
import styles from './SidebarLoginBonusCard.module.css';

export function SidebarLoginBonusCard({ guest, oneTapSettled }: { guest: boolean; oneTapSettled: boolean }) {
  const { t } = useI18n();
  const offer = useSignupGrantOffer(guest);
  if (!guest || !oneTapSettled || !defaultSignupGrantImageModel(offer)) return null;

  return (
    <section className={styles.card} aria-label={t('Sign in for free images')} data-testid="sidebar-login-bonus-card">
      <div className={styles.body}><h3 className={styles.title}>{t('Sign in for free images')}</h3></div>
      <Button variant="plain" type="button" className={styles.cta}
        onClick={() => openEntitlementModal({ mode: 'guest', hookId: 'header_signin' })}>
        <span>{t('Go to sign in')}</span><RemixIcon name="arrow-right-line" size={13} className={styles.ctaArrow} />
      </Button>
    </section>
  );
}
