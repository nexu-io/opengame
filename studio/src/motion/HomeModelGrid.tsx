import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { isModelRunnableOnProvider, type Model } from '../../../shared/gateway';
import { openDesignModels } from '../../../shared/opendesign-models';
import { useI18n } from '../i18n/I18n';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import { Skeleton } from '../components/ui/Skeleton';
import { ModelAvatar } from './settingsPrimitives';
import { modelDestination, type StudioDestination } from './creativeStudios';
import { useMediaCatalog } from './useMediaCatalog';
import { modelFields, send } from './reporting';
import {
  BLACK_FRIDAY_CAMPAIGN,
  blackFridayHeroActive,
  campaignPricingUrl,
  newCampaignEntryId,
  pricingLinkTargetProps,
  readBlackFridayCountdown,
} from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import { resolveExploreHeroCopy } from './ExploreBlackFridayHero';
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

/** Compact Black Friday card beside the model tiles: the same countdown and offer as the Explore hero, its own entry id. */
function CampaignCard({ active, onExpire, onMarkCheckoutReturn }: { active: boolean; onExpire: () => void; onMarkCheckoutReturn?: (entryId: string) => void }) {
  const { t, locale } = useI18n();
  const cloud = useCloudDisklessMode();
  const copy = resolveExploreHeroCopy(t);
  const [time, setTime] = useState(() => readBlackFridayCountdown());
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
      if (!blackFridayHeroActive()) { onExpire(); return; }
      setTime(readBlackFridayCountdown());
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [active, onExpire]);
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
      persistAuthContext: true,
    });
    const report = (destination: UpgradeDestination) => void trackMotion('ui_click', {
      page_name: 'explore', area: 'campaign_banner', element: 'claim_offer', hook_id: 'explore_bf_grid',
      campaign_id: BLACK_FRIDAY_CAMPAIGN, entry_id: clickedId, destination, interaction_method: interactionMethod,
    });
    if (cloud) report('landing_pricing');
    else routeUpgradeClick(event, 'opengame_explore_bf_grid', clickedId, { report });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  return (
    <div className="om-home-card om-home-grid-campaign" role="group" aria-label={copy.sectionLabel}>
      <time className="om-home-grid-countdown" dateTime={time.datetime}>
        <span><b>{time.hours}</b>h</span><span><b>{time.minutes}</b>m</span><span><b>{time.seconds}</b>s</span>
      </time>
      <strong className="om-home-grid-campaign-title" lang="en"><span>BLACK FRIDAY</span><span>50% OFF</span></strong>
      <p>{copy.cnHeadline}</p>
      <a className="om-home-grid-campaign-cta" href={campaignPricingUrl(locale, 'opengame_explore_bf_grid', entryId)} {...pricingLinkTargetProps()}
        onClick={claim} onAuxClick={event => { if (event.button === 1) claim(event); }}>{copy.primaryCta}</a>
    </div>
  );
}

/**
 * Each featured model opens its compatible editor. The account variant takes precedence when runnable.
 */
export function HomeModelGrid({ active, showCampaign, onExpireCampaign, onMarkCheckoutReturn, onNavigate }: {
  active: boolean;
  showCampaign: boolean;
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
  // In cloud mode beside the Black Friday campaign card, wait for runnable models instead of flashing
  // 6 empty grey skeleton tiles that collapse when the account has no runnable cloud models.
  const hideTiles = failed || (catalog ? !tiles.length : (cloud && showCampaign));
  if (hideTiles && !showCampaign) return null;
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
    <section className="om-home-model-grid" data-campaign={showCampaign || undefined} data-tiles={hideTiles ? undefined : true}
      aria-label={t('Generate with a model')} aria-busy={!catalog && !failed}>
      {showCampaign && <CampaignCard active={active} onExpire={onExpireCampaign} onMarkCheckoutReturn={onMarkCheckoutReturn} />}
      {!hideTiles && <div className="om-home-model-grid-tiles">
        {!catalog ? GRID_MODELS.map(entry => <Skeleton key={entry.modelId} className="om-home-model-tile-skeleton" />)
          : tiles.map(({ entry, model, target }, index) => (
            <Button key={entry.modelId} variant="plain" type="button" className="om-home-model-tile" data-model={entry.modelId}
              onClick={() => open(model, target, index + 1)}>
              <ModelAvatar name={officialLabel(entry)} modelId={entry.modelId} provider={{ id: model.provider, custom: false }} />
              <span className="om-home-model-tile-name">
                <strong>{officialLabel(entry)}</strong>
                {entry.badge && <em data-tone={entry.badge.tone}>{entry.badge.tone === 'new' ? t(entry.badge.label) : entry.badge.label}</em>}
              </span>
              <span className="om-home-model-tile-note">{t(entry.note)}</span>
            </Button>
          ))}
      </div>}
    </section>
  );
}
