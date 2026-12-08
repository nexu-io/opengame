/**
 * Cloud bridge for conversations, games and Agent runtime directories (OPEND-5989).
 *
 * The cloud API (`src/entrypoints/api.ts`) authenticates the browser, then hands the raw Node
 * request and response to this module. The bridge runs the same `server.ts` handler the desktop
 * build uses, but against the caller's own data directory (one per workspace and user), so a
 * person only sees their own conversations and games, in a team workspace too.
 *
 * `server.ts` and its dependencies are loaded dynamically after the environment is prepared:
 * the deployment mode must be `cloud` before any of that code runs, otherwise it would start
 * local Agent CLIs on the server.
 */
import { constants } from 'node:fs';
import { access, mkdir, readdir } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { AmrPilotAuthClient, AmrPilotSession } from '../src/auth/amr-pilot-auth.ts';
import type { PilotTurnTokenIssuer } from '../src/auth/pilot-turn-grants.ts';
import type { PilotTurnStores } from '../src/contracts/pilot-turns.ts';
import type { ConversationStoresByOwner } from '../src/contracts/agent-conversations.ts';
import type { SuperAgentCluster } from '../src/contracts/super-agent-cluster.ts';
import type { GameStoresByOwner } from '../src/contracts/game-store.ts';
import type { GameTrailerStoresByOwner } from '../src/contracts/game-media.ts';
import type { PilotTurnClaims } from '../src/auth/pilot-turn-token.ts';
import { CloudError } from '../src/contracts/errors.ts';
import { createPilotAuthorization } from './cloud/pilot/authorization.ts';
import { setPilotCatalog, type PilotCatalog } from './cloud/pilot/catalog.ts';
import { checkPilotDelivery } from './cloud/pilot/delivery.ts';
import { setLibraryAccess, type LibraryIndexInput, type LibraryVersionFile } from './cloud/shelf/library-index.ts';
import { shelfGameMediaStore } from './cloud/shelf/game-media.ts';
import { configuredRemixShelf } from './cloud/shelf-remix.ts';
import { cloudDataDir, cloudDataKey, isCloudDataOwner, listCloudDataOwners, type CloudDataOwner } from '../shared/cloud-data-dir.ts';
import { runtimeEnv } from '../shared/runtime-env.ts';
import type { OmTracking } from '../shared/tracking.ts';
import type { HostContext } from '../tracking/host.ts';
import type { WorkspaceStore } from '../workspace.ts';

type ServerModule = typeof import('../server.ts');
type WorkspaceModule = typeof import('../workspace.ts');
type SuperAgentModule = typeof import('./super-agent.ts');

/** How often the bridge looks for cloud turns whose Pilot grant no process renews (OPEND-6259). */
export const PILOT_TURN_SCAN_MS = 60_000;

export type CloudBridgeOptions = {
  /**
   * Root of the pod-local working directory; each person gets the directory `shared/cloud-data-dir.ts` names.
   * With Shelf and PostgreSQL nothing in it has to outlive the pod (OPEND-6399).
   */
  dataDir: string;
  /** Public origin of the cloud app (`APP_PUBLIC_ORIGIN`). */
  publicOrigin: string;
  amrPilotAuth?: AmrPilotAuthClient;
  /**
   * Rebuilds a signed-in session from its token hash, so a cloud turn left by a restart is picked up and its Pilot
   * grant renewed while nobody has the conversation open (OPEND-6259). Without it turns are picked up on request only.
   */
  pilotSession?: (sessionKey: string) => AmrPilotSession;
  /** Issues each Pilot turn's OpenGame MCP tokens (OPEND-6188); without it turns run without them. */
  pilotTurnTokens?: PilotTurnTokenIssuer;
  /** Hard limit of one Pilot turn (`PILOT_TURN_TIMEOUT_MINUTES`); `SUPER_AGENT_TURN_TIMEOUT_MS` without it. */
  pilotTurnLimitMs?: number;
  /**
   * Where turn holds and Pilot grants are kept, so every replica sees them (OPEND-6399); the api binds it to
   * PostgreSQL. Without it they stay in each person's data directory.
   */
  turns?: PilotTurnStores;
  /**
   * Where conversations, Agent preferences and upload records are kept, so every replica serves them (OPEND-6399);
   * the api binds it to PostgreSQL. Without it they stay in each person's data directory.
   */
  conversations?: ConversationStoresByOwner;
  /**
   * Cross-replica Redis Pub/Sub and Hash coordinator for live SSE streaming, user control routing (`stop`, `approve`,
   * `steer`, `remove`, session logout) and queued-message session keys (OPEND-6159).
   */
  cluster?: SuperAgentCluster;
  /**
   * Where game metadata and create and remix receipts are kept, so every replica serves the same games (OPEND-6399);
   * the api binds it to PostgreSQL. It applies only with Shelf, where the game files are; without it games stay in
   * each person's data directory.
   */
  games?: GameStoresByOwner;
  /**
   * Where trailer jobs are recorded, so every replica sees a running or finished trailer (OPEND-6399); the api binds
   * it to PostgreSQL. It applies only with Shelf, where the trailer video and playtest screenshots are kept.
   */
  trailers?: GameTrailerStoresByOwner;
  /** The workspace's asset library (OPEND-6234); the api binds it to its asset library service. */
  library?: {
    index(workspaceId: string, input: LibraryIndexInput): Promise<unknown>;
    versionFile(workspaceId: string, assetId: string, versionId: string): Promise<LibraryVersionFile | null>;
  };
  /** The Motion Skill and template catalog of the api's MCP tools (OPEND-6350); attached Skills and templates are checked against it. */
  motionCatalog?: PilotCatalog;
  /** Cloud telemetry sink for per-owner Super Agent turn, feedback, and approval outcomes. */
  tracking?: CloudBridgeTracking;
};

