/**
 * Shared contract for Game Creator Persona, behavior action events, and cross-domain
 * preference mappers connecting templates, Community feed, and Leaderboards.
 */
import { gameGenres, type GameGenre } from './game-contract.ts';

export const GAME_PERSONA_REGIONS = ['global', 'cn', 'us', 'jp-kr', 'sea', 'eu', 'latam'] as const;
export type GamePersonaRegion = typeof GAME_PERSONA_REGIONS[number];

export const GAME_PERSONA_AUDIENCES = ['casual', 'core', 'social', 'monetize'] as const;
export type GamePersonaAudience = typeof GAME_PERSONA_AUDIENCES[number];

export const GAME_PIXEL_AVATAR_IDS = [
  'slime',
  'knight',
  'dragon',
  'ghost',
  'astronaut',
  'cat-mage',
  'cyber-ninja',
  'arcade',
  'mimic',
  'robo-duck',
  'star-fox',
  'mushroom',
] as const;
export type GamePixelAvatarId = typeof GAME_PIXEL_AVATAR_IDS[number];

export const GAME_AVATAR_BACKDROPS = ['mint', 'sky', 'amber', 'rose', 'violet', 'slate'] as const;
export type GameAvatarBackdrop = typeof GAME_AVATAR_BACKDROPS[number];

export const GAME_FOR_YOU_ACTIONS = [
  'play_15s',
  'remix',
  'make_like_this',
  'share',
  'like',
  'react',
  'open_detail',
  'follow',
  'not_interested',
  'quick_skip',
] as const;
export type GameForYouActionType = typeof GAME_FOR_YOU_ACTIONS[number];

export const CREATOR_USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{2,29}$/;

export type GameCreatorPersona = {
  username: string;
  displayName: string;
  avatarId: GamePixelAvatarId;
  avatarBackdrop: GameAvatarBackdrop;
  genres: GameGenre[];
  regions: GamePersonaRegion[];
  audiences: GamePersonaAudience[];
  bio?: string;
  onboardingCompletedAt: string | null;
  onboardingDismissedAt: string | null;
  creditRewardClaimedAt: string | null;
  creditRewardUsd: number;
  updatedAt: string;
};

/** Normalize a creator `@username` handle, returning `null` if invalid. */
export function normalizeCreatorUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return CREATOR_USERNAME_PATTERN.test(cleaned) ? cleaned : null;
}

/** Derive a valid URL-safe creator `@username` slug from any display name or salt. */
export function slugifyCreatorUsername(seedName: string, salt = ''): string {
  const input = seedName.trim().toLowerCase();
  let slug = input
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .replace(/[-_]{2,}/g, '-')
    .slice(0, 26)
    .replace(/[-_]+$/g, '');
  if (salt) {
    const cleanSalt = salt.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6);
    if (cleanSalt) {
      const prefix = slug ? slug.slice(0, Math.max(3, 29 - cleanSalt.length)) : 'maker';
      slug = `${prefix}-${cleanSalt}`;
    }
  }
  if (!slug || slug.length < 3 || !/^[a-z0-9]/.test(slug)) {
    let hash = 2166136261;
    const source = `${seedName}|${salt}` || 'opengame';
    for (let i = 0; i < source.length; i += 1) {
      hash ^= source.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const code = (hash >>> 0).toString(36).slice(0, 5).padStart(4, '0');
    slug = slug && /^[a-z0-9]/.test(slug) ? `${slug}-${code}` : `pixel-maker-${code}`;
  }
  return slug.slice(0, 30).replace(/[-_]+$/g, '') || 'pixel-maker';
}

const CREATOR_PROFILE_PUBLISH_PREFIX = 'creator-profile-';
const CREATOR_PROFILE_PUBLISH_RE = /^creator-profile-([a-z0-9][a-z0-9_-]{2,29})$/;

/** Build the cloud `web-publish` HTML target ID for a creator's public profile page. */
export function creatorProfilePublishId(username: string): string {
  const normalized = normalizeCreatorUsername(username) ?? slugifyCreatorUsername(username);
  return `${CREATOR_PROFILE_PUBLISH_PREFIX}${normalized}`;
}

/** Extract the creator username from a `creator-profile-<username>` publish target ID, if matched. */
export function parseCreatorProfilePublishId(targetId: string): string | null {
  const match = CREATOR_PROFILE_PUBLISH_RE.exec(targetId.trim().toLowerCase());
  return match ? match[1] : null;
}

export type GameActionTags = {
  genres?: string[];
  platforms?: string[];
  regions?: string[];
  topics?: string[];
  audiences?: string[];
  mechanics?: string[];
};

export type GameActionEvent = {
  id: string;
  itemId: string;
  kind: 'game' | 'community_post' | 'opportunity';
  action: GameForYouActionType;
  tags: GameActionTags;
  dwellMs?: number;
  ts: string;
};

export const GAME_CREDIT_REWARD_USD = 0.1;
export const GAME_ACTION_HISTORY_LIMIT = 200;

