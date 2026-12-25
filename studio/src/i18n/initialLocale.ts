import { matchStudioLocale } from '../../../packages/design-system/metadata.js';
import { isLocale, type Locale } from './manifest';

export const LOCALE_STORAGE_KEY = 'motion.studio.locale';
export const LANDING_LOCALE_STORAGE_KEY = 'od.preferredLocale';
export const LANDING_LOCALE_QUERY_PARAM = 'od_locale';
export const LEGACY_LOCALE_QUERY_PARAM = 'locale';

const STUDIO_TO_LANDING_LOCALE = {
  en: 'en',
  'zh-CN': 'zh',
  ja: 'ja',
  ko: 'ko',
  de: 'de',
  fr: 'fr',
  ru: 'ru',
  es: 'es',
  'pt-BR': 'pt-br',
  it: 'it',
  tr: 'tr',
} as const satisfies Record<Locale, string>;

type LandingLocale = typeof STUDIO_TO_LANDING_LOCALE[Locale];

const LANDING_TO_STUDIO_LOCALE: Readonly<Record<LandingLocale, Locale>> = {
  en: 'en',
  zh: 'zh-CN',
  ja: 'ja',
  ko: 'ko',
  de: 'de',
  fr: 'fr',
  ru: 'ru',
  es: 'es',
  'pt-br': 'pt-BR',
  it: 'it',
  tr: 'tr',
};

export function studioLocaleToLandingLocale(locale: Locale): LandingLocale {
  return STUDIO_TO_LANDING_LOCALE[locale];
}

export function landingLocaleToStudioLocale(value: string | null | undefined): Locale | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.toLowerCase().replaceAll('_', '-');
  if (Object.hasOwn(LANDING_TO_STUDIO_LOCALE, normalized)) {
    return LANDING_TO_STUDIO_LOCALE[normalized as LandingLocale];
  }
  // Accept standard BCP-47 variants emitted by handoff links or legacy storage
  // (e.g. zh-CN, zh-Hans, zh-TW, en-US, ja-JP, pt-BR, pt), matching od-landing's normalizeLocale.
  const primary = normalized.split('-')[0];
  if (primary === 'pt') return 'pt-BR';
  if (Object.hasOwn(LANDING_TO_STUDIO_LOCALE, primary)) {
    return LANDING_TO_STUDIO_LOCALE[primary as LandingLocale];
  }
  return undefined;
}

function browserLocale(): Locale | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  const match = matchStudioLocale(preferred);
  return isLocale(match) ? match : undefined;
}

function readStorageItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch { /* Private browsing can deny storage. */ }
  return null;
}

export function readQueryLocale(): Locale | undefined {
  const search = typeof location !== 'undefined' ? location.search : '';
  if (!search) return undefined;
  try {
    const params = new URLSearchParams(search);
    return (
      landingLocaleToStudioLocale(params.get(LANDING_LOCALE_QUERY_PARAM))
      ?? landingLocaleToStudioLocale(params.get(LEGACY_LOCALE_QUERY_PARAM))
    );
  } catch {
    return undefined;
  }
}

export function readSavedLandingLocale(): Locale | undefined {
  return landingLocaleToStudioLocale(readStorageItem(LANDING_LOCALE_STORAGE_KEY));
}

export function readSavedStudioLocale(): Locale | undefined {
  const saved = readStorageItem(LOCALE_STORAGE_KEY);
  return isLocale(saved) ? saved : undefined;
}

export function resolveLocaleChoice(saved: string | null, cloud: boolean): { locale: Locale; explicit: boolean } {
  if (isLocale(saved)) return { locale: saved, explicit: true };
  const detected = browserLocale();
  const locale: Locale = detected ?? (cloud ? 'en' : 'zh-CN');
  return { locale, explicit: Boolean(detected) };
}

export function readInitialLocaleChoice(cloud: boolean): { locale: Locale; explicit: boolean } {
  const query = readQueryLocale();
  if (query) return { locale: query, explicit: true };
  // Studio writes both `motion.studio.locale` and `od.preferredLocale` together on every switch,
  // whereas open-design.ai only updates `od.preferredLocale`. When both exist and differ,
  // `od.preferredLocale` carries the more recent landing-site switch.
  const landing = readSavedLandingLocale();
  if (landing) return { locale: landing, explicit: true };
  return resolveLocaleChoice(readStorageItem(LOCALE_STORAGE_KEY), cloud);
}