export type CloudBridgeSuperAgentEvent =
  | 'super_agent_turn_result'
  | 'super_agent_turn_feedback'
  | 'super_agent_approval_result';

export type CloudBridgeTracking = {
  isEnabled(): boolean;
  /** Optional resolver mapping an owner to their canonical analytics userId (e.g. `appUserId ?? userId`). */
  resolveUserId?(owner: CloudDataOwner): Promise<string | null | undefined>;
  trackSuperAgentEvent(params: {
    event: CloudBridgeSuperAgentEvent;
    properties: Record<string, unknown>;
    userId?: string | null;
    eventId?: string;
    hostContext?: HostContext;
  }): void;
};

function createCloudSuperAgentTracking(sink: CloudBridgeTracking, getUserId: () => string): OmTracking {
  return {
    track(event, properties, eventId, _entrypoint, host) {
      if (!sink.isEnabled()) return 'disabled';
      if (
        event !== 'super_agent_turn_result'
        && event !== 'super_agent_turn_feedback'
        && event !== 'super_agent_approval_result'
      ) {
        return 'invalid';
      }
      sink.trackSuperAgentEvent({
        event,
        properties: properties as Record<string, unknown>,
        userId: getUserId(),
        eventId,
        hostContext: host,
      });
      return 'queued';
    },
    ingest: () => 'disabled',
    flush: async () => 'empty',
    setEnabled: () => {},
    reset: () => {},
    enabled: () => sink.isEnabled(),
    pending: () => 0,
    close: () => {},
  };
}

