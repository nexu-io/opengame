import { and, eq, isNull } from 'drizzle-orm';
import { asUpdate } from '../db/helpers.ts';
import { jobs } from '../db/schema/jobs.ts';
import { normalizeClientApp, sanitizeV2EntityId } from '../../tracking/v2/contract.ts';
import { finishGameTrailerRecording, readGameTrailerRun } from '../services/game-trailer-store.ts';
import { recording, pgTrailerJournal } from '../services/trailer-journal.ts';
import { gameTrailerRecordJobId, validateRenderExportPayload } from '../infra/queues.ts';
import { jobChannel, projectChannel, gameTrailerRecordChannel } from '../infra/redis.ts';
import { gameTrailerStagingPrefix } from '../infra/storage.ts';
import type { CatalogFilmstripBakeStatePort } from '../services/catalog-filmstrip-autobake.ts';
import { isYieldedCatalogBakeResult } from './worker-catalog-bake.ts';
import type { RenderWorkerDeps } from './worker.ts';
import os from 'node:os';
import { UnrecoverableError, type Job } from 'bullmq';
import { QUEUE_NAMES } from '../contracts/jobs.ts';
import { runWithBullMqJobDuration } from '../observability/metrics.ts';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Logger } from '../infra/logger.ts';

const run = promisify(execFile);
const GiB = 1024 ** 3;
// Linux Chromium appends its own directory and SingletonSocket to TMPDIR.
export const scratchPrefix = 'om-wr-';

// Shared volumes may still contain live attempts from either generation of workers.
export function isRenderScratchDir(name: string): boolean {
  return name.startsWith('om-worker-render-') ||
    (name.startsWith(scratchPrefix) && /^[a-zA-Z0-9]{6}$/.test(name.slice(scratchPrefix.length))) ||
    /^om-(?:render|thumb|filmstrip)-[a-zA-Z0-9]{6}$/.test(name);
}

export function createRenderRoot(base: string, kind: 'render' | 'thumb' | 'filmstrip') {
  return mkdtemp(path.join(base, `om-${kind}-`));
}

export async function removeScratch(dir: string, logger?: Logger): Promise<boolean> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    return true;
  } catch (error) {
    logger?.warn('Render scratch cleanup failed', { dir, error });
    return false;
  }
}

export async function withRenderScratch<T>(base: string, logger: Logger, runJob: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(base, scratchPrefix));
  try {
    return await runJob(dir);
  } finally {
    await removeScratch(dir, logger);
  }
}

// Disk-backed emptyDir limits are enforced by kubelet, often invisible to statfs.
// Measure allocated blocks without following symlinks or crossing other mounts.
export async function allocatedBytes(base: string): Promise<number> {
  const { stdout } = await run('du', ['-skx', '--', base], { timeout: 5000 });
  const kib = Number(stdout.trim().split(/\s+/)[0]);
  if (!Number.isSafeInteger(kib) || kib < 0) throw new Error('Invalid scratch usage');
  return kib * 1024;
}

export async function checkRenderSpace(base: string, logger: Logger, limit?: number) {
  const fs = await statfs(base);
  const free = fs.bavail * fs.bsize;
  const used = limit === undefined ? undefined : await allocatedBytes(base).catch(error => {
    // A parallel job can remove a file while du walks the volume.
    logger.warn('Render volume usage unavailable', { error });
    return undefined;
  });
  const available = limit === undefined || used === undefined ? free : Math.min(free, limit - used);
  return { free, used, available, low: available < GiB };
}

export const RENDER_DELAYED = Symbol('render-delayed');

const CATALOG_BAKE_YIELD_DELAY_MS = 2_000;

export async function delayYieldedCatalogBake(
  job: Pick<Job, 'data' | 'updateData' | 'moveToDelayed'>, token: string, result: unknown,
) {
  if (!isYieldedCatalogBakeResult(result)) return result;
  // Only a persisted preview breaks the low-space streak. A pre-launch yield makes no progress.
  const { bakedCount } = result as { bakedCount: number };
  if (bakedCount > 0 && job.data.scratchDeferredAt !== undefined) {
    const { scratchDeferredAt: _first, ...remaining } = job.data;
    await job.updateData(remaining);
  }
  await job.moveToDelayed(Date.now() + CATALOG_BAKE_YIELD_DELAY_MS, token);
  return RENDER_DELAYED;
}

