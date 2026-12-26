import {
  BUILTIN_WORKFLOW_APPS,
  extractDramaScriptSpeakers,
  workflowAppsApiPath,
  type WorkflowAppAtomicTrace,
  type WorkflowAppDefinition,
  type WorkflowAppDramaAdConfig,
  type WorkflowAppDramaPlan,
  type WorkflowAppPlanBeat,
  type WorkflowAppPlanCharacter,
  type WorkflowAppRunMode,
  type WorkflowAppRunRecord,
  type WorkflowAppRunState,
  type WorkflowAppRunStepRecord,
} from '../../shared/workflow-apps.ts';
import type { Model } from '../../shared/gateway.ts';
import { compatibleImageResolutions, generationOptions } from '../../shared/generation-options.ts';
import type { AuthContext } from '../contracts/auth.ts';
import type { WorkflowAppActorSnapshot } from '../db/schema/workflow-apps.ts';
import type { Logger } from '../infra/logger.ts';

export const DEFAULT_DRAMA_AD_CONFIG: WorkflowAppDramaAdConfig =
  BUILTIN_WORKFLOW_APPS.find((app) => app.slug === 'drama-ad')!.config.dramaAd!;

const TURNAROUND_NO_TEXT_GUARDRAIL =
  'Strictly no speech bubbles, no dialogue captions, no Chinese or English text labels, no watermarks.';

export function buildDramaAdTurnaroundPrompt(input: {
  readonly plan: WorkflowAppDramaPlan;
  readonly config: WorkflowAppDramaAdConfig;
  readonly adaptationNote?: string;
  readonly feedback?: string;
}): string {
  const adjustSuffix = input.feedback?.trim() ? ` Refinement: ${input.feedback.trim()}.` : '';
  const adaptationSuffix = input.adaptationNote?.trim()
    ? ` Adaptation note: ${input.adaptationNote.trim()}.`
    : '';
  if (input.plan.turnaroundPrompt?.trim()) {
    return `${input.plan.turnaroundPrompt.trim()}${adaptationSuffix}${adjustSuffix} ${TURNAROUND_NO_TEXT_GUARDRAIL}`;
  }
  const castDesc = input.plan.characters
    .map((c) => `${c.name}: ${c.appearance}; wardrobe: ${c.wardrobe}`)
    .join(' | ');
  const propSuffix = input.plan.productProp?.trim() ? ` Key prop: ${input.plan.productProp.trim()}.` : '';
  return `${input.config.turnaroundPromptPrefix}. Style: ${input.plan.visualStyle}. Characters: ${castDesc}.${propSuffix}${adaptationSuffix}${adjustSuffix} ${TURNAROUND_NO_TEXT_GUARDRAIL}`;
}

export function renderPromptTemplate(template: string, values: Record<string, string | undefined>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = values[key];
    return typeof val === 'string' ? val.trim() : '';
  });
}

export interface WorkflowAppLlmPlanInput {
  readonly title: string;
  readonly script: string;
  readonly adaptationNote?: string;
  readonly config: WorkflowAppDramaAdConfig;
  readonly requestId: string;
  readonly actor?: AuthContext;
  readonly onHeartbeat?: () => Promise<boolean | void>;
}

export interface WorkflowAppLlmPort {
  planDramaAd(input: WorkflowAppLlmPlanInput): Promise<WorkflowAppDramaPlan>;
}

export type WorkflowAppAssetByteReader = (input: {
  auth?: AuthContext;
  workspaceId: string;
  assetId: string;
  versionId: string;
}) => Promise<Buffer | null>;

export function buildActorSnapshotFromAuth(auth: AuthContext): WorkflowAppActorSnapshot {
  return {
    userId: auth.userId,
    workspaceId: auth.workspaceId,
    workspaceType: auth.workspaceType,
    role: auth.role,
    authMode: auth.authMode,
    scopes: [...auth.scopes],
    email: auth.email ?? null,
    externalWorkspaceId: auth.externalWorkspaceId ?? null,
    authUserId: auth.authUserId,
    appUserId: auth.appUserId ?? null,
    amrWorkspaceMemberId: auth.amrWorkspaceMemberId ?? null,
    amrWorkspaceRole: auth.amrWorkspaceRole ?? null,
    amrWorkspaceLifecycleState: auth.amrWorkspaceLifecycleState ?? null,
  };
}

