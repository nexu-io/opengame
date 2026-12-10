import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRedisAuthCache } from '../auth/store.ts';
import { getConfig } from '../infra/config.ts';
import { createLogger } from '../infra/logger.ts';
import { createRedisClient } from '../infra/redis.ts';
import { ShutdownCoordinator } from '../infra/shutdown.ts';
import { createPlatformModelGateway, type PlatformModelGateway } from '../services/model-gateway.ts';
import type { ModelCatalogCache, OpenDesignGatewayOptions } from '../services/opendesign-adapter.ts';
import { startWorkerRuntime, type WorkerRuntimeHandle } from '../workers/worker.ts';

export function createWorkerModelGateway(
  config: Parameters<typeof createPlatformModelGateway>[0],
  options: {
    catalogCache?: ModelCatalogCache;
    opendesign?: Partial<OpenDesignGatewayOptions>;
  } = {},
): PlatformModelGateway {
  return createPlatformModelGateway(config, {
    ...(options.catalogCache || options.opendesign
      ? {
          opendesign: {
            ...options.opendesign,
            ...(options.catalogCache ? { cache: options.catalogCache } : {}),
          },
        }
      : {}),
  });
}

export async function runWorkerEntrypoint(): Promise<WorkerRuntimeHandle> {
  const config = getConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    bindings: { service: `worker-${config.WORKER_ROLE}`, role: config.WORKER_ROLE },
  });
  logger.info('Booting OpenMotion cloud worker entrypoint', {
    role: config.WORKER_ROLE,
    nodeEnv: config.NODE_ENV,
    mediaConcurrency: config.MEDIA_CONCURRENCY,
    renderConcurrency: config.RENDER_CONCURRENCY,
    renderCaptureWorkers: config.RENDER_CAPTURE_WORKERS,
    modelGatewayMode: config.MODEL_GATEWAY_MODE,
  });
  const shutdown = new ShutdownCoordinator({
    logger,
    timeoutMs: config.WORKER_ROLE === 'render' ? 1_700_000 : 90_000,
  });
  let modelGateway: PlatformModelGateway | undefined;
  if (config.WORKER_ROLE === 'media') {
    const catalogCacheRedis =
      config.MODEL_GATEWAY_MODE === 'opendesign'
        ? createRedisClient(config.REDIS_URL, 'command')
        : undefined;
    try {
      modelGateway = createWorkerModelGateway(config, {
        catalogCache: catalogCacheRedis ? createRedisAuthCache(catalogCacheRedis) : undefined,
      });
    } catch (error) {
      await catalogCacheRedis?.quit().catch(() => {});
      throw error;
    }
    if (catalogCacheRedis) {
      shutdown.register('redis-model-catalog-cache', async () => {
        await catalogCacheRedis.quit();
      });
    }
  }
  return startWorkerRuntime({
    config,
    logger,
    modelGateway,
    shutdownCoordinator: shutdown,
    installSignals: true,
  });
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectEntry()) {
  runWorkerEntrypoint().catch((error) => {
    const logger = createLogger({ level: 'error', bindings: { service: 'worker-entrypoint' } });
    logger.error('Fatal worker startup failure', { error });
    process.exit(1);
  });
}
