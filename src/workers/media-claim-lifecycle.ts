import { randomUUID } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { V2BillingRoute, V2Caller } from '../../tracking/v2/enums.ts';
import { CloudError } from '../contracts/errors.ts';
import type { JobProgressEvent } from '../contracts/events.ts';
import type { Database } from '../db/client.ts';
import { asUpdate } from '../db/helpers.ts';
import type { AssetModality } from '../db/schema/blobs-assets.ts';
import { jobs } from '../db/schema/jobs.ts';
import type { Logger } from '../infra/logger.ts';
import type { LibraryFileLocation } from '../services/shelf-asset-store.ts';
import { parseLocation } from './media-location.ts';
import {
  computeBusyRequeueDelayMs,
  computeConcurrencyRequeueDelayMs,
  defaultMaxBusyQueueWindowMs,
  defaultMaxBusyRequeues,
  defaultMaxConcurrencyQueueWindowMs,
  type CloudBusyClassification,
  type MediaQueueCoordinationStore,
} from './media-queue-coordination.ts';

export interface UploadedReferenceRecord {
  readonly remoteAssetId: string;
  readonly role?: 'first_frame' | 'last_frame' | 'reference';
}

export interface ParsedGenerationInput {
  requireSignupGrant?: boolean;
  modality: AssetModality;
  mode: 'text-to-image' | 'text-to-video' | 'text-to-audio' | 'text-to-speech';
  modelId: string;
  prompt: string;
  parameters: Record<string, unknown>;
  assetId?: string;
  assetName: string;
  parentVersionId?: string;
  references: Array<{
    assetId: string;
    versionId: string;
    sha256: string;
    mimeType: string;
    role?: 'first_frame' | 'last_frame' | 'reference';
    location?: LibraryFileLocation;
  }>;
  externalWorkspaceId?: string;
  externalUserId?: string;
  appUserId?: string;
  accountId?: string;
  amrWorkspaceMemberId?: string;
  amrWorkspaceRole?: 'owner' | 'admin' | 'member';
  amrWorkspaceLifecycleState?: string;
  workspaceType?: 'personal' | 'team' | 'none';
  attemptNo: number;
  modelProvider: string;
  capabilityId?: string;
  billingRoute: V2BillingRoute;
  caller: V2Caller;
  clientApp?: string;
  studio?: string;
  workType?: string;
  workId?: string;
  chatId?: string;
  turnId?: string;
  traceId?: string;
  submitIdempotencyKey?: string;
  busyQueueReason?: 'concurrency_limit' | 'server_busy';
  busyRequeueCount: number;
  serverBusyBudgetMs: number;
  concurrencyRequeueCount: number;
  pollAttempts: number;
  transientPollErrors: number;
  uploadGeneration: number;
  attemptQueuedAtMs?: number;
  cachedUploadedInputs: UploadedReferenceRecord[];
}

