// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  document.head.querySelector('meta[name="openmotion-runtime"]')?.remove();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('a preview link cannot turn on a card or storyboard in a normal build', async () => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('VITE_SOCIAL_PREVIEW', 'true');
  window.history.replaceState(null, '', '/agent?preview=surprise-unboxing');
  const enabled = await import('./storyboardPreviewEnabled');
  expect(enabled.storyboardPreviewEnabled).toBe(false);
  expect(enabled.socialGalleryEnabled()).toBe(false);
});

test.each(['', '#gallery=bad', '#gallery=' + 'f'.repeat(64)])('a managed preview needs a complete fragment %s', async hash => {
  vi.stubEnv('DEV', false);
  const meta = document.createElement('meta');
  meta.name = 'openmotion-runtime';
  meta.content = 'cloud-diskless';
  meta.dataset.socialPreview = 'link';
  document.head.append(meta);
  window.history.replaceState(null, '', '/agent?preview=social' + hash);
  const enabled = await import('./storyboardPreviewEnabled');
  expect(enabled.socialGalleryEnabled()).toBe(hash.length === 73);
  if (!enabled.socialTestLane) return;
  const request = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', request);
  const { loadPreviewSource } = await import('./socialPreviewSource');
  await loadPreviewSource(new AbortController().signal);
  expect(request).toHaveBeenCalledWith('/motion-api/social-template-preview', expect.objectContaining({
    redirect: 'error', headers: { 'X-Gallery-Revision': 'f'.repeat(64) },
  }));
});

test('a test server selects its own single-card endpoint', async () => {
  vi.stubEnv('DEV', false);
  const meta = document.createElement('meta');
  meta.name = 'openmotion-runtime';
  meta.content = 'cloud-diskless';
  meta.dataset.socialPreview = '1';
  document.head.append(meta);
  const enabled = await import('./storyboardPreviewEnabled');
  expect(enabled.storyboardPreviewEnabled).toBe(true);
  expect(enabled.socialGalleryEnabled()).toBe(true);
  const request = vi.fn(async () => Response.json({ id: 'surprise-unboxing', title: 'card', brief: 'shot',
    poster: 'https://media.example/cover.jpg', previewVideo: 'https://media.example/demo.mp4' }));
  vi.stubGlobal('fetch', request);
  const { loadSocialPreview } = await import('../super-agent/socialPreview');
  const { signal } = new AbortController();
  const [{ card }] = await loadSocialPreview(signal);
  expect(card.id).toBe('surprise-unboxing');
  expect(request).toHaveBeenCalledWith('/motion-api/social-template-preview', {
    signal, cache: 'no-store', redirect: 'error',
  });
});
