import {
  buildOpenDesignSiteUrl,
  normalizeOpenDesignSiteOrigin,
  OPEN_DESIGN_SITE_ORIGIN_META,
} from '../../../shared/open-design-site';

/** Website origin declared by the serving cloud HTML, or the production website elsewhere (desktop, local). */
function openDesignSiteOrigin(): string {
  const declared = typeof document === 'undefined'
    ? null
    : document.head?.querySelector<HTMLMetaElement>(`meta[name="${OPEN_DESIGN_SITE_ORIGIN_META}"]`)?.content;
  return normalizeOpenDesignSiteOrigin(declared);
}

/** Website URL for `path` in the website language matching the Studio locale. */
export function openDesignSiteUrl(locale: string, path: string): string {
  return buildOpenDesignSiteUrl(openDesignSiteOrigin(), locale, path);
}
