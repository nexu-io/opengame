import type { V2WorkType } from '../../../tracking/v2/enums';
import {
  handleMonetizationGateError,
  type MonetizationGateRequest,
} from '../motion/monetization/monetizationGateBus';
import { resolveAdsV2WorkType } from './adsTracking';

/**
 * Handles HTTP 402 / 403 monetization gate errors in Marketing Studio
 * (balance, plan, quota, concurrency) and opens `MonetizationGateModal` with `studioId: 'ads'`.
 */
export function handleAdsMonetizationError(
  error: unknown,
  options: {
    sceneId?: string;
    modality?: MonetizationGateRequest['modality'];
    workType?: V2WorkType;
    provider?: string | null;
    openModal?: boolean;
    onRetry?: () => void | Promise<unknown>;
  } = {},
): boolean {
  const resolvedWorkType = options.workType ?? resolveAdsV2WorkType({
    ...(options.modality && options.modality !== 'all' ? { modality: options.modality } : {}),
    sceneId: options.sceneId,
  });
  const gate = handleMonetizationGateError(
    error,
    {
      pageName: 'creative_studio',
      studioId: 'ads',
      modality: options.modality ?? 'all',
      ...(resolvedWorkType !== 'none' ? { workType: resolvedWorkType } : {}),
      provider: options.provider,
      onRecovered: options.onRetry,
    },
    { openModal: options.openModal },
  );
  return Boolean(gate);
}
