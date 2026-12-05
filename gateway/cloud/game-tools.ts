/**
 * Game tools for the cloud Pilot Agent (OPEND-6188).
 *
 * In the cloud a game's files live in Shelf, and the Agent writes them in its Pilot sandbox. Before each MCP call
 * Pilot commits the sandbox to a new Shelf revision and names it in `X-Shelf-Revision`; the tools here run against
 * exactly that revision:
 *
 * - `get` and `read_file` read the revision from Shelf.
 * - `validate`, `simulate`, `playtest` and `publish` copy the revision into a temporary snapshot laid out like a
 *   local workspace (`<tmp>/games/<id>/`, with the game's metadata) and run the same game-projects operations the
 *   local MCP uses against it. The snapshot is removed afterwards.
 * - `capture_cover` takes no screenshot (OPEND-6125): the Agent screenshots the game with its sandbox browser and
 *   saves `assets/cover.png`, which Pilot's commit puts in the revision. The tool checks the file is there and points
 *   the game's cover at it.
 * - `set_status` and `update_meta` change the game record through the local MCP code path.
 *
 * Playtest screenshots are outputs, not game source: they go to the game's folder on the owner-scoped diagnostics
 * directory. Returned paths are rewritten to the game's play URLs.
 */
import { shelfGameTuning } from './shelf/game-tuning.ts';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PilotTurnClaims } from '../../src/auth/pilot-turn-token.ts';
import { GameBundleFiles, type GameFileLocation } from '../../src/services/game-bundle-files.ts';
import { dispatchGameTool, forgetGameProjects, GameError, gameProjectsFor, type GameProjects } from '../../game-projects.ts';
import { isCloudDataOwner, type CloudDataOwner } from '../../shared/cloud-data-dir.ts';
import type { WorkspaceStore } from '../../workspace.ts';
import { superAgentConversations } from '../super-agent.ts';
import { loadShelfSdk, type ShelfClient } from './shelf/client.ts';

export const CLOUD_GAME_TOOL_NAMES = [
  'openmotion_game_get',
  'openmotion_game_search_game_props',
  'openmotion_game_import_game_prop',
  'openmotion_game_read_file',
  'openmotion_game_tune',
  'openmotion_game_customize',
  'openmotion_game_validate',
  'openmotion_game_compliance_audit',
  'openmotion_game_simulate',
  'openmotion_game_playtest',
  'openmotion_game_capture_cover',
  'openmotion_game_set_status',
  'openmotion_game_update_meta',
  'openmotion_game_publish',
] as const;

export type CloudGameToolCall = { name: string; args: Record<string, unknown>; revision: string };

export type CloudGameToolsOptions = {
  /** The owner's workspace store, the one the cloud bridge serves their requests from. */
  storeFor(owner: CloudDataOwner): Promise<WorkspaceStore>;
  shelf: ShelfClient | undefined;
  /** How long Shelf may wait for the named revision to become visible. */
  revisionWaitMs?: number;
  /** Where revision snapshots are created; the system temporary directory by default. */
  tmpDir?: string;
};

export type CloudGameTools = {
  isPilotTurnActive(claims: PilotTurnClaims): Promise<boolean>;
  callGameTool(claims: PilotTurnClaims, call: CloudGameToolCall): Promise<unknown>;
};

/** Pilot commits before each call, so the revision is normally visible at once; this bounds replication lag. */
export const DEFAULT_REVISION_WAIT_MS = 10_000;
/** The same bounds game exports use. */
const MAX_SNAPSHOT_FILES = 5000;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const READ_CONCURRENCY = 8;
/** Binding and creation fields that would make the snapshot look like a Shelf game again. */
const SHELF_FIELDS = ['shelfRemixReceiptKey', 'shelfProjectId', 'shelfRevision', 'shelfFiles', 'createRequest'];
/** Where the Agent saves the cover it screenshots in its sandbox; the same path the local capture writes. */
const COVER_PATH = 'assets/cover.png';

