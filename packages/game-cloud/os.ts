import type { GameCloudOsStatus, GameCloudRuntimeStatus } from '../../shared/game-contract.ts';
import { BACKEND_DIR, allocateIsolatedPorts, makeIsolatedProjectSlug, readGameCloudManifest } from './isolation.ts';
import { getCloudProvider } from './registry.ts';
import { getStorageStats } from './storage.ts';

export async function readGameCloudOsStatus(
  gameDir: string,
  gameId: string,
  workspace: string,
): Promise<GameCloudOsStatus> {
  void workspace;
  const manifest = await readGameCloudManifest(gameDir, gameId);
  const [storage, runtimeInfo] = await Promise.all([
    getStorageStats(gameDir),
    manifest
      ? getCloudProvider(manifest.provider).getRuntimeStatus({ gameDir, manifest })
      : Promise.resolve<{ status: GameCloudRuntimeStatus }>({
          status: {
            state: 'not_applicable',
            isolatedWorkdir: BACKEND_DIR,
            projectId: makeIsolatedProjectSlug(gameId),
            cliInstalled: false,
            dockerRunning: false,
          },
        }),
  ]);

  const rt = runtimeInfo.status;
  const fallbackPorts = manifest?.ports ?? allocateIsolatedPorts(gameId);
  const ports = rt.ports
    ? { api: rt.ports.api, db: rt.ports.db, studio: rt.ports.studio }
    : { api: fallbackPorts.api, db: fallbackPorts.db, studio: fallbackPorts.studio };

  return {
    gameId,
    projectSlug: manifest?.projectSlug ?? makeIsolatedProjectSlug(gameId),
    isolationDir: BACKEND_DIR,
    runtimeState: rt.state,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cliInstalled: Boolean(rt.cliInstalled),
    dockerRunning: Boolean(rt.dockerRunning),
    ports,
    ...(rt.apiUrl ? { apiUrl: rt.apiUrl } : {}),
    storageBytes: storage.totalBytes,
    mcpHttpPath: `/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`,
    cliCommand: `npm run cloud -- status --game ${gameId}`,
    checkedAt: new Date().toISOString(),
  };
}
