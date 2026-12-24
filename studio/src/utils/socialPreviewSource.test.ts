import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { loadPreviewSource } from './socialPreviewSource';

afterEach(() => vi.unstubAllGlobals());

const store = 'https://media.example/files/';
const media = store + 'a'.repeat(64);
const entries = [{ poster: media, previewVideo: media }];
const content = JSON.stringify(entries);
const catalog = store + createHash('sha256').update(content).digest('hex');
const signal = new AbortController().signal;

test('reads the gallery directly without credentials and pins its contents', async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ catalog }))
    .mockResolvedValueOnce(new Response(content));
  vi.stubGlobal('fetch', request);
  expect(await loadPreviewSource(signal)).toEqual(entries);
  expect(request).toHaveBeenLastCalledWith(catalog, {
    signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
  });
});

test('rejects a malformed reference, changed contents or denied access without fallback', async () => {
  for (const [source, response] of [
    [catalog + '?extra', new Response(content)], [catalog, new Response('[]')],
    [catalog, new Response('forbidden', { status: 403 })],
  ] as const) {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ catalog: source }))
      .mockResolvedValueOnce(response);
    vi.stubGlobal('fetch', request);
    await expect(loadPreviewSource(signal)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(source === catalog ? 2 : 1);
  }
});
