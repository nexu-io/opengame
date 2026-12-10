import { Button } from 'open-design-ui/button';
import { useEffect, useState, type MouseEvent } from 'react';
import type { Model } from '../../../shared/gateway';
import { openDesignModels } from '../../../shared/opendesign-models';
import { currentProductId } from '../../../shared/product-identity';
import { useI18n, type Translate } from '../i18n/I18n';
import { ModelAvatar } from './settingsPrimitives';
import { mediaEditorDestination, modelDestination, type StudioDestination } from './creativeStudios';
import { useMediaCatalog } from './useMediaCatalog';
import { providerReady } from './imageMenuModels';
import { modelFields, send } from './reporting';
import {
  BLACK_FRIDAY_CAMPAIGN,
  YEAR_END_CAMPAIGN,
  blackFridayHeroActive,
  campaignPricingUrl,
  newCampaignEntryId,
  pricingLinkTargetProps,
  readBlackFridayCountdown,
  readYearEndCountdown,
  yearEndHeroActive,
} from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import { resolveExploreHeroCopy } from './ExploreBlackFridayHero';
import { trackMotion } from './tracking';
import { routeUpgradeClick } from './upgradeRouting';

/**
 * Six OpenDesign Cloud media models, in grid order. Each line comes from the Cloud catalogue's own description, so a
 * tile never promises more than the model does; a badge only states a fact (a new model, its top resolution).
 */
const GRID_MODELS: { modelId: string; medium: 'image' | 'video'; label?: string; note: string; badge?: { label: string; tone: 'new' | 'spec' } }[] = [
  { modelId: 'magi-2', medium: 'video', note: 'Native 1080p video with references', badge: { label: 'New', tone: 'new' } },
  { modelId: 'doubao-seedance-2-5-260628', medium: 'video', note: 'Up to 1080p video, 4–30s', badge: { label: '1080P', tone: 'spec' } },
  { modelId: 'gpt-image-2.6-sunburst', medium: 'image', note: 'High-fidelity images, up to 16 references' },
  { modelId: 'doubao-seedance-2-5-flash-261115', medium: 'video', note: 'Fast, budget-friendly 720p video' },
  { modelId: 'seedream-5.5', medium: 'image', note: 'Latest Seedream, low-cost 1K/2K images' },
  // Not in the official label table yet; the catalogue only carries the raw ID as its label.
  { modelId: 'nano-banana-2', medium: 'image', label: 'Nano Banana 2', note: 'High-detail 1K/2K images and edits, up to 5 references' },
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

/** Compact campaign card beside the model tiles: mirrors the active Explore hero (Black Friday or Year-End), with its own entry id. */
function CampaignCard({ active, yearEnd = false, onExpire, onMarkCheckoutReturn }: { active: boolean; yearEnd?: boolean; onExpire: () => void; onMarkCheckoutReturn?: (entryId: string) => void }) {
  const { t, locale } = useI18n();
  const blackFridayCopy = resolveExploreHeroCopy(t);
  const yearEndCopy = resolveYearEndGridCopy(t);
  const [time, setTime] = useState(() => (yearEnd ? readYearEndCountdown() : readBlackFridayCountdown()));
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  // The route viewport owns the listener so it outlives Explore; the local one is only a fallback when rendered alone.
  const localMarkCheckoutReturn = useCheckoutReturnRefresh('explore', 'explore_bf_grid', undefined, { enabled: !onMarkCheckoutReturn });
  const markCheckoutReturn = onMarkCheckoutReturn ?? localMarkCheckoutReturn;
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      if (yearEnd) {
        if (!yearEndHeroActive()) { onExpire(); return; }
        setTime(readYearEndCountdown());
        return;
      }
      if (!blackFridayHeroActive()) { onExpire(); return; }
      setTime(readBlackFridayCountdown());
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [active, yearEnd, onExpire]);
  const campaignId = yearEnd ? YEAR_END_CAMPAIGN : BLACK_FRIDAY_CAMPAIGN;
  const pricingContext = yearEnd ? { campaignId: YEAR_END_CAMPAIGN } : undefined;
  const claim = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    markCheckoutReturn(clickedId);
    const interactionMethod = event.detail === 0 ? 'keyboard' as const : 'pointer' as const;
    event.currentTarget.href = campaignPricingUrl(locale, 'opengame_explore_bf_grid', clickedId, pricingContext);
    routeUpgradeClick(event, 'opengame_explore_bf_grid', clickedId, { report: destination => void trackMotion('ui_click', {
      page_name: 'explore', area: 'campaign_banner', element: 'claim_offer', hook_id: 'explore_bf_grid',
      campaign_id: campaignId, entry_id: clickedId, destination, interaction_method: interactionMethod,
    }) });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  const sectionLabel = yearEnd ? yearEndCopy.sectionLabel : blackFridayCopy.sectionLabel;
  const headline = yearEnd ? yearEndCopy.headline : blackFridayCopy.cnHeadline;
  const primaryCta = yearEnd ? yearEndCopy.primaryCta : blackFridayCopy.primaryCta;
  return (
    <div className="om-home-card om-home-grid-campaign" data-campaign-theme={yearEnd ? 'year-end' : 'black-friday'} role="group" aria-label={sectionLabel}>
      <time className="om-home-grid-countdown" dateTime={time.datetime}>
        <span><b>{time.hours}</b>h</span><span><b>{time.minutes}</b>m</span><span><b>{time.seconds}</b>s</span>
      </time>
      <strong className="om-home-grid-campaign-title" lang="en">
        {yearEnd ? (
          <><span>{yearEndCopy.titleLead}</span><span className="om-home-grid-campaign-title-accent">{yearEndCopy.titleHighlight}</span></>
        ) : (
          <><span>BLACK FRIDAY</span><span>50% OFF</span></>
        )}
      </strong>
      <p>{headline}</p>
      <a className="om-home-grid-campaign-cta" href={campaignPricingUrl(locale, 'opengame_explore_bf_grid', entryId, pricingContext)} {...pricingLinkTargetProps()}
        onClick={claim} onAuxClick={event => { if (event.button === 1) claim(event); }}>{primaryCta}</a>
    </div>
  );
}

