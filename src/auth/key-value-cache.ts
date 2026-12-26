import { randomUUID } from 'node:crypto';

export interface Revision {
  generation: string;
  sequence: number;
  applied: number;
  previous?: string;
}

export interface IdentityCache {
  isIdentityCurrent(key: string, revision: Revision, cached: boolean): Promise<boolean>;
  beginIdentityLookup(key: string, deadlineMs: number, bypass: boolean): Promise<{ value: string | null; revision: Revision }>;
  set(key: string, value: string, ttlSec: number, deadlineMs: number, revision: Revision): Promise<void>;
  del(key: string, deadlineMs: number, revision: Revision): Promise<void>;
}

export interface AuthKeyValueCache {
  isIdentityCurrent?: IdentityCache['isIdentityCurrent'];
  beginIdentityLookup?: IdentityCache['beginIdentityLookup'];
  get(key: string): Promise<string | null>;
  /** Deadline-aware mutations must check the absolute Unix time at execution, including after reconnects. */
  set(key: string, value: string, ttlSec: number, deadlineMs?: number, revision?: Revision): Promise<void>;
  del(key: string, deadlineMs?: number, revision?: Revision): Promise<void>;
  /** Delete the whole set atomically only if every live key has the expected value. */
  consumeMatching?(keys: string[], expected: string): Promise<boolean>;
  /** Atomically read and delete a key (e.g. Redis GETDEL) for single-use tokens. */
  getdel?(key: string): Promise<string | null>;
}

export class InMemoryAuthCache implements AuthKeyValueCache {
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  private readonly revisions = new Map<string, { generation: string; issued: number; applied: number; expiresAt: number }>();

  async beginIdentityLookup(key: string, deadlineMs: number, bypass: boolean) {
    const state = this.revisions.get(key) ?? { generation: randomUUID(), issued: 0, applied: 0, expiresAt: deadlineMs };
    if (state.issued === 0) {
      this.revisions.set(key, state);
      const expire = () => {
        const remaining = state.expiresAt - Date.now();
        if (remaining > 0) setTimeout(expire, remaining).unref();
        else this.revisions.delete(key);
      };
      setTimeout(expire, deadlineMs - Date.now()).unref();
    }
    state.expiresAt = Math.max(state.expiresAt, deadlineMs);
    const revision = { generation: state.generation, sequence: ++state.issued, applied: state.applied };
    return { revision, value: bypass ? null : await this.get(key) };
  }

  async isIdentityCurrent(key: string, revision: Revision, cached: boolean) {
    const state = this.revisions.get(key);
    return state?.generation === revision.generation && state.applied === (cached ? revision.applied : revision.sequence);
  }

  private canApply(key: string, deadlineMs?: number, revision?: Revision) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return false;
    if (!revision) return true;
    const state = this.revisions.get(key);
    if (!state || state.generation !== revision.generation || revision.sequence <= state.applied) return false;
    state.applied = revision.sequence;
    return true;
  }

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSec: number, deadlineMs?: number, revision?: Revision): Promise<void> {
    if (!this.canApply(key, deadlineMs, revision)) return;
    this.store.set(key, { value, expiresAt: Date.now() + Math.max(1, ttlSec) * 1000 });
  }

  async del(key: string, deadlineMs?: number, revision?: Revision): Promise<void> {
    if (!this.canApply(key, deadlineMs, revision)) return;
    this.store.delete(key);
  }

  async consumeMatching(keys: string[], expected: string): Promise<boolean> {
    const now = Date.now();
    for (const key of keys) {
      const entry = this.store.get(key);
      if (!entry || entry.expiresAt <= now || entry.value !== expected) return false;
    }
    for (const key of keys) this.store.delete(key);
    return keys.length > 0;
  }

  async getdel(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    this.store.delete(key);
    if (Date.now() >= entry.expiresAt) {
      return null;
    }
    return entry.value;
  }
}

// Keep the ordering state separate from the value, through the longest outstanding deadline.
// A fresh generation also fences outstanding commands if Redis evicts and recreates the hash.
const BEGIN_IDENTITY_LOOKUP = `
local sequence = redis.call('HINCRBY', KEYS[2], 'issued', 1)
if sequence == 1 then redis.call('HSET', KEYS[2], 'generation', ARGV[1]) end
local deadline = tonumber(ARGV[2])
if deadline > tonumber(redis.call('HGET', KEYS[2], 'deadline') or 0) then
  redis.call('HSET', KEYS[2], 'deadline', deadline)
  redis.call('PEXPIREAT', KEYS[2], deadline)
end
local value = redis.call('GET', KEYS[1])
local previous = value and string.match(value, '^([^\\n]+)\\n') or ''
if ARGV[3] == 'bypass' then value = false
elseif previous ~= '' then value = string.sub(value, #previous + 2) end
return {redis.call('HGET', KEYS[2], 'generation'), sequence,
  tonumber(redis.call('HGET', KEYS[2], 'applied') or 0), previous, value}
`;

const CHECK_IDENTITY = `
if redis.call('HGET', KEYS[1], 'generation') ~= ARGV[1] then return 0 end
return (redis.call('HGET', KEYS[1], 'applied') or '0') == ARGV[2] and 1 or 0
`;

function revisionKey(key: string) {
  return `om:amr:revision:${key}`;
}

