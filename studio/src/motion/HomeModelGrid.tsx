import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { isModelRunnableOnProvider, type Model } from '../../../shared/gateway';
import { openDesignModels } from '../../../shared/opendesign-models';
import { currentProductId } from '../../../shared/product-identity';
import { useI18n, type Translate } from '../i18n/I18n';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import { Skeleton } from '../components/ui/Skeleton';
import { ModelAvatar } from './settingsPrimitives';
import { modelDestination, type StudioDestination } from './creativeStudios';
import { useMediaCatalog } from './useMediaCatalog';
import { modelFields, send } from './reporting';
import {
  YEAR_END_CAMPAIGN,
  campaignPricingUrl,
  newCampaignEntryId,
  pricingLinkTargetProps,
  readYearEndCountdown,
  yearEndHeroActive,
} from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import { trackMotion } from './tracking';
import { trackV2ElementClicked, trackV2ElementViewed } from './trackingV2';
import { sanitizeSnakeEnum } from '../../../tracking/v2/contract.ts';
import { routeUpgradeClick, type UpgradeDestination } from './upgradeRouting';

/**
 * Six OpenDesign Cloud media models, in grid order. Each line comes from the Cloud catalogue's own description, so a
 * tile never promises more than the model does; a badge only states a fact (a new model, its top resolution).
 */
const GRID_MODELS: { modelId: string; label?: string; note: string; badge?: { label: string; tone: 'new' | 'spec' } }[] = [
  { modelId: 'magi-2', note: 'Native 1080p video with references', badge: { label: 'New', tone: 'new' } },
  { modelId: 'doubao-seedance-2-5-260628', note: 'Up to 1080p video, 4–30s', badge: { label: '1080P', tone: 'spec' } },
  { modelId: 'gpt-image-2.6-sunburst', note: 'High-fidelity images, up to 16 references' },
  { modelId: 'doubao-seedance-2-5-flash-261115', note: 'Fast, budget-friendly 720p video' },
  { modelId: 'seedream-5.5', note: 'Latest Seedream, low-cost 1K/2K images' },
  // Not in the official label table yet; the catalogue only carries the raw ID as its label.
  { modelId: 'nano-banana-2', label: 'Nano Banana 2', note: 'High-detail 1K/2K images and edits, up to 5 references' },
];

const officialLabel = (entry: { modelId: string; label?: string }) => entry.label ?? openDesignModels.find(model => model.modelId === entry.modelId)?.label ?? entry.modelId;

/** The account-billed catalogue entry for a Cloud model, else the same model served by an OpenDesign API key. */
function cloudModel(models: readonly Model[] | undefined, modelId: string) {
  return models?.find(model => model.provider === 'account' && model.modelId === modelId)
    ?? models?.find(model => model.provider === 'opendesign' && model.modelId === modelId);
}

function resolveYearEndGridCopy(t: Translate) {
  const isOpenGame = currentProductId() === 'opengame';
  return {
    sectionLabel: t('Up to 60% Off'),
    titleLead: 'YEAR-END',
    titleHighlight: 'UP TO 60% OFF',
    headline: isOpenGame
      ? t('8 flagships unlimited up to 365 days for game art, trailers & code')
      : t('Unlimited GPT Image 2.0, Nano Banana 2 & Seedream 5.5'),
    primaryCta: t('Claim Up to 60% Off'),
  };
}

/** Compact Year-End campaign card beside the model tiles, with its own entry id. */
function CampaignCard({ active, onExpire, onMarkCheckoutReturn }: { active: boolean; onExpire: () => void; onMarkCheckoutReturn?: (entryId: string) => void }) {
  const { t, locale } = useI18n();
  const cloud = useCloudDisklessMode();
  const yearEndCopy = resolveYearEndGridCopy(t);
  const [time, setTime] = useState(() => readYearEndCountdown());
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  const viewReportedRef = useRef(false);
  // The route viewport owns the listener so it outlives Explore; the local one is only a fallback when rendered alone.
  const localMarkCheckoutReturn = useCheckoutReturnRefresh('explore', 'explore_bf_grid', undefined, { enabled: !onMarkCheckoutReturn });
  const markCheckoutReturn = onMarkCheckoutReturn ?? localMarkCheckoutReturn;
  useEffect(() => {
    if (!active || viewReportedRef.current) return;
    viewReportedRef.current = true;
    trackV2ElementViewed({
      page: 'explore',
      area: 'card',
      element: 'banner',
      hook_id: 'campaign_cta',
      entry_id: entryId,
    });
  }, [active, entryId]);
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (!yearEndHeroActive()) { onExpire(); return; }
      setTime(readYearEndCountdown());
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [active, onExpire]);
  const pricingContext = { campaignId: YEAR_END_CAMPAIGN };
  const claim = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    markCheckoutReturn(clickedId);
    const interactionMethod = event.detail === 0 ? 'keyboard' as const : 'pointer' as const;
    trackV2ElementClicked({
      page: 'explore',
      area: 'card',
      element: 'cta_primary',
      hook_id: 'campaign_cta',
      entry_id: clickedId,
    });
    event.currentTarget.href = campaignPricingUrl(locale, 'opengame_explore_bf_grid', clickedId, {
      campaignId: YEAR_END_CAMPAIGN,
      persistAuthContext: true,
    });
    const report = (destination: UpgradeDestination) => void trackMotion('ui_click', {
      page_name: 'explore', area: 'campaign_banner', element: 'claim_offer', hook_id: 'explore_bf_grid',
      campaign_id: YEAR_END_CAMPAIGN, entry_id: clickedId, destination, interaction_method: interactionMethod,
    });
    if (cloud) report('landing_pricing');
    else routeUpgradeClick(event, 'opengame_explore_bf_grid', clickedId, { report });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  return (
    <div className="om-home-card om-home-grid-campaign" data-campaign-theme="year-end" role="group" aria-label={yearEndCopy.sectionLabel}>
      <time className="om-home-grid-countdown" dateTime={time.datetime}>
        <span><b>{time.hours}</b>h</span><span><b>{time.minutes}</b>m</span><span><b>{time.seconds}</b>s</span>
      </time>
      <strong className="om-home-grid-campaign-title" lang="en">
        <span>{yearEndCopy.titleLead}</span><span className="om-home-grid-campaign-title-accent">{yearEndCopy.titleHighlight}</span>
      </strong>
      <p>{yearEndCopy.headline}</p>
      <a className="om-home-grid-campaign-cta" href={campaignPricingUrl(locale, 'opengame_explore_bf_grid', entryId, pricingContext)} {...pricingLinkTargetProps()}
        onClick={claim} onAuxClick={event => { if (event.button === 1) claim(event); }}>{yearEndCopy.primaryCta}</a>
    </div>
  );
}

