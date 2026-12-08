import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, isNotNull } from 'drizzle-orm';
import { MAX_MEDIA_BYTES, mediaType } from '../../gateway/network.ts';
import type { AssetReference } from '../../shared/asset-library.ts';
import type { Model } from '../../shared/gateway.ts';
import type { CloudTrackingHandle } from '../cloud-tracking.ts';
import { validHostContext, type HostContext } from '../../tracking/host.ts';
import { mediaGenerationEntrySurfaces, type MediaGenerationEntrySurface } from '../../tracking/tool-fields.ts';
import { CloudError, isCloudError } from '../contracts/errors.ts';
import type { JobProgressEvent } from '../contracts/events.ts';
import type { MediaGenerateJobName, MediaGeneratePayloadMap } from '../contracts/jobs.ts';
import type { StoragePort } from '../contracts/storage.ts';
import type { Database } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { assets, assetVersions, type AssetModality } from '../db/schema/blobs-assets.ts';
import { jobs } from '../db/schema/jobs.ts';
import type { Logger } from '../infra/logger.ts';
import { cancelChannel, jobChannel, type RedisEventBus } from '../infra/redis.ts';
import { thumbnailKey, workspaceBlobKey } from '../infra/storage.ts';
import {
  deterministicUuid,
  locationColumns,
  readLibraryBuffer,
  type LibraryFileLocation,
  type LibraryFileStore,
} from '../services/shelf-asset-store.ts';
import {
  defaultGenerateThumbnailBuffer,
  normalizeSdrPngFileIfApplicable,
  probeMediaFile,
  type ProbedMediaInfo,
} from './media-ingest.ts';

// ---------------------------------------------------------------------------
// PlatformModelGateway Port (structurally aligned with Spike 2 §3.3.1)
// ---------------------------------------------------------------------------

export interface GatewayCallContext {
  readonly workspaceId: string;
  readonly externalWorkspaceId?: string;
  readonly externalUserId?: string;
  readonly appUserId?: string;
  readonly amrWorkspaceMemberId?: string;
  readonly amrWorkspaceRole?: 'owner' | 'admin' | 'member';
  readonly amrWorkspaceLifecycleState?: string;
  readonly signal: AbortSignal;
  readonly idempotencyKey?: string;
}

export interface GatewayUploadedInput {
  readonly remoteAssetId: string;
  readonly role?: 'first_frame' | 'last_frame' | 'reference';
}

export interface GatewaySubmitInput {
  readonly jobId: string;
  readonly modality: AssetModality;
  readonly mode: 'text-to-image' | 'text-to-video' | 'text-to-audio' | 'text-to-speech';
  readonly modelId: string;
  readonly prompt: string;
  readonly parameters: Record<string, unknown>;
  readonly inputs: readonly GatewayUploadedInput[];
}

export interface GatewayTaskOutput {
  readonly remoteAssetId?: string;
  readonly downloadUrl?: string;
  readonly contentPath?: string;
  readonly inlineBytes?: Buffer;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
}

export interface GatewayTaskPollResult {
  readonly remoteTaskId: string;
  readonly status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  readonly outputs?: readonly GatewayTaskOutput[];
  readonly metadata?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable?: boolean;
    readonly outcomeUnknown?: boolean;
  };
}

export interface PlatformModelGateway {
  readonly providerId: 'opendesign';
  listMediaModels(ctx: GatewayCallContext): Promise<Model[]>;
  uploadReference(
    ctx: GatewayCallContext,
    input: { bytes: Buffer; mimeType: string; idempotencyKey: string },
  ): Promise<{ remoteAssetId: string }>;
  submitTask(ctx: GatewayCallContext, input: GatewaySubmitInput): Promise<{ remoteTaskId: string }>;
  pollTask(
    ctx: GatewayCallContext,
    input: { modality: AssetModality; remoteTaskId: string },
  ): Promise<GatewayTaskPollResult>;
  downloadOutput(
    ctx: GatewayCallContext,
    output: GatewayTaskOutput,
  ): Promise<ReadableStream<Uint8Array>>;
}

