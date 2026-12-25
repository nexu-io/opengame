import type { Modality } from '../../../shared/gateway';

export type WorkspaceResourceQuery = {
  kind?: string;
  query?: string;
  limit?: number;
  locale?: string;
  modality?: Modality;
  offset?: number;
};

export function resourcesCacheKey(params: WorkspaceResourceQuery = {}): string {
  return JSON.stringify([
    params.kind && params.kind !== 'all' ? params.kind : 'all',
    params.query?.trim() ?? '',
    params.limit ?? null,
    params.locale?.trim() ?? '',
    params.modality ?? null,
    params.offset ?? 0,
  ]);
}