/**
 * Each featured model opens its compatible editor. The account variant takes precedence when runnable.
 */
export function HomeModelGrid({ active, showCampaign, yearEnd = true, onExpireCampaign, onMarkCheckoutReturn, onNavigate }: {
  active: boolean;
  showCampaign: boolean;
  yearEnd?: boolean;
  onExpireCampaign: () => void;
  onMarkCheckoutReturn?: (entryId: string) => void;
  onNavigate: (target: StudioDestination) => void;
}) {
  const { t } = useI18n();
  const cloud = useCloudDisklessMode();
  // Resolve a restored sign-in's plan first, so the grid picks account models (billed to credits), not an API key.
  const { catalog, failed } = useMediaCatalog(active, true);
  const availableModels = catalog?.models.filter(model => {
    if (!isModelRunnableOnProvider(model, catalog.status.providers)) return false;
    const capability = catalog.status.capabilities.find(item => item.modality === model.modality);
    return !capability || (capability.available && capability.modelIds.includes(model.id));
  });
  const tiles = GRID_MODELS.flatMap(entry => {
    const model = cloudModel(availableModels, entry.modelId);
    if (!model) return [];
    try { return [{ entry, model, target: modelDestination(model) }]; } catch { return []; }
  });
  // In cloud mode beside the campaign card, wait for runnable models instead of flashing
  // 6 empty grey skeleton tiles that collapse when the account has no runnable cloud models.
  const showYearEndCard = showCampaign && yearEnd;
  const hideTiles = failed || (catalog ? !tiles.length : (cloud && showYearEndCard));
  if (hideTiles && !showYearEndCard) return null;
  const open = (model: Model, target: StudioDestination, position: number) => {
    trackV2ElementClicked({
      page: 'explore',
      area: 'home_model_rail',
      element: 'open',
      position,
      option_value: sanitizeSnakeEnum(model.modelId || model.id),
      nav_target: 'studio',
    });
    send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'select_model', nav_target: 'media-editor',
      medium: model.modality, position, ...modelFields(model.id) });
    onNavigate(target);
  };
  return (
    <section className="om-home-model-grid" data-campaign={showYearEndCard || undefined} data-tiles={hideTiles ? undefined : true}
      aria-label={t('Generate with a model')} aria-busy={!catalog && !failed}>
      {showYearEndCard && <CampaignCard active={active} onExpire={onExpireCampaign} onMarkCheckoutReturn={onMarkCheckoutReturn} />}
      {!hideTiles && <div className="om-home-model-grid-tiles">
        {!catalog ? GRID_MODELS.map(entry => <Skeleton key={entry.modelId} className="om-home-model-tile-skeleton" />)
          : tiles.map(({ entry, model, target }, index) => (
            <Button key={entry.modelId} variant="plain" type="button" className="om-home-model-tile" data-model={entry.modelId}
              onClick={() => open(model, target, index + 1)}>
              <span className="om-home-model-tile-head">
                <ModelAvatar name={officialLabel(entry)} modelId={entry.modelId} provider={{ id: model.provider, custom: false }} />
                {entry.badge && (
                  <em className="om-home-model-tile-badge" data-tone={entry.badge.tone}>
                    {entry.badge.tone === 'new' ? t(entry.badge.label) : entry.badge.label}
                  </em>
                )}
              </span>
              <span className="om-home-model-tile-body">
                <span className="om-home-model-tile-name">
                  <strong>{officialLabel(entry)}</strong>
                </span>
                <span className="om-home-model-tile-note" title={t(entry.note)}>{t(entry.note)}</span>
              </span>
            </Button>
          ))}
      </div>}
    </section>
  );
}
