// Only a configured test service emits the preview marker. A query string cannot enable it.
const marker = typeof document === 'undefined' ? undefined :
  document.head.querySelector<HTMLMetaElement>('meta[name="openmotion-runtime"][content="cloud-diskless"][data-social-preview]')?.dataset.socialPreview;
// A review link carries only a content ID, never a fetch destination. The Test
// server checks it against the pinned edition before returning the Prism URL.
export const galleryRevision = marker === 'link'
  ? /^#gallery=([0-9a-f]{64})$/.exec(window.location.hash)?.[1] : undefined;
export const socialTestLane = marker === '1' || Boolean(galleryRevision);

export const storyboardPreviewEnabled = import.meta.env.DEV || socialTestLane;

export function socialGalleryEnabled() {
  return socialTestLane || (import.meta.env.DEV && String(import.meta.env.VITE_SOCIAL_PREVIEW) === 'true');
}
