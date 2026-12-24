import { apiPath } from '../../../../../shared/public-base.ts';
import { cloudFeatures } from '../../../../../packages/opentv-shared/cloud-features.ts';
import { workspaceHeader } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { WorkflowJob } from '../../../../../packages/opentv-shared/types.ts';
import { abortJobRequests } from './job-poll.ts';
import { isStudioEmbed } from '../utils/studioEmbed.ts';

type Features = Partial<Record<keyof typeof cloudFeatures, boolean>>;
let generation = 0;
type Scope = { generation: number; id: string; controller: AbortController; features?: Features };
let scope: Scope | undefined;
const listeners = new Set<() => void>();

export const cloudScope = () => scope;
export const isCloud = () => !!scope;
export const cloudSignal = () => scope?.controller.signal;
export const cloudEnabled = (key: keyof typeof cloudFeatures) =>
  !scope || (cloudFeatures[key] && scope.features?.[key] === true);

export function cloudNodeBusy(jobs: WorkflowJob[], project: string | null, canvas: string | null, node: string) {
  return isCloud() && jobs.some(job => job.projectId === project && job.canvasId === canvas &&
    job.nodeId === node && !job.finishedAt);
}

export function subscribeWorkspace(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const SIGNED_ASSET_STORAGE_PREFIX = 'opentv.signedAssets.v1:';

function clearWorkspaceSignedCache(workspaceId: string | undefined) {
  if (!workspaceId || typeof globalThis.sessionStorage === 'undefined') return;
  try {
    globalThis.sessionStorage.removeItem(SIGNED_ASSET_STORAGE_PREFIX + workspaceId);
  } catch {
    // fail-open: storage may be unavailable in restricted contexts
  }
}

// An empty workspace means cloud sign-in is required. Never fall back to local APIs.
export function switchWorkspace(id?: string) {
  const previous = scope;
  if (previous?.id && previous.id !== id) {
    clearWorkspaceSignedCache(previous.id);
  }
  scope = id === undefined ? undefined : { generation: ++generation, id, controller: new AbortController() };
  previous?.controller.abort();
  abortJobRequests();
  listeners.forEach(listener => listener());
}

export function scopedRequest(init: RequestInit = {}) {
  if (!scope) return init;
  const headers = new Headers(init.headers);
  if (/^[\w-]+$/.test(scope.id)) {
    headers.set(workspaceHeader, scope.id);
  } else if (!isStudioEmbed()) {
    throw new Error('Workspace required');
  }
  const signal = scope.controller.signal;
  return { ...init, headers, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal };
}

export function loginPath(location: URL, workspaceId: string) {
  const returnTo = location.pathname + location.search + location.hash;
  return apiPath('/auth/login?') + new URLSearchParams({ returnTo, workspaceId });
}

export function standaloneWorkspace(location: URL, storage: Storage) {
  const id = location.searchParams.get('workspaceId');
  const key = 'opentv.cloud.workspace';
  if (id !== null || location.searchParams.get('cloud') === '1' ||
      (location.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
    if (id && /^[\w-]+$/.test(id)) storage.setItem(key, id);
    return id ?? storage.getItem(key) ?? '';
  }
  return storage.getItem(key) ?? undefined;
}
