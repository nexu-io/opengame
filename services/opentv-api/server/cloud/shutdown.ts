import type { ServerType } from '@hono/node-server';

export interface CloudShutdownOptions {
  /** Maximum time to wait for in-flight HTTP/SSE responses to finish before forcing sockets closed. */
  readonly drainTimeoutMs?: number;
}

interface CloseableServer {
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
}

export function createCloudShutdown(
  server: ServerType,
  controller: AbortController,
  cleanup: () => Promise<void> | void,
  options: CloudShutdownOptions = {},
) {
  const drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
  const closeable = server as ServerType & CloseableServer;
  let sweep: NodeJS.Immediate | undefined;
  let inFlight: Promise<void> | undefined;

  const scheduleIdleClose = () => {
    if (sweep) return;
    sweep = setImmediate(() => {
      sweep = undefined;
      closeable.closeIdleConnections?.();
    });
  };

  server.prependListener('request', (_req, res) => {
    if (controller.signal.aborted && !res.headersSent) {
      res.setHeader('Connection', 'close');
    }
    const onDone = () => {
      if (controller.signal.aborted) scheduleIdleClose();
    };
    res.once('finish', onDone);
    res.once('close', onDone);
  });

  function shutdown(): Promise<void> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      controller.abort();
      const stopped = server.listening
        ? new Promise<void>((resolve, reject) => {
            server.close(err => (err ? reject(err) : resolve()));
          })
        : Promise.resolve();
      closeable.closeIdleConnections?.();
      const forceTimer = setTimeout(() => {
        closeable.closeAllConnections?.();
      }, drainTimeoutMs);
      forceTimer.unref();
      try {
        await stopped;
      } finally {
        clearTimeout(forceTimer);
        if (sweep) {
          clearImmediate(sweep);
          sweep = undefined;
        }
      }
      await cleanup();
    })();
    return inFlight;
  }

  return {
    signal: controller.signal,
    shutdown,
  };
}
