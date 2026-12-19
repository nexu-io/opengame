import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import type { Database } from '../../src/db/client.ts';
import { jobs } from '../../src/db/schema/jobs.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { jobChannel } from '../../src/infra/redis.ts';
import {
  classifyGatewayError,
  GatewayError,
} from '../../src/services/model-gateway.ts';
import {
  OpenDesignModelGateway,
  parseGatewayRetryAfterMs,
} from '../../src/services/opendesign-adapter.ts';
import {
  createMediaDownloadSemaphore,
  InMemoryMediaQueueCoordinationStore,
  processMediaGenerateJob,
  type PlatformModelGateway,
} from '../../src/workers/media-generate.ts';
import {
  CONCURRENCY_GATE_ERROR_CODES,
  CONCURRENCY_LIMIT_ERROR_RE,
} from '../../shared/monetization-gate.ts';
import { SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE } from '../../shared/super-agent.ts';
import {
  renderPrometheusMetrics,
  resetMetricsForTests,
  runWithBullMqJobDuration,
} from '../../src/observability/metrics.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';

const WID = '11111111-1111-4111-8111-111111111111';
const JID = '44444444-4444-4444-8444-444444444444';
const AID = '77777777-7777-4777-8777-777777777777';
const VID = '88888888-8888-4888-8888-888888888888';

const SILENT_LOGGER = createLogger({ level: 'error', sink: () => {} });

interface MutableJobRow {
  id: string;
  workspaceId: string;
  projectId: string | null;
  state: 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';
  stage: string | null;
  progress: number;
  claimToken: string | null;
  workerId: string | null;
  remoteId: string | null;
  remoteTerminal: boolean;
  savePending: boolean;
  failureStage: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  inputPayload: Record<string, unknown>;
  resultJson: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
  deadlineAt: Date | null;
  startedAt: Date | null;
  terminalAt: Date | null;
}

function createStatefulJobDb(options: {
  row: MutableJobRow;
  refRows?: unknown[];
  concurrentCancelBeforeRequeue?: boolean;
}) {
  const row = options.row;
  let sawClaim = false;
  let triggeredCancelRace = false;

  const makeSelect = () => {
    let resolved: unknown[] | null = null;
    const resolve = () => {
      if (resolved === null) {
        if (options.refRows && options.refRows.length > 0 && row.stage === 'uploading_refs') {
          resolved = options.refRows;
        } else {
          resolved = [{ ...row }];
        }
      }
      return resolved;
    };
    const chain = Object.assign(Promise.resolve().then(resolve), {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      for: () => chain,
    });
    return chain;
  };

  const exec: Record<string, unknown> = {
    select: () => makeSelect(),
    execute: async () => [],
    insert: () => ({
      values(values: unknown) {
        const result = Promise.resolve([values]);
        const chain = Object.assign(result, {
          onConflictDoUpdate: () => chain,
          returning: () => result,
        });
        return chain;
      },
    }),
    update: (table: unknown) => ({
      set(values: unknown) {
        const patch = values as Record<string, unknown>;
        const apply = (): unknown[] => {
          if (table !== jobs) return [{ id: row.id }];
          // Initial atomic claim: WHERE state = 'queued'
          if (patch.stage === 'claiming' && typeof patch.claimToken === 'string') {
            if (row.state !== 'queued') return [];
            sawClaim = true;
            Object.assign(row, patch);
            return [{ ...row }];
          }
          // Cooperative busy requeue CAS: WHERE state = 'running' AND claim_token = claimToken
          if (patch.state === 'queued' && patch.stage === 'queued_busy') {
            if (options.concurrentCancelBeforeRequeue && sawClaim && !triggeredCancelRace) {
              triggeredCancelRace = true;
              row.state = 'cancelling';
              row.stage = 'cancelling';
            }
            if (row.state !== 'running') return [];
            Object.assign(row, patch);
            return [{ id: row.id }];
          }
          // Concurrent cancel finalization CAS: WHERE state = 'cancelling' AND claim_token = claimToken
          if (patch.state === 'cancelled' && patch.stage === 'cancelled') {
            if (row.state !== 'cancelling' && row.state !== 'running') return [];
            Object.assign(row, patch);
            return [{ id: row.id }];
          }
          Object.assign(row, patch);
          return [{ ...row }];
        };
        let memo: unknown[] | null = null;
        const run = () => {
          if (memo === null) memo = apply();
          return memo;
        };
        const result = Promise.resolve().then(run);
        const chain = Object.assign(result, {
          where: () => chain,
          returning: () => result,
        });
        return chain;
      },
    }),
    transaction: async <T>(fn: (tx: Database) => Promise<T>): Promise<T> => fn(exec as unknown as Database),
  };

  return exec as unknown as Database;
}

function makeJobRow(overrides: Partial<MutableJobRow> = {}): MutableJobRow {
  const now = new Date();
  return {
    id: JID,
    workspaceId: WID,
    projectId: null,
    state: 'queued',
    stage: 'queued',
    progress: 0,
    claimToken: null,
    workerId: null,
    remoteId: null,
    remoteTerminal: false,
    savePending: false,
    failureStage: null,
    errorCode: null,
    errorMessage: null,
    inputPayload: {
      modality: 'video',
      mode: 'text-to-video',
      modelId: 'happywan-lite',
      prompt: 'Cinematic cyberpunk alley rain shot',
      parameters: {},
      assetName: 'Shot 5',
      caller: 'own_agent',
      appUserId: 'user-plan-free',
    },
    resultJson: null,
    createdAt: now,
    updatedAt: now,
    deadlineAt: null,
    startedAt: null,
    terminalAt: null,
    ...overrides,
  };
}