export interface MediaGenerateDeps {
  readonly db: Database;
  readonly storage: StoragePort;
  readonly eventBus: Pick<RedisEventBus, 'publish' | 'subscribe'>;
  readonly logger: Logger;
  readonly workerId: string;
  readonly gateway: PlatformModelGateway;
  readonly cloudTracking?: CloudTrackingHandle;
  readonly pollIntervalMs?: number;
  readonly maxPollMs?: number;
  readonly tmpBaseDir?: string;
  readonly probeMedia?: (filePath: string, modality: AssetModality) => Promise<ProbedMediaInfo>;
  readonly generateThumbnailBuffer?: (
    filePath: string,
    media: ProbedMediaInfo,
    options: { width: number },
  ) => Promise<Buffer | null>;
  /** Library files in Shelf (OPEND-6234): generated results are committed here and references read from here. */
  readonly library?: LibraryFileStore | null;
}

function requireLibrary(deps: Pick<MediaGenerateDeps, 'library'>): LibraryFileStore {
  if (!deps.library) {
    throw new CloudError('SERVICE_UNAVAILABLE', 'Library files need Shelf, which is not configured for this worker', {
      status: 503,
    });
  }
  return deps.library;
}

interface ParsedGenerationInput {
  modality: AssetModality;
  mode: 'text-to-image' | 'text-to-video' | 'text-to-audio' | 'text-to-speech';
  modelProvider: string;
  modelId: string;
  entrySurface: MediaGenerationEntrySurface;
  capabilityId?: string;
  hostContext?: HostContext;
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
    /** Where the referenced file is in Shelf; absent for versions still in the S3 blob store. */
    location?: LibraryFileLocation;
  }>;
  externalWorkspaceId?: string;
  externalUserId?: string;
  appUserId?: string;
  amrWorkspaceMemberId?: string;
  amrWorkspaceRole?: 'owner' | 'admin' | 'member';
  amrWorkspaceLifecycleState?: string;
}

const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const CLOUD_MEDIA_MODALITY_POLL_TIMEOUT_MS: Readonly<Record<AssetModality, number>> = {
  image: 15 * 60_000,
  audio: 15 * 60_000,
  video: 30 * 60_000,
};
export function resolveCloudMediaPollTimeoutMs(modality: AssetModality): number {
  return CLOUD_MEDIA_MODALITY_POLL_TIMEOUT_MS[modality];
}
const MAX_TRANSIENT_POLL_ERRORS = 5;

function parseLocation(raw: unknown): LibraryFileLocation | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.projectId !== 'string' || typeof value.path !== 'string' || typeof value.revision !== 'string') return undefined;
  if (typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0) return undefined;
  return {
    projectId: value.projectId,
    path: value.path,
    revision: value.revision,
    ...(typeof value.etag === 'string' ? { etag: value.etag } : {}),
    size: value.size,
  };
}

function parseGenerationInput(raw: Record<string, unknown>): ParsedGenerationInput {
  const modalityRaw = raw.modality;
  if (modalityRaw !== 'image' && modalityRaw !== 'video' && modalityRaw !== 'audio') {
    throw new CloudError('INVALID_ARGUMENT', `Invalid generation modality: ${String(modalityRaw)}`, { status: 400 });
  }
  const modeRaw = raw.mode;
  const mode: ParsedGenerationInput['mode'] =
    modeRaw === 'text-to-image' ||
    modeRaw === 'text-to-video' ||
    modeRaw === 'text-to-audio' ||
    modeRaw === 'text-to-speech'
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
  const modelProvider =
    typeof raw.modelProvider === 'string' && raw.modelProvider.trim()
      ? raw.modelProvider.trim().toLowerCase()
      : 'opendesign';
  const entrySurface: MediaGenerationEntrySurface =
    typeof raw.entrySurface === 'string' && (mediaGenerationEntrySurfaces as readonly string[]).includes(raw.entrySurface)
      ? (raw.entrySurface as MediaGenerationEntrySurface)
      : 'unknown';
  const capabilityId =
    typeof raw.capabilityId === 'string' && raw.capabilityId.trim() ? raw.capabilityId.trim() : undefined;
  const hostContext = validHostContext(raw.hostContext) ? raw.hostContext : undefined;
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
        typeof entry.assetId === 'string' &&
        typeof entry.versionId === 'string' &&
        typeof entry.sha256 === 'string' &&
        typeof entry.mimeType === 'string',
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
    modality: modalityRaw,
    mode,
    modelProvider,
    modelId,
    entrySurface,
    ...(capabilityId ? { capabilityId } : {}),
    ...(hostContext ? { hostContext } : {}),
    prompt,
    parameters,
    assetId: typeof raw.assetId === 'string' ? raw.assetId : undefined,
    assetName,
    parentVersionId: typeof raw.parentVersionId === 'string' ? raw.parentVersionId : undefined,
    references,
    externalWorkspaceId: typeof raw.externalWorkspaceId === 'string' ? raw.externalWorkspaceId : undefined,
    externalUserId: typeof raw.externalUserId === 'string' ? raw.externalUserId : undefined,
    appUserId: typeof raw.appUserId === 'string' ? raw.appUserId : undefined,
    amrWorkspaceMemberId: typeof raw.amrWorkspaceMemberId === 'string' ? raw.amrWorkspaceMemberId : undefined,
    amrWorkspaceRole:
      raw.amrWorkspaceRole === 'owner' || raw.amrWorkspaceRole === 'admin' || raw.amrWorkspaceRole === 'member'
        ? raw.amrWorkspaceRole
        : undefined,
    amrWorkspaceLifecycleState:
      typeof raw.amrWorkspaceLifecycleState === 'string' ? raw.amrWorkspaceLifecycleState : undefined,
  };
}

