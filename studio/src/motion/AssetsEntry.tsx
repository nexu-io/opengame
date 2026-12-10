import { Button } from 'open-design-ui/button';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { preloadWorkspacePage } from '../router/lazyPages';
import { useRecentGamePlays } from './recentGamePlays';
import type { CreativePage } from './exploreTracking';
import { send } from './reporting';
import { useWorkspaceChrome } from './WorkspaceChromeContext';
import styles from './AssetsEntry.module.css';

/**
 * Top-bar entry to Workspace assets. Its badge and hover summary carry the last-7-day plays of the games the creator
 * shared, read from cached share stats; with no plays it shows the label alone, never a placeholder number.
 */
export function AssetsEntry({ trackingPage }: { trackingPage?: CreativePage }) {
  const { t, formatNumber } = useI18n();
  const { openAssets, assetsOpen } = useWorkspaceChrome();
  const recent = useRecentGamePlays();
  const plays = recent?.last7dPlays ?? 0;
  const description = plays > 0
    ? [
      t('Game plays in the last 7 days: {count}', { count: formatNumber(plays) }),
      recent?.mostPlayed ? t('Most played: {title}', { title: recent.mostPlayed.title }) : '',
    ].filter(Boolean).join(' · ')
    : t('Your games, images, videos and other creations');
  const badge = plays > 0 ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(plays) : null;
  return <Tooltip label={t('My assets')} description={description} side="bottom" wrap>
    <Button
      variant="plain"
      type="button"
      className={styles.trigger}
      aria-current={assetsOpen ? 'page' : undefined}
      aria-label={badge ? `${t('My assets')}, ${t('Game plays in the last 7 days: {count}', { count: formatNumber(plays) })}` : t('My assets')}
      onPointerEnter={() => preloadWorkspacePage('assets')}
      onFocus={() => preloadWorkspacePage('assets')}
      onClick={() => {
        if (trackingPage) send('ui_click', { page_name: trackingPage, area: 'header', element: 'open_assets' });
        openAssets();
      }}
    >
      <RemixIcon name={assetsOpen ? 'folder-open-line' : 'folder-line'} size={14} />
      <span className={styles.label}>{t('My assets')}</span>
      {badge && <span className={styles.badge} aria-hidden="true"><RemixIcon name="bar-chart-line" size={11} />{badge}</span>}
    </Button>
  </Tooltip>;
}
