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
import { access, mkdir } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { AmrPilotAuthClient, AmrPilotSession } from '../src/auth/amr-pilot-auth.ts';
import type { PilotTurnTokenIssuer } from '../src/auth/pilot-turn-grants.ts';
import type { PilotTurnClaims } from '../src/auth/pilot-turn-token.ts';
import { createPilotAuthorization } from './cloud/pilot/authorization.ts';
import { setLibraryAccess, type LibraryIndexInput, type LibraryVersionFile } from './cloud/shelf/library-index.ts';
import { configuredRemixShelf } from './cloud/shelf-remix.ts';
import { cloudDataDir, cloudDataKey, isCloudDataOwner, type CloudDataOwner } from '../shared/cloud-data-dir.ts';
import { runtimeEnv } from '../shared/runtime-env.ts';
import type { WorkspaceStore } from '../workspace.ts';
import type { OmTracking } from '../shared/tracking.ts';

type ServerModule = typeof import('../server.ts');
type WorkspaceModule = typeof import('../workspace.ts');
type SuperAgentModule = typeof import('./super-agent.ts');

export type CloudBridgeOptions = {
  /** Root of the persistent data disk; each person gets the directory `shared/cloud-data-dir.ts` names. */
  dataDir: string;
  /** Public origin of the cloud app (`APP_PUBLIC_ORIGIN`). */
  publicOrigin: string;
  amrPilotAuth?: AmrPilotAuthClient;
  /** Issues each Pilot turn's OpenGame MCP tokens (OPEND-6188); without it turns run without them. */
  pilotTurnTokens?: PilotTurnTokenIssuer;
  /** The workspace's asset library (OPEND-6234); the api binds it to its asset library service. */
  library?: {
    index(workspaceId: string, input: LibraryIndexInput): Promise<unknown>;
    versionFile(workspaceId: string, assetId: string, versionId: string): Promise<LibraryVersionFile | null>;
  };
  /** The api's server-side tracking for one person (OPEND-6244); their conversations report turn events through it. */
  conversationTracking?: (userId: string) => Pick<OmTracking, 'track'>;
};

export type CloudBridge = {
  getShelfBinding(owner: CloudDataOwner, gameId: string): Promise<string | undefined>;
  /**
   * Runs one request through `server.ts` against the signed-in person's own data directory. `trackingUserId` is the
   * ID the person's events are reported under; without it their conversations report none.
   */
  handleRequest(req: IncomingMessage, res: ServerResponse, owner: CloudDataOwner, session?: AmrPilotSession, trackingUserId?: string): Promise<void>;
  stopPilotSession(sessionKey: string): Promise<void>;
  /** True while the Pilot turn the token names is still running for that chat and game. */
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
  if (runtimes.isLocalDirectEnabled(env)) {
    throw new CloudBridgeConfigError('local Agent CLIs are still enabled after setting the cloud deployment mode');
  }

  // Conversation services are cached per store object, so each person keeps one store for
  // the lifetime of the process. The store is created synchronously so concurrent first
  // requests of the same person share it.
  const stores = new Map<string, WorkspaceStore>();
  // Owners whose conversation service already reports through the person's tracking.
  const tracked = new Set<string>();
  const storeFor = async (owner: CloudDataOwner): Promise<WorkspaceStore> => {
    const key = cloudDataKey(owner);
    let store = stores.get(key);
    if (!store) {
      store = new workspace.WorkspaceStore(cloudDataDir(dataDir, owner));
      if (shelf) {
        games.gameProjectsFor(store.directory).setShelfClient(shelf, dataDir);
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
    await mkdir(store.directory, { recursive: true });
    return store;
  };
  // The process-wide handler context is separate from authenticated Pilot access.
  const context: Parameters<ServerModule['handler']>[3] = {};
  const pilotAuthorization = options.amrPilotAuth && createPilotAuthorization(options.amrPilotAuth, env);
  let closing = false;
  const gameTools = gameToolsModule.createCloudGameTools({ storeFor, shelf });

  return {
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
      const store = await storeFor(owner);
      const key = cloudDataKey(owner);
      if (trackingUserId && options.conversationTracking && !tracked.has(key)) {
        superAgent.superAgentConversations(store, options.conversationTracking(trackingUserId));
        tracked.add(key);
      }
      // `server.ts` only accepts its own host and requires Origin to match Host on writes.
      // The cloud app has one public origin, so requests are handled as if they arrived on it
      // even when a proxy rewrote the Host header.
      req.headers.host = publicOrigin.host;
      const pilotAccess = pilotAuthorization?.access(session);
      await server.handler(req, res, store, context, pilotAccess);
    },
    async isPilotTurnActive(claims) {
      if (closing) return false;
      return gameTools.isPilotTurnActive(claims);
    },
    async callGameTool(claims, call) {
      if (closing) throw new games.GameError('The server is shutting down', 503, 'SHUTTING_DOWN', false);
      return gameTools.callGameTool(claims, call);
    },
    async stopPilotSession(sessionKey) {
      await Promise.all([
        pilotAuthorization?.revokeSession(sessionKey),
        ...[...stores.values()].map(store => superAgent.superAgentConversations(store).stopPilotSession(sessionKey)),
      ]);
    },
    async close() {
      closing = true;
      await Promise.allSettled(
        [...stores.values()].map(store => superAgent.superAgentConversations(store).close()),
      );
    },
  };
}
