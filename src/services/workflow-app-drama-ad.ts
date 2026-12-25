import {
  findDramaAdModelPreset,
  workflowAssetContentPath,
  type WorkflowAppArtifactRecord,
  type WorkflowAppDefinition,
  type WorkflowAppDramaAdConfig,
  type WorkflowAppRunRecord,
  type WorkflowAppRunState,
  type WorkflowAppShotState,
  type WorkflowAppStepStatus,
} from '../../shared/workflow-apps.ts';
import type { Model } from '../../shared/gateway.ts';
import { generationOptions } from '../../shared/generation-options.ts';
import type { AuthContext } from '../contracts/auth.ts';
import type { Logger } from '../infra/logger.ts';
import type { MediaJobPort } from '../routes/models.ts';
import {
  DEFAULT_DRAMA_AD_CONFIG,
  pad2,
  parseMediaJobPayload,
  resolveLiveImageModel,
  runArtifactUrl,
  upsertStep,
  upsertTrace,
  type ParsedMediaJobResult,
  type WorkflowAppAssetByteReader,
  type WorkflowAppLlmPort,
} from './workflow-app-runner-helpers.ts';
import type { WorkflowAppStitchPort } from './workflow-app-stitcher.ts';
import type { WorkflowAppsStore } from './workflow-apps-store.ts';

export interface DramaAdRunnerContext {
  readonly store: WorkflowAppsStore;
  readonly mediaJobs: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'>;
  readonly listModels?: (auth: AuthContext) => Promise<readonly Model[]>;
  readonly readAssetBytes?: WorkflowAppAssetByteReader;
  readonly llm: WorkflowAppLlmPort;
  readonly stitcher: WorkflowAppStitchPort;
  readonly logger?: Logger;
  readonly workerId: string;
  readonly leaseMs: number;
}

function stripProviderPrefix(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  return trimmed.includes(':') ? trimmed.slice(trimmed.indexOf(':') + 1).trim() || undefined : trimmed;
}

