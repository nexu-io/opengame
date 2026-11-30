import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { classifyAuthHttpError, notifyAuthRecovery } from './authRecoveryStore';
import type { CapabilityDefinition } from '../../../shared/capability-registry';
import type { GatewayStatus, Model, GenerationJob, GenerateInput } from '../../../shared/gateway';
import { isClientCacheEnabled } from '../utils/clientCacheMode';
import {
  clearGatewayCacheState,
  getFreshCachedGateway,
  getGatewayCacheGeneration,
  peekCachedGateway,
  saveCachedGateway,
  type LoadedGateway,
} from './gatewayCache';
export type { GatewayStatus, Model, GenerationJob, GenerateInput, Modality, GeneratedAsset } from '../../../shared/gateway';
export { peekCachedGateway, type LoadedGateway } from './gatewayCache';

export type CloudApiError = Error & {
  status?: number;
  code?: string;
  errorCode?: string;
  applied?: boolean;
};

let inflightModels: Promise<Model[]> | null = null;
let inflightGateway: Promise<LoadedGateway> | null = null;
let gatewayListenerRegistered = false;

export function invalidateGatewayCache(): void {
  clearGatewayCacheState();
  inflightModels = null;
  inflightGateway = null;
}

/** Warms the gateway catalog cache in the background when missing or expired. */
export function prefetchGateway(): void {
  if (!isClientCacheEnabled()) return;
  if (getFreshCachedGateway()) return;
  void loadGateway().catch(() => {});
}

function ensureGatewayInvalidationListener(): void {
  if (gatewayListenerRegistered || typeof window === 'undefined') return;
  gatewayListenerRegistered = true;
  window.addEventListener('motion:gateway-changed', invalidateGatewayCache);
}

function currentTrackingContext(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const value = new URLSearchParams(window.location.search).get('tracking_context');
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
}

export async function gatewayRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  options?: { suppressAuthRecovery?: boolean },
): Promise<T> {
  if (method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') invalidateGatewayCache();
  const trackingContext = currentTrackingContext();
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (trackingContext) headers['X-Tracking-Context'] = trackingContext;
  const response = await fetch('/motion-api/' + path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response body.
  }
  if (!response.ok) {
    const message = typeof data.error === 'string'
      ? data.error
      : data.error && typeof data.error === 'object' && typeof (data.error as { message?: unknown }).message === 'string'
        ? String((data.error as { message: string }).message)
        : `Model gateway request failed (${response.status})`;
    const code = typeof data.code === 'string'
      ? data.code
      : data.error && typeof data.error === 'object' && typeof (data.error as { code?: unknown }).code === 'string'
        ? String((data.error as { code: string }).code)
        : undefined;
    const error = new Error(message) as CloudApiError;
    error.status = response.status;
    if (code) error.code = code;
    if (typeof data.errorCode === 'string') error.errorCode = data.errorCode;
    if (data.applied === false) error.applied = false;
    const authRecovery = classifyAuthHttpError(response.status, data, message);
    const isMutating = method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD';
    if (
      getCachedCloudDisklessMode() && authRecovery &&
      (authRecovery.kind === 'auth_unavailable' || (isMutating && !options?.suppressAuthRecovery))
    ) {
      notifyAuthRecovery(authRecovery);
    }
    throw error;
  }
  return data as T;
}

export async function loadModels(options?: { refresh?: boolean }): Promise<Model[]> {
  ensureGatewayInvalidationListener();
  if (!options?.refresh && inflightModels) return inflightModels;
  const run = (async () => {
    const models: Model[] = [];
    let offset: number | null = 0;
    do {
      const query = new URLSearchParams({ offset: String(offset) });
      if (options?.refresh) query.set('refresh', 'true');
      const page: { models?: Model[]; nextOffset?: number | null } = await gatewayRequest(`models?${query.toString()}`);
      if (Array.isArray(page.models)) models.push(...page.models);
      offset = typeof page.nextOffset === 'number' ? page.nextOffset : null;
    } while (offset !== null && models.length < 5000);
    return models;
  })();
  if (!options?.refresh) inflightModels = run;
  return run.finally(() => {
    if (inflightModels === run) inflightModels = null;
  });
}
function normalizeStatus(raw: Partial<GatewayStatus> | null | undefined): GatewayStatus {
  return {
    providers: Array.isArray(raw?.providers) ? raw.providers : [],
    agents: Array.isArray(raw?.agents) ? raw.agents : [],
    routes: raw?.routes && typeof raw.routes === 'object' ? raw.routes : {},
    capabilities: Array.isArray(raw?.capabilities) ? raw.capabilities : [],
    ...(typeof raw?.consoleUrl === 'string' && raw.consoleUrl ? { consoleUrl: raw.consoleUrl } : {}),
  };
}

export async function loadGateway(): Promise<LoadedGateway> {
  ensureGatewayInvalidationListener();
  const cached = getFreshCachedGateway();
  if (cached) return cached;
  if (inflightGateway) return inflightGateway;
  const generation = getGatewayCacheGeneration();
  const cloud = getCachedCloudDisklessMode();
  const statusRequest = () => gatewayRequest<GatewayStatus>('models/capabilities');
  const run = Promise.all([
    cloud ? gatewayRequest<GatewayStatus>('models/status').catch(statusRequest) : statusRequest(),
    cloud ? gatewayRequest<{ models?: Model[]; mode?: 'opendesign' | 'mock' }>('models/catalog')
      .then(async catalog => ({ models: catalog.models ?? await loadModels(), mode: catalog.mode }))
      : loadModels().then(models => ({ models, mode: undefined })),
    gatewayRequest<{ capabilities: CapabilityDefinition[] }>('capabilities?action=catalog')
      .then(res => (Array.isArray(res?.capabilities) ? res.capabilities : undefined))
      .catch(() => undefined),
  ]).then(
    ([status, catalog, capabilities]) => {
      const result: LoadedGateway = { status: normalizeStatus(status), ...catalog, ...(capabilities ? { capabilities } : {}) };
      saveCachedGateway(result, generation);
      return result;
    },
  );
  inflightGateway = run;
  return run.finally(() => {
    if (inflightGateway === run) inflightGateway = null;
  });
}
/** Shared entry point for future property panels and other editor consumers. */
export function generateAsset(input: GenerateInput) {
  return gatewayRequest<{ job: GenerationJob }>('models/generate', 'POST', input);
}