export function parseMediaGenerationInput(raw: Record<string, unknown>): ParsedGenerationInput {
  const modalityRaw = raw.modality;
  if (modalityRaw !== 'image' && modalityRaw !== 'video' && modalityRaw !== 'audio') {
    throw new CloudError('INVALID_ARGUMENT', `Invalid generation modality: ${String(modalityRaw)}`, { status: 400 });
  }
  const modeRaw = raw.mode;
  const mode: ParsedGenerationInput['mode'] =
    modeRaw === 'text-to-image'
    || modeRaw === 'text-to-video'
    || modeRaw === 'text-to-audio'
    || modeRaw === 'text-to-speech'
      ? modeRaw
      : modalityRaw === 'image'
        ? 'text-to-image'
        : modalityRaw === 'video'
          ? 'text-to-video'
          : 'text-to-audio';
  const modelId = typeof raw.modelId === 'string' && raw.modelId.trim() ? raw.modelId.trim() : '';
  if (!modelId) {
    throw new CloudError('INVALID_ARGUMENT', 'Generation job is missing modelId', { status: 400 });
  }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : '';
  const parameters =
    raw.parameters && typeof raw.parameters === 'object' && !Array.isArray(raw.parameters)
      ? (raw.parameters as Record<string, unknown>)
      : {};
  const assetName =
    typeof raw.assetName === 'string' && raw.assetName.trim()
      ? raw.assetName.trim().slice(0, 200)
      : typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 200)
        : `Generated ${modalityRaw}`;
  const rawRefs = Array.isArray(raw.references) ? raw.references : [];
  const references = rawRefs
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .filter(
      (entry) =>
        typeof entry.assetId === 'string'
        && typeof entry.versionId === 'string'
        && typeof entry.sha256 === 'string'
        && typeof entry.mimeType === 'string',
    )
    .map((entry) => ({
      assetId: entry.assetId as string,
      versionId: entry.versionId as string,
      sha256: entry.sha256 as string,
      mimeType: entry.mimeType as string,
      role:
        entry.role === 'first_frame' || entry.role === 'last_frame' || entry.role === 'reference'
          ? (entry.role as 'first_frame' | 'last_frame' | 'reference')
          : undefined,
      location: parseLocation(entry.location),
    }));

  return {
    ...(raw.requireSignupGrant === true ? { requireSignupGrant: true } : {}),
    modality: modalityRaw,
    mode,
    modelId,
    prompt,
    parameters,
    assetId: typeof raw.assetId === 'string' ? raw.assetId : undefined,
    assetName,
    parentVersionId: typeof raw.parentVersionId === 'string' ? raw.parentVersionId : undefined,
    references,
    externalWorkspaceId: typeof raw.externalWorkspaceId === 'string' ? raw.externalWorkspaceId : undefined,
    externalUserId: typeof raw.externalUserId === 'string' ? raw.externalUserId : undefined,
    appUserId: typeof raw.appUserId === 'string' ? raw.appUserId : undefined,
    accountId: typeof raw.accountId === 'string' ? raw.accountId : undefined,
    amrWorkspaceMemberId: typeof raw.amrWorkspaceMemberId === 'string' ? raw.amrWorkspaceMemberId : undefined,
    amrWorkspaceRole:
      raw.amrWorkspaceRole === 'owner' || raw.amrWorkspaceRole === 'admin' || raw.amrWorkspaceRole === 'member'
        ? raw.amrWorkspaceRole
        : undefined,
    amrWorkspaceLifecycleState:
      typeof raw.amrWorkspaceLifecycleState === 'string' ? raw.amrWorkspaceLifecycleState : undefined,
    workspaceType:
      raw.workspaceType === 'team' || raw.workspaceType === 'personal' || raw.workspaceType === 'none'
        ? raw.workspaceType
        : undefined,
    attemptNo:
      typeof raw.attemptNo === 'number' && Number.isInteger(raw.attemptNo) && raw.attemptNo >= 1
        ? raw.attemptNo
        : 1,
    modelProvider:
      typeof raw.modelProvider === 'string' && raw.modelProvider.trim()
        ? raw.modelProvider.trim()
        : 'opendesign_gateway',
    capabilityId:
      typeof raw.capabilityId === 'string' && raw.capabilityId.trim() ? raw.capabilityId.trim() : undefined,
    billingRoute: raw.billingRoute === 'byok' ? 'byok' : 'platform',
    caller:
      raw.caller === 'user' || raw.caller === 'own_agent' || raw.caller === 'external_client'
        ? raw.caller
        : 'user',
    clientApp: typeof raw.clientApp === 'string' ? raw.clientApp : undefined,
    studio: typeof raw.studio === 'string' ? raw.studio : undefined,
    workType: typeof raw.workType === 'string' ? raw.workType : undefined,
    workId: typeof raw.workId === 'string' ? raw.workId : undefined,
    chatId: typeof raw.chatId === 'string' ? raw.chatId : undefined,
    turnId: typeof raw.turnId === 'string' ? raw.turnId : undefined,
    traceId: typeof raw.traceId === 'string' ? raw.traceId : undefined,
    submitIdempotencyKey:
      typeof raw.__submitIdempotencyKey === 'string' && raw.__submitIdempotencyKey.trim()
        ? raw.__submitIdempotencyKey.trim()
        : undefined,
    busyQueueReason:
      raw.__busyQueueReason === 'concurrency_limit' || raw.__busyQueueReason === 'server_busy'
        ? raw.__busyQueueReason
        : undefined,
    busyRequeueCount:
      typeof raw.__busyRequeueCount === 'number' && Number.isInteger(raw.__busyRequeueCount) && raw.__busyRequeueCount >= 0
        ? raw.__busyRequeueCount
        : 0,
    serverBusyBudgetMs:
      typeof raw.__serverBusyBudgetMs === 'number' && Number.isFinite(raw.__serverBusyBudgetMs) && raw.__serverBusyBudgetMs >= 0
        ? raw.__serverBusyBudgetMs
        : 0,
    concurrencyRequeueCount:
      typeof raw.__concurrencyRequeueCount === 'number'
      && Number.isInteger(raw.__concurrencyRequeueCount)
      && raw.__concurrencyRequeueCount >= 0
        ? raw.__concurrencyRequeueCount
        : 0,
    pollAttempts:
      typeof raw.__pollAttempts === 'number' && Number.isInteger(raw.__pollAttempts) && raw.__pollAttempts >= 0
        ? raw.__pollAttempts
        : 0,
    transientPollErrors:
      typeof raw.__transientPollErrors === 'number'
      && Number.isInteger(raw.__transientPollErrors)
      && raw.__transientPollErrors >= 0
        ? raw.__transientPollErrors
        : 0,
    uploadGeneration:
      typeof raw.__uploadGeneration === 'number' && Number.isInteger(raw.__uploadGeneration) && raw.__uploadGeneration >= 0
        ? raw.__uploadGeneration
        : 0,
    attemptQueuedAtMs:
      typeof raw.__attemptQueuedAtMs === 'number' && Number.isFinite(raw.__attemptQueuedAtMs) && raw.__attemptQueuedAtMs > 0
        ? raw.__attemptQueuedAtMs
        : undefined,
    cachedUploadedInputs: Array.isArray(raw.__cachedUploadedInputs)
      ? raw.__cachedUploadedInputs
          .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
          .filter((entry) => typeof entry.remoteAssetId === 'string' && entry.remoteAssetId.trim().length > 0)
          .map((entry) => ({
            remoteAssetId: (entry.remoteAssetId as string).trim(),
            ...(entry.role === 'first_frame' || entry.role === 'last_frame' || entry.role === 'reference'
              ? { role: entry.role }
              : {}),
          }))
      : [],
  };
}

