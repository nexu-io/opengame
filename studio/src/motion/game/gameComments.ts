// Game comments: data layer for the play-page comment drawer.
//
// The comment service is not implemented on the backend yet. The client below speaks the agreed
// contract (`/motion-api/games/{id}/comments` …) and degrades in two explicit, labelled ways:
//   • `local`  — the endpoint is missing or unreachable. Comments the viewer writes are kept in this
//                browser only and the drawer says so. Nothing is shown to anyone else.
//   • `demo`   — opt-in with `?commentsDemo=1` for internal review. Adds sample comments built from
//                the official editorial templates; every sample is flagged `sample` and rendered with a
//                "Sample data" badge. Samples never leave the browser and are never counted as real.
// No code path fabricates comments, likes or counts that would be presented as genuine user activity.
import type { GameCard } from '../../../../shared/game-contract';
import { motionApi, type MotionApiError } from '../useWorkspace';

export const GAME_COMMENT_KINDS = ['praise', 'suggest', 'remix', 'guide', 'help'] as const;
export type GameCommentKind = (typeof GAME_COMMENT_KINDS)[number];
/** Kinds a viewer can pick when writing. Remix comments are attached from "My games" (backend pending). */
export const WRITABLE_COMMENT_KINDS: readonly GameCommentKind[] = ['praise', 'suggest', 'guide', 'help'];

export const GAME_QUICK_REACTIONS = ['fun', 'too_hard', 'want_update'] as const;
export type GameQuickReaction = (typeof GAME_QUICK_REACTIONS)[number];

export type GameCommentSort = 'hot' | 'new';
export type GameCommentFilter = 'all' | GameCommentKind;
export type GameCommentRole = 'author' | 'official' | 'member' | 'user';
export type GameCommentsSource = 'server' | 'local' | 'demo';

/** Minimum play time before writing a comment. The server re-checks against the play session. */
export const COMMENT_MIN_PLAY_MS = 60_000;
export const COMMENT_MAX_LENGTH = 300;

export type GameComment = {
  id: string;
  gameId: string;
  user: { id: string; name: string; avatar: string | null; role: GameCommentRole };
  type: GameCommentKind;
  text: string;
  remix: { gameId: string; title: string; cover: string | null } | null;
  likes: number;
  liked: boolean;
  replyCount: number;
  authorReply: { text: string; createdAt: string } | null;
  pinned: boolean;
  adopted: boolean;
  playSeconds: number | null;
  createdAt: string;
  /** Written by this viewer while the service is unavailable; visible only in this browser. */
  local?: boolean;
  /** Internal demo sample (`?commentsDemo=1`). Always rendered with a "Sample data" badge. */
  sample?: boolean;
};

export type GameCommentsPage = {
  items: GameComment[];
  nextCursor: string | null;
  total: number;
  typeCounts: Partial<Record<GameCommentKind, number>>;
  reactions: Partial<Record<GameQuickReaction, number>>;
  /** The viewer's own quick reactions (one per kind). */
  myReactions?: GameQuickReaction[];
};

export type GameCommentsState = GameCommentsPage & { source: GameCommentsSource };

// Active play time per game for the comment gate. Module scope so it survives the play page remounting
// when the viewer switches games; it resets on reload, and the server re-checks against the play session.
const activePlayMs = new Map<string, number>();

export function addActivePlayMs(gameId: string, ms: number) {
  if (ms > 0) activePlayMs.set(gameId, (activePlayMs.get(gameId) ?? 0) + ms);
}

export function readActivePlayMs(gameId: string): number {
  return activePlayMs.get(gameId) ?? 0;
}

export type CommentSubmitError = 'play_too_short' | 'rate_limited' | 'rejected' | 'signin_required' | 'failure';

const LOCAL_STORAGE_KEY = 'om.game-comments.local.v1';
const LOCAL_LIKES_KEY = 'om.game-comments.likes.v1';
const LOCAL_REACTIONS_KEY = 'om.game-comments.reactions.v1';
const MAX_LOCAL_COMMENTS = 200;

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string, fallback: T, storage = safeStorage()): T {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown, storage = safeStorage()) {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    /* best effort */
  }
}

/** `?commentsDemo=1` in the search or hash query turns on labelled sample comments. */
export function commentsDemoEnabled(location: Pick<Location, 'search' | 'hash'> | null =
  typeof window === 'undefined' ? null : window.location): boolean {
  if (!location) return false;
  const hashQuery = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?')) : '';
  return [location.search, hashQuery].some(query => new URLSearchParams(query).get('commentsDemo') === '1');
}

