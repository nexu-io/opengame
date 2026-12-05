import { useId } from 'react';
import { SOCIAL_BRAND_PALETTE, type GameSocialSharePlatform } from '../../../../shared/game-social-share';

const XIAOHONGSHU_PATH =
  'M22.405 9.879c.002.016.01.02.07.019h.725a.797.797 0 0 0 .78-.972.794.794 0 0 0-.884-.618.795.795 0 0 0-.692.794c0 .101-.002.666.001.777zm-11.509 4.808c-.203.001-1.353.004-1.685.003a2.528 2.528 0 0 1-.766-.126.025.025 0 0 0-.03.014L7.7 16.127a.025.025 0 0 0 .01.032c.111.06.336.124.495.124.66.01 1.32.002 1.981 0 .01 0 .02-.006.023-.015l.712-1.545a.025.025 0 0 0-.024-.036zM.477 9.91c-.071 0-.076.002-.076.01a.834.834 0 0 0-.01.08c-.027.397-.038.495-.234 3.06-.012.24-.034.389-.135.607-.026.057-.033.042.003.112.046.092.681 1.523.787 1.74.008.015.011.02.017.02.008 0 .033-.026.047-.044.147-.187.268-.391.371-.606.306-.635.44-1.325.486-1.706.014-.11.021-.22.03-.33l.204-2.616.022-.293c.003-.029 0-.033-.03-.034zm7.203 3.757a1.427 1.427 0 0 1-.135-.607c-.004-.084-.031-.39-.235-3.06a.443.443 0 0 0-.01-.082c-.004-.011-.052-.008-.076-.008h-1.48c-.03.001-.034.005-.03.034l.021.293c.076.982.153 1.964.233 2.946.05.4.186 1.085.487 1.706.103.215.223.419.37.606.015.018.037.051.048.049.02-.003.742-1.642.804-1.765.036-.07.03-.055.003-.112zm3.861-.913h-.872a.126.126 0 0 1-.116-.178l1.178-2.625a.025.025 0 0 0-.023-.035l-1.318-.003a.148.148 0 0 1-.135-.21l.876-1.954a.025.025 0 0 0-.023-.035h-1.56c-.01 0-.02.006-.024.015l-.926 2.068c-.085.169-.314.634-.399.938a.534.534 0 0 0-.02.191.46.46 0 0 0 .23.378.981.981 0 0 0 .46.119h.59c.041 0-.688 1.482-.834 1.972a.53.53 0 0 0-.023.172.465.465 0 0 0 .23.398c.15.092.342.12.475.12l1.66-.001c.01 0 .02-.006.023-.015l.575-1.28a.025.025 0 0 0-.024-.035zm-6.93-4.937H3.1a.032.032 0 0 0-.034.033c0 1.048-.01 2.795-.01 6.829 0 .288-.269.262-.28.262h-.74c-.04.001-.044.004-.04.047.001.037.465 1.064.555 1.263.01.02.03.033.051.033.157.003.767.009.938-.014.153-.02.3-.06.438-.132.3-.156.49-.419.595-.765.052-.172.075-.353.075-.533.002-2.33 0-4.66-.007-6.991a.032.032 0 0 0-.032-.032zm11.784 6.896c0-.014-.01-.021-.024-.022h-1.465c-.048-.001-.049-.002-.05-.049v-4.66c0-.072-.005-.07.07-.07h.863c.08 0 .075.004.075-.074V8.393c0-.082.006-.076-.08-.076h-3.5c-.064 0-.075-.006-.075.073v1.445c0 .083-.006.077.08.077h.854c.075 0 .07-.004.07.07v4.624c0 .095.008.084-.085.084-.37 0-1.11-.002-1.304 0-.048.001-.06.03-.06.03l-.697 1.519s-.014.025-.008.036c.006.01.013.008.058.008 1.748.003 3.495.002 5.243.002.03-.001.034-.006.035-.033v-1.539zm4.177-3.43c0 .013-.007.023-.02.024-.346.006-.692.004-1.037.004-.014-.002-.022-.01-.022-.024-.005-.434-.007-.869-.01-1.303 0-.072-.006-.071.07-.07l.733-.003c.041 0 .081.002.12.015.093.025.16.107.165.204.006.431.002 1.153.001 1.153zm2.67.244a1.953 1.953 0 0 0-.883-.222h-.18c-.04-.001-.04-.003-.042-.04V10.21c0-.132-.007-.263-.025-.394a1.823 1.823 0 0 0-.153-.53 1.533 1.533 0 0 0-.677-.71 2.167 2.167 0 0 0-1-.258c-.153-.003-.567 0-.72 0-.07 0-.068.004-.068-.065V7.76c0-.031-.01-.041-.046-.039H17.93s-.016 0-.023.007c-.006.006-.008.012-.008.023v.546c-.008.036-.057.015-.082.022h-.95c-.022.002-.028.008-.03.032v1.481c0 .09-.004.082.082.082h.913c.082 0 .072.128.072.128V11.19s.003.117-.06.117h-1.482c-.068 0-.06.082-.06.082v1.445s-.01.068.064.068h1.457c.082 0 .076-.006.076.079v3.225c0 .088-.007.081.082.081h1.43c.09 0 .082.007.082-.08v-3.27c0-.029.006-.035.033-.035l2.323-.003c.098 0 .191.02.28.061a.46.46 0 0 1 .274.407c.008.395.003.79.003 1.185 0 .259-.107.367-.33.367h-1.218c-.023.002-.029.008-.028.033.184.437.374.871.57 1.303a.045.045 0 0 0 .04.026c.17.005.34.002.51.003.15-.002.517.004.666-.01a2.03 2.03 0 0 0 .408-.075c.59-.18.975-.698.976-1.313v-1.981c0-.128-.01-.254-.034-.38 0 .078-.029-.641-.724-.998z';

