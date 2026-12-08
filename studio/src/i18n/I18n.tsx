import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ensureActiveLocaleNamespaces,
  ensureLocaleLoaded,
  ensureLocaleNamespaces,
  getActivatedI18nNamespaces,
  isLocale,
  isLocaleLoaded,
  languages,
  setActiveLocale,
  subscribeLocaleUpdates,
  translate,
  type I18nNamespace,
  type Locale,
  type MessageValues,
} from './messages';
import { pageMetadata } from '../../../packages/design-system/metadata.js';
export {
  languages,
  isLocale,
  isLocaleLoaded,
  ensureLocaleLoaded,
  ensureLocaleNamespaces,
  ensureActiveLocaleNamespaces,
  translate,
  sourceMessage,
} from './messages';
export type { Locale, I18nNamespace, MessageValues, Translate } from './messages';
import { browserLocale, LOCALE_STORAGE_KEY, readLocaleChoice } from './localePreference';
export { LOCALE_STORAGE_KEY, readLocale, readLocaleChoice } from './localePreference';
import { syncDesktopLocale } from '../utils/platformHost';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
function languageTools(locale: Locale) {
  return {
    locale,
    t: (message: string, values?: MessageValues, context?: string) => translate(locale, message, values, context),
    formatDate: (date: number | Date, options?: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(date),
    formatNumber: (number: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(number),
  };
}

// Standalone upstream components keep English unless a product host provides a locale.
const I18nContext = createContext({ ...languageTools('en'), localeExplicit: true, setLocale: (_locale: Locale) => {} });
export const useI18n = () => useContext(I18nContext);

export function I18nProvider({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  const initialChoice = useMemo(
    () => (initialLocale ? { locale: initialLocale, explicit: true } : readLocaleChoice()),
    // Initial mount reads persisted/browser locale once unless initialLocale is supplied.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [locale, updateLocale] = useState<Locale>(initialChoice.locale);
  const [localeExplicit, setLocaleExplicit] = useState<boolean>(initialChoice.explicit);
  const cloudDiskless = useCloudDisklessMode();
  const [loadedVersion, setLoadedVersion] = useState(0);
  const requestSeq = useRef(0);

  useEffect(() => {
    setActiveLocale(locale);
  }, [locale]);

  useEffect(() => subscribeLocaleUpdates(() => {
    setLoadedVersion(version => version + 1);
  }), []);

  const applyLocale = useCallback((next: Locale) => {
    const seq = ++requestSeq.current;
    const requiredNamespaces = getActivatedI18nNamespaces();
    if (isLocaleLoaded(next, requiredNamespaces)) {
      setActiveLocale(next);
      updateLocale(next);
      return;
    }
    // Keep the currently rendered locale painted while the target locale chunks
    // download so switching languages never flashes raw English fallback copy.
    void ensureLocaleNamespaces(next, requiredNamespaces)
      .then(() => {
        if (requestSeq.current !== seq) return;
        setActiveLocale(next);
        updateLocale(next);
        setLoadedVersion(version => version + 1);
      })
      .catch(() => { /* Keep the active locale intact if chunk loading fails. */ });
  }, []);

  const setLocale = useCallback((next: Locale) => {
    if (!isLocale(next)) return;
    try { localStorage.setItem(LOCALE_STORAGE_KEY, next); } catch { /* Switching still works without persistence. */ }
    setLocaleExplicit(true);
    applyLocale(next);
  }, [applyLocale]);

  useEffect(() => {
    const requiredNamespaces = getActivatedI18nNamespaces();
    if (isLocaleLoaded(locale, requiredNamespaces)) return;
    let cancelled = false;
    void ensureLocaleNamespaces(locale, requiredNamespaces)
      .then(() => {
        if (!cancelled) setLoadedVersion(version => version + 1);
      })
      .catch(() => { /* Fallback to English source keys if the initial chunk fails. */ });
    return () => { cancelled = true; };
  }, [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
    syncDesktopLocale(locale);
    const metadata = pageMetadata(locale, cloudDiskless);
    document.title = metadata.title;
    for (const attribute of ['name', 'property'] as const) {
      for (const [key, value] of Object.entries(metadata[attribute])) {
        let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
        if (!element) {
          element = document.createElement('meta');
          element.setAttribute(attribute, key);
          document.head.append(element);
        }
        element.content = value;
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (event.key === LOCALE_STORAGE_KEY || event.key === null) {
        if (isLocale(event.newValue)) {
          setLocaleExplicit(true);
          applyLocale(event.newValue);
        } else {
          const detected = browserLocale();
          setLocaleExplicit(Boolean(detected));
          applyLocale(detected ?? 'zh-CN');
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [locale, applyLocale, cloudDiskless]);

  const value = useMemo(() => ({ ...languageTools(locale), localeExplicit, setLocale }), [locale, localeExplicit, setLocale, loadedVersion]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
