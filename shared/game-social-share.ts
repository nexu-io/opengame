/**
 * Multi-platform social share contract for OpenGame games and Creator Profiles,
 * modeled after `nexu-io/open-design` (`packages/contracts/src/api/social-share.ts`).
 */

export type GameSocialShareTargetKind = 'game' | 'creator-profile' | 'page';

export type GameSocialSharePlatform =
  | 'x'
  | 'discord'
  | 'reddit'
  | 'whatsapp'
  | 'facebook'
  | 'telegram'
  | 'weibo'
  | 'xiaohongshu'
  | 'instagram'
  | 'wechat';

export type GameSocialShareMode = 'intent' | 'copy-open';

export interface GameSocialShareRequest {
  kind: GameSocialShareTargetKind;
  url?: string;
  title?: string;
  genre?: string;
  creatorHandle?: string;
  text?: string;
  copyText?: string;
  locale?: string;
}

export interface GameSocialSharePlatformTarget {
  platform: GameSocialSharePlatform;
  mode: GameSocialShareMode;
  shareUrl?: string;
  entryUrl?: string;
}

export interface GameSocialShareResponse {
  kind: GameSocialShareTargetKind;
  locale: string;
  url: string;
  title: string;
  text: string;
  copyText: string;
  platforms: GameSocialSharePlatformTarget[];
}

interface PlatformDescriptor {
  platform: GameSocialSharePlatform;
  mode: GameSocialShareMode;
  entryUrl?: string;
}

const DEFAULT_PLATFORM_ORDER: readonly GameSocialSharePlatform[] = [
  'x',
  'discord',
  'reddit',
  'whatsapp',
  'facebook',
  'telegram',
  'instagram',
  'weibo',
  'xiaohongshu',
  'wechat',
];

const ZH_PLATFORM_ORDER: readonly GameSocialSharePlatform[] = [
  'wechat',
  'xiaohongshu',
  'weibo',
  'x',
  'discord',
  'telegram',
  'whatsapp',
  'reddit',
  'facebook',
  'instagram',
];

const CJK_EAST_PLATFORM_ORDER: readonly GameSocialSharePlatform[] = [
  'x',
  'discord',
  'instagram',
  'telegram',
  'whatsapp',
  'reddit',
  'facebook',
  'wechat',
  'xiaohongshu',
  'weibo',
];

const DESCRIPTOR_BY_PLATFORM: Record<GameSocialSharePlatform, PlatformDescriptor> = {
  x: { platform: 'x', mode: 'intent' },
  discord: { platform: 'discord', mode: 'copy-open', entryUrl: 'https://discord.com/channels/@me' },
  reddit: { platform: 'reddit', mode: 'intent' },
  whatsapp: { platform: 'whatsapp', mode: 'intent' },
  facebook: { platform: 'facebook', mode: 'intent' },
  telegram: { platform: 'telegram', mode: 'intent' },
  weibo: { platform: 'weibo', mode: 'intent' },
  xiaohongshu: { platform: 'xiaohongshu', mode: 'copy-open', entryUrl: 'https://www.xiaohongshu.com/' },
  instagram: { platform: 'instagram', mode: 'copy-open', entryUrl: 'https://www.instagram.com/' },
  wechat: { platform: 'wechat', mode: 'copy-open' },
};

type SupportedShareLang = 'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'ru' | 'es' | 'pt' | 'it' | 'tr';

function cleanText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 1200) : fallback;
}

function cleanOptionalText(value: unknown, maxLength = 80): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function cleanLocale(value: unknown): string {
  if (typeof value !== 'string') return 'en';
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 32) : 'en';
}

function normalizeShareLang(locale: string): SupportedShareLang {
  const lower = locale.toLowerCase();
  if (lower.startsWith('zh')) return 'zh';
  if (lower.startsWith('ja')) return 'ja';
  if (lower.startsWith('ko')) return 'ko';
  if (lower.startsWith('de')) return 'de';
  if (lower.startsWith('fr')) return 'fr';
  if (lower.startsWith('ru')) return 'ru';
  if (lower.startsWith('es')) return 'es';
  if (lower.startsWith('pt')) return 'pt';
  if (lower.startsWith('it')) return 'it';
  if (lower.startsWith('tr')) return 'tr';
  return 'en';
}

export function normalizeSocialShareUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** True when a URL points to a loopback/local-only host unsuitable as a public social share link. */
export function isLocalHostUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost'
      || host === '127.0.0.1'
      || host === '0.0.0.0'
      || host === '::1'
      || host === '[::1]'
      || host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

/** True when a URL is a valid public HTTP(S) URL ready to share and open anywhere. */
export function isPublicShareUrl(value: unknown): boolean {
  const normalized = normalizeSocialShareUrl(value);
  return Boolean(normalized && !isLocalHostUrl(normalized));
}

export function socialSharePlatformsForLocale(locale: string): readonly GameSocialSharePlatform[] {
  const lang = normalizeShareLang(locale);
  if (lang === 'zh') return ZH_PLATFORM_ORDER;
  if (lang === 'ja' || lang === 'ko') return CJK_EAST_PLATFORM_ORDER;
  return DEFAULT_PLATFORM_ORDER;
}

