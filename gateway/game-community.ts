/** Community feed delivery and server-recorded viewer interactions. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountDirectory } from './account-directory.ts';
import { isSafeExternalUrl } from '../shared/external-playable-feed.ts';
import { isValidCommunityItem } from '../shared/game-community-contract.ts';
import { communityPresetLikes, communityPresetReactions, type CommunityPresetItem } from '../shared/game-community-presets.ts';
import {
  GAME_ACTION_HISTORY_LIMIT,
  GAME_CREDIT_REWARD_USD,
  defaultGamePersona,
  normalizeCreatorUsername,
  normalizeGameActionEvent,
  normalizeGamePersona,
  slugifyCreatorUsername,
  type GameActionEvent,
  type GameCreatorPersona,
} from '../shared/game-persona-contract.ts';

const FEED_TTL = 5 * 60 * 1000;
const FAILURE_TTL = 60 * 1000;
const FEED_MAX_BYTES = 8 * 1024 * 1024;
const WRITE_MAX_BYTES = 4 * 1024;
const PERSONA_WRITE_MAX_BYTES = 16 * 1024;
const STATE_LIMIT = 2000;
const reactionIds = new Set(['love', 'unicorn', 'mindblown', 'hands', 'fire', 'money']);
const bundledFeedPath = fileURLToPath(new URL('../shared/game-community-feed.json', import.meta.url));

type JsonObject = Record<string, unknown>;
export type CommunityItem = JsonObject & { id: string; publishedAt: string };
type Feed = { items: CommunityItem[]; source: 'remote' | 'bundled'; generatedAt: string };
type Follows = { communities: string[]; topics: string[] };
type Viewer = {
  liked: string[];
  reactions: Record<string, string[]>;
  follows: Follows;
  persona?: GameCreatorPersona | null;
  actions?: GameActionEvent[];
  updatedAt: string;
};
type State = { version: 1; viewers: Record<string, Viewer> };
type Totals = Record<string, { likes: number; reactions: Record<string, number> }>;

class CommunityError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const object = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const dictionary = <T>(): Record<string, T> => Object.create(null);
const emptyState = (): State => ({ version: 1, viewers: dictionary<Viewer>() });
const emptyViewer = (): Viewer => ({ liked: [], reactions: dictionary<string[]>(), follows: { communities: [], topics: [] }, updatedAt: new Date().toISOString() });

function isoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return false;
  const day = Date.parse(value.slice(0, 10));
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) && Number.isFinite(Date.parse(value));
}

/** The shipped snapshot is a top-level array; preserve all authored fields. Items must pass the shared contract. */
export function parseCommunityFeed(payload: unknown): CommunityItem[] | null {
  if (!Array.isArray(payload)) return null;
  const seen = new Set<string>();
  return payload.filter((item): item is CommunityItem => {
    if (!isValidCommunityItem(item) || seen.has((item as CommunityItem).id)) return false;
    seen.add((item as CommunityItem).id);
    return true;
  }).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

async function boundedBody(response: Response): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > FEED_MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('Community feed exceeds 8 MB');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Community feed has no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > FEED_MAX_BYTES) {
        await reader.cancel();
        throw new Error('Community feed exceeds 8 MB');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally { reader.releaseLock(); }
}

export class CommunityFeedLoader {
  private snapshotPath: string;
  private bundled?: { expiresAt: number; feed: Feed };
  private remote?: { url: string; expiresAt: number; feed: Feed };
  private failure?: { url: string; expiresAt: number };
  private inflight = new Map<string, Promise<Feed>>();
  constructor(snapshotPath = bundledFeedPath) { this.snapshotPath = snapshotPath; }