const genreSet = new Set<string>(gameGenres);
const regionSet = new Set<string>(GAME_PERSONA_REGIONS);
const audienceSet = new Set<string>(GAME_PERSONA_AUDIENCES);
const avatarSet = new Set<string>(GAME_PIXEL_AVATAR_IDS);
const backdropSet = new Set<string>(GAME_AVATAR_BACKDROPS);
const actionSet = new Set<string>(GAME_FOR_YOU_ACTIONS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) return null;
  return new Date(trimmed).toISOString();
}

function cleanList<T extends string>(raw: unknown, allowed: Set<string>, limit: number): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!allowed.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed as T);
    if (out.length >= limit) break;
  }
  return out;
}

function cleanTagList(raw: unknown, limit = 16): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 64);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out.length ? out : undefined;
}

/** Create a fresh default creator persona ready for immediate local preview or onboarding. */
export function defaultGamePersona(seedName = 'PixelMaker'): GameCreatorPersona {
  const cleaned = seedName.trim().slice(0, 48) || 'PixelMaker';
  return {
    username: slugifyCreatorUsername(cleaned),
    displayName: cleaned,
    avatarId: 'slime',
    avatarBackdrop: 'mint',
    genres: [],
    regions: [],
    audiences: [],
    onboardingCompletedAt: null,
    onboardingDismissedAt: null,
    creditRewardClaimedAt: null,
    creditRewardUsd: 0,
    updatedAt: new Date().toISOString(),
  };
}

/** Validate and sanitize an untrusted persona payload from storage or HTTP input. */
export function normalizeGamePersona(raw: unknown): GameCreatorPersona | null {
  if (!isPlainObject(raw)) return null;
  const displayName = typeof raw.displayName === 'string'
    ? raw.displayName.trim().slice(0, 48)
    : '';
  const resolvedDisplayName = displayName || 'PixelMaker';
  const username = normalizeCreatorUsername(raw.username) ?? slugifyCreatorUsername(resolvedDisplayName);
  const avatarId = typeof raw.avatarId === 'string' && avatarSet.has(raw.avatarId)
    ? (raw.avatarId as GamePixelAvatarId)
    : 'slime';
  const avatarBackdrop = typeof raw.avatarBackdrop === 'string' && backdropSet.has(raw.avatarBackdrop)
    ? (raw.avatarBackdrop as GameAvatarBackdrop)
    : 'mint';
  const genres = cleanList<GameGenre>(raw.genres, genreSet, 7);
  const regions = cleanList<GamePersonaRegion>(raw.regions, regionSet, 7);
  const audiences = cleanList<GamePersonaAudience>(raw.audiences, audienceSet, 4);
  const bio = typeof raw.bio === 'string' && raw.bio.trim()
    ? raw.bio.trim().slice(0, 160)
    : undefined;
  const onboardingCompletedAt = cleanIsoOrNull(raw.onboardingCompletedAt);
  const onboardingDismissedAt = cleanIsoOrNull(raw.onboardingDismissedAt);
  const creditRewardClaimedAt = cleanIsoOrNull(raw.creditRewardClaimedAt);
  const creditRewardUsd = creditRewardClaimedAt
    ? GAME_CREDIT_REWARD_USD
    : (typeof raw.creditRewardUsd === 'number' && Number.isFinite(raw.creditRewardUsd) && raw.creditRewardUsd > 0
      ? Math.min(10, Math.round(raw.creditRewardUsd * 100) / 100)
      : 0);
  const updatedAt = cleanIsoOrNull(raw.updatedAt) ?? new Date().toISOString();

  return {
    username,
    displayName: resolvedDisplayName,
    avatarId,
    avatarBackdrop,
    genres,
    regions,
    audiences,
    ...(bio ? { bio } : {}),
    onboardingCompletedAt,
    onboardingDismissedAt,
    creditRewardClaimedAt,
    creditRewardUsd,
    updatedAt,
  };
}

/** Validate and sanitize a single behavioral signal event before recording it in the action sequence. */
export function normalizeGameActionEvent(raw: unknown): GameActionEvent | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 80) : '';
  const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim().slice(0, 120) : '';
  const kind = raw.kind === 'game' || raw.kind === 'community_post' || raw.kind === 'opportunity'
    ? raw.kind
    : null;
  const action = typeof raw.action === 'string' && actionSet.has(raw.action)
    ? (raw.action as GameForYouActionType)
    : null;
  if (!id || !itemId || !kind || !action) return null;

  const rawTags = isPlainObject(raw.tags) ? raw.tags : {};
  const tags: GameActionTags = {};
  const genres = cleanTagList(rawTags.genres);
  const platforms = cleanTagList(rawTags.platforms);
  const regions = cleanTagList(rawTags.regions);
  const topics = cleanTagList(rawTags.topics);
  const audiences = cleanTagList(rawTags.audiences);
  const mechanics = cleanTagList(rawTags.mechanics);
  if (genres) tags.genres = genres;
  if (platforms) tags.platforms = platforms;
  if (regions) tags.regions = regions;
  if (topics) tags.topics = topics;
  if (audiences) tags.audiences = audiences;
  if (mechanics) tags.mechanics = mechanics;

  const dwellMs = typeof raw.dwellMs === 'number' && Number.isFinite(raw.dwellMs) && raw.dwellMs >= 0
    ? Math.min(3_600_000, Math.round(raw.dwellMs))
    : undefined;
  const ts = cleanIsoOrNull(raw.ts) ?? new Date().toISOString();

  return {
    id,
    itemId,
    kind,
    action,
    tags,
    ...(dwellMs !== undefined ? { dwellMs } : {}),
    ts,
  };
}

