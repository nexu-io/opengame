import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getConfig } from '../infra/config.ts';
import { createLogger } from '../infra/logger.ts';
import { createCloudNodeLens, lensLogContextProvider } from '../infra/node-lens.ts';
import { createPlatformModelGateway } from '../services/model-gateway.ts';
import { startWorkerRuntime, type WorkerRuntimeHandle } from '../workers/worker.ts';
import { VERSION } from '../../shared/version.ts';

export async function runWorkerEntrypoint(): Promise<WorkerRuntimeHandle> {
  const config = getConfig();
  const role = config.WORKER_ROLE === 'render' ? 'worker-render' : 'worker-media';
  let logger: ReturnType<typeof createLogger> | undefined;
  const lens = createCloudNodeLens({
    role,
    config,
    version: VERSION,
    getLogger: () => logger,
  });
  logger = createLogger({
    level: config.LOG_LEVEL,
    bindings: { service: role, role: config.WORKER_ROLE },
    contextProvider: lensLogContextProvider(lens),
  });
  logger.info('Booting OpenMotion cloud worker entrypoint', {
    role: config.WORKER_ROLE,
    nodeEnv: config.NODE_ENV,
    mediaConcurrency: config.MEDIA_CONCURRENCY,
    renderConcurrency: config.RENDER_CONCURRENCY,
    renderCaptureWorkers: config.RENDER_CAPTURE_WORKERS,
    modelGatewayMode: config.MODEL_GATEWAY_MODE,
    otlpTracesEnabled: role === 'worker-media' && Boolean(config.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT),
  });
  const modelGateway =
    config.WORKER_ROLE === 'media'
      ? createPlatformModelGateway(config, {
          opendesign: {
            wrapFetcher: (base, targets) =>
              lens.createFetch({
                fetchImpl: base as typeof fetch,
                targets,
                spanNamePrefix: 'opendesign-gateway',
              }),
          },
        })
      : undefined;
  return startWorkerRuntime({
    config,
    logger,
    lens,
    modelGateway,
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