export type ClaimMediaJobOutcome =
  | { kind: 'claimed'; row: typeof jobs.$inferSelect }
  | { kind: 'skipped' }
  | { kind: 'crashed_pre_submit'; row: typeof jobs.$inferSelect; message: string };

export async function claimOrTakeOverMediaJob(params: {
  db: Database;
  jobId: string;
  workspaceId: string;
  workerId: string;
  claimToken: string;
  retrySave: boolean;
  staleClaimTimeoutMs: number;
  now?: Date;
}): Promise<ClaimMediaJobOutcome> {
  const { db, jobId, workspaceId, workerId, claimToken, retrySave, staleClaimTimeoutMs } = params;
  const now = params.now ?? new Date();

  const claimedRows = await db
    .update(jobs)
    .set(
      asUpdate(jobs, {
        state: 'running',
        stage: 'claiming',
        progress: 5,
        workerId,
        claimToken,
        ...(retrySave ? { failureStage: null, errorCode: null, errorMessage: null, terminalAt: null } : {}),
        startedAt: now,
        updatedAt: now,
      }),
    )
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.state, 'queued'),
        retrySave ? and(eq(jobs.savePending, true), isNotNull(jobs.remoteId)) : undefined,
      ),
    )
    .returning();
  if (claimedRows.length > 0) {
    return { kind: 'claimed', row: claimedRows[0]! };
  }

  let candidate: typeof jobs.$inferSelect | undefined;
  if (typeof db.select === 'function') {
    const retryQuery = db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)));
    const retryRows = typeof retryQuery?.limit === 'function' ? await retryQuery.limit(1) : await retryQuery;
    candidate = Array.isArray(retryRows) ? (retryRows[0] as typeof jobs.$inferSelect | undefined) : undefined;
  }

  if (
    !candidate
    || typeof candidate.id !== 'string'
    || (candidate.state !== 'running' && candidate.state !== 'cancelling')
  ) {
    return { kind: 'skipped' };
  }

  if (retrySave && (!candidate.savePending || !candidate.remoteId)) {
    return { kind: 'skipped' };
  }

  const isUnlockedPollWakeup = !retrySave && candidate.claimToken === null && Boolean(candidate.remoteId);
  const isStaleCrashTakeover =
    candidate.claimToken !== null
    && candidate.updatedAt instanceof Date
    && now.getTime() - candidate.updatedAt.getTime() >= staleClaimTimeoutMs;

  if (isStaleCrashTakeover && !candidate.remoteId) {
    const unknownMsg =
      'Worker interrupted before upstream task confirmation; check workspace assets before retrying';
    const failedUnknown = await db
      .update(jobs)
      .set(
        asUpdate(jobs, {
          state: 'failed',
          stage: 'failed',
          failureStage: 'generate',
          remoteTerminal: false,
          savePending: false,
          errorCode: 'request_state_unknown',
          errorMessage: unknownMsg,
          workerId: null,
          claimToken: null,
          terminalAt: now,
          updatedAt: now,
        }),
      )
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.workspaceId, workspaceId),
          eq(jobs.state, candidate.state),
          eq(jobs.claimToken, candidate.claimToken!),
        ),
      )
      .returning();
    if (failedUnknown.length === 0) {
      return { kind: 'skipped' };
    }
    return { kind: 'crashed_pre_submit', row: candidate, message: unknownMsg };
  }

  if ((isUnlockedPollWakeup || isStaleCrashTakeover) && candidate.remoteId) {
    const claimedRows = await db
      .update(jobs)
      .set(
        asUpdate(jobs, {
          state: candidate.state,
          stage:
            candidate.stage && candidate.stage !== 'claiming'
              ? candidate.stage
              : retrySave
                ? 'saving'
                : 'polling',
          progress: Math.max(Number(candidate.progress ?? 0), 25),
          workerId,
          claimToken,
          startedAt: candidate.startedAt ?? now,
          updatedAt: now,
        }),
      )
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.workspaceId, workspaceId),
          eq(jobs.state, candidate.state),
          candidate.claimToken === null ? isNull(jobs.claimToken) : eq(jobs.claimToken, candidate.claimToken),
        ),
      )
      .returning();
    if (claimedRows.length > 0) {
      return { kind: 'claimed', row: claimedRows[0]! };
    }
  }

  return { kind: 'skipped' };
}

