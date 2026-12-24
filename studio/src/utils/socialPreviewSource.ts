import { galleryRevision, socialTestLane } from './storyboardPreviewEnabled';

// Read the reviewed projection directly from its access-controlled file store.
// Its content-addressed path pins the exact revision, including card order and media.
async function readCatalog(source: string, signal: AbortSignal): Promise<unknown> {
  const url = new URL(source);
  const expected = /^\/files\/([a-f0-9]{64})$/.exec(url.pathname)?.[1];
  if (!expected || url.protocol !== 'https:' || source !== url.origin + url.pathname) {
    throw new Error('Invalid preview source');
  }
  const response = await fetch(source, {
    signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  const limit = 1024 * 1024;
  if (!response.ok || Number(response.headers.get('content-length')) > limit) throw new Error('Preview unavailable');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > limit) throw new Error('Unexpected preview size');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== expected) throw new Error('Preview revision mismatch');
  const items: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!Array.isArray(items) || !items.length || items.length > 100 ||
      !items.every(item => [item?.poster, item?.previewVideo].every(isMedia))) {
    throw new Error('Unexpected preview format');
  }
  return items;
}

function isMedia(value: unknown) {
  if (typeof value !== 'string') return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin + url.pathname === value && /^\/files\/[0-9a-f]{64}$/.test(url.pathname);
}

export async function loadPreviewSource(signal: AbortSignal): Promise<unknown> {
  const endpoint = socialTestLane ? '/motion-api/social-template-preview' : '/__dev-social-preview';
  const response = await fetch(endpoint, {
    signal, cache: 'no-store', redirect: 'error',
    ...(galleryRevision ? { headers: { 'X-Gallery-Revision': galleryRevision }, referrerPolicy: 'no-referrer' } : {}),
  });
  if (!response.ok) throw new Error('Social preview unavailable');
  const data = await response.json();
  return typeof data?.catalog === 'string' ? readCatalog(data.catalog, signal) : data;
}