/**
 * Home row after the model hubs, laid out like Higgsfield's Explore: the campaign card on the left while the
 * campaign runs, six model tiles on the right for every visitor. A tile opens the image or video editor with that Cloud
 * model already picked, so the visitor goes straight to generating (billed to their OpenDesign credits).
 */
export function HomeModelGrid({ active, showCampaign, yearEnd = false, onExpireCampaign, onMarkCheckoutReturn, onNavigate }: {
  active: boolean;
  showCampaign: boolean;
  yearEnd?: boolean;
  onExpireCampaign: () => void;
  onMarkCheckoutReturn?: (entryId: string) => void;
  onNavigate: (target: StudioDestination) => void;
}) {
  const { t } = useI18n();
  // Resolve a restored sign-in's plan first, so the grid picks account models (billed to credits), not an API key.
  const { catalog } = useMediaCatalog(active, true);
  // Every visitor sees all six tiles (guests, accounts without Cloud media, a catalogue that failed to load): the
  // catalogue only decides where a click lands. A served model opens with that exact entry picked. Otherwise the tile
  // pins the Cloud model only where the editor can resolve it: a signed-out picker previews the built-in Cloud
  // placeholders (with its own sign-in prompt). A model it cannot resolve opens the same editor unpinned, so the
  // editor picks its default model instead of showing nothing selected.
  const open = (entry: typeof GRID_MODELS[number], position: number) => {
    const scene = `text-to-${entry.medium}` as const;
    const served = cloudModel(catalog?.models, entry.modelId);
    // Only a loaded catalogue says the account is signed out; while it loads (or failed) the tile does not pin.
    const previewable = Boolean(catalog) && !providerReady([...(catalog?.status.providers ?? [])], 'account')
      && openDesignModels.some(model => model.modelId === entry.modelId && model.placeholder !== false);
    let target: StudioDestination | undefined;
    if (served) { try { target = modelDestination(served); } catch { /* fall through to the editor scene */ } }
    target ??= mediaEditorDestination(scene, served?.id ?? (previewable ? `account:${entry.modelId}` : null));
    send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'select_model', nav_target: 'media-editor',
      medium: entry.medium, position, ...modelFields(served?.id ?? `account:${entry.modelId}`) });
    onNavigate(target);
  };
  return (
    <section className="om-home-model-grid" data-campaign={showCampaign || undefined} data-tiles
      aria-label={t('Generate with a model')}>
      {showCampaign && <CampaignCard active={active} yearEnd={yearEnd} onExpire={onExpireCampaign} onMarkCheckoutReturn={onMarkCheckoutReturn} />}
      <div className="om-home-model-grid-tiles">
        {GRID_MODELS.map((entry, index) => (
          <Button key={entry.modelId} variant="plain" type="button" className="om-home-model-tile" data-model={entry.modelId}
            onClick={() => open(entry, index + 1)}>
            <span className="om-home-model-tile-head">
              <ModelAvatar name={officialLabel(entry)} modelId={entry.modelId} provider={{ id: 'account', custom: false }} />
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
      </div>
    </section>
  );
}