const fail = (message: string, status: number, code: string) => new GameError(message, status, code, false);

function revisionUnavailable(revision: string) {
  return fail(`Shelf revision ${revision} is not available yet; retry the call.`, 503, 'shelf_revision_unavailable');
}

/** Maps a Shelf failure while pinning or listing a revision: a missing or unreachable revision is retryable. */
function shelfFailure(error: unknown, revision: string): unknown {
  const { ShelfError } = loadShelfSdk();
  if (!(error instanceof ShelfError)) return error;
  if (error.code === 'not_found' || error.code === 'unavailable' || error.code === 'conflict') return revisionUnavailable(revision);
  return fail(`Shelf request failed (${error.code})`, 502, 'shelf_error');
}

type Snapshot = {
  /** The temporary workspace: `<workspace>/games/<id>/` holds the game. */
  workspace: string;
  gameDir: string;
  /** Paths copied from the revision, so outputs can be told apart from source. */
  files: Set<string>;
  service: GameProjects;
};

/** Rewrites snapshot file paths in a result (or error message) to the URLs play serves them at. */
function relocate<T>(value: T, replacements: Array<[string, string]>): T {
  let text = JSON.stringify(value);
  if (text === undefined) return value;
  for (const [from, to] of replacements) text = text.replaceAll(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1));
  return JSON.parse(text);
}

