/**
 * X-algorithm-inspired "For You" mixer for OpenGame (`xai-org/x-algorithm` Home Mixer pattern):
 * 1. Query Hydration: combine explicit Creator Persona with time-decayed user action sequences.
 * 2. Candidate Retrieval & Hydration: unify playable games, Community posts, and Market Opportunities.
 * 3. Pre-Scoring Filters: remove duplicates and `not_interested` items; softly discount already-seen items.
 * 4. Scoring & Ranking: weighted action/affinity sum + freshness + diversity decay + out-of-network exploration.
 * 5. Blending Pipeline: interleave playable entertainment cards, opportunity strips, and community intelligence.
 */
import {
  personaAudiencesToCommunityTypes,
  personaAudiencesToPlatforms,
  personaRegionsToCommunityPlatforms,
  personaRegionsToCommunityRegions,
  type GameActionEvent,
  type GameCreatorPersona,
  type GameForYouActionType,
} from './game-persona-contract.ts';

/** Centralized ranking weights and diversity controls (analogous to `home-mixer/params/param.rs`). */
export const FOR_YOU_RANKING_PARAMS = {
  actionWeights: {
    remix: 6.0,
    make_like_this: 5.5,
    play_15s: 4.5,
    share: 4.0,
    follow: 3.0,
    like: 2.5,
    react: 2.0,
    open_detail: 1.2,
    quick_skip: -1.5,
    not_interested: -10.0,
  } satisfies Record<GameForYouActionType, number>,
  personaGenreBoost: 4.2,
  personaAudienceBoost: 2.8,
  personaRegionBoost: 2.6,
  personaPlatformBoost: 2.4,
  personaPostTypeBoost: 2.2,
  inNetworkFollowBoost: 3.6,
  authorDecayFactor: 0.65,
  genreDecayFactor: 0.78,
  decayFloor: 0.25,
  explorationRatio: 0.18,
  postFreshnessHalfLifeDays: 14,
  actionDecayHalfLifeDays: 14,
  newGameBoost: 0.85,
  seenSoftDecay: 0.45,
} as const;

export type ForYouRankingParams = typeof FOR_YOU_RANKING_PARAMS;

export type ForYouMatchSource = 'in_network' | 'persona' | 'behavior' | 'explore';

export type ForYouReasonKey =
  | 'Matches your genre'
  | 'Matches your target region'
  | 'Matches your audience'
  | 'From a followed community'
  | 'Based on your activity'
  | 'Popular pick'
  | 'Fresh pick';

export type ForYouGameCandidate = {
  id: string;
  title?: string;
  displayTitle?: string;
  titleCustomized?: boolean;
  remixOf?: string | null;
  status?: 'draft' | 'building' | 'ready' | 'published' | 'failed';
  genre: string;
  orientation?: 'portrait' | 'landscape';
  playableAd?: boolean;
  multiplayer?: boolean;
  plays: number;
  likes: number;
  source: 'template' | 'mine' | 'community';
  creatorKey?: string;
  tags?: string[];
  createdAt: string;
  updatedAt?: string;
  embedding?: number[];
};

export type ForYouPostCandidate = {
  id: string;
  type: 'earnings' | 'platform' | 'howto' | 'trend';
  sourceName: string;
  region: string;
  gamePlatform: string;
  genre?: string | null;
  topicId?: string | null;
  publishedAt: string;
  signal: 'hot' | 'official' | 'evergreen';
  heat: number;
  embedding?: number[];
};

export type ForYouOpportunityCandidate = {
  mechanicId: string;
  gameGenre: string;
  orientation: 'portrait' | 'landscape';
  opportunityScore: number;
  heat?: number;
  seoKeywords: string[];
  embedding?: number[];
};

export type HydratedForYouSignals = {
  persona: GameCreatorPersona | null;
  followedCommunities: ReadonlySet<string>;
  followedTopics: ReadonlySet<string>;
  notInterestedIds: ReadonlySet<string>;
  seenIds: ReadonlySet<string>;
  targetCommunityRegions: ReadonlySet<string>;
  targetCommunityPlatforms: ReadonlySet<string>;
  targetPostTypes: ReadonlySet<'earnings' | 'platform' | 'howto' | 'trend'>;
  tagAffinity: {
    genres: Map<string, number>;
    platforms: Map<string, number>;
    regions: Map<string, number>;
    topics: Map<string, number>;
    audiences: Map<string, number>;
    mechanics: Map<string, number>;
  };
  userEmbedding?: number[];
  nowMs: number;
};

