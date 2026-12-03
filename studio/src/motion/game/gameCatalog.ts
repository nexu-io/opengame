import { getCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import { readSwrCache, writeSwrCache } from '../swrCache';
import { apiUrl } from '../../../../shared/api-paths';
import { compareGameCatalogOrder, gameGenreLabels, gameGenres, gameSettings, gameStyles, isListedGameTemplate, type GameBrief, type GameCard, type GameCatalog, type GameCreated, type GameGenre, type GameRemixOptions, type GameSetting, type GameStyle, type GameTrailer, type GameHandoff } from '../../../../shared/game-contract';
import { buildCommunityGameCard, COMMUNITY_GAME_BRIEFS, COMMUNITY_MORE_GAMES, CURATED_COMMUNITY_SHOWCASE, type CommunityShowcaseEntry } from '../../../../shared/community-games';
import { motionApi } from '../useWorkspace';
import { injectGameAudioBridgeText } from './gameAudioPref';
import { isLocalGamePreviewUrl } from '../../../../shared/local-game-preview';

export const genreLabels: Record<GameGenre, string> = gameGenreLabels;
export const styleLabels: Record<GameStyle, string> = { pixel: 'Pixel art', minimal: 'Minimalist', ascii: 'ASCII art', voxel: 'Voxel', anime: 'Anime', '3d': '3D' };
export const settingLabels: Record<GameSetting, string> = { medieval: 'Medieval', cyberpunk: 'Cyberpunk', retro: 'Retro', modern: 'Modern', space: 'Outer space', fantasy: 'Fantasy' };
/** Example briefs for each genre and the generic game input placeholder. */
export const genrePlaceholders: Record<GameGenre | 'none', string> = {
  none: 'Describe the game you want to make',
  shooter: 'A wave shooter where you defend a space station',
  platformer: 'A pixel platformer with a boss fight at the end',
  story: 'A branching mystery told through letters',
  casual: 'A one-tap game you can play with one thumb',
  racing: 'A night-time street race with drifting',
  horror: 'A dark maze where something follows your torch',
  strategy: 'A tower defense game where you place turrets to stop enemy waves',
};

/** The brief sent to the Agent: chosen options first, then the user's words. */
export function composeBrief({ prompt, genre, style, setting, multiplayer }: GameBrief) {
  const parts = [style && `${styleLabels[style]} style`, multiplayer && 'with multiplayer', genre && genreLabels[genre], setting && `${settingLabels[setting]} setting`].filter(Boolean);
  return [parts.join(', '), prompt.trim()].filter(Boolean).join('. ');
}

// Bundled templates keep Explore usable while the local service is starting or older than this Studio.
const bundledMeta = import.meta.glob('../../../../templates/games/*/game.json', { eager: true, import: 'default' }) as Record<string, Omit<GameCard, 'playUrl' | 'cover' | 'reaction' | 'favorite' | 'source' | 'remixOf'> & { cover: string }>;
const bundledPages = import.meta.glob('../../../../templates/games/*/index.html', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const folder = (path: string) => path.split('/').slice(-2, -1)[0];


// Original browser games shared publicly by their creators. They open on the creator's page and are not
// copied into OpenMotion; covers are frames from the creators' own posts, credited on each card.
const communityCovers = import.meta.glob('./community/*.jpg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const communityCard = (item: CommunityShowcaseEntry): GameCard =>
  buildCommunityGameCard(item, communityCovers[`./community/${item.id}.jpg`] ?? null);
export const communityGames: GameCard[] = CURATED_COMMUNITY_SHOWCASE.map(communityCard);

// More viral games collected from social media (shared/community-more-games.json), merged by view count after the curated six.
const genreIds = new Set<string>(gameGenres);
const moreViews = new Map<string, number>(
  CURATED_COMMUNITY_SHOWCASE.map(item => ['community-' + item.id, item.views?.value ?? 0]),
);
for (const item of [...COMMUNITY_MORE_GAMES].filter(item => item.url && genreIds.has(item.genre)).sort((a, b) => (b.views?.value ?? 0) - (a.views?.value ?? 0))) {
  if (communityGames.some(game => game.id === 'community-' + item.id)) continue;
  const game = communityCard(item);
  communityGames.push(game);
  moreViews.set(game.id, item.views?.value ?? 0);
}
/** A game the market lists: published and not one of the user's own games. Shared by the template grid and the leaderboards. */
export const isMarketGame = (game: Pick<GameCard, 'source' | 'status'>) => game.source !== 'mine' && game.status === 'published';

/** Views on each social-media game's original X post (2026-11-20), read by the leaderboards. */
export const communityPostViews: ReadonlyMap<string, number> = moreViews;
// One ranking for every social-media game: views on the creator's original X post (2026-11-20).
communityGames.sort((a, b) => (moreViews.get(b.id) ?? 0) - (moreViews.get(a.id) ?? 0));
// Only games that play inside OpenMotion are listed; ones that run solely on the creator's site are left out for now.
for (let index = communityGames.length - 1; index >= 0; index--) if (!communityGames[index].external?.embeddable) communityGames.splice(index, 1);

/** 做同款 for a community game: an original game built from a detailed brief (goal, controls, rules, art, assets, acceptance), never a copy. */
export function communityRemixPrompt(game: GameCard) {
  const brief = COMMUNITY_GAME_BRIEFS[game.id.replace(/^community-/, '')];
  const lead = `Make an original game in the spirit of "${game.title}". Use original characters, names, story and art; do not copy its code or assets.`;
  return brief ? `${lead}\nFollow this brief, including every acceptance check:\n${JSON.stringify(brief, null, 2)}` : `${lead} ${game.description}`;
}

/** Agent instructions are returned once at creation; keep them so a draft or failed game can be handed over again. */
const instructionKey = 'om-game-instructions';
export function rememberInstruction(id: string, instruction: string) {
  if (getCachedCloudDisklessMode()) {
    writeSwrCache('private', `${instructionKey}:${id}`, instruction);
    return;
  }
  try { const all = JSON.parse(localStorage.getItem(instructionKey) || '{}'); all[id] = instruction; localStorage.setItem(instructionKey, JSON.stringify(all)); } catch { /* storage may be unavailable */ }
}
export function storedInstruction(id: string): string | null {
  if (getCachedCloudDisklessMode()) return readSwrCache('private', `${instructionKey}:${id}`);
  try { return JSON.parse(localStorage.getItem(instructionKey) || '{}')[id] ?? null; } catch { return null; }
}

/** Links that only open on this computer must not be presented as shareable. */
export const isLocalOnly = (url: string) => url.startsWith('blob:') || isLocalGamePreviewUrl(url)
  || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/.test(new URL(url, location.href).href);

// Covers and figures for the genre, style and setting pickers.
const optionArt = import.meta.glob('./art/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const art = (name: string) => optionArt[`./art/${name}.webp`] ?? null;
export const genreCovers = Object.fromEntries(gameGenres.map(genre => [genre, art('genre-' + genre)])) as Record<GameGenre, string | null>;
// See art/SOURCES.md for the generated genre figures and their provenance.
export const genreFigures = Object.fromEntries(gameGenres.map(genre => [genre, art('genre-figure-' + genre)])) as Record<GameGenre, string | null>;
export const styleCovers = Object.fromEntries(gameStyles.map(style => [style, art('style-' + style)])) as Record<GameStyle, string | null>;
export const settingCovers = Object.fromEntries(gameSettings.map(setting => [setting, art('setting-' + setting)])) as Record<GameSetting, string | null>;

// Template covers and assets stay in the template folder and are served by the local game service, so they
// are not bundled twice. Without the service (the only time this list is shown), a card uses its genre artwork.
export const bundledGames: GameCard[] = Object.entries(bundledMeta)
  .map(([path, meta]): GameCard => {
    const id = folder(path);
    return { ...meta, id, cover: genreCovers[meta.genre] ?? null, playUrl: `bundled:${id}`, reaction: 0, favorite: false, source: 'template', remixOf: null };
  })
  .filter(game => isListedGameTemplate(game.id))
  .sort(compareGameCatalogOrder);

/** A bundled page that loads sibling files (./assets/..., ./src/..., ./app.part0.js) cannot run from a blob URL. */
export const needsGameService = (html: string) => /["'(]\.?\/?(?:assets|src)\/|["']\.\/[^"']+\.(?:js|css|json|wasm)\b|<(?:script|link)\b[^>]+(?:src|href)=["'](?!https?:|data:|blob:|#)/i.test(html);

const gamePreviewFramePathPattern =
  /^\/(?:motion-|cloud-)?api\/games\/[A-Za-z0-9._%-]+\/play\/(?:~t\/[A-Za-z0-9._~%-]+\/)?index\.html$/;

function isGamePreviewFrameUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  if (isLocalGamePreviewUrl(value)) return true;
  try {
    const url = new URL(value, window.location.href);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username
      && !url.password
      && gamePreviewFramePathPattern.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function hasPathPreviewToken(value: string | null | undefined): boolean {
  if (!value || !isGamePreviewFrameUrl(value)) return false;
  try {
    const url = new URL(value, window.location.href);
    return /\/play\/~t\/[A-Za-z0-9._~%-]+\/index\.html$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isIsolatedGameFrame(url: string | null): boolean {
  if (!url || !isGamePreviewFrameUrl(url)) return false;
  try {
    return new URL(url, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

type PreviewOriginCacheEntry = { url: string | null; expiresAtMs?: number };
const PREVIEW_TOKEN_REFRESH_MARGIN_MS = 30_000;
const previewOriginCache = new Map<string, PreviewOriginCacheEntry>();
const previewOriginPending = new Map<string, Promise<string | null>>();
const previewWarmSent = new Set<string>();

function normalizeExpiresAtMs(expiresAt?: number | string | null): number | undefined {
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) return expiresAt;
  if (typeof expiresAt === 'string' && expiresAt.trim()) {
    const parsed = Date.parse(expiresAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parsePreviewParams(path?: string): { rev?: string; templatePublicationId?: string } {
  if (!path) return {};
  try {
    const parsed = new URL(path, 'https://studio.invalid');
    return {
      rev: parsed.searchParams.get('rev') || undefined,
      templatePublicationId: parsed.searchParams.get('templatePublicationId') || undefined,
    };
  } catch {
    return {};
  }
}

function previewCacheKey(id: string, path?: string): string {
  const { rev, templatePublicationId } = parsePreviewParams(path);
  return `${id}\0${getCachedCloudDisklessMode() ? (rev ?? '') : ''}\0${templatePublicationId ?? ''}`;
}

function getFreshCachedPreviewOrigin(key: string): { hit: boolean; url: string | null } {
  const entry = previewOriginCache.get(key);
  if (!entry) return { hit: false, url: null };
  if (typeof entry.expiresAtMs === 'number' && entry.expiresAtMs - PREVIEW_TOKEN_REFRESH_MARGIN_MS <= Date.now()) {
    previewOriginCache.delete(key);
    return { hit: false, url: null };
  }
  return { hit: true, url: entry.url };
}

function applyPreviewOrigin(originHref: string | null, path: string): string {
  if (originHref && (isIsolatedGameFrame(originHref) || hasPathPreviewToken(originHref))) {
    const preview = new URL(originHref, window.location.href);
    const original = new URL(path, window.location.href);
    preview.search = original.search;
    preview.hash = original.hash;
    return originHref.startsWith('/') ? `${preview.pathname}${preview.search}${preview.hash}` : preview.href;
  }
  return path;
}

function sendPreviewWarmPing(id: string): void {
  if (!id || previewWarmSent.has(id)) return;
  previewWarmSent.add(id);
  void motionApi<{ url: string | null }>(`/games/${encodeURIComponent(id)}/preview-url?warm=1`)
    .catch(() => {
      previewWarmSent.delete(id);
    });
}

function fetchPreviewOrigin(id: string, warm = false, path?: string): Promise<string | null> {
  const key = previewCacheKey(id, path);
  const cached = getFreshCachedPreviewOrigin(key);
  if (cached.hit) {
    if (warm && !previewWarmSent.has(id)) sendPreviewWarmPing(id);
    return Promise.resolve(cached.url);
  }
  const existing = previewOriginPending.get(key);
  if (existing) {
    if (warm && !previewWarmSent.has(id)) sendPreviewWarmPing(id);
    return existing;
  }
  if (warm) previewWarmSent.add(id);
  const params = new URLSearchParams();
  if (warm) params.set('warm', '1');
  const { rev, templatePublicationId } = parsePreviewParams(path);
  if (templatePublicationId) params.set('templatePublicationId', templatePublicationId);
  if (rev && getCachedCloudDisklessMode()) params.set('rev', rev);
  const query = params.size > 0 ? `?${params.toString()}` : '';
  const pending = motionApi<{ url: string | null; expiresAt?: number | string }>(`/games/${encodeURIComponent(id)}/preview-url${query}`)
    .then(({ url, expiresAt }) => {
      const resolved = url && (isIsolatedGameFrame(url) || hasPathPreviewToken(url)) ? url : null;
      const expiresAtMs = normalizeExpiresAtMs(expiresAt);
      previewOriginCache.set(key, {
        url: resolved,
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
      });
      previewOriginPending.delete(key);
      return resolved;
    })
    .catch(() => {
      if (warm) previewWarmSent.delete(id);
      previewOriginPending.delete(key);
      return null;
    });
  previewOriginPending.set(key, pending);
  return pending;
}

export function getCachedGameFrameUrl(id: string, path: string): string | null {
  const exact = getFreshCachedPreviewOrigin(previewCacheKey(id, path));
  if (exact.hit) return applyPreviewOrigin(exact.url, path);
  const { rev, templatePublicationId } = parsePreviewParams(path);
  if (!templatePublicationId && (!getCachedCloudDisklessMode() || !rev)) {
    const prefetched = getFreshCachedPreviewOrigin(previewCacheKey(id));
    if (prefetched.hit) return applyPreviewOrigin(prefetched.url, path);
  }
  return null;
}

export function prefetchGameFrameUrl(id: string, options?: { warm?: boolean }): void {
  if (!id) return;
  const warm = Boolean(options?.warm);
  const key = previewCacheKey(id);
  if (warm) {
    if (getFreshCachedPreviewOrigin(key).hit && previewWarmSent.has(id)) return;
    void fetchPreviewOrigin(id, true);
    return;
  }
  if (getFreshCachedPreviewOrigin(key).hit || previewOriginPending.has(key)) return;
  void fetchPreviewOrigin(id, false);
}

export async function resolveGameFrameUrl(id: string, path: string) {
  try {
    const originHref = await fetchPreviewOrigin(id, false, path);
    return applyPreviewOrigin(originHref, path);
  } catch { /* Older or offline Studio servers still have the default sandbox. */ }
  return path;
}

export type GameLoadPhase =
  | 'idle'
  | 'cached'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'ready'
  | 'failed';

export interface GameLoadStatus {
  id: string;
  phase: GameLoadPhase;
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  attempt: number;
  cached: boolean;
  error?: string;
}

/** Read current hosted bundle download/extraction progress without triggering a download. */
export async function fetchGameLoadStatus(id: string): Promise<GameLoadStatus | null> {
  if (!id) return null;
  try {
    const response = await fetch(apiUrl(`games/${encodeURIComponent(id)}/load-status`), {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Partial<GameLoadStatus> | null;
    if (!data || typeof data.phase !== 'string') return null;
    return {
      id: typeof data.id === 'string' ? data.id : id,
      phase: data.phase,
      downloadedBytes: Number(data.downloadedBytes) || 0,
      totalBytes: Number(data.totalBytes) || 0,
      bytesPerSec: Number(data.bytesPerSec) || 0,
      attempt: Number(data.attempt) || 0,
      cached: Boolean(data.cached),
      ...(typeof data.error === 'string' ? { error: data.error } : {}),
    };
  } catch {
    return null;
  }
}

/** Abort and reset any in-progress or failed bundle download so a user retry starts clean. */
export async function resetGameLoad(id: string): Promise<void> {
  if (!id) return;
  try {
    await fetch(apiUrl(`games/${encodeURIComponent(id)}/load-reset`), { method: 'POST' });
  } catch {
    /* Ignore transient reset failures when retrying locally. */
  }
}

export function gameTrialPath(id: string, templatePublicationId?: string) {
  const path = `/motion-api/games/${encodeURIComponent(id)}/play/index.html`;
  return templatePublicationId ? `${path}?templatePublicationId=${encodeURIComponent(templatePublicationId)}` : path;
}

export function gameTrialPublication(url?: string) {
  if (!url || !/^\/(?:motion-api|cloud-api)\/games\//.test(url)) return undefined;
  return new URL(url, 'https://studio.invalid').searchParams.get('templatePublicationId') || undefined;
}

/** A published template copy already has a playable entry while its workspace lifecycle is draft. */
export const isPlayableRemixDraft = (game: GameCard) => game.source === 'mine' && game.status === 'draft' && Boolean(game.remixOfPublicationId);

/** Resolve a playable URL. Service URLs go through the Studio proxy; bundled pages become blob URLs. */
export async function playableUrl(game: GameCard) {
  if (game.external) return game.external.url;
  if (game.playUrl.startsWith('bundled:')) {
    const load = Object.entries(bundledPages).find(([path]) => folder(path) === game.id)?.[1];
    if (!load) throw new Error('Start the local game service to play this template.');
    const html = await load();
    if (needsGameService(html)) throw new Error('Start the local game service to play this template.');
    return URL.createObjectURL(new Blob([injectGameAudioBridgeText(html)], { type: 'text/html' }));
  }
  const path = game.templatePublicationId ? gameTrialPath(game.id, game.templatePublicationId) : game.playUrl.replace(/^\/api\//, '/motion-api/');
  return (game.source === 'template' || getCachedCloudDisklessMode()) && !game.multiplayer ? resolveGameFrameUrl(game.id, path) : path;
}

/** The game's entry HTML, shown in the project view's code tab. */
export async function gameSource(game: GameCard) {
  if (game.playUrl.startsWith('bundled:')) {
    const load = Object.entries(bundledPages).find(([path]) => folder(path) === game.id)?.[1];
    return load ? load() : '';
  }
  const response = await fetch(game.playUrl.replace(/^\/api\//, '/motion-api/'));
  if (!response.ok) throw new Error(String(response.status));
  return response.text();
}

// A relative cover is a file inside the game folder, served next to the game.
export const coverUrl = (game: Pick<GameCard, 'id' | 'cover'>) => game.cover && !game.cover.startsWith('/') && !/^(blob|data|https?):/.test(game.cover)
  ?`/motion-api/games/${encodeURIComponent(game.id)}/play/${game.cover}` : game.cover?.replace(/^\/api\//, '/motion-api/') ?? null;

export interface GameInteractionSummary {
  id: string;
  gameId: string;
  source: 'template' | 'community' | 'mine' | 'share';
  reaction: -1 | 0 | 1;
  favorite: boolean;
  likes: number;
  dislikes: number;
  favorites: number;
  plays: number;
}

export interface GameSearchExternalInfo {
  url: string;
  author: string;
  postUrl: string;
  model: string;
  embeddable: boolean;
}

export interface GameSearchTemplateItem {
  id: string;
  title: string;
  description: string;
  genre: GameGenre;
  style: GameStyle | null;
  cover: string | null;
  source: 'template' | 'community';
  templatePublicationId?: string;
  external?: GameSearchExternalInfo;
  tags?: string[];
  i18n?: Record<string, { title?: string; description?: string }>;
}

export interface GameSearchProjectItem {
  id: string;
  title: string;
  description: string;
  genre: GameGenre;
  style: GameStyle | null;
  status: GameCard['status'];
  cover: string | null;
  revision: string;
  updatedAt: string;
}

export interface GameSearchResponse {
  query: string;
  templates: GameSearchTemplateItem[];
  projects: GameSearchProjectItem[];
}

/** Merge either a full `GameCard` (local service) or a cloud `GameInteractionSummary` into an existing card. */
export function mergeGameInteraction(
  game: GameCard,
  patch: GameCard | GameInteractionSummary | Partial<GameInteractionSummary>,
): GameCard {
  const title = 'title' in patch && typeof patch.title === 'string' ? patch.title : undefined;
  return {
    ...game,
    ...(title !== undefined ? { title } : {}),
    ...(typeof patch.plays === 'number' ? { plays: patch.plays } : {}),
    ...(typeof patch.likes === 'number' ? { likes: patch.likes } : {}),
    ...(typeof patch.dislikes === 'number' ? { dislikes: patch.dislikes } : {}),
    ...(patch.reaction === -1 || patch.reaction === 0 || patch.reaction === 1
      ? { reaction: patch.reaction }
      : {}),
    ...(typeof patch.favorite === 'boolean' ? { favorite: patch.favorite } : {}),
  };
}

/**
 * Whether this runtime records a server play ping for a game.
 *
 * Cloud mode serves community cards as first-class `community-*` ids, so their plays are counted
 * like any other card. The local game service only serves games it owns, so embedded
 * third-party cards stay out of the local play counter.
 */
export function recordsGamePlay(
  game: Pick<GameCard, 'source' | 'external'>,
  isCloudMode: boolean,
): boolean {
  return isCloudMode || (!game.external && game.source !== 'community');
}

export type GameInteractionPatch = Partial<
  Pick<GameInteractionSummary, 'reaction' | 'favorite' | 'likes' | 'dislikes' | 'favorites' | 'plays'>
>;

/** Extract only reaction-owned fields so concurrent reaction and favorite writes cannot revert each other. */
export function pickReactionPatch(
  next: GameCard | GameInteractionSummary | Partial<GameInteractionSummary>,
): GameInteractionPatch {
  return {
    ...(next.reaction === -1 || next.reaction === 0 || next.reaction === 1 ? { reaction: next.reaction } : {}),
    ...(typeof next.likes === 'number' ? { likes: next.likes } : {}),
    ...(typeof next.dislikes === 'number' ? { dislikes: next.dislikes } : {}),
  };
}

/** Extract only favorite-owned fields so concurrent favorite and reaction writes cannot revert each other. */
export function pickFavoritePatch(
  next: GameCard | GameInteractionSummary | Partial<GameInteractionSummary>,
): GameInteractionPatch {
  return {
    ...(typeof next.favorite === 'boolean' ? { favorite: next.favorite } : {}),
    ...('favorites' in next && typeof next.favorites === 'number' ? { favorites: next.favorites } : {}),
  };
}

/** Extract only play-counter updates so a slow mount-time play ping never reverts newer viewer writes. */
export function pickPlayPatch(
  next: GameCard | GameInteractionSummary | Partial<GameInteractionSummary>,
): GameInteractionPatch {
  return typeof next.plays === 'number' ? { plays: next.plays } : {};
}

/**
 * Apply authoritative cloud interaction patches to catalogue cards.
 *
 * Cloud catalogue responses can still carry the viewer fields of the retained workspace
 * `.state.json` — which may belong to a previous account, or to a load that failed after sign-out.
 * Viewer fields are therefore neutralized before any partial or full patch is applied, so neither an
 * unhydrated card nor a single-field patch (such as a favorite click before hydration finishes) can
 * leak a stale like, dislike or favorite.
 */
export function applyCloudInteractionPatches(
  cards: readonly GameCard[],
  patches: Readonly<Record<string, Partial<GameInteractionSummary>>>,
): GameCard[] {
  return cards.map((game): GameCard => {
    const neutralized: GameCard = { ...game, reaction: 0, favorite: false };
    const patch = patches[game.id];
    return patch ? mergeGameInteraction(neutralized, patch) : neutralized;
  });
}

/**
 * Merge a field-scoped authoritative interaction patch into the cloud overlay without clobbering
 * unrelated fields settled by concurrent writes.
 */
export function applyScopedInteractionPatch(
  patches: Readonly<Record<string, Partial<GameInteractionSummary>>>,
  id: string,
  patch: GameInteractionPatch,
): Record<string, Partial<GameInteractionSummary>> {
  return {
    ...patches,
    [id]: {
      ...(patches[id] ?? {}),
      id,
      gameId: id,
      ...patch,
    },
  };
}

/**
 * Merge one authoritative interaction result into the cloud overlay.
 *
 * Only explicit interaction answers may call this: a play ping, a reaction or favorite write, an
 * account-scoped `interactions` hydration response, or the feed's own reaction update. Card edits
 * such as a trailer job notification keep the viewer fields of whatever card the caller captured,
 * which after `motion:account-changed` still describes the previous account.
 */
export function applyInteractionPatch(
  patches: Readonly<Record<string, Partial<GameInteractionSummary>>>,
  card: GameCard,
): Record<string, Partial<GameInteractionSummary>> {
  return applyScopedInteractionPatch(patches, card.id, {
    reaction: card.reaction,
    favorite: card.favorite,
    likes: card.likes,
    dislikes: card.dislikes,
    plays: card.plays,
  });
}

/**
 * Merge the fields one caller owns onto the latest card state for that id.
 *
 * Non-interaction updates (a trailer job, a regenerated cover) must go through this instead of
 * replacing the whole card: their caller closure can predate an account switch and still carry the
 * previous account's viewer state, so only the fields they own may be copied.
 */
export function mergeCardFields<K extends keyof GameCard>(
  latest: GameCard,
  fields: Pick<GameCard, K>,
): GameCard {
  return { ...latest, ...fields };
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/**
 * The request ID for a game conversation's first send. Creating the game, creating the conversation and
 * sending the first turn all carry it, so resending the same input after a lost answer finds the same game,
 * conversation and turn instead of creating new ones. Changed input gets a new ID.
 */
export function firstSendRequestId(ref: { current: { id: string; key: string } | null }, key: string): string {
  if (ref.current?.key === key) return ref.current.id;
  const id = `og-first:${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
  ref.current = { id, key };
  return id;
}

/** Keep the selected publication and retry key together for the lifetime of one copy action. */
export function gameRemixIntent(game: Pick<GameCard, 'id' | 'templatePublicationId'>) {
  const { id, templatePublicationId } = game;
  let requestId: string | undefined;
  let previousOptions: string | undefined;
  let result: Promise<GameCreated> | undefined;
  return {
    game,
    get requestId() { return requestId; },
    copy(options: GameRemixOptions = {}) {
      const signature = JSON.stringify(options);
      if (signature !== previousOptions) {
        previousOptions = signature;
        result = undefined;
        requestId = options.requestId ?? (templatePublicationId ? crypto.randomUUID() : undefined);
      }
      if (!result) {
        const pending = gameApi.remix(id, templatePublicationId ? { ...options, templatePublicationId, requestId } : options);
        result = pending;
        void pending.catch(() => { if (result === pending) result = undefined; });
      }
      return result;
    },
  };
}
let inflightGameCatalog: Promise<GameCatalog> | null = null;

export const gameApi = {
  catalog: async () => {
    const cloud = getCachedCloudDisklessMode();
    if (!cloud && inflightGameCatalog) return inflightGameCatalog;
    const run = (async () => {
      const catalog = await motionApi<GameCatalog>('/games');
      return { ...catalog, games: catalog.games.filter(game => game.source !== 'template' || isListedGameTemplate(game.id)) };
    })();
    if (cloud) return run;
    inflightGameCatalog = run;
    return run.finally(() => {
      if (inflightGameCatalog === run) inflightGameCatalog = null;
    });
  },
  lookup: async (id: string, templatePublicationId?: string) => {
    if (templatePublicationId) return motionApi<GameCard>(`/games/${encodeURIComponent(id)}/card?templatePublicationId=${encodeURIComponent(templatePublicationId)}`);
    if (getCachedCloudDisklessMode()) return motionApi<GameCard>(`/games/${encodeURIComponent(id)}/card`);
    return (await gameApi.catalog()).games.find(game => game.id === id);
  },
  search: (
    query: string,
    options?: { scope?: 'all' | 'templates' | 'projects'; limit?: number; signal?: AbortSignal },
  ) => {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (options?.scope) params.set('scope', options.scope);
    if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) {
      params.set('limit', String(Math.max(1, Math.trunc(options.limit))));
    }
    const qs = params.toString();
    return motionApi<GameSearchResponse>(qs ? `/games/search?${qs}` : '/games/search', {
      signal: options?.signal,
      suppressAuthRecovery: true,
    });
  },
  create: (brief: GameBrief) => motionApi<GameCreated>('/games', json(brief)),
  delete: (id: string) => motionApi<{ deleted: boolean; id: string }>(`/games/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  remix: (id: string, overrides?: GameRemixOptions) => motionApi<GameCreated>(`/games/${encodeURIComponent(id)}/remix`, json(overrides ?? {})),
  interactions: (ids: readonly string[]) =>
    motionApi<{ items: Record<string, GameInteractionSummary> }>(
      `/games/interactions?ids=${encodeURIComponent(ids.join(','))}`,
      { suppressAuthRecovery: true },
    ),
  play: (id: string, source?: GameCard['source']) =>
    motionApi<GameCard | GameInteractionSummary>(
      `/games/${encodeURIComponent(id)}/play`,
      { ...json(source ? { source } : {}), suppressAuthRecovery: true },
    ),
  react: (id: string, value: -1 | 0 | 1, source?: GameCard['source']) =>
    motionApi<GameCard | GameInteractionSummary>(
      `/games/${encodeURIComponent(id)}/reaction`,
      json(source ? { value, source } : { value }),
    ),
  favorite: (id: string, favorite: boolean, source?: GameCard['source']) =>
    motionApi<GameCard | GameInteractionSummary>(
      `/games/${encodeURIComponent(id)}/favorite`,
      json(source ? { favorite, source } : { favorite }),
    ),
  /** Start (or restart) the record-gameplay → compose → render trailer job; read its progress. */
  startTrailer: (id: string) => motionApi<GameTrailer>(`/games/${encodeURIComponent(id)}/trailer`, json({})),
  trailer: (id: string) => motionApi<GameTrailer>(`/games/${encodeURIComponent(id)}/trailer`),
  /** The full instruction for the user's Agent (game id, brief and steps), for any workspace draft. */
  handoff: (id: string) => motionApi<GameHandoff>(`/games/${encodeURIComponent(id)}/handoff`),
};

export function formatPlays(value: number, locale: string) {
  return new Intl.NumberFormat(locale, { notation: value >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value);
}

/** Prominent curated badge/filter tag for high-grossing mini-game templates. */
export { isTopEarningGame, TOP_EARNING_TAG } from '../../../../shared/game-gallery';
