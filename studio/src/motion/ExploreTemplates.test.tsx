// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { safeLocalStorage } from '../utils/safeStorage';
import { useExploreTemplates } from './ExploreTemplates';
import { clearSwrScope, setSwrCacheEnabledForTests, writeSwrCache } from './swrCache';
import { readCachedCoveredTemplates, useCoveredTemplates } from './useCoveredTemplates';

afterEach(() => {
  clearSwrScope('public');
  setSwrCacheEnabledForTests(null);
  vi.unstubAllGlobals();
});

it('ignores broken localStorage JSON and malformed cached Explore cards', () => {
  setSwrCacheEnabledForTests(true);
  const key = 'template-catalog:en:1';
  safeLocalStorage()!.setItem('om:swr:v1:public:' + key, '{');
  expect(readCachedCoveredTemplates('en')).toBeNull();
  expect(safeLocalStorage()!.getItem('om:swr:v1:public:' + key)).toBeNull();
  writeSwrCache('public', key, { items: [null] });
  expect(readCachedCoveredTemplates('en')).toBeNull();
});

const card = { id: 'x', title: 'Example', tags: [] };

it.each([
  { duration: '5' }, { author: {} }, { authorName: [] }, { brand: 2 }, { description: {} },
  { styleDescription: false }, { ratio: 1 }, { width: '12' }, { height: {} }, { previewUrl: {} },
  { variants: [{ ...card, duration: '5' }] },
])('rejects invalid Explore card fields in persisted snapshots for %j', fields => {
  setSwrCacheEnabledForTests(true);
  writeSwrCache('public', 'template-catalog:en:1', { items: [{ ...card, ...fields }] });
  expect(readCachedCoveredTemplates('en')).toBeNull();
});

it.each([null, {}, { items: null }, { items: [null] }, { items: [{ ...card, tags: null }] },
  { items: [{ ...card, duration: '5' }] }, { items: [{ ...card, author: {} }] }])(
  'recovers both Explore feeds from %j without caching bad cards', async response => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setSwrCacheEnabledForTests(true);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response)));
    const firstPages = new Map();
    let feed: ReturnType<typeof useExploreTemplates>;
    let shelf: ReturnType<typeof useCoveredTemplates>;
    function Probe() {
      feed = useExploreTemplates('all', 'en', { firstPages });
      shelf = useCoveredTemplates('en');
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<Probe />));
      expect(feed!).toMatchObject({ loading: false, error: true, pages: [] });
      expect(shelf!.failed).toBe(true);
      expect(firstPages.size).toBe(0);
      expect(readCachedCoveredTemplates('en')).toBeNull();
      const items = [{ id: 'one', title: 'One', tags: [] }];
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items, total: 1, next: null })));
      await act(async () => { feed.retry(); shelf.retry(); });
      expect(feed!.pages[0].items).toEqual(items);
      expect(shelf!.catalog).toEqual(items);
    } finally {
      await act(async () => root.unmount());
    }
  },
);