export function createCloudGameTools(options: CloudGameToolsOptions): CloudGameTools {
  const { storeFor, shelf } = options;
  const waitMs = options.revisionWaitMs ?? DEFAULT_REVISION_WAIT_MS;
  // Shelf-bound games only: the data directory argument is used for games kept on disk, never here.
  const bundles = shelf ? new GameBundleFiles(tmpdir(), shelf) : undefined;
  // One headless browser run at a time per person, as the local service queues them per workspace.
  const browserRuns = new Map<string, Promise<unknown>>();

  const ownerOf = (claims: PilotTurnClaims) => ({ workspaceId: claims.workspaceId, userId: claims.userId });

  /** Waits until Shelf shows `revision` for the game and returns the game's Shelf project. */
  async function pinRevision(games: GameProjects, gameId: string, revision: string): Promise<string> {
    if (typeof revision !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(revision)) {
      throw fail('A valid Shelf revision is required', 400, 'invalid_revision');
    }
    const projectId = await games.getShelfBinding(gameId);
    if (!projectId) throw fail('This game has no Shelf project, so its files cannot be read at a revision', 409, 'game_not_on_shelf');
    if (!shelf) throw fail('Shelf storage is not configured', 503, 'shelf_unavailable');
    try {
      const visible = await shelf.getRevision({ projectId, atLeast: revision, waitMs });
      // Revisions are opaque: when Shelf answers with another one, confirm the requested revision can be read.
      if (visible.revision !== revision) await shelf.list({ projectId, revision, limit: 1 });
    } catch (error) {
      throw shelfFailure(error, revision);
    }
    return projectId;
  }

  async function listRevision(location: GameFileLocation, revision: string) {
    try {
      return await bundles!.list(location, revision);
    } catch (error) {
      throw shelfFailure(error, revision);
    }
  }

  /** Copies the revision and the game's metadata into a temporary workspace the game-projects operations can use. */
  async function materialize(games: GameProjects, location: GameFileLocation, revision: string): Promise<Snapshot> {
    const { dir } = await games.locate(location.id, true);
    const stored = JSON.parse(await readFile(path.join(dir, 'game.json'), 'utf8')) as Record<string, unknown>;
    for (const field of SHELF_FIELDS) delete stored[field];
    const files = await listRevision(location, revision);
    if (files.length > MAX_SNAPSHOT_FILES) throw fail('Too many game files', 413, 'GAME_TOO_LARGE');
    if (files.reduce((sum, file) => sum + file.bytes, 0) > MAX_SNAPSHOT_BYTES) throw fail('Game files exceed 64 MiB', 413, 'GAME_TOO_LARGE');

    const workspace = await mkdtemp(path.join(options.tmpDir ?? tmpdir(), 'opengame-revision-'));
    const gameDir = path.join(workspace, 'games', location.id);
    try {
      await mkdir(gameDir, { recursive: true });
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, async () => {
        while (next < files.length) {
          const file = files[next++];
          let data: Buffer;
          try { data = await bundles!.read(location, file.path, revision); }
          catch (error) { throw shelfFailure(error, revision); }
          const target = path.join(gameDir, ...file.path.split('/'));
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, data);
        }
      }));
      await writeFile(path.join(gameDir, 'game.json'), JSON.stringify(stored, null, 2));
      return { workspace, gameDir, files: new Set(files.map(file => file.path)), service: gameProjectsFor(workspace, games.runtimeRoot) };
    } catch (error) {
      await rm(workspace, { recursive: true, force: true });
      throw error;
    }
  }

  async function dispose(snapshot: Snapshot) {
    forgetGameProjects(snapshot.workspace);
    await rm(snapshot.workspace, { recursive: true, force: true, maxRetries: 3 });
  }

  async function keepPlaytestOutputs(snapshot: Snapshot, games: GameProjects, gameId: string) {
    const from = snapshot.service.playtestDiagnosticsDir(gameId);
    const entries = await readdir(from, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const to = games.playtestDiagnosticsDir(gameId);
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(?:png|webp|jpe?g)$/i.test(entry.name)) continue;
      await mkdir(to, { recursive: true });
      await copyFile(path.join(from, entry.name), path.join(to, entry.name));
    }
  }

  /** Runs a headless browser tool after the owner's earlier ones. */
  function queueBrowserRun<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = browserRuns.get(key) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(run);
    const settled = result.catch(() => {});
    browserRuns.set(key, settled);
    void settled.then(() => { if (browserRuns.get(key) === settled) browserRuns.delete(key); });
    return result;
  }

  async function runPlaytest(games: GameProjects, snapshot: Snapshot, gameId: string, args: Record<string, unknown>) {
    const playBase = (await games.get(gameId)).playUrl.replace(/index\.html$/, '');
    const replacements: Array<[string, string]> = [
      [snapshot.service.playtestDiagnosticsDir(gameId) + path.sep, '/motion-api/games/' + encodeURIComponent(gameId) + '/playtests/'],
      [snapshot.gameDir + path.sep, playBase],
    ];
    try {
      const result = await snapshot.service.playtest(gameId, args as Parameters<GameProjects['playtest']>[1]);
      await keepPlaytestOutputs(snapshot, games, gameId);
      return relocate(result, replacements);
    } catch (error) {
      if (!(error instanceof GameError)) throw error;
      // A failed playtest names its screenshot; keep it and point the message at it.
      await keepPlaytestOutputs(snapshot, games, gameId).catch(() => {});
      throw new GameError(relocate(error.message, replacements), error.status, error.code, error.applied);
    }
  }

  /** Points the game's cover at the screenshot the Agent saved in this revision. */
  async function captureCover(games: GameProjects, projectId: string, gameId: string, revision: string) {
    let saved;
    try {
      saved = await shelf!.stat({ projectId, path: COVER_PATH, revision });
    } catch (error) {
      throw shelfFailure(error, revision);
    }
    if (!saved) {
      throw fail(`No ${COVER_PATH} in this revision. Screenshot the running game in your sandbox browser and save it to /workspace/${COVER_PATH} first.`, 404, 'GAME_COVER_NOT_FOUND');
    }
    try {
      // updateMeta reads the cover from Shelf and accepts only an image of cover size, as it does for local covers.
      return { game: await games.updateMeta(gameId, { cover: COVER_PATH }), cover: COVER_PATH };
    } catch (error) {
      if (error instanceof GameError && error.status === 400 && !error.code) throw fail(error.message, 400, 'GAME_COVER_INVALID');
      throw error;
    }
  }

  return {
    async isPilotTurnActive(claims) {
      const owner = ownerOf(claims);
      if (!isCloudDataOwner(owner)) return false;
      const store = await storeFor(owner);
      let chat;
      try {
        chat = await superAgentConversations(store).get(claims.chatId);
      } catch (error) {
        if ((error as Error).message === 'CONVERSATION_NOT_FOUND') return false;
        throw error;
      }
      const input = chat.remote?.activeInput;
      return Boolean(input && !input.stopRequested && input.requestId === claims.turnId
        && chat.remote?.session?.gameId === claims.gameId);
    },

    async callGameTool(claims, call) {
      const owner = ownerOf(claims);
      if (!isCloudDataOwner(owner)) throw fail('Invalid workspace', 400, 'INVALID_WORKSPACE');
      if (!(CLOUD_GAME_TOOL_NAMES as readonly string[]).includes(call.name)) throw fail(`Unknown game tool: ${call.name}`, 404, 'unknown_tool');
      const store = await storeFor(owner);
      const games = gameProjectsFor(store.directory);
      const gameId = claims.gameId;
      const args = { ...call.args, id: gameId };
      const tool = call.name.replace(/^openmotion_game_/, '');

      // Changes to the game record need no files: they take the local MCP code path.
      if (tool === 'set_status' || tool === 'update_meta') return dispatchGameTool(call.name, args, store.directory);

      const revision = call.revision;
      const projectId = await pinRevision(games, gameId, revision);
      const location: GameFileLocation = { id: gameId, workspaceId: owner.workspaceId, ownerUserId: owner.userId, shelfProjectId: projectId };
      if (tool === 'search_game_props') {
        const { searchGameProps } = await import('../game-prop-catalog.ts');
        return { ...await searchGameProps(call.args.query), revision };
      }
      if (tool === 'import_game_prop') return games.importBuiltInProp(gameId, call.args.catalogId, call.args.palette, revision);
      if (tool === 'customize') {
        if (call.args.subAction === 'get') {
          const card = await games.getRemixState(gameId);
          if (card.shelfRevision !== revision) throw fail('The game has changed since this turn committed.', 409, 'revision_conflict');
          return card;
        }
        if (call.args.subAction !== 'save' || call.args.shelfRevision !== revision) {
          throw fail('Save requires the current Shelf revision.', 409, 'revision_conflict');
        }
        return games.updateRemixState(gameId, call.args.customization, revision);
      }
      if (tool === 'tune') {
        const tuning = await shelfGameTuning(games, shelf!, projectId, revision);
        if (call.args.action === 'commit' && !call.args.patch) throw fail('Supply the tuning patch to commit', 400, 'invalid_patch');
        return tuning.toolAction({ ...args, expectedRevision: revision } as Parameters<typeof tuning.toolAction>[0]);
      }
      if (tool === 'get') {
        const files = await listRevision(location, revision);
        return { ...await games.get(gameId), hasLogicModule: files.some(file => file.path === 'logic.js'), files, revision };
      }
      if (tool === 'read_file') return { ...await games.read(gameId, call.args.path as string, revision), revision };
      if (tool === 'capture_cover') return { ...await captureCover(games, projectId, gameId, revision), revision };

      const run = async () => {
        const snapshot = await materialize(games, location, revision);
        try {
          switch (tool) {
            case 'compliance_audit': return { ...await snapshot.service.complianceAuditReport(gameId, args as Parameters<GameProjects['complianceAuditReport']>[1]), revision };
            case 'validate': return { ...await snapshot.service.validate(gameId), revision };
            case 'simulate': return { ...await snapshot.service.simulate(gameId, args as Parameters<GameProjects['simulate']>[1]), revision };
            case 'publish': return { ...await games.publish(gameId, snapshot.service), revision };
            default: return { ...await runPlaytest(games, snapshot, gameId, args), revision };
          }
        } finally {
          await dispose(snapshot);
        }
      };
      return tool === 'playtest' ? queueBrowserRun(store.directory, run) : run();
    },
  };
}
