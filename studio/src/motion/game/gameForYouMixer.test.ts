import { describe, expect, it } from 'vitest';
import {
  blendForYouStream,
  hydrateForYouSignals,
  scoreAndRankGames,
  scoreAndRankOpportunities,
  scoreAndRankPosts,
  type ForYouGameCandidate,
  type ForYouOpportunityCandidate,
  type ForYouPostCandidate,
} from '../../../../shared/game-for-you-mixer';
import { defaultGamePersona, type GameActionEvent } from '../../../../shared/game-persona-contract';

describe('game-for-you-mixer (X-algorithm pipeline)', () => {
  const games: ForYouGameCandidate[] = [
    { id: 'g-shooter', genre: 'shooter', plays: 120, likes: 12, source: 'template', createdAt: '2026-11-25T00:00:00Z' },
    { id: 'g-casual', genre: 'casual', orientation: 'portrait', playableAd: true, plays: 80, likes: 8, source: 'template', createdAt: '2026-11-28T00:00:00Z' },
    { id: 'g-horror', genre: 'horror', plays: 200, likes: 30, source: 'template', createdAt: '2026-11-15T00:00:00Z' },
    { id: 'g-racing', genre: 'racing', plays: 90, likes: 10, source: 'template', createdAt: '2026-11-20T00:00:00Z' },
  ];

  const posts: ForYouPostCandidate[] = [
    { id: 'p-wechat', type: 'earnings', sourceName: 'DevA', region: 'cn', gamePlatform: 'wechat', publishedAt: '2026-11-30', signal: 'hot', heat: 400 },
    { id: 'p-steam', type: 'howto', sourceName: 'DevB', region: 'us', gamePlatform: 'steam', publishedAt: '2026-11-29', signal: 'official', heat: 350 },
    { id: 'p-roblox', type: 'trend', sourceName: 'DevC', region: 'global', gamePlatform: 'roblox', publishedAt: '2026-11-25', signal: 'hot', heat: 500 },
  ];

  const opps: ForYouOpportunityCandidate[] = [
    { mechanicId: 'roguelike-td', gameGenre: 'shooter', orientation: 'portrait', opportunityScore: 80, heat: 78, seoKeywords: ['roguelike'] },
    { mechanicId: 'match-merge', gameGenre: 'casual', orientation: 'portrait', opportunityScore: 76, heat: 82, seoKeywords: ['merge'] },
  ];

  it('prioritizes explicit creator persona genres, regions, and platforms', () => {
    const persona = {
      ...defaultGamePersona('PixelPro'),
      genres: ['casual'] as any,
      regions: ['cn'] as any,
      audiences: ['monetize'] as any,
      onboardingCompletedAt: '2026-12-01T00:00:00.000Z',
    };
    const signals = hydrateForYouSignals({ persona, now: Date.parse('2026-12-02T00:00:00Z') });

    const rankedGames = scoreAndRankGames(games, signals);
    expect(rankedGames[0].item.id).toBe('g-casual');
    expect(rankedGames[0].reasonKey).toBe('Matches your genre');

    const rankedPosts = scoreAndRankPosts(posts, signals);
    expect(rankedPosts[0].item.id).toBe('p-wechat');
    expect(rankedPosts[0].reasonKey).toBe('Matches your target region');

    const rankedOpps = scoreAndRankOpportunities(opps, signals);
    expect(rankedOpps[0].item.mechanicId).toBe('match-merge');
  });

  it('learns from behavioral actionSequence and hard-filters not_interested items', () => {
    const actions: GameActionEvent[] = [
      { id: 'a1', itemId: 'g-shooter', kind: 'game', action: 'play_15s', tags: { genres: ['shooter'] }, dwellMs: 18000, ts: '2026-12-01T10:00:00Z' },
      { id: 'a2', itemId: 'g-shooter', kind: 'game', action: 'remix', tags: { genres: ['shooter'] }, ts: '2026-12-01T11:00:00Z' },
      { id: 'a3', itemId: 'g-horror', kind: 'game', action: 'not_interested', tags: { genres: ['horror'] }, ts: '2026-12-01T12:00:00Z' },
      { id: 'a4', itemId: 'p-steam', kind: 'community_post', action: 'not_interested', tags: { platforms: ['steam'] }, ts: '2026-12-01T12:05:00Z' },
    ];
    const signals = hydrateForYouSignals({
      follows: { communities: ['roblox'], topics: [] },
      actions,
      now: Date.parse('2026-12-02T00:00:00Z'),
    });

    const rankedGames = scoreAndRankGames(games, signals);
    expect(rankedGames.some(entry => entry.item.id === 'g-horror')).toBe(false);
    expect(rankedGames[0].item.id).toBe('g-shooter');
    expect(rankedGames[0].reasonKey).toBe('Based on your activity');

    const rankedPosts = scoreAndRankPosts(posts, signals);
    expect(rankedPosts.some(entry => entry.item.id === 'p-steam')).toBe(false);
    expect(rankedPosts[0].item.id).toBe('p-roblox');
    expect(rankedPosts[0].reasonKey).toBe('From a followed community');
  });

  it('blends playable games, opportunities, and community posts into an interleaved stream', () => {
    const signals = hydrateForYouSignals({ now: Date.parse('2026-12-02T00:00:00Z') });
    const stream = blendForYouStream({
      games: scoreAndRankGames(games, signals),
      posts: scoreAndRankPosts(posts, signals),
      opportunities: scoreAndRankOpportunities(opps, signals),
      filterMode: 'all',
    });
    expect(stream.map(block => block.kind)).toEqual([
      'games_row',
      'community_post',
      'community_post',
      'opportunities_strip',
      'community_post',
    ]);
  });

  it('deduplicates unrenamed remixes and identical titles while keeping custom-named remixes and distinct originals', () => {
    const signals = hydrateForYouSignals({ now: Date.parse('2026-12-04T00:00:00Z') });
    const dupPool: ForYouGameCandidate[] = [
      {
        id: 'mine-big-hero-1',
        title: 'Big Hero Squad',
        remixOf: 'tpl-big-hero',
        status: 'published',
        genre: 'shooter',
        plays: 10,
        likes: 2,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-03T00:00:00Z',
        updatedAt: '2026-12-03T00:00:00Z',
      },
      {
        id: 'mine-big-hero-2',
        title: 'Big Hero Squad',
        remixOf: 'tpl-big-hero',
        status: 'ready',
        genre: 'shooter',
        plays: 12,
        likes: 3,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-03T12:00:00Z',
        updatedAt: '2026-12-03T12:00:00Z',
      },
      {
        id: 'tpl-big-hero',
        title: 'Big Hero Squad',
        genre: 'shooter',
        plays: 900,
        likes: 80,
        source: 'template',
        creatorKey: '@creator',
        createdAt: '2026-11-20T00:00:00Z',
      },
      {
        id: 'mine-stack-old',
        title: 'Stack the Moon',
        status: 'ready',
        genre: 'casual',
        plays: 5,
        likes: 1,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
      {
        id: 'mine-stack-new',
        title: 'Stack the Moon',
        status: 'published',
        genre: 'casual',
        plays: 25,
        likes: 4,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-02T00:00:00Z',
        updatedAt: '2026-12-03T00:00:00Z',
      },
      {
        id: 'mine-renamed-remix',
        title: 'Neon Hero Remastered',
        titleCustomized: true,
        remixOf: 'tpl-big-hero',
        status: 'published',
        genre: 'shooter',
        plays: 40,
        likes: 6,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-03T10:00:00Z',
        updatedAt: '2026-12-03T10:00:00Z',
      },
      {
        id: 'tpl-localized-origin',
        title: 'Coffee Latte Art',
        displayTitle: '一键拉花',
        genre: 'casual',
        plays: 600,
        likes: 50,
        source: 'template',
        creatorKey: '@barista',
        createdAt: '2026-11-22T00:00:00Z',
      },
      {
        id: 'mine-localized-dup',
        title: '一键拉花',
        displayTitle: '一键拉花',
        status: 'published',
        genre: 'casual',
        plays: 5,
        likes: 1,
        source: 'mine',
        creatorKey: 'tom',
        createdAt: '2026-12-03T11:00:00Z',
        updatedAt: '2026-12-03T11:00:00Z',
      },
    ];

    const ranked = scoreAndRankGames(dupPool, signals);
    expect(ranked.map(entry => entry.item.id)).toEqual([
      'tpl-big-hero',
      'tpl-localized-origin',
      'mine-renamed-remix',
      'mine-stack-new',
    ]);
  });

  it('diversifies posts across community prefixes and topics and emits multiple opportunity strips for large pools', () => {
    const signals = hydrateForYouSignals({ now: Date.parse('2026-12-04T00:00:00Z') });
    const clusteredPosts: ForYouPostCandidate[] = [
      { id: 'r1', type: 'earnings', sourceName: 'Reddit r/IndieDev · u/UserA', region: 'us', gamePlatform: 'steam', topicId: 'steam-launch', publishedAt: '2026-12-03', signal: 'hot', heat: 950 },
      { id: 'r2', type: 'earnings', sourceName: 'Reddit r/IndieDev · u/UserB', region: 'us', gamePlatform: 'steam', topicId: 'steam-launch', publishedAt: '2026-12-03', signal: 'hot', heat: 940 },
      { id: 'r3', type: 'earnings', sourceName: 'Reddit r/IndieDev · u/UserC', region: 'us', gamePlatform: 'steam', topicId: 'steam-launch', publishedAt: '2026-12-03', signal: 'hot', heat: 930 },
      { id: 'w1', type: 'platform', sourceName: 'WeChat Official', region: 'cn', gamePlatform: 'wechat', topicId: 'wechat-policy', publishedAt: '2026-12-02', signal: 'official', heat: 700 },
      { id: 'b1', type: 'howto', sourceName: 'GameMaker Blog', region: 'global', gamePlatform: 'html5', topicId: 'ai-policy', publishedAt: '2026-12-01', signal: 'evergreen', heat: 680 },
    ];

    const rankedPosts = scoreAndRankPosts(clusteredPosts, signals);
    const topThreeCommunities = rankedPosts.slice(0, 3).map(entry => entry.item.sourceName.split(' · ')[0]);
    expect(new Set(topThreeCommunities).size).toBe(3);

    const manyGames = Array.from({ length: 25 }, (_, i) => ({
      ...games[i % games.length],
      id: `g-${i}`,
      title: `Unique Game ${i}`,
    }));
    const manyOpps: ForYouOpportunityCandidate[] = Array.from({ length: 7 }, (_, i) => ({
      ...opps[i % opps.length],
      mechanicId: `mech-${i}`,
    }));

    const allStream = blendForYouStream({
      games: scoreAndRankGames(manyGames, signals),
      posts: rankedPosts,
      opportunities: scoreAndRankOpportunities(manyOpps, signals),
      filterMode: 'all',
    });
    expect(allStream.filter(b => b.kind === 'opportunities_strip').length).toBeGreaterThan(1);

    const gamesOnlyStream = blendForYouStream({
      games: scoreAndRankGames(manyGames, signals),
      posts: rankedPosts,
      opportunities: scoreAndRankOpportunities(manyOpps, signals),
      filterMode: 'games',
    });
    expect(gamesOnlyStream.map(b => (b.kind === 'games_row' ? b.items.length : 0))).toEqual([12, 12, 1]);
  });
});
