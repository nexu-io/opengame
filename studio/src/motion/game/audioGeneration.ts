/**
 * Generates a custom looping instrumental BGM track with the account's audio music models
 * (e.g. `account:elevenlabs-music-v2` or a configured BYOK music model) through the same
 * asset-library generation job flow used by `heroDrawing.ts` and `themeDrawing.ts`.
 *
 * Retries recover an already-produced job (`saved` AssetReference, `unsavedJobId`, or still-running
 * `runningJobId`) instead of submitting a duplicate request so a player is never double-charged.
 */
import { assetMediaUrl, type AssetReference } from '../../../../shared/asset-library';
import type { GenerationJob, Model, ProviderState } from '../../../../shared/gateway';
import { assetRequest } from '../assetClient';
import { loadGateway } from '../gatewayClient';
import { generationAccountPrompt } from '../imageMenuModels';
import { blobToAudioDataUrl } from './gameAudioPreview';
import { HeroDrawError, type HeroDrawAccount } from './heroDrawing';

const PREFERRED_MUSIC_MODELS = [
  'account:elevenlabs-music-v2',
  'opendesign:elevenlabs-music-v2',
  'atlascloud:suno/chirp-v4',
];

const POLL_MS = 1500;
export const AUDIO_AI_TIMEOUT_MS = 180_000;
/** Displayed rough wait time in seconds for one 20-second loop generation. */
export const AUDIO_AI_SECONDS = 30;
/** Target loop length in seconds (short enough to stay fast and compact under the 3 MiB cap). */
export const AUDIO_AI_DURATION_SEC = 20;

export type AudioGenModel = Pick<Model, 'id' | 'provider' | 'modelId' | 'mode' | 'generationOptions'>
  & Partial<Pick<Model, 'modality' | 'audioKind'>>;

export type AudioGenResult = {
  dataUrl: string;
  model: string;
  jobId: string;
  durationMs: number;
};

const providerReady = (providers: ProviderState[], id: string) =>
  providers.some(provider => provider.id === id && provider.available);

const isMusicModel = (model: Model) =>
  model.modality === 'audio'
  && model.mode === 'text-to-audio'
  && model.audioKind !== 'speech'
  && model.audioKind !== 'sfx'
  && !/sound-effect|sound-v/i.test(model.modelId);

/** What stands between the player and AI music generation, and the music model to use when ready. */
export async function audioGenerateSetup(): Promise<{ account: HeroDrawAccount; model?: AudioGenModel }> {
  const gateway = await loadGateway();
  const providers = gateway.status.providers;
  const account = generationAccountPrompt(providers);
  const musicModels = gateway.models.filter(model => isMusicModel(model) && providerReady(providers, model.provider));
  const model = PREFERRED_MUSIC_MODELS.map(id => musicModels.find(item => item.id === id)).find(Boolean)
    ?? musicModels.find(item => item.provider === 'account')
    ?? musicModels[0];
  return { account, model };
}

/** Builds a clean looping instrumental game BGM prompt from the player's short description. */
export function bgmPrompt(description: string): string {
  return [
    `Seamless looping instrumental background music for a casual mobile game: ${description.trim()}.`,
    'No vocals, catchy melody, clean loop point, balanced warm mix leaving headroom for game sound effects.',
  ].join(' ');
}

/** Short display label derived from the prompt (mirrors `themeName` in `themeDrawing.ts`). */
export function audioTrackName(description: string): string {
  const clean = description.trim().replace(/\s+/g, ' ');
  if (!clean) return 'AI BGM';
  const chars = [...clean];
  return chars.length > 18 ? `${chars.slice(0, 18).join('')}…` : clean;
}

function musicParameters(model: AudioGenModel): Record<string, unknown> {
  const fields = model.generationOptions?.fields ?? [];
  const params: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.key === 'duration') {
      const min = typeof field.min === 'number' ? field.min : 3;
      const max = typeof field.max === 'number' ? field.max : 300;
      params.duration = Math.min(max, Math.max(min, AUDIO_AI_DURATION_SEC));
    }
  }
  return params;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = window.setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    window.clearTimeout(timer);
    reject(new HeroDrawError('cancelled'));
  }, { once: true });
});

