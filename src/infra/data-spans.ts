import { AsyncLocalStorage } from 'node:async_hooks';
import type { NodeLensClient } from '@powerformer/lens/node';

const current = new AsyncLocalStorage<NodeLensClient>();

export function withDataSpans<T>(lens: NodeLensClient, fn: () => T): T {
  return current.run(lens, fn);
}

// Keep raw driver errors and results outside Lens. Lens records thrown/rejected
// values as exception events, even when a span status is set explicitly.
export function startDataSpan(system: 'postgresql' | 'redis', operation: string) {
  const lens = current.getStore();
  if (!lens?.getContext().traceId) return;
  const { promise, resolve } = Promise.withResolvers<boolean>();
  void lens.startSpan(`${system}.${operation}`, async span => {
    span.setStatus(await promise ? 1 : 2);
  }, {
    kind: 'client',
    attributes: { 'db.system.name': system, 'db.operation.name': operation },
  }).catch(() => {});
  return resolve;
}