  async load(): Promise<Feed> {
    const configured = process.env.OPENGAME_COMMUNITY_FEED_URL?.trim() || '';
    const url = isSafeExternalUrl(configured) ? configured : '';
    if (url && this.remote?.url === url && this.remote.expiresAt > Date.now()) return this.remote.feed;
    const cooling = url && this.failure?.url === url && this.failure.expiresAt > Date.now();
    const key = url && !cooling ? url : '__bundled__';
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const task = (async (): Promise<Feed> => {
      if (url && !cooling) {
        try {
          const response = await fetch(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000) });
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error('Community feed unavailable');
          }
          const items = parseCommunityFeed(JSON.parse((await boundedBody(response)).toString('utf8')));
          if (!items) throw new Error('Invalid community feed');
          const feed: Feed = { items, source: 'remote', generatedAt: new Date().toISOString() };
          this.remote = { url, expiresAt: Date.now() + FEED_TTL, feed };
          this.failure = undefined;
          return feed;
        } catch { this.failure = { url, expiresAt: Date.now() + FAILURE_TTL }; }
      }
      if (this.bundled && this.bundled.expiresAt > Date.now()) return this.bundled.feed;
      try {
        const items = parseCommunityFeed(JSON.parse(await readFile(this.snapshotPath, 'utf8')));
        if (!items) throw new Error('Invalid bundled community feed');
        const feed: Feed = { items, source: 'bundled', generatedAt: new Date().toISOString() };
        this.bundled = { expiresAt: Date.now() + FEED_TTL, feed };
        return feed;
      } catch {
        // Missing packaging data is a server error, not a successful empty feed.
        throw new CommunityError('Bundled community feed unavailable', 503);
      }
    })().finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, task);
    return task;
  }
}
const feedLoader = new CommunityFeedLoader();

/**
 * The Community feed as the server serves it: the remote collection (`OPENGAME_COMMUNITY_FEED_URL`, cached five minutes)
 * or the shipped snapshot. The read-only `openmotion_game_community` MCP tool reads through this same loader, so an
 * Agent sees the posts the Community tab shows.
 */
export function loadCommunityFeed(): Promise<Feed> {
  return feedLoader.load();
}

/** Whether an error is the loader's own "no feed available" failure (missing or invalid shipped snapshot). */
export function isCommunityFeedUnavailable(error: unknown): boolean {
  return error instanceof CommunityError && error.status === 503;
}

function followsInput(value: unknown): Follows {
  if (!object(value)) throw new CommunityError('Expected communities and topics arrays');
  const list = (entries: unknown) => {
    if (!Array.isArray(entries) || entries.length > 200 || entries.some(entry => typeof entry !== 'string' || entry.length > 64 || !/^[a-z0-9][a-z0-9._-]*$/i.test(entry))) {
      throw new CommunityError('Follows must contain at most 200 valid identifiers per list');
    }
    return [...new Set(entries)] as string[];
  };
  return { communities: list(value.communities), topics: list(value.topics) };
}

function parseState(value: unknown): State {
  if (!object(value) || value.version !== 1 || !object(value.viewers)) throw new Error('Invalid community state');
  const state = emptyState();
  for (const [id, raw] of Object.entries(value.viewers)) {
    if (!object(raw) || !Array.isArray(raw.liked) || raw.liked.some(id => typeof id !== 'string') || !object(raw.reactions) || !isoDate(raw.updatedAt)) throw new Error('Invalid viewer state');
    const reactions = dictionary<string[]>();
    for (const [itemId, entries] of Object.entries(raw.reactions)) {
      if (!Array.isArray(entries) || entries.some(id => typeof id !== 'string' || !reactionIds.has(id))) throw new Error('Invalid reaction state');
      if (entries.length) reactions[itemId] = [...new Set(entries)] as string[];
    }
    const persona = raw.persona !== undefined && raw.persona !== null ? normalizeGamePersona(raw.persona) : null;
    const actions: GameActionEvent[] = [];
    if (Array.isArray(raw.actions)) {
      for (const entry of raw.actions) {
        const normalized = normalizeGameActionEvent(entry);
        if (normalized) actions.push(normalized);
      }
    }
    const viewer: Viewer = {
      liked: [...new Set(raw.liked)] as string[],
      reactions,
      follows: followsInput(raw.follows),
      ...(persona ? { persona } : {}),
      ...(actions.length ? { actions: actions.slice(-GAME_ACTION_HISTORY_LIMIT) } : {}),
      updatedAt: raw.updatedAt,
    };
    checkCapacity(viewer);
    state.viewers[id] = viewer;
  }
  return state;
}

function checkCapacity(viewer: Viewer) {
  if (viewer.liked.length > STATE_LIMIT || Object.values(viewer.reactions).reduce((count, entries) => count + entries.length, 0) > STATE_LIMIT) {
    throw new CommunityError('Community viewer state is full', 409, 'COMMUNITY_STATE_FULL');
  }
}

// One in-process queue protects read/modify/rename operations, including corrupt-file recovery.
let stateQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = stateQueue.then(operation);
  stateQueue = result.catch(() => {});
  return result;
}