async function cancelOrphanJob(
  ctx: DramaAdRunnerContext,
  actor: AuthContext,
  runId: string,
  jobId: string | undefined,
): Promise<void> {
  if (!jobId) return;
  await ctx.mediaJobs.cancelJob(actor, jobId).catch((error) => {
    // fail-open: best-effort cancellation when a concurrently cancelled/fenced run drops a newly submitted job.
    ctx.logger?.warn('Failed to cancel orphaned workflow media job after lease/cancel fence', {
      runId,
      jobId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

async function loadLiveModels(ctx: DramaAdRunnerContext, actor: AuthContext): Promise<readonly Model[]> {
  if (!ctx.listModels) return [];
  try {
    return await ctx.listModels(actor);
  } catch {
    // fail-open: fall back to configured model ID when live catalog lookup is unavailable.
    return [];
  }
}

export async function advanceDramaAdRun(
  ctx: DramaAdRunnerContext,
  app: WorkflowAppDefinition,
  run: WorkflowAppRunRecord,
  actor: AuthContext,
): Promise<void> {
  const preset = findDramaAdModelPreset(run.input.modelPresetId);
  const requestedImageModel = stripProviderPrefix(run.input.imageModel);
  const requestedVideoModel = stripProviderPrefix(run.input.videoModel);
  const cfg: WorkflowAppDramaAdConfig = {
    ...DEFAULT_DRAMA_AD_CONFIG,
    ...app.config.dramaAd,
    ...(requestedImageModel ? { imageModel: requestedImageModel } : {}),
    videoModel: requestedVideoModel ?? preset.modelId,
  };
  const nowIso = new Date().toISOString();
  let state: WorkflowAppRunState = run.state;

  // Stage 1A: Script breakdown & cinematography plan (atomic LLM)
  if (!state.plan) {
    if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) {
      return;
    }
    const requestId = `${run.runId}_llm_plan`;
    const plan = await ctx.llm.planDramaAd({
      title: run.title,
      script: run.input.script || run.title,
      adaptationNote: run.input.adaptationNote,
      config: cfg,
      requestId,
    });

    const finishedIso = new Date().toISOString();
    const outputs: Record<string, WorkflowAppArtifactRecord> = {
      ...state.outputs,
      storyboard: {
        slot: 'storyboard',
        label: 'Storyboard',
        kind: 'json',
        mimeType: 'application/json; charset=utf-8',
        url: runArtifactUrl(run.appSlug, run.runId, 'storyboard'),
        summary: `${plan.beats.length} shots · ${plan.characters.length} characters`,
      },
      subtitles: {
        slot: 'subtitles',
        label: 'Subtitles',
        kind: 'subtitle',
        mimeType: 'text/plain; charset=utf-8',
        url: runArtifactUrl(run.appSlug, run.runId, 'subtitles'),
        summary: `SRT · ${plan.beats.length} cues`,
      },
    };

    const shots: WorkflowAppShotState[] = plan.beats.map((beat) => ({
      index: beat.index,
      slot: `shot_${pad2(beat.index)}`,
      label: `Clip ${pad2(beat.index)}`,
      version: 1,
      durationSec: beat.durationSec,
      camera: beat.camera,
      dialogue: beat.dialogue,
      visualPrompt: beat.visualPrompt,
      status: 'pending',
    }));

    state = {
      ...state,
      plan,
      shots,
      outputs,
      steps: upsertStep(state.steps, 'plan', {
        status: 'succeeded',
        startedAt: nowIso,
        finishedAt: finishedIso,
        summary: `${plan.characters.length} characters · ${plan.beats.length} shots`,
      }),
      traces: upsertTrace(state.traces, {
        id: `trace_${requestId}`,
        stepId: 'plan',
        operation: 'atomic_llm',
        model: cfg.llmModel,
        requestId,
        status: 'succeeded',
        startedAt: nowIso,
        finishedAt: finishedIso,
        detail: `${plan.beats.length} beats + SRT`,
      }),
    };

    await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
      status: 'running',
      currentStep: 'turnaround',
      state,
      expectedLeaseOwner: ctx.workerId,
      releaseLease: true,
      nextPollDelayMs: 0,
    });
    return;
  }

  // Stage 1B: Character Turnaround Sheet (atomic Image via `mediaJobs`, versioned for V1/V2 rerolls)
  if (!state.turnaround || state.turnaround.status !== 'succeeded') {
    const turnaroundVersion = state.turnaround?.version ?? 1;
    const requestId = `${run.runId}_img_turnaround_v${turnaroundVersion}`;
    let turnaround = state.turnaround;

    if (!turnaround?.mediaJobId) {
      if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) {
        return;
      }
      const liveModels = await loadLiveModels(ctx, actor);
      const resolvedImage = resolveLiveImageModel(cfg.imageModel, liveModels, '3:2');
      const castDesc = state.plan.characters
        .map((c) => `${c.name}: ${c.appearance}; wardrobe: ${c.wardrobe}`)
        .join(' | ');
      const adjustSuffix = turnaround?.feedback?.trim() ? ` Refinement: ${turnaround.feedback.trim()}.` : '';
      const prompt = `${cfg.turnaroundPromptPrefix}. Style: ${state.plan.visualStyle}. Characters: ${castDesc}.${
        run.input.adaptationNote?.trim() ? ` Adaptation note: ${run.input.adaptationNote.trim()}.` : ''
      }${adjustSuffix}`;

      const submitted = parseMediaJobPayload(
        await ctx.mediaJobs.submitGeneration(actor, {
          modality: 'image',
          mode: 'text-to-image',
          model: resolvedImage.modelId,
          prompt,
          requestId,
          name: `${run.title} - Turnaround V${turnaroundVersion}`,
          parameters: resolvedImage.parameters,
        }),
      );

      turnaround = {
        version: turnaroundVersion,
        prompt,
        mediaJobId: submitted.jobId,
        assetId: submitted.assetId,
        versionId: submitted.versionId,
        feedback: turnaround?.feedback,
        versions: turnaround?.versions ?? [],
        status:
          submitted.state === 'completed'
            ? 'succeeded'
            : submitted.state === 'failed' || submitted.state === 'cancelled'
              ? 'failed'
              : 'running',
        progress: submitted.progress,
        stage: submitted.stage,
        error: submitted.error,
      };
      state = {
        ...state,
        turnaround,
        steps: upsertStep(state.steps, 'turnaround', {
          status: turnaround.status,
          startedAt: nowIso,
          mediaJobIds: submitted.jobId ? [submitted.jobId] : [],
        }),
        traces: upsertTrace(state.traces, {
          id: `trace_${requestId}`,
          stepId: 'turnaround',
          operation: 'atomic_image',
          model: resolvedImage.modelId,
          requestId,
          status:
            submitted.state === 'completed'
              ? 'succeeded'
              : submitted.state === 'failed'
                ? 'failed'
                : 'running',
          startedAt: nowIso,
          mediaJobId: submitted.jobId,
        }),
      };

      const persisted = await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
        status: 'running',
        currentStep: 'turnaround',
        state,
        expectedLeaseOwner: ctx.workerId,
        releaseLease: false,
      });
      if (!persisted) {
        await cancelOrphanJob(ctx, actor, run.runId, submitted.jobId);
        return;
      }
    } else {
      const polled = parseMediaJobPayload(await ctx.mediaJobs.getJob(actor, turnaround.mediaJobId));
      const existingTraceModel = state.traces.find((tr) => tr.requestId === requestId)?.model ?? cfg.imageModel;
      turnaround = {
        ...turnaround,
        assetId: polled.assetId ?? turnaround.assetId,
        versionId: polled.versionId ?? turnaround.versionId,
        status:
          polled.state === 'completed'
            ? 'succeeded'
            : polled.state === 'failed' || polled.state === 'cancelled'
              ? 'failed'
              : 'running',
        progress: polled.progress ?? turnaround.progress,
        stage: polled.stage ?? turnaround.stage,
        error: polled.error,
      };
      state = {
        ...state,
        turnaround,
        traces: upsertTrace(state.traces, {
          id: `trace_${requestId}`,
          stepId: 'turnaround',
          operation: 'atomic_image',
          model: existingTraceModel,
          requestId,
          status:
            polled.state === 'completed'
              ? 'succeeded'
              : polled.state === 'failed'
                ? 'failed'
                : polled.state === 'cancelled'
                  ? 'cancelled'
                  : 'running',
          startedAt: nowIso,
          ...(polled.state === 'completed' || polled.state === 'failed' ? { finishedAt: nowIso } : {}),
          mediaJobId: turnaround.mediaJobId,
          ...(polled.error ? { detail: polled.error } : {}),
        }),
      };
    }

    if (turnaround.status === 'failed') {
      await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
        status: 'failed',
        currentStep: 'turnaround',
        errorMessage: turnaround.error || 'Turnaround image generation failed',
        state: {
          ...state,
          steps: upsertStep(state.steps, 'turnaround', {
            status: 'failed',
            finishedAt: nowIso,
            error: turnaround.error || 'Turnaround image generation failed',
          }),
        },
        expectedLeaseOwner: ctx.workerId,
        releaseLease: true,
      });
      return;
    }

    if (turnaround.status !== 'succeeded') {
      await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
        status: 'running',
        currentStep: 'turnaround',
        state,
        expectedLeaseOwner: ctx.workerId,
        releaseLease: true,
        nextPollDelayMs: 2_500,
      });
      return;
    }

    const url =
      turnaround.assetId && turnaround.versionId
        ? workflowAssetContentPath(turnaround.assetId, turnaround.versionId)
        : runArtifactUrl(run.appSlug, run.runId, 'turnaround');
    const existingVersions = turnaround.versions ?? [];
    const currentVersionEntry = {
      version: turnaroundVersion,
      prompt: turnaround.prompt,
      note: turnaround.feedback,
      mediaJobId: turnaround.mediaJobId,
      assetId: turnaround.assetId,
      versionId: turnaround.versionId,
      url,
      createdAt: nowIso,
    };
    const mergedVersions = existingVersions.some((v) => v.version === turnaroundVersion)
      ? existingVersions.map((v) => (v.version === turnaroundVersion ? currentVersionEntry : v))
      : [...existingVersions, currentVersionEntry];
    const turnaroundDone = { ...turnaround, url, progress: 100, stage: 'completed', versions: mergedVersions };
    const outputs: Record<string, WorkflowAppArtifactRecord> = {
      ...state.outputs,
      turnaround: {
        slot: 'turnaround',
        label: `Turnaround V${turnaroundVersion}`,
        kind: 'image',
        mimeType: 'image/png',
        assetId: turnaroundDone.assetId,
        versionId: turnaroundDone.versionId,
        url,
        summary: `3:2 character turnaround (V${turnaroundVersion})`,
      },
    };

    const needsConfirm = run.mode === 'confirm_turnaround' && !turnaroundDone.confirmedAt;
    let nextSteps = upsertStep(state.steps, 'turnaround', {
      status: 'succeeded',
      finishedAt: nowIso,
      summary: `Turnaround V${turnaroundVersion} ready`,
    });
    nextSteps = upsertStep(nextSteps, 'confirm_turnaround', {
      status: needsConfirm ? 'awaiting_confirmation' : 'skipped',
      ...(needsConfirm ? { startedAt: nowIso, summary: 'Awaiting turnaround approval' } : {}),
    });

    state = {
      ...state,
      turnaround: turnaroundDone,
      outputs,
      steps: nextSteps,
      spentUsd: Number(((state.spentUsd ?? 0) + preset.castUsd).toFixed(2)),
    };

    await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
      status: needsConfirm ? 'awaiting_confirmation' : 'running',
      currentStep: needsConfirm ? 'confirm_turnaround' : 'shots',
      state,
      expectedLeaseOwner: ctx.workerId,
      releaseLease: true,
      nextPollDelayMs: 0,
    });
    return;
  }

  if (run.mode === 'confirm_turnaround' && !state.turnaround.confirmedAt) {
    await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
      status: 'awaiting_confirmation',
      currentStep: 'confirm_turnaround',
      expectedLeaseOwner: ctx.workerId,
      releaseLease: true,
    });
    return;
  }

  // Stage 2A: Concurrent 6-way atomic video generation (`mediaJobs`)
  const existingShots = state.shots ?? [];
  const allShotsDone = existingShots.length > 0 && existingShots.every((s) => s.status === 'succeeded');

  if (!allShotsDone) {
    const liveModels = await loadLiveModels(ctx, actor);
    const videoCandidates = [cfg.videoModel, ...(preset.fallbackModelIds ?? [])];
    const liveVideoModels = liveModels.filter((m) => m.modality === 'video');
    const matchedVideoModel =
      videoCandidates
        .map((candidate) => liveVideoModels.find((m) => m.modelId === candidate))
        .find((m): m is Model => Boolean(m)) ?? liveVideoModels[0];
    const resolvedVideoModelId = matchedVideoModel?.modelId ?? cfg.videoModel;
    const turnaroundRef =
      state.turnaround.assetId && state.turnaround.versionId
        ? [{ assetId: state.turnaround.assetId, versionId: state.turnaround.versionId, role: 'first_frame' as const }]
        : [];
    const feedbackNote = state.turnaround.feedback?.trim()
      ? ` User adjustment: ${state.turnaround.feedback.trim()}.`
      : '';

    const videoGenOpts = matchedVideoModel ? generationOptions(matchedVideoModel, turnaroundRef.length > 0) : undefined;
    const ratioField = videoGenOpts?.fields.find((f) => f.key === 'ratio');
    const durationField = videoGenOpts?.fields.find((f) => f.key === 'duration');
    const defaultModelDuration =
      typeof durationField?.default === 'number' && Number.isFinite(durationField.default) && durationField.default > 0
        ? Math.round(durationField.default)
        : 5;

    const hasFirstFrameRef = turnaroundRef.length > 0;
    const pickTextToVideoRatio = (): string | undefined => {
      if (hasFirstFrameRef) return undefined;
      if (!matchedVideoModel) return cfg.aspectRatio;
      if (!ratioField) return undefined;
      const choices = (ratioField.choices ?? []).map((c) => String(c.value));
      if (choices.length === 0) return cfg.aspectRatio;
      if (choices.includes(cfg.aspectRatio)) return cfg.aspectRatio;
      if (typeof ratioField.default === 'string' && choices.includes(ratioField.default)) {
        return ratioField.default;
      }
      return undefined;
    };
    const resolvedRatio = pickTextToVideoRatio();

    const updatedShots: WorkflowAppShotState[] = [];
    let traces = state.traces;
    const outputs: Record<string, WorkflowAppArtifactRecord> = { ...state.outputs };

    for (let i = 0; i < existingShots.length; i += 1) {
      const shot = existingShots[i];
      if (shot.status === 'succeeded') {
        updatedShots.push(shot);
        continue;
      }
      const shotVersion = shot.version || 1;
      const requestId = `${run.runId}_vid_${shot.slot}_v${shotVersion}`;
      const isNewSubmission = !shot.mediaJobId;
      let result: ParsedMediaJobResult;
      let effectiveDurationSec = shot.durationSec;

      if (isNewSubmission) {
        // Renew lease & verify run has not been cancelled/rerolled before incurring a new video generation.
        const stillOwned = await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs);
        if (!stillOwned) {
          return;
        }
        effectiveDurationSec = defaultModelDuration;
        const videoParams: Record<string, unknown> = resolvedRatio ? { ratio: resolvedRatio } : {};
        result = parseMediaJobPayload(
          await ctx.mediaJobs.submitGeneration(actor, {
            modality: 'video',
            mode: 'text-to-video',
            model: resolvedVideoModelId,
            prompt: `${shot.visualPrompt}${feedbackNote}`,
            requestId,
            name: `${run.title} - ${shot.label} v${shotVersion}`,
            parameters: videoParams,
            ...(turnaroundRef.length > 0 ? { references: turnaroundRef } : {}),
          }),
        );
      } else {
        result = parseMediaJobPayload(await ctx.mediaJobs.getJob(actor, shot.mediaJobId!));
      }

      const shotStatus: WorkflowAppStepStatus =
        result.state === 'completed'
          ? 'succeeded'
          : result.state === 'failed' || result.state === 'cancelled'
            ? 'failed'
            : 'running';
      const assetId = result.assetId ?? shot.assetId;
      const versionId = result.versionId ?? shot.versionId;
      const url = assetId && versionId ? workflowAssetContentPath(assetId, versionId) : shot.url;
      const nextShotVersions =
        shotStatus === 'succeeded'
          ? [
              ...(shot.versions ?? []).filter((v) => v.version !== shotVersion),
              {
                version: shotVersion,
                mediaJobId: result.jobId || shot.mediaJobId,
                assetId,
                versionId,
                url,
                createdAt: nowIso,
              },
            ]
          : shot.versions;

      const updatedShot: WorkflowAppShotState = {
        ...shot,
        durationSec: effectiveDurationSec,
        version: shotVersion,
        mediaJobId: result.jobId || shot.mediaJobId,
        assetId,
        versionId,
        url,
        status: shotStatus,
        progress:
          shotStatus === 'succeeded'
            ? 100
            : shotStatus === 'failed'
              ? 0
              : result.progress ?? shot.progress,
        stage:
          shotStatus === 'succeeded'
            ? 'completed'
            : shotStatus === 'failed'
              ? 'failed'
              : result.stage ?? shot.stage,
        error: result.error,
        versions: nextShotVersions,
      };
      updatedShots.push(updatedShot);

      traces = upsertTrace(traces, {
        id: `trace_${requestId}`,
        stepId: 'shots',
        operation: 'atomic_video',
        model: resolvedVideoModelId,
        requestId,
        status:
          result.state === 'completed'
            ? 'succeeded'
            : result.state === 'failed'
              ? 'failed'
              : result.state === 'cancelled'
                ? 'cancelled'
                : 'running',
        startedAt: nowIso,
        ...(result.state === 'completed' || result.state === 'failed' ? { finishedAt: nowIso } : {}),
        mediaJobId: result.jobId || shot.mediaJobId,
        detail: result.error ?? `${shot.label} (${effectiveDurationSec}s)`,
      });

      if (shotStatus === 'succeeded') {
        outputs[shot.slot] = {
          slot: shot.slot,
          label: shot.label,
          kind: 'video',
          mimeType: 'video/mp4',
          assetId,
          versionId,
          url: url ?? runArtifactUrl(run.appSlug, run.runId, shot.slot),
          summary: `${effectiveDurationSec}s`,
        };
      }

      if (isNewSubmission) {
        // Persist newly submitted jobId immediately under lease fence; cancel the orphaned job if run was cancelled/fenced mid-submit.
        const snapshotShots = [...updatedShots, ...existingShots.slice(i + 1)];
        const snapshotState: WorkflowAppRunState = {
          ...state,
          shots: snapshotShots,
          outputs,
          traces,
          steps: upsertStep(state.steps, 'shots', {
            status: 'running',
            startedAt: state.steps.find((s) => s.id === 'shots')?.startedAt ?? nowIso,
            mediaJobIds: snapshotShots.map((s) => s.mediaJobId).filter((id): id is string => Boolean(id)),
          }),
        };
        const persisted = await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
          status: 'running',
          currentStep: 'shots',
          state: snapshotState,
          expectedLeaseOwner: ctx.workerId,
          releaseLease: false,
        });
        if (!persisted) {
          await cancelOrphanJob(ctx, actor, run.runId, result.jobId);
          return;
        }
        state = snapshotState;
      }
    }

    const failedShots = updatedShots.filter((s) => s.status === 'failed');
    const failedShot = failedShots[0];
    const anyActive = updatedShots.some((s) => s.status === 'running' || s.status === 'pending');
    const doneCount = updatedShots.filter((s) => s.status === 'succeeded').length;
    const allCompleted = updatedShots.length > 0 && doneCount === updatedShots.length;

    state = {
      ...state,
      shots: updatedShots,
      outputs,
      traces,
      steps: upsertStep(state.steps, 'shots', {
        status: allCompleted ? 'succeeded' : !anyActive && failedShot ? 'failed' : 'running',
        startedAt: state.steps.find((s) => s.id === 'shots')?.startedAt ?? nowIso,
        ...((!anyActive && failedShot) || allCompleted ? { finishedAt: nowIso } : {}),
        mediaJobIds: updatedShots.map((s) => s.mediaJobId).filter((id): id is string => Boolean(id)),
        summary: `${doneCount}/${updatedShots.length} clips ready`,
        ...(failedShot ? { error: failedShot.error || `${failedShot.label} failed` } : {}),
      }),
    };

    if (!anyActive && failedShot) {
      await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
        status: 'failed',
        currentStep: 'shots',
        errorMessage: `${failedShot.label}: ${failedShot.error || 'Video generation failed'}`,
        state,
        expectedLeaseOwner: ctx.workerId,
        releaseLease: true,
      });
      return;
    }

    await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
      status: 'running',
      currentStep: allCompleted ? 'stitch' : 'shots',
      state,
      expectedLeaseOwner: ctx.workerId,
      releaseLease: true,
      nextPollDelayMs: allCompleted ? 0 : 3_000,
    });
    return;
  }

  // Stage 2B: Atomic FFmpeg stitch (clean + subtitled final) & S3 persistence
  if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) {
    return;
  }
  const versionSig = existingShots.map((s) => `v${s.version || 1}`).join('_');
  const stitchRequestId = `${run.runId}:ffmpeg_stitch_${versionSig}`;
  const clips: { index: number; buffer: Buffer }[] = [];
  for (const shot of existingShots) {
    if (!ctx.readAssetBytes || !shot.assetId || !shot.versionId) {
      throw new Error(`Missing clip asset reference or reader for ${shot.label} (${shot.slot})`);
    }
    const buf = await ctx.readAssetBytes({
      auth: actor,
      workspaceId: run.workspaceId,
      assetId: shot.assetId,
      versionId: shot.versionId,
    });
    if (!buf || buf.byteLength === 0) {
      throw new Error(`Missing or unreadable video clip bytes for ${shot.label} (${shot.slot})`);
    }
    clips.push({ index: shot.index, buffer: buf });
  }

  if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) {
    return;
  }

  // Periodically renew the lease during long FFmpeg encodes so another replica never steals the run at 90s.
  const renewEveryMs = Math.max(5_000, Math.floor(ctx.leaseMs / 3));
  const renewTimer = setInterval(() => {
    void ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs).catch((error) => {
      // fail-open: periodic lease heartbeat will retry on the next interval; final updateRunProgress still checks expectedLeaseOwner.
      ctx.logger?.warn('Workflow stitch lease heartbeat failed', {
        runId: run.runId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, renewEveryMs);
  renewTimer.unref();

  let stitchResult;
  try {
    stitchResult = await ctx.stitcher.stitchDramaAd({
      workspaceId: run.workspaceId,
      runId: run.runId,
      clips,
      srt: state.plan.srt,
    });
  } finally {
    clearInterval(renewTimer);
  }

  const totalSec = stitchResult.durationSec ?? existingShots.reduce((acc, s) => acc + s.durationSec, 0);
  const finishedMs = Date.now();
  const finishedIso = new Date(finishedMs).toISOString();
  const outputs: Record<string, WorkflowAppArtifactRecord> = {
    ...state.outputs,
    final: {
      slot: 'final',
      label: 'Final Video',
      kind: 'video',
      mimeType: 'video/mp4',
      storageKey: stitchResult.finalStorageKey,
      url: `${runArtifactUrl(run.appSlug, run.runId, 'final')}?v=${finishedMs}`,
      bytes: stitchResult.finalBytes,
      summary: `${totalSec}s · burned subtitles`,
    },
    rough_cut: {
      slot: 'rough_cut',
      label: 'Rough Cut',
      kind: 'video',
      mimeType: 'video/mp4',
      storageKey: stitchResult.cleanStorageKey,
      url: `${runArtifactUrl(run.appSlug, run.runId, 'rough_cut')}?v=${finishedMs}`,
      bytes: stitchResult.cleanBytes,
      summary: `${totalSec}s · auto assembly`,
    },
    clean: {
      slot: 'clean',
      label: 'Clean Cut',
      kind: 'video',
      mimeType: 'video/mp4',
      storageKey: stitchResult.cleanStorageKey,
      url: `${runArtifactUrl(run.appSlug, run.runId, 'clean')}?v=${finishedMs}`,
      bytes: stitchResult.cleanBytes,
      summary: `${totalSec}s · subtitle-free`,
    },
  };

  const totalVideoUsd = existingShots.reduce(
    (sum, s) => sum + ((s.version || 1) > 1 ? preset.shotUsd * ((s.version || 1) - 1) : 0),
    preset.videoUsd,
  );
  const turnaroundCount = Math.max(1, state.turnaround.versions?.length ?? state.turnaround.version ?? 1);
  const spentUsd = Number((turnaroundCount * preset.castUsd + totalVideoUsd).toFixed(2));

  state = {
    ...state,
    outputs,
    spentUsd,
    steps: upsertStep(state.steps, 'stitch', {
      status: 'succeeded',
      startedAt: nowIso,
      finishedAt: finishedIso,
      summary: stitchResult.usedFfmpeg ? `FFmpeg stitched (${totalSec}s with subtitles)` : `Stitched (${totalSec}s)`,
    }),
    traces: upsertTrace(state.traces, {
      id: `trace_${stitchRequestId}`,
      stepId: 'stitch',
      operation: 'atomic_stitch',
      model: 'ffmpeg-concat-srt',
      requestId: stitchRequestId,
      status: 'succeeded',
      startedAt: nowIso,
      finishedAt: finishedIso,
      detail: `${existingShots.length} clips -> clean.mp4 + final.mp4`,
    }),
  };

  await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
    status: 'succeeded',
    currentStep: 'completed',
    state,
    expectedLeaseOwner: ctx.workerId,
    releaseLease: true,
  });
}