/** The endpoint does not exist yet (or the local studio is unreachable): fall back to local mode. */
export function isCommentServiceMissing(error: unknown): boolean {
  const status = (error as MotionApiError | null)?.status;
  return status === undefined || status === 404 || status === 405 || status === 501 || status === 502 || status === 503;
}

export function toSubmitError(error: unknown): CommentSubmitError {
  const err = error as MotionApiError | null;
  const code = (err?.code || err?.errorCode || '').toUpperCase();
  if (code === 'PLAY_TOO_SHORT' || err?.status === 403) return 'play_too_short';
  if (code === 'RATE_LIMITED' || err?.status === 429) return 'rate_limited';
  if (code === 'MODERATION_REJECTED' || err?.status === 422) return 'rejected';
  if (err?.status === 401) return 'signin_required';
  return 'failure';
}

const enc = encodeURIComponent;

/** Contract for the backend team. Paths are under /motion-api. */
export const gameCommentsApi = {
  list: (gameId: string, query: { sort: GameCommentSort; type?: GameCommentKind; cursor?: string | null }) => {
    const params = new URLSearchParams({ sort: query.sort });
    if (query.type) params.set('type', query.type);
    if (query.cursor) params.set('cursor', query.cursor);
    return motionApi<GameCommentsPage>(`/games/${enc(gameId)}/comments?${params}`);
  },
  create: (gameId: string, body: { type: GameCommentKind; text: string; playSeconds: number }) =>
    motionApi<GameComment>(`/games/${enc(gameId)}/comments`, jsonBody(body)),
  like: (commentId: string, liked: boolean) =>
    motionApi<{ likes: number; liked: boolean }>(`/comments/${enc(commentId)}/like`, jsonBody({ liked })),
  report: (commentId: string, reason: 'spam' | 'abuse' | 'off_topic' | 'other') =>
    motionApi<{ ok: true }>(`/comments/${enc(commentId)}/report`, jsonBody({ reason })),
  react: (gameId: string, reaction: GameQuickReaction) =>
    motionApi<{ reactions: GameCommentsPage['reactions'] }>(`/games/${enc(gameId)}/reactions`, jsonBody({ reaction })),
};

