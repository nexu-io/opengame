import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OPENGAME_REPOSITORY_SLUG, OPENGAME_STARS_SNAPSHOT } from '../../shared/github-stars.ts';
import { createGithubStarsRoutes } from '../../src/routes/github-stars.ts';

describe('GET /motion-api/github-stars', () => {
  it('fetches GitHub stars once, deduplicates concurrent requests, caches within TTL, and sets public Cache-Control', async () => {
    let clock = 10_000_000;
    let upstreamCalls = 0;
    let releaseFetch!: () => void;
    const gate = new Promise<void>(resolve => { releaseFetch = resolve; });
    const capturedHeaders: Array<HeadersInit | undefined> = [];

    const app = createGithubStarsRoutes({
      githubToken: 'ghp_test_token',
      now: () => clock,
      cacheTtlMs: 30 * 60 * 1000,
      fetchImpl: async (_input, init) => {
        upstreamCalls++;
        capturedHeaders.push(init?.headers);
        if (upstreamCalls === 1) await gate;
        return Response.json({ stargazers_count: upstreamCalls === 1 ? 7123 : 7200 });
      },
    });

    const first = app.request('/');
    const second = app.request('/');
    releaseFetch();
    const [res1, res2] = await Promise.all([first, second]);

    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(res1.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(upstreamCalls, 1);
    assert.deepEqual(
      capturedHeaders[0],
      {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'opengame-cloud',
        'X-GitHub-Api-Version': '2022-11-28',
        Authorization: 'Bearer ghp_test_token',
      },
    );

    const body1 = await res1.json() as { repository: string; stargazers_count: number; count: number; source: string };
    assert.equal(body1.repository, OPENGAME_REPOSITORY_SLUG);
    assert.equal(body1.stargazers_count, 7123);
    assert.equal(body1.count, 7123);
    assert.equal(body1.source, 'live');

    // Within TTL: served from cache without hitting GitHub.
    clock += 10 * 60 * 1000;
    const cachedRes = await app.request('/');
    assert.equal(cachedRes.status, 200);
    assert.equal(upstreamCalls, 1);
    const cachedBody = await cachedRes.json() as { stargazers_count: number; source: string };
    assert.equal(cachedBody.stargazers_count, 7123);
    assert.equal(cachedBody.source, 'cache');

    // Past TTL: refreshes from GitHub.
    clock += 21 * 60 * 1000;
    const refreshedRes = await app.request('/');
    assert.equal(refreshedRes.status, 200);
    assert.equal(upstreamCalls, 2);
    const refreshedBody = await refreshedRes.json() as { stargazers_count: number; source: string };
    assert.equal(refreshedBody.stargazers_count, 7200);
    assert.equal(refreshedBody.source, 'live');
  });

  it('returns HTTP 200 with snapshot fallback and cools down on upstream 403 rate limits', async () => {
    let clock = 20_000_000;
    let upstreamCalls = 0;

    const app = createGithubStarsRoutes({
      now: () => clock,
      errorCooldownMs: 15 * 60 * 1000,
      fetchImpl: async () => {
        upstreamCalls++;
        if (upstreamCalls === 1) {
          return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
        return Response.json({ stargazers_count: 6888 });
      },
    });

    const failedRes = await app.request('/');
    assert.equal(failedRes.status, 200);
    assert.equal(failedRes.headers.get('cache-control'), 'no-store');
    const failedBody = await failedRes.json() as { stargazers_count: number; count: number; source: string };
    assert.equal(failedBody.stargazers_count, OPENGAME_STARS_SNAPSHOT.count);
    assert.equal(failedBody.count, OPENGAME_STARS_SNAPSHOT.count);
    assert.equal(failedBody.source, 'snapshot');
    assert.equal(upstreamCalls, 1);

    // During cooldown: stays on snapshot with HTTP 200 and zero upstream calls.
    clock += 5 * 60 * 1000;
    const cooldownRes = await app.request('/');
    assert.equal(cooldownRes.status, 200);
    assert.equal(cooldownRes.headers.get('cache-control'), 'no-store');
    assert.equal(upstreamCalls, 1);
    assert.equal((await cooldownRes.json() as { stargazers_count: number }).stargazers_count, OPENGAME_STARS_SNAPSHOT.count);

    // After cooldown expires: recovers live count and restores public cache header.
    clock += 11 * 60 * 1000;
    const recoveredRes = await app.request('/');
    assert.equal(recoveredRes.status, 200);
    assert.equal(recoveredRes.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(upstreamCalls, 2);
    const recoveredBody = await recoveredRes.json() as { stargazers_count: number; source: string };
    assert.equal(recoveredBody.stargazers_count, 6888);
    assert.equal(recoveredBody.source, 'live');
  });

  it('falls back to stale cached count on timeout and rejects invalid upstream payloads with HTTP 200', async () => {
    let clock = 30_000_000;
    let mode: 'live' | 'timeout' | 'invalid' = 'live';
    let upstreamCalls = 0;

    const app = createGithubStarsRoutes({
      now: () => clock,
      cacheTtlMs: 30 * 60 * 1000,
      errorCooldownMs: 15 * 60 * 1000,
      fetchImpl: async () => {
        upstreamCalls++;
        if (mode === 'timeout') {
          throw new DOMException('Timed out', 'TimeoutError');
        }
        if (mode === 'invalid') {
          return Response.json({ stargazers_count: -5 });
        }
        return Response.json({ stargazers_count: 8100 });
      },
    });

    const initialRes = await app.request('/');
    assert.equal(initialRes.status, 200);
    assert.equal((await initialRes.json() as { stargazers_count: number }).stargazers_count, 8100);

    // Expire cache and trigger upstream timeout -> serves stale cached 8100 with HTTP 200.
    clock += 31 * 60 * 1000;
    mode = 'timeout';
    const timeoutRes = await app.request('/');
    assert.equal(timeoutRes.status, 200);
    const timeoutBody = await timeoutRes.json() as { stargazers_count: number; source: string };
    assert.equal(timeoutBody.stargazers_count, 8100);
    assert.equal(timeoutBody.source, 'cache');
    assert.equal(upstreamCalls, 2);

    // Past cooldown and invalid payload -> still serves stale cached 8100 with HTTP 200.
    clock += 16 * 60 * 1000;
    mode = 'invalid';
    const invalidRes = await app.request('/');
    assert.equal(invalidRes.status, 200);
    assert.equal((await invalidRes.json() as { stargazers_count: number }).stargazers_count, 8100);
    assert.equal(upstreamCalls, 3);
  });
});