const maxScratchWaitMs = 30 * 60_000;

export async function runWithRenderScratch<T>(
  job: Pick<Job, 'name' | 'id' | 'moveToDelayed' | 'data' | 'updateData'>, token: string | undefined, activeJobs: number,
  logger: Logger, runJob: (dir: string) => Promise<T>, inPod: boolean,
  { measure = checkRenderSpace, onLowSpace, now = Date.now }: {
    measure?: typeof checkRenderSpace;
    onLowSpace?: (expired: boolean, waitedMs: number) => Promise<boolean>;
    now?: () => number;
  } = {},
): Promise<T | typeof RENDER_DELAYED | { skipped: true }> {
  const base = os.tmpdir();
  // Match the current render emptyDir budget without imposing it on local workers.
  const space = await measure(base, logger, inPod ? 10 * GiB : undefined);
  const context = { jobName: job.name, bullJobId: job.id, activeJobs, ...space };
  // Scoped recordings have a strict delivery schema and a broker-owned expiry.
  const scoped = job.name === 'game_trailer_scoped';
  const first = scoped ? undefined : job.data.scratchDeferredAt;
  const current = now();
  const started = Number.isSafeInteger(first) ? first : current;
  if (space.low && token) {
    const waitedMs = Math.max(0, current - started);
    const expired = !scoped && waitedMs >= maxScratchWaitMs;
    if (onLowSpace && !await onLowSpace(expired, waitedMs)) return { skipped: true };
    if (expired) {
      logger.error('Render scratch space wait timed out', { ...context, waitedMs });
      throw new UnrecoverableError('Export render failed');
    }
    if (!scoped && !Number.isSafeInteger(first)) {
      await job.updateData({ ...job.data, scratchDeferredAt: started });
    }
    logger.warn('Deferring render due to low scratch space', { ...context, waitedMs });
    await job.moveToDelayed(current + Math.min(30_000, maxScratchWaitMs - waitedMs), token);
    return RENDER_DELAYED;
  }
  logger.info(Number.isSafeInteger(first) ? 'Starting render after scratch space recovered' : 'Starting render with scratch space', context);
  return withRenderScratch(base, logger, runJob);
}

// The render deployment mounts a single-container, pod-local emptyDir named tmp.
// A Kubernetes service address alone says nothing about the filesystem backing TMPDIR.
export async function dedicatedRenderTmp(
  role: string, base: string, logger: Logger, mountInfo = () => readFile('/proc/self/mountinfo', 'utf8'),
): Promise<boolean> {
  if (role !== 'render' || base !== '/tmp') return false;
  const info = await mountInfo().catch(error => {
    logger.warn('Cannot verify render scratch mount, retaining recent directories', { error });
    return '';
  });
  const mounts = info.split('\n').map(line => line.split(' '))
    .filter(fields => fields[4] === base);
  return mounts.length === 1 && /\/pods\/[\da-f-]+\/volumes\/kubernetes\.io~empty-dir\/tmp$/.test(mounts[0][3]);
}

// Both deferrals leave tracing normally, then the worker signals DelayedError to BullMQ.
export function measureRenderDelivery<T>(execute: () => Promise<T>) {
  return runWithBullMqJobDuration(QUEUE_NAMES.renderExport, execute, { isYieldResult: result => result === RENDER_DELAYED });
}

