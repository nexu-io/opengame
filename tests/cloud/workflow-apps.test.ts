import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { workflowAppsApiPath } from '../../shared/workflow-apps.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { MediaJobPort } from '../../src/routes/models.ts';
import { createWorkflowAppRoutes, sanitizeZipFolderName } from '../../src/routes/workflow-apps.ts';
import {
  WorkflowAppRunner,
  buildActorSnapshotFromAuth,
  buildInitialWorkflowRunState,
  createFfmpegWorkflowAppStitcher,
  hasLocalFfmpegBinary,
} from '../../src/services/workflow-app-runner.ts';
import {
  buildFfmpegConcatCopyArgs,
  buildFfmpegNormalizeConcatArgs,
  buildFfmpegSingleClipArgs,
  buildFfmpegSubtitleBurnArgs,
  buildFfprobeClipArgs,
  buildStitchSubprocessEnv,
  selectPreferredCjkFontFamily,
} from '../../src/services/workflow-app-stitcher.ts';
import { createMemoryWorkflowAppsStore } from '../../src/services/workflow-apps-store.ts';

const execFileAsync = promisify(execFile);

function makeAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: overrides.userId ?? '11111111-1111-4111-8111-111111111111',
    workspaceId: overrides.workspaceId ?? '22222222-2222-4222-8222-222222222222',
    workspaceType: 'personal',
    role: 'owner',
    authMode: 'dev',
    scopes: ['assets:read', 'assets:write', 'media:generate'],
    authMethod: 'session_cookie',
    entry: 'web',
    ...overrides,
  };
}

interface FakeMediaJobRecord {
  id: string;
  requestId: string;
  modality: string;
  model: string;
  prompt: string;
  references: unknown[];
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  pollsRemaining: number;
  assetId: string;
  versionId: string;
}

function createFakeMediaJobs(pollsBeforeComplete = 1): {
  port: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'>;
  jobsById: Map<string, FakeMediaJobRecord>;
  submittedRequestIds: string[];
  cancelledJobIds: string[];
} {
  const jobsById = new Map<string, FakeMediaJobRecord>();
  const jobsByRequestId = new Map<string, FakeMediaJobRecord>();
  const submittedRequestIds: string[] = [];
  const cancelledJobIds: string[] = [];

  const serialize = (job: FakeMediaJobRecord) => ({
    job: {
      id: job.id,
      jobId: job.id,
      state: job.state,
      ...(job.state === 'running'
        ? {
            stage: 'generating',
            progress: 55,
          }
        : {}),
      ...(job.state === 'completed'
        ? {
            stage: 'completed',
            progress: 100,
            assetId: job.assetId,
            versionId: job.versionId,
            libraryAssets: [{ assetId: job.assetId, versionId: job.versionId }],
          }
        : {}),
    },
  });

  const port: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'> = {
    async submitGeneration(_auth, input) {
      const requestId = String(input.requestId ?? randomUUID());
      submittedRequestIds.push(requestId);
      const existing = jobsByRequestId.get(requestId);
      if (existing) return serialize(existing);
      const id = `job_${jobsById.size + 1}`;
      const record: FakeMediaJobRecord = {
        id,
        requestId,
        modality: String(input.modality),
        model: String(input.model),
        prompt: String(input.prompt),
        references: Array.isArray(input.references) ? input.references : [],
        state: pollsBeforeComplete === 0 ? 'completed' : 'running',
        pollsRemaining: pollsBeforeComplete,
        assetId: `asset_${id}`,
        versionId: `ver_${id}`,
      };
      jobsById.set(id, record);
      jobsByRequestId.set(requestId, record);
      return serialize(record);
    },

    async getJob(_auth, jobId) {
      const job = jobsById.get(jobId);
      if (!job) throw new Error(`Unknown job ${jobId}`);
      if (job.state === 'running') {
        job.pollsRemaining -= 1;
        if (job.pollsRemaining <= 0) {
          job.state = 'completed';
        }
      }
      return serialize(job);
    },

    async cancelJob(_auth, jobId) {
      const job = jobsById.get(jobId);
      if (job) {
        job.state = 'cancelled';
        cancelledJobIds.push(jobId);
      }
      return { job: { id: jobId, state: 'cancelled' } };
    },
  };

  return { port, jobsById, submittedRequestIds, cancelledJobIds };
}

function createMemoryStorage(): {
  storage: Pick<StoragePort, 'putObject' | 'getObjectBuffer'>;
  objects: Map<string, Buffer>;
} {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    storage: {
      async putObject(key, body) {
        objects.set(key, Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
      },
      async getObjectBuffer(key) {
        const found = objects.get(key);
        if (!found) throw new Error(`Missing storage key ${key}`);
        return found;
      },
    },
  };
}

function mountTestApp(options: {
  authByHeader?: Record<string, AuthContext>;
  defaultAuth: AuthContext;
  pollsBeforeComplete?: number;
  concurrencyLimit?: number;
  readAssetBytes?: (input: { assetId: string; versionId: string }) => Promise<Buffer | null>;
}) {
  const store = createMemoryWorkflowAppsStore();
  const media = createFakeMediaJobs(options.pollsBeforeComplete ?? 1);
  const memStorage = createMemoryStorage();
  const concurrencyLimit = options.concurrencyLimit ?? 3;
  const readAssetBytes =
    options.readAssetBytes ?? (async ({ assetId }: { assetId: string }) => Buffer.from(`mp4-bytes-${assetId}`));

  const runner = new WorkflowAppRunner({
    store,
    mediaJobs: media.port,
    storage: memStorage.storage,
    readAssetBytes,
    concurrencyLimit,
    stitcher: {
      async stitchDramaAd({ workspaceId, runId, clips }) {
        const cleanStorageKey = `workspaces/${workspaceId}/workflow-apps/${runId}/clean.mp4`;
        const finalStorageKey = `workspaces/${workspaceId}/workflow-apps/${runId}/final.mp4`;
        const cleanBuf = Buffer.concat(clips.map((c) => c.buffer));
        const finalBuf = Buffer.concat([Buffer.from('SUBTITLED:'), cleanBuf]);
        await memStorage.storage.putObject(cleanStorageKey, cleanBuf, 'video/mp4', cleanBuf.byteLength);
        await memStorage.storage.putObject(finalStorageKey, finalBuf, 'video/mp4', finalBuf.byteLength);
        return {
          cleanStorageKey,
          cleanBytes: cleanBuf.byteLength,
          finalStorageKey,
          finalBytes: finalBuf.byteLength,
          usedFfmpeg: true,
        };
      },
    },
  });

  const app = new Hono();
  app.route(
    workflowAppsApiPath(),
    createWorkflowAppRoutes({
      store,
      runner,
      storage: memStorage.storage,
      readAssetBytes,
      concurrencyLimit,
      getAuth: (c) => {
        const key = c.req.header('x-test-actor');
        if (key && options.authByHeader?.[key]) return options.authByHeader[key];
        return options.defaultAuth;
      },
    }),
  );

  return { app, store, runner, media, memStorage };
}

