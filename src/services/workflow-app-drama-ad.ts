import { dramaVideoResolution, incompatibleDramaClip, supportsDramaProductReference } from '../../shared/drama-ad-video.ts';
import { commerceSchedule } from '../../shared/drama-ad-template.ts';
import {
  DRAMA_AD_MODEL_PRESETS,
  findDramaAdModelPreset,
  workflowAssetContentPath,
  type WorkflowAppArtifactRecord,
  type WorkflowAppDefinition,
  type WorkflowAppDramaAdConfig,
  type WorkflowAppDramaPlan,
  type WorkflowAppRunInput,
  type WorkflowAppRunRecord,
  type WorkflowAppRunState,
  type WorkflowAppShotState,
  type WorkflowAppStepStatus,
} from '../../shared/workflow-apps.ts';
import { resumableJob, type GenerationJob, type Model } from '../../shared/gateway.ts';
import { hasScope, type AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';
import type { Logger } from '../infra/logger.ts';
import type { MediaJobPort } from '../routes/models.ts';
import {
  DEFAULT_DRAMA_AD_CONFIG,
  buildDramaAdTurnaroundPrompt,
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
import {
  compileDramaAdVideoPrompt,
  detectDramaScriptLanguage,
  estimateNaturalShotDurationSec,
  resolveDramaAdVideoTarget,
  snapVideoDurationToModel,
  verifyDramaSourceTimeline,
} from './workflow-app-drama-director.ts';
import { normalizeGatewayErrorMessage } from './model-gateway.ts';
import { WorkflowAppLeaseLostError } from './workflow-app-llm.ts';
import { authoredDramaPlan } from './workflow-app-drama-template.ts';
import { DramaClipAspectError, DramaClipDurationError, type WorkflowAppStitchPort } from './workflow-app-stitcher.ts';
import type { WorkflowAppsStore } from './workflow-apps-store.ts';

// Stagger dispatch by a poll interval, without waiting for earlier renders to finish.
const MAX_NEW_ACTIVE_CLIPS_PER_TICK = 2;

type ProductReference = NonNullable<WorkflowAppRunInput['productReference']>;

export type ResolveDramaProducts = (
  actor: AuthContext, references: readonly ProductReference[],
) => Promise<readonly (ProductReference & { modality: string; mimeType: string; sizeBytes: number })[]>;

export interface DramaAdRunnerContext {
  readonly resolveProducts?: ResolveDramaProducts;
  readonly store: WorkflowAppsStore;
  readonly mediaJobs: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'> & Partial<Pick<MediaJobPort, 'resumeJob'>>;
  readonly listModels?: (auth: AuthContext) => Promise<readonly Model[]>;
  readonly readAssetBytes?: WorkflowAppAssetByteReader;
  readonly llm: WorkflowAppLlmPort;
  readonly stitcher: WorkflowAppStitchPort;
  readonly logger?: Logger;
  readonly workerId: string;
  readonly leaseMs: number;
}

// Resuming or rerolling must reproduce the timing used for the paid storyboard.
function savedTimelineMode(plan: WorkflowAppDramaPlan) {
  if (plan.timingMode === 'smart' && !plan.timingVersion) return 'smart-v1';
  return plan.timingMode ?? 'legacy';
}

function stripProviderPrefix(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  return trimmed.includes(':') ? trimmed.slice(trimmed.indexOf(':') + 1).trim() || undefined : trimmed;
}

function dramaAdConfig(app: WorkflowAppDefinition, input: WorkflowAppRunInput): WorkflowAppDramaAdConfig {
  return {
    ...DEFAULT_DRAMA_AD_CONFIG,
    ...app.config.dramaAd,
    imageModel: stripProviderPrefix(input.imageModel) ?? app.config.dramaAd?.imageModel ?? DEFAULT_DRAMA_AD_CONFIG.imageModel,
    videoModel: stripProviderPrefix(input.videoModel) ?? findDramaAdModelPreset(input.modelPresetId).modelId,
  };
}

// Reuse the same ACL-aware resolver as mediaJobs. Never use the stitcher's
// system/blob fallback to load a user-supplied reference. Check all items
// before enqueueing, then recheck access and model support before paid steps.
export async function preflightDramaProducts(
  deps: Pick<DramaAdRunnerContext, 'resolveProducts' | 'listModels'>,
  actor: AuthContext,
  app: WorkflowAppDefinition,
  inputs: readonly WorkflowAppRunInput[],
  videoOnly = false,
  useSheetOnly?: boolean,
): Promise<readonly Model[]> {
  const items = inputs.filter((input): input is WorkflowAppRunInput & { productReference: ProductReference } =>
    Boolean(input.productReference));
  if (!items.length) return [];
  if (app.orchestratorKind !== 'drama_ad') {
    throw new CloudError('INVALID_ARGUMENT', 'Product photos require a drama ad script.', { status: 400 });
  }
  if (!hasScope(actor, 'assets:read')) {
    throw new CloudError('INSUFFICIENT_SCOPE', 'Missing required scope: assets:read', { status: 403 });
  }
  if (!deps.resolveProducts || !deps.listModels) {
    throw new CloudError('SERVICE_UNAVAILABLE', 'Product photo validation is unavailable.', { status: 503 });
  }
  const key = (ref: ProductReference) => `${ref.assetId}/${ref.versionId}`;
  const refs = new Map(items.map(({ productReference }) => [key(productReference), productReference]));
  const resolved = await deps.resolveProducts(actor, [...refs.values()]);
  const photos = new Map(resolved.map(asset => [key(asset), asset]));
  for (const id of refs.keys()) {
    const asset = photos.get(id);
    if (!asset) throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'Product photo unavailable.', { status: 404 });
    if (asset.modality !== 'image' || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType) ||
      !Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes < 1 || asset.sizeBytes > 10 * 1024 * 1024) {
      throw new CloudError('INVALID_ARGUMENT', 'Use a JPEG, PNG or WebP product photo up to 10 MB.', { status: 400 });
    }
  }
  const unavailable = (cause?: unknown) => new CloudError(
    'SERVICE_UNAVAILABLE', 'Cannot check product photo model support. Please retry.', { status: 503, cause },
  );
  const models = await deps.listModels(actor).catch(cause => { throw unavailable(cause); });
  if (!models.length) throw unavailable();
  for (const item of items) {
    const photo = photos.get(key(item.productReference));
    const config = dramaAdConfig(app, item);
    // A producer's reference must never be silently dropped or routed to another model.
    const image = models.find(m => m.modality === 'image' && m.modelId === config.imageModel);
    const video = models.find(m => m.modality === 'video' && m.modelId === config.videoModel);
    if (!videoOnly && !supportsDramaProductReference(image, photo)) {
      throw new CloudError('INVALID_ARGUMENT', 'Select an image model that accepts a product photo.', { status: 400 });
    }
    const sheetOnly = useSheetOnly ?? Boolean(commerceSchedule(
      item.script || item.title, config.shotCount, item.timingMode, item.adaptationNote,
    ));
    if (sheetOnly) {
      if (!video || incompatibleDramaClip(video, [], config.aspectRatio) === 0) {
        throw new CloudError('INVALID_ARGUMENT', 'Select a model that accepts a cast reference for portrait video.', { status: 400 });
      }
    } else if (!supportsDramaProductReference(video, photo) || incompatibleDramaClip(video, [], config.aspectRatio) === 0) {
      throw new CloudError('INVALID_ARGUMENT', 'Select a video model that accepts two reference images.', { status: 400 });
    }
  }
  return models;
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

function checkTemplateModel(
  models: readonly Model[], cfg: WorkflowAppDramaAdConfig, shots: readonly { durationSec: number }[],
): void {
  const video = models.find(m => m.modality === 'video' && m.modelId === cfg.videoModel);
  if (!video || cfg.aspectRatio !== '9:16') {
    throw new Error('The selected model is unavailable for the 9:16 template. Choose another model.');
  }
  const issue = incompatibleDramaClip(video, shots, cfg.aspectRatio);
  if (issue !== undefined) {
    const reason = issue === 0 ? 'use a cast reference for portrait video' : `render ${issue}s clips`;
    throw new Error(`The selected video model cannot ${reason}. Choose another model before generating.`);
  }
}

export async function advanceDramaAdRun(
  ctx: DramaAdRunnerContext,
  app: WorkflowAppDefinition,
  run: WorkflowAppRunRecord,
  actor: AuthContext,
): Promise<void> {
  const preset = findDramaAdModelPreset(run.input.modelPresetId);
  const cfg = dramaAdConfig(app, run.input);
  const product = run.input.productReference;
  const hasProductReference = Boolean(product);
  const nowIso = new Date().toISOString();
  let state: WorkflowAppRunState = run.state;

  // Stage 1A: Preserve authored direction or request the director plan through Pilot.
  if (!state.plan) {
    if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) {
      return;
    }
    const script = run.input.script || run.title;
    const schedule = ctx.llm.commerceDirector
      ? commerceSchedule(script, cfg.shotCount, run.input.timingMode, run.input.adaptationNote)
      : undefined;
    const models = product ? await preflightDramaProducts(ctx, actor, app, [run.input]) : undefined;
    const authored = await authoredDramaPlan(script, run.input.adaptationNote);
    if (schedule && !authored) {
      const live = models ?? await loadLiveModels(ctx, actor);
      checkTemplateModel(live, cfg, schedule.timeline.shots);
    }
    const requestId = `${run.runId}_llm_plan`;
    let plan: WorkflowAppDramaPlan;
    try {
      plan = authored ?? await ctx.llm.planDramaAd({
        title: run.title,
        script,
        commerce: schedule,
        timingMode: run.input.timingMode,
        hasProductReference,
        adaptationNote: run.input.adaptationNote,
        config: cfg,
        requestId,
        actor,
        onHeartbeat: () => ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs),
      });
    } catch (error) {
      if (error instanceof WorkflowAppLeaseLostError) {
        return;
      }
      throw error;
    }

    if (schedule && plan.templateId !== schedule.templateId) {
      throw new Error('The packaged director is unavailable. No images or videos were submitted.');
    }
    if (run.input.timingMode === 'original' && (!plan.sourceTimeline || plan.timingMode !== 'original')) {
      throw new Error('The storyboard did not preserve the requested original timing.');
    }
    if (plan.sourceTimeline) {
      verifyDramaSourceTimeline(run.input.script || run.title, cfg.shotCount, plan.beats, savedTimelineMode(plan), plan.templateId);
    }
    const shots: WorkflowAppShotState[] = plan.beats.map((beat) => ({
      index: beat.index,
      slot: `shot_${pad2(beat.index)}`,
      label: `Clip ${pad2(beat.index)}`,
      version: 1,
      durationSec: beat.durationSec,
      camera: beat.camera,
      dialogue: beat.dialogue,
      ...(beat.lines?.length ? { lines: beat.lines } : {}),
      visualPrompt: beat.visualPrompt,
      status: 'pending',
    }));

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
        summary: `SRT · ${plan.srt.match(/ --> /g)?.length ?? 0} cues`,
      },
    };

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
        operation: plan.templateId === 'commerce-dialogue/yam-v1' ? 'template' : 'atomic_llm',
        model: plan.modelUsed ?? plan.templateId ?? cfg.llmModel,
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

  const needsImage = !state.turnaround?.mediaJobId && state.turnaround?.status !== 'succeeded';
  const needsVideo = state.turnaround?.status === 'succeeded' &&
    (run.mode === 'auto' || state.turnaround.confirmedAt) &&
    state.shots?.some((shot) => shot.status === 'pending' && !shot.mediaJobId && shot.stage !== 'recovery_only');
  if ((needsImage || needsVideo) && run.input.timingMode === 'original' &&
      (!state.plan.sourceTimeline || state.plan.timingMode !== 'original')) {
    throw new Error('The saved storyboard does not preserve the requested original timing.');
  }
  if (state.plan.sourceTimeline && (needsImage || needsVideo)) {
    verifyDramaSourceTimeline(
      run.input.script || run.title, cfg.shotCount, state.shots ?? [], savedTimelineMode(state.plan), state.plan.templateId,
    );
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
      const liveModels = product
        ? await preflightDramaProducts(ctx, actor, app, [run.input], false, Boolean(state.plan.templateId))
        : await loadLiveModels(ctx, actor);
      if (state.plan.templateId) checkTemplateModel(liveModels, cfg, state.shots ?? []);
      // Check the whole locked plan before spending on a sheet. Recheck at
      // video submission because the catalog can change during review.
      const { matchedVideoModel } = resolveDramaAdVideoTarget({
        liveModels, preferredModelId: cfg.videoModel, fallbackModelIds: preset.fallbackModelIds,
        aspectRatio: cfg.aspectRatio,
      });
      const issue = incompatibleDramaClip(matchedVideoModel, state.plan.sourceTimeline ? state.shots ?? [] : [], cfg.aspectRatio);
      if (issue !== undefined) {
        const detail = issue === 0 ? 'use a turnaround reference for this aspect ratio' : `render ${issue}s clips`;
        throw new Error(`The selected video model cannot ${detail}. Choose another model before generating.`);
      }
      const resolvedImage = resolveLiveImageModel(cfg.imageModel, liveModels, '3:2', hasProductReference);
      if (state.plan.templateId && (resolvedImage.modelId !== cfg.imageModel ||
          !liveModels.some(m => m.modality === 'image' && m.modelId === cfg.imageModel))) {
        throw new Error('The selected turnaround model is unavailable. Choose another image model.');
      }
      const prompt = buildDramaAdTurnaroundPrompt({
        plan: state.plan,
        config: cfg,
        adaptationNote: run.input.adaptationNote,
        feedback: turnaround?.feedback,
        hasProductReference,
      });

      const submitted = parseMediaJobPayload(
        await ctx.mediaJobs.submitGeneration(actor, {
          modality: 'image',
          mode: 'text-to-image',
          model: resolvedImage.modelId,
          prompt,
          requestId,
          name: `${run.title} - Turnaround V${turnaroundVersion}`,
          parameters: resolvedImage.parameters,
          ...(product ? { references: [product] } : {}),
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

  // Stage 2A: Concurrent atomic video generation (`mediaJobs`)
  const existingShots = state.shots ?? [];
  const allShotsDone = existingShots.length > 0 && existingShots.every((s) => s.status === 'succeeded');

  if (!allShotsDone) {
    let liveModels: readonly Model[] = [];
    if (needsVideo) {
      liveModels = product
        ? await preflightDramaProducts(ctx, actor, app, [run.input], true, Boolean(state.plan.templateId))
        : await loadLiveModels(ctx, actor);
    }
    const { matchedVideoModel, resolvedVideoModelId, turnaroundRef, resolvedRatio, enableAudioToggle } =
      resolveDramaAdVideoTarget({
        liveModels,
        preferredModelId: cfg.videoModel,
        fallbackModelIds: preset.fallbackModelIds,
        aspectRatio: cfg.aspectRatio,
        turnaroundAssetId: state.turnaround.assetId,
        turnaroundVersionId: state.turnaround.versionId,
      });
    if (needsVideo && state.plan.templateId) {
      checkTemplateModel(liveModels, cfg, existingShots.filter(s => s.status === 'pending' && !s.mediaJobId));
    }
    if (needsVideo && existingShots.some(s => s.retryPart) &&
        (!matchedVideoModel || matchedVideoModel.modelId !== cfg.videoModel)) {
      throw new Error('Selected video model is unavailable for split retries. No substitute was submitted.');
    }
    if (needsVideo && incompatibleDramaClip(matchedVideoModel, [], cfg.aspectRatio) === 0) {
      throw new Error('The selected video model cannot use a turnaround reference for this aspect ratio.');
    }
    if (needsVideo && (product || state.plan.templateId)) {
      if (turnaroundRef.length !== 1 || turnaroundRef[0].role !== 'reference') {
        throw new Error('Missing turnaround reference for the product shot.');
      }
    }
    const currentPlan = state.plan;
    const turnaroundFeedback = state.turnaround.feedback;
    const scriptLang = detectDramaScriptLanguage(
      [run.input.script ?? '', currentPlan.continuityNote ?? '', run.title].join('\n'),
    );

    // Check every new clip before submitting the first one. Never extend a dense
    // locked line a second time or leave a partially submitted, mistimed batch.
    const submissions = existingShots.map((shot) => {
      if (shot.mediaJobId || shot.status !== 'pending' || shot.stage === 'recovery_only') return undefined;
      const targetSec = currentPlan.sourceTimeline ? shot.durationSec : estimateNaturalShotDurationSec(
        { lines: shot.lines, dialogue: shot.dialogue, requestedDurationSec: shot.durationSec },
        scriptLang,
        currentPlan.timingVersion ?? 1,
      );
      const duration = snapVideoDurationToModel(targetSec, matchedVideoModel, turnaroundRef.length > 0);
      if (currentPlan.sourceTimeline && duration.effectiveSec !== targetSec) {
        throw new Error(`The selected model cannot render shot ${shot.index} at ${targetSec}s. Choose a model supporting the script timing.`);
      }
      const references = product && !currentPlan.templateId
        ? [...turnaroundRef, { ...product, role: 'reference' as const }]
        : turnaroundRef;
      const prompt = compileDramaAdVideoPrompt({
        plan: currentPlan,
        shot,
        script: run.input.script,
        feedback: turnaroundFeedback,
        hasProductReference,
      });
      return { ...duration, paramDuration: duration.paramDuration ?? (currentPlan.templateId ? targetSec : undefined), prompt, references };
    });
    const updatedShots: WorkflowAppShotState[] = [];
    let traces = state.traces;
    const outputs: Record<string, WorkflowAppArtifactRecord> = { ...state.outputs };

    // A missing receipt cannot prove that generation was never charged. Stop only that
    // clip, keeping its siblings under observation and never automatically submitting it again.
    const missingReceipt: ParsedMediaJobResult = {
      jobId: '', state: 'failed',
      error: 'Clip status cannot be checked without the original job ID. No new request was made.',
    };
    let newActiveClips = 0;
    for (let i = 0; i < existingShots.length; i += 1) {
      const shot = existingShots[i];
      if (shot.status === 'succeeded' || shot.status === 'failed' || shot.stage === 'recovery_only') {
        updatedShots.push(shot);
        continue;
      }
      const shotVersion = shot.version || 1;
      const requestId = `${run.runId}_vid_${shot.slot}_v${shotVersion}`;
      const isNewSubmission = !shot.mediaJobId && shot.status === 'pending';
      const reviewOriginal = shot.status === 'pending' && shot.stage === 'checking_original' && Boolean(shot.mediaJobId);
      let result: ParsedMediaJobResult = missingReceipt;
      let effectiveDurationSec = shot.durationSec;

      if (isNewSubmission) {
        if (newActiveClips >= MAX_NEW_ACTIVE_CLIPS_PER_TICK) {
          updatedShots.push(shot);
          continue;
        }
        // Renew lease & verify run has not been cancelled/rerolled before incurring a new video generation.
        const stillOwned = await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs);
        if (!stillOwned) {
          return;
        }
        const { paramDuration, effectiveSec, prompt: compiledPrompt, references } = submissions[i]!;
        const resolution = dramaVideoResolution(matchedVideoModel, cfg.aspectRatio);
        effectiveDurationSec = effectiveSec;
        const videoParams: Record<string, unknown> = {
          ...(resolvedRatio ? { ratio: resolvedRatio } : {}),
          ...(resolution ? { resolution } : {}),
          ...(paramDuration !== undefined ? { duration: paramDuration } : {}),
          ...(enableAudioToggle ? { generate_audio: true } : {}),
        };
        result = parseMediaJobPayload(
          await ctx.mediaJobs.submitGeneration(actor, {
            modality: 'video',
            mode: 'text-to-video',
            model: resolvedVideoModelId,
            prompt: compiledPrompt,
            requestId,
            name: `${run.title} - ${shot.label} v${shotVersion}`,
            parameters: videoParams,
            ...(references.length > 0 ? { references } : {}),
          }, currentPlan.templateId ? { preserveVideoParameters: true } : undefined),
        );
        if (result.state === 'queued' || result.state === 'running') {
          newActiveClips += 1;
          if (!result.jobId) result = missingReceipt;
        }
      } else if (shot.mediaJobId) {
        const originalId = shot.mediaJobId;
        try {
          const raw = await ctx.mediaJobs.getJob(actor, originalId);
          result = parseMediaJobPayload(raw);
          const job = (raw.job ?? raw) as GenerationJob;
          if (reviewOriginal && ctx.mediaJobs.resumeJob && job.id === originalId &&
            job.modality === 'video' && job.model && resumableJob(job)) {
            if (!(await ctx.store.renewRunLease(run.workspaceId, run.runId, ctx.workerId, ctx.leaseMs))) return;
            const resumeId = `${requestId}_resume_${run.updatedAtMs}`;
            try {
              result = parseMediaJobPayload(await ctx.mediaJobs.resumeJob(actor, originalId, resumeId));
            } catch (error) {
              // A concurrent recovery can win. Reconcile with the same job, never submit a replacement.
              ctx.logger?.warn('Rechecking clip after recovery conflict', { originalId, error: String(error) });
              result = parseMediaJobPayload(await ctx.mediaJobs.getJob(actor, originalId));
            }
          }
          if (result.jobId !== originalId) throw new Error('Media job ID does not match the original clip.');
        } catch (error) {
          // An unavailable status read must not interrupt siblings or cause a new submission.
          ctx.logger?.warn('Could not inspect original clip', { originalId, error: String(error) });
          const failures = (shot.statusReadFailures ?? 0) + 1;
          if (!reviewOriginal && failures <= 2) {
            updatedShots.push({ ...shot, statusReadFailures: failures, stage: 'reconnecting' });
            continue;
          }
          result = {
            jobId: originalId, state: 'failed', stage: 'request_state_unknown',
            error: normalizeGatewayErrorMessage('request_state_unknown'),
          };
        }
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
        statusReadFailures: undefined,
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
          shotStatus === 'failed'
            ? result.stage === 'request_state_unknown' ? 'request_state_unknown' : 'failed'
            : result.stage ?? shot.stage,
        error: result.error,
        versions: nextShotVersions,
      };
      updatedShots.push(updatedShot);

      const previousTrace = traces.find(t => t.requestId === requestId);
      traces = upsertTrace(traces, {
        id: `trace_${requestId}`,
        stepId: 'shots',
        operation: 'atomic_video',
        model: previousTrace?.model ?? resolvedVideoModelId,
        requestId,
        status:
          result.state === 'completed'
            ? 'succeeded'
            : result.state === 'failed'
              ? 'failed'
              : result.state === 'cancelled'
                ? 'cancelled'
                : 'running',
        startedAt: previousTrace?.startedAt ?? nowIso,
        finishedAt: shotStatus === 'running' ? undefined : nowIso,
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

      if (isNewSubmission || reviewOriginal) {
        // Persist the job ID and consume an explicit review request under the lease fence.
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
          if (isNewSubmission) await cancelOrphanJob(ctx, actor, run.runId, result.jobId);
          return;
        }
        state = snapshotState;
      }
    }

    const failedShots = updatedShots.filter((s) => s.status === 'failed');
    const failedShot = failedShots[0] ?? updatedShots.find(s => s.stage === 'recovery_only');
    const anyActive = updatedShots.some((s) => s.stage !== 'recovery_only' && (s.status === 'running' || s.status === 'pending'));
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
      finish: { shots: existingShots, keywords: state.plan.lockedKeywords, templateId: state.plan.templateId, aspectRatio: cfg.aspectRatio },
    });
  } catch (error) {
    if (!(error instanceof DramaClipAspectError || error instanceof DramaClipDurationError)) throw error;
    // A technically successful provider job may deliver unusable footage.
    // Preserve the raw take and its billing receipt, and only reopen the bad slots.
    const wrongAspect = error instanceof DramaClipAspectError ? error.clipIndices : [];
    const wrongLength = error instanceof DramaClipAspectError ? error.durationClipIndices : error.clipIndices;
    const shots = existingShots.map(shot => {
      const issues = [
        ...(wrongAspect.includes(shot.index) ? [`Expected ${cfg.aspectRatio} video.`] : []),
        ...(wrongLength.includes(shot.index) ? [`Expected a ${shot.durationSec}s clip.`] : []),
      ];
      if (!issues.length) return shot;
      return { ...shot, status: 'failed' as const, stage: 'invalid_output', error: issues.join(' ') };
    });
    const failed = shots.filter(s => s.stage === 'invalid_output');
    const errorMessage = failed.map(s => s.label + ': ' + s.error).join(' ');
    await ctx.store.updateRunProgress(run.workspaceId, run.runId, {
      status: 'failed', currentStep: 'shots', errorMessage,
      state: {
        ...state, shots,
        steps: upsertStep(state.steps, 'shots', {
          status: 'failed', error: errorMessage, finishedAt: new Date().toISOString(),
          summary: `${shots.length - failed.length}/${shots.length} clips ready`,
        }),
      },
      expectedLeaseOwner: ctx.workerId, releaseLease: true,
    });
    return;
  } finally {
    clearInterval(renewTimer);
  }

  // Keep downloads and the editor ZIP on the exact cue timings used by libass.
  const srt = stitchResult.alignedSrt ?? state.plan.srt;
  const seconds = stitchResult.durationSec ?? existingShots.reduce((acc, s) => acc + s.durationSec, 0);
  const totalSec = Number(seconds.toFixed(2));
  const finishedMs = Date.now();
  const finishedIso = new Date(finishedMs).toISOString();
  const outputs: Record<string, WorkflowAppArtifactRecord> = {
    ...state.outputs,
    ...(state.outputs.subtitles ? {
      subtitles: { ...state.outputs.subtitles, summary: `SRT · ${srt.match(/ --> /g)?.length ?? 0} cues` },
    } : {}),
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
      storageKey: stitchResult.roughCut?.storageKey ?? stitchResult.cleanStorageKey,
      url: `${runArtifactUrl(run.appSlug, run.runId, 'rough_cut')}?v=${finishedMs}`,
      bytes: stitchResult.roughCut?.bytes ?? stitchResult.cleanBytes,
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

  // A retry can switch models. Count each submission once at its own rate,
  // leaving the estimate unavailable when the catalog has no matching price.
  const rates = new Map<string, number | undefined>();
  for (const trace of state.traces) {
    if (trace.operation !== 'atomic_video') continue;
    const model = stripProviderPrefix(trace.model);
    rates.set(trace.requestId, DRAMA_AD_MODEL_PRESETS.find(p => p.modelId === model)?.shotUsd);
  }
  const totalVideoUsd = rates.size
    ? [...rates.values()].reduce<number | undefined>((sum, rate) =>
      sum === undefined || rate === undefined ? undefined : sum + rate, 0)
    : existingShots.reduce((sum, shot) => sum + preset.shotUsd * (shot.version || 1), 0);
  const turnaroundCount = Math.max(1, state.turnaround.versions?.length ?? state.turnaround.version ?? 1);
  const spentUsd = totalVideoUsd === undefined ? undefined : Number((turnaroundCount * preset.castUsd + totalVideoUsd).toFixed(2));

  state = {
    ...state,
    outputs,
    plan: { ...state.plan, srt },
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
      model: stitchResult.roughCut ? 'ffmpeg-drama-finish' : 'ffmpeg-concat-srt',
      requestId: stitchRequestId,
      status: 'succeeded',
      startedAt: nowIso,
      finishedAt: finishedIso,
      detail: `${existingShots.length} clips -> ${stitchResult.roughCut ? 'rough.mp4 + ' : ''}clean.mp4 + final.mp4`,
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