function buildLocalizedShareCopy(args: {
  kind: GameSocialShareTargetKind;
  lang: SupportedShareLang;
  title: string;
  genre: string;
  creatorHandle: string;
}): string {
  const { kind, lang, title, genre, creatorHandle } = args;
  const cleanHandle = creatorHandle.replace(/^@+/, '');
  if (kind === 'creator-profile') {
    const tag = cleanHandle ? ` (@${cleanHandle})` : '';
    const zhTag = cleanHandle ? `（@${cleanHandle}）` : '';
    switch (lang) {
      case 'zh':
        return `来看看我在 OpenGame 的创作者主页「${title}」${zhTag}，点开链接即可浏览并试玩全部游戏：`;
      case 'ja':
        return `OpenGame のクリエイターページ「${title}」${tag}をチェック！リンクを開くと全ゲームをすぐ遊べます：`;
      case 'ko':
        return `OpenGame 크리에이터 프로필 '${title}'${tag}을(를) 확인해 보세요! 링크를 열면 모든 게임을 바로 플레이할 수 있어요:`;
      case 'de':
        return `Entdecke mein OpenGame-Creator-Profil „${title}“${tag} — Link öffnen, Spiele ansehen und direkt spielen:`;
      case 'fr':
        return `Découvre mon profil créateur OpenGame « ${title} »${tag} — ouvre le lien pour parcourir et jouer à ses jeux :`;
      case 'ru':
        return `Посмотри профиль автора ${title}${tag} на OpenGame — открой ссылку, чтобы посмотреть и сыграть во все игры:`;
      case 'es':
        return `Mira el perfil de creador de ${title}${tag} en OpenGame — abre el enlace para ver y jugar sus juegos:`;
      case 'pt':
        return `Confira o perfil de criador de ${title}${tag} no OpenGame — abra o link para ver e jogar os games:`;
      case 'it':
        return `Scopri il profilo creator di ${title}${tag} su OpenGame — apri il link per vedere e provare tutti i giochi:`;
      case 'tr':
        return `OpenGame'deki ${title}${tag} içerik üretici profiline göz at — bağlantıyı açıp tüm oyunları hemen oyna:`;
      default:
        return `Check out ${title}${tag} on OpenGame — open the link to browse and play their games:`;
    }
  }

  if (kind === 'page') {
    switch (lang) {
      case 'zh':
        return `来看看我分享的《${title}》，点开链接即可在线体验：`;
      case 'ja':
        return `『${title}』をチェックしよう！リンクを開くとすぐ見られます：`;
      case 'ko':
        return `'${title}'을(를) 확인해 보세요! 링크를 열면 바로 볼 수 있어요:`;
      case 'de':
        return `Schau dir „${title}“ an — Link öffnen und direkt ansehen:`;
      case 'fr':
        return `Découvre « ${title} » — ouvre le lien pour le consulter en direct :`;
      case 'ru':
        return `Посмотри «${title}» — открой ссылку, чтобы увидеть онлайн:`;
      case 'es':
        return `Mira «${title}» — abre el enlace para verlo al instante:`;
      case 'pt':
        return `Confira "${title}" — abra o link para ver agora:`;
      case 'it':
        return `Scopri "${title}" — apri il link per vederlo subito:`;
      case 'tr':
        return `"${title}" sayfasına göz at — bağlantıyı açıp hemen incele:`;
      default:
        return `Check out "${title}" — open the link to view it live:`;
    }
  }

  switch (lang) {
    case 'zh':
      return genre
        ? `来玩我分享的${genre}游戏《${title}》，点开链接直接开玩：`
        : `快来 OpenGame 试玩《${title}》，点开链接直接开玩：`;
    case 'ja':
      return genre
        ? `OpenGame で${genre}ゲーム『${title}』を遊ぼう！リンクを開くとすぐプレイできます：`
        : `OpenGame で『${title}』を遊ぼう！リンクを開くとすぐプレイできます：`;
    case 'ko':
      return genre
        ? `OpenGame에서 ${genre} 게임 '${title}'을(를) 플레이해 보세요! 링크를 열면 바로 시작됩니다:`
        : `OpenGame에서 '${title}' 게임을 플레이해 보세요! 링크를 열면 바로 시작됩니다:`;
    case 'de':
      return genre
        ? `Spiel „${title}“ (${genre}) auf OpenGame — Link öffnen und direkt losspielen:`
        : `Spiel „${title}“ auf OpenGame — Link öffnen und direkt losspielen:`;
    case 'fr':
      return genre
        ? `Joue à « ${title} » (${genre}) sur OpenGame — ouvre le lien pour lancer la partie :`
        : `Joue à « ${title} » sur OpenGame — ouvre le lien pour lancer la partie :`;
    case 'ru':
      return genre
        ? `Сыграй в «${title}» (${genre}) на OpenGame — открой ссылку и играй сразу:`
        : `Сыграй в «${title}» на OpenGame — открой ссылку и играй сразу:`;
    case 'es':
      return genre
        ? `Juega «${title}» (${genre}) en OpenGame — abre el enlace para empezar al instante:`
        : `Juega «${title}» en OpenGame — abre el enlace para empezar al instante:`;
    case 'pt':
      return genre
        ? `Jogue "${title}" (${genre}) no OpenGame — abra o link para jogar na hora:`
        : `Jogue "${title}" no OpenGame — abra o link para jogar na hora:`;
    case 'it':
      return genre
        ? `Gioca a "${title}" (${genre}) su OpenGame — apri il link e inizia subito:`
        : `Gioca a "${title}" su OpenGame — apri il link e inizia subito:`;
    case 'tr':
      return genre
        ? `OpenGame'de "${title}" (${genre}) oyununu oyna — bağlantıyı açıp hemen başla:`
        : `OpenGame'de "${title}" oyununu oyna — bağlantıyı açıp hemen başla:`;
    default:
      return genre
        ? `Play "${title}" (${genre}) on OpenGame — open the link to jump right in:`
        : `Play "${title}" on OpenGame — open the link to jump right in:`;
  }
}