export async function tryCooperativeMediaBusyRequeue(params: {
  busy: CloudBusyClassification;
  fromPacingGate?: boolean;
  delayJob?: (delayMs: number) => Promise<void>;
  isGenerateMedia: boolean;
  savePending: boolean;
  aborted: boolean;
  spec: ParsedGenerationInput;
  claimedJob: typeof jobs.$inferSelect;
  startedRunMs: number;
  maxConcurrencyQueueWindowMs?: number;
  maxBusyRequeues?: number;
  maxBusyQueueWindowMs?: number;
  busyBaseDelayMs?: number;
  jitterUnit?: () => number;
  concurrencyCooldownMs: number;
  coordination?: MediaQueueCoordinationStore;
  activeSubmitIdempotencyKey: string;
  rawInputRecord: Record<string, unknown>;
  uploadedInputsSnapshot: UploadedReferenceRecord[];
  db: Database;
  jobId: string;
  workspaceId: string;
  workerId: string;
  claimToken: string;
  logger: Logger;
  publishProgress: (
    state: JobProgressEvent['state'],
    stage: string,
    progress: number,
    extra?: Partial<JobProgressEvent>,
  ) => Promise<void>;
  onCancelled: () => void;
  onSettledYield: () => void;
}): Promise<Record<string, unknown> | null> {
  const { busy, delayJob, isGenerateMedia, savePending, aborted, spec, claimedJob } = params;
  if (!busy.canRequeue || !delayJob || !isGenerateMedia || savePending || aborted) {
    return null;
  }

  const resolvedQueueReason = busy.queueReason ?? 'server_busy';
  const isPhase1ConcurrencyWait = resolvedQueueReason === 'concurrency_limit';
  const createdAtMs = claimedJob.createdAt ? claimedJob.createdAt.getTime() : params.startedRunMs;
  const queuedAtMs = spec.attemptQueuedAtMs ?? createdAtMs;

  let delayMs: number;
  let nextBusyRequeueCount = spec.busyRequeueCount;
  let nextServerBusyBudgetMs = spec.serverBusyBudgetMs;
  let nextConcurrencyRequeueCount = spec.concurrencyRequeueCount;

  if (isPhase1ConcurrencyWait) {
    nextConcurrencyRequeueCount = spec.concurrencyRequeueCount + 1;
    const maxConcurrencyWindowMs =
      params.maxConcurrencyQueueWindowMs ?? defaultMaxConcurrencyQueueWindowMs(spec.modality);
    delayMs = computeConcurrencyRequeueDelayMs({
      retryAfterMs: busy.retryAfterMs,
      baseDelayMs: params.busyBaseDelayMs,
      jitterUnit: params.jitterUnit,
    });
    if (maxConcurrencyWindowMs <= 0 || Date.now() - queuedAtMs + delayMs > maxConcurrencyWindowMs) {
      return null;
    }
    if (!params.fromPacingGate && params.coordination) {
      const cooldownTtl =
        busy.retryAfterMs !== undefined && busy.retryAfterMs > 0
          ? Math.min(busy.retryAfterMs, params.concurrencyCooldownMs)
          : params.concurrencyCooldownMs;
      await params.coordination.setConcurrencyCooldown(params.workspaceId, spec.modality, cooldownTtl);
    }
  } else {
    nextBusyRequeueCount = spec.busyRequeueCount + 1;
    const maxRequeues = params.maxBusyRequeues ?? defaultMaxBusyRequeues(spec.modality);
    if (nextBusyRequeueCount > maxRequeues) return null;
    delayMs = computeBusyRequeueDelayMs({
      modality: spec.modality,
      requeueIndex: nextBusyRequeueCount,
      retryAfterMs: busy.retryAfterMs,
      baseDelayMs: params.busyBaseDelayMs,
      jitterUnit: params.jitterUnit,
    });
    const maxWindowMs = params.maxBusyQueueWindowMs ?? defaultMaxBusyQueueWindowMs(spec.modality);
    nextServerBusyBudgetMs = spec.serverBusyBudgetMs + delayMs;
    if (maxWindowMs <= 0 || nextServerBusyBudgetMs > maxWindowMs) return null;
  }

  const nextSubmitKey =
    busy.kind === 'remote_terminal_busy' ? randomUUID() : params.activeSubmitIdempotencyKey;
  const requeueNow = new Date();
  const nextAttemptAt = requeueNow.getTime() + delayMs;
  const nextInputPayload: Record<string, unknown> = {
    ...params.rawInputRecord,
    __busyRequeueCount: nextBusyRequeueCount,
    __serverBusyBudgetMs: nextServerBusyBudgetMs,
    __concurrencyRequeueCount: nextConcurrencyRequeueCount,
    __busyQueueReason: resolvedQueueReason,
    __busyNextAttemptAt: nextAttemptAt,
    __submitIdempotencyKey: nextSubmitKey,
    ...(params.uploadedInputsSnapshot.length > 0 ? { __cachedUploadedInputs: params.uploadedInputsSnapshot } : {}),
  };

  const updatedQueued = await params.db
    .update(jobs)
    .set(
      asUpdate(jobs, {
        state: 'queued',
        stage: 'queued_busy',
        progress: 0,
        remoteId: null,
        remoteTerminal: false,
        savePending: false,
        failureStage: null,
        errorCode: null,
        errorMessage: null,
        workerId: null,
        claimToken: null,
        deadlineAt: null,
        startedAt: null,
        inputPayload: nextInputPayload,
        updatedAt: requeueNow,
      }),
    )
    .where(
      and(
        eq(jobs.id, params.jobId),
        eq(jobs.workspaceId, params.workspaceId),
        eq(jobs.claimToken, params.claimToken),
        eq(jobs.state, 'running'),
      ),
    )
    .returning({ id: jobs.id });

  if (updatedQueued.length === 0) {
    const updatedCancelled = await params.db
      .update(jobs)
      .set(
        asUpdate(jobs, {
          state: 'cancelled',
          stage: 'cancelled',
          savePending: false,
          workerId: null,
          claimToken: null,
          terminalAt: requeueNow,
          updatedAt: requeueNow,
        }),
      )
      .where(
        and(
          eq(jobs.id, params.jobId),
          eq(jobs.workspaceId, params.workspaceId),
          eq(jobs.claimToken, params.claimToken),
          eq(jobs.state, 'cancelling'),
        ),
      )
      .returning({ id: jobs.id });
    if (updatedCancelled.length > 0) {
      await params.publishProgress('cancelled', 'cancelled', 0);
      params.onCancelled();
      params.onSettledYield();
      return { jobId: params.jobId, state: 'cancelled' };
    }
    return null;
  }

  try {
    await delayJob(delayMs);
  } catch {
    try {
      await params.db
        .update(jobs)
        .set(
          asUpdate(jobs, {
            state: 'running',
            stage: 'claiming',
            workerId: params.workerId,
            claimToken: params.claimToken,
            updatedAt: new Date(),
          }),
        )
        .where(
          and(
            eq(jobs.id, params.jobId),
            eq(jobs.workspaceId, params.workspaceId),
            eq(jobs.state, 'queued'),
            isNull(jobs.claimToken),
          ),
        );
    } catch (rollbackErr) {
      params.logger.warn('Failed to reclaim job after BullMQ delay failure', {
        jobId: params.jobId,
        error: rollbackErr,
      });
    }
    return null;
  }

  await params.publishProgress('queued', 'queued_busy', 0, {
    queueReason: resolvedQueueReason,
    nextAttemptAt,
  });
  params.onSettledYield();
  return {
    jobId: params.jobId,
    state: 'requeued',
    stage: 'queued_busy',
    queueReason: resolvedQueueReason,
    delayMs,
    requeueCount: isPhase1ConcurrencyWait ? nextConcurrencyRequeueCount : nextBusyRequeueCount,
  };
}

