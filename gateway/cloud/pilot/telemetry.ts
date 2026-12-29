import { AsyncLocalStorage } from 'node:async_hooks';
import type { NodeLensClient } from '@powerformer/lens/node';
import type { Logger } from '../../../src/infra/logger.ts';

// A shared SDK client can serve many concurrent requests. Resolve the active API
// dependencies per transport attempt, including retries and SSE reconnects.
const runtime = new AsyncLocalStorage<{ lens: NodeLensClient; logger: Logger }>();

export function withPilotTelemetry<T>(lens: NodeLensClient, logger: Logger, run: () => T): T {
  return runtime.run({ lens, logger }, run);
}

export function pilotLogger() {
  return runtime.getStore()?.logger;
}

function tracedFetch(name: string): typeof fetch {
  return async (input, init) => {
    const lens = runtime.getStore()?.lens;
    if (!lens) return globalThis.fetch(input, init);

    // Lens createFetch records raw paths (grant/session IDs) and exceptions.
    // Keep the original failure outside the span callback and preserve aborts.
    const result = await lens.startSpan(name, async span => {
      try {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        const carrier = lens.exportContext();
        if (carrier.traceparent) headers.set('traceparent', carrier.traceparent);
        if (carrier.request_id) headers.set('x-request-id', carrier.request_id);
        const response = await globalThis.fetch(input, { ...init, headers });
        span.setAttribute('http.response.status_code', response.status);
        if (response.status >= 400) span.setStatus(2);
        return { response };
      } catch (error) {
        span.setStatus(2);
        return { error };
      }
    }, { kind: 'client' });
    if ('error' in result) throw result.error;
    return result.response;
  };
}

export const pilotFetch = tracedFetch('amr-pilot');
export const pilotAuthFetch = tracedFetch('amr-pilot-auth');