export type RankedForYouItem<T> = {
  item: T;
  score: number;
  source: ForYouMatchSource;
  reasonKey: ForYouReasonKey;
};

export type ForYouFeedFilterMode = 'all' | 'games' | 'community';

export type ForYouStreamBlock<TGame, TPost, TOpportunity> =
  | { kind: 'games_row'; id: string; items: Array<RankedForYouItem<TGame>> }
  | { kind: 'opportunities_strip'; id: string; items: Array<RankedForYouItem<TOpportunity>> }
  | { kind: 'community_post'; id: string; item: RankedForYouItem<TPost> };

function addAffinity(map: Map<string, number>, keys: readonly string[] | undefined, delta: number) {
  if (!keys?.length || !delta) return;
  for (const key of keys) {
    if (!key) continue;
    map.set(key, (map.get(key) ?? 0) + delta);
  }
}

function halfLifeDecay(ageMs: number, halfLifeDays: number): number {
  if (ageMs <= 0 || halfLifeDays <= 0) return 1;
  const halfLifeMs = halfLifeDays * 24 * 60 * 60 * 1000;
  return Math.pow(0.5, ageMs / halfLifeMs);
}

function cosineSimilarity(a?: readonly number[], b?: readonly number[]): number {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA <= 0 || normB <= 0) return 0;
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

/** Stage 1: Hydrate user persona, explicit follows, and time-decayed action affinities. */
export function hydrateForYouSignals({
  persona = null,
  follows = { communities: [], topics: [] },
  actions = [],
  seenIds = [],
  userEmbedding,
  now = new Date(),
  params = FOR_YOU_RANKING_PARAMS,
}: {
  persona?: GameCreatorPersona | null;
  follows?: { communities?: Iterable<string>; topics?: Iterable<string> };
  actions?: readonly GameActionEvent[];
  seenIds?: Iterable<string>;
  userEmbedding?: number[];
  now?: Date | number;
  params?: ForYouRankingParams;
}): HydratedForYouSignals {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const notInterestedIds = new Set<string>();
  const tagAffinity = {
    genres: new Map<string, number>(),
    platforms: new Map<string, number>(),
    regions: new Map<string, number>(),
    topics: new Map<string, number>(),
    audiences: new Map<string, number>(),
    mechanics: new Map<string, number>(),
  };

  for (const event of actions) {
    if (event.action === 'not_interested') {
      notInterestedIds.add(event.itemId);
    }
    const weight = params.actionWeights[event.action] ?? 0;
    const parsedTs = Date.parse(event.ts);
    const ageMs = Number.isFinite(parsedTs) ? Math.max(0, nowMs - parsedTs) : 0;
    const decayed = weight * halfLifeDecay(ageMs, params.actionDecayHalfLifeDays);
    addAffinity(tagAffinity.genres, event.tags.genres, decayed);
    addAffinity(tagAffinity.platforms, event.tags.platforms, decayed);
    addAffinity(tagAffinity.regions, event.tags.regions, decayed);
    addAffinity(tagAffinity.topics, event.tags.topics, decayed);
    addAffinity(tagAffinity.audiences, event.tags.audiences, decayed);
    addAffinity(tagAffinity.mechanics, event.tags.mechanics, decayed);
  }

  const targetCommunityRegions = new Set(persona ? personaRegionsToCommunityRegions(persona.regions) : []);
  const targetCommunityPlatforms = new Set([
    ...(persona ? personaRegionsToCommunityPlatforms(persona.regions) : []),
    ...(persona ? personaAudiencesToPlatforms(persona.audiences) : []),
  ]);
  const targetPostTypes = new Set(persona ? personaAudiencesToCommunityTypes(persona.audiences) : []);

  return {
    persona,
    followedCommunities: new Set(follows.communities ?? []),
    followedTopics: new Set(follows.topics ?? []),
    notInterestedIds,
    seenIds: new Set(seenIds),
    targetCommunityRegions,
    targetCommunityPlatforms,
    targetPostTypes,
    tagAffinity,
    ...(userEmbedding ? { userEmbedding } : {}),
    nowMs,
  };
}