describe('Workflow Apps server-persisted batch orchestration (V1 Workbench + Chapter 6 APIs)', () => {
  it('runs drama-ad bootstrap, estimate, reroll-cast V1->V2, batch approve, 6-shot render, single-shot reroll, clone-variants, and ZIP export', async () => {
    const authA = makeAuth();
    const authTeammate = makeAuth({ userId: '55555555-5555-4555-8555-555555555555', workspaceId: authA.workspaceId });
    const authOtherWs = makeAuth({
      userId: '33333333-3333-4333-8333-333333333333',
      workspaceId: '44444444-4444-4444-8444-444444444444',
    });
    const { app, runner, media } = mountTestApp({
      defaultAuth: authA,
      authByHeader: { teammate: authTeammate, other: authOtherWs },
      pollsBeforeComplete: 0,
    });

    // Bootstrap & Estimate endpoints
    const bootRes = await app.request(workflowAppsApiPath('/drama-ad/bootstrap'));
    assert.equal(bootRes.status, 200);
    const bootJson = (await bootRes.json()) as { bootstrap: { concurrencyLimit: number; modelPresets: unknown[] } };
    assert.equal(bootJson.bootstrap.concurrencyLimit, 3);
    assert.equal(bootJson.bootstrap.modelPresets.length, 3);

    const estRes = await app.request(workflowAppsApiPath('/drama-ad/estimate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelPresetId: 'seedance25', mode: 'confirm_turnaround', count: 2 }),
    });
    assert.equal(estRes.status, 200);
    const estJson = (await estRes.json()) as { estimate: { stageNowUsd: number; remainingAfterApprovalUsd: number } };
    assert.equal(estJson.estimate.stageNowUsd, 0.08);
    assert.equal(estJson.estimate.remainingAfterApprovalUsd, 0.76);

    // 1. Submit batch of 1 script with confirm_turnaround mode.
    const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'confirm_turnaround',
        modelPresetId: 'seedance25',
        adaptationNote: 'Highlight crispy food macro',
        items: [
          {
            title: 'Alien and Yam Chips',
            script: 'Girl: Hey what are you doing!\nAlien: Upgrading your Earth rations, 4 bags $9.90.\nGirl: So crispy!',
          },
        ],
      }),
    });
    assert.equal(submitRes.status, 201);
    const submitJson = (await submitRes.json()) as { batchId: string; runs: Array<{ runId: string; status: string }> };
    const runId = submitJson.runs[0].runId;

    // Team vs Mine visibility inside shared workspace
    const teamList = (await (await app.request(workflowAppsApiPath('/drama-ad/runs?scope=team'), {
      headers: { 'x-test-actor': 'teammate' },
    })).json()) as { runs: Array<{ runId: string }> };
    assert.equal(teamList.runs.length, 1);
    const mineList = (await (await app.request(workflowAppsApiPath('/drama-ad/runs?scope=mine'), {
      headers: { 'x-test-actor': 'teammate' },
    })).json()) as { runs: Array<{ runId: string }> };
    assert.equal(mineList.runs.length, 0);

    // Stage 1A (LLM plan) + Stage 1B (turnaround V1) -> pauses at checkpoint
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), false);

    // Cross-workspace isolation
    const crossWorkspaceRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`), {
      headers: { 'x-test-actor': 'other' },
    });
    assert.equal(crossWorkspaceRes.status, 404);

    // Reroll cast V1 -> V2 and verify both versions are retained
    const rerollCastRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}/reroll-cast`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adjustPrompt: 'Larger green snack bag' }),
    });
    assert.equal(rerollCastRes.status, 200);
    assert.equal(await runner.tickOnce(), true); // generates V2 turnaround -> awaiting_confirmation again

    const v2Run = (await (await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`))).json()) as {
      run: { status: string; state: { turnaround: { version: number; versions: Array<{ version: number }>; assetId: string; versionId: string } } };
    };
    assert.equal(v2Run.run.status, 'awaiting_confirmation');
    assert.equal(v2Run.run.state.turnaround.version, 2);
    assert.equal(v2Run.run.state.turnaround.versions.length, 2);

    // Batch approve all awaiting_confirmation runs
    const approveBatchRes = await app.request(workflowAppsApiPath('/drama-ad/runs/approve-batch'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(approveBatchRes.status, 200);
    const approveBatchJson = (await approveBatchRes.json()) as { approvedCount: number };
    assert.equal(approveBatchJson.approvedCount, 1);

    // Stage 2A (6 concurrent video shots referencing V2 turnaround) + Stage 2B (FFmpeg stitch)
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), false);

    const videoJobsBeforeReroll = [...media.jobsById.values()].filter((j) => j.modality === 'video').length;
    assert.equal(videoJobsBeforeReroll, 6);

    // Single-shot reroll (clip #3 only!) -> must submit ONLY 1 new video job and auto re-stitch
    const rerollShotRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}/shots/3/reroll`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adjustPrompt: 'Closer crunch expression' }),
    });
    assert.equal(rerollShotRes.status, 200);
    assert.equal(await runner.tickOnce(), true); // rerolls shot 3 only
    assert.equal(await runner.tickOnce(), true); // auto re-stitches
    assert.equal(await runner.tickOnce(), false);

    const videoJobsAfterReroll = [...media.jobsById.values()].filter((j) => j.modality === 'video').length;
    assert.equal(videoJobsAfterReroll, 7);

    // Export real ZIP editor handoff archive
    const zipRes = await app.request(
      workflowAppsApiPath(`/drama-ad/runs/${runId}/export.zip?include=clean,film,raw_clips,subs,cast,plan`),
    );
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
    assert.ok(zipBuf.includes(Buffer.from('clean.mp4')));
    assert.ok(zipBuf.includes(Buffer.from('raw_clips/03.mp4')));
    assert.ok(zipBuf.includes(Buffer.from('subs.srt')));

    // Clone winning ad into 3 variants
    const cloneRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}/clone-variants`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        count: 3,
        scenes: ['Convenience store', 'Office pantry'],
        personas: ['Savvy shopper'],
      }),
    });
    assert.equal(cloneRes.status, 201);
    const cloneJson = (await cloneRes.json()) as { runs: Array<{ title: string }> };
    assert.equal(cloneJson.runs.length, 3);
  });

  it('publishes custom atomic_chain apps and chains previous step asset references', async () => {
    const auth = makeAuth();
    const { app, runner, media } = mountTestApp({ defaultAuth: auth, pollsBeforeComplete: 0 });

    const pubRes = await app.request(workflowAppsApiPath(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'pet-holiday-kit',
        name: 'Pet Holiday Portrait Kit',
        headline: 'Generate festive pet posters',
        uiMode: 'schema_form',
        orchestratorKind: 'atomic_chain',
        config: {
          fields: [{ key: 'pet', label: 'Pet brief', type: 'text', required: true }],
          steps: [
            { id: 'poster', label: 'Hero Poster', kind: 'image', promptTemplate: 'Holiday portrait of {{pet}}' },
            {
              id: 'clip',
              label: 'Motion Clip',
              kind: 'video',
              usePreviousAssetRef: true,
              promptTemplate: 'Slow pan of {{pet}}',
            },
          ],
        },
      }),
    });
    assert.equal(pubRes.status, 201);
    const pubJson = (await pubRes.json()) as { app: { slug: string }; sharePath: string };
    assert.equal(pubJson.sharePath, '/apps/pet-holiday-kit');

    const dupRes = await app.request(workflowAppsApiPath(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'drama-ad', name: 'Duplicate' }),
    });
    assert.equal(dupRes.status, 409);

    const runRes = await app.request(workflowAppsApiPath('/pet-holiday-kit/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ title: 'Holiday Corgi', values: { pet: 'wearing a red scarf corgi' } }],
      }),
    });
    assert.equal(runRes.status, 201);
    const runJson = (await runRes.json()) as { runs: Array<{ runId: string }> };
    const runId = runJson.runs[0].runId;

    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), false);

    const finalRun = (await (await app.request(workflowAppsApiPath(`/pet-holiday-kit/runs/${runId}`))).json()) as {
      run: { status: string; state: { outputs: Record<string, { assetId: string }> } };
    };
    assert.equal(finalRun.run.status, 'succeeded');
    assert.ok(finalRun.run.state.outputs.poster.assetId);
    assert.ok(finalRun.run.state.outputs.clip.assetId);

    const videoJob = [...media.jobsById.values()].find((j) => j.modality === 'video');
    assert.ok(videoJob);
    assert.equal(videoJob.references.length, 1);
  });

  it('cancels an in-flight run and propagates cancellation to pending mediaJobs', async () => {
    const auth = makeAuth();
    const { app, runner, media } = mountTestApp({ defaultAuth: auth, pollsBeforeComplete: 5 });

    const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'auto',
        items: [{ title: 'Cancel Test', script: 'A: Testing cancel.\nB: Confirmed.' }],
      }),
    });
    const { runs } = (await submitRes.json()) as { runs: Array<{ runId: string }> };
    const runId = runs[0].runId;

    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);

    const midRun = (await (await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`))).json()) as {
      run: { state: { turnaround?: { progress?: number; stage?: string } } };
    };
    assert.equal(midRun.run.state.turnaround?.progress, 55);
    assert.equal(midRun.run.state.turnaround?.stage, 'generating');

    const cancelRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}/cancel`), {
      method: 'POST',
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { run: { status: string } };
    assert.equal(cancelJson.run.status, 'cancelled');
    assert.equal(media.cancelledJobIds.length, 1);
  });

  it('hands off stitch step from api runner (excludeSteps) to worker-media runner (onlySteps)', async () => {
    const auth = makeAuth();
    const store = createMemoryWorkflowAppsStore();
    const media = createFakeMediaJobs(0);
    const memStorage = createMemoryStorage();
    const apiRunner = new WorkflowAppRunner({
      store,
      mediaJobs: media.port,
      storage: memStorage.storage,
      excludeSteps: ['stitch'],
    });
    const workerStitchRunner = new WorkflowAppRunner({
      store,
      mediaJobs: {
        async submitGeneration() {
          throw new Error('should not submit');
        },
        async getJob() {
          throw new Error('should not poll');
        },
        async cancelJob() {
          return {};
        },
      },
      storage: memStorage.storage,
      readAssetBytes: async ({ assetId }) => Buffer.from(`clip-${assetId}`),
      stitcher: {
        async stitchDramaAd({ workspaceId, runId, clips }) {
          const cleanStorageKey = `workspaces/${workspaceId}/workflow-apps/${runId}/clean.mp4`;
          const finalStorageKey = `workspaces/${workspaceId}/workflow-apps/${runId}/final.mp4`;
          const cleanBuf = Buffer.concat(clips.map((c) => c.buffer));
          await memStorage.storage.putObject(cleanStorageKey, cleanBuf, 'video/mp4', cleanBuf.byteLength);
          await memStorage.storage.putObject(finalStorageKey, cleanBuf, 'video/mp4', cleanBuf.byteLength);
          return {
            cleanStorageKey,
            cleanBytes: cleanBuf.byteLength,
            finalStorageKey,
            finalBytes: cleanBuf.byteLength,
            usedFfmpeg: true,
          };
        },
      },
      onlySteps: ['stitch'],
    });

    const app = new Hono();
    app.route(
      workflowAppsApiPath(),
      createWorkflowAppRoutes({
        store,
        runner: apiRunner,
        storage: memStorage.storage,
        getAuth: () => auth,
      }),
    );

    const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'auto',
        items: [{ title: 'Split Stitch Test', script: 'A: Hello.\nB: World.' }],
      }),
    });
    assert.equal(submitRes.status, 201);
    const { runs } = (await submitRes.json()) as { runs: Array<{ runId: string }> };
    const runId = runs[0].runId;

    // apiRunner runs plan -> turnaround -> shots, then stops at stitch!
    assert.equal(await apiRunner.tickOnce(), true);
    assert.equal(await apiRunner.tickOnce(), true);
    assert.equal(await apiRunner.tickOnce(), true);
    assert.equal(await apiRunner.tickOnce(), false);

    const beforeStitch = (await (await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`))).json()) as {
      run: { status: string; currentStep: string };
    };
    assert.equal(beforeStitch.run.status, 'running');
    assert.equal(beforeStitch.run.currentStep, 'stitch');

    // workerStitchRunner claims stitch and completes the run!
    assert.equal(await workerStitchRunner.tickOnce(), true);
    assert.equal(await workerStitchRunner.tickOnce(), false);

    const afterStitch = (await (await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`))).json()) as {
      run: { status: string; currentStep: string; state: { outputs: Record<string, { url?: string }> } };
    };
    assert.equal(afterStitch.run.status, 'succeeded');
    assert.equal(afterStitch.run.currentStep, 'completed');
    assert.ok(afterStitch.run.state.outputs.final?.url);
  });

  it('stitches real multi-clip MP4 files into full combined duration with FFmpeg', async (t) => {
    if (!hasLocalFfmpegBinary()) {
      t.skip('ffmpeg binary unavailable in test environment');
      return;
    }
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'od-wf-real-stitch-'));
    try {
      const clip1Path = path.join(tmp, 'clip1.mp4');
      const clip2Path = path.join(tmp, 'clip2.mp4');
      // Clip 1 has audio; Clip 2 is video-only -> tests mixed audio normalization + concat duration!
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=360x640:d=2:r=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        clip1Path,
      ]);
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=360x640:d=2:r=24',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip2Path,
      ]);
      const memStorage = createMemoryStorage();
      const stitcher = createFfmpegWorkflowAppStitcher(memStorage.storage);
      const res = await stitcher.stitchDramaAd({
        workspaceId: 'ws-test',
        runId: 'run_real_ffmpeg',
        clips: [
          { index: 1, buffer: await readFile(clip1Path) },
          { index: 2, buffer: await readFile(clip2Path) },
        ],
        srt: '1\n00:00:00,000 --> 00:00:02,000\nClip 1\n\n2\n00:00:02,000 --> 00:00:04,000\nClip 2\n',
      });
      assert.equal(res.usedFfmpeg, true);
      assert.equal(res.durationSec, 4);
      assert.ok(memStorage.objects.get(res.cleanStorageKey)!.byteLength > 1000);
      assert.ok(memStorage.objects.get(res.finalStorageKey)!.byteLength > 1000);

      // Also exercise the lossless stream-copy fast-path on two homogeneous MP4 clips (with identical codecs/audio).
      const fastRes = await stitcher.stitchDramaAd({
        workspaceId: 'ws-test',
        runId: 'run_real_ffmpeg_fast',
        clips: [
          { index: 1, buffer: await readFile(clip1Path) },
          { index: 2, buffer: await readFile(clip1Path) },
        ],
        srt: '',
      });
      assert.equal(fastRes.usedFfmpeg, true);
      assert.equal(fastRes.durationSec, 4);
      assert.ok(memStorage.objects.get(fastRes.cleanStorageKey)!.byteLength > 1000);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('requires media:generate scope on billable/generation routes while allowing read and non-billing app creation', async () => {
    const fullAuth = makeAuth();
    const noMediaGenAuth = makeAuth({ scopes: ['assets:read', 'assets:write'] });
    const { app, runner } = mountTestApp({
      defaultAuth: fullAuth,
      authByHeader: { 'no-media': noMediaGenAuth },
      pollsBeforeComplete: 0,
    });

    // Read-only and non-billing app definition publish still succeed without media:generate.
    assert.equal(
      (await app.request(workflowAppsApiPath('/drama-ad/runs'), { headers: { 'x-test-actor': 'no-media' } })).status,
      200,
    );
    const createAppRes = await app.request(workflowAppsApiPath(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-actor': 'no-media' },
      body: JSON.stringify({
        slug: 'scope-test-app',
        name: 'Scope Test App',
        config: { steps: [{ id: 's1', label: 'Poster', kind: 'image', promptTemplate: 'Test' }] },
      }),
    });
    assert.equal(createAppRes.status, 201);

    // Create a run with full scopes so we can test confirm / reroll / retry-stitch / clone / cancel scope checks.
    const submitFull = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'confirm_turnaround',
        items: [{ title: 'Scope Run', script: 'A: Hi\nB: Yo' }],
      }),
    });
    assert.equal(submitFull.status, 201);
    const { runs } = (await submitFull.json()) as { runs: Array<{ runId: string }> };
    const runId = runs[0].runId;
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);

    const billableRequests: Array<[string, Record<string, unknown>]> = [
      ['/drama-ad/runs', { mode: 'auto', items: [{ title: 'Blocked', script: 'A: Hi' }] }],
      ['/drama-ad/runs/approve-batch', {}],
      [`/drama-ad/runs/${runId}/confirm`, {}],
      [`/drama-ad/runs/${runId}/reroll-cast`, { adjustPrompt: 'Brighter' }],
      [`/drama-ad/runs/${runId}/shots/1/reroll`, { adjustPrompt: 'Closer' }],
      [`/drama-ad/runs/${runId}/retry-stitch`, {}],
      [`/drama-ad/runs/${runId}/clone-variants`, { count: 1 }],
      [`/drama-ad/runs/${runId}/cancel`, {}],
    ];
    for (const [suffix, body] of billableRequests) {
      const res = await app.request(workflowAppsApiPath(suffix), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-actor': 'no-media' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403, `Expected 403 without media:generate on POST ${suffix}`);
      const payload = (await res.json()) as { code?: string };
      assert.equal(payload.code, 'INSUFFICIENT_SCOPE');
    }
  });

  it('fails stitch explicitly when clip bytes are missing or non-video instead of stitching placeholders', async () => {
    const auth = makeAuth();
    const { app, runner } = mountTestApp({
      defaultAuth: auth,
      pollsBeforeComplete: 0,
      readAssetBytes: async () => null,
    });

    const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'auto',
        items: [{ title: 'Missing Bytes Run', script: 'A: Hello\nB: World' }],
      }),
    });
    assert.equal(submitRes.status, 201);
    const { runs } = (await submitRes.json()) as { runs: Array<{ runId: string }> };
    const runId = runs[0].runId;

    assert.equal(await runner.tickOnce(), true); // plan
    assert.equal(await runner.tickOnce(), true); // turnaround
    assert.equal(await runner.tickOnce(), true); // shots
    assert.equal(await runner.tickOnce(), true); // stitch -> fails on null bytes!

    const res = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}`));
    const { run } = (await res.json()) as { run: { status: string; errorMessage: string | null } };
    assert.equal(run.status, 'failed');
    assert.match(run.errorMessage ?? '', /Missing or unreadable video clip bytes/);

    // Direct FFmpeg stitcher must also reject synthetic non-video bytes explicitly.
    const realStitcher = createFfmpegWorkflowAppStitcher();
    await assert.rejects(
      realStitcher.stitchDramaAd({
        workspaceId: auth.workspaceId,
        runId: 'run_bad_bytes',
        clips: [{ index: 1, buffer: Buffer.from('synthetic-clip-shot_01') }],
        srt: '',
      }),
      /not a recognized video container/,
    );
  });

  it('enforces multi-replica lease fencing, lease renewal, and reroll fence protection', async () => {
    const auth = makeAuth();
    const store = createMemoryWorkflowAppsStore();
    const appDef = (await store.getApp('drama-ad', auth.workspaceId))!;
    const [created] = await store.createRuns(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      [
        {
          batchId: 'batch_fence',
          appSlug: 'drama-ad',
          title: 'Fence Run',
          mode: 'auto',
          input: { title: 'Fence Run', script: 'A: Test' },
          state: buildInitialWorkflowRunState(appDef, 'auto'),
          actorSnapshot: buildActorSnapshotFromAuth(auth),
        },
      ],
    );

    const claim1 = await store.claimNextRunnableRun('worker-1', 60_000);
    assert.ok(claim1);
    assert.equal(claim1.run.runId, created.runId);
    assert.equal(await store.renewRunLease(auth.workspaceId, created.runId, 'worker-1', 90_000), true);
    assert.equal(await store.renewRunLease(auth.workspaceId, created.runId, 'worker-2', 90_000), false);

    // Wrong lease owner cannot overwrite progress.
    const rejected = await store.updateRunProgress(auth.workspaceId, created.runId, {
      currentStep: 'clobbered',
      expectedLeaseOwner: 'worker-2',
      releaseLease: true,
    });
    assert.equal(rejected, null);

    // Reroll clears lease_owner so an in-flight worker-1 is fenced out and cannot clobber the reroll!
    const rerolled = await store.rerollTurnaround(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      'drama-ad',
      created.runId,
      'Change outfit',
    );
    assert.ok(rerolled);
    assert.equal(rerolled.currentStep, 'turnaround');
    assert.equal(await store.renewRunLease(auth.workspaceId, created.runId, 'worker-1', 90_000), false);
    const staleWrite = await store.updateRunProgress(auth.workspaceId, created.runId, {
      status: 'failed',
      errorMessage: 'stale worker write',
      expectedLeaseOwner: 'worker-1',
      releaseLease: true,
    });
    assert.equal(staleWrite, null);

    const fresh = await store.getRun({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad', created.runId);
    assert.equal(fresh?.status, 'running');
    assert.equal(fresh?.currentStep, 'turnaround');
    assert.equal(fresh?.errorMessage, null);
  });

  it('builds FFmpeg and FFprobe args with -protocol_whitelist file and strips secrets from subprocess env', () => {
    const ffprobeArgs = buildFfprobeClipArgs('/tmp/clip.mp4');
    const singleArgs = buildFfmpegSingleClipArgs('/tmp/clip.mp4', '/tmp/clean.mp4');
    const concatCopyArgs = buildFfmpegConcatCopyArgs('/tmp/concat.txt', '/tmp/clean.mp4');
    const normalizeArgs = buildFfmpegNormalizeConcatArgs(
      ['/tmp/a.mp4', '/tmp/b.mp4'],
      [
        { width: 720, height: 1280, durationSec: 5, hasAudio: true },
        { width: 720, height: 1280, durationSec: 5, hasAudio: false },
      ],
      '/tmp/clean.mp4',
    );
    const subArgs = buildFfmpegSubtitleBurnArgs('/tmp/clean.mp4', '/tmp/subs.srt', '/tmp/final.mp4');

    for (const args of [ffprobeArgs, singleArgs, concatCopyArgs, normalizeArgs, subArgs]) {
      const idx = args.indexOf('-protocol_whitelist');
      assert.ok(idx >= 0, `Expected -protocol_whitelist in ${JSON.stringify(args)}`);
      assert.equal(args[idx + 1], 'file');
    }

    const strippedEnv = buildStitchSubprocessEnv('/tmp/wf-stitch-test', {
      PATH: '/usr/bin:/bin',
      DATABASE_URL: 'postgres://secret',
      AWS_SECRET_ACCESS_KEY: 'super-secret',
      S3_SECRET_ACCESS_KEY: 's3-secret',
      SESSION_SECRET: 'cookie-secret',
      OPENAI_API_KEY: 'sk-secret',
      OPENDESIGN_API_KEY: 'od-secret',
    });
    assert.equal(strippedEnv.DATABASE_URL, undefined);
    assert.equal(strippedEnv.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(strippedEnv.S3_SECRET_ACCESS_KEY, undefined);
    assert.equal(strippedEnv.SESSION_SECRET, undefined);
    assert.equal(strippedEnv.OPENAI_API_KEY, undefined);
    assert.equal(strippedEnv.OPENDESIGN_API_KEY, undefined);
    assert.equal(strippedEnv.PATH, '/usr/bin:/bin');
  });

  it('aborts remaining shot submissions and cancels orphaned media job on concurrent cancel race', async () => {
    const auth = makeAuth();
    const store = createMemoryWorkflowAppsStore();
    const baseMedia = createFakeMediaJobs(0);
    let videoSubmissions = 0;
    let targetRunId = '';

    const racingMediaJobs: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'> = {
      async submitGeneration(actor, input) {
        const res = await baseMedia.port.submitGeneration(actor, input);
        if (input.modality === 'video') {
          videoSubmissions += 1;
          if (videoSubmissions === 2) {
            // Simulate user cancelling the run while shot #2's submitGeneration is in flight!
            await store.cancelRun({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad', targetRunId);
          }
        }
        return res;
      },
      getJob: baseMedia.port.getJob,
      cancelJob: baseMedia.port.cancelJob,
    };

    const runner = new WorkflowAppRunner({
      store,
      mediaJobs: racingMediaJobs,
      readAssetBytes: async () => Buffer.from('bytes'),
    });

    const appDef = (await store.getApp('drama-ad', auth.workspaceId))!;
    const [created] = await store.createRuns(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      [
        {
          batchId: 'batch_race',
          appSlug: 'drama-ad',
          title: 'Cancel Race',
          mode: 'auto',
          input: { title: 'Cancel Race', script: 'A: One\nB: Two\nA: Three' },
          state: buildInitialWorkflowRunState(appDef, 'auto'),
          actorSnapshot: buildActorSnapshotFromAuth(auth),
        },
      ],
    );
    targetRunId = created.runId;

    assert.equal(await runner.tickOnce(), true); // plan
    assert.equal(await runner.tickOnce(), true); // turnaround
    assert.equal(await runner.tickOnce(), true); // shots -> cancelled during shot #2 submit!

    // Must stop after shot #2 (never submit shots #3..#6) AND immediately cancel shot #2's orphaned job!
    assert.equal(videoSubmissions, 2);
    assert.equal(baseMedia.cancelledJobIds.length, 1);
    const finalRun = await store.getRun({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad', targetRunId);
    assert.equal(finalRun?.status, 'cancelled');
  });

  it('enforces per-workspace concurrencyLimit and leaves excess batch runs queued until a slot frees up', async () => {
    const auth = makeAuth();
    const { app, store, runner } = mountTestApp({
      defaultAuth: auth,
      pollsBeforeComplete: 1,
      concurrencyLimit: 2,
    });

    const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'confirm_turnaround',
        items: [
          { title: 'Batch 1', script: 'A: One' },
          { title: 'Batch 2', script: 'A: Two' },
          { title: 'Batch 3', script: 'A: Three' },
          { title: 'Batch 4', script: 'A: Four' },
        ],
      }),
    });
    assert.equal(submitRes.status, 201);

    // First 2 ticks claim Batch 1 & Batch 2 (plan stage -> both become running).
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);

    const afterTwo = await store.listRuns({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad');
    assert.equal(afterTwo.filter((r) => r.status === 'running').length, 2);
    assert.equal(afterTwo.filter((r) => r.status === 'queued').length, 2);

    // Bootstrap reports exact active running count (2) vs concurrencyLimit (2), NOT queued runs!
    const bootJson = (await (await app.request(workflowAppsApiPath('/drama-ad/bootstrap'))).json()) as {
      bootstrap: { activeRuns: number; concurrencyLimit: number };
    };
    assert.equal(bootJson.bootstrap.activeRuns, 2);
    assert.equal(bootJson.bootstrap.concurrencyLimit, 2);

    // Next 2 ticks advance Batch 1 & Batch 2 to turnaround submit (pollDelay=2500ms); Batch 3 & 4 MUST remain queued!
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), true);
    assert.equal(await runner.tickOnce(), false);

    const stillCapped = await store.listRuns({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad');
    assert.equal(stillCapped.filter((r) => r.status === 'running').length, 2);
    assert.equal(stillCapped.filter((r) => r.status === 'queued').length, 2);

    // Cancel one active run -> frees a slot -> next tick claims Batch 3!
    const runningRun = stillCapped.find((r) => r.status === 'running')!;
    await store.cancelRun({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad', runningRun.runId);
    assert.equal(await runner.tickOnce(), true);

    const afterFreeSlot = await store.listRuns({ workspaceId: auth.workspaceId, userId: auth.userId }, 'drama-ad');
    assert.equal(afterFreeSlot.filter((r) => r.status === 'running').length, 2);
    assert.equal(afterFreeSlot.filter((r) => r.status === 'queued').length, 1);
  });

  it('prevents ZIP directory traversal when run title contains dot-segments or path separators', async () => {
    assert.equal(sanitizeZipFolderName('..'), 'pkg');
    assert.equal(sanitizeZipFolderName('.'), 'pkg');
    assert.equal(sanitizeZipFolderName('../evil'), 'evil');
    assert.equal(sanitizeZipFolderName('..\\..\\etc\\passwd'), 'etc_passwd');

    const auth = makeAuth();
    const { app, runner } = mountTestApp({ defaultAuth: auth, pollsBeforeComplete: 0 });

    for (const maliciousTitle of ['..', '../evil']) {
      const submitRes = await app.request(workflowAppsApiPath('/drama-ad/runs'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'auto',
          items: [{ title: maliciousTitle, script: 'A: Hi\nB: Safe zip' }],
        }),
      });
      assert.equal(submitRes.status, 201);
      const { runs } = (await submitRes.json()) as { runs: Array<{ runId: string }> };
      const runId = runs[0].runId;
      while (await runner.tickOnce()) {
        // advance to completion
      }

      const zipRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${runId}/export.zip?include=subs,plan`));
      assert.equal(zipRes.status, 200);
      const zipBuf = Buffer.from(await zipRes.arrayBuffer());
      // Parse actual local file header entry names from the STORE ZIP.
      const entryNames: string[] = [];
      let offset = 0;
      while (offset + 30 <= zipBuf.length && zipBuf.readUInt32LE(offset) === 0x04034b50) {
        const compSize = zipBuf.readUInt32LE(offset + 18);
        const nameLen = zipBuf.readUInt16LE(offset + 26);
        const extraLen = zipBuf.readUInt16LE(offset + 28);
        const nameStart = offset + 30;
        entryNames.push(zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8'));
        offset = nameStart + nameLen + extraLen + compSize;
      }
      assert.ok(entryNames.length >= 2, `Expected ZIP entries for title "${maliciousTitle}"`);
      const expectedPrefix = maliciousTitle === '..' ? 'pkg/' : 'evil/';
      for (const entryName of entryNames) {
        assert.equal(entryName.includes('..'), false, `ZIP entry "${entryName}" must not contain ".."`);
        assert.equal(entryName.startsWith('/'), false, `ZIP entry "${entryName}" must not be absolute`);
        assert.equal(entryName.startsWith(expectedPrefix), true, `Expected "${entryName}" to start with "${expectedPrefix}"`);
      }
    }
  });

  it('rejects unsupported llm and stitch steps at validation time and fails them explicitly at runtime', async () => {
    const auth = makeAuth();
    const { app, store, runner } = mountTestApp({ defaultAuth: auth, pollsBeforeComplete: 0 });

    for (const badKind of ['llm', 'stitch'] as const) {
      const res = await app.request(workflowAppsApiPath(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: `bad-${badKind}-app`,
          name: `Bad ${badKind} App`,
          orchestratorKind: 'atomic_chain',
          config: {
            steps: [{ id: 'step1', label: 'Unsupported', kind: badKind, promptTemplate: 'Test' }],
          },
        }),
      });
      assert.equal(res.status, 400, `Expected HTTP 400 for unsupported step kind "${badKind}"`);
    }

    // Even if a persisted app definition somehow contains an unsupported llm/stitch step, runtime MUST fail explicitly!
    const createdApp = await store.createApp(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      {
        slug: 'legacy-llm-step-app',
        name: 'Legacy LLM Step App',
        orchestratorKind: 'atomic_chain',
        config: {
          steps: [{ id: 'legacy_llm', label: 'Legacy LLM', kind: 'llm', promptTemplate: 'Hello' }],
        },
      },
    );
    const [run] = await store.createRuns(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      [
        {
          batchId: 'batch_bad_step',
          appSlug: createdApp.slug,
          title: 'Legacy Step Run',
          mode: 'auto',
          input: { title: 'Legacy Step Run' },
          state: buildInitialWorkflowRunState(createdApp, 'auto'),
          actorSnapshot: buildActorSnapshotFromAuth(auth),
        },
      ],
    );

    assert.equal(await runner.tickOnce(), true);
    const after = await store.getRun(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      createdApp.slug,
      run.runId,
    );
    assert.equal(after?.status, 'failed');
    assert.match(after?.errorMessage ?? '', /Unsupported atomic_chain step kind "llm"/);
  });

  it('selects preferred CJK subtitle font, wires fontsdir/FontName, and ships fontconfig + /app/fonts in worker-media', async () => {
    assert.equal(selectPreferredCjkFontFamily(''), null);
    assert.equal(
      selectPreferredCjkFontFamily('DejaVu Sans\nNoto Serif CJK SC,Noto Sans CJK SC\nAR PL UMing CN\n'),
      'Noto Sans CJK SC',
    );
    assert.equal(
      selectPreferredCjkFontFamily('Songti SC\nPingFang SC\n'),
      'PingFang SC',
    );
    assert.equal(
      selectPreferredCjkFontFamily("Custom'Font:Bad,Name\n"),
      'CustomFontBad',
    );

    const subArgs = buildFfmpegSubtitleBurnArgs('/tmp/clean.mp4', '/tmp/subs.srt', '/tmp/final.mp4', {
      fontName: 'Noto Sans CJK SC',
      fontsDir: '/app/fonts/noto',
    });
    const vfIdx = subArgs.indexOf('-vf');
    assert.ok(vfIdx >= 0);
    const vf = subArgs[vfIdx + 1] ?? '';
    assert.match(vf, /:fontsdir='\/app\/fonts\/noto':/);
    assert.match(vf, /FontName=Noto Sans CJK SC,/);
    assert.equal(subArgs[subArgs.indexOf('-protocol_whitelist') + 1], 'file');

    const dockerfile = await readFile(path.resolve('deploy/Dockerfile.services'), 'utf8');
    const mediaStageStart = dockerfile.indexOf('FROM prod-base AS worker-media');
    const renderStageStart = dockerfile.indexOf('FROM prod-base AS worker-render');
    assert.ok(mediaStageStart >= 0 && renderStageStart > mediaStageStart);
    const mediaStage = dockerfile.slice(mediaStageStart, renderStageStart);
    assert.match(mediaStage, /\bfontconfig\b/);
    assert.match(mediaStage, /COPY --from=fonts-catalog --chown=node:node \/app\/fonts \/app\/fonts/);
    assert.match(mediaStage, /fc-cache -f/);
  });

  it('rejects billable mutations with 409 when tagged session user or workspace mismatches current auth (OPEND-9002)', async () => {
    const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const ws1 = '11111111-1111-4111-8111-111111111111';
    const ws2 = '22222222-2222-4222-8222-222222222222';
    const authA1 = makeAuth({ userId: userA, workspaceId: ws1, email: 'alice@example.com' });
    const authB1 = makeAuth({ userId: userB, workspaceId: ws1, email: 'bob@example.com' });
    const authA2 = makeAuth({ userId: userA, workspaceId: ws2, email: 'alice@example.com' });
    const authViewerB1 = makeAuth({ userId: userB, workspaceId: ws1, role: 'viewer', email: 'viewer@example.com' });

    const { app, store } = mountTestApp({
      defaultAuth: authA1,
      authByHeader: { b1: authB1, a2: authA2, viewer: authViewerB1 },
      pollsBeforeComplete: 0,
    });

    const postBatch = (headers: Record<string, string>) =>
      app.request(workflowAppsApiPath('/drama-ad/runs'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          mode: 'confirm_turnaround',
          items: [{ title: 'Session Guard Ad', script: 'Host: Check ownership' }],
        }),
      });

    // 1. Matching session owner tags succeed (201).
    const okRes = await postBatch({
      'x-studio-draft-state': 'owned',
      'x-studio-draft-user-id': userA,
      'x-studio-draft-workspace-id': ws1,
    });
    assert.equal(okRes.status, 201);
    const created = (await okRes.json()) as { runs: Array<{ runId: string }> };
    const createdRunId = created.runs[0]!.runId;

    // 2. Another tab switched accounts (userA -> userB in ws1) while stale tab still sends userA/ws1 -> 409 DRAFT_OWNER_MISMATCH.
    const ownerConflictRes = await postBatch({
      'x-test-actor': 'b1',
      'x-studio-draft-state': 'owned',
      'x-studio-draft-user-id': userA,
      'x-studio-draft-workspace-id': ws1,
    });
    assert.equal(ownerConflictRes.status, 409);
    assert.equal(ownerConflictRes.headers.get('cache-control'), 'private, no-store');
    const ownerBody = (await ownerConflictRes.json()) as {
      code: string;
      current: { user: string; workspace: string; label: string };
    };
    assert.equal(ownerBody.code, 'DRAFT_OWNER_MISMATCH');
    assert.deepEqual(ownerBody.current, { user: userB, workspace: ws1, label: 'bob@example.com' });

    // Confirm no run was created under userB.
    const runsForB = await store.listRuns({ workspaceId: ws1, userId: userB }, 'drama-ad', { limit: 20, scope: 'mine' });
    assert.equal(runsForB.length, 0);

    // Confirm other billable run actions (e.g. confirm / cancel) also reject stale tags with 409.
    const confirmConflictRes = await app.request(workflowAppsApiPath(`/drama-ad/runs/${createdRunId}/confirm`), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-actor': 'b1',
        'x-studio-draft-state': 'owned',
        'x-studio-draft-user-id': userA,
        'x-studio-draft-workspace-id': ws1,
      },
      body: JSON.stringify({}),
    });
    assert.equal(confirmConflictRes.status, 409);

    // 3. Another tab switched workspace (ws1 -> ws2 for userA) while stale tab sends userA/ws1 -> 409 DRAFT_WORKSPACE_MISMATCH.
    const wsConflictRes = await postBatch({
      'x-test-actor': 'a2',
      'x-studio-draft-state': 'owned',
      'x-studio-draft-user-id': userA,
      'x-studio-draft-workspace-id': ws1,
    });
    assert.equal(wsConflictRes.status, 409);
    const wsBody = (await wsConflictRes.json()) as {
      code: string;
      current: { user: string; workspace: string; label: string };
    };
    assert.equal(wsBody.code, 'DRAFT_WORKSPACE_MISMATCH');
    assert.deepEqual(wsBody.current, { user: userA, workspace: ws2, label: 'alice@example.com' });

    const runsInWs2 = await store.listRuns({ workspaceId: ws2, userId: userA }, 'drama-ad', { limit: 20, scope: 'team' });
    assert.equal(runsInWs2.length, 0);

    // 4. Incomplete tagged headers fail closed with 409.
    const malformedRes = await postBatch({
      'x-test-actor': 'a2',
      'x-studio-draft-state': 'owned',
      'x-studio-draft-user-id': userA,
    });
    assert.equal(malformedRes.status, 409);

    // 5. Untagged API/PAT callers keep existing behavior.
    const untaggedRes = await postBatch({ 'x-test-actor': 'a2' });
    assert.equal(untaggedRes.status, 201);

    // 6. Role/scope authorization still takes precedence over 409 session-owner checks so read-only callers get 403.
    const viewerConflictRes = await postBatch({
      'x-test-actor': 'viewer',
      'x-studio-draft-state': 'owned',
      'x-studio-draft-user-id': userA,
      'x-studio-draft-workspace-id': ws1,
    });
    assert.equal(viewerConflictRes.status, 403);
    const viewerBody = (await viewerConflictRes.json()) as { code: string; current?: unknown };
    assert.equal(viewerBody.code, 'FORBIDDEN');
    assert.equal(viewerBody.current, undefined);
  });
});
