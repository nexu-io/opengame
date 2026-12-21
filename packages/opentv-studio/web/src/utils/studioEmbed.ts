const EMBED_STORAGE_KEY = 'opentv.studio.embed';

let cachedStudioEmbed: boolean | null = null;

export function isStudioEmbed(): boolean {
  if (cachedStudioEmbed !== null) return cachedStudioEmbed;
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('embed') === 'studio') {
      window.sessionStorage?.setItem(EMBED_STORAGE_KEY, '1');
      cachedStudioEmbed = true;
      return true;
    }
    if (window.self !== window.top && window.sessionStorage?.getItem(EMBED_STORAGE_KEY) === '1') {
      cachedStudioEmbed = true;
      return true;
    }
  } catch {
    // Ignore storage restriction.
  }
  cachedStudioEmbed = false;
  return false;
}