function gameAudienceAlignment(game: ForYouGameCandidate, persona: GameCreatorPersona | null): number {
  if (!persona || persona.audiences.length === 0) return 0;
  let score = 0;
  const topEarning = Boolean(game.tags?.some(tag => tag.toUpperCase().includes('TOP')));
  for (const audience of persona.audiences) {
    if (audience === 'casual' && (game.genre === 'casual' || game.orientation === 'portrait')) score += 1;
    if (audience === 'core' && ['shooter', 'strategy', 'horror', 'platformer'].includes(game.genre)) score += 1;
    if (audience === 'social' && (game.multiplayer || game.genre === 'racing' || game.genre === 'casual')) score += 1;
    if (audience === 'monetize' && (game.playableAd || topEarning || game.orientation === 'portrait')) score += 1.25;
  }
  return score;
}

type DiversityAxisSpec = {
  name: string;
  key: string;
  decayFactor: number;
  recentPenalty?: number;
  recentWindow?: number;
};

function normalizeTitleKey(title?: string): string {
  return (title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizePostSourceCommunity(sourceName?: string): string {
  if (!sourceName) return '';
  const head = sourceName.split(' · ')[0] ?? sourceName;
  return head.trim().toLowerCase();
}

function duplicateSourceRank(source: ForYouGameCandidate['source']): number {
  if (source === 'template') return 2;
  if (source === 'community') return 1;
  return 0;
}

function duplicateStatusRank(status?: ForYouGameCandidate['status']): number {
  if (status === 'published') return 2;
  if (status === 'ready') return 1;
  return 0;
}

function compareDuplicatePriority<T extends ForYouGameCandidate>(
  a: RankedForYouItem<T>,
  b: RankedForYouItem<T>,
): number {
  const sourceDiff = duplicateSourceRank(b.item.source) - duplicateSourceRank(a.item.source);
  if (sourceDiff !== 0) return sourceDiff;
  if (a.item.source === 'mine' && b.item.source === 'mine') {
    const statusDiff = duplicateStatusRank(b.item.status) - duplicateStatusRank(a.item.status);
    if (statusDiff !== 0) return statusDiff;
    const bTs = Date.parse(b.item.updatedAt ?? b.item.createdAt) || 0;
    const aTs = Date.parse(a.item.updatedAt ?? a.item.createdAt) || 0;
    if (bTs !== aTs) return bTs - aTs;
  }
  return b.score - a.score;
}

function applyMultiAxisDiversity<T>(
  ranked: Array<RankedForYouItem<T>>,
  getAxes: (item: T) => DiversityAxisSpec[],
  explorationRatio: number,
  decayFloor: number,
): Array<RankedForYouItem<T>> {
  if (ranked.length <= 2) return ranked;
  const remaining = ranked.map(entry => ({ entry, axes: getAxes(entry.item) }));
  const seenCountsByAxis = new Map<string, Map<string, number>>();
  const recentKeysByAxis = new Map<string, string[]>();
  const ordered: Array<RankedForYouItem<T>> = [];
  const LOOKAHEAD_LIMIT = 64;

  // Re-weight iteratively across multiple axes so creators, genres, communities, and topics do not cluster.
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;
    const scanLimit = Math.min(remaining.length, LOOKAHEAD_LIMIT);
    for (let i = 0; i < scanLimit; i += 1) {
      const { entry: candidate, axes } = remaining[i];
      let penalty = 1;
      for (const axis of axes) {
        if (!axis.key) continue;
        const count = seenCountsByAxis.get(axis.name)?.get(axis.key) ?? 0;
        if (count > 0) {
          penalty *= Math.max(decayFloor, Math.pow(axis.decayFactor, count));
        }
        if (axis.recentPenalty && axis.recentWindow && axis.recentWindow > 0) {
          const recent = recentKeysByAxis.get(axis.name);
          if (recent) {
            const start = Math.max(0, recent.length - axis.recentWindow);
            for (let r = recent.length - 1; r >= start; r -= 1) {
              if (recent[r] === axis.key) {
                penalty *= axis.recentPenalty;
                break;
              }
            }
          }
        }
      }
      const adjusted = candidate.score >= 0
        ? candidate.score * penalty
        : candidate.score / Math.max(0.1, penalty);
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    for (const axis of picked.axes) {
      if (!axis.key) continue;
      let counts = seenCountsByAxis.get(axis.name);
      if (!counts) {
        counts = new Map<string, number>();
        seenCountsByAxis.set(axis.name, counts);
      }
      counts.set(axis.key, (counts.get(axis.key) ?? 0) + 1);
      if (axis.recentWindow && axis.recentWindow > 0) {
        let recent = recentKeysByAxis.get(axis.name);
        if (!recent) {
          recent = [];
          recentKeysByAxis.set(axis.name, recent);
        }
        recent.push(axis.key);
        if (recent.length > 12) recent.shift();
      }
    }
    ordered.push({ ...picked.entry, score: bestAdjusted });
  }

  // Reserve periodic out-of-network exploration slots to avoid filter bubbles.
  const exploreIndices: number[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i].source === 'explore') exploreIndices.push(i);
  }
  if (!exploreIndices.length || explorationRatio <= 0) return ordered;

  const stride = Math.max(3, Math.round(1 / explorationRatio));
  const result = [...ordered];
  let inserted = 0;
  for (let slot = stride - 1; slot < result.length && inserted < exploreIndices.length; slot += stride) {
    const currentIdx = result.findIndex((entry, idx) => idx >= slot && entry.source === 'explore');
    if (currentIdx > slot) {
      const [item] = result.splice(currentIdx, 1);
      result.splice(slot, 0, item);
      inserted += 1;
    }
  }
  return result;
}

