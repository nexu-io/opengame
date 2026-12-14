import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { reportOfferClick, type OfferVisit } from './offerTracking';
import type { useSubscriptionOpener } from './useSubscriptionOpener';

export function MultimodalUpgradeButton({ subscription, label, visit, onUpgrade, model }: { subscription: ReturnType<typeof useSubscriptionOpener>; label?: string; onUpgrade?: () => void; model?: string; visit?: OfferVisit }) {
  const { t } = useI18n();
  return subscription.link ?? <Button variant="plain" onClick={() => { onUpgrade?.(); void subscription.openSubscription('view_plans', visit && reportOfferClick(visit, 'upgrade', model)); }}>
    {label ?? t('Upgrade to Plus')}<RemixIcon name="arrow-right-up-line" size={12} />
  </Button>;
}