async function readSavedAudio(saved: AssetReference, jobId: string, startedAt: number): Promise<AudioGenResult & { model: string }> {
  try {
    const response = await fetch(assetMediaUrl(saved.assetId, saved.versionId));
    if (!response.ok) throw new Error(String(response.status));
    const blob = await response.blob();
    const dataUrl = await blobToAudioDataUrl(blob, 'audio/mpeg');
    return { dataUrl, model: '', jobId, durationMs: Date.now() - startedAt };
  } catch (error) {
    const msg = error instanceof Error ? error.message : undefined;
    throw new HeroDrawError('unreadable', msg, false, saved);
  }
}

async function finishAudioJob(first: GenerationJob, startedAt: number, signal?: AbortSignal): Promise<{ dataUrl: string; jobId: string; durationMs: number }> {
  let job = first;
  while (job.state === 'queued' || job.state === 'running') {
    if (Date.now() - startedAt > AUDIO_AI_TIMEOUT_MS) {
      throw new HeroDrawError('timeout', undefined, false, undefined, undefined, job.id);
    }
    try {
      await sleep(POLL_MS, signal);
    } catch (error) {
      void assetRequest({ action: 'cancel', jobId: job.id }).catch(() => undefined);
      throw error;
    }
    try {
      job = (await assetRequest<{ job: GenerationJob }>({ action: 'status', jobId: job.id })).job;
    } catch (error) {
      throw new HeroDrawError('failed', error instanceof Error ? error.message : undefined, false, undefined, undefined, job.id);
    }
  }
  if (job.state === 'cancelled' && job.savePending) {
    throw new HeroDrawError('failed', job.error, false, undefined, job.id);
  }
  if (job.state === 'cancelled') {
    throw new HeroDrawError('cancelled', undefined, false, undefined, undefined, undefined, undefined, job.updatedAt);
  }
  if (job.state !== 'completed') {
    throw new HeroDrawError(
      'failed',
      job.error,
      Boolean(job.remoteTerminal && job.retryable !== false && !job.savePending),
      undefined,
      job.savePending ? job.id : undefined,
      undefined,
      job.errorCode,
    );
  }
  const saved = job.libraryAssets?.[0];
  if (!saved) throw new HeroDrawError('unreadable');
  return readSavedAudio({ assetId: saved.assetId, versionId: saved.versionId }, job.id, startedAt);
}

/**
 * Generates (or safely resumes/recovers) one looping BGM audio track via the asset library.
 * Service monetization refusals (sign-in, plan, balance) pass through unmodified for `detectMonetizationGateFromError`.
 */
export async function generateGameBgm(
  model: AudioGenModel,
  description: string,
  options: {
    signal?: AbortSignal;
    title?: string;
    saved?: AssetReference;
    unsavedJobId?: string;
    runningJobId?: string;
  } = {},
): Promise<AudioGenResult> {
  const startedAt = Date.now();
  if (options.signal?.aborted) throw new HeroDrawError('cancelled');
  if (options.saved) {
    const recovered = await readSavedAudio(options.saved, options.runningJobId ?? options.unsavedJobId ?? '', startedAt);
    return { ...recovered, model: model.id };
  }
  if (options.unsavedJobId) {
    const res = await assetRequest<{ job: GenerationJob }>({
      action: 'retry_save',
      jobId: options.unsavedJobId,
      requestId: crypto.randomUUID(),
    });
    const done = await finishAudioJob(res.job, startedAt, options.signal);
    return { ...done, model: model.id };
  }
  if (options.runningJobId) {
    const res = await assetRequest<{ job: GenerationJob }>({
      action: 'status',
      jobId: options.runningJobId,
    });
    const done = await finishAudioJob(res.job, startedAt, options.signal);
    return { ...done, model: model.id };
  }
  const submitted = await assetRequest<{ job: GenerationJob }>({
    action: 'generate',
    requestId: crypto.randomUUID(),
    modality: 'audio',
    prompt: bgmPrompt(description),
    model: model.id,
    mode: model.mode,
    parameters: musicParameters(model),
    ...(options.title ? { name: options.title } : {}),
  });
  const done = await finishAudioJob(submitted.job, startedAt, options.signal);
  return { ...done, model: model.id };
}
