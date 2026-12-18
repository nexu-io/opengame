/**
 * OpenDesign website links shared by the Studio footer, top bars and the server.
 *
 * The server injects the website origin for each environment (Test points at its own website),
 * so tracked Studio code never hard-codes a deployment host besides the production default.
 */
const DEFAULT_OPEN_DESIGN_SITE_ORIGIN = 'https://open-design.ai';

/** `<meta name>` the cloud HTML uses to declare the website origin. */
export const OPEN_DESIGN_SITE_ORIGIN_META = 'opendesign-site-origin';

/** Website path prefix per Studio locale. English is served from the root. */
const SITE_LOCALE_PREFIX: Readonly<Record<string, string>> = {
  'zh-CN': '/zh',
  ja: '/ja',
  ko: '/ko',
  de: '/de',
  fr: '/fr',
  ru: '/ru',
  es: '/es',
  'pt-BR': '/pt-br',
  it: '/it',
  tr: '/tr',
};

/** Accepts only a bare http(s) origin; anything else falls back to the production website. */
export function normalizeOpenDesignSiteOrigin(value: string | null | undefined): string {
  if (!value) return DEFAULT_OPEN_DESIGN_SITE_ORIGIN;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_OPEN_DESIGN_SITE_ORIGIN;
    if (url.username || url.password) return DEFAULT_OPEN_DESIGN_SITE_ORIGIN;
    return url.origin;
  } catch {
    return DEFAULT_OPEN_DESIGN_SITE_ORIGIN;
  }
}

/** Website URL for `path` (starting with `/`) in the website language matching `locale`. */
export function buildOpenDesignSiteUrl(origin: string, locale: string, path: string): string {
  return `${normalizeOpenDesignSiteOrigin(origin)}${SITE_LOCALE_PREFIX[locale] ?? ''}${path}`;
}

/**
 * Cloud HTML tag declaring the website origin: the configured website, otherwise the origin of the
 * environment's web console, so Test links to its own website.
 */
export function openDesignSiteOriginMeta(config: { APP_SITE_ORIGIN?: string; OPENDESIGN_CONSOLE_URL?: string }): string {
  const origin = normalizeOpenDesignSiteOrigin(config.APP_SITE_ORIGIN ?? config.OPENDESIGN_CONSOLE_URL);
  return `<meta name="${OPEN_DESIGN_SITE_ORIGIN_META}" content="${origin}">`;
}
