import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';
import { reportOfferClick, type OfferVisit } from './offerTracking';
import type { useSubscriptionOpener } from './useSubscriptionOpener';
import { RiArrowRightUpLine } from 'open-design-ui/icons';

export function MultimodalUpgradeButton({ subscription, label, visit, onUpgrade, model }: { subscription: ReturnType<typeof useSubscriptionOpener>; label?: string; onUpgrade?: () => void; model?: string; visit?: OfferVisit }) {
  const { t } = useI18n();
  return subscription.link ?? <Button variant="plain" onClick={() => { onUpgrade?.(); void subscription.openSubscription('view_plans', visit && reportOfferClick(visit, 'upgrade', model)); }}>
    {label ?? t('Upgrade to Plus')}<RiArrowRightUpLine size={12} />
  </Button>;
}