/**
 * Full-color brand app icons for every social share platform.
 * Brand palette colors live intentionally inside self-contained SVG artwork rather than UI CSS tokens.
 */
export function GameSocialPlatformIcon({
  platform,
  size = 36,
}: {
  platform: GameSocialSharePlatform;
  size?: number;
}) {
  const igGradId = useId();
  const c = SOCIAL_BRAND_PALETTE;
  switch (platform) {
    case 'x':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect x="0.5" y="0.5" width="35" height="35" rx="10" fill={c.xBg} stroke={c.xStroke} strokeOpacity="0.5" />
          <g transform="translate(8.5 8.5) scale(0.79)">
            <path
              fill={c.white}
              d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"
            />
          </g>
        </svg>
      );
    case 'discord':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.discord} />
          <g transform="translate(7.5 7.5) scale(0.875)">
            <path
              fill={c.white}
              d="M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 0 0-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 0 0-4.8 0c-.14-.34-.35-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.01.06.02.09.01 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02zM8.52 14.91c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.84 2.12-1.89 2.12zm6.97 0c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.83 2.12-1.89 2.12z"
            />
          </g>
        </svg>
      );
    case 'reddit':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.reddit} />
          {/* Antenna */}
          <path d="M18 14.2 19.6 9.3l3.9.9" fill="none" stroke={c.white} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="24.4" cy="10.4" r="1.8" fill={c.white} />
          {/* Ears */}
          <circle cx="10.2" cy="17.8" r="2.2" fill={c.white} />
          <circle cx="25.8" cy="17.8" r="2.2" fill={c.white} />
          {/* Head */}
          <ellipse cx="18" cy="19.8" rx="8.6" ry="6.2" fill={c.white} />
          {/* Eyes & Smile */}
          <circle cx="14.7" cy="18.9" r="1.45" fill={c.reddit} />
          <circle cx="21.3" cy="18.9" r="1.45" fill={c.reddit} />
          <path d="M14.6 22.2c1.1 1.1 5.7 1.1 6.8 0" fill="none" stroke={c.reddit} strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'whatsapp':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.whatsapp} />
          <g transform="translate(7.2 7.2) scale(0.9)">
            <path
              fill={c.white}
              d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.2 14.1c-.2.6-1.2 1.1-1.7 1.2-.5.1-1.1.1-1.8-.1a14 14 0 0 1-5.9-5.1c-.7-.9-.9-1.8-.9-2.4s.4-1.3.7-1.6c.2-.2.5-.3.7-.3h.5c.2 0 .4.1.5.4l.7 1.7c.1.2 0 .4-.1.5l-.4.5c-.1.1-.2.3-.1.5.4.8 1.3 1.7 2.2 2.1.2.1.4.1.5-.1l.6-.7c.2-.2.4-.2.6-.1l1.6.8c.2.1.4.2.4.4s0 .8-.2 1.4z"
            />
          </g>
        </svg>
      );
    case 'facebook':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.facebook} />
          <path
            fill={c.white}
            d="M20.2 19.6h3.2l1.1-4.3h-4.3v-2.4c0-1.3.5-2.1 2.2-2.1h2.2V7c-.5-.1-1.9-.2-3.5-.2-3.6 0-5.9 2.1-5.9 6v2.5H11.5v4.3h3.7V30h5z"
          />
        </svg>
      );
    case 'telegram':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.telegram} />
          <path
            fill={c.white}
            d="M26.5 9.8 8.3 16.9c-1.2.5-1.2 1.2-.2 1.5l4.6 1.5 10.7-6.7c.5-.3 1-.1.6.2l-8.7 7.9-.3 4.7c.5 0 .7-.2 1-.5l2.2-2.1 4.6 3.4c.8.5 1.4.2 1.6-.8l2.9-13.7c.3-1.2-.5-1.8-1.4-1.3z"
          />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <defs>
            <linearGradient id={igGradId} x1="0" y1="36" x2="36" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={c.instagramStops[0]} />
              <stop offset="28%" stopColor={c.instagramStops[1]} />
              <stop offset="56%" stopColor={c.instagramStops[2]} />
              <stop offset="80%" stopColor={c.instagramStops[3]} />
              <stop offset="100%" stopColor={c.instagramStops[4]} />
            </linearGradient>
          </defs>
          <rect width="36" height="36" rx="10" fill={`url(#${igGradId})`} />
          <rect x="8.5" y="8.5" width="19" height="19" rx="5.5" fill="none" stroke={c.white} strokeWidth="2.1" />
          <circle cx="18" cy="18" r="4.3" fill="none" stroke={c.white} strokeWidth="2.1" />
          <circle cx="23.4" cy="12.6" r="1.35" fill={c.white} />
        </svg>
      );
    case 'weibo':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.weiboBg} />
          {/* Golden broadcast arcs */}
          <path d="M22.2 9.4a6.2 6.2 0 0 1 5.6 5.6" fill="none" stroke={c.weiboArc} strokeWidth="1.8" strokeLinecap="round" />
          <path d="M22.3 12.1a3.6 3.6 0 0 1 3.2 3.2" fill="none" stroke={c.weiboArc} strokeWidth="1.8" strokeLinecap="round" />
          {/* Main Weibo silhouette */}
          <path
            fill={c.white}
            d="M15.8 27.6c-4.8 0-8.6-2.4-8.6-5.7 0-1.9 1.3-4.2 3.5-6.2 2.9-2.6 6-3.7 7-2.6.4.4.4 1.3.1 2.2-.1.3.2.4.4.3 1.3-.5 2.7-.6 3.4 0 .6.5.5 1.4.2 2.2-.1.2.1.4.3.5 1.6.6 2.7 1.8 2.7 3.4 0 3.3-4.1 5.9-9 5.9z"
          />
          {/* Eye inside */}
          <ellipse cx="15.2" cy="22.1" rx="4.1" ry="2.9" fill={c.weiboInk} />
          <circle cx="14.3" cy="21.5" r="1.15" fill={c.white} />
          <circle cx="16.4" cy="22.8" r="0.55" fill={c.white} />
        </svg>
      );
    case 'xiaohongshu':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.xiaohongshu} />
          <g transform="translate(5.5 5.5) scale(1.04)">
            <path fill={c.white} d={XIAOHONGSHU_PATH} />
          </g>
        </svg>
      );
    case 'wechat':
      return (
        <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true">
          <rect width="36" height="36" rx="10" fill={c.wechat} />
          {/* Back bubble */}
          <path
            fill={c.white}
            d="M15.4 9.2c-4.7 0-8.4 3-8.4 6.8 0 2.1 1.2 4 3.2 5.3l-.8 2.5 2.9-1.4c1 .3 2 .4 3.1.4 4.7 0 8.4-3 8.4-6.8s-3.7-6.8-8.4-6.8z"
          />
          {/* Eyes in back bubble */}
          <circle cx="12.5" cy="14.6" r="1.05" fill={c.wechat} />
          <circle cx="18.1" cy="14.6" r="1.05" fill={c.wechat} />
          {/* Front bubble */}
          <path
            fill={c.white}
            stroke={c.wechat}
            strokeWidth="1.2"
            d="M22.2 15.2c-3.9 0-7 2.5-7 5.7 0 3.1 3.1 5.7 7 5.7.9 0 1.7-.1 2.5-.4l2.4 1.2-.6-2.1c1.6-1 2.7-2.6 2.7-4.4 0-3.2-3.1-5.7-7-5.7z"
          />
          {/* Eyes in front bubble */}
          <circle cx="20.1" cy="19.9" r="0.9" fill={c.wechat} />
          <circle cx="24.3" cy="19.9" r="0.9" fill={c.wechat} />
        </svg>
      );
  }
}
