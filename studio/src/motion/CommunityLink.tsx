import { useI18n } from '../i18n/I18n';
import { Tooltip } from '../components/ui/Tooltip';
import { useV2RouteContext } from '../router/V2RouteContext';
import { trackV2ElementClicked } from './trackingV2';
import discordLogo from './community-discord.svg';

export const discord = { platform: 'Discord', href: 'https://discord.com/invite/M7NnHS9gNa', icon: discordLogo };

export function useCommunityLink() {
  const { t } = useI18n();
  const { platform, href, icon } = discord;
  return { href, icon, platform, label: t('Join OpenMotion on {platform}', { platform }) };
}

export function CommunityLink({ area = 'header' }: { area?: 'header' | 'sidebar' } = {}) {
  const { href, icon, label } = useCommunityLink();
  const routeCtx = useV2RouteContext();
  const reportClick = () => {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area,
        element: 'open_external',
        option_value: 'discord',
        nav_target: 'external',
      },
      { studio: routeCtx.studio, workType: routeCtx.workType },
    );
  };
  return <Tooltip label={label} side="bottom" lines={2}>
    <a className="motion-icon-button motion-community-link" href={href}
      target="_blank" rel="noopener noreferrer" aria-label={label}
      onClick={reportClick}
      onAuxClick={event => { if (event.button === 1) reportClick(); }}>
      <img src={icon} width="16" height="16" alt="" />
    </a>
  </Tooltip>;
}
