import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import { Counter, type Registry } from 'prom-client';
import type { PilotGenerationEvent } from '../../gateway/cloud/pilot/generation-observations.ts';
import type { V2GenerationFinishedProps } from '../../tracking/v2/contract.ts';
import type { CloudTrackingHandle, CloudTrackingOptions } from '../cloud-tracking.ts';
import { runtimeEnv } from '../../shared/runtime-env.ts';

export interface GenerationMeta {
  readonly generationGap?: 'missing_id' | 'invalid_attempt';
  readonly generationObservations?: PilotGenerationEvent['generationObservations'];
  readonly monitorOnly?: boolean;
}

// Lost reconciliation looks back 24h. Pilot retains up to 200 jobs by count, so
// a replay after 31 idle days can count again. This is monitoring, not billing.
const ATTEMPT_TTL_SECONDS = 31 * 86400;
const CLAIM_ATTEMPT = `
local previous = redis.call('GET', KEYS[1])
if previous == 'done' or previous == ARGV[1] then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  return 0
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1
`;

const MAX_ACTIVE = 16;
const MAX_WAITING = 1024;

type AnalyticsFactory = (
  appVersion: string, env: NodeJS.ProcessEnv, options: CloudTrackingOptions,
) => CloudTrackingHandle;

export function createGenerationMetrics(metricsRegistry: Registry, prefix: string) {
  const generationAttempts = new Counter({
    name: prefix + 'generation_attempts_total',
    help: 'Unique terminal generation attempts across Pilot and standalone media within the replay window.',
    labelNames: ['outcome', 'failure_class'] as const,
    registers: [metricsRegistry],
  });

  const generationAttemptsLost = new Counter({
    name: prefix + 'generation_attempts_lost_total',
    help: 'Attempts first observed lost before a terminal outcome. Not a gauge of pending jobs.',
    registers: [metricsRegistry],
  });

  const generationAttemptGaps = new Counter({
    name: prefix + 'generation_attempt_gaps_total',
    help: 'Generation observations skipped due to missing identity or unavailable monitoring.',
    labelNames: ['reason'] as const,
    registers: [metricsRegistry],
  });

  function withGenerationMonitor(createAnalytics: AnalyticsFactory) {
    return function createCloudTracking(
      appVersion: string, env: NodeJS.ProcessEnv = runtimeEnv.source, options: CloudTrackingOptions = {},
    ): CloudTrackingHandle {
      const tracking = createAnalytics(appVersion, env, options);
      const monitor = generationMonitor(env.REDIS_URL, { generationAttempts, generationAttemptsLost, generationAttemptGaps });
      return {
        ...tracking,
        trackGenerationFinished(actor, props, meta) {
          if (meta?.generationObservations) {
            for (const row of meta.generationObservations) {
              monitor.record({
                ...props, generation_id: row.generationId, attempt_no: row.attemptNo,
                outcome: row.outcome, failure_code: row.failureCode, failure_category: row.failureCategory,
              }, { generationGap: row.generationGap });
            }
          } else {
            monitor.record(props, meta);
          }
          if (meta?.monitorOnly) return false;
          return tracking.trackGenerationFinished(actor, props, meta);
        },
        async shutdown(opts) {
          await Promise.all([tracking.shutdown(opts), monitor.close(opts?.timeoutMs)]);
        },
      };
    };
  }

  return { generationAttempts, generationAttemptsLost, generationAttemptGaps, withGenerationMonitor };
}

interface Observation {
  digest: string;
  outcome: V2GenerationFinishedProps['outcome'];
  code: V2GenerationFinishedProps['failure_code'];
  category: V2GenerationFinishedProps['failure_category'];
}

// Separate Redis connection, no retries or replay on disconnect. Keep only
// digests and bounded labels in the queue, never the full event or actor.
function generationMonitor(url: string | undefined, counters: Omit<ReturnType<typeof createGenerationMetrics>, 'withGenerationMonitor'>) {
  const { generationAttempts, generationAttemptsLost, generationAttemptGaps } = counters;
  let client: Redis | undefined;
  let closed = false;
  let expired = false;
  let active = 0;
  const waiting: Observation[] = [];
  const drained = Promise.withResolvers<void>();
  let closing: Promise<void> | undefined;

  function gap(reason: 'missing_id' | 'invalid_attempt' | 'storage' | 'invalid_outcome' | 'counter' | 'overflow', count = 1) {
    try {
      generationAttemptGaps.inc({ reason }, count);
    } catch {
      console.warn('Generation gap counter unavailable');
    }
  }

  async function observe({ digest, outcome, code, category }: Observation) {
    if (!client || client.status === 'end') {
      client = new Redis(url!, {
        connectTimeout: 500, commandTimeout: 1000, socketTimeout: 2000,
        retryStrategy: () => null, maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false,
      });
      // Command rejections below account for gaps without logging connection details.
      client.on('error', () => {});
    }
    const claimed = await client.eval(CLAIM_ATTEMPT, 1, `om:metrics:generation:v1:${digest}`,
      outcome === 'lost' ? 'lost' : 'done', ATTEMPT_TTL_SECONDS);
    if (expired || claimed !== 1) return;
    try {
      if (outcome === 'lost') return generationAttemptsLost.inc();
      const commercial = code === 'entitlement_required' || code === 'insufficient_balance' ||
        (code === 'rate_limited' && category === 'user');
      const failureClass = outcome !== 'failure' ? 'none' : commercial ? 'commercial' : 'technical';
      generationAttempts.inc({ outcome, failure_class: failureClass });
    } catch {
      gap('counter');
    }
  }

  function pump() {
    while (!expired && active < MAX_ACTIVE && waiting.length) {
      active++;
      void observe(waiting.shift()!).catch(() => {
        if (!expired) gap('storage');
      }).finally(() => {
        active--;
        pump();
      });
    }
    if (closed && !active) drained.resolve();
  }

  function record(props: V2GenerationFinishedProps, meta?: GenerationMeta) {
    const { generation_id: id, attempt_no: attempt, outcome } = props;
    if (meta?.generationGap === 'missing_id' || typeof id !== 'string' || !id.trim()) return gap('missing_id');
    if (meta?.generationGap === 'invalid_attempt' || !Number.isSafeInteger(attempt) || attempt < 1) {
      return gap('invalid_attempt');
    }
    if (outcome !== 'lost' && outcome !== 'success' && outcome !== 'failure' && outcome !== 'cancelled') {
      return gap('invalid_outcome');
    }
    if (!url || closed) return gap('storage');
    if (waiting.length >= MAX_WAITING) return gap('overflow');
    const digest = createHash('sha256').update(JSON.stringify([id, attempt])).digest('hex');
    waiting.push({ digest, outcome, code: props.failure_code, category: props.failure_category });
    pump();
  }

  async function drain(timeoutMs: number) {
    closed = true;
    if (!active) return client?.disconnect();
    const timer = setTimeout(() => {
      expired = true;
      gap('storage', waiting.length + active);
      waiting.length = 0;
      drained.resolve();
    }, timeoutMs);
    await drained.promise;
    clearTimeout(timer);
    client?.disconnect();
  }

  return { record, close: (timeoutMs = 1000) => closing ??= drain(timeoutMs) };
}