/**
 * State belongs to this workspace on one desktop machine. In cloud mode
 * (MOTION_DEPLOYMENT_MODE=cloud), readers of this server/workspace share totals.
 * Without a signed-in account they also share the writable `local` viewer.
 * Multiple processes/servers do not share this in-process queue or totals cache.
 */
export class CommunityStore {
  private root: string;
  private file: string;
  private state?: State;
  private totalsCache?: Totals;
  constructor(workspace: string) {
    this.root = path.resolve(workspace);
    this.file = path.join(this.root, '.community-state.json');
  }

  private async safeStorage() {
    // Check ancestors too, allowing the OS-owned /var -> /private/var alias on macOS.
    const resolvedRoot = path.resolve(this.root);
    let current = path.parse(resolvedRoot).root;
    for (const part of resolvedRoot.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      const stat = await lstat(current).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (stat?.isSymbolicLink() && !(process.platform === 'darwin' && ['/var', '/tmp'].includes(current))) throw new CommunityError('Symlink community storage');
    }
    const stat = await lstat(this.file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (stat?.isSymbolicLink()) throw new CommunityError('Symlink community state');
  }

  private async load(): Promise<State> {
    await this.safeStorage();
    if (this.state) return this.state;
    let text: string;
    try {
      const file = await open(this.file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { text = await file.readFile('utf8'); } finally { await file.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.state = emptyState();
      throw error;
    }
    try { this.state = parseState(JSON.parse(text)); }
    catch {
      await this.safeStorage();
      await rename(this.file, `${this.file}.corrupt-${Date.now()}-${randomUUID()}`);
      this.state = emptyState();
    }
    return this.state;
  }

  private totals(state: State): Totals {
    if (this.totalsCache) return this.totalsCache;
    const totals = dictionary<Totals[string]>();
    const item = (id: string) => totals[id] ??= { likes: 0, reactions: dictionary<number>() };
    for (const viewer of Object.values(state.viewers)) {
      for (const id of viewer.liked) item(id).likes++;
      for (const [id, entries] of Object.entries(viewer.reactions)) {
        for (const reaction of entries) item(id).reactions[reaction] = (item(id).reactions[reaction] || 0) + 1;
      }
    }
    return this.totalsCache = totals;
  }

  async snapshot(viewerId: string) {
    return serialized(async () => {
      const state = await this.load();
      const { liked, reactions, follows } = state.viewers[viewerId] ?? emptyViewer();
      return structuredClone({ totals: this.totals(state), viewer: { liked, reactions, follows } });
    });
  }

  private async update<T>(viewerId: string, change: (viewer: Viewer, current: State) => void, result: (viewer: Viewer, totals: Totals) => T): Promise<T> {
    return serialized(async () => {
      const current = await this.load();
      const viewer = structuredClone(current.viewers[viewerId] ?? emptyViewer());
      // structuredClone restores Object.prototype; use a dictionary for arbitrary feed IDs.
      viewer.reactions = Object.assign(dictionary<string[]>(), viewer.reactions);
      change(viewer, current);
      checkCapacity(viewer);
      viewer.updatedAt = new Date().toISOString();
      const state: State = { version: 1, viewers: { ...current.viewers, [viewerId]: viewer } };
      await mkdir(this.root, { recursive: true });
      await this.safeStorage();
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        const file = await open(temp, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(state, null, 2)); } finally { await file.close(); }
        await this.safeStorage();
        await rename(temp, this.file);
      } finally { await rm(temp, { force: true }); }
      this.state = state;
      this.totalsCache = undefined;
      return structuredClone(result(viewer, this.totals(state)));
    });
  }

  like(viewerId: string, itemId: string, liked: boolean) {
    return this.update(viewerId, viewer => {
      const ids = new Set(viewer.liked);
      if (liked) ids.add(itemId); else ids.delete(itemId);
      viewer.liked = [...ids];
    }, (viewer, totals) => ({ itemId, liked: viewer.liked.includes(itemId), likes: totals[itemId]?.likes ?? 0 }));
  }

  react(viewerId: string, itemId: string, reaction: string, on: boolean) {
    if (!reactionIds.has(reaction) || typeof on !== 'boolean') throw new CommunityError('Invalid community reaction');
    return this.update(viewerId, viewer => {
      const mine = new Set(viewer.reactions[itemId] ?? []);
      if (on) mine.add(reaction); else mine.delete(reaction);
      if (mine.size) viewer.reactions[itemId] = [...mine]; else delete viewer.reactions[itemId];
    }, (viewer, totals) => ({ itemId, mine: viewer.reactions[itemId] ?? [], reactions: totals[itemId]?.reactions ?? {} }));
  }

  follow(viewerId: string, value: unknown) {
    const follows = followsInput(value);
    return this.update(viewerId, viewer => { viewer.follows = follows; }, viewer => viewer.follows);
  }

  private usedUsernames(state: State, excludeViewerId: string): Set<string> {
    const taken = new Set<string>();
    for (const [id, v] of Object.entries(state.viewers)) {
      if (id === excludeViewerId || !v.persona) continue;
      const handle = normalizeCreatorUsername(v.persona.username) ?? slugifyCreatorUsername(v.persona.displayName);
      taken.add(handle);
    }
    return taken;
  }

  private resolveUniqueUsername(state: State, viewerId: string, candidate: string, strict: boolean): string {
    const taken = this.usedUsernames(state, viewerId);
    if (!taken.has(candidate)) return candidate;
    if (strict) {
      throw new CommunityError('That username is already taken. Try another one.', 409, 'USERNAME_TAKEN');
    }
    for (let suffix = 2; suffix < 10_000; suffix += 1) {
      const next = `${candidate.slice(0, Math.max(3, 29 - String(suffix).length))}-${suffix}`;
      if (!taken.has(next)) return next;
    }
    return `${candidate.slice(0, 22)}-${randomUUID().slice(0, 6)}`;
  }

  async checkUsernameAvailability(viewerId: string, rawUsername: string) {
    const normalized = normalizeCreatorUsername(rawUsername);
    if (!normalized) {
      return { available: false, normalized: null, reason: 'invalid' as const };
    }
    return serialized(async () => {
      const state = await this.load();
      const taken = this.usedUsernames(state, viewerId);
      if (taken.has(normalized)) {
        return { available: false, normalized, reason: 'taken' as const };
      }
      return { available: true, normalized };
    });
  }

  async findByUsername(viewerId: string, rawUsername: string, fallbackUserName?: string) {
    const target = normalizeCreatorUsername(rawUsername);
    if (!target) return null;
    return serialized(async () => {
      const state = await this.load();
      for (const [id, viewer] of Object.entries(state.viewers)) {
        if (!viewer.persona) continue;
        const handle = normalizeCreatorUsername(viewer.persona.username) ?? slugifyCreatorUsername(viewer.persona.displayName);
        if (handle === target) {
          return structuredClone({
            persona: { ...viewer.persona, username: handle },
            isOwner: id === viewerId,
          });
        }
      }
      const viewer = state.viewers[viewerId];
      if (!viewer?.persona) {
        const fallbackPersona = defaultGamePersona(fallbackUserName);
        if (fallbackPersona.username === target) {
          return structuredClone({ persona: fallbackPersona, isOwner: true });
        }
      }
      return null;
    });
  }

  async getPersonaState(viewerId: string, seedDisplayName?: string) {
    return serialized(async () => {
      const state = await this.load();
      const viewer = state.viewers[viewerId] ?? emptyViewer();
      const persona = viewer.persona ?? defaultGamePersona(seedDisplayName);
      const claimedAt = persona.creditRewardClaimedAt ?? null;
      return structuredClone({
        viewerId,
        persona,
        persisted: Boolean(viewer.persona),
        actions: viewer.actions ?? [],
        creditReward: {
          amountUsd: GAME_CREDIT_REWARD_USD,
          claimed: Boolean(claimedAt),
          claimedAt,
          mode: 'local-preview' as const,
        },
      });
    });
  }

  savePersona(viewerId: string, rawPersona: unknown) {
    const hasExplicitUsername = object(rawPersona) && 'username' in rawPersona && rawPersona.username !== undefined;
    let explicitUsername: string | null = null;
    if (hasExplicitUsername) {
      explicitUsername = normalizeCreatorUsername((rawPersona as JsonObject).username);
      if (!explicitUsername) {
        throw new CommunityError(
          'Username must be 3–30 characters using lowercase letters, numbers, hyphens, or underscores.',
          400,
          'INVALID_USERNAME',
        );
      }
    }
    const normalized = normalizeGamePersona(rawPersona);
    if (!normalized) throw new CommunityError('Invalid game persona payload');
    return this.update(viewerId, (viewer, currentState) => {
      const existing = viewer.persona ?? null;
      const desiredUsername = explicitUsername ?? existing?.username ?? normalized.username;
      const username = this.resolveUniqueUsername(currentState, viewerId, desiredUsername, Boolean(explicitUsername));
      const creditRewardClaimedAt = existing?.creditRewardClaimedAt ?? normalized.creditRewardClaimedAt;
      const onboardingCompletedAt = existing?.onboardingCompletedAt ?? normalized.onboardingCompletedAt;
      const onboardingDismissedAt = normalized.onboardingCompletedAt
        ? null
        : (normalized.onboardingDismissedAt ?? existing?.onboardingDismissedAt ?? null);
      viewer.persona = {
        ...normalized,
        username,
        onboardingCompletedAt,
        onboardingDismissedAt,
        creditRewardClaimedAt,
        creditRewardUsd: creditRewardClaimedAt ? GAME_CREDIT_REWARD_USD : 0,
        updatedAt: new Date().toISOString(),
      };
    }, viewer => ({
      viewerId,
      persona: viewer.persona!,
      persisted: true,
    }));
  }

  completePersonaOnboarding(viewerId: string, rawPersona?: unknown, options?: { claimCreditReward?: boolean }) {
    const claimCreditReward = options?.claimCreditReward ?? true;
    const hasExplicitUsername = object(rawPersona) && 'username' in rawPersona && rawPersona.username !== undefined;
    let explicitUsername: string | null = null;
    if (hasExplicitUsername) {
      explicitUsername = normalizeCreatorUsername((rawPersona as JsonObject).username);
      if (!explicitUsername) {
        throw new CommunityError(
          'Username must be 3–30 characters using lowercase letters, numbers, hyphens, or underscores.',
          400,
          'INVALID_USERNAME',
        );
      }
    }
    const incoming = rawPersona !== undefined ? normalizeGamePersona(rawPersona) : null;
    if (rawPersona !== undefined && !incoming) throw new CommunityError('Invalid game persona payload');
    let grantedNow = false;
    return this.update(viewerId, (viewer, currentState) => {
      const base = incoming ?? viewer.persona ?? defaultGamePersona();
      const desiredUsername = explicitUsername ?? viewer.persona?.username ?? base.username;
      const username = this.resolveUniqueUsername(currentState, viewerId, desiredUsername, Boolean(explicitUsername));
      const nowIso = new Date().toISOString();
      const existingClaimedAt = viewer.persona?.creditRewardClaimedAt ?? null;
      const alreadyClaimed = Boolean(existingClaimedAt);
      grantedNow = claimCreditReward && !alreadyClaimed;
      const creditRewardClaimedAt = claimCreditReward ? (existingClaimedAt ?? nowIso) : existingClaimedAt;
      const creditRewardUsd = creditRewardClaimedAt ? GAME_CREDIT_REWARD_USD : 0;
      const onboardingCompletedAt = viewer.persona?.onboardingCompletedAt ?? nowIso;
      viewer.persona = {
        ...base,
        username,
        onboardingCompletedAt,
        onboardingDismissedAt: null,
        creditRewardClaimedAt,
        creditRewardUsd,
        updatedAt: nowIso,
      };
    }, viewer => {
      const claimedAt = viewer.persona!.creditRewardClaimedAt ?? null;
      const amountUsd = claimedAt ? GAME_CREDIT_REWARD_USD : 0;
      return {
        viewerId,
        persona: viewer.persona!,
        rewardGrantedNow: grantedNow,
        creditRewardUsd: amountUsd,
        creditReward: {
          amountUsd,
          claimed: Boolean(claimedAt),
          claimedAt,
          mode: 'local-preview' as const,
        },
      };
    });
  }

  recordActions(viewerId: string, rawEvents: unknown) {
    if (!Array.isArray(rawEvents) || rawEvents.length === 0 || rawEvents.length > 20) {
      throw new CommunityError('events must be an array of 1 to 20 items');
    }
    const parsed: GameActionEvent[] = [];
    for (const entry of rawEvents) {
      const normalized = normalizeGameActionEvent(entry);
      if (!normalized) throw new CommunityError('Invalid For You action event');
      parsed.push(normalized);
    }
    return this.update(viewerId, viewer => {
      const existing = viewer.actions ?? [];
      const seen = new Set(existing.map(item => item.id));
      const merged = [...existing];
      for (const event of parsed) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        merged.push(event);
      }
      viewer.actions = merged.slice(-GAME_ACTION_HISTORY_LIMIT);
    }, viewer => ({
      count: viewer.actions?.length ?? 0,
      actions: viewer.actions ?? [],
    }));
  }

