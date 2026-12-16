import { Tooltip } from "../components/ui/Tooltip";
import { useState } from 'react';
import { GitHubMark } from '../../../packages/design-system/react/GitHubMark';
import { useVisibilityPolling } from '../hooks/useVisibilityPolling';
import { useI18n } from '../i18n/I18n';
import { useV2RouteContext } from '../router/V2RouteContext';
import { OPENDESIGN_GITHUB_REPOSITORY, peekRepositoryStars, readRepositoryStars, STARS_REFRESH_MS } from './githubRepository';
import { trackV2ElementClicked } from './trackingV2';
import styles from './GitHubLink.module.css';

export function GitHubLink({ className = '', area = 'header' }: { className?: string; area?: 'header' | 'sidebar' } = {}) {
  const { t, formatNumber } = useI18n();
  const routeCtx = useV2RouteContext();
  const [stars, setStars] = useState<number | null>(peekRepositoryStars);
  useVisibilityPolling(
    async (signal) => {
      const value = await readRepositoryStars();
      if (!signal.aborted && value !== null) setStars(value);
    },
    { intervalMs: STARS_REFRESH_MS },
  );
  const count = stars === null ? null : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(stars);
  const repositoryLabel = t('OpenDesign on GitHub');
  const label = stars === null ? repositoryLabel : `${repositoryLabel}, ${t('{count} GitHub stars', { count: formatNumber(stars) })}`;
  const reportClick = () => {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area,
        element: 'open_external',
        option_value: 'github',
        nav_target: 'external',
      },
      { studio: routeCtx.studio, workType: routeCtx.workType },
    );
  };
  return <Tooltip label={t('Star us on GitHub')} side="bottom"><a className={`${styles.link} motion-github-link ${className}`} href={OPENDESIGN_GITHUB_REPOSITORY} target="_blank" rel="noopener noreferrer"
    aria-label={label}
    onClick={reportClick}
    onAuxClick={event => { if (event.button === 1) reportClick(); }}>
    <GitHubMark />{count !== null && <span className={styles.count} aria-hidden="true">{count}</span>}
  </a></Tooltip>;
}
