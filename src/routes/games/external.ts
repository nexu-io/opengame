import { Hono } from 'hono';
import type { AuthEnv } from '../../auth/index.ts';
import {
  loadExternalPlayableCover,
  loadExternalPlayableFeed,
  prewarmExternalCovers,
  loadMarketTrendsFeed,
  loadTrendBoardFeed,
} from '../../../shared/external-playable-loader.ts';

/**
 * Public read-only external H5 playable feed and allowlisted cover proxy routes
 * mounted under both `/motion-api/games` and `/cloud-api/games`.
 *
 * No login authentication is required so unauthenticated guests browsing the game
 * hub receive 200 responses while preserving the allowlist and SSRF validation in
 * `shared/external-playable-feed.ts` and `shared/external-playable-loader.ts`.
 */
export function createGameExternalRoutes(): Hono<AuthEnv> {
  const router = new Hono<AuthEnv>();

  router.get('/external-feed', async (c) => {
    const feed = await loadExternalPlayableFeed();
    prewarmExternalCovers(feed);
    c.header('Cache-Control', 'public, max-age=60');
    return c.json(feed, 200);
  });

  router.get('/market-trends', async (c) => {
    const trends = await loadMarketTrendsFeed();
    c.header('Cache-Control', 'public, max-age=60');
    return trends ? c.json(trends) : c.body(null, 204);
  });

  router.get('/trend-board', async (c) => {
    const board = await loadTrendBoardFeed();
    c.header('Cache-Control', 'public, max-age=60');
    return c.json(board);
  });

  router.get('/external-cover/:id', async (c) => {
    const id = c.req.param('id') ?? '';
    const cover = await loadExternalPlayableCover(id);
    if (!cover) {
      return c.json({ error: 'External game cover unavailable' }, 404);
    }
    return new Response(new Uint8Array(cover.data), {
      status: 200,
      headers: {
        'Content-Type': cover.contentType,
        'Content-Length': String(cover.data.length),
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });

  return router;
}
