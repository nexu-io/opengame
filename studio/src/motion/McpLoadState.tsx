import { Button } from 'open-design-ui-studio/button';
import { RiErrorWarningLine } from 'open-design-ui-studio/icons';
import { SkeletonBlock } from 'open-design-ui-studio/skeleton';
import { useI18n } from '../i18n/I18n';

export function McpLoading() {
  const { t } = useI18n();
  return <div className="grid gap-3" role="status" aria-label={t('Loading settings…')}>
    <SkeletonBlock width="40%" height={28} />
    <SkeletonBlock width="100%" height={120} />
    <SkeletonBlock width="100%" height={180} />
  </div>;
}

export function McpError({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return <div className="grid justify-items-center gap-3 p-4" role="alert">
    <RiErrorWarningLine size={28} />
    <h2 className="text-(--od-strong)">{t('Could not load settings')}</h2>
    <p className="text-(--od-muted)">{t('Check your connection and try again.')}</p>
    <Button variant="ghost" onClick={retry}>{t('Retry')}</Button>
  </div>;
}
