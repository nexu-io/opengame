import { createServer } from 'node:http';
import { createNodeLens, createPromClientAdapter, type PromClientLike } from '@powerformer/lens/node';
import * as prometheus from 'prom-client';

export function metrics(env: NodeJS.ProcessEnv) {
  const register = new prometheus.Registry();
  const lens = createNodeLens({
    app: 'opentv',
    environment: env.LENS_ENVIRONMENT || 'local',
    prometheus: createPromClientAdapter(prometheus as unknown as PromClientLike, { register, prefix: 'opentv' }),
  });
  prometheus.collectDefaultMetrics({ register, prefix: 'opentv_' });
  const server = createServer(async (req, res) => {
    if (req.url !== '/metrics' || req.method !== 'GET') return res.writeHead(404).end();
    res.setHeader('Content-Type', register.contentType);
    res.end(await register.metrics());
  });
  if (env.METRICS_PORT) server.listen(Number(env.METRICS_PORT), env.METRICS_HOST);
  return {
    error() { lens.recordMetric('service_errors_total', 1, { unit: 'count' }); },
    async close() {
      server.close();
      await lens.shutdown();
    },
  };
}