/** Score, filter, diversify, and rank playable games & templates. */
export function scoreAndRankGames<T extends ForYouGameCandidate>(
  games: readonly T[],
  signals: HydratedForYouSignals,
  params: ForYouRankingParams = FOR_YOU_RANKING_PARAMS,
): Array<RankedForYouItem<T>> {
  const { persona, notInterestedIds, seenIds, tagAffinity, nowMs } = signals;
  const deduped = new Set<string>();
  const scored: Array<RankedForYouItem<T>> = [];

  for (const game of games) {
    if (!game.id || deduped.has(game.id) || notInterestedIds.has(game.id)) continue;
    deduped.add(game.id);

    const personaGenreMatch = Boolean(persona?.genres.includes(game.genre as any));
    const audienceUnits = gameAudienceAlignment(game, persona);
    const genreAffinity = tagAffinity.genres.get(game.genre) ?? 0;
    const audienceAffinity = game.playableAd ? (tagAffinity.audiences.get('monetize') ?? 0) * 0.5 : 0;
    const behaviorScore = Math.max(-8, Math.min(12, genreAffinity * 0.55 + audienceAffinity));

    const engagementPrior = Math.log10(Math.max(1, game.plays) + 1) * 0.9 + Math.log10(Math.max(0, game.likes) + 1) * 0.65;
    const createdMs = Date.parse(game.createdAt);
    const ageMs = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 30 * 86_400_000;
    const freshnessBoost = params.newGameBoost * halfLifeDecay(ageMs, 21);
    const embeddingScore = cosineSimilarity(signals.userEmbedding, game.embedding) * 3.0;

    let rawScore = engagementPrior + freshnessBoost + embeddingScore;
    if (personaGenreMatch) rawScore += params.personaGenreBoost;
    rawScore += audienceUnits * params.personaAudienceBoost;
    rawScore += behaviorScore;
    // Slight discovery offset so personal remix drafts do not crowd out curated templates on the first row.
    if (game.source === 'mine') rawScore -= 0.6;
    if (seenIds.has(game.id)) rawScore *= params.seenSoftDecay;

    let source: ForYouMatchSource = 'explore';
    let reasonKey: ForYouReasonKey = ageMs < 14 * 86_400_000 ? 'Fresh pick' : 'Popular pick';
    if (personaGenreMatch) {
      source = 'persona';
      reasonKey = 'Matches your genre';
    } else if (audienceUnits > 0) {
      source = 'persona';
      reasonKey = 'Matches your audience';
    } else if (behaviorScore >= 1.5) {
      source = 'behavior';
      reasonKey = 'Based on your activity';
    }

    scored.push({ item: game, score: rawScore, source, reasonKey });
  }

  // Collapse same-lineage remixes and identical titles, keeping the canonical template/newest playable game.
  scored.sort(compareDuplicatePriority);
  const seenLineages = new Set<string>();
  const seenTitles = new Set<string>();
  const uniqueScored: Array<RankedForYouItem<T>> = [];
  for (const entry of scored) {
    const game = entry.item;
    const lineageKey = game.source === 'mine'
      ? (game.remixOf && !game.titleCustomized ? game.remixOf : null)
      : game.id;
    const titleKey = normalizeTitleKey(game.title);
    const displayTitleKey = normalizeTitleKey(game.displayTitle);
    if (
      (lineageKey && seenLineages.has(lineageKey))
      || (titleKey && seenTitles.has(titleKey))
      || (displayTitleKey && seenTitles.has(displayTitleKey))
    ) {
      continue;
    }
    if (lineageKey) seenLineages.add(lineageKey);
    if (titleKey) seenTitles.add(titleKey);
    if (displayTitleKey) seenTitles.add(displayTitleKey);
    uniqueScored.push(entry);
  }

  uniqueScored.sort((a, b) => b.score - a.score);
  return applyMultiAxisDiversity(
    uniqueScored,
    game => [
      {
        name: 'creator',
        key: game.creatorKey || game.genre,
        decayFactor: params.authorDecayFactor,
        recentPenalty: 0.5,
        recentWindow: 3,
      },
      {
        name: 'genre',
        key: game.genre,
        decayFactor: params.genreDecayFactor,
        recentPenalty: 0.6,
        recentWindow: 2,
      },
      ...(game.source === 'mine'
        ? [{
            name: 'source',
            key: 'source:mine',
            decayFactor: 0.72,
            recentPenalty: 0.55,
            recentWindow: 4,
          }]
        : []),
    ],
    params.explorationRatio,
    params.decayFloor,
  );
}

