import type { Redis } from 'ioredis';
import { createLogger } from './logger.ts';

// One INFO every 2–2.5 seconds per bus. Spread probes across processes.
const ROLE_INTERVAL_MS = 2_000;
const ROLE_JITTER_MS = 500;
const ROLE_TIMEOUT_MS = 1_000;
const MAX_RECONNECTS = 4;
const COOLDOWN_MS = 60_000;
// Require a full minute of consecutive healthy samples before forgiving a burst.
const STABLE_SAMPLES = COOLDOWN_MS / ROLE_INTERVAL_MS;

// ioredis 5.11.1 retains this deque on close, then resends it on ready.
// Remove only our own outstanding INFO from the closed socket. Other callers
// retain their existing replay policy, even when they issued another INFO.
function probeRole(pub: Redis): Promise<string> {
  const queue = pub.commandQueue;
  const previous = queue?.peekBack();
  const response = pub.info('replication');
  const entry = queue?.peekBack();
  if (!entry || entry === previous || entry.command.name !== 'info') return response;
  const forget = () => {
    const index = queue.toArray().indexOf(entry);
    if (index < 0) return;
    queue.removeOne(index);
    entry.command.reject(new Error('Publisher role probe disconnected'));
  };
  pub.once('close', forget);
  return response.finally(() => pub.off('close', forget));
}

function isolatedSubscriber(pub: Redis, sub: Redis, info: string): boolean {
  // A healthy replica relays the primary's publications. Preserve that subscription.
  // Only repair a different TCP endpoint when this primary explicitly has no replicas.
  const a = pub.stream, b = sub.stream;
  return sub.status === 'ready' && /^connected_slaves:0\r?$/m.test(info) &&
    Boolean(a?.remoteAddress && b?.remoteAddress) &&
    (a.remoteAddress !== b.remoteAddress || a.remotePort !== b.remotePort);
}

export function monitorPublisher(pub: Redis, sub?: Redis): () => void {
  let closed = false;
  let attempts = 0;
  let warned = false;
  let timer: NodeJS.Timeout;
  let pending = false;
  let stableSamples = 0;
  let stableSocket: Redis['stream'] | undefined;
  let stopProbe: (() => void) | undefined;

  function schedule(delay = ROLE_INTERVAL_MS) {
    if (!closed) timer = setTimeout(check, delay + Math.random() * ROLE_JITTER_MS).unref();
  }

  function reconnect(client: Redis) {
    client.disconnect(true);
    stableSamples = 0;
    attempts = Math.min(attempts + 1, MAX_RECONNECTS);
    if (attempts === MAX_RECONNECTS) return schedule(COOLDOWN_MS);
    schedule(ROLE_INTERVAL_MS * 2 ** attempts);
  }

  async function check() {
    if (closed) return;
    const socket = pub.stream;
    // A timed-out command remains in ioredis until answered or disconnected.
    // Let transport errors drive reconnects. Never stack INFO on that socket.
    if (pending || pub.status !== 'ready' || socket?.destroyed) {
      stableSamples = 0;
      return schedule();
    }
    pending = true;
    const deadline = Promise.withResolvers<void>();
    stopProbe = deadline.resolve;
    const timeout = setTimeout(deadline.resolve, ROLE_TIMEOUT_MS).unref();
    // fail-open: log below once per failure streak. Missing role evidence is not a demotion.
    const response = probeRole(pub).catch(() => '').finally(() => {
      pending = false;
    });
    const info = await Promise.race([response, deadline.promise]);
    clearTimeout(timeout);
    stopProbe = undefined;
    if (closed) return;
    if (!info || socket !== pub.stream || pub.status !== 'ready') {
      stableSamples = 0;
      if (!info && !warned) {
        warned = true;
        createLogger().warn('Redis publisher role probe timed out or failed');
      }
      return schedule();
    }
    warned = false;
    if (/^role:slave\r?$/m.test(info)) return reconnect(pub);
    if (/^role:master\r?$/m.test(info)) {
      if (sub && isolatedSubscriber(pub, sub, info)) return reconnect(sub);
      if (socket !== stableSocket) stableSamples = 0;
      stableSocket = socket;
      if (attempts && ++stableSamples >= STABLE_SAMPLES) attempts = 0;
    } else {
      stableSamples = 0;
    }
    schedule();
  }

  schedule();
  return () => {
    closed = true;
    clearTimeout(timer);
    stopProbe?.();
  };
}

export async function closeBusConnection(client: Redis): Promise<void> {
  const deadline = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    client.disconnect();
    deadline.resolve();
  }, ROLE_TIMEOUT_MS);
  try {
    await Promise.race([client.quit(), deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}
