export const studioLocaleKey = 'motion.studio.locale';

export function studioLocaleCookie(cookie = ''): string | undefined {
  return cookie.split(';').map(part => part.trim()).find(part => part.startsWith(studioLocaleKey + '='))?.slice(studioLocaleKey.length + 1);
}

/** Standalone pages currently ship Chinese and English. */
export function standaloneLocale(cookie: string | undefined, acceptLanguage = ''): 'zh-CN' | 'en' {
  const saved = studioLocaleCookie(cookie);
  if (saved && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(saved)) return /^zh\b/i.test(saved) ? 'zh-CN' : 'en';
  const preferred = acceptLanguage.split(',').map(entry => {
    const [tag, weight] = entry.trim().toLowerCase().split(/\s*;\s*q=/);
    return { tag: tag.split('-')[0], quality: weight === undefined ? 1 : Number(weight) };
  }).filter(({ tag, quality }) => ['zh', 'en'].includes(tag) && quality > 0 && quality <= 1);
  preferred.sort((a, b) => b.quality - a.quality);
  return preferred[0]?.tag === 'zh' ? 'zh-CN' : 'en';
}