/** Score, filter, diversify, and rank Community posts (combining In-Network + Out-of-Network). */
export function scoreAndRankPosts<T extends ForYouPostCandidate>(
  posts: readonly T[],
  signals: HydratedForYouSignals,
  params: ForYouRankingParams = FOR_YOU_RANKING_PARAMS,
): Array<RankedForYouItem<T>> {
  const {
    persona,
    followedCommunities,
    followedTopics,
    notInterestedIds,
    seenIds,
    targetCommunityRegions,
    targetCommunityPlatforms,
    targetPostTypes,
    tagAffinity,
    nowMs,
  } = signals;
  const deduped = new Set<string>();
  const scored: Array<RankedForYouItem<T>> = [];

  for (const post of posts) {
    if (!post.id || deduped.has(post.id) || notInterestedIds.has(post.id)) continue;
    deduped.add(post.id);

    const inNetwork = followedCommunities.has(post.gamePlatform)
      || Boolean(post.topicId && followedTopics.has(post.topicId));
    const regionMatch = targetCommunityRegions.has(post.region);
    const platformMatch = targetCommunityPlatforms.has(post.gamePlatform);
    const typeMatch = targetPostTypes.has(post.type);
    const genreMatch = Boolean(post.genre && persona?.genres.includes(post.genre as any));

    const behaviorScore = Math.max(
      -8,
      Math.min(
        12,
        (tagAffinity.platforms.get(post.gamePlatform) ?? 0) * 0.5
        + (tagAffinity.regions.get(post.region) ?? 0) * 0.35
        + (post.topicId ? (tagAffinity.topics.get(post.topicId) ?? 0) * 0.6 : 0)
        + (post.genre ? (tagAffinity.genres.get(post.genre) ?? 0) * 0.45 : 0),
      ),
    );

    const publishedMs = Date.parse(`${post.publishedAt}T00:00:00Z`);
    const ageMs = Number.isFinite(publishedMs) ? Math.max(0, nowMs - publishedMs) : 14 * 86_400_000;
    const freshness = 2.4 * halfLifeDecay(ageMs, params.postFreshnessHalfLifeDays);
    const heatScore = Math.log10(Math.max(1, post.heat) + 1) * 0.75 + (post.signal === 'official' ? 0.45 : 0);
    const embeddingScore = cosineSimilarity(signals.userEmbedding, post.embedding) * 3.0;

    let rawScore = freshness + heatScore + embeddingScore + behaviorScore;
    if (inNetwork) rawScore += params.inNetworkFollowBoost;
    if (regionMatch) rawScore += params.personaRegionBoost;
    if (platformMatch) rawScore += params.personaPlatformBoost;
    if (typeMatch) rawScore += params.personaPostTypeBoost;
    if (genreMatch) rawScore += params.personaGenreBoost * 0.65;
    if (seenIds.has(post.id)) rawScore *= params.seenSoftDecay;

    let source: ForYouMatchSource = 'explore';
    let reasonKey: ForYouReasonKey = 'Popular pick';
    if (inNetwork) {
      source = 'in_network';
      reasonKey = 'From a followed community';
    } else if (genreMatch) {
      source = 'persona';
      reasonKey = 'Matches your genre';
    } else if (regionMatch || platformMatch) {
      source = 'persona';
      reasonKey = 'Matches your target region';
    } else if (typeMatch) {
      source = 'persona';
      reasonKey = 'Matches your audience';
    } else if (behaviorScore >= 1.2) {
      source = 'behavior';
      reasonKey = 'Based on your activity';
    }

    scored.push({ item: post, score: rawScore, source, reasonKey });
  }

  scored.sort((a, b) => b.score - a.score);
  return applyMultiAxisDiversity(
    scored,
    post => [
      {
        name: 'community',
        key: normalizePostSourceCommunity(post.sourceName) || post.gamePlatform,
        decayFactor: params.authorDecayFactor,
        recentPenalty: 0.45,
        recentWindow: 3,
      },
      {
        name: 'topic',
        key: post.topicId || '',
        decayFactor: 0.62,
        recentPenalty: 0.4,
        recentWindow: 4,
      },
      {
        name: 'type',
        key: post.type,
        decayFactor: 0.85,
        recentPenalty: 0.62,
        recentWindow: 2,
      },
      {
        name: 'platform',
        key: post.gamePlatform,
        decayFactor: 0.86,
        recentPenalty: 0.7,
        recentWindow: 2,
      },
    ],
    params.explorationRatio,
    params.decayFloor,
  );
}

