import './signupGrant.css';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { defaultSignupGrantImageModel } from '../../../shared/signup-grant';
import { useI18n } from '../i18n/I18n';
import { startSignupGrantLogin } from './accountLogin';
import { reportEntitlementGateView } from './pageTracking';
import { newTrackingId } from './reporting';
import { signupImageFamilies } from './signupImageFamilies';
import { useSignupGrantOffer } from './useSignupGrantOffer';
import styles from './SidebarLoginBonusCard.module.css';
import { RiArrowRightLine } from 'open-design-ui/icons';

export function SidebarLoginBonusCard({ guest, oneTapSettled, page }: { guest: boolean; oneTapSettled: boolean; page: Parameters<typeof reportEntitlementGateView>[0] }) {
  const { t } = useI18n();
  const offer = useSignupGrantOffer(guest);
  const [entryId] = useState(newTrackingId);
  const showCard = guest && oneTapSettled && Boolean(defaultSignupGrantImageModel(offer));

  useEffect(() => {
    if (showCard) reportEntitlementGateView(page, 'explore_grant_float_card', { entry_id: entryId });
  }, [showCard, entryId, page]);

  if (!showCard) return null;

  const families = signupImageFamilies(offer);

  return (
    <section className={styles.card} aria-label={t('Sign in for ~5 free images')} data-testid="sidebar-login-bonus-card">
      <div className={styles.body}>
        <h3 className={styles.title}>{t('Sign in for ~5 free images')}</h3>
        {families && <p className={styles.subtitle}>{t('Supports {models}', { models: families })}</p>}
      </div>
      <Button variant="plain" type="button" className={styles.cta}
        onClick={() => void startSignupGrantLogin('explore_grant_float_card', page, entryId)}>
        <span>{t('Go to sign in')}</span><RiArrowRightLine size={13} className={styles.ctaArrow} />
      </Button>
    </section>
  );
}