async function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error('COMMAND_CANCELLED');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('COMMAND_CANCELLED'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function writeGatewayOutputToFile(
  gateway: PlatformModelGateway,
  callCtx: GatewayCallContext,
  output: GatewayTaskOutput,
  destPath: string,
): Promise<{ bytes: number; sha256: string }> {
  if (output.inlineBytes && output.inlineBytes.byteLength > 0) {
    if (output.inlineBytes.byteLength > MAX_MEDIA_BYTES) {
      throw new CloudError('INVALID_ARGUMENT', 'Generated media output exceeds byte limit', { status: 413 });
    }
    await writeFile(destPath, output.inlineBytes);
    return {
      bytes: output.inlineBytes.byteLength,
      sha256: createHash('sha256').update(output.inlineBytes).digest('hex'),
    };
  }

  const webStream = await gateway.downloadOutput(callCtx, output);
  const nodeStream = Readable.fromWeb(webStream as Parameters<typeof Readable.fromWeb>[0]);
  const digest = createHash('sha256');
  let bytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      if (bytes > MAX_MEDIA_BYTES) {
        callback(new CloudError('INVALID_ARGUMENT', 'Generated media output exceeds byte limit', { status: 413 }));
        return;
      }
      digest.update(buf);
      callback(null, buf);
    },
  });
  await pipeline(nodeStream, limiter, createWriteStream(destPath, { mode: 0o600 }));
  return { bytes, sha256: digest.digest('hex') };
}

async function defaultProbeGeneratedMedia(filePath: string, modality: AssetModality): Promise<ProbedMediaInfo> {
  try {
    return await probeMediaFile(filePath);
  } catch {
    // Fallback to deterministic magic-byte inspection when ffprobe is unavailable in minimal test environments.
    const bytes = await readFile(filePath);
    const detected = mediaType(bytes, modality);
    return {
      modality,
      mimeType: detected.mimeType,
      extension: detected.extension,
      sizeBytes: bytes.byteLength,
    };
  }
}

/**
 * Execute a `media-generate` job (`attempts: 1`, NO silent paid auto-replay):
 * 1. Claim job atomically with fencing `claim_token`.
 * 2. If `remote_id` is absent, upload pinned references + submit task with `Idempotency-Key: jobId`
 *    and IMMEDIATELY persist `remote_id` in PG `jobs` BEFORE entering the poll loop.
 * 3. Poll injected `PlatformModelGateway` port until terminal status or cancellation.
 * 4. Download output(s) to ephemeral `/tmp`, commit them to the workspace's Shelf library project BEFORE the PG tx,
 *    then commit `assets` + `asset_versions` + `jobs`, publish progress on `om:job:{jobId}`,
 *    and ALWAYS clean up `/tmp` in `finally`.
 */
