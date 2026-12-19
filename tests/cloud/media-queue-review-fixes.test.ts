import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { classifyMonetizationGateError } from '../../shared/monetization-gate.ts';
import { SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE } from '../../shared/super-agent.ts';
import type { Database } from '../../src/db/client.ts';
import { jobs } from '../../src/db/schema/jobs.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { GATEWAY_ERROR_MESSAGES } from '../../src/services/model-gateway.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import {
  createMediaDownloadSemaphore,
  InMemoryMediaQueueCoordinationStore,
  processMediaGenerateJob,
} from '../../src/workers/media-generate.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';

const SILENT_LOGGER = createLogger({ level: 'error', sink: () => {} });
const WID = '11111111-1111-4111-8111-111111111111';
const JID = '22222222-2222-4222-8222-222222222222';
const AID = '33333333-3333-4333-8333-333333333333';
const VID = '44444444-4444-4444-8444-444444444444';

interface StubJobRow {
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

function makeRow(overrides: Partial<StubJobRow> = {}): StubJobRow {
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
      modality: 'image',
      mode: 'text-to-image',
      modelId: 'gpt-image-2',
      prompt: 'Review regression test',
      parameters: {},
      assetName: 'Review Asset',
      references: [],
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

function createJobDb(row: StubJobRow, recordedJobPatches?: Array<Record<string, unknown>>): Database {
  const makeSelect = () => {
    const chain = Object.assign(
      Promise.resolve().then(() => [{ ...row }]),
      {
        from: () => chain,
        innerJoin: () => chain,
        leftJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        for: () => chain,
      },
    );
    return chain;
  };
  const exec: Record<string, unknown> = {
    select: () => makeSelect(),
    execute: async () => [],
    insert: () => ({
      values(values: unknown) {
        const res = Promise.resolve([values]);
        return Object.assign(res, { onConflictDoUpdate: () => res, returning: () => res });
      },
    }),
    update: (table: unknown) => ({
      set(values: unknown) {
        const patch = values as Record<string, unknown>;
        const apply = (): unknown[] => {
          if (table !== jobs) return [{ id: row.id }];
          recordedJobPatches?.push({ ...patch });
          if (patch.stage === 'claiming' && typeof patch.claimToken === 'string' && row.state !== 'queued') {
            return [];
          }
          Object.assign(row, patch);
          return [{ ...row }];
        };
        let memo: unknown[] | null = null;
        const result = Promise.resolve().then(() => {
          if (memo === null) memo = apply();
          return memo;
        });
        const chain = Object.assign(result, { where: () => chain, returning: () => result });
        return chain;
      },
    }),
    transaction: async <T>(fn: (tx: Database) => Promise<T>): Promise<T> => fn(exec as unknown as Database),
  };
  return exec as unknown as Database;
}

describe('PR #1307 review regression fixes', () => {
  it('requeues OpenDesignModelGateway async provider_concurrency_exceeded when upstream omits retryable, and never triggers plan-upgrade prompts', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-rev-provider-conc-'));
    try {
      const pngBytes = await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 20, g: 80, b: 160, alpha: 1 } },
      }).png().toBuffer();

      let pollCount = 0;
      const adapter = new OpenDesignModelGateway({
        apiUrl: 'https://api.example.test',
        linkUrl: 'https://link.example.test',
        fetcher: async (input) => {
          const url = String(input);
          if (url.includes('/v1/media/images/generations') && !url.includes('/tasks/')) {
            return Response.json({ task_id: 'mit_supplier_cap_1' });
          }
          pollCount += 1;
          // Omitted `retryable` field matches real AMR async failure payloads (`model-gateway.test.ts:435`).
          return Response.json({
            status: 'failed',
            error: { code: 'provider_concurrency_exceeded', status: 429 },
          });
        },
      });
      adapter.submitTask = async () => ({ remoteTaskId: 'mit_supplier_cap_1' });

      const row = makeRow();
      const db = createJobDb(row);
      const delays: number[] = [];
      const res = await processMediaGenerateJob(
        {
          db,
          storage: { putObject: async () => {}, getObjectBuffer: async () => pngBytes } as never,
          library: new FakeLibraryFileStore(),
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'w-rev-1',
          gateway: adapter,
          tmpBaseDir: tmpRoot,
          jitterUnit: () => 0.5,
          delayJob: async (ms) => {
            delays.push(ms);
          },
        },
        'generate_media',
        { jobId: JID, workspaceId: WID },
      );

      assert.equal(pollCount, 1);
      assert.equal(res.state, 'requeued', 'omitted retryable on provider_concurrency_exceeded must still requeue');
      assert.equal(res.queueReason, 'server_busy');
      assert.equal(delays.length, 1);

      const providerMsg = GATEWAY_ERROR_MESSAGES.provider_concurrency_exceeded;
      assert.ok(providerMsg);
      assert.equal(SUPER_AGENT_CONCURRENCY_LIMIT_ERROR_RE.test(providerMsg), false);
      assert.equal(
        classifyMonetizationGateError({
          providerId: 'opendesign',
          code: 'provider_concurrency_exceeded',
          status: 429,
          message: providerMsg,
        }),
        null,
      );
      assert.equal(
        classifyMonetizationGateError({
          providerId: 'account',
          code: 'rate_limited',
          status: 429,
          message: providerMsg,
        }),
        null,
      );
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('transfers download semaphore permits atomically without exceeding limit during dynamic microtask arrivals', async () => {
    const sem = createMediaDownloadSemaphore(1);
    let active = 0;
    let peak = 0;
    let releaseFirst!: () => void;

    const first = sem.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      active -= 1;
    });

    // Waiter #2 queues behind Holder #1.
    const second = sem.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });

    await Promise.resolve();
    assert.equal(sem.activeCount, 1);

    // Release #1, then immediately launch dynamic Caller #3 in the very next microtask before #2 finishes resuming.
    releaseFirst();
    const third = Promise.resolve().then(() =>
      sem.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      }),
    );

    await Promise.all([first, second, third]);
    assert.equal(peak, 1, 'atomic permit transfer must never allow dynamic arrivals to exceed 1 permit');
    assert.equal(sem.activeCount, 0);
  });

  it('takes over crashed retry_save_generation jobs instead of leaving paid outputs permanently stuck in running', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-rev-retrysave-'));
    try {
      const pngBytes = await sharp({
        create: { width: 12, height: 12, channels: 4, background: { r: 40, g: 160, b: 90, alpha: 1 } },
      }).png().toBuffer();

      const crashedRow = makeRow({
        state: 'running',
        stage: 'saving',
        progress: 92,
        claimToken: 'crashed-pod-token',
        workerId: 'dead-worker-1',
        remoteId: 'amr_paid_done_1',
        savePending: true,
        updatedAt: new Date(Date.now() - 120_000),
        resultJson: { retrySaveRequestId: 'req-retry-save-1' },
      });
      const patches: Array<Record<string, unknown>> = [];
      const db = createJobDb(crashedRow, patches);
      const library = new FakeLibraryFileStore();

      const res = await processMediaGenerateJob(
        {
          db,
          storage: { putObject: async () => {}, getObjectBuffer: async () => pngBytes } as never,
          library,
          eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
          logger: SILENT_LOGGER,
          workerId: 'rescue-worker-2',
          staleClaimTimeoutMs: 90_000,
          tmpBaseDir: tmpRoot,
          gateway: {
            providerId: 'opendesign',
            async listMediaModels() { return []; },
            async uploadReference() { throw new Error('unused'); },
            async submitTask() { throw new Error('must never re-submit on retry_save'); },
            async pollTask(_ctx, { remoteTaskId }) {
              return {
                remoteTaskId,
                status: 'succeeded',
                outputs: [{ inlineBytes: pngBytes, mimeType: 'image/png', sizeBytes: pngBytes.byteLength }],
              };
            },
            async downloadOutput() { throw new Error('inlineBytes used'); },
          },
          generateThumbnailBuffer: async () => null,
        },
        'retry_save_generation',
        { jobId: JID, workspaceId: WID },
      );

      assert.equal(res.state, 'completed', 'crashed retry_save_generation must be rescued and completed');
      assert.equal(crashedRow.state, 'completed');
      assert.equal(crashedRow.savePending, false);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('uses a single-flight post-cooldown probe for uncached reference uploads and skips JSONB rewrites on healthy 4s poll yields', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'om-rev-probe-hot-'));
    try {
      const pngBytes = await sharp({
        create: { width: 10, height: 10, channels: 4, background: { r: 200, g: 120, b: 40, alpha: 1 } },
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

      const makeRefWakeRow = (id: string) =>
        makeRow({
          id,
          state: 'queued',
          stage: 'queued_busy',
          inputPayload: {
            modality: 'image',
            mode: 'text-to-image',
            modelId: 'gpt-image-2',
            prompt: 'Reference edit',
            parameters: {},
            assetName: 'Ref Edit',
            __busyQueueReason: 'concurrency_limit',
            __concurrencyRequeueCount: 1,
            references: [
              { assetId: AID, versionId: VID, sha256: refSha, mimeType: 'image/png', role: 'reference', location: refLoc },
            ],
          },
        });

      const rowA = makeRefWakeRow('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
      const rowB = makeRefWakeRow('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
      const patchesA: Array<Record<string, unknown>> = [];
      const dbA = createJobDb(rowA, patchesA);
      const dbB = createJobDb(rowB);

      let unblockUploadA!: () => void;
      const uploadStartedA = new Promise<void>((resolve) => {
        unblockUploadA = resolve;
      });
      let finishUploadA!: () => void;
      const holdUploadA = new Promise<void>((resolve) => {
        finishUploadA = resolve;
      });

      const makeDeps = (db: Database, patches?: Array<Record<string, unknown>>) => ({
        db,
        storage: { putObject: async () => {}, getObjectBuffer: async () => pngBytes } as never,
        library,
        eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
        logger: SILENT_LOGGER,
        workerId: 'w-probe',
        coordination,
        tmpBaseDir: tmpRoot,
        pollIntervalMs: 50,
        jitterUnit: () => 0.5,
        delayJob: async () => {},
        gateway: {
          providerId: 'opendesign' as const,
          async listMediaModels() { return []; },
          async uploadReference() {
            uploadCalls += 1;
            unblockUploadA();
            await holdUploadA;
            return { remoteAssetId: 'amr_ref_singleflight' };
          },
          async submitTask() {
            return { remoteTaskId: 'amr_running_poll_1' };
          },
          async pollTask() {
            return { remoteTaskId: 'amr_running_poll_1', status: 'running' as const };
          },
          async downloadOutput() { throw new Error('unused'); },
        },
        ...(patches ? {} : {}),
      });

      // Launch Job A (acquires post-cooldown probe and starts uploading reference), while Job B wakes concurrently.
      const promiseA = processMediaGenerateJob(makeDeps(dbA, patchesA), 'generate_media', {
        jobId: rowA.id,
        workspaceId: WID,
      });
      await uploadStartedA;

      const resB = await processMediaGenerateJob(makeDeps(dbB), 'generate_media', {
        jobId: rowB.id,
        workspaceId: WID,
      });
      assert.equal(resB.state, 'requeued', 'concurrent post-cooldown reference job defers behind active probe');
      assert.equal(uploadCalls, 1, 'only the single-flight probe job pulls and uploads the reference asset');

      finishUploadA();
      const resA = await promiseA;
      assert.equal(resA.state, 'polling');

      // Healthy Phase 3 cooperative poll yield must NOT rewrite `inputPayload` JSONB!
      const yieldPatch = patchesA.find((p) => p.state === 'running' && p.stage === 'generating' && p.claimToken === null);
      assert.ok(yieldPatch, 'expected Phase 3 cooperative yield patch');
      assert.equal('inputPayload' in yieldPatch, false, 'healthy 4s poll yield must not rewrite inputPayload JSONB');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