function query(items: Array<[string, string | undefined]>): string {
  return items
    .filter(([, value]) => value !== undefined && value.length > 0)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value ?? '')}`)
    .join('&');
}

function buildPlatformUrl(
  platform: GameSocialSharePlatform,
  args: { url: string; title: string; text: string; copyText: string },
): string | undefined {
  switch (platform) {
    case 'x':
      return `https://twitter.com/intent/tweet?${query([
        ['text', args.text],
        ['url', args.url],
      ])}`;
    case 'reddit':
      return `https://www.reddit.com/submit?${query([
        ['url', args.url],
        ['title', args.text || args.title],
      ])}`;
    case 'whatsapp':
      return `https://api.whatsapp.com/send?${query([
        ['text', args.copyText],
      ])}`;
    case 'facebook':
      return `https://www.facebook.com/sharer/sharer.php?${query([
        ['u', args.url],
        ['quote', args.text],
      ])}`;
    case 'telegram':
      return `https://t.me/share/url?${query([
        ['url', args.url],
        ['text', args.text],
      ])}`;
    case 'weibo':
      return `https://service.weibo.com/share/share.php?${query([
        ['url', args.url],
        ['title', args.text],
      ])}`;
    case 'discord':
    case 'xiaohongshu':
    case 'instagram':
    case 'wechat':
      return undefined;
  }
  const exhaustive: never = platform;
  return exhaustive;
}

/** Build ready-to-share URLs and copy text for all supported social platforms. */
export function buildGameSocialSharePayload(input: GameSocialShareRequest): GameSocialShareResponse {
  const kind: GameSocialShareTargetKind =
    input.kind === 'creator-profile' || input.kind === 'page' ? input.kind : 'game';
  const locale = cleanLocale(input.locale);
  const lang = normalizeShareLang(locale);
  const url = normalizeSocialShareUrl(input.url) ?? '';
  const fallbackTitle =
    kind === 'creator-profile'
      ? 'OpenGame Creator'
      : kind === 'page'
        ? 'OpenDesign'
        : 'OpenGame';
  const title = cleanText(input.title, fallbackTitle);
  const genre = cleanOptionalText(input.genre);
  const creatorHandle = cleanOptionalText(input.creatorHandle, 48);
  const fallbackText = buildLocalizedShareCopy({ kind, lang, title, genre, creatorHandle });
  const text = cleanText(input.text, fallbackText);
  // Keep the raw URL isolated on its own line so chat apps & browsers parse and open it reliably.
  const copyText = cleanText(input.copyText, url ? `${text}\n${url}` : text);

  const platforms = socialSharePlatformsForLocale(locale).map((platform) => {
    const descriptor = DESCRIPTOR_BY_PLATFORM[platform];
    return {
      platform: descriptor.platform,
      mode: descriptor.mode,
      ...(descriptor.entryUrl ? { entryUrl: descriptor.entryUrl } : {}),
      ...(descriptor.mode === 'intent' && url
        ? {
            shareUrl: buildPlatformUrl(descriptor.platform, {
              url,
              title,
              text,
              copyText,
            })!,
          }
        : {}),
    };
  });

  return {
    kind,
    locale,
    url,
    title,
    text,
    copyText,
    platforms,
  };
}

/** Official third-party social platform brand artwork palette (domain artwork, not UI tokens). */
export const SOCIAL_BRAND_PALETTE = {
  white: '#FFFFFF',
  xBg: '#0B0D11',
  xStroke: '#3F4451',
  discord: '#5865F2',
  reddit: '#FF4500',
  whatsapp: '#25D366',
  facebook: '#1877F2',
  telegram: '#26A5E4',
  instagramStops: ['#FEDA75', '#FA7E1E', '#D62976', '#962FBF', '#4F5BD5'] as const,
  weiboBg: '#E6162D',
  weiboArc: '#FFBE2E',
  weiboInk: '#1F2329',
  xiaohongshu: '#FF2442',
  wechat: '#07C160',
} as const;