/** Score and rank Blue-Ocean Opportunities & Regional Trends against the creator persona. */
export function scoreAndRankOpportunities<T extends ForYouOpportunityCandidate>(
  opportunities: readonly T[],
  signals: HydratedForYouSignals,
  params: ForYouRankingParams = FOR_YOU_RANKING_PARAMS,
): Array<RankedForYouItem<T>> {
  const { persona, notInterestedIds, tagAffinity } = signals;
  const deduped = new Set<string>();
  const scored: Array<RankedForYouItem<T>> = [];

  for (const entry of opportunities) {
    if (!entry.mechanicId || deduped.has(entry.mechanicId) || notInterestedIds.has(entry.mechanicId)) continue;
    deduped.add(entry.mechanicId);
    const genreMatch = Boolean(persona?.genres.includes(entry.gameGenre as any));
    const audienceMatch = Boolean(
      persona?.audiences.some(a =>
        (a === 'casual' || a === 'monetize') ? entry.orientation === 'portrait' : entry.orientation === 'landscape',
      ),
    );
    const behavior = (tagAffinity.mechanics.get(entry.mechanicId) ?? 0) * 0.5
      + (tagAffinity.genres.get(entry.gameGenre) ?? 0) * 0.4;
    const score = (entry.opportunityScore / 20)
      + ((entry.heat ?? entry.opportunityScore) / 25)
      + (genreMatch ? params.personaGenreBoost : 0)
      + (audienceMatch ? params.personaAudienceBoost * 0.75 : 0)
      + behavior;

    const source: ForYouMatchSource = genreMatch || audienceMatch
      ? 'persona'
      : behavior >= 1
        ? 'behavior'
        : 'explore';
    const reasonKey: ForYouReasonKey = genreMatch
      ? 'Matches your genre'
      : audienceMatch
        ? 'Matches your audience'
        : behavior >= 1
          ? 'Based on your activity'
          : 'Popular pick';

    scored.push({ item: entry, score, source, reasonKey });
  }

  return scored.sort((a, b) => b.score - a.score);
}

