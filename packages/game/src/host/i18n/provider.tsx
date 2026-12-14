import { useLayoutEffect, type ReactNode } from 'react';
import { createI18n } from '@opendesignai/shell-sdk/react';
import type { Locale } from '../../../../../studio/src/i18n/manifest.ts';
import { catalog, ensureLocaleLoaded } from '../../locales/catalog.ts';

const adapters = createI18n(catalog);
let active: Locale = 'en';

function ActiveLocale({ children }: { children: ReactNode }) {
  const { locale } = adapters.useI18n();
  useLayoutEffect(() => {
    active = locale;
    return () => { active = 'en'; };
  }, [locale]);
  return children;
}

export function I18nProvider({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  return <adapters.I18nProvider initialLocale={initialLocale}><ActiveLocale>{children}</ActiveLocale></adapters.I18nProvider>;
}

export const gameI18n = { ...adapters, I18nProvider };
export const useI18n = adapters.useI18n;
export const readLocale = () => active;
export const ensureActiveLocaleNamespaces = () => ensureLocaleLoaded(active);
