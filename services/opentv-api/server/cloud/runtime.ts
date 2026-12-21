// Only executable entry points read the runtime. Library code takes explicit configuration.
export function runtime({ env }: Pick<NodeJS.Process, 'env'>) {
  if (!env.DATABASE_URL || new URL(env.DATABASE_URL).pathname !== '/opentv') {
    throw new Error('DATABASE_URL must select opentv');
  }
  return { env, connectionString: env.DATABASE_URL };
}

export function redis(env: NodeJS.ProcessEnv) {
  if (!env.REDIS_URL) throw new Error('REDIS_URL required');
  return { url: env.REDIS_URL, password: env.REDIS_PASSWORD, maxRetriesPerRequest: null };
}