// Return false for an obsolete delivery. Only the owner of a terminal transition may notify.
export async function handleLowRenderSpace(
  deps: RenderWorkerDeps, bakeState: Pick<CatalogFilmstripBakeStatePort, 'markFailed'>,
  job: Pick<Job, 'id' | 'name' | 'data'>, expired: boolean, waitedMs: number,
): Promise<boolean> {
  const { db, eventBus, storage } = deps;
  if (job.name === 'game_trailer_scoped') {
    const delivery = validateRenderExportPayload(job.name, job.data);
    if (job.id !== gameTrailerRecordJobId(delivery.runId)) throw new Error('Invalid recording delivery');
    const journal = deps.trailerJournal ?? pgTrailerJournal(db);
    const run = await journal.resolve(delivery.workspaceId, delivery.runId);
    const live = await journal.update(run, (row, now) => recording(row) &&
      row.stage?.dispatchId === delivery.dispatchId && row.stage.expires > now);
    // The existing failed listener closes only the matching, still-active dispatch.
    if (!live) throw new UnrecoverableError('Recording failed or expired');
    return true;
  }
  if (job.name === 'bake_catalog_filmstrips' && expired) {
    const payload = validateRenderExportPayload(job.name, job.data);
    await bakeState.markFailed(payload.formatVersion, payload.templateBakeHash, 'Render scratch space wait timed out');
  }
  if (job.name === 'game_trailer_record' && expired) {
    const payload = validateRenderExportPayload(job.name, job.data);
    if (!await finishGameTrailerRecording(db, payload, { error: 'Recording failed or expired' })) {
      // A cancelled or removed run no longer needs its staged copy. A concurrent
      // successful recording still needs those files for composition and export.
      const run = await readGameTrailerRun(db, payload);
      if (!run || run.deleted || run.state === 'failed' || run.state === 'cancelled') {
        await storage.deletePrefix(gameTrailerStagingPrefix(payload.workspaceId, payload.runId)).catch(() => {
          deps.logger.warn('Could not clean up abandoned trailer staging', { bullJobId: job.id });
        });
      }
      return false;
    }
    await Promise.allSettled([
      storage.deletePrefix(gameTrailerStagingPrefix(payload.workspaceId, payload.runId)),
      eventBus.publish(gameTrailerRecordChannel(payload.runId), { state: 'failed' }),
    ]);
  }
  if (job.name !== 'export_render') return true;

  return updateDeferredExport(deps, job.data, expired, waitedMs);
}

async function updateDeferredExport(
  { db, eventBus, cloudTracking }: RenderWorkerDeps, data: unknown, expired: boolean, waitedMs: number,
): Promise<boolean> {
  const payload = validateRenderExportPayload('export_render', data);
  const { jobId, workspaceId, projectId, format } = payload;
  const now = new Date();
  const failure = { errorCode: 'EXPORT_RENDER_TIMEOUT', errorMessage: 'Export render failed' };
  // Keep live deferrals out of the stale export scan, even after a long queue backlog.
  // A queued cancellation or another worker winning the race suppresses all failure effects.
  const rows = await db.update(jobs).set(asUpdate(jobs, {
    updatedAt: now,
    ...(expired ? { state: 'failed' as const, stage: 'failed', failureStage: 'render', terminalAt: now, ...failure } : {}),
  })).where(and(
    eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.kind, 'export_render'),
    eq(jobs.state, 'queued'), isNull(jobs.deletedAt),
  )).returning({ id: jobs.id });
  if (!rows.length) return false;
  if (!expired) return true;

  const event = { jobId, workspaceId, projectId, state: 'failed', stage: 'failed', progress: 0, ts: now.getTime() };
  await Promise.allSettled([
    eventBus.publish(jobChannel(jobId), { ...event, kind: 'export_render', ...failure }),
    eventBus.publish(projectChannel(workspaceId, projectId), { ...event, type: 'render-updated' }),
  ]);
  if (cloudTracking?.isEnabled()) {
    const caller = payload.caller ?? (payload.exportRoute === 'mcp' ? 'external_client' : 'user');
    cloudTracking.trackExportFinished({
      accountId: payload.userId, workspaceId: payload.externalWorkspaceId ?? null,
      workspaceType: payload.workspaceType ?? 'personal', studio: 'motion', workType: 'motion',
      surface: caller === 'external_client' ? 'external_mcp' : 'cloud_web',
      traceId: sanitizeV2EntityId(payload.traceId) ?? jobId,
    }, {
      export_id: jobId, attempt_no: payload.attemptNo ?? 1, work_id: projectId,
      format: format === 'webm' || format === 'gif' ? format : 'mp4',
      has_manual_edit: Boolean(payload.hasManualEdit), caller,
      chat_id: sanitizeV2EntityId(payload.chatId),
      client_app: caller === 'external_client' ? normalizeClientApp(payload.clientApp).clientApp : undefined,
      outcome: 'failure', failure_stage: 'render', failure_code: 'timeout', failure_category: 'infra',
      duration_ms: waitedMs,
    }, { occurredAt: now });
  }
  return true;
}