describe('cloud media concurrency queueing & zero-double-billing invariants', () => {
  it('requeues pre-submit 429 concurrency limits without failing, caches uploaded reference IDs across requeues, and tracks terminal settlement once', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-concurrency-presubmit-'));
    try {
      const pngBytes = await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 20, g: 100, b: 180, alpha: 1 } },
      }).png().toBuffer();

      const library = new FakeLibraryFileStore();
      const refLoc = await library.put({
        workspaceId: WID,
        assetId: AID,
        versionId: VID,
        filename: 'ref.png',
        contentType: 'image/png',
        body: pngBytes,
      });

      let uploadCalls = 0;
      const submittedKeys: string[] = [];
      let shouldThrottleSubmit = true;

      const gateway: PlatformModelGateway = {
        providerId: 'opendesign',
        async listMediaModels() { return []; },
        async uploadReference(_ctx, input) {
          uploadCalls += 1;
          assert.equal(input.bytes.byteLength, pngBytes.byteLength);
          return { remoteAssetId: 'amr_uploaded_ref_1', mimeType: input.mimeType };
        },
        async submitTask(ctx, input) {
          submittedKeys.push(ctx.idempotencyKey ?? '');
          assert.equal(input.requireSignupGrant, true, 'both attempts must use signup grant funding only');
          assert.equal(input.inputs[0]?.remoteAssetId, 'amr_uploaded_ref_1');
          if (shouldThrottleSubmit) {
            throw new GatewayError('tier_limit_exceeded', 'Concurrent plan slots full', {
              status: 429,
              upstreamCode: 'tier_limit_exceeded',
              retryable: true,
              retryAfterMs: 6_000,
            });
          }
          return { remoteTaskId: 'amr_video_task_ok' };
        },
        async pollTask() {
          return {
            remoteTaskId: 'amr_video_task_ok',
            status: 'succeeded',
            outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
          };
        },
        async downloadOutput() { throw new Error('inlineBytes used'); },
      };

      const refSha = createHash('sha256').update(pngBytes).digest('hex');
      const row = makeJobRow({
        inputPayload: {
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'nano-banana-3-lite',
          prompt: 'Hero frame edit',
          requireSignupGrant: true,
          parameters: {},
          assetName: 'Hero Frame',
          references: [
            {
              assetId: AID,
              versionId: VID,
              sha256: refSha,
              mimeType: 'image/png',
              role: 'reference',
              location: refLoc,
            },
          ],
        },
      });
      const db = createStatefulJobDb({
        row,
        refRows: [
          {
            assetId: AID,
            versionId: VID,
            modality: 'image',
            mimeType: 'image/png',
            shelfProjectId: refLoc.projectId,
            shelfPath: refLoc.path,
            shelfEtag: refLoc.etag,
            s3Key: null,
          },
        ],
      });

      const fakeStorage = {
        putObject: async () => {},
        getObjectBuffer: async () => pngBytes,
      };
      const delayCalls: number[] = [];
      const progressEvents: Array<Record<string, unknown>> = [];
      const tracked: Array<Record<string, unknown>> = [];

      const firstWake = await processMediaGenerateJob(
        {
          db,
          storage: fakeStorage as never,
          library,
          eventBus: {
            publish: async (channel, payload) => {
              if (channel === jobChannel(JID)) progressEvents.push(payload as Record<string, unknown>);
              return 1;
            },
            subscribe: async () => async () => {},
          },
          logger: SILENT_LOGGER,
          workerId: 'worker-media-1',
          gateway,
          pollIntervalMs: 1,
          tmpBaseDir: tmpRoot,
          jitterUnit: () => 0,
          delayJob: async (ms) => { delayCalls.push(ms); },
          cloudTracking: {
            isEnabled: () => true,
            trackGenerationFinished: (_actor: unknown, props: Record<string, unknown>) => {
              tracked.push(props);
              return true;
            },
          } as never,
          probeMedia: async () => ({
            modality: 'image',
            mimeType: 'image/png',
            extension: 'png',
            sizeBytes: pngBytes.byteLength,
            width: 16,
            height: 16,
          }),
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );

      assert.equal(firstWake.state, 'requeued');
      assert.equal(firstWake.queueReason, 'concurrency_limit');
      assert.equal(row.state, 'queued');
      assert.equal(row.stage, 'queued_busy');
      assert.equal(row.inputPayload.__busyQueueReason, 'concurrency_limit');
      assert.equal(row.inputPayload.__submitIdempotencyKey, JID, 'pre-submit requeue must preserve original Idempotency-Key');
      assert.equal(uploadCalls, 1, 'reference uploaded once during first attempt');
      assert.equal(delayCalls.length, 1);
      assert.equal(delayCalls[0], 6_000);
      assert.equal(tracked.length, 0, 'cooperative requeue must emit zero premature failure telemetry');
      assert.ok(
        progressEvents.some(e => e.state === 'queued' && e.stage === 'queued_busy' && e.queueReason === 'concurrency_limit'),
        'progress stream announces concurrency_limit queue state',
      );

      // Second wakeup after slot frees up: must reuse cached remoteAssetId without re-uploading 20MB reference.
      shouldThrottleSubmit = false;
      const secondWake = await processMediaGenerateJob(
        {
          db,
          storage: fakeStorage as never,
          library,
          eventBus: {
            publish: async (channel, payload) => {
              if (channel === jobChannel(JID)) progressEvents.push(payload as Record<string, unknown>);
              return 1;
            },
            subscribe: async () => async () => {},
          },
          logger: SILENT_LOGGER,
          workerId: 'worker-media-1',
          gateway,
          pollIntervalMs: 1,
          tmpBaseDir: tmpRoot,
          jitterUnit: () => 0,
          delayJob: async (ms) => { delayCalls.push(ms); },
          cloudTracking: {
            isEnabled: () => true,
            trackGenerationFinished: (_actor: unknown, props: Record<string, unknown>) => {
              tracked.push(props);
              return true;
            },
          } as never,
          probeMedia: async () => ({
            modality: 'image',
            mimeType: 'image/png',
            extension: 'png',
            sizeBytes: pngBytes.byteLength,
            width: 16,
            height: 16,
          }),
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );

      assert.equal(secondWake.state, 'completed');
      assert.equal(uploadCalls, 1, 'reference upload must NOT be duplicated on requeue wakeup');
      assert.deepEqual(submittedKeys, [JID, JID]);
      assert.equal(tracked.length, 1);
      assert.equal(tracked[0]?.outcome, 'success');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('requeues AMR two-hop async remote-terminal unpaid concurrency rejections by clearing remoteId and rotating submitIdempotencyKey', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-concurrency-twohop-'));
    try {
      const pngBytes = await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 90, g: 40, b: 140, alpha: 1 } },
      }).png().toBuffer();

      const submittedKeys: string[] = [];
      let attempt = 0;

      const gateway: PlatformModelGateway = {
        providerId: 'opendesign',
        async listMediaModels() { return []; },
        async uploadReference() { throw new Error('no references'); },
        async submitTask(ctx, input) {
          attempt += 1;
          submittedKeys.push(ctx.idempotencyKey ?? '');
          assert.equal(input.requireSignupGrant, true, 'both attempts must use signup grant funding only');
          return { remoteTaskId: `amr_async_task_${attempt}` };
        },
        async pollTask(_ctx, { remoteTaskId }) {
          if (remoteTaskId === 'amr_async_task_1') {
            return {
              remoteTaskId,
              status: 'failed',
              error: {
                code: 'tier_limit_exceeded',
                upstreamCode: 'video_concurrency_limit_exceeded',
                message: 'Workspace concurrent video limit exceeded (unbilled)',
                retryable: true,
              },
            };
          }
          return {
            remoteTaskId,
            status: 'succeeded',
            outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
          };
        },
        async downloadOutput() { throw new Error('inlineBytes used'); },
      };

      const row = makeJobRow();
      row.inputPayload.requireSignupGrant = true;
      const db = createStatefulJobDb({ row });
      const delayCalls: number[] = [];
      const tracked: Array<Record<string, unknown>> = [];

      const runOnce = () =>
        processMediaGenerateJob(
          {
            db,
            storage: { putObject: async () => {} } as never,
            library: new FakeLibraryFileStore(),
            eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
            logger: SILENT_LOGGER,
            workerId: 'worker-media-2',
            gateway,
            pollIntervalMs: 1,
            tmpBaseDir: tmpRoot,
            busyBaseDelayMs: 5_000,
            jitterUnit: () => 0,
            delayJob: async (ms) => { delayCalls.push(ms); },
            cloudTracking: {
              isEnabled: () => true,
              trackGenerationFinished: (_actor: unknown, props: Record<string, unknown>) => {
                tracked.push(props);
                return true;
              },
            } as never,
            probeMedia: async () => ({
              modality: 'image',
              mimeType: 'image/png',
              extension: 'png',
              sizeBytes: pngBytes.byteLength,
              width: 16,
              height: 16,
            }),
          },
          'generate_media',
          { jobId: JID, workspaceId: WID },
        );

      const first = await runOnce();
      assert.equal(first.state, 'requeued');
      assert.equal(first.queueReason, 'concurrency_limit');
      assert.equal(row.remoteId, null, 'terminal unbilled remote task ID must be cleared before requeue');
      assert.notEqual(row.inputPayload.__submitIdempotencyKey, JID, 'rotated Idempotency-Key avoids AMR replaying the dead task');
      assert.equal(tracked.length, 0);

      const second = await runOnce();
      assert.equal(second.state, 'completed');
      assert.equal(submittedKeys.length, 2);
      assert.equal(submittedKeys[0], JID);
      assert.notEqual(submittedKeys[1], JID);
      assert.equal(tracked.length, 1);
      assert.equal(tracked[0]?.outcome, 'success');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces zero duplicate submissions and zero requeues on outcomeUnknown, timeouts, hard plan/balance gates, model_limit_exceeded, Retry-After > 60s, and save/resume jobs', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-money-guards-'));
    try {
      const nonQueueableSubmitErrors: Array<{ label: string; error: Error }> = [
        {
          label: 'outcomeUnknown dropped socket',
          error: new GatewayError('request_state_unknown', 'Socket closed after write', {
            status: 502,
            outcomeUnknown: true,
            retryable: false,
          }),
        },
        {
          label: 'upstream 504 timeout',
          error: new GatewayError('upstream_timeout', 'Gateway timed out', {
            status: 504,
            retryable: true,
          }),
        },
        {
          label: 'DOMException TimeoutError',
          error: Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
        },
        {
          label: 'hard plan model exclusion',
          error: new GatewayError('tier_model_not_entitled', 'Model requires Plus plan', {
            status: 403,
            upstreamCode: 'tier_model_not_entitled',
            retryable: false,
          }),
        },
        {
          label: 'insufficient balance',
          error: new GatewayError('insufficient_balance', 'Insufficient credits', {
            status: 402,
            upstreamCode: 'insufficient_balance',
            retryable: false,
          }),
        },
        {
          label: 'multi-hour rolling model quota window on HTTP 429',
          error: new GatewayError('model_limit_exceeded', '5h rolling window exhausted', {
            status: 429,
            upstreamCode: 'model_limit_exceeded',
            retryable: false,
          }),
        },
        {
          label: 'excessive Retry-After > 60s',
          error: new GatewayError('rate_limited', 'Cooldown 90s', {
            status: 429,
            upstreamCode: 'rate_limited',
            retryable: true,
            retryAfterMs: 90_000,
          }),
        },
      ];

      for (const scenario of nonQueueableSubmitErrors) {
        let submitCalls = 0;
        let delayCalls = 0;
        const row = makeJobRow();
        const db = createStatefulJobDb({ row });
        const gateway: PlatformModelGateway = {
          providerId: 'opendesign',
          async listMediaModels() { return []; },
          async uploadReference() { throw new Error('unused'); },
          async submitTask() {
            submitCalls += 1;
            throw scenario.error;
          },
          async pollTask() { throw new Error('must not poll'); },
          async downloadOutput() { throw new Error('must not download'); },
        };

        await assert.rejects(
          processMediaGenerateJob(
            {
              db,
              storage: {} as never,
              library: new FakeLibraryFileStore(),
              eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
              logger: SILENT_LOGGER,
              workerId: 'worker-money-guard',
              gateway,
              pollIntervalMs: 1,
              tmpBaseDir: tmpRoot,
              delayJob: async () => { delayCalls += 1; },
            },
            'generate_media',
            { jobId: JID, workspaceId: WID },
          ),
          `scenario "${scenario.label}" must fail fast instead of queueing`,
        );

        assert.equal(submitCalls, 1, `${scenario.label}: submitTask called exactly once`);
        assert.equal(delayCalls, 0, `${scenario.label}: delayJob must be called 0 times`);
        assert.equal(row.state, 'failed', `${scenario.label}: row settles directly to failed`);
      }

      // Remote poll with outcomeUnknown:true or model_limit_exceeded must ALSO fail fast with 0 delayJob & 0 extra submitTask.
      for (const pollError of [
        { code: 'tier_limit_exceeded', message: 'Ambiguous poll failure', outcomeUnknown: true },
        { code: 'model_limit_exceeded', upstreamCode: 'model_limit_exceeded', message: '5h window reached' },
        { code: 'tier_model_not_entitled', upstreamCode: 'tier_model_not_entitled', message: 'Plan excluded' },
      ]) {
        let submitCalls = 0;
        let delayCalls = 0;
        const row = makeJobRow();
        const db = createStatefulJobDb({ row });
        const gateway: PlatformModelGateway = {
          providerId: 'opendesign',
          async listMediaModels() { return []; },
          async uploadReference() { throw new Error('unused'); },
          async submitTask() {
            submitCalls += 1;
            return { remoteTaskId: 'amr_poll_guard_1' };
          },
          async pollTask() {
            return {
              remoteTaskId: 'amr_poll_guard_1',
              status: 'failed',
              error: pollError,
            };
          },
          async downloadOutput() { throw new Error('unused'); },
        };

        await assert.rejects(
          processMediaGenerateJob(
            {
              db,
              storage: {} as never,
              library: new FakeLibraryFileStore(),
              eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
              logger: SILENT_LOGGER,
              workerId: 'worker-poll-guard',
              gateway,
              pollIntervalMs: 1,
              tmpBaseDir: tmpRoot,
              delayJob: async () => { delayCalls += 1; },
            },
            'generate_media',
            { jobId: JID, workspaceId: WID },
          ),
        );
        assert.equal(submitCalls, 1);
        assert.equal(delayCalls, 0, `poll error ${pollError.code} (outcomeUnknown=${Boolean(pollError.outcomeUnknown)}) must never requeue`);
      }

      // resume_generation & retry_save_generation must invoke submitTask 0 times and delayJob 0 times even on busy poll error.
      for (const jobKind of ['resume_generation', 'retry_save_generation'] as const) {
        let submitCalls = 0;
        let delayCalls = 0;
        const row = makeJobRow({
          remoteId: 'existing_paid_remote_id',
          savePending: jobKind === 'retry_save_generation',
        });
        const db = createStatefulJobDb({ row });
        const gateway: PlatformModelGateway = {
          providerId: 'opendesign',
          async listMediaModels() { return []; },
          async uploadReference() { throw new Error('unused'); },
          async submitTask() {
            submitCalls += 1;
            return { remoteTaskId: 'unexpected_resubmit' };
          },
          async pollTask() {
            return {
              remoteTaskId: 'existing_paid_remote_id',
              status: 'failed',
              error: { code: 'tier_limit_exceeded', upstreamCode: 'tier_limit_exceeded', message: 'Busy' },
            };
          },
          async downloadOutput() { throw new Error('unused'); },
        };

        await assert.rejects(
          processMediaGenerateJob(
            {
              db,
              storage: {} as never,
              library: new FakeLibraryFileStore(),
              eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
              logger: SILENT_LOGGER,
              workerId: 'worker-resume-guard',
              gateway,
              pollIntervalMs: 1,
              tmpBaseDir: tmpRoot,
              delayJob: async () => { delayCalls += 1; },
            },
            jobKind,
            jobKind === 'resume_generation'
              ? { jobId: JID, workspaceId: WID, remoteId: 'existing_paid_remote_id' }
              : { jobId: JID, workspaceId: WID },
          ),
        );
        assert.equal(submitCalls, 0, `${jobKind} must call submitTask 0 times`);
        assert.equal(delayCalls, 0, `${jobKind} must call delayJob 0 times`);
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('honors concurrent user cancellation without resurrecting the job and rolls back cleanly if delayJob throws', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-cancel-race-'));
    try {
      const busyGateway: PlatformModelGateway = {
        providerId: 'opendesign',
        async listMediaModels() { return []; },
        async uploadReference() { throw new Error('unused'); },
        async submitTask() {
          throw new GatewayError('tier_limit_exceeded', 'Concurrency full', {
            status: 429,
            upstreamCode: 'tier_limit_exceeded',
            retryable: true,
          });
        },
        async pollTask() { throw new Error('unused'); },
        async downloadOutput() { throw new Error('unused'); },
      };

      // 1. User cancels concurrently while submitTask hits 429 -> CAS settles to cancelled, 0 delayJob calls, 0 failure events.
      const cancelRow = makeJobRow();
      const cancelDb = createStatefulJobDb({ row: cancelRow, concurrentCancelBeforeRequeue: true });
      let delayCalls = 0;
      const trackedCancel: Array<Record<string, unknown>> = [];
      const cancelResult = await processMediaGenerateJob(
        {
          db: cancelDb,
          storage: {} as never,
          library: new FakeLibraryFileStore(),
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'worker-cancel-race',
          gateway: busyGateway,
          pollIntervalMs: 1,
          tmpBaseDir: tmpRoot,
          delayJob: async () => { delayCalls += 1; },
          cloudTracking: {
            isEnabled: () => true,
            trackGenerationFinished: (_actor: unknown, props: Record<string, unknown>) => {
              trackedCancel.push(props);
              return true;
            },
          } as never,
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );

      assert.equal(cancelResult.state, 'cancelled');
      assert.equal(cancelRow.state, 'cancelled');
      assert.equal(delayCalls, 0, 'cancelled job must never be delayed back into BullMQ');
      assert.equal(trackedCancel.length, 1);
      assert.equal(trackedCancel[0]?.outcome, 'cancelled');

      // 2. Delayed wakeup after user already cancelled in queued_busy -> skipped cleanly with 0 submitTask calls.
      let postCancelSubmitCalls = 0;
      const skippedRes = await processMediaGenerateJob(
        {
          db: cancelDb,
          storage: {} as never,
          library: new FakeLibraryFileStore(),
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'worker-cancel-race',
          gateway: {
            ...busyGateway,
            async submitTask() {
              postCancelSubmitCalls += 1;
              return { remoteTaskId: 'must_not_happen' };
            },
          },
          pollIntervalMs: 1,
          tmpBaseDir: tmpRoot,
          delayJob: async () => { delayCalls += 1; },
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );
      assert.equal(skippedRes.skipped, true);
      assert.equal(postCancelSubmitCalls, 0);

      // 3. Redis/BullMQ failure inside delayJob -> reclaims row and fails deterministically instead of stranding state='queued'.
      const rollbackRow = makeJobRow();
      const rollbackDb = createStatefulJobDb({ row: rollbackRow });
      await assert.rejects(
        processMediaGenerateJob(
          {
            db: rollbackDb,
            storage: {} as never,
            library: new FakeLibraryFileStore(),
            eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
            logger: SILENT_LOGGER,
            workerId: 'worker-rollback',
            gateway: busyGateway,
            pollIntervalMs: 1,
            tmpBaseDir: tmpRoot,
            delayJob: async () => {
              throw new Error('Redis connection lost during moveToDelayed');
            },
          },
          'generate_media',
          { jobId: JID, workspaceId: WID },
        ),
        /Concurrent|Concurrency full/,
      );
      assert.equal(rollbackRow.state, 'failed', 'failed delayJob must roll back to terminal failed instead of orphaned queued state');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('parses Retry-After headers/bodies and preserves model_limit_exceeded on HTTP 429 in OpenDesignModelGateway', async () => {
    assert.equal(parseGatewayRetryAfterMs('12'), 12_000);
    assert.equal(parseGatewayRetryAfterMs('0'), undefined);
    const fixedNow = Date.parse('2026-12-17T12:00:00Z');
    assert.equal(parseGatewayRetryAfterMs('Thu, 17 Dec 2026 12:00:15 GMT', fixedNow), 15_000);

    const rollingWindowErr = classifyGatewayError({
      rawCode: 'model_limit_exceeded',
      status: 429,
      retryable: false,
    });
    assert.equal(rollingWindowErr.code, 'model_limit_exceeded');

    const adapter = new OpenDesignModelGateway({
      apiUrl: 'https://api.opendesign.test',
      linkUrl: 'https://app.opendesign.test',
      internalToken: 'internal-secret',
      fetcher: (async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'tier_limit_exceeded',
              message: 'Workspace concurrency slots full',
              retryable: true,
            },
          }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': '9',
            },
          },
        )) as never,
    });

    await assert.rejects(
      adapter.submitTask(
        {
          workspaceId: WID,
          externalWorkspaceId: 'ws_ext_1',
          appUserId: 'user-1',
          idempotencyKey: JID,
        },
        {
          jobId: JID,
          modality: 'video',
          mode: 'text-to-video',
          modelId: 'happywan-lite',
          prompt: 'Ocean sunset',
          parameters: {},
          inputs: [],
        },
      ),
      (err: unknown) => {
        assert.ok(err instanceof GatewayError);
        assert.equal(err.code, 'tier_limit_exceeded');
        assert.equal(err.retryAfterMs, 9_000);
        return true;
      },
    );
  });

  it('isolates the three clocks (Phase 1 slot wait -> Phase 2 provider_concurrency_exceeded server_busy -> Phase 3 cooperative polling) and locks queue_ms to pre-submit wait', async () => {
    assert.equal(CONCURRENCY_GATE_ERROR_CODES.has('provider_concurrency_exceeded'), false);
    assert.equal(CONCURRENCY_LIMIT_ERROR_RE.test('provider_concurrency_exceeded'), false);
    assert.equal(SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE.test('provider_concurrency_exceeded'), false);

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-three-clocks-'));
    try {
      const pngBytes = await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 40, g: 160, b: 120, alpha: 1 } },
      }).png().toBuffer();

      const coordination = new InMemoryMediaQueueCoordinationStore();
      let phase: 'plan_full' | 'supplier_busy' | 'accepted' = 'plan_full';
      let pollTick = 0;
      let promotedCount = 0;
      const delayCalls: number[] = [];
      const progressEvents: Array<Record<string, unknown>> = [];
      const tracked: Array<Record<string, unknown>> = [];

      const gateway: PlatformModelGateway = {
        providerId: 'opendesign',
        async listMediaModels() { return []; },
        async uploadReference() { throw new Error('no references'); },
        async submitTask() {
          if (phase === 'plan_full') {
            throw new GatewayError('video_concurrency_limit_exceeded', 'Plan video slots full', {
              status: 429,
              upstreamCode: 'video_concurrency_limit_exceeded',
              retryable: true,
            });
          }
          if (phase === 'supplier_busy') {
            throw new GatewayError('provider_concurrency_exceeded', 'Upstream supplier saturated', {
              status: 503,
              upstreamCode: 'provider_concurrency_exceeded',
              retryable: true,
            });
          }
          return { remoteTaskId: 'amr_coop_poll_1' };
        },
        async pollTask() {
          pollTick += 1;
          if (pollTick < 3) {
            return { remoteTaskId: 'amr_coop_poll_1', status: 'running' };
          }
          return {
            remoteTaskId: 'amr_coop_poll_1',
            status: 'succeeded',
            outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
          };
        },
        async downloadOutput() { throw new Error('inlineBytes used'); },
      };

      // Job was created 25 minutes ago (well past Phase 2's 10m server_busy window, within Phase 1's 75m video cap).
      const created25mAgo = new Date(Date.now() - 25 * 60_000);
      const row = makeJobRow({ createdAt: created25mAgo, updatedAt: created25mAgo });
      const db = createStatefulJobDb({ row });

      const runStep = () =>
        processMediaGenerateJob(
          {
            db,
            storage: { putObject: async () => {} } as never,
            library: new FakeLibraryFileStore(),
            eventBus: {
              publish: async (ch, payload) => {
                if (ch === jobChannel(JID)) progressEvents.push(payload as Record<string, unknown>);
                return 1;
              },
              subscribe: async () => async () => {},
            },
            logger: SILENT_LOGGER,
            workerId: 'worker-three-clocks',
            gateway,
            coordination,
            pollIntervalMs: 4_000,
            tmpBaseDir: tmpRoot,
            jitterUnit: () => 0.5,
            promoteToInFlightPriority: async () => { promotedCount += 1; },
            delayJob: async (ms) => { delayCalls.push(ms); },
            cloudTracking: {
              isEnabled: () => true,
              trackGenerationFinished: (_actor: unknown, props: Record<string, unknown>) => {
                tracked.push(props);
                return true;
              },
            } as never,
            probeMedia: async () => ({
              modality: 'image',
              mimeType: 'image/png',
              extension: 'png',
              sizeBytes: pngBytes.byteLength,
              width: 16,
              height: 16,
            }),
          },
          'generate_media',
          { jobId: JID, workspaceId: WID },
        );

      // 1. Phase 1 slot wait at t=25m: succeeds without consuming Phase 2 busyRequeueCount or serverBusyBudgetMs!
      const step1 = await runStep();
      assert.equal(step1.state, 'requeued');
      assert.equal(step1.queueReason, 'concurrency_limit');
      assert.equal(row.inputPayload.__busyRequeueCount, 0, 'Phase 1 must NOT consume Phase 2 retry count');
      assert.equal(row.inputPayload.__serverBusyBudgetMs, 0, 'Phase 1 must NOT consume Phase 2 time budget');
      assert.equal(row.startedAt, null, 'Phase 1 requeue resets startedAt to null');
      assert.ok((await coordination.getConcurrencyCooldownUntil(WID, 'video')) !== null, '12s cooldown armed');

      // 2. Expire 12s cooldown and hit HTTP 503 `provider_concurrency_exceeded`: must STILL requeue under Phase 2
      //    `server_busy` even though total elapsed since createdAt is 25m (> 10m), because Phase 2 budget starts at 0!
      await coordination.clearConcurrencyCooldown(WID, 'video');
      phase = 'supplier_busy';
      const step2 = await runStep();
      assert.equal(step2.state, 'requeued');
      assert.equal(step2.queueReason, 'server_busy');
      assert.equal(row.inputPayload.__busyRequeueCount, 1);
      assert.ok(Number(row.inputPayload.__serverBusyBudgetMs) > 0);
      assert.equal(row.startedAt, null);

      // 3. Upstream accepts task: promotes BullMQ priority to 0, polls once (`running`), releases claimToken=null
      //    while keeping state='running', and schedules 4s cooperative delayed poll!
      phase = 'accepted';
      const step3 = await runStep();
      assert.equal(step3.state, 'polling');
      assert.equal(promotedCount, 1, 'must promote BullMQ priority to 0 immediately upon remoteId persistence');
      assert.equal(row.state, 'running', 'sleeping Phase 3 job stays running so UI never flickers to queued');
      assert.equal(row.claimToken, null, 'worker claimToken released during 4s sleep');
      assert.equal(row.workerId, null);
      const startedAfterSubmit = (row as { startedAt: Date | null }).startedAt;
      assert.ok(startedAfterSubmit instanceof Date, 'startedAt locked on slot acquisition');
      const lockedStartedAtMs = startedAfterSubmit.getTime();

      // Simulate 2 minutes passing before final poll ticks so we prove queue_ms does NOT include Phase 3 generation!
      const simulatedPreSubmitStartedAt = new Date(created25mAgo.getTime() + 25 * 60_000);
      row.startedAt = simulatedPreSubmitStartedAt;
      assert.ok(Math.abs(lockedStartedAtMs - simulatedPreSubmitStartedAt.getTime()) < 5_000);

      // Re-arm cooldown to verify Phase 3 completion clears it.
      await coordination.setConcurrencyCooldown(WID, 'video', 12_000);

      // 4. Second poll tick (still `running` -> monotonic progress, startedAt preserved, yields again).
      const step4 = await runStep();
      assert.equal(step4.state, 'polling');
      assert.equal(row.startedAt?.getTime(), simulatedPreSubmitStartedAt.getTime(), 'poll wakeup preserves startedAt');
      assert.equal(row.claimToken, null);
      assert.ok(row.progress >= 35);

      // 5. Third poll tick (`succeeded` -> clears 12s cooldown, streams to Shelf, settles `completed`).
      const step5 = await runStep();
      assert.equal(step5.state, 'completed');
      assert.equal(row.state, 'completed');
      assert.equal(row.claimToken, null);
      assert.equal(await coordination.getConcurrencyCooldownUntil(WID, 'video'), null, 'remote completion clears 12s cooldown');
      assert.equal(tracked.length, 1);
      assert.equal(tracked[0]?.outcome, 'success');
      assert.equal(tracked[0]?.queue_ms, 25 * 60_000, 'queue_ms reflects only pre-submit wait, never Phase 3 poll duration');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('defers reference uploads behind the 12s pacing gate and fast-fails pre-upload on the 45s workspace+actor+model balance circuit-breaker without cross-workspace or free-model spillover', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-pacing-and-balance-'));
    try {
      const pngBytes = await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 200, g: 80, b: 40, alpha: 1 } },
      }).png().toBuffer();
      const refSha = createHash('sha256').update(pngBytes).digest('hex');
      const library = new FakeLibraryFileStore();
      const refLoc = await library.put({
        workspaceId: WID,
        assetId: AID,
        versionId: VID,
        filename: 'ref.png',
        contentType: 'image/png',
        body: pngBytes,
      });

      const coordination = new InMemoryMediaQueueCoordinationStore();
      let uploadCalls = 0;
      let submitCalls = 0;
      let nextSubmitBehavior: 'concurrency_429' | 'insufficient_balance' | 'ok' = 'concurrency_429';

      const gateway: PlatformModelGateway = {
        providerId: 'opendesign',
        async listMediaModels() { return []; },
        async uploadReference(_ctx, input) {
          uploadCalls += 1;
          return { remoteAssetId: `ref_asset_${uploadCalls}`, mimeType: input.mimeType } as never;
        },
        async submitTask() {
          submitCalls += 1;
          if (nextSubmitBehavior === 'concurrency_429') {
            throw new GatewayError('tier_limit_exceeded', 'Slots full', {
              status: 429,
              upstreamCode: 'tier_limit_exceeded',
              retryable: true,
            });
          }
          if (nextSubmitBehavior === 'insufficient_balance') {
            throw new GatewayError('insufficient_balance', 'Insufficient wallet balance', {
              status: 402,
              upstreamCode: 'insufficient_balance',
              retryable: false,
            });
          }
          return { remoteTaskId: `amr_ok_${submitCalls}` };
        },
        async pollTask(_ctx, { remoteTaskId }) {
          return {
            remoteTaskId,
            status: 'succeeded',
            outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
          };
        },
        async downloadOutput() { throw new Error('inlineBytes used'); },
      };

      const makeRefPayload = (overrides: Record<string, unknown> = {}) => ({
        modality: 'video',
        mode: 'text-to-video',
        modelId: 'magi-2',
        prompt: 'Motion shot with reference',
        parameters: {},
        assetName: 'Shot Ref',
        accountId: 'user-shared-1',
        appUserId: 'user-shared-1',
        billingRoute: 'platform',
        references: [
          {
            assetId: AID,
            versionId: VID,
            sha256: refSha,
            mimeType: 'image/png',
            role: 'first_frame',
            location: refLoc,
          },
        ],
        ...overrides,
      });

      const runJob = (row: MutableJobRow, targetWorkspaceId = WID) =>
        processMediaGenerateJob(
          {
            db: createStatefulJobDb({ row }),
            storage: { putObject: async () => {}, getObjectBuffer: async () => pngBytes } as never,
            library,
            eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
            logger: SILENT_LOGGER,
            workerId: 'worker-pace-balance',
            gateway,
            coordination,
            pollIntervalMs: 10,
            tmpBaseDir: tmpRoot,
            jitterUnit: () => 0.5,
            delayJob: async () => {},
            probeMedia: async () => ({
              modality: 'image',
              mimeType: 'image/png',
              extension: 'png',
              sizeBytes: pngBytes.byteLength,
              width: 16,
              height: 16,
            }),
          },
          'generate_media',
          { jobId: row.id, workspaceId: targetWorkspaceId },
        );

      // 1. Job #1 probes AMR, hits 429, and arms the 12s workspace+modality pacing gate.
      const job1 = makeJobRow({ id: '44444444-4444-4444-8444-000000000001', inputPayload: makeRefPayload() });
      const res1 = await runJob(job1);
      assert.equal(res1.state, 'requeued');
      assert.equal(uploadCalls, 1);
      assert.equal(submitCalls, 1);

      // 2. Job #2 enters while the 12s gate is active: MUST defer BEFORE reading Shelf or calling uploadReference!
      const libraryReadsBeforeJob2 = library.trace.filter(t => t.startsWith('read:')).length;
      const job2 = makeJobRow({ id: '44444444-4444-4444-8444-000000000002', inputPayload: makeRefPayload() });
      const res2 = await runJob(job2);
      assert.equal(res2.state, 'requeued');
      assert.equal(res2.queueReason, 'concurrency_limit');
      assert.equal(uploadCalls, 1, '12s pacing gate must make 0 reference upload calls');
      assert.equal(submitCalls, 1, '12s pacing gate must make 0 submitTask calls');
      assert.equal(library.trace.filter(t => t.startsWith('read:')).length, libraryReadsBeforeJob2, '0 Shelf reference reads while paced');

      // 3. Cooldown clears and Job #1 hits 402 `insufficient_balance`: trips 45s circuit-breaker and clears cooldown.
      await coordination.clearConcurrencyCooldown(WID, 'video');
      nextSubmitBehavior = 'insufficient_balance';
      await assert.rejects(runJob(job1), /Insufficient wallet balance/);
      assert.equal(submitCalls, 2);

      // Even if a 12s cooldown had been active, the 45s balance circuit-breaker is checked FIRST and fast-fails Job #2
      // with ZERO reference reads, ZERO uploadReference calls, and ZERO submitTask calls!
      await coordination.setConcurrencyCooldown(WID, 'video', 12_000);
      const uploadsBeforeShortCircuit = uploadCalls;
      const submitsBeforeShortCircuit = submitCalls;
      await assert.rejects(runJob(job2), /Insufficient wallet balance/);
      assert.equal(job2.state, 'failed');
      assert.equal(job2.errorCode, 'insufficient_balance');
      assert.equal(uploadCalls, uploadsBeforeShortCircuit, 'short-circuited sibling must upload 0 references');
      assert.equal(submitCalls, submitsBeforeShortCircuit, 'short-circuited sibling must call submitTask 0 times');

      // 4. Isolation check A: Same user (`user-shared-1`) in a different paid TEAM workspace is NOT blocked!
      nextSubmitBehavior = 'ok';
      const TEAM_WID = '22222222-2222-4222-8222-222222222222';
      const teamRefLoc = await library.put({
        workspaceId: TEAM_WID,
        assetId: AID,
        versionId: VID,
        filename: 'ref.png',
        contentType: 'image/png',
        body: pngBytes,
      });
      const teamJob = makeJobRow({
        id: '44444444-4444-4444-8444-000000000003',
        workspaceId: TEAM_WID,
        inputPayload: makeRefPayload({
          workspaceType: 'team',
          references: [{ assetId: AID, versionId: VID, sha256: refSha, mimeType: 'image/png', role: 'first_frame', location: teamRefLoc }],
        }),
      });
      const teamRes = await runJob(teamJob, TEAM_WID);
      assert.equal(teamRes.state, 'completed', 'personal workspace balance block must never spill into paid team workspace');

      // 5. Isolation check B: Same user in the SAME personal workspace running free-grant/cheaper `nano-banana-3-lite` image is NOT blocked!
      const liteJob = makeJobRow({
        id: '44444444-4444-4444-8444-000000000004',
        inputPayload: makeRefPayload({ modality: 'image', mode: 'text-to-image', modelId: 'nano-banana-3-lite', references: [] }),
      });
      const liteRes = await runJob(liteJob, WID);
      assert.equal(liteRes.state, 'completed', 'expensive video balance block must not kill cheaper/free-grant image model');

      // 6. Isolation check C: Different teammate (`user-teammate-2`) in the same workspace is NOT blocked!
      await coordination.clearConcurrencyCooldown(WID, 'video');
      const teammateJob = makeJobRow({
        id: '44444444-4444-4444-8444-000000000005',
        inputPayload: makeRefPayload({ accountId: 'user-teammate-2', appUserId: 'user-teammate-2', references: [] }),
      });
      const teammateRes = await runJob(teammateJob, WID);
      assert.equal(teammateRes.state, 'completed', 'user-scoped balance block must not kill another workspace member');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('recovers crashed in-flight jobs via stale claim takeover, fails closed on pre-submit crashes, re-uploads expired references with rotated idempotency keys, bounds concurrent downloads to 5, and skips Prometheus completion samples on yield', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-test-crash-and-semaphore-'));
    try {
      const pngBytes = await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 60, g: 90, b: 200, alpha: 1 } },
      }).png().toBuffer();

      // 1. Crashed pre-submit job (`state = 'running', remoteId = null, stale claimToken`): NEVER re-submits!
      let preSubmitCrashCalls = 0;
      const staleDate = new Date(Date.now() - 130_000);
      const crashedPreSubmitRow = makeJobRow({
        state: 'running',
        stage: 'claiming',
        claimToken: '99999999-9999-4999-8999-999999999999',
        workerId: 'dead-pod-a',
        remoteId: null,
        startedAt: staleDate,
        updatedAt: staleDate,
      });
      await assert.rejects(
        processMediaGenerateJob(
          {
            db: createStatefulJobDb({ row: crashedPreSubmitRow }),
            storage: { putObject: async () => {} } as never,
            library: new FakeLibraryFileStore(),
            eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
            logger: SILENT_LOGGER,
            workerId: 'recovery-pod-b',
            staleClaimTimeoutMs: 90_000,
            gateway: {
              providerId: 'opendesign',
              async listMediaModels() { return []; },
              async uploadReference() { throw new Error('unused'); },
              async submitTask() {
                preSubmitCrashCalls += 1;
                return { remoteTaskId: 'must_not_submit' };
              },
              async pollTask() { throw new Error('unused'); },
              async downloadOutput() { throw new Error('unused'); },
            },
            tmpBaseDir: tmpRoot,
          },
          'generate_media',
          { jobId: JID, workspaceId: WID },
        ),
        /Worker interrupted before upstream task confirmation/,
      );
      assert.equal(preSubmitCrashCalls, 0, 'pre-submit crash recovery must call submitTask 0 times');
      assert.equal(crashedPreSubmitRow.state, 'failed');
      assert.equal(crashedPreSubmitRow.errorCode, 'request_state_unknown');
      assert.equal(crashedPreSubmitRow.claimToken, null);

      // 2. Crashed post-submit job (`state = 'running', remoteId != null, stale claimToken`): Pod B takes over seamlessly!
      const crashedInFlightRow = makeJobRow({
        state: 'running',
        stage: 'generating',
        progress: 60,
        claimToken: '99999999-9999-4999-8999-888888888888',
        workerId: 'dead-pod-a',
        remoteId: 'amr_already_billed_1',
        startedAt: staleDate,
        updatedAt: staleDate,
      });
      const recovered = await processMediaGenerateJob(
        {
          db: createStatefulJobDb({ row: crashedInFlightRow }),
          storage: { putObject: async () => {} } as never,
          library: new FakeLibraryFileStore(),
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'recovery-pod-b',
          staleClaimTimeoutMs: 90_000,
          delayJob: async () => {},
          gateway: {
            providerId: 'opendesign',
            async listMediaModels() { return []; },
            async uploadReference() { throw new Error('unused'); },
            async submitTask() { throw new Error('must never resubmit'); },
            async pollTask(_ctx, { remoteTaskId }) {
              assert.equal(remoteTaskId, 'amr_already_billed_1');
              return {
                remoteTaskId,
                status: 'succeeded',
                outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
              };
            },
            async downloadOutput() { throw new Error('inlineBytes used'); },
          },
          tmpBaseDir: tmpRoot,
          probeMedia: async () => ({
            modality: 'image',
            mimeType: 'image/png',
            extension: 'png',
            sizeBytes: pngBytes.byteLength,
            width: 16,
            height: 16,
          }),
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );
      assert.equal(recovered.state, 'completed');
      assert.equal(crashedInFlightRow.startedAt?.getTime(), staleDate.getTime(), 'crash takeover preserves original startedAt');

      // 3. Expired cached reference asset after long Phase 1 wait: rotates BOTH upload and submit idempotency keys!
      const refSha = createHash('sha256').update(pngBytes).digest('hex');
      const library = new FakeLibraryFileStore();
      const refLoc = await library.put({
        workspaceId: WID,
        assetId: AID,
        versionId: VID,
        filename: 'ref.png',
        contentType: 'image/png',
        body: pngBytes,
      });
      const uploadIdempotencyKeys: string[] = [];
      const submitIdempotencyKeys: string[] = [];
      const expiredRefRow = makeJobRow({
        inputPayload: {
          modality: 'image',
          mode: 'text-to-image',
          modelId: 'nano-banana-3-lite',
          prompt: 'Edit after 50m wait',
          parameters: {},
          assetName: 'Rotated Ref',
          __submitIdempotencyKey: JID,
          __cachedUploadedInputs: [{ remoteAssetId: 'expired_asset_0', role: 'reference' }],
          references: [
            {
              assetId: AID,
              versionId: VID,
              sha256: refSha,
              mimeType: 'image/png',
              role: 'reference',
              location: refLoc,
            },
          ],
        },
      });
      const expiredRes = await processMediaGenerateJob(
        {
          db: createStatefulJobDb({ row: expiredRefRow }),
          storage: { putObject: async () => {}, getObjectBuffer: async () => pngBytes } as never,
          library,
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'worker-expired-ref',
          delayJob: async () => {},
          gateway: {
            providerId: 'opendesign',
            async listMediaModels() { return []; },
            async uploadReference(_ctx, input) {
              uploadIdempotencyKeys.push(input.idempotencyKey);
              return { remoteAssetId: 'fresh_asset_1', mimeType: input.mimeType } as never;
            },
            async submitTask(ctx, input) {
              submitIdempotencyKeys.push(ctx.idempotencyKey ?? '');
              if (input.inputs[0]?.remoteAssetId === 'expired_asset_0') {
                throw new GatewayError('asset_not_found', 'Reference asset expired', {
                  status: 404,
                  upstreamCode: 'asset_not_found',
                });
              }
              assert.equal(input.inputs[0]?.remoteAssetId, 'fresh_asset_1');
              return { remoteTaskId: 'amr_fresh_submit_1' };
            },
            async pollTask() {
              return {
                remoteTaskId: 'amr_fresh_submit_1',
                status: 'succeeded',
                outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
              };
            },
            async downloadOutput() { throw new Error('inlineBytes used'); },
          },
          tmpBaseDir: tmpRoot,
          probeMedia: async () => ({
            modality: 'image',
            mimeType: 'image/png',
            extension: 'png',
            sizeBytes: pngBytes.byteLength,
            width: 16,
            height: 16,
          }),
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );
      assert.equal(expiredRes.state, 'completed');
      assert.deepEqual(uploadIdempotencyKeys, [`${JID}-upload-g1-0`], 're-upload must rotate upload Idempotency-Key');
      assert.equal(submitIdempotencyKeys.length, 2);
      assert.equal(submitIdempotencyKeys[0], JID);
      assert.notEqual(submitIdempotencyKeys[1], JID, 're-submit with fresh asset must rotate submit Idempotency-Key');

      // 4. 5-permit download semaphore strictly bounds concurrent downloads, and cooperative yields record 0 completion histograms!
      const sem = createMediaDownloadSemaphore(5);
      let activeDownloads = 0;
      let peakDownloads = 0;
      await Promise.all(
        Array.from({ length: 16 }, () =>
          sem.run(async () => {
            activeDownloads += 1;
            peakDownloads = Math.max(peakDownloads, activeDownloads);
            await new Promise((resolve) => setTimeout(resolve, 8));
            activeDownloads -= 1;
          }),
        ),
      );
      assert.equal(peakDownloads, 5, 'download semaphore must cap concurrent burst persistence at 5');

      resetMetricsForTests();
      const YIELD = Symbol('yield');
      await runWithBullMqJobDuration('media-generate', async () => YIELD, {
        isYieldResult: (r) => r === YIELD,
      });
      const metricsAfterYield = await renderPrometheusMetrics();
      assert.equal(
        /opengame_bullmq_job_duration_seconds_count\{[^}]*queue="media-generate"[^}]*outcome="completed"[^}]*\}/.test(
          metricsAfterYield,
        ),
        false,
        'cooperative yields must not record fake completed histogram samples',
      );
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