/** Stage 5 (Blending Pipeline): interleave playable games, market opportunities, and community posts. */
export function blendForYouStream<TGame, TPost, TOpportunity>({
  games,
  posts,
  opportunities,
  filterMode = 'all',
}: {
  games: readonly RankedForYouItem<TGame>[];
  posts: readonly RankedForYouItem<TPost>[];
  opportunities: readonly RankedForYouItem<TOpportunity>[];
  filterMode?: ForYouFeedFilterMode;
}): Array<ForYouStreamBlock<TGame, TPost, TOpportunity>> {
  const blocks: Array<ForYouStreamBlock<TGame, TPost, TOpportunity>> = [];

  if (filterMode === 'games') {
    const chunkSize = 12;
    for (let i = 0, batch = 0; i < games.length; i += chunkSize, batch += 1) {
      blocks.push({
        kind: 'games_row',
        id: batch === 0 ? 'games-all' : `games-all-${batch}`,
        items: games.slice(i, i + chunkSize),
      });
    }
    return blocks;
  }

  if (filterMode === 'community') {
    const oppQueue = [...opportunities];
    let oppBatch = 0;
    const pushOppBatch = () => {
      if (oppQueue.length === 0) return;
      blocks.push({
        kind: 'opportunities_strip',
        id: oppBatch === 0 ? 'opps-top' : `opps-community-${oppBatch}`,
        items: oppQueue.splice(0, 3),
      });
      oppBatch += 1;
    };

    pushOppBatch();
    for (let i = 0; i < posts.length; i += 1) {
      blocks.push({ kind: 'community_post', id: `post-${i}`, item: posts[i] });
      if ((i + 1) % 6 === 0 && oppQueue.length > 0) {
        pushOppBatch();
      }
    }
    while (oppQueue.length > 0) {
      pushOppBatch();
    }
    return blocks;
  }

  const gameQueue = [...games];
  const postQueue = [...posts];
  const oppQueue = [...opportunities];
  let gameBatch = 0;
  let postIndex = 0;
  let oppBatch = 0;

  const pushGamesBatch = (count: number) => {
    if (gameQueue.length === 0) return;
    const chunk = gameQueue.splice(0, count);
    blocks.push({ kind: 'games_row', id: `games-${gameBatch++}`, items: chunk });
  };
  const pushPostsBatch = (count: number) => {
    for (let i = 0; i < count && postQueue.length > 0; i += 1) {
      const next = postQueue.shift()!;
      blocks.push({ kind: 'community_post', id: `post-${postIndex++}`, item: next });
    }
  };
  const pushOpportunitiesBatch = (count: number) => {
    if (oppQueue.length === 0) return;
    const chunk = oppQueue.splice(0, count);
    blocks.push({
      kind: 'opportunities_strip',
      id: oppBatch === 0 ? 'opps-main' : `opps-${oppBatch}`,
      items: chunk,
    });
    oppBatch += 1;
  };

  pushGamesBatch(6);
  pushPostsBatch(2);
  pushOpportunitiesBatch(3);

  let cycle = 1;
  while (gameQueue.length > 0 || postQueue.length > 0 || oppQueue.length > 0) {
    pushGamesBatch(6);
    pushPostsBatch(2);
    if (cycle % 3 === 0 || (gameQueue.length === 0 && postQueue.length === 0)) {
      pushOpportunitiesBatch(3);
    }
    cycle += 1;
  }

  return blocks;
}