export async function processMediaGenerateJob<K extends MediaGenerateJobName>(
  deps: MediaGenerateDeps,
  name: K,
  payload: MediaGeneratePayloadMap[K],
): Promise<Record<string, unknown>> {
  const { jobId, workspaceId } = payload;
  const claimToken = randomUUID();
  const retrySave = name === 'retry_save_generation';
  const workDir = path.join(deps.tmpBaseDir ?? os.tmpdir(), `om-gen-${jobId}-${claimToken}`);
  const abortController = new AbortController();
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  let unsubscribeCancel: (() => Promise<void>) | null = null;
  let claimedJob: typeof jobs.$inferSelect | null = null;
  let terminalHandled = false;
  let savePending = retrySave;
  let parsedModality: AssetModality | null = null;
  let parsedSpec: ParsedGenerationInput | null = null;
  let actorUserId: string | undefined;
  let startedAtMs = Date.now();
  let terminalResultTracked = false;
  const attemptKind: 'initial' | 'resume' | 'retry_save' = retrySave
    ? 'retry_save'
    : name === 'resume_generation'
      ? 'resume'
      : 'initial';

  const emitMediaResult = (jobState: 'completed' | 'failed' | 'cancelled', assetCount: number) => {
    if (terminalResultTracked || !parsedModality || !deps.cloudTracking) return;
    terminalResultTracked = true;
    deps.cloudTracking.trackMediaGenerationResult({
      modality: parsedModality,
      jobId,
      jobState,
      assetCount,
      userId: actorUserId,
      ...(parsedSpec
        ? {
            entrySurface: parsedSpec.entrySurface,
            destination: claimedJob?.projectId ? 'project' : 'library',
            generationMode: parsedSpec.mode,
            modelProvider: parsedSpec.modelProvider,
            modelId: parsedSpec.modelId,
            ...(parsedSpec.capabilityId ? { capabilityId: parsedSpec.capabilityId } : {}),
            referenceCount: parsedSpec.references.length,
            isEdit: parsedSpec.references.length > 0,
            ...(parsedSpec.hostContext ? { hostContext: parsedSpec.hostContext } : {}),
          }
        : {}),
      durationMs: Math.max(0, Date.now() - startedAtMs),
      attemptKind,
    });
  };

  const publishProgress = async (
    state: JobProgressEvent['state'],
    stage: string,
    progress: number,
    extra: Partial<JobProgressEvent> = {},
  ) => {
    const event: JobProgressEvent = {
      jobId,
      workspaceId,
      projectId: claimedJob?.projectId ?? null,
      kind: 'media_generate',
      state,
      stage,
      progress,
      ts: Date.now(),
      ...extra,
    };
    await deps.eventBus.publish(jobChannel(jobId), event).catch(() => {});
  };

  try {
    // 1. Atomic claim with fencing token (ensures single worker ownership).
    const now = new Date();
    const claimedRows = await deps.db
      .update(jobs)
      .set(
        asUpdate(jobs, {
          state: 'running',
          stage: 'claiming',
          progress: 5,
          workerId: deps.workerId,
          claimToken,
          ...(retrySave ? { failureStage: null, errorCode: null, errorMessage: null, terminalAt: null } : {}),
          startedAt: now,
          updatedAt: now,
        }),
      )
      .where(and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.state, 'queued'),
        retrySave ? and(eq(jobs.savePending, true), isNotNull(jobs.remoteId)) : undefined,
      ))
      .returning();

    if (claimedRows.length === 0) {
      deps.logger.info('Skipping ineligible media-generate job', { jobId, workspaceId, name });
      return { skipped: true, jobId };
    }
    claimedJob = claimedRows[0];

    // Subscribe to Redis cancellation notifications (`om:cancel:{jobId}`).
    unsubscribeCancel = await deps.eventBus.subscribe(cancelChannel(jobId), () => {
      abortController.abort(new Error('COMMAND_CANCELLED'));
    });

    const spec = parseGenerationInput(claimedJob.inputPayload ?? {});
    parsedSpec = spec;
    parsedModality = spec.modality;
    actorUserId = spec.appUserId ?? spec.externalUserId;
    startedAtMs = Date.now();
    const callCtx: GatewayCallContext = {
      workspaceId,
      externalWorkspaceId: spec.externalWorkspaceId,
      externalUserId: spec.externalUserId,
      appUserId: spec.appUserId,
      amrWorkspaceMemberId: spec.amrWorkspaceMemberId,
      amrWorkspaceRole: spec.amrWorkspaceRole,
      amrWorkspaceLifecycleState: spec.amrWorkspaceLifecycleState,
      signal: abortController.signal,
      idempotencyKey: jobId,
    };

    // 2. Submit once. Save retries read the original result through the persisted remote ID.
    let remoteId: string | null =
      claimedJob.remoteId ??
      (name === 'resume_generation'
        ? (payload as MediaGeneratePayloadMap['resume_generation']).remoteId
        : null);

    if (!remoteId) {
      await publishProgress('running', 'uploading', 10);
      const uploadedInputs: GatewayUploadedInput[] = [];
      for (const [index, ref] of spec.references.entries()) {
        abortController.signal.throwIfAborted();
        const bytes = ref.location
          ? await readLibraryBuffer(requireLibrary(deps), ref.location, MAX_MEDIA_BYTES)
          : await deps.storage.getObjectBuffer(workspaceBlobKey(workspaceId, ref.sha256), MAX_MEDIA_BYTES);
        const uploaded = await deps.gateway.uploadReference(callCtx, {
          bytes,
          mimeType: ref.mimeType,
          idempotencyKey: `${jobId}-upload-${index}`,
        });
        uploadedInputs.push({
          remoteAssetId: uploaded.remoteAssetId,
          ...(ref.role ? { role: ref.role } : {}),
        });
      }

      await publishProgress('running', 'submitting', 20);
      const submitted = await deps.gateway.submitTask(callCtx, {
        jobId,
        modality: spec.modality,
        mode: spec.mode,
        modelId: spec.modelId,
        prompt: spec.prompt,
        parameters: spec.parameters,
        inputs: uploadedInputs,
      });

      remoteId = submitted.remoteTaskId;

      // CRITICAL INVARIANT: Persist remote_id to PG BEFORE entering the poll loop!
      const persisted = await deps.db
        .update(jobs)
        .set(
          asUpdate(jobs, {
            remoteId,
            stage: 'submitted',
            progress: 25,
            updatedAt: new Date(),
          }),
        )
        .where(
          and(
            eq(jobs.id, jobId),
            eq(jobs.workspaceId, workspaceId),
            eq(jobs.claimToken, claimToken),
          ),
        )
        .returning({ id: jobs.id });

      if (persisted.length === 0) {
        throw new Error('CLAIM_TOKEN_LOST');
      }
      await publishProgress('running', 'submitted', 25);
    } else if (claimedJob.remoteId !== remoteId) {
      await deps.db
        .update(jobs)
        .set(asUpdate(jobs, { remoteId, stage: 'polling', updatedAt: new Date() }))
        .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.claimToken, claimToken)));
    }

    // 3. Poll injected PlatformModelGateway port until terminal outcome.
    const maxPollMs = deps.maxPollMs ?? resolveCloudMediaPollTimeoutMs(spec.modality);
    const pollDeadline = Date.now() + maxPollMs;
    let pollResult: GatewayTaskPollResult | null = null;
    let transientErrors = 0;
    let pollAttempts = 0;

    while (Date.now() < pollDeadline) {
      if (abortController.signal.aborted) {
        throw new Error('COMMAND_CANCELLED');
      }
      if (pollAttempts > 0) {
        await delayWithSignal(pollIntervalMs, abortController.signal);
      }
      pollAttempts += 1;

      try {
        pollResult = await deps.gateway.pollTask(callCtx, {
          modality: spec.modality,
          remoteTaskId: remoteId,
        });
        transientErrors = 0;
      } catch (pollErr) {
        if (abortController.signal.aborted) throw new Error('COMMAND_CANCELLED');
        transientErrors += 1;
        if (transientErrors >= MAX_TRANSIENT_POLL_ERRORS) {
          throw pollErr;
        }
        await publishProgress('running', 'reconnecting', Math.min(80, 25 + pollAttempts * 3));
        continue;
      }

      if (pollResult.status === 'succeeded') {
        break;
      }
      if (pollResult.status === 'cancelled') {
        const outcomeUnknown = Boolean(pollResult.error?.outcomeUnknown);
        const errorCode = pollResult.error?.code ?? 'REMOTE_TASK_CANCELLED';
        const errorMessage =
          pollResult.error?.message ?? `Upstream generation task cancelled (${errorCode})`;
        const terminalNow = new Date();
        await deps.db
          .update(jobs)
          .set(
            asUpdate(jobs, {
              state: 'cancelled',
              stage: 'cancelled',
              remoteTerminal: !outcomeUnknown,
              savePending: false,
              failureStage: 'generating',
              errorCode,
              errorMessage,
              resultJson: pollResult.error ? { error: pollResult.error } : null,
              terminalAt: terminalNow,
              updatedAt: terminalNow,
            }),
          )
          .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.claimToken, claimToken)));

        await publishProgress('cancelled', 'cancelled', 0, {
          errorCode,
          errorMessage,
          remoteTerminal: !outcomeUnknown,
        });
        emitMediaResult('cancelled', 0);
        terminalHandled = true;
        return { jobId, state: 'cancelled', remoteId };
      }

      if (pollResult.status === 'failed') {
        const outcomeUnknown = Boolean(pollResult.error?.outcomeUnknown);
        const errorCode = pollResult.error?.code ?? 'REMOTE_TASK_FAILED';
        const errorMessage =
          pollResult.error?.message ?? `Upstream generation task failed (${errorCode})`;
        const terminalNow = new Date();
        const updatedFailed = await deps.db
          .update(jobs)
          .set(
            asUpdate(jobs, {
              state: 'failed',
              stage: 'failed',
              remoteTerminal: !outcomeUnknown,
              savePending: outcomeUnknown && savePending,
              failureStage: outcomeUnknown && savePending ? 'saving' : 'generating',
              errorCode,
              errorMessage,
              resultJson: pollResult.error ? { error: pollResult.error } : null,
              terminalAt: terminalNow,
              updatedAt: terminalNow,
            }),
          )
          .where(
            and(
              eq(jobs.id, jobId),
              eq(jobs.workspaceId, workspaceId),
              eq(jobs.claimToken, claimToken),
              eq(jobs.state, 'running'),
            ),
          )
          .returning();

        if (updatedFailed.length === 0) {
          const updatedCancelled = await deps.db
            .update(jobs)
            .set(
              asUpdate(jobs, {
                state: 'cancelled',
                stage: 'cancelled',
                savePending: false,
                terminalAt: terminalNow,
                updatedAt: terminalNow,
              }),
            )
            .where(
              and(
                eq(jobs.id, jobId),
                eq(jobs.workspaceId, workspaceId),
                eq(jobs.claimToken, claimToken),
                eq(jobs.state, 'cancelling'),
              ),
            )
            .returning();
          if (updatedCancelled.length > 0) {
            await publishProgress('cancelled', 'cancelled', 0);
            emitMediaResult('cancelled', 0);
            terminalHandled = true;
            return { jobId, state: 'cancelled', remoteId };
          }
        } else {
          await publishProgress('failed', 'failed', 0, {
            errorCode,
            errorMessage,
            remoteTerminal: !outcomeUnknown,
          });
          emitMediaResult('failed', 0);
        }
        terminalHandled = true;
        throw new CloudError('STORAGE_ERROR', errorMessage, { status: 502 });
      }

      const estimatedProgress = Math.min(80, 30 + pollAttempts * 5);
      await publishProgress('running', 'generating', estimatedProgress);
    }

    if (!pollResult || pollResult.status !== 'succeeded') {
      throw new CloudError(
        'SERVICE_UNAVAILABLE',
        retrySave
          ? 'Timed out retrieving upstream media result; use retry_save to retry saving'
          : 'Upstream media generation timed out; use resume to continue polling',
        {
          status: 504,
        },
      );
    }

    const outputs = pollResult.outputs ?? [];
    if (outputs.length === 0) {
      throw new CloudError('STORAGE_ERROR', 'Upstream generation completed without media outputs', { status: 502 });
    }
    // 4. Download outputs into ephemeral /tmp, probe, normalize SDR PNG, generate thumbnails, upload to CAS BEFORE PG tx.
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    await publishProgress('running', 'downloading', 85);

    const preparedOutputs: Array<{
      sha256: string;
      sizeBytes: number;
      bytes: Buffer;
      probed: ProbedMediaInfo;
    }> = [];

    const probeFn = deps.probeMedia ?? defaultProbeGeneratedMedia;
    const thumbFn =
      deps.generateThumbnailBuffer ??
      ((file: string, media: ProbedMediaInfo, opts: { width: number }) =>
        defaultGenerateThumbnailBuffer(file, media, opts));

    for (const [index, output] of outputs.entries()) {
      abortController.signal.throwIfAborted();
      const localPath = path.join(workDir, `output-${index}.bin`);
      await writeGatewayOutputToFile(deps.gateway, callCtx, output, localPath);
      const probed = await probeFn(localPath, spec.modality);
      const normalized = await normalizeSdrPngFileIfApplicable(localPath, probed.mimeType);
      const bytes = await readFile(localPath);
      const sha256 = normalized.sha256;

      const thumbBuf = await thumbFn(localPath, probed, { width: 320 }).catch(() => null);
      if (thumbBuf && thumbBuf.byteLength > 0) {
        await deps.storage.putObject(thumbnailKey(workspaceId, sha256, 'w320'), thumbBuf, 'image/jpeg', thumbBuf.byteLength);
      }

      preparedOutputs.push({ sha256, sizeBytes: bytes.byteLength, bytes, probed });
    }

    savePending = true;
    await publishProgress('running', 'saving', 92);

    // Files go to the workspace's Shelf library project before the PG transaction (OPEND-6234). The asset and
    // version IDs derive from the job, so a save retry writes the same Shelf files once and S3 holds no copy.
    const library = requireLibrary(deps);
    const placements = preparedOutputs.map((_item, index) => ({
      assetId: index === 0 && spec.assetId ? spec.assetId : deterministicUuid(`${jobId}:asset:${index}`),
      versionId: deterministicUuid(`${jobId}:version:${index}`),
    }));
    const locations: LibraryFileLocation[] = [];
    for (const [index, item] of preparedOutputs.entries()) {
      locations.push(await library.put({
        workspaceId,
        assetId: placements[index].assetId,
        versionId: placements[index].versionId,
        filename: `media.${item.probed.extension}`,
        body: item.bytes,
        contentType: item.probed.mimeType,
      }));
    }

    const referencesJson: AssetReference[] = spec.references.map((r) => ({
      assetId: r.assetId,
      versionId: r.versionId,
    }));

    // 5. Commit assets + asset_versions + jobs atomically.
    const committedResult: {
      cancelled: boolean;
      libraryAssets: Array<{ assetId: string; versionId: string; sha256: string }>;
    } = await deps.db.transaction(async (tx) => {
      const currentRows = await tx
        .select({ state: jobs.state, claimToken: jobs.claimToken })
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)))
        .for('update')
        .limit(1);

      if (currentRows.length === 0 || currentRows[0].claimToken !== claimToken) {
        throw new Error('CLAIM_TOKEN_LOST');
      }
      if (currentRows[0].state === 'cancelling' || currentRows[0].state === 'cancelled' || abortController.signal.aborted) {
        const cancelNow = new Date();
        await tx
          .update(jobs)
          .set(
            asUpdate(jobs, {
              state: 'cancelled',
              stage: 'cancelled',
              savePending: false,
              terminalAt: cancelNow,
              updatedAt: cancelNow,
            }),
          )
          .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.claimToken, claimToken)));
        return { cancelled: true, libraryAssets: [] };
      }

      const commitNow = new Date();
      const libraryAssets: Array<{ assetId: string; versionId: string; sha256: string }> = [];

      for (const [index, item] of preparedOutputs.entries()) {
        let assetId: string | undefined = placements[index].assetId;
        const found = await tx
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.id, assetId), eq(assets.workspaceId, workspaceId)))
          .for('update')
          .limit(1);
        if (found.length === 0) {
          // A requested asset deleted meanwhile gets a new one; the file keeps the path it was written to.
          if (index === 0 && spec.assetId) assetId = deterministicUuid(`${jobId}:asset:${index}`);
          await tx.insert(assets).values(
            asInsert(assets, {
              id: assetId,
              workspaceId,
              name: preparedOutputs.length > 1 ? `${spec.assetName} (${index + 1})` : spec.assetName,
              modality: item.probed.modality,
              trashed: false,
              trashedAt: null,
              createdAt: commitNow,
              updatedAt: commitNow,
            }),
          );
        }

        const versionId = placements[index].versionId;
        await tx.insert(assetVersions).values(
          asInsert(assetVersions, {
            id: versionId,
            workspaceId,
            assetId,
            source: 'generated',
            filename: `media.${item.probed.extension}`,
            displayName: spec.assetName,
            sha256: item.sha256,
            sizeBytes: item.sizeBytes,
            mimeType: item.probed.mimeType,
            width: item.probed.width ?? null,
            height: item.probed.height ?? null,
            durationSec: item.probed.durationSec ?? null,
            prompt: spec.prompt,
            model: `opendesign:${spec.modelId}`,
            parameters: spec.parameters,
            references: referencesJson,
            parentVersionId: index === 0 ? spec.parentVersionId ?? null : null,
            jobId,
            providerResult: pollResult?.metadata ?? null,
            ...locationColumns(locations[index]),
            createdAt: commitNow,
          }),
        );

        await tx
          .update(assets)
          .set(asUpdate(assets, { currentVersionId: versionId, updatedAt: commitNow }))
          .where(and(eq(assets.id, assetId), eq(assets.workspaceId, workspaceId)));

        libraryAssets.push({ assetId, versionId, sha256: item.sha256 });
      }

      const resultJson = {
        remoteId,
        libraryAssets,
        ...(pollResult?.metadata ? { providerResult: pollResult.metadata } : {}),
      };

      await tx
        .update(jobs)
        .set(
          asUpdate(jobs, {
            state: 'completed',
            stage: 'completed',
            progress: 100,
            savePending: false,
            failureStage: null,
            errorCode: null,
            errorMessage: null,
            resultJson,
            terminalAt: commitNow,
            updatedAt: commitNow,
          }),
        )
        .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.claimToken, claimToken)));

      return { cancelled: false, libraryAssets };
    });

    if (committedResult.cancelled) {
      // Nothing references the files written for this job; remove them from the library project.
      for (const [index, location] of locations.entries()) {
        await library.remove(workspaceId, location, placements[index].versionId).catch(() => {});
      }
      await publishProgress('cancelled', 'cancelled', 0);
      emitMediaResult('cancelled', 0);
      return { jobId, state: 'cancelled' };
    }

    const finalPayload = {
      remoteId,
      libraryAssets: committedResult.libraryAssets,
    };
    await publishProgress('completed', 'completed', 100, { resultJson: finalPayload });
    emitMediaResult('completed', committedResult.libraryAssets.length);
    return { jobId, state: 'completed', ...finalPayload };
  } catch (error) {
    if (claimedJob && !terminalHandled) {
      const isCancelled =
        abortController.signal.aborted || (error instanceof Error && error.message === 'COMMAND_CANCELLED');
      const now = new Date();
      if (isCancelled) {
        try {
          await deps.db
            .update(jobs)
            .set(
              asUpdate(jobs, {
                state: 'cancelled',
                stage: 'cancelled',
                savePending: false,
                failureStage: null,
                terminalAt: now,
                updatedAt: now,
              }),
            )
            .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId), eq(jobs.claimToken, claimToken)));
        } catch {
          // Best-effort terminal persistence during cancellation.
        }
        await publishProgress('cancelled', 'cancelled', 0);
        emitMediaResult('cancelled', 0);
      } else {
        const rawCode =
          !isCloudError(error) && error instanceof Error
            ? (error as Error & { code?: unknown }).code
            : undefined;
        const gatewayCode =
          typeof rawCode === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(rawCode) ? rawCode : null;
        const errorCode = isCloudError(error) ? error.code : (gatewayCode ?? 'MEDIA_GENERATE_FAILED');
        const errorMessage = error instanceof Error ? error.message : 'Media generation failed';
        let finalizedState: 'failed' | 'cancelled' | null = null;
        try {
          const updatedFailed = await deps.db
            .update(jobs)
            .set(
              asUpdate(jobs, {
                state: 'failed',
                stage: 'failed',
                failureStage: savePending ? 'saving' : 'generate',
                savePending,
                errorCode,
                errorMessage,
                terminalAt: now,
                updatedAt: now,
              }),
            )
            .where(
              and(
                eq(jobs.id, jobId),
                eq(jobs.workspaceId, workspaceId),
                eq(jobs.claimToken, claimToken),
                eq(jobs.state, 'running'),
              ),
            )
            .returning();
          if (updatedFailed.length > 0) {
            finalizedState = 'failed';
          } else {
            const updatedCancelled = await deps.db
              .update(jobs)
              .set(
                asUpdate(jobs, {
                  state: 'cancelled',
                  stage: 'cancelled',
                  savePending: false,
                  terminalAt: now,
                  updatedAt: now,
                }),
              )
              .where(
                and(
                  eq(jobs.id, jobId),
                  eq(jobs.workspaceId, workspaceId),
                  eq(jobs.claimToken, claimToken),
                  eq(jobs.state, 'cancelling'),
                ),
              )
              .returning();
            if (updatedCancelled.length > 0) {
              finalizedState = 'cancelled';
            }
          }
        } catch {
          // Best-effort terminal persistence during failure handling.
        }
        if (finalizedState === 'cancelled') {
          await publishProgress('cancelled', 'cancelled', 0);
          emitMediaResult('cancelled', 0);
          return { jobId, state: 'cancelled' };
        }
        if (finalizedState === 'failed') {
          await publishProgress('failed', 'failed', 0, {
            errorCode,
            errorMessage,
            remoteTerminal: false,
          });
          emitMediaResult('failed', 0);
        }
      }
    }
    throw error;
  } finally {
    if (unsubscribeCancel) {
      await unsubscribeCancel().catch(() => {});
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
