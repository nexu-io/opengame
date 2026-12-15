import { loaders, metadata } from 'virtual:game-locale/catalog';
import type { Locale, Message, MessageValues } from '../../../../studio/src/i18n/manifest.ts';
import { languages } from '../host/i18n/manifest.ts';

const known = new Set(metadata.known);
const dictionaries = new Map<Locale, Record<string, Message>>();
const reverse = new Map<Locale, Map<string, string>>();
const pending = new Map<Locale, Promise<void>>();
const plurals = new Map(languages.map(({ locale }) => [locale, new Intl.PluralRules(locale)]));
export const isKnownMessage = (key: string) => known.has(key);
export const isLocaleLoaded = (locale: Locale) => locale === 'en' || dictionaries.has(locale);

// Each language is a single lazy chunk containing the workspace's selected namespaces.
export function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (locale === 'en' || dictionaries.has(locale)) return Promise.resolve();
  const current = pending.get(locale);
  if (current) return current;
  const task = loaders[locale]().then(({ default: dictionary }) => {
    const index = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
      for (const text of typeof value === 'string' ? [value] : Object.values(value)) {
        if (text) index.set(text, key);
      }
    }
    reverse.set(locale, index);
    dictionaries.set(locale, dictionary);
  }).finally(() => pending.delete(locale));
  pending.set(locale, task);
  return task;
}

export function sourceMessage(message: string, locale: Locale = 'zh-CN') {
  if (isKnownMessage(message)) return message;
  if (Object.hasOwn(metadata.reverse, message)) return metadata.reverse[message];
  const preferred = reverse.get(locale)?.get(message) ?? reverse.get('zh-CN')?.get(message);
  if (preferred) return preferred;
  for (const { locale: other } of languages) {
    const key = reverse.get(other)?.get(message);
    if (key) return key;
  }
  return message;
}

export function translate(locale: Locale, message: string, values: MessageValues = {}, context?: string) {
  const key = sourceMessage(message, locale);
  const dictionary = dictionaries.get(locale);
  const value = (context ? dictionary?.[`${key} (${context})`] : undefined) ?? dictionary?.[key];
  const category = typeof values.count === 'number' ? plurals.get(locale)?.select(values.count) ?? 'other' : 'other';
  let text = typeof value === 'string' ? value : value?.[category] ?? value?.other ?? key;
  if (locale === 'en' && category === 'one' && Object.hasOwn(metadata.singular, key)) text = metadata.singular[key];
  return text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] === undefined ? match : String(values[name]));
}

export const catalog = { languages, translate, sourceMessage, isLocaleLoaded, ensureLocaleLoaded };
