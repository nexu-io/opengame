/** Workspace game metadata is scoped to the creator. File contents come from Shelf or the owner's data disk. */
import { createHash } from 'node:crypto';
import type { GameBundleFiles } from './game-bundle-files.ts';
import { CloudError } from '../contracts/errors.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AuthContext } from '../contracts/auth.ts';
import { gameMimeForPath, resolveSafeDiskFile } from './game-play-service.ts';
import type {
  GamePlayContentSource,
  GameSourceReadOptions,
  GamePlayEntryResolution,
  GamePlayResolvedFile,
  GameProjectReadPort,
  GameProjectRecord,
} from './game-ports.ts';
import { verifyShelfRevision, type ShelfClient } from '../../gateway/cloud/shelf/client.ts';
import { cloudDataDir, cloudDataKey, isCloudDataOwner, listCloudDataOwners, type CloudDataOwner } from '../../shared/cloud-data-dir.ts';

/** The game metadata fields play needs; the rest of `game.json` is not read here. */
type StoredGameMeta = {
  id?: string;
  title?: string;
  description?: string;
  controls?: string;
  genre?: GameProjectRecord['genre'];
  style?: GameProjectRecord['style'];
  status?: GameProjectRecord['status'];
  updatedAt?: string;
  multiplayer?: boolean;
  playableAd?: boolean;
  source?: string;
  shelfProjectId?: string;
};

type LocatedGame = { owner: CloudDataOwner; meta: StoredGameMeta };

const GAME_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/;

/**
 * How long a confirmed owner of a game is trusted, for requests made with a preview token, without reading its
 * metadata and Shelf binding again (OPEND-6244). A preview loads dozens of files, and each request checked ownership
 * two or three times. The token pins the revision, so remembered metadata cannot serve a newer game as an older one;
 * requests without a token, such as issuing a preview address, always read it afresh. Only a confirmed owner is
 * remembered, so a game that was just created is found at once.
 */
export const GAME_OWNER_CACHE_MS = 60_000;
/** Upper bound of remembered owners; the oldest is dropped first. */
const GAME_OWNER_CACHE_MAX = 1_000;