  resetPersona(viewerId: string, accountUserName?: string) {
    return this.update(viewerId, viewer => {
      delete viewer.persona;
      delete viewer.actions;
    }, () => ({
      viewerId,
      persona: defaultGamePersona(accountUserName),
      persisted: false as const,
      actions: [] as GameActionEvent[],
    }));
  }
}
const stores = new Map<string, CommunityStore>();
export function storeFor(workspace: string) {
  const key = path.resolve(workspace);
  let store = stores.get(key);
  if (!store) { store = new CommunityStore(key); stores.set(key, store); }
  return store;
}

/** Read the same connector profile/session used by OpenDesignAccount.summary, without refreshing or migrating credentials. */
export async function communityAccountProfile(workspace: string): Promise<{ viewerId: string; userName?: string }> {
  try {
    const root = accountDirectory(workspace);
    const [credentials, session] = await Promise.all([
      readFile(path.join(root, 'credentials', 'config.json'), 'utf8').then(JSON.parse),
      readFile(path.join(root, 'session.json'), 'utf8').then(JSON.parse),
    ]);
    const profile = credentials?.profiles?.prod;
    // session.id is regenerated on login; user.id is the stable account identifier.
    if (typeof session?.id === 'string' && session.id && !profile?.pendingLogin
      && profile?.controlKey && profile.controlKeyId && profile.runtimeKey
      && typeof profile.user?.id === 'string' && profile.user.id) {
      return {
        viewerId: 'account-' + createHash('sha256').update('opengame-community\0' + profile.user.id).digest('hex'),
        ...(typeof profile.user?.name === 'string' && profile.user.name.trim() ? { userName: profile.user.name.trim() } : {}),
      };
    }
  } catch { /* Anonymous and unavailable local credentials use the same local viewer. */ }
  return { viewerId: 'local' };
}