export async function yieldCooperativeMediaPoll(params: {
  delayJob?: (delayMs: number) => Promise<void>;
  db: Database;
  jobId: string;
  workspaceId: string;
  workerId: string;
  claimToken: string;
  remoteId: string;
  pollDeadline: number;
  nextStage: 'generating' | 'reconnecting';
  nextProgress: number;
  prevTransientErrors: number;
  nextTransientErrors: number;
  delayMs: number;
  rawInputRecord: Record<string, unknown>;
  uploadedInputsSnapshot: UploadedReferenceRecord[];
  logger: Logger;
  publishProgress: (
    state: JobProgressEvent['state'],
    stage: string,
    progress: number,
    extra?: Partial<JobProgressEvent>,
  ) => Promise<void>;
  onCancelled: () => void;
  onSettledYield: () => void;
}): Promise<Record<string, unknown> | null> {
  if (!params.delayJob) return null;
  const yieldNow = new Date();
  // Skip rewriting `inputPayload` JSONB on healthy 4s poll ticks (`0 -> 0` transient errors),
  // keeping PG updates on narrow scalar columns (`progress`, `stage`, `claim_token`, `updated_at`).
  const shouldWritePayload = params.nextTransientErrors !== params.prevTransientErrors;
  const yielded = await params.db
    .update(jobs)
    .set(
      asUpdate(jobs, {
        state: 'running',
        stage: params.nextStage,
        progress: params.nextProgress,
        deadlineAt: new Date(params.pollDeadline),
        workerId: null,
        claimToken: null,
        ...(shouldWritePayload
          ? {
              inputPayload: {
                ...params.rawInputRecord,
                __transientPollErrors: params.nextTransientErrors,
                ...(params.uploadedInputsSnapshot.length > 0
                  ? { __cachedUploadedInputs: params.uploadedInputsSnapshot }
                  : {}),
              },
            }
          : {}),
        updatedAt: yieldNow,
      }),
    )
    .where(
      and(
        eq(jobs.id, params.jobId),
        eq(jobs.workspaceId, params.workspaceId),
        eq(jobs.claimToken, params.claimToken),
        eq(jobs.state, 'running'),
      ),
    )
    .returning({ id: jobs.id });

  if (yielded.length === 0) {
    const cancelledMidPoll = await params.db
      .update(jobs)
      .set(
        asUpdate(jobs, {
          state: 'cancelled',
          stage: 'cancelled',
          savePending: false,
          workerId: null,
          claimToken: null,
          terminalAt: yieldNow,
          updatedAt: yieldNow,
        }),
      )
      .where(
        and(
          eq(jobs.id, params.jobId),
          eq(jobs.workspaceId, params.workspaceId),
          eq(jobs.claimToken, params.claimToken),
          eq(jobs.state, 'cancelling'),
        ),
      )
      .returning({ id: jobs.id });
    if (cancelledMidPoll.length > 0) {
      await params.publishProgress('cancelled', 'cancelled', 0);
      params.onCancelled();
      params.onSettledYield();
      return { jobId: params.jobId, state: 'cancelled', remoteId: params.remoteId };
    }
    params.onSettledYield();
    return { jobId: params.jobId, skipped: true, reason: 'claim_lost' };
  }

  try {
    await params.delayJob(params.delayMs);
  } catch (delayErr) {
    try {
      await params.db
        .update(jobs)
        .set(
          asUpdate(jobs, {
            state: 'running',
            stage: params.nextStage,
            workerId: params.workerId,
            claimToken: params.claimToken,
            updatedAt: new Date(),
          }),
        )
        .where(
          and(
            eq(jobs.id, params.jobId),
            eq(jobs.workspaceId, params.workspaceId),
            eq(jobs.state, 'running'),
            isNull(jobs.claimToken),
          ),
        );
    } catch (rollbackErr) {
      params.logger.warn('Failed to reclaim running claim after poll delay failure', {
        jobId: params.jobId,
        error: rollbackErr,
      });
    }
    throw delayErr;
  }

  await params.publishProgress('running', params.nextStage, params.nextProgress);
  params.onSettledYield();
  return {
    jobId: params.jobId,
    state: 'polling',
    stage: params.nextStage,
    remoteId: params.remoteId,
    progress: params.nextProgress,
    delayMs: params.delayMs,
  };
}