export type CloudBridge = {
  createOwnedGame(owner: CloudDataOwner, title: string, requestId: string): Promise<{ projectId: string; versionId: string }>;
  refreshGameDelivery(owner: CloudDataOwner, gameId: string): Promise<void>;
  importGameProp(owner: CloudDataOwner, gameId: string, catalogId: unknown, palette?: unknown): ReturnType<import('../game-projects.ts').GameProjects['importBuiltInProp']>;
  customizeGame(owner: CloudDataOwner, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  getShelfBinding(owner: CloudDataOwner, gameId: string): Promise<string | undefined>;
  /** Runs one request through `server.ts` against the signed-in person's own data directory. */
  handleRequest(req: IncomingMessage, res: ServerResponse, owner: CloudDataOwner, session?: AmrPilotSession, trackingUserId?: string): Promise<void>;
  stopPilotSession(sessionKey: string): Promise<void>;
  /**
   * True while the Pilot turn the token names is still running for that chat and game. Throws a 503
   * `CloudError` while this instance shuts down, since it can no longer tell.
   */
  isPilotTurnActive(claims: PilotTurnClaims): Promise<boolean>;
  /**
   * Runs one game tool against the Shelf revision Pilot committed. Throws an Error with numeric `status` (and
   * optional string `code`) on failure.
   */
  callGameTool(claims: PilotTurnClaims, call: { name: string; args: Record<string, unknown>; revision: string }): Promise<unknown>;
  /** Stops running conversations and ends open event streams before the HTTP server closes. */
  close(): Promise<void>;
};

export class CloudBridgeConfigError extends Error {
  constructor(message: string) {
    super(`cloud bridge: ${message}`);
    this.name = 'CloudBridgeConfigError';
  }
}

/**
 * Validates the configuration and sets the environment `server.ts` reads.
 * Throws `CloudBridgeConfigError` instead of serving with a configuration that would misbehave.
 */
export function prepareCloudEnvironment(
  options: CloudBridgeOptions,
  env: NodeJS.ProcessEnv = process.env,
): { dataDir: string; publicOrigin: URL } {
  const dataDir = options.dataDir.trim();
  if (!dataDir) throw new CloudBridgeConfigError('APP_DATA_DIR is required');

  let publicOrigin: URL;
  try {
    publicOrigin = new URL(options.publicOrigin);
  } catch {
    throw new CloudBridgeConfigError(`APP_PUBLIC_ORIGIN is not a valid URL: "${options.publicOrigin}"`);
  }

  // `server.ts` reads these through the runtime environment. They are always derived from the
  // cloud configuration here, so operators never set them separately on the cloud app.
  const vars = runtimeEnv.with(env);
  vars.set('deploymentMode', 'cloud');
  vars.set('publicOrigin', publicOrigin.origin);
  vars.set('dataDir', path.resolve(dataDir));
  // The shared editor is a desktop feature; on macOS it would otherwise start with the server code.
  vars.set('sharedEditor', '0');
  return { dataDir: path.resolve(dataDir), publicOrigin };
}

/** Prepares the environment, checks the data disk and loads `server.ts`. */
export async function createCloudBridge(
  options: CloudBridgeOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CloudBridge> {
  const { dataDir, publicOrigin } = prepareCloudEnvironment(options, env);
  setPilotCatalog(options.motionCatalog);
  try {
    await mkdir(path.join(dataDir, 'ws'), { recursive: true });
    await access(path.join(dataDir, 'ws'), constants.R_OK | constants.W_OK);
  } catch (error) {
    throw new CloudBridgeConfigError(
      `data directory "${dataDir}" is not writable (${(error as NodeJS.ErrnoException).code ?? String(error)})`,
    );
  }

  const shelf = configuredRemixShelf(env);
  const [server, workspace, superAgent, runtimes, games, gameToolsModule, pilotRun] = await Promise.all([
    import('../server.ts') as Promise<ServerModule>,
    import('../workspace.ts') as Promise<WorkspaceModule>,
    import('./super-agent.ts') as Promise<SuperAgentModule>,
    import('./agent-runtimes.ts'),
    import('../game-projects.ts'),
    import('./cloud/game-tools.ts'),
    import('./cloud/pilot/run.ts'),
  ]);
  pilotRun.setPilotTurnTokenIssuer(options.pilotTurnTokens);
  pilotRun.setPilotTurnLimitMs(options.pilotTurnLimitMs);
  if (runtimes.isLocalDirectEnabled(env)) {
    throw new CloudBridgeConfigError('local Agent CLIs are still enabled after setting the cloud deployment mode');
  }

  // The process-wide handler context is separate from authenticated Pilot access.
  const context: Parameters<ServerModule['handler']>[3] = {};
  const pilotAuthorization = options.amrPilotAuth && createPilotAuthorization(options.amrPilotAuth, env);
  const pilotSession = pilotAuthorization ? options.pilotSession : undefined;
  let closing = false;

  // Conversation services are cached per store object, so each person keeps one store for
  // the lifetime of the process. The store is created synchronously so concurrent first
  // requests of the same person share it.
  const stores = new Map<string, WorkspaceStore>();
  const trackingUserIds = new Map<string, string>();
  const storeFor = async (owner: CloudDataOwner): Promise<WorkspaceStore> => {
    const key = cloudDataKey(owner);
    let store = stores.get(key);
    if (!store) {
      store = new workspace.WorkspaceStore(cloudDataDir(dataDir, owner));
      if (options.turns) superAgent.setPilotTurnStore(store.directory, options.turns.forOwner(owner));
      if (options.conversations) superAgent.setConversationStores(store.directory, options.conversations.forOwner(owner));
      if (options.cluster) superAgent.setSuperAgentCluster(store.directory, options.cluster.forOwner(owner));
      if (pilotAuthorization && pilotSession) {
        superAgent.setSuperAgentPilotAccessResolver(
          store.directory,
          sessionKey => pilotAuthorization.access(pilotSession(sessionKey)),
        );
      }
      if (options.tracking) {
        superAgent.setSuperAgentTracking(
          store,
          createCloudSuperAgentTracking(options.tracking, () => trackingUserIds.get(key) ?? owner.userId),
        );
      }
      if (shelf) {
        const projects = games.gameProjectsFor(store.directory);
        projects.setShelfClient(shelf, dataDir);
        projects.setMediaStore(shelfGameMediaStore({ client: shelf, ownerKey: key }));
        if (options.games) projects.setGameStore(options.games.forOwner(owner));
        if (options.trailers) projects.setTrailerStore(options.trailers.forOwner(owner));
      } else if (runtimeEnv.with(env).get('prismEnv')) {
        games.gameProjectsFor(store.directory).setShelfRemixWriter(async () => {
          throw new games.GameError('Shelf storage for template remixes is not configured', 503);
        });
      }
      const library = options.library;
      if (library) {
        setLibraryAccess(store.directory, {
          index: input => library.index(owner.workspaceId, input),
          versionFile: (assetId, versionId) => library.versionFile(owner.workspaceId, assetId, versionId),
        });
      }
      stores.set(key, store);
    }
    if (options.tracking?.resolveUserId && !trackingUserIds.has(key)) {
      const resolved = await options.tracking.resolveUserId(owner).catch(() => undefined);
      const trimmed = typeof resolved === 'string' ? resolved.trim() : '';
      if (trimmed) trackingUserIds.set(key, trimmed);
    }
    await mkdir(store.directory, { recursive: true });
    return store;
  };

  // Cloud turns whose grant is kept but renewed by no process: one left by a restart, or one whose process
  // could not reach Pilot. Each is picked up with the session of the person who started it.
  let scanning: Promise<void> | undefined;
  const ownersWithDetachedTurns = async (): Promise<CloudDataOwner[]> => {
    if (options.turns) return options.turns.listDetached();
    const owners: CloudDataOwner[] = [];
    for (const owner of await listCloudDataOwners(dataDir)) {
      const grants = await readdir(path.join(cloudDataDir(dataDir, owner), 'super-agent', 'pilot-grants')).catch(() => []);
      if (grants.length) owners.push(owner);
    }
    return owners;
  };
  const resumeDetachedPilotTurns = async (session: (sessionKey: string) => AmrPilotSession) => {
    for (const owner of await ownersWithDetachedTurns()) {
      if (closing) return;
      const store = await storeFor(owner);
      await superAgent.superAgentConversations(store).resumeDetachedPilotTurns(sessionKey =>
        server.superAgentRuntimeFor(store, context, publicOrigin.origin, pilotAuthorization!.access(session(sessionKey))));
    }
  };
  const scanPilotTurns = () => {
    if (closing || scanning || !pilotSession) return;
    scanning = resumeDetachedPilotTurns(pilotSession)
      .catch(error => console.warn('[cloud-bridge] Could not pick up cloud turns', { error: (error as Error)?.message }))
      .finally(() => { scanning = undefined; });
  };
  const scanTimer = pilotSession ? setInterval(scanPilotTurns, PILOT_TURN_SCAN_MS) : undefined;
  scanTimer?.unref();
  scanPilotTurns();

  const stopLocalPilotSession = async (sessionKey: string) => {
    await Promise.all([
      pilotAuthorization?.revokeSession(sessionKey),
      ...[...stores.values()].map(store => superAgent.superAgentConversations(store).stopPilotSession(sessionKey)),
    ]);
  };

  const resumeDetachedOwnerTurn = async (owner: CloudDataOwner, chatId: string) => {
    if (closing || !pilotSession || !isCloudDataOwner(owner)) return;
    const store = await storeFor(owner);
    const storedGrant = options.turns
      ? await options.turns.forOwner(owner).readGrant(chatId).catch(() => null)
      : null;
    if (storedGrant?.sessionKey) {
      await superAgent.superAgentConversations(store).resumePilot(
        chatId,
        server.superAgentRuntimeFor(store, context, publicOrigin.origin, pilotAuthorization!.access(pilotSession(storedGrant.sessionKey))),
      );
      return;
    }
    await superAgent.superAgentConversations(store).resumeDetachedPilotTurns(sessionKey =>
      server.superAgentRuntimeFor(store, context, publicOrigin.origin, pilotAuthorization!.access(pilotSession(sessionKey))));
  };

  const [releaseSessionRevoked, releaseTurnDetached] = await Promise.all([
    options.cluster
      ? options.cluster.subscribeSessionRevoked(sessionKey => {
          if (!closing) void stopLocalPilotSession(sessionKey).catch(() => {});
        })
      : Promise.resolve(undefined),
    options.cluster && pilotSession
      ? options.cluster.subscribeTurnDetached((owner, chatId) => {
          if (!closing) {
            void resumeDetachedOwnerTurn(owner, chatId).catch(error => {
              console.warn('[cloud-bridge] Could not pick up detached cloud turn', {
                chatId,
                error: (error as Error)?.message,
              });
            });
          }
        })
      : Promise.resolve(undefined),
  ]);

  const gameTools = gameToolsModule.createCloudGameTools({ storeFor, shelf });

  return {
    async createOwnedGame(owner, title, requestId) {
      if (!isCloudDataOwner(owner)) throw new games.GameError('Invalid workspace', 400);
      if (!shelf) throw new games.GameError('Shelf storage is unavailable', 503);
      const store = await storeFor(owner);
      const { game } = await games.gameProjectsFor(store.directory).create({
        prompt: title, genre: null, style: null, setting: null, multiplayer: false, requestId,
      }, title);
      if (!game.shelfRevision) throw new games.GameError('The game has no confirmed Shelf version', 503);
      return { projectId: game.id, versionId: game.shelfRevision };
    },
    async refreshGameDelivery(owner, gameId) {
      if (!isCloudDataOwner(owner)) throw new games.GameError('Invalid workspace', 400);
      const store = await storeFor(owner);
      const delivery = await checkPilotDelivery({ games: games.gameProjectsFor(store.directory), gameId, shelf: shelf ?? null });
      if (delivery === 'unreadable' || delivery === 'not-in-shelf') throw new games.GameError('Cannot refresh the game delivery', 503);
    },
    async importGameProp(owner, gameId, catalogId, palette) {
      const store = await storeFor(owner);
      return games.gameProjectsFor(store.directory).importBuiltInProp(gameId, catalogId, palette);
    },
    async customizeGame(owner, args) {
      if (!isCloudDataOwner(owner)) throw new games.GameError('Invalid workspace', 400);
      const store = await storeFor(owner);
      const service = games.gameProjectsFor(store.directory);
      const id = String(args.id);
      return args.subAction === 'get' ? service.getRemixState(id)
        : service.updateRemixState(id, args.customization, typeof args.shelfRevision === 'string' ? args.shelfRevision : undefined);
    },
    async getShelfBinding(owner, gameId) {
      if (!isCloudDataOwner(owner)) return undefined;
      const store = await storeFor(owner);
      return games.gameProjectsFor(store.directory).getShelfBinding(gameId);
    },
    async handleRequest(req, res, owner, session, trackingUserId) {
      if (closing) {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"code":"SHUTTING_DOWN"}');
        return;
      }
      if (!isCloudDataOwner(owner)) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"code":"INVALID_WORKSPACE"}');
        return;
      }
      const trimmedTrackingUserId = typeof trackingUserId === 'string' ? trackingUserId.trim() : '';
      if (trimmedTrackingUserId) {
        trackingUserIds.set(cloudDataKey(owner), trimmedTrackingUserId);
      }
      const store = await storeFor(owner);
      // `server.ts` only accepts its own host and requires Origin to match Host on writes.
      // The cloud app has one public origin, so requests are handled as if they arrived on it
      // even when a proxy rewrote the Host header.
      req.headers.host = publicOrigin.host;
      const pilotAccess = pilotAuthorization?.access(session);
      await server.handler(req, res, store, context, pilotAccess);
    },
    async isPilotTurnActive(claims) {
      // Shutting down says nothing about the turn: another instance carries it on (OPEND-6432). Answering
      // "ended" would make Pilot wind the turn down and a refresh revoke its grant; 503 is retried instead.
      if (closing) throw new CloudError('SERVICE_UNAVAILABLE', 'The server is shutting down');
      return gameTools.isPilotTurnActive(claims);
    },
    async callGameTool(claims, call) {
      if (closing) throw new games.GameError('The server is shutting down', 503, 'SHUTTING_DOWN', false);
      return gameTools.callGameTool(claims, call);
    },
    async stopPilotSession(sessionKey) {
      await stopLocalPilotSession(sessionKey);
      await options.cluster?.publishSessionRevoked(sessionKey).catch(() => {});
    },
    async close() {
      closing = true;
      clearInterval(scanTimer);
      await scanning;
      await Promise.allSettled(
        [...stores.values()].map(store => superAgent.superAgentConversations(store).close()),
      );
      await Promise.allSettled([
        releaseSessionRevoked?.(),
        releaseTurnDetached?.(),
        options.cluster?.close(),
      ]);
    },
  };
}
