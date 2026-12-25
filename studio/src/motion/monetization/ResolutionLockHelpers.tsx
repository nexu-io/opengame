import { useEffect, useRef } from 'react';
import { Button } from 'open-design-ui/button';
import type { Model } from '../../../../shared/gateway';
import { formatResolutionLabel, type GenerationOption } from '../../../../shared/generation-options';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useV2RouteContext } from '../../router/V2RouteContext';
import { newCampaignEntryId } from '../campaignAttribution';
import { parseResolutionScore } from '../AccountSettings';
import { peekCachedGateway } from '../gatewayCache';
import { trackV2ElementViewedWithEntryId } from '../trackingV2';
import {
  YearEndExposure,
  interactionMethod,
  reportYearEndClick,
  reportYearEndClickV2,
  reportYearEndView,
  reportYearEndViewV2,
  yearEndExposureKey,
  yearEndFields,
} from '../yearEndTracking';
import './wave2Upsell.css';

export function ResolutionLockBadge({ tier }: { tier?: 'Pro' | 'Max' }) {
  if (!tier) return <RemixIcon name="lock-line" size={12} />;
  return (
    <span
      className="om-res-lock-badge"
      data-tier={tier.toLowerCase()}
      data-testid={`resolution-lock-${tier.toLowerCase()}`}
    >
      <RemixIcon name="lock-line" size={11} />
      <span>{tier}</span>
    </span>
  );
}

export function LockedResolutionExposure({
  active,
  modelId,
  entryId,
  onAdoptEntryId,
}: {
  active: boolean;
  modelId: string;
  entryId: string;
  onAdoptEntryId: (adopted: string) => void;
}) {
  const routeCtx = useV2RouteContext({ page: 'studio' });
  const seenRef = useRef<string | null>(null);

  useEffect(() => {
    const key = `${modelId}:${entryId}`;
    if (!active || routeCtx.suppressed || seenRef.current === key) return;
    seenRef.current = key;
    const res = trackV2ElementViewedWithEntryId(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'plan_tier_gate',
        entry_id: entryId,
      },
      { studio: routeCtx.studio, viewKey: `resolution_lock_options:${modelId}` },
    );
    if (res?.status === 'duplicate' && res.entryId && res.entryId !== entryId) {
      onAdoptEntryId(res.entryId);
    }
  }, [active, entryId, modelId, onAdoptEntryId, routeCtx.page, routeCtx.scene, routeCtx.studio, routeCtx.suppressed]);

  return null;
}

export function LockedResolutionYearEndHint({
  campaign,
  field,
  options,
  model,
  openPopover,
  visible,
  resolutionHintEntryId,
  setResolutionHintEntryId,
  isLockedResolution,
  lockedResolutionTier,
  onLockedResolutionClick,
  onClosePopover,
}: {
  campaign: boolean;
  field: GenerationOption;
  options: ReadonlyArray<{ value: string | number | boolean; label: string }>;
  model: Model;
  openPopover: string | null;
  visible?: boolean;
  resolutionHintEntryId: string;
  setResolutionHintEntryId: (id: string) => void;
  isLockedResolution?: (value: string) => boolean;
  lockedResolutionTier?: (value: string) => 'Pro' | 'Max' | undefined;
  onLockedResolutionClick?: (value: string, label: string, entryId?: string) => void;
  onClosePopover: () => void;
}) {
  const { t } = useI18n();
  if (!campaign || (field.key !== 'resolution' && field.key !== 'size') || !onLockedResolutionClick) return null;
  const lockedResolutions = options.filter(option => typeof option.value === 'string' && Boolean(isLockedResolution?.(option.value)));
  const resolutionRank = (option: { value: string | number | boolean }): number => {
    const value = typeof option.value === 'string' ? option.value : '';
    const tier = value ? lockedResolutionTier?.(value) : undefined;
    const tierRank = tier === 'Max' ? 2 : tier === 'Pro' ? 1 : 0;
    return tierRank * 1000 + (parseResolutionScore(value) ?? 0);
  };
  const highestLocked = lockedResolutions.reduce<typeof lockedResolutions[number] | undefined>(
    (best, option) => (!best || resolutionRank(option) > resolutionRank(best) ? option : best),
    undefined,
  );
  if (!highestLocked || typeof highestLocked.value !== 'string') return null;
  const lockedLabels = [...new Set(lockedResolutions.map(option => formatResolutionLabel(option.label)))];
  const highestTierLabel = lockedResolutionTier?.(highestLocked.value);
  const targetTier: 'pro' | 'max' = highestTierLabel === 'Max'
    ? 'max'
    : highestTierLabel === 'Pro'
      ? 'pro'
      : (parseResolutionScore(highestLocked.value) ?? 0) > 2
        ? 'max'
        : 'pro';
  const yearEnd = yearEndFields('ye_08', {
    campaign,
    targetTier,
    fallbackPlan: peekCachedGateway()?.status.providers.find(provider => provider.id === 'account')?.plan,
  });
  const modality = model.modality === 'image' || model.modality === 'video' || model.modality === 'audio'
    ? { modality: model.modality }
    : {};
  return (
    <Button
      variant="plain"
      type="button"
      className="om-resolution-yearend-hint"
      onClick={event => {
        reportYearEndClick('creative_studio', 'generation_params', 'open_upgrade', {
          ...yearEnd,
          hook_id: 'studio_res_gate',
          entry_id: resolutionHintEntryId,
          interaction_method: interactionMethod(event),
          ...modality,
        });
        reportYearEndClickV2('resolution_hint', 'studio', resolutionHintEntryId);
        onClosePopover();
        onLockedResolutionClick(String(highestLocked.value), formatResolutionLabel(highestLocked.label), resolutionHintEntryId);
        window.setTimeout(() => setResolutionHintEntryId(newCampaignEntryId()), 0);
      }}
    >
      {(visible ?? openPopover !== null) && (
        <YearEndExposure
          exposureKey={yearEndExposureKey(yearEnd, `resolution_hint|${resolutionHintEntryId}`)}
          report={() => {
            reportYearEndView('creative_studio', 'generation_params', 'upgrade', {
              ...yearEnd,
              hook_id: 'studio_res_gate',
              entry_id: resolutionHintEntryId,
              ...modality,
            });
            reportYearEndViewV2('resolution_hint', 'studio', resolutionHintEntryId);
          }}
        />
      )}
      <RemixIcon name="flashlight-fill" size={11} />
      <span className="om-resolution-yearend-hint-text">
        {t('Year-End up to 60% off · Unlock {resolutions}', { resolutions: lockedLabels.join(' / ') })}
      </span>
      <span className="om-resolution-yearend-hint-cta">{t('Upgrade')}</span>
    </Button>
  );
}