export async function communityViewerId(workspace: string): Promise<string> {
  return (await communityAccountProfile(workspace)).viewerId;
}

/** A post's shown counts: its preset (see `shared/game-community-presets.ts`) plus the marks recorded here. */
export function shownTotals(item: CommunityItem, recorded?: { likes: number; reactions: Record<string, number> }) {
  const preset = item as unknown as CommunityPresetItem;
  const reactions = dictionary<number>();
  for (const [id, value] of Object.entries(communityPresetReactions(preset))) reactions[id] = value ?? 0;
  for (const [id, value] of Object.entries(recorded?.reactions ?? {})) reactions[id] = (reactions[id] ?? 0) + value;
  return { likes: communityPresetLikes(preset) + (recorded?.likes ?? 0), reactions };
}

/** Reserve community, persona, creator lookup, and For You endpoints before the generic game ID routes. */
export async function gameCommunityHttp(req: IncomingMessage, res: ServerResponse, parts: string[], workspace: string, input: (req: IncomingMessage, maxBytes?: number) => Promise<unknown>, requestUrl?: URL): Promise<boolean> {
  const isPersona = parts[0] === 'persona' && (parts.length === 1 || (parts.length === 2 && (parts[1] === 'complete' || parts[1] === 'username-check')));
  const isCreatorLookup = parts[0] === 'creators' && parts.length === 2;
  const isForYouEvents = parts[0] === 'for-you' && parts.length === 2 && parts[1] === 'events';
  if (parts[0] !== 'community-feed' && parts[0] !== 'community-follows' && !isPersona && !isCreatorLookup && !isForYouEvents) return false;
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
    return true;
  };
  try {
    const follows = parts[0] === 'community-follows' && parts.length === 1;
    const feed = parts[0] === 'community-feed' && parts.length === 1;
    const action = parts[0] === 'community-feed' && parts.length === 3 && ['like', 'reactions'].includes(parts[2]);
    const personaRoot = parts[0] === 'persona' && parts.length === 1;
    const personaComplete = parts[0] === 'persona' && parts.length === 2 && parts[1] === 'complete';
    const usernameCheck = parts[0] === 'persona' && parts.length === 2 && parts[1] === 'username-check';
    if (!follows && !feed && !action && !personaRoot && !personaComplete && !usernameCheck && !isCreatorLookup && !isForYouEvents) {
      return json(404, { error: 'Unknown community endpoint' });
    }
    const allowed = follows ? ['GET', 'PUT']
      : (feed || usernameCheck || isCreatorLookup) ? ['GET']
      : personaRoot ? ['GET', 'PUT', 'DELETE']
      : (personaComplete || isForYouEvents) ? ['POST']
      : ['PUT'];
    if (!allowed.includes(req.method ?? '')) {
      res.setHeader('Allow', allowed.join(', '));
      return json(405, { error: 'Method not allowed' });
    }
    const store = storeFor(workspace);
    const { viewerId, userName } = await communityAccountProfile(workspace);
    if (feed) {
      const loaded = await feedLoader.load();
      const { totals: recorded, viewer } = await store.snapshot(viewerId);
      // Shown totals: every post's preset (product rule) plus the marks recorded on this server.
      const totals = dictionary<{ likes: number; reactions: Record<string, number> }>();
      for (const item of loaded.items) totals[item.id] = shownTotals(item, recorded[item.id]);
      return json(200, { ...loaded, totals, recorded, viewer });
    }
    if (follows && req.method === 'GET') return json(200, (await store.snapshot(viewerId)).viewer.follows);
    if (personaRoot && req.method === 'GET') return json(200, await store.getPersonaState(viewerId, userName));
    if (personaRoot && req.method === 'DELETE') return json(200, await store.resetPersona(viewerId, userName));
    if (usernameCheck) {
      const candidate = (requestUrl ?? new URL(req.url ?? '', 'http://localhost')).searchParams.get('username') ?? '';
      return json(200, await store.checkUsernameAvailability(viewerId, candidate));
    }
    if (isCreatorLookup) {
      const found = await store.findByUsername(viewerId, parts[1], userName);
      if (!found) return json(404, { error: 'Creator not found' });
      return json(200, found);
    }

    const target = action ? (await feedLoader.load()).items.find(item => item.id === parts[1]) : undefined;
    if (action && !target) return json(404, { error: 'Unknown community item' });
    let body: unknown;
    const maxBytes = (personaRoot || personaComplete || isForYouEvents) ? PERSONA_WRITE_MAX_BYTES : WRITE_MAX_BYTES;
    try { body = await input(req, maxBytes); }
    catch { throw new CommunityError(`Invalid JSON body or body exceeds ${Math.round(maxBytes / 1024)} KB`); }

    if (follows) return json(200, await store.follow(viewerId, body));
    if (personaRoot) return json(200, await store.savePersona(viewerId, body));
    if (personaComplete) {
      const payload = object(body) && 'persona' in body ? body.persona : body;
      const claimCreditReward = object(body) && typeof body.claimCreditReward === 'boolean'
        ? body.claimCreditReward
        : true;
      return json(200, await store.completePersonaOnboarding(viewerId, payload, { claimCreditReward }));
    }
    if (isForYouEvents) {
      const events = object(body) && Array.isArray(body.events) ? body.events : body;
      return json(200, await store.recordActions(viewerId, events));
    }
    if (!object(body)) throw new CommunityError('Expected a JSON object');
    if (parts[2] === 'like') {
      if (typeof body.liked !== 'boolean') throw new CommunityError('liked must be a boolean');
      const result = await store.like(viewerId, parts[1], body.liked);
      return json(200, { ...result, recordedLikes: result.likes, likes: shownTotals(target!, { likes: result.likes, reactions: {} }).likes });
    }
    if (typeof body.reaction !== 'string' || !reactionIds.has(body.reaction) || typeof body.on !== 'boolean') throw new CommunityError('Invalid community reaction');
    const result = await store.react(viewerId, parts[1], body.reaction, body.on);
    return json(200, { ...result, recordedReactions: result.reactions, reactions: shownTotals(target!, { likes: 0, reactions: result.reactions }).reactions });
  } catch (error) {
    return json(error instanceof CommunityError ? error.status : 500, {
      error: error instanceof CommunityError ? error.message : 'Community state unavailable',
      ...(error instanceof CommunityError && error.code ? { code: error.code } : {}),
    });
  }
}