export function authFromSnapshot(run: WorkflowAppRunRecord, snapshot: WorkflowAppActorSnapshot | null): AuthContext {
  const scopes = snapshot?.scopes?.length
    ? [...snapshot.scopes]
    : ['assets:read', 'assets:write', 'media:generate'];
  return {
    userId: snapshot?.userId ?? run.userId,
    workspaceId: snapshot?.workspaceId ?? run.workspaceId,
    workspaceType: snapshot?.workspaceType ?? 'personal',
    role: snapshot?.role ?? 'editor',
    authMode: snapshot?.authMode ?? 'oidc',
    scopes: scopes as AuthContext['scopes'],
    authMethod: 'session_cookie',
    entry: 'web',
    email: snapshot?.email ?? null,
    externalWorkspaceId: snapshot?.externalWorkspaceId ?? null,
    authUserId: snapshot?.authUserId ?? run.userId,
    appUserId: snapshot?.appUserId ?? null,
    amrWorkspaceMemberId: snapshot?.amrWorkspaceMemberId ?? null,
    amrWorkspaceRole: snapshot?.amrWorkspaceRole ?? null,
    amrWorkspaceLifecycleState: snapshot?.amrWorkspaceLifecycleState ?? null,
  };
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatSrtTimestamp(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const millis = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)},${String(millis).padStart(3, '0')}`;
}

export function buildSrtFromBeats(beats: readonly WorkflowAppPlanBeat[]): string {
  let cursor = 0;
  const blocks: string[] = [];
  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const duration = Math.max(3, Math.round(beat.durationSec || 8));
    const start = cursor;
    const end = cursor + duration;
    cursor = end;
    const line = (beat.dialogue || beat.action || `Shot ${i + 1}`).replace(/\r?\n/g, ' ').trim();
    blocks.push(`${i + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${line}`);
  }
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Deterministic structured script-to-storyboard planner used ONLY as an offline fallback in
 * unit tests / local mock mode when no real LLM endpoint or AMR Pilot is configured.
 */
export function compileDramaAdPlanFallback(input: {
  title: string;
  script: string;
  adaptationNote?: string;
  config: WorkflowAppDramaAdConfig;
}): WorkflowAppDramaPlan {
  const lines = input.script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const speakerMap = new Map<string, string[]>();
  const parsedDialogues: { speaker: string; text: string }[] = [];
  for (const line of lines) {
    const match = /^([^:\uff1a]{1,24})[:\uff1a]\s*(.+)$/.exec(line);
    if (match) {
      const rawSpeaker = match[1].trim();
      const text = match[2].trim();
      const extracted = extractDramaScriptSpeakers(rawSpeaker);
      const primarySpeaker = extracted[0] ?? rawSpeaker;
      parsedDialogues.push({ speaker: primarySpeaker, text });
      for (const name of extracted) {
        if (!speakerMap.has(name)) speakerMap.set(name, []);
        speakerMap.get(name)!.push(text);
      }
    } else {
      parsedDialogues.push({ speaker: 'Narrator', text: line });
    }
  }

  const characters: WorkflowAppPlanCharacter[] = [];
  for (const [speaker] of speakerMap) {
    if (/^(?:narrator|voiceover|vo|subtitle|旁白|画外音)$/i.test(speaker)) continue;
    characters.push({
      name: speaker,
      appearance: `Distinctive appearance faithful to character "${speaker}" in the story`,
      wardrobe: `Story-appropriate costume and styling matching "${speaker}"`,
    });
  }
  if (characters.length === 0) {
    characters.push({
      name: 'Lead',
      appearance: 'Expressive lead character faithful to the script setting and tone',
      wardrobe: 'Genre-accurate outfit matching the story context',
    });
  }

  const shotCount = Math.max(1, Math.min(12, input.config.shotCount || 6));
  const shotDurationSec = Math.max(4, Math.min(15, input.config.shotDurationSec || 5));
  const cameraPresets = [
    'Medium close-up establishing frame with gentle push-in',
    'Shot-reverse-shot medium frame with natural handheld energy',
    'Shallow-depth close-up capturing expressive facial reaction',
    'Medium two-shot showing character interaction and key story prop',
    'Dynamic reaction close-up with snappy narrative pacing',
    'Closing medium-wide story payoff frame with smooth pull-back',
  ];

  const grouped: string[] = [];
  if (parsedDialogues.length === 0) {
    for (let i = 0; i < shotCount; i += 1) {
      grouped.push(`${input.title} scene ${i + 1}`);
    }
  } else {
    for (let i = 0; i < shotCount; i += 1) {
      const start = Math.floor((i * parsedDialogues.length) / shotCount);
      const end = Math.max(start + 1, Math.floor(((i + 1) * parsedDialogues.length) / shotCount));
      const slice = parsedDialogues.slice(start, Math.min(parsedDialogues.length, end));
      const joined = slice
        .map((item) => (item.speaker === 'Narrator' ? item.text : `${item.speaker}: ${item.text}`))
        .join(' ');
      grouped.push(joined || parsedDialogues[parsedDialogues.length - 1].text);
    }
  }

  const noteSuffix = input.adaptationNote?.trim() ? ` Adaptation note: ${input.adaptationNote.trim()}.` : '';
  const castSummary = characters.map((c) => `${c.name}(${c.appearance}, ${c.wardrobe})`).join('; ');
  const beats: WorkflowAppPlanBeat[] = grouped.map((dialogue, idx) => {
    const camera = cameraPresets[idx % cameraPresets.length];
    const action = `Shot ${idx + 1}: ${camera}, performing beat "${dialogue.slice(0, 64)}"`;
    return {
      index: idx + 1,
      durationSec: shotDurationSec,
      camera,
      action,
      dialogue,
      visualPrompt: `${input.config.shotPromptPrefix}. Story: ${input.title}. Cast: ${castSummary}. Shot ${idx + 1}/${shotCount}: ${camera}. Action & dialogue cue: ${dialogue}.${noteSuffix}`,
    };
  });

  const lockedKeywords = Array.from(
    new Set(
      (input.script.match(/(?:\$\d+(?:\.\d{1,2})?|\d+(?:\.\d+)?%|\b(?:non-fried|crispy|free|direct|zero)\b)/gi) ?? [])
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  ).slice(0, 6);

  return {
    title: input.title,
    visualStyle: input.adaptationNote?.trim()
      ? `Story-faithful vertical short drama (${input.adaptationNote.trim()})`
      : 'Story-faithful vertical short drama (9:16)',
    continuityNote: `Cast: ${castSummary}. Original dialogue & promo terms strictly locked.`,
    lockedKeywords,
    characters,
    beats,
    srt: buildSrtFromBeats(beats),
  };
}

export function createDefaultWorkflowAppLlmPort(
  options: {
    apiUrl?: string;
    apiKey?: string;
    fetchImpl?: typeof fetch;
    logger?: Logger;
  } = {},
): WorkflowAppLlmPort {
  const apiUrl = options.apiUrl ?? '';
  const apiKey = options.apiKey ?? '';
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async planDramaAd(input) {
      if (!apiUrl || !apiKey) {
        return compileDramaAdPlanFallback(input);
      }
      try {
        const endpoint = apiUrl.endsWith('/chat/completions')
          ? apiUrl
          : `${apiUrl.replace(/\/+$/, '')}/chat/completions`;
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'Idempotency-Key': input.requestId,
          },
          body: JSON.stringify({
            model: input.config.llmModel,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: input.config.systemPrompt },
              {
                role: 'user',
                content: JSON.stringify({
                  title: input.title,
                  script: input.script,
                  adaptationNote: input.adaptationNote ?? '',
                  shotCount: input.config.shotCount,
                  shotDurationSec: input.config.shotDurationSec,
                  aspectRatio: input.config.aspectRatio,
                }),
              },
            ],
          }),
        });
        if (!response.ok) {
          options.logger?.warn('Workflow app LLM endpoint returned non-2xx; using structured fallback planner', {
            status: response.status,
            requestId: input.requestId,
          });
          return compileDramaAdPlanFallback(input);
        }
        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const rawText = payload.choices?.[0]?.message?.content;
        if (!rawText) return compileDramaAdPlanFallback(input);
        const parsed = JSON.parse(rawText) as Partial<WorkflowAppDramaPlan>;
        if (!Array.isArray(parsed.beats) || parsed.beats.length === 0) {
          return compileDramaAdPlanFallback(input);
        }
        const beats: WorkflowAppPlanBeat[] = parsed.beats.slice(0, 12).map((beat, idx) => ({
          index: idx + 1,
          durationSec:
            typeof beat.durationSec === 'number' && beat.durationSec > 0 ? beat.durationSec : input.config.shotDurationSec,
          camera: String(beat.camera || `Shot ${idx + 1}`),
          action: String(beat.action || beat.dialogue || `Shot ${idx + 1}`),
          dialogue: String(beat.dialogue || ''),
          visualPrompt: String(beat.visualPrompt || `${input.config.shotPromptPrefix}. ${beat.action || ''}`),
        }));
        const characters: readonly WorkflowAppPlanCharacter[] =
          Array.isArray(parsed.characters) && parsed.characters.length > 0
            ? parsed.characters.map((ch) => ({
                name: String(ch.name || 'Character'),
                appearance: String(ch.appearance || ''),
                wardrobe: String(ch.wardrobe || ''),
              }))
            : compileDramaAdPlanFallback(input).characters;
        return {
          title: String(parsed.title || input.title),
          visualStyle: String(parsed.visualStyle || '9:16 vertical short drama'),
          characters,
          beats,
          srt: typeof parsed.srt === 'string' && parsed.srt.trim() ? parsed.srt : buildSrtFromBeats(beats),
        };
      } catch (error) {
        options.logger?.warn('Workflow app LLM call failed; falling back to structured planner', {
          requestId: input.requestId,
          error: error instanceof Error ? error.message : String(error),
        });
        return compileDramaAdPlanFallback(input);
      }
    },
  };
}

export function buildInitialWorkflowRunState(
  app: WorkflowAppDefinition,
  mode: WorkflowAppRunMode,
): WorkflowAppRunState {
  if (app.orchestratorKind === 'drama_ad') {
    const steps: WorkflowAppRunStepRecord[] = [
      { id: 'plan', label: 'Script breakdown & storyboard', kind: 'llm', status: 'pending' },
      { id: 'turnaround', label: 'Character turnaround sheet', kind: 'image', status: 'pending' },
      {
        id: 'confirm_turnaround',
        label: 'Confirm turnaround sheet',
        kind: 'checkpoint',
        status: mode === 'confirm_turnaround' ? 'pending' : 'skipped',
      },
      { id: 'shots', label: 'Generate 6 vertical video shots', kind: 'video', status: 'pending' },
      { id: 'stitch', label: 'FFmpeg stitch & burned subtitles', kind: 'stitch', status: 'pending' },
    ];
    return { steps, outputs: {}, traces: [] };
  }

  const customSteps = app.config.steps ?? [];
  const steps: WorkflowAppRunStepRecord[] = customSteps.map((step) => ({
    id: step.id,
    label: step.label,
    kind: step.kind,
    status: 'pending',
  }));
  return { steps, outputs: {}, traces: [] };
}

export interface ParsedMediaJobResult {
  readonly jobId: string;
  readonly state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly progress?: number;
  readonly stage?: string;
  readonly assetId?: string;
  readonly versionId?: string;
  readonly error?: string;
}

export function parseMediaJobPayload(raw: Record<string, unknown>): ParsedMediaJobResult {
  const job = (raw.job && typeof raw.job === 'object' ? raw.job : raw) as Record<string, unknown>;
  const jobId = String(job.id ?? job.jobId ?? '');
  const stateRaw = String(job.state ?? job.status ?? 'queued').toLowerCase();
  const state: ParsedMediaJobResult['state'] =
    stateRaw === 'completed' || stateRaw === 'succeeded'
      ? 'completed'
      : stateRaw === 'failed'
        ? 'failed'
        : stateRaw === 'cancelled'
          ? 'cancelled'
          : stateRaw === 'running'
            ? 'running'
            : 'queued';
  const rawProgress =
    typeof job.progress === 'number' && Number.isFinite(job.progress)
      ? Math.max(0, Math.min(100, Math.round(job.progress)))
      : undefined;
  const rawStage =
    typeof job.stage === 'string' && job.stage.trim()
      ? job.stage.trim()
      : typeof job.phase === 'string' && job.phase.trim()
        ? job.phase.trim()
        : undefined;
  const progress =
    state === 'completed' ? 100 : state === 'failed' || state === 'cancelled' ? 0 : rawProgress;
  const stage =
    state === 'completed'
      ? 'completed'
      : state === 'failed' || state === 'cancelled'
        ? state
        : rawStage;
  let assetId = typeof job.assetId === 'string' && job.assetId ? job.assetId : undefined;
  let versionId = typeof job.versionId === 'string' && job.versionId ? job.versionId : undefined;
  if ((!assetId || !versionId) && Array.isArray(job.libraryAssets) && job.libraryAssets.length > 0) {
    const first = job.libraryAssets[0] as Record<string, unknown>;
    if (typeof first.assetId === 'string') assetId = first.assetId;
    if (typeof first.versionId === 'string') versionId = first.versionId;
  }
  const error =
    typeof job.error === 'string' && job.error
      ? job.error
      : typeof job.errorMessage === 'string' && job.errorMessage
        ? job.errorMessage
        : undefined;
  return { jobId, state, progress, stage, assetId, versionId, error };
}

export function upsertStep(
  steps: readonly WorkflowAppRunStepRecord[],
  stepId: string,
  patch: Partial<WorkflowAppRunStepRecord>,
): WorkflowAppRunStepRecord[] {
  return steps.map((step) => (step.id === stepId ? { ...step, ...patch } : step));
}

export function upsertTrace(
  traces: readonly WorkflowAppAtomicTrace[],
  next: WorkflowAppAtomicTrace,
): WorkflowAppAtomicTrace[] {
  const idx = traces.findIndex((t) => t.requestId === next.requestId);
  if (idx === -1) return [...traces, next];
  const copy = [...traces];
  copy[idx] = { ...copy[idx], ...next };
  return copy;
}

export function runArtifactUrl(appSlug: string, runId: string, slot: string): string {
  return workflowAppsApiPath(
    `/${encodeURIComponent(appSlug)}/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(slot)}`,
  );
}

const DEFAULT_IMAGE_FALLBACK_MODELS = [
  'seedream-5.0-flash',
  'nano-banana-3',
  'nano-banana-2-lite',
  'gpt-image-2.6-high',
  'gpt-image-2.6',
] as const;

export function resolveLiveImageModel(
  preferredModelId: string,
  liveModels: readonly Model[],
  preferredRatio?: string,
): { modelId: string; parameters: Record<string, unknown> } {
  const liveImageModels = liveModels.filter((m) => m.modality === 'image');
  const candidates = [preferredModelId, ...DEFAULT_IMAGE_FALLBACK_MODELS];
  const matched =
    candidates
      .map((candidate) => liveImageModels.find((m) => m.modelId === candidate))
      .find((m): m is Model => Boolean(m)) ?? liveImageModels[0];
  const modelId = matched?.modelId ?? preferredModelId;

  if (!matched) {
    return {
      modelId,
      parameters: modelId.startsWith('seedream-') ? { size: '2K' } : {},
    };
  }

  const opts = generationOptions(matched, false);
  const ratioField = opts?.fields.find((f) => f.key === 'aspect_ratio');
  const resolutionField = opts?.fields.find((f) => f.key === 'resolution');
  const sizeField = opts?.fields.find((f) => f.key === 'size');

  if (ratioField && resolutionField) {
    const ratioChoices = (ratioField.choices ?? []).map((c) => String(c.value));
    const chosenRatio =
      (preferredRatio && ratioChoices.includes(preferredRatio) ? preferredRatio : undefined) ??
      (typeof ratioField.default === 'string' && ratioChoices.includes(ratioField.default)
        ? ratioField.default
        : undefined) ??
      ratioChoices[0];
    const compatible = chosenRatio ? compatibleImageResolutions(matched, chosenRatio, false) : undefined;
    const resolutionChoices =
      compatible && compatible.length > 0
        ? compatible
        : (resolutionField.choices ?? []).map((c) => String(c.value));
    const chosenResolution =
      resolutionChoices.find((r) => /^2k$/i.test(r)) ??
      resolutionChoices.find((r) => /^1k$/i.test(r)) ??
      (typeof resolutionField.default === 'string' && resolutionChoices.includes(resolutionField.default)
        ? resolutionField.default
        : undefined) ??
      resolutionChoices[0];
    if (chosenRatio && chosenResolution) {
      return {
        modelId,
        parameters: { aspect_ratio: chosenRatio, resolution: chosenResolution },
      };
    }
  }

  if (sizeField) {
    const sizeChoices = (sizeField.choices ?? []).map((c) => String(c.value));
    const chosenSize =
      sizeChoices.find((s) => /^2k$/i.test(s)) ??
      (typeof sizeField.default === 'string' && sizeChoices.includes(sizeField.default)
        ? sizeField.default
        : undefined) ??
      sizeChoices[0];
    if (chosenSize) {
      return { modelId, parameters: { size: chosenSize } };
    }
  }

  return { modelId, parameters: {} };
}