function jsonBody(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// ---------------------------------------------------------------------------------------------
// Local fallback store (viewer's own comments while the service is unavailable)

export function readLocalComments(gameId: string, storage = safeStorage()): GameComment[] {
  const all = readJson<GameComment[]>(LOCAL_STORAGE_KEY, [], storage);
  return Array.isArray(all) ? all.filter(c => c && c.gameId === gameId).map(c => ({ ...c, local: true })) : [];
}

export function addLocalComment(gameId: string, input: { type: GameCommentKind; text: string; playSeconds: number },
  storage = safeStorage(), now = new Date()): GameComment {
  const comment: GameComment = {
    id: `local-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    gameId,
    user: { id: 'me', name: '', avatar: null, role: 'user' },
    type: input.type,
    text: input.text,
    remix: null,
    likes: 0,
    liked: false,
    replyCount: 0,
    authorReply: null,
    pinned: false,
    adopted: false,
    playSeconds: input.playSeconds,
    createdAt: now.toISOString(),
    local: true,
  };
  const all = readJson<GameComment[]>(LOCAL_STORAGE_KEY, [], storage);
  const next = [...(Array.isArray(all) ? all : []), comment].slice(-MAX_LOCAL_COMMENTS);
  writeJson(LOCAL_STORAGE_KEY, next, storage);
  return comment;
}

function readLocalLikes(storage = safeStorage()): Record<string, true> {
  const map = readJson<Record<string, true>>(LOCAL_LIKES_KEY, {}, storage);
  return map && typeof map === 'object' ? map : {};
}

export function toggleLocalLike(commentId: string, liked: boolean, storage = safeStorage()) {
  const map = readLocalLikes(storage);
  if (liked) map[commentId] = true;
  else delete map[commentId];
  writeJson(LOCAL_LIKES_KEY, map, storage);
}

export function readLocalReactions(gameId: string, storage = safeStorage()): GameQuickReaction[] {
  const map = readJson<Record<string, GameQuickReaction[]>>(LOCAL_REACTIONS_KEY, {}, storage);
  const list = map && typeof map === 'object' ? map[gameId] : undefined;
  return Array.isArray(list) ? list.filter(r => (GAME_QUICK_REACTIONS as readonly string[]).includes(r)) : [];
}

export function addLocalReaction(gameId: string, reaction: GameQuickReaction, storage = safeStorage()) {
  const map = readJson<Record<string, GameQuickReaction[]>>(LOCAL_REACTIONS_KEY, {}, storage);
  const safe = map && typeof map === 'object' ? map : {};
  const current = Array.isArray(safe[gameId]) ? safe[gameId] : [];
  if (!current.includes(reaction)) safe[gameId] = [...current, reaction];
  writeJson(LOCAL_REACTIONS_KEY, safe, storage);
}

// ---------------------------------------------------------------------------------------------
// Ordering and counts

/** Pinned first, then official notes, then the rest by likes (hot) or recency (new). */
export function orderComments(items: GameComment[], sort: GameCommentSort): GameComment[] {
  const rank = (c: GameComment) => (c.pinned ? 0 : c.user.role === 'official' ? 1 : 2);
  const time = (c: GameComment) => Date.parse(c.createdAt) || 0;
  return [...items].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (sort === 'hot') {
      const score = (c: GameComment) => c.likes + c.replyCount * 2 + (c.authorReply ? 3 : 0);
      const s = score(b) - score(a);
      if (s !== 0) return s;
    }
    return time(b) - time(a);
  });
}

export function countByKind(items: GameComment[]): Partial<Record<GameCommentKind, number>> {
  const counts: Partial<Record<GameCommentKind, number>> = {};
  for (const c of items) counts[c.type] = (counts[c.type] ?? 0) + 1;
  return counts;
}

function mergeCounts(a: Partial<Record<string, number>>, b: Partial<Record<string, number>>) {
  const out: Record<string, number> = { ...a } as Record<string, number>;
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + (v ?? 0);
  return out;
}

/** Apply the viewer's local like state to comments that only exist locally or as samples. */
function applyLocalLikes(items: GameComment[], storage = safeStorage()): GameComment[] {
  const likes = readLocalLikes(storage);
  return items.map(c => {
    if (!c.local && !c.sample) return c;
    const liked = Boolean(likes[c.id]);
    return { ...c, liked, likes: c.likes + (liked && !c.liked ? 1 : 0) };
  });
}

/**
 * Load comments for one game. Server first; when the service is missing, return the viewer's own
 * local comments (and labelled samples in demo mode). Server errors other than "missing" propagate.
 */
export async function loadGameComments(game: Pick<GameCard, 'id' | 'title'>, sort: GameCommentSort,
  options: { demo?: boolean; t?: CommentTranslate; locale?: string; storage?: Storage | null; api?: typeof gameCommentsApi;
    type?: GameCommentKind; cursor?: string | null } = {}): Promise<GameCommentsState> {
  const { demo = commentsDemoEnabled(), t = (m: string) => m, locale = 'en', storage = safeStorage(), api = gameCommentsApi } = options;
  if (!demo) {
    try {
      const page = await api.list(game.id, { sort, ...(options.type ? { type: options.type } : {}), ...(options.cursor ? { cursor: options.cursor } : {}) });
      return { ...page, items: orderComments(page.items ?? [], sort), source: 'server' };
    } catch (error) {
      if (!isCommentServiceMissing(error)) throw error;
    }
  }
  // Read the local store only after falling back, so comments written while the request was pending are kept.
  const local = readLocalComments(game.id, storage);
  const myReactions = readLocalReactions(game.id, storage);
  // Game-specific official drafts come without reaction counts; only the generic samples carry sample counts.
  const drafts = demo ? await loadCommentDrafts(game, locale, t) : null;
  const samples = drafts ?? (demo ? buildSampleComments(game, t) : []);
  const items = orderComments(applyLocalLikes([...samples, ...local], storage), sort);
  const sampleReactions = demo && !drafts ? SAMPLE_REACTIONS : {};
  const ownReactions = Object.fromEntries(myReactions.map(r => [r, 1]));
  return {
    items,
    nextCursor: null,
    total: items.length,
    typeCounts: countByKind(items),
    reactions: mergeCounts(sampleReactions, ownReactions),
    myReactions,
    source: demo ? 'demo' : 'local',
  };
}

// ---------------------------------------------------------------------------------------------
// Demo samples — filled from the official editorial templates (report §6). Internal review only.

const SAMPLE_REACTIONS: Partial<Record<GameQuickReaction, number>> = { fun: 41, too_hard: 6, want_update: 12 };

export type CommentTranslate = (message: string, values?: Record<string, string | number>) => string;

export function buildSampleComments(game: Pick<GameCard, 'id' | 'title'>, t: CommentTranslate, now = Date.now()): GameComment[] {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const base = { gameId: game.id, remix: null, liked: false, replyCount: 0, authorReply: null, pinned: false, adopted: false, sample: true } as const;
  const rows: Array<Omit<GameComment, keyof typeof base> & Partial<GameComment>> = [
    {
      id: `sample-${game.id}-author`, user: { id: 'sample-author', name: t('Creator'), avatar: null, role: 'author' },
      type: 'guide', pinned: true, likes: 18, playSeconds: null, createdAt: ago(180),
      text: t('Pinned by creator | How to play: survive the speed-ups for a high score. Found a bug? Pick "Suggest a fix" and name your device.'),
    },
    {
      id: `sample-${game.id}-official`, user: { id: 'sample-official', name: t('OpenGame Editors'), avatar: null, role: 'official' },
      type: 'praise', likes: 15, playSeconds: 540, createdAt: ago(300),
      text: t("Editors' pick | A round of {title} takes about 60 seconds and keeps speeding up. Our best is 2,340 — can you beat it?", { title: game.title }),
    },
    {
      id: `sample-${game.id}-suggest`, user: { id: 'sample-a', name: t('Beta creator A'), avatar: null, role: 'user' },
      type: 'suggest', likes: 12, playSeconds: 360, createdAt: ago(600), adopted: true,
      authorReply: { text: t('Adopted — the button moves to the bottom-right next version.'), createdAt: ago(420) },
      text: t('Suggestion | On level 3 the button sits under the phone notch. Moving it bottom-right would help.'),
    },
    {
      id: `sample-${game.id}-help`, user: { id: 'sample-b', name: t('Beta player B'), avatar: null, role: 'user' },
      type: 'help', likes: 3, playSeconds: 240, createdAt: ago(90),
      text: t('I keep timing out on level 4 — any tips?'),
    },
    {
      id: `sample-${game.id}-guide`, user: { id: 'sample-c', name: t('Beta player C'), avatar: null, role: 'user' },
      type: 'guide', likes: 7, playSeconds: 1320, createdAt: ago(45),
      text: t('Guide | Stuck on level 4? ① Clear the top layer first ② Save one power-up for the last 10 seconds. Best: 2,610.'),
    },
    {
      id: `sample-${game.id}-member`, user: { id: 'sample-member', name: t('Product team'), avatar: null, role: 'member' },
      type: 'suggest', likes: 2, playSeconds: 900, createdAt: ago(30),
      text: t('Suggestion | Could the results screen show "Play again" directly? It takes two taps now.'),
    },
  ];
  return rows.map(row => ({ ...base, ...row }) as GameComment);
}

type CommentDraft = { type: GameCommentKind; text: string };

/**
 * Official editorial drafts written for specific games (commentDrafts.json), shown only in demo mode.
 * They are what the OpenGame Editors account will publish after an editor play-checks the game, so they
 * carry the official role, a "Sample data" badge and no likes. Returns null when no draft exists.
 */
export async function loadCommentDrafts(game: Pick<GameCard, 'id'>, locale: string, t: CommentTranslate,
  now = Date.now()): Promise<GameComment[] | null> {
  let drafts: CommentDraft[] | undefined;
  try {
    const module = await import('./commentDrafts.json');
    const byLocale = (module.default as unknown as Record<string, Record<string, CommentDraft[]>>)[locale];
    drafts = byLocale?.[game.id];
  } catch {
    return null;
  }
  if (!Array.isArray(drafts) || drafts.length === 0) return null;
  return drafts
    .filter(d => (GAME_COMMENT_KINDS as readonly string[]).includes(d.type) && typeof d.text === 'string')
    .map((d, index) => ({
      id: `draft-${game.id}-${index}`,
      gameId: game.id,
      user: { id: 'opengame-editors', name: t('OpenGame Editors'), avatar: null, role: 'official' as const },
      type: d.type,
      text: d.text,
      remix: null,
      likes: 0,
      liked: false,
      replyCount: 0,
      authorReply: null,
      pinned: false,
      adopted: false,
      playSeconds: null,
      createdAt: new Date(now - (index + 1) * 47 * 60_000).toISOString(),
      sample: true,
    }));
}
