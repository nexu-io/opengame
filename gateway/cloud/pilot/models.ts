/**
 * Cloud model list (OPEND-5964).
 *
 * The model picker and the first-message check both read Pilot's `listModels()`. Every read asks Pilot
 * first and gives up after `timeoutMs`. Each successful answer replaces the one saved result; only when
 * Pilot cannot answer is that saved result returned. Without one, cloud models are reported unavailable.
 *
 * Each model is offered as one picker option whose value is `<provider>/<id>`; the provider is Pilot's
 * internal routing name and is never shown to users.
 */
import type { PilotClient } from '@powerformer-internal/pilot-sdk';
import { pilotClient } from './client.ts';

export type CloudModel = {
  /** `<provider>/<id>`, the value stored on the conversation. */
  value: string;
  provider: string;
  id: string;
  label: string;
  isDefault: boolean;
};

export type ModelListSource = (signal: AbortSignal) => Promise<{ models: unknown }>;

const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const MAX_MODEL_ID = 300;
const MAX_LABEL = 120;
const MAX_MODELS = 200;

/** Splits a stored `<provider>/<id>` value. The provider never contains `/`; the model id may. */
export function splitModelValue(value: string): { provider: string; id: string } | null {
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return null;
  const provider = value.slice(0, slash);
  const id = value.slice(slash + 1);
  if (!PROVIDER_ID.test(provider) || id.length > MAX_MODEL_ID) return null;
  return { provider, id };
}

/** Keeps well-formed entries, drops duplicates and marks exactly one default (the first item if Pilot marks none). */
export function normalizeModelList(raw: unknown): CloudModel[] {
  if (!Array.isArray(raw)) return [];
  const models: CloudModel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const provider = typeof entry.provider === 'string' ? entry.provider.trim() : '';
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!PROVIDER_ID.test(provider) || !id || id.length > MAX_MODEL_ID || /[\u0000-\u001f]/.test(id)) continue;
    const value = `${provider}/${id}`;
    if (seen.has(value)) continue;
    seen.add(value);
    const label = typeof entry.label === 'string' ? entry.label.replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL) : '';
    models.push({ value, provider, id, label: label || id, isDefault: entry.default === true });
    if (models.length >= MAX_MODELS) break;
  }
  const firstDefault = models.findIndex(model => model.isDefault);
  models.forEach((model, index) => { model.isDefault = index === (firstDefault === -1 ? 0 : firstDefault); });
  return models;
}

/**
 * Creates a reader that asks Pilot on every call and keeps only the last successful result, returned
 * when Pilot fails or is slower than `timeoutMs`. Returns null when there is neither.
 */
export function createCloudModelReader(source: ModelListSource = pilotModelSource, timeoutMs = 3_000): () => Promise<CloudModel[] | null> {
  let lastResult: CloudModel[] | null = null;
  return async () => {
    try {
      lastResult = normalizeModelList((await source(AbortSignal.timeout(timeoutMs)))?.models);
    } catch (error) {
      console.warn('[cloud-models] Pilot model list unavailable; using the last result:', error instanceof Error ? error.message : error);
    }
    return lastResult;
  };
}

/** The process-wide reader used by the runtime directory and the first-message check. */
export const listCloudModels = createCloudModelReader();

// Scoped reads do not share a cached model list across AMR identities.
export async function listGrantedCloudModels(client: Pick<PilotClient, 'listModels'>, signal?: AbortSignal): Promise<CloudModel[]> {
  const deadline = AbortSignal.timeout(3_000);
  try {
    const response = await client.listModels(signal ? AbortSignal.any([signal, deadline]) : deadline);
    return normalizeModelList(response.models);
  } catch {
    throw new CloudTurnError(503, 'CLOUD_MODELS_UNAVAILABLE', 'Cloud models are temporarily unavailable. Try again in a moment.');
  }
}

