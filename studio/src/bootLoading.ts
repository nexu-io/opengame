import { mountOpenDesignLoading } from '../../packages/design-system/loading';
import loadingUi from './i18n/loading-ui.json';
import { isLocale, languages, type Locale } from './i18n/manifest';

const LOCALE_STORAGE_KEY = 'motion.studio.locale';
const DEFAULT_LOADING_MESSAGE = 'Make game great again';

function resolveBootLocale(): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // Private browsing can deny storage.
  }
  if (typeof navigator !== 'undefined') {
    const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const value of preferred) {
      if (!value) continue;
      const normalized = value.replaceAll('_', '-').toLowerCase();
      const exact = languages.find(language => language.locale.toLowerCase() === normalized);
      if (exact) return exact.locale;
      const primary = normalized.split('-')[0];
      const match = languages.find(language => language.locale.toLowerCase().split('-')[0] === primary);
      if (match) return match.locale;
    }
  }
  return 'zh-CN';
}

export function resolveBootLoadingLabel(locale: Locale = resolveBootLocale()): string {
  if (locale === 'en') return DEFAULT_LOADING_MESSAGE;
  return loadingUi[locale]?.[DEFAULT_LOADING_MESSAGE] ?? DEFAULT_LOADING_MESSAGE;
}

// Mount the OpenDesign pixel-scan startup animation immediately on the pre-JS
// shell mark while the main Studio bundle is still downloading, and dispose it
// as soon as React replaces #root.
const root = document.getElementById('root');
const mark = root?.querySelector<HTMLElement>('.motion-loading > .motion-loading-mark');
const label = root?.querySelector<HTMLElement>('.motion-loading > .motion-loading-label');

if (label) {
  label.textContent = resolveBootLoadingLabel();
}

if (root && mark) {
  const dispose = mountOpenDesignLoading(mark);
  const observer = new MutationObserver(() => {
    if (!mark.isConnected) {
      observer.disconnect();
      dispose();
    }
  });
  observer.observe(root, { childList: true, subtree: true });
}
