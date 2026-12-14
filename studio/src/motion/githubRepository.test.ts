// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GalleryTemplate } from '../../../shared/catalog';
import { createRepositoryStarsReader, GITHUB_REPOSITORY, OPENGAME_STARS_SNAPSHOT, templateRepositoryUrl } from './githubRepository';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';

beforeEach(() => {
  localStorage.clear();
  setCachedCloudDisklessMode(false);
});
afterEach(() => {
  setCachedCloudDisklessMode(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shares one OpenGame star request and reuses the OpenGame cache across readers', async () => {
  localStorage.setItem('openmotion.github-stars', JSON.stringify({ count: 18000, at: Date.now() }));
  const fetcher = vi.fn(async () => Response.json({ stargazers_count: 9796 }));
  vi.stubGlobal('fetch', fetcher);
  const read = createRepositoryStarsReader();
  expect(await Promise.all([read(), read()])).toEqual([9796, 9796]);
  expect(await createRepositoryStarsReader()()).toBe(9796);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith('https://api.github.com/repos/nexu-io/opengame', expect.objectContaining({ credentials: 'omit' }));
});

it('keeps the last count seen when GitHub is rate-limited, then retries after the cooldown', async () => {
  let now = 5_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  localStorage.setItem('opengame.github-stars', JSON.stringify({ count: 9000, at: 1 }));
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 403 })).mockResolvedValueOnce(Response.json({ stargazers_count: 9796 }));
  vi.stubGlobal('fetch', fetcher);
  const read = createRepositoryStarsReader();
  expect(await read()).toBe(9000);
  expect(await read()).toBe(9000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  now += 61_000;
  expect(await read()).toBe(9796);
});

it('shows the verified snapshot when neither GitHub nor storage has a valid count', async () => {
  localStorage.setItem('opengame.github-stars', 'invalid');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ stargazers_count: -1 })));
  expect(await createRepositoryStarsReader()()).toBe(OPENGAME_STARS_SNAPSHOT.count);
});

it('links repository templates and built-in projects to their exact public directories', () => {
  const template = (id: string) => ({ id }) as GalleryTemplate;
  expect(templateRepositoryUrl(template('product-promo'))).toBe(`${GITHUB_REPOSITORY}/tree/main/template-library/product-promo`);
  expect(templateRepositoryUrl(template('motion-dfb1a35a-a70e-489f-8e02-b74068fc0b8c'))).toBe(`${GITHUB_REPOSITORY}/tree/main/library/templates/catalog/motion-dfb1a35a-a70e-489f-8e02-b74068fc0b8c`);
  expect(templateRepositoryUrl(template('../invalid'))).toBe(`${GITHUB_REPOSITORY}/tree/main/library/templates`);
});

it.each([undefined, null, '9796', -1, 1.5])('rejects an invalid star count (%s)', async count => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ stargazers_count: count })));
  expect(await createRepositoryStarsReader()()).toBe(OPENGAME_STARS_SNAPSHOT.count);
});

it('accepts zero stars and refreshes a successful count after five minutes', async () => {
  let now = 5_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ stargazers_count: 0 })).mockResolvedValueOnce(Response.json({ stargazers_count: 123 }));
  vi.stubGlobal('fetch', fetcher);
  const read = createRepositoryStarsReader();
  expect(await read()).toBe(0);
  now += 299_000;
  expect(await read()).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  now += 2_000;
  expect(await read()).toBe(123);
});

it('falls back to the snapshot when the request times out', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('Timed out', 'TimeoutError'); }));
  expect(await createRepositoryStarsReader()()).toBe(OPENGAME_STARS_SNAPSHOT.count);
});

it('uses the same-origin cloud proxy in cloud mode and never calls api.github.com from the browser', async () => {
  setCachedCloudDisklessMode(true);
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/motion-api/github-stars') {
      return Response.json({
        repository: 'nexu-io/opengame',
        stargazers_count: 7456,
        count: 7456,
        source: 'cache',
      });
    }
    throw new Error(`Unexpected fetch in cloud mode: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);

  const read = createRepositoryStarsReader();
  expect(await Promise.all([read(), read()])).toEqual([7456, 7456]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith('/motion-api/github-stars', expect.objectContaining({ credentials: 'omit' }));
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('api.github.com'))).toBe(false);
});

it('falls back to the snapshot in cloud mode if the same-origin proxy fails without calling api.github.com', async () => {
  setCachedCloudDisklessMode(true);
  const fetcher = vi.fn(async () => new Response('', { status: 503 }));
  vi.stubGlobal('fetch', fetcher);

  expect(await createRepositoryStarsReader()()).toBe(OPENGAME_STARS_SNAPSHOT.count);
  expect(fetcher).toHaveBeenCalledWith('/motion-api/github-stars', expect.objectContaining({ credentials: 'omit' }));
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('api.github.com'))).toBe(false);
});

it('keeps a previously cached live star count when the cloud proxy returns a snapshot fallback', async () => {
  let now = 5_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  setCachedCloudDisklessMode(true);
  localStorage.setItem('opengame.github-stars', JSON.stringify({ count: 9000, at: 1 }));
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({
      repository: 'nexu-io/opengame',
      stargazers_count: OPENGAME_STARS_SNAPSHOT.count,
      count: OPENGAME_STARS_SNAPSHOT.count,
      source: 'snapshot',
    }))
    .mockResolvedValueOnce(Response.json({
      repository: 'nexu-io/opengame',
      stargazers_count: 9123,
      count: 9123,
      source: 'live',
    }));
  vi.stubGlobal('fetch', fetcher);

  const read = createRepositoryStarsReader();
  expect(await read()).toBe(9000);
  expect(JSON.parse(localStorage.getItem('opengame.github-stars')!).count).toBe(9000);
  // Cooldown prevents hammering the proxy immediately after a snapshot fallback.
  expect(await read()).toBe(9000);
  expect(fetcher).toHaveBeenCalledTimes(1);

  now += 61_000;
  expect(await read()).toBe(9123);
  expect(JSON.parse(localStorage.getItem('opengame.github-stars')!).count).toBe(9123);
});