function revisionOf(meta: StoredGameMeta): string {
  return (meta.updatedAt ?? 'v1').replace(/[^a-zA-Z0-9_.:-]/g, '-');
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

export class ShelfGameSource implements GamePlayContentSource, GameProjectReadPort {
  readonly kind = 'project' as const;
  private readonly dataDir: string;
  private readonly shelf: Pick<ShelfClient, 'read'> | null;
  private readonly files?: GameBundleFiles;
  private readonly getShelfBinding: (owner: CloudDataOwner, gameId: string) => Promise<string | undefined>;
  /** Who created a game, with the IDs as the signed-in user's session spells them. */
  private readonly owners = new Map<string, CloudDataOwner>();
  /** Recently confirmed owners, by owner and game. */
  private readonly confirmed = new Map<string, { located: LocatedGame; until: number }>();
  private readonly nowMs: () => number;

  constructor(options: {
    dataDir: string;
    shelf: Pick<ShelfClient, 'read'> | null;
    files?: GameBundleFiles;
    getShelfBinding: ShelfGameSource['getShelfBinding'];
    nowMs?: () => number;
  }) {
    this.nowMs = options.nowMs ?? Date.now;
    this.dataDir = path.resolve(options.dataDir);
    this.shelf = options.shelf;
    this.getShelfBinding = options.getShelfBinding;
    this.files = options.files;
  }

  private async readMeta(owner: CloudDataOwner, gameId: string): Promise<StoredGameMeta | null> {
    try {
      const file = await resolveSafeDiskFile(cloudDataDir(this.dataDir, owner), 'games/' + gameId + '/game.json');
      return file ? JSON.parse(await readFile(file, 'utf8')) as StoredGameMeta : null;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }
  }

  /** A workspace game in the given creator's directory. */
  private async ownedBy(owner: { workspaceId: string; userId: string }, gameId: string, byToken = false): Promise<LocatedGame | null> {
    if (!GAME_ID.test(gameId) || !isCloudDataOwner(owner)) return null;
    const key = cloudDataKey(owner) + '/' + gameId;
    const cached = byToken ? this.confirmed.get(key) : undefined;
    if (cached && cached.until > this.nowMs()) return cached.located;
    const meta = await this.readMeta(owner, gameId);
    if (!meta || (!this.files && !meta.shelfProjectId) || (meta.source && meta.source !== 'mine')) return null;
    if (meta.shelfProjectId && await this.getShelfBinding(owner, gameId) !== meta.shelfProjectId) return null;
    this.owners.set(gameId, { workspaceId: owner.workspaceId, userId: owner.userId });
    const located = { owner: { workspaceId: owner.workspaceId, userId: owner.userId }, meta };
    this.confirmed.delete(key);
    if (this.confirmed.size >= GAME_OWNER_CACHE_MAX) this.confirmed.delete(this.confirmed.keys().next().value!);
    this.confirmed.set(key, { located, until: this.nowMs() + GAME_OWNER_CACHE_MS });
    return located;
  }

  private async locate(gameId: string, options?: GameSourceReadOptions): Promise<LocatedGame | null> {
    const owner = options?.previewOwner ?? options?.auth ?? options?.tokenOwner;
    if (owner) return this.ownedBy(owner, gameId, owner === options?.previewOwner || owner === options?.tokenOwner);
    if (!GAME_ID.test(gameId)) return null;
    const known = this.owners.get(gameId);
    if (known) return this.ownedBy(known, gameId);
    const owners = (await listCloudDataOwners(this.dataDir)).sort((a, b) => cloudDataKey(a).localeCompare(cloudDataKey(b)));
    for (const owner of owners) {
      const found = await this.ownedBy(owner, gameId);
      if (found) return found;
    }
    return null;
  }

  private record(located: LocatedGame, gameId: string): GameProjectRecord {
    const { meta } = located;
    return {
      id: gameId,
      workspaceId: located.owner.workspaceId,
      ownerUserId: located.owner.userId,
      title: meta.title ?? '',
      description: meta.description ?? '',
      controls: meta.controls ?? '',
      genre: meta.genre ?? 'casual',
      style: meta.style ?? null,
      status: meta.status ?? 'draft',
      cover: null,
      revision: revisionOf(meta),
      updatedAt: meta.updatedAt ?? '',
      shelfProjectId: this.shelf ? meta.shelfProjectId : undefined,
    };
  }

  async getProject(auth: AuthContext, gameId: string): Promise<GameProjectRecord | null> {
    const located = await this.ownedBy(auth, gameId);
    return located ? this.record(located, gameId) : null;
  }

  async searchProjects(): Promise<readonly GameProjectRecord[]> {
    // Searching games is outside this change (OPEND-6094); the play engine only needs single lookups.
    return [];
  }

  async resolveEntry(gameId: string, options?: GameSourceReadOptions): Promise<GamePlayEntryResolution | null> {
    const owner = options?.previewOwner ?? options?.auth ?? options?.tokenOwner;
    const located = await this.locate(gameId, options);
    if (!located) return null;
    return {
      id: gameId,
      kind: 'project',
      revision: options?.revision ?? (options?.pinLatest && owner && this.files?.shelf && located.meta.shelfProjectId
        ? (await this.files.shelf.getRevision({ projectId: located.meta.shelfProjectId })).revision
        : revisionOf(located.meta)),
      workspaceId: located.owner.workspaceId,
      ownerUserId: located.owner.userId,
      ...(located.meta.title ? { title: located.meta.title } : {}),
      multiplayer: Boolean(located.meta.multiplayer),
      playableAd: Boolean(located.meta.playableAd),
    };
  }

  async readFile(gameId: string, relativePath: string, options?: GameSourceReadOptions): Promise<GamePlayResolvedFile | null> {
    const located = await this.locate(gameId, options);
    if (!located) return null;
    try {
      if (!this.shelf || !located.meta.shelfProjectId) {
        if (!this.files) return null;
        const revision = options?.revision;
        const data = await this.files.read(this.record(located, gameId), relativePath,
          options?.tokenOwner && revision === revisionOf(located.meta) ? undefined : revision);
        return { path: relativePath, data, mime: gameMimeForPath(relativePath),
          revision: revision ?? revisionOf(located.meta), etag: '"' + createHash('sha256').update(data).digest('hex') + '"' };
      }
      const input = { projectId: located.meta.shelfProjectId, path: relativePath,
        ...(options?.revision ? { revision: options.revision } : {}) };
      // A range Shelf cannot serve (416) is read whole, so play answers it with the file's real size.
      const result = options?.range
        ? await this.shelf.read({ ...input, range: options.range }).catch((error: unknown) => {
          if ((error as { status?: unknown } | null)?.status === 416) return this.shelf!.read(input);
          throw error;
        })
        : await this.shelf.read(input);
      if (result.status !== 'ok') return null;
      verifyShelfRevision(options?.revision, result.revision);
      return {
        path: relativePath,
        data: Buffer.from(result.body),
        mime: gameMimeForPath(relativePath) === 'application/octet-stream' && result.contentType
          ? result.contentType
          : gameMimeForPath(relativePath),
        etag: result.etag,
        revision: result.revision,
        ...(result.contentRange ? { contentRange: result.contentRange } : {}),
      };
    } catch (error) {
      if (error instanceof CloudError && error.status === 404) return null;
      if (errorCode(error) === 'not_found' || errorCode(error) === 'invalid_path') return null;
      throw error;
    }
  }
}
