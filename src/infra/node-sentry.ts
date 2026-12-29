import { randomUUID } from 'node:crypto';
import type { NodeLensConfig } from '@powerformer/lens/node';
import { parseSentryDsn } from '../../packages/observability/config.ts';

// Send a minimal Sentry envelope without automatic integrations, request
// capture, breadcrumbs, stack traces, or additional HTTP instrumentation.
export function createNodeErrorReporter(
  dsn: string | undefined, service: string, environment: string, release: string,
): NodeLensConfig['edgeErrorReporter'] {
  const parsed = parseSentryDsn(dsn);
  if (!parsed) return;
  const url = new URL(parsed);
  if (url.password || !/^[a-zA-Z0-9_-]+$/.test(url.username)) return;
  const parts = url.pathname.split('/').filter(Boolean);
  const project = parts.pop();
  const endpoint = [url.origin, ...parts, 'api', project, 'envelope', ''].join('/');
  let pending = 0;
  let nextWindow = 0;
  let count = 0;
  return (_, __, { traceId, spanId }) => {
    const now = Date.now();
    if (now >= nextWindow) {
      nextWindow = now + 60_000;
      count = 0;
    }
    if (pending >= 4 || count >= 50) return;
    count++;
    const event_id = randomUUID().replaceAll('-', '');
    const trace = traceId && spanId && /^[a-f0-9]{32}$/.test(traceId) && /^[a-f0-9]{16}$/.test(spanId)
      ? { trace_id: traceId, span_id: spanId } : undefined;
    const event = {
      event_id, environment, release, timestamp: Date.now() / 1000,
      platform: 'node', level: 'error', message: 'Cloud service error',
      tags: { service }, contexts: { trace },
    };
    pending++;
    void fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${url.username}`,
      },
      body: [JSON.stringify({ event_id }), '{"type":"event"}', JSON.stringify(event), ''].join('\n'),
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    }).then(response => response.body?.cancel()).catch(() => {}).finally(() => { pending--; });
  };
}