/** Whether the creator has actively saved preferences or completed onboarding. */
export function isGamePersonaConfigured(persona: GameCreatorPersona | null | undefined): boolean {
  if (!persona) return false;
  return Boolean(
    persona.onboardingCompletedAt
    || persona.genres.length > 0
    || persona.regions.length > 0
    || persona.audiences.length > 0,
  );
}

const REGION_TO_COMMUNITY_REGIONS: Record<GamePersonaRegion, readonly string[]> = {
  global: ['global'],
  cn: ['cn'],
  us: ['us', 'global'],
  'jp-kr': ['jp', 'kr'],
  sea: ['sea'],
  eu: ['eu', 'uk', 'tr'],
  latam: ['br'],
};

const REGION_TO_COMMUNITY_PLATFORMS: Record<GamePersonaRegion, readonly string[]> = {
  global: ['web', 'steam', 'roblox', 'poki', 'itch', 'crazygames'],
  cn: ['wechat', 'douyin', 'taptap'],
  us: ['steam', 'roblox', 'web', 'poki', 'itch', 'discord'],
  'jp-kr': ['mobile', 'steam', 'web', 'youtube'],
  sea: ['mobile', 'web', 'roblox', 'telegram'],
  eu: ['steam', 'web', 'poki', 'crazygames', 'itch'],
  latam: ['mobile', 'web', 'roblox', 'poki'],
};

/** Map creator target markets to Community feed region codes. */
export function personaRegionsToCommunityRegions(regions: readonly GamePersonaRegion[]): string[] {
  const out = new Set<string>();
  for (const region of regions) {
    for (const mapped of REGION_TO_COMMUNITY_REGIONS[region] ?? []) out.add(mapped);
  }
  return [...out];
}

/** Map creator target markets to primary game distribution platforms in the Community feed. */
export function personaRegionsToCommunityPlatforms(regions: readonly GamePersonaRegion[]): string[] {
  const out = new Set<string>();
  for (const region of regions) {
    for (const mapped of REGION_TO_COMMUNITY_PLATFORMS[region] ?? []) out.add(mapped);
  }
  return [...out];
}

/** Pick the primary Leaderboards trend region for the creator persona, falling back to locale. */
export function personaRegionsToTrendRegion(
  regions: readonly GamePersonaRegion[],
  locale = 'en',
): 'global' | 'cn' | 'us' | 'jp-kr' | 'h5' {
  for (const region of regions) {
    if (region === 'cn') return 'cn';
    if (region === 'us') return 'us';
    if (region === 'jp-kr') return 'jp-kr';
    if (region === 'sea' || region === 'latam') return 'h5';
    if (region === 'global' || region === 'eu') return 'global';
  }
  const normalized = locale.toLowerCase();
  if (normalized.startsWith('zh')) return 'cn';
  if (normalized.startsWith('ja') || normalized.startsWith('ko')) return 'jp-kr';
  return 'global';
}

const AUDIENCE_TO_COMMUNITY_TYPES: Record<GamePersonaAudience, readonly ('earnings' | 'platform' | 'howto' | 'trend')[]> = {
  casual: ['trend', 'platform'],
  core: ['howto', 'trend'],
  social: ['trend', 'platform'],
  monetize: ['earnings', 'platform'],
};

/** Map creator audience goals to Community post types. */
export function personaAudiencesToCommunityTypes(
  audiences: readonly GamePersonaAudience[],
): Array<'earnings' | 'platform' | 'howto' | 'trend'> {
  const out = new Set<'earnings' | 'platform' | 'howto' | 'trend'>();
  for (const audience of audiences) {
    for (const type of AUDIENCE_TO_COMMUNITY_TYPES[audience] ?? []) out.add(type);
  }
  return [...out];
}

const AUDIENCE_TO_PLATFORMS: Record<GamePersonaAudience, readonly string[]> = {
  casual: ['web', 'poki', 'crazygames', 'wechat', 'douyin', 'mobile'],
  core: ['steam', 'itch', 'taptap'],
  social: ['roblox', 'discord', 'youtube', 'telegram'],
  monetize: ['wechat', 'douyin', 'poki', 'crazygames', 'mobile', 'steam'],
};

/** Map creator audience goals to relevant distribution platforms. */
export function personaAudiencesToPlatforms(audiences: readonly GamePersonaAudience[]): string[] {
  const out = new Set<string>();
  for (const audience of audiences) {
    for (const platform of AUDIENCE_TO_PLATFORMS[audience] ?? []) out.add(platform);
  }
  return [...out];
}