// A queued command can outlive its caller. Check the deadline atomically with the mutation.
const MUTATE_BEFORE_DEADLINE = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
if now >= tonumber(ARGV[1]) then return 0 end
if #KEYS == 1 then
  if not ARGV[2] then return redis.call('DEL', KEYS[1]) end
  return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
end

local generation = redis.call('HGET', KEYS[2], 'generation')
local applied = tonumber(redis.call('HGET', KEYS[2], 'applied') or 0)
if generation ~= ARGV[2] then
  -- A lost revision must never authorize a write. A denial may still retire the
  -- observed value or an earlier write from its own generation, never a newer one.
  if ARGV[5] or applied > 0 then return 0 end
  local value = redis.call('GET', KEYS[1])
  if not value then return 0 end
  local stamp = string.match(value, '^([^\\n]+)\\n') or ''
  local origin, sequence = string.match(stamp, '^([^:]+):(%d+)$')
  if stamp ~= ARGV[4] and not (origin == ARGV[2] and tonumber(sequence) < tonumber(ARGV[3])) then return 0 end
  return redis.call('DEL', KEYS[1], KEYS[2])
end
if applied >= tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[2], 'applied', ARGV[3])
if not ARGV[5] then return redis.call('DEL', KEYS[1]) end
local stamp = ARGV[2] .. ':' .. ARGV[3]
return redis.call('SET', KEYS[1], stamp .. '\\n' .. ARGV[5], 'EX', ARGV[6])
`;

export function createRedisAuthCache(redis: {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', duration: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  getdel?(key: string): Promise<string | null>;
  eval?(script: string, numkeys: number, ...args: string[]): Promise<unknown>;
}): AuthKeyValueCache {
  const evaluate = redis.eval?.bind(redis);
  async function mutateBeforeDeadline(key: string, deadlineMs: number, revision: Revision | undefined, ...args: string[]) {
    if (!redis.eval) throw new Error('Deadline-aware cache mutations require Redis scripting.');
    if (revision) {
      await redis.eval(MUTATE_BEFORE_DEADLINE, 2, key, revisionKey(key), String(deadlineMs),
        revision.generation, String(revision.sequence), revision.previous ?? '', ...args);
    } else {
      await redis.eval(MUTATE_BEFORE_DEADLINE, 1, key, String(deadlineMs), ...args);
    }
  }
  return {
    async isIdentityCurrent(key, revision, cached) {
      if (!evaluate) throw new Error('Identity caching requires Redis scripting.');
      return await evaluate(CHECK_IDENTITY, 1, revisionKey(key), revision.generation,
        String(cached ? revision.applied : revision.sequence)) === 1;
    },
    async beginIdentityLookup(key, deadlineMs, bypass) {
      if (!evaluate) throw new Error('Identity caching requires Redis scripting.');
      const result = await evaluate(BEGIN_IDENTITY_LOOKUP, 2, key, revisionKey(key), randomUUID(),
        String(deadlineMs), bypass ? 'bypass' : 'read');
      if (!Array.isArray(result) || typeof result[0] !== 'string' || !Number.isSafeInteger(result[1])) {
        throw new Error('Missing identity cache revision.');
      }
      const [generation, sequence, applied, previous, value] = result;
      return { revision: { generation, sequence, applied, previous }, value };
    },
    async get(key: string) {
      return redis.get(key);
    },
    async set(key: string, value: string, ttlSec: number, deadlineMs?: number, revision?: Revision) {
      const ttl = Math.max(1, Math.floor(ttlSec));
      if (deadlineMs === undefined) await redis.set(key, value, 'EX', ttl);
      else await mutateBeforeDeadline(key, deadlineMs, revision, value, String(ttl));
    },
    async del(key: string, deadlineMs?: number, revision?: Revision) {
      if (deadlineMs === undefined) await redis.del(key);
      else await mutateBeforeDeadline(key, deadlineMs, revision);
    },
    async consumeMatching(keys, expected) {
      if (!redis.eval || !keys.length) return false;
      const result = await redis.eval(`
        for _, key in ipairs(KEYS) do
          if redis.call('GET', key) ~= ARGV[1] then return 0 end
        end
        redis.call('DEL', unpack(KEYS))
        return 1
      `, keys.length, ...keys, expected);
      return result === 1;
    },
    // A split read and delete cannot enforce single use.
    getdel: redis.getdel?.bind(redis) ?? (evaluate && (async (key: string) => {
      const res = await evaluate(
        "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v",
        1,
        key,
      );
      return typeof res === 'string' ? res : null;
    })),
  };
}

// Redis errors can carry command arguments, including the entire serialized identity.
export function protectIdentityCache(cache: AuthKeyValueCache): IdentityCache | undefined {
  // Adapters without atomic revisions can still serve other auth data. Verify identities live.
  const begin = cache.beginIdentityLookup?.bind(cache);
  const current = cache.isIdentityCurrent?.bind(cache);
  if (!begin || !current) return undefined;

  async function run<T>(command: () => Promise<T>): Promise<T> {
    try {
      return await command();
    } catch {
      throw new Error('Identity cache unavailable.');
    }
  }
  return {
    isIdentityCurrent: (...args) => run(() => current(...args)),
    beginIdentityLookup: (...args) => run(() => begin(...args)),
    set: (...args) => run(() => cache.set(...args)),
    del: (...args) => run(() => cache.del(...args)),
  };
}