/**
 * A client whose model list is fetched once and reused for the rest of a send (OPEND-6244): choosing the model and
 * checking whether it takes images read the same list. A failed fetch is not cached, so a later read tries again.
 */
export function sharedModelList(client: Pick<PilotClient, 'listModels'>): Pick<PilotClient, 'listModels'> {
  let pending: ReturnType<PilotClient['listModels']> | undefined;
  return {
    listModels: signal => {
      pending ??= client.listModels(signal).catch(error => {
        pending = undefined;
        throw error;
      });
      return pending;
    },
  };
}

/**
 * Whether a cloud model takes images, by the `inputModalities` Pilot lists for it (SDK 0.3.0). A model that does
 * not list them takes text only.
 */
export async function cloudModelAcceptsImages(client: Pick<PilotClient, 'listModels'>, value: string, signal?: AbortSignal): Promise<boolean> {
  const model = splitModelValue(value);
  if (!model) return false;
  const deadline = AbortSignal.timeout(3_000);
  const { models } = await client.listModels(signal ? AbortSignal.any([signal, deadline]) : deadline);
  return models.some(item => item.provider === model.provider && item.id === model.id && Boolean(item.inputModalities?.includes('image')));
}

async function pilotModelSource(signal: AbortSignal): Promise<{ models: unknown }> {
  const client = pilotClient();
  if (!client) throw new Error('Pilot is not configured (set PILOT_URLS)');
  return client.listModels(signal);
}

/** A request the cloud rejects; `status` is the HTTP status the server returns. */
export class CloudTurnError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'CloudTurnError';
    this.status = status;
    this.code = code;
  }
}

export type CloudTurnChat = { runtimeId?: string; model?: string; threadId?: string };
export type CloudTurnInput = { runtimeId?: unknown; model?: unknown };

/**
 * Decides which cloud model a turn uses (OPEND-5964).
 *
 * - Only Pilot runs in the cloud. A request for this computer is moved to Pilot; a bridge machine or
 *   another service is refused with 403.
 * - Once the conversation has a Pilot session (`threadId`), its model is fixed: a different model is
 *   refused with 400 and the user starts a new conversation instead.
 * - Otherwise the requested model must be in the cloud model list; `default` becomes Pilot's default
 *   model, so the conversation records the model it actually uses.
 *
 * Returns the `<provider>/<id>` value to store on the conversation.
 */
export async function resolveCloudTurnModel(
  chat: CloudTurnChat,
  input: CloudTurnInput,
  pilotRuntimeId: string,
  loadModels: () => Promise<CloudModel[] | null> = listCloudModels,
): Promise<string> {
  const requestedRuntime = typeof input.runtimeId === 'string' && input.runtimeId.trim() ? input.runtimeId.trim() : chat.runtimeId;
  if (requestedRuntime && requestedRuntime !== pilotRuntimeId && requestedRuntime !== 'local') {
    throw new CloudTurnError(403, 'RUNTIME_NOT_AVAILABLE', 'Only cloud models are available here. Choose a cloud model.');
  }
  const requested = typeof input.model === 'string' ? input.model.trim() : '';
  const explicit = requested && requested !== 'default' ? requested : '';
  if (chat.threadId && chat.model) {
    if (explicit && explicit !== chat.model) {
      throw new CloudTurnError(400, 'MODEL_LOCKED', 'This conversation keeps its model. Start a new conversation to use another model.');
    }
    return chat.model;
  }
  const models = await loadModels();
  if (!models?.length) {
    throw new CloudTurnError(503, 'CLOUD_MODELS_UNAVAILABLE', 'Cloud models are temporarily unavailable. Try again in a moment.');
  }
  const wanted = requested || chat.model || 'default';
  const model = wanted === 'default' ? models.find(item => item.isDefault) : models.find(item => item.value === wanted);
  if (model) return model.value;
  throw new CloudTurnError(400, 'MODEL_UNAVAILABLE', 'This model is no longer available. Choose another model.');
}
