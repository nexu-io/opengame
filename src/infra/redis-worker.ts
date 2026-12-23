import { setTimeout as delay } from 'node:timers/promises';
import { ConnectionClosedError, Job, UnrecoverableError, Worker, type MinimalQueue } from 'bullmq';
import { Redis } from 'ioredis';
import { isDemotionReply } from './redis-client.ts';

// BullMQ retries connection errors during settlement separately from processor attempts.
// Its default runRetryDelay is 15 seconds. Keep this path inside the 120 second lock.
const MAX_DEMOTION_RETRIES = 3;

async function isPrimary(client: Redis, queue: MinimalQueue): Promise<boolean> {
  if (client.status !== 'ready') return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    const info = await Promise.race([
      client.info('replication'),
      new Promise<string>(resolve => { timer = setTimeout(() => resolve(''), 2000); }),
    ]);
    return /^role:master\r?$/m.test(info);
  } catch {
    queue.emit('error', new Error('Could not confirm Redis primary during job settlement'));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

class RetryDemotion extends ConnectionClosedError {}

class SettlementJob<Data, Result, Name extends string> extends Job<Data, Result, Name> {
  #demotions = 0;
  #previousSocket?: Redis['stream'];

  #retry(client: Redis): never {
    if (this.queue.closing || ++this.#demotions > MAX_DEMOTION_RETRIES) {
      const error = new UnrecoverableError('Redis primary unavailable during job settlement. Reconcile job state.');
      this.queue.emit('error', error);
      throw error;
    }
    this.#previousSocket = client.stream;
    throw new RetryDemotion('Redis primary demoted during job settlement');
  }

  async #settle<T>(submit: () => Promise<T>): Promise<T> {
    const client = this.queue.opts.connection;
    if (!(client instanceof Redis)) return submit();
    if (this.#demotions && (client.stream === this.#previousSocket || !await isPrimary(client, this.queue))) {
      // DNS may still resolve to a replica after reconnecting.
      if (client.status === 'ready') client.disconnect(true);
      this.#retry(client);
    }
    try {
      return await submit();
    } catch (error) {
      if (!isDemotionReply(error)) throw error;
      this.#retry(client);
    }
  }

  // A lost settlement reply also loses a job claimed by the same Lua call.
  // Let the worker fetch the next job separately so it cannot be stranded active.
  override moveToCompleted(...args: Parameters<Job['moveToCompleted']>) {
    return this.#settle(() => super.moveToCompleted(args[0], args[1], false));
  }

  // Deferral happens inside the processor, outside BullMQ's settlement retry loop.
  // Preserve the original deadline and lock token. Never repeat the processor.
  override async moveToDelayed(...args: Parameters<Job['moveToDelayed']>) {
    for (;;) {
      try {
        return await this.#settle(() => super.moveToDelayed(...args));
      } catch (error) {
        if (!(error instanceof RetryDemotion)) throw error;
        await delay(1000 * 2 ** (this.#demotions - 1));
      }
    }
  }

  override moveToFailed(...args: Parameters<Job['moveToFailed']>) {
    return this.#settle(() => super.moveToFailed(args[0], args[1], false));
  }
}

// BullMQ's Job extension point scopes this behavior to worker state transitions.
// Producers and processor exceptions never enter the connection retry classifier.
export class RedisWorker extends Worker {
  protected override get Job(): typeof Job {
    return SettlementJob;
  }
}
