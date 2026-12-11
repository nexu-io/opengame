import {
  assetShareApiPath,
  type AssetShareMutationMode,
  type AssetShareMutationResponse,
  type AssetShareStatusResponse,
} from '../../../shared/asset-share';

export class AssetShareApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'AssetShareApiError';
    this.code = code;
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new AssetShareApiError('NETWORK_ERROR', 'Could not reach the cloud asset service.', 0);
  }

  if (!response.ok) {
    let code = 'REQUEST_FAILED';
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as {
        code?: unknown;
        error?: unknown;
      };
      if (typeof payload?.code === 'string' && payload.code) {
        code = payload.code;
      }
      if (typeof payload?.error === 'string' && payload.error) {
        message = payload.error;
      } else if (
        payload?.error &&
        typeof payload.error === 'object' &&
        typeof (payload.error as { message?: unknown }).message === 'string'
      ) {
        message = (payload.error as { message: string }).message;
      }
    } catch {
      // Non-JSON error body
    }
    throw new AssetShareApiError(code, message, response.status);
  }

  return response.json() as Promise<T>;
}

export const assetShareClient = {
  getStatus: (assetId: string, versionId: string) =>
    requestJson<AssetShareStatusResponse>(assetShareApiPath(assetId, versionId)),

  mutate: (assetId: string, versionId: string, mode: AssetShareMutationMode = 'create') =>
    requestJson<AssetShareMutationResponse>(assetShareApiPath(assetId, versionId), {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  stop: (assetId: string, versionId: string) =>
    requestJson<AssetShareMutationResponse>(assetShareApiPath(assetId, versionId), {
      method: 'DELETE',
    }),
};
