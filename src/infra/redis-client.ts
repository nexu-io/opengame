import { Redis, type RedisOptions } from 'ioredis';
import { CONNECTION_CLOSED_ERROR_MSG, parseURL } from 'ioredis/built/utils/index.js';

export type RedisClientPurpose = 'command' | 'producer' | 'pubsub' | 'bullmq';

// Only replies seen by ioredis qualify. A processor can throw an identically worded error.
const demotions = new WeakSet<Error>();

export function isDemotionReply(error: unknown): boolean {
  return error instanceof Error && demotions.has(error);
}

export function buildRedisOptions(purpose: RedisClientPurpose): RedisOptions {
  return {
    // BullMQ requires unlimited retries for blocking connections.
    maxRetriesPerRequest: purpose === 'command' || purpose === 'producer' ? 3 : null,
    enableReadyCheck: purpose !== 'bullmq' && purpose !== 'producer',
    // Re-resolve the endpoint, but return the error to the caller. Returning 2 would replay the write.
    // ioredis exposes the RESP error code as the first space-delimited token.
    reconnectOnError: error => {
      if (error.message.split(' ', 1)[0] !== 'READONLY') return false;
      demotions.add(error);
      return true;
    },
    autoResendUnfulfilledCommands: false,
  };
}

export class RedisReplyLost extends Error {
  constructor() { super(CONNECTION_CLOSED_ERROR_MSG); }
}

const repeatableReads = new Set(['get', 'mget', 'hget', 'hmget', 'exists', 'ping']);

class RedisClient extends Redis {
  private readonly repeated = new WeakSet<object>();
  private readonly purpose: RedisClientPurpose;
  constructor(options: RedisOptions, purpose: RedisClientPurpose) {
    super(options);
    this.purpose = purpose;
    this.on('close', () => {
      // ioredis 5.11 drops the old command queue without settling its promises when
      // auto-resend is off. Reject only sent commands. The offline queue and automatic
      // resubscription belong to ioredis, and BullMQ handles its own blocking reads.
      while (this.commandQueue.length) {
        const { command, stream, select } = this.commandQueue.shift()!;
        // Never separate a read from a pipeline, transaction or a different logical DB.
        if (purpose === 'command' && this.status === 'reconnecting' && this.options.enableOfflineQueue &&
            !stream && command instanceof Redis.Command && !command.inTransaction && command.pipelineIndex === undefined && select === this.options.db &&
            repeatableReads.has(command.name) && !this.repeated.has(command)) {
          this.repeated.add(command);
          this.sendCommand(command);
        } else {
          command.reject(new RedisReplyLost());
        }
      }
    });
  }

  // BullMQ creates separate blocking connections for workers and queue events.
  override duplicate(overrides?: RedisOptions): Redis {
    return new RedisClient({ ...this.options, ...overrides }, this.purpose);
  }
}

type RequestOptions = Pick<RedisOptions,
  'lazyConnect' | 'enableOfflineQueue' | 'maxRetriesPerRequest' | 'connectTimeout' | 'commandTimeout'
>;

export function createRedisClient(
  url: string,
  purpose: RedisClientPurpose = 'command',
  options?: RequestOptions,
): Redis {
  // ioredis normally gives URL query parameters precedence over constructor options.
  return new RedisClient({
    ...parseURL(url),
    ...buildRedisOptions(purpose),
    ...options,
    ...(/^rediss:\/\//i.test(url) && { tls: { rejectUnauthorized: true } }),
  }, purpose);
}
