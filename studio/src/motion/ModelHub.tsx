import { NB3_LITE_MODEL, signupGrantState } from '../../../shared/signup-grant';
import '../../../packages/design-system/studio/discovery.css';
import './sceneDiscovery.css';
import { useToast } from '../hooks/useToast';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { isDesktopApp, openBillingAndRefreshOnFocus } from '../utils/platformHost';
import { useCloudFeatureEnabled, useExternalAgentSetupAvailable } from '../utils/cloudFeatures';
import { MotionIcon } from './icons';
import { GitHubLink } from './GitHubLink';
import { useI18n } from '../i18n/I18n';
import { Skeleton } from '../components/ui/Skeleton';
import { RemixIcon } from '../icons/RemixIcons';
import { ModelAvatar } from './settingsPrimitives';
import { useMediaCatalog } from './useMediaCatalog';
import { useAccountSummary } from './AccountSettings';
import { mediaLabels, sceneDestination, type StudioDestination } from './creativeStudios';
import { selectModelForHub } from './creationModels';
import type { GameCard } from '../../../shared/game-contract';
import { isModelRunnableOnProvider } from '../../../shared/gateway';
import { isOpenDesignProvider } from './imageMenuModels';
import type { AssetDraft } from './AssetComposer';
import { FableModelHubView } from './FableModelHubView';
import type { FableAgentSelectionMatch } from './model-hubs/fableCollection';
import { findModelHub, type HubShowcaseCase } from './modelHubs';
import { ModelShowcaseGallery, aspectRatioLabel, type ShowcaseRemixMeta } from './ModelShowcaseGallery';
import { HubVideoWall } from './HubVideoWall';
import { reportHubCardImpression, reportHubClick, reportHubPageView, reportHubPromoPillViewV2 } from './exploreTracking';
import { openPlansDialogWith, routeUpgradeClick } from './upgradeRouting';
import { BLACK_FRIDAY_CAMPAIGN, campaignPricingUrl, newCampaignEntryId, pricingLinkTargetProps, useBlackFridayActive } from './campaignAttribution';
import { hasEntitlementModalListeners, openEntitlementModal, useCloudWebMode } from './entitlementModalBus';
import { isUltraPlanTier } from './yearEndFlagships';
import { newTrackingId } from './pageTracking';
import { send, slugField } from './reporting';
import { setPendingAttribution, useCheckoutReturnRefresh } from './entitlementAttribution';
import { BackToExploreButton } from './BackToExploreButton';

// Session-scoped showcase card impression deduplication keyed by `<hubId>:<selectedTag>`.
// Persisting across remounts prevents bouncing between ModelHub and Studio from re-reporting the same fold.
const seenShowcaseImpressions = new Map<string, Set<string>>();
/** Test hook: clear page-session showcase card impression deduplication between renders. */
export function resetModelHubCaseImpressions() {
  seenShowcaseImpressions.clear();
}

/** Aggregates one model family: what it is, what to make with it, and whether this installation can use it. */
export function ModelHub({ id, backLabel, onExplore, onProvider, onOpenMcp, onModel, onUse, onScene, onSettings, onStartScenario, onPlayGame, onBuildGame, onRemixGame, hasProject = false }: {
  id: string; backLabel?: string; onOpenMcp?: () => void; hasProject?: boolean; onExplore: () => void; onProvider: (provider: string) => void; onModel: (id: string) => void;
  onUse: () => void; onScene?: (destination: StudioDestination, seed?: string | AssetDraft) => void; onSettings: (section: 'account' | 'subscription') => void; onStartScenario?: () => void;
  onPlayGame?: (game: GameCard) => void; onBuildGame?: (preferredSelection?: FableAgentSelectionMatch | null) => void; onRemixGame?: (game: GameCard) => void;
}) {
  const { t, locale } = useI18n();
  const cloudWeb = useCloudWebMode();
  const providersEnabled = useCloudFeatureEnabled('modelProviders');
  const bfActive = useBlackFridayActive();
  const [entryId, setEntryId] = useState(newCampaignEntryId);
  const [query, setQuery] = useState('');
  const [mcpConnected, setMcpConnected] = useState(false);
  const toast = useToast();
  const search = useRef<HTMLInputElement>(null);
  const searchShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  const hub = findModelHub(id);
  const { catalog, failed, retry } = useMediaCatalog(Boolean(hub && hub.kind !== 'game'));
  const account = useAccountSummary();
  const signedIn = account.account?.state === 'signed-in';
  const refreshAccount = account.refresh;
  useEffect(() => {
    if (cloudWeb && id === 'nano-banana-3' && signedIn) void refreshAccount(true, true);
  }, [cloudWeb, id, signedIn, refreshAccount]);
  const externalAgentSetup = useExternalAgentSetupAvailable();
  const activeWorkspaceId = account.account?.activeWorkspace?.id;
  useEffect(() => {
    if (!externalAgentSetup || !signedIn) {
      setMcpConnected(false);
      return;
    }
    const controller = new AbortController();
    void fetch('/motion-api/connections', { credentials: 'same-origin', signal: controller.signal })
      .then(res => (res.ok ? res.json() : null))
      .then((data: { connections?: Array<{ workspaceId?: string; activeTokenCount?: number }> } | null) => {
        if (controller.signal.aborted) return;
        const connected = Boolean(
          Array.isArray(data?.connections) &&
            data.connections.some(
              item =>
                (!activeWorkspaceId || !item?.workspaceId || item.workspaceId === activeWorkspaceId) &&
                typeof item?.activeTokenCount === 'number' &&
                item.activeTokenCount > 0,
            ),
        );
        setMcpConnected(connected);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMcpConnected(false);
      });
    return () => { controller.abort(); };
  }, [signedIn, activeWorkspaceId, externalAgentSetup]);
  const isUltra = signedIn && !account.account?.billingUnavailable && isUltraPlanTier(account.account?.plan);
  const viewed = useRef<string | null>(null);
  const accountKnown = account.account !== null || account.error;
  const isShowcaseHub = Boolean(
    hub && (hub.kind === 'showcase' || (hub.cases && hub.cases.length > 0 && hub.videos.length === 0)),
  );
  const promoBadgeText = hub?.promoBadge ? t(hub.promoBadge) : undefined;
  const markBfPillCheckoutReturn = useCheckoutReturnRefresh('model_hub', 'model_hub_bf_pill');
  const markPlansCheckoutReturn = useCheckoutReturnRefresh('model_hub', 'model_hub_upgrade');
  const bfPillReportedRef = useRef<string | null>(null);
  const bfPillImpressionEntryRef = useRef<{ hubId: string; entryId: string } | null>(null);
  const showBfPill = Boolean(hub && bfActive && !isUltra && ((isShowcaseHub && promoBadgeText) || hub.kind === 'game'));
  useEffect(() => {
    if (!hub || !showBfPill) { bfPillImpressionEntryRef.current = null; return; }
    if (bfPillImpressionEntryRef.current?.hubId !== hub.id) {
      bfPillImpressionEntryRef.current = { hubId: hub.id, entryId };
    }
  }, [hub, showBfPill, entryId]);
  useEffect(() => {
    if (!hub || viewed.current === hub.id || !accountKnown) return;
    viewed.current = hub.id;
    reportHubPageView(hub.id, hasProject, signedIn);
  }, [hub, accountKnown, signedIn, hasProject]);
  useEffect(() => {
    if (!hub || !showBfPill) { bfPillReportedRef.current = null; return; }
    if (!accountKnown || bfPillReportedRef.current === hub.id) return;
    bfPillReportedRef.current = hub.id;
    const impressionEntryId = bfPillImpressionEntryRef.current?.hubId === hub.id
      ? bfPillImpressionEntryRef.current.entryId
      : entryId;
    send('surface_view', {
      page_name: 'model_hub',
      area: 'hub_header',
      element: 'banner',
      hook_id: 'model_hub_bf_pill',
      campaign_id: BLACK_FRIDAY_CAMPAIGN,
      entry_id: impressionEntryId,
      ...slugField('hub_id', hub.id),
      signed_in: signedIn,
    });
    reportHubPromoPillViewV2(hub.id, impressionEntryId);
  }, [hub, showBfPill, accountKnown, entryId, signedIn]);
  if (!hub) return <main className="om-explore"><div className="om-discovery-page">
    <div><BackToExploreButton onClick={onExplore} /></div>
    <section><h1 className="om-title">{t('Page unavailable')}</h1><p className="om-muted">{id}</p></section>
  </div></main>;
  if (hub.kind === 'game') {
    return (
      <FableModelHubView
        hub={hub}
        signedIn={signedIn}
        bfEntryId={entryId}
        onRotateBfEntryId={() => setEntryId(newCampaignEntryId())}
        backLabel={backLabel}
        onExplore={onExplore}
        onProvider={onProvider}
        onSettings={onSettings}
        onUse={onUse}
        onPlayGame={onPlayGame}
        onBuildGame={onBuildGame}
        onRemixGame={onRemixGame}
      />
    );
  }
  const providers = catalog?.status.providers ?? [];
  const served = (catalog?.models ?? [])
    .filter(model => hub.modelPattern.test(model.id) || hub.modelPattern.test(model.modelId) || hub.modelPattern.test(model.label))
    .sort((a, b) => {
      const aOpen = Number(isOpenDesignProvider(a.provider));
      const bOpen = Number(isOpenDesignProvider(b.provider));
      if (bOpen !== aOpen) return bOpen - aOpen;
      const aAvail = Number(isModelRunnableOnProvider(a, providers));
      const bAvail = Number(isModelRunnableOnProvider(b, providers));
      return bAvail - aAvail;
    });
  const companions = catalog?.models.filter(model => !served.includes(model) && (hub.companionPattern.test(model.id) || hub.companionPattern.test(model.modelId))) ?? [];
  const provider = catalog?.status.providers.find(item => item.id === hub.provider);
  const gateway = catalog?.status.providers.find(item => item.id === 'opendesign') ?? catalog?.status.providers[0];
  const matchHubModel = (scene?: StudioDestination['scene']) =>
    selectModelForHub(hub.id, catalog?.models ?? [], scene, catalog?.status.providers);
  const primaryMatchedModel = matchHubModel(hub.primaryDestination?.scene);
  const track = (area: Parameters<typeof reportHubClick>[1], element: Parameters<typeof reportHubClick>[2], fields: Parameters<typeof reportHubClick>[3] = {}) =>
    reportHubClick(hub.id, area, element, { signedIn, ...fields });

  const openDestination = (destination: StudioDestination, seed?: string | AssetDraft) => {
    const matched = matchHubModel(destination.scene);
    // Resolve NB3 against the signed-in catalog after navigation, not a guest/old-plan preview.
    const nb3Hub = cloudWeb && hub.id === 'nano-banana-3';
    const resolved = sceneDestination(destination.scene, destination, nb3Hub ? null : matched?.id ?? null);
    const nextSeed = seed ?? (nb3Hub || (!matched && !catalog && !failed) ? {
      modality: destination.scene.modality,
      prompt: '',
      preferredModel: `hub:${hub.id}`,
      references: [],
    } satisfies AssetDraft : undefined);
    if (onScene) onScene(resolved, nextSeed);
    else onUse();
  };

  const launchShowcaseRemix = (item: HubShowcaseCase, promptText: string, meta: ShowcaseRemixMeta) => {
    const prompt = promptText.trim();
    const area = meta.area === 'detail' ? 'hub_video_detail' : 'hub_videos';
    const aspect = aspectRatioLabel(item.aspectRatio);
    const modality = item.destination.scene.modality;
    const remixClip = item.videoHd || item.video;
    const matched = matchHubModel(item.destination.scene);
    const draft: AssetDraft = {
      modality,
      prompt,
      preferredModel: cloudWeb && hub.id === 'nano-banana-3' ? `hub:${hub.id}` : matched?.id ?? (!catalog && !failed ? `hub:${hub.id}` : undefined),
      shotPreferences: { aspect, duration: modality === 'video' ? Math.round(item.durationSec ?? 5) : undefined },
      guideExample: {
        title: t(item.title),
        prompt,
        poster: item.poster,
        clip: modality === 'video' ? remixClip : undefined,
        posterAspect: item.aspectRatio,
      },
      references: [],
      source: { hubId: hub.id, templateId: item.id, promptEdited: meta.promptEdited, initialPrompt: prompt },
    };
    track(area, 'start_use', {
      template: item.id,
      ...(meta.position >= 0 ? { position: meta.position } : {}),
      model: matched?.id ?? primaryMatchedModel?.id ?? hub.id,
      promptEdited: meta.promptEdited,
    });
    openDestination(item.destination, draft);
  };

  const openShowcaseDetail = (item: HubShowcaseCase, position: number, selectedTag: string) => {
    track('hub_videos', 'open_detail', {
      template: item.id,
      ...(position >= 0 ? { position } : {}),
      filter: selectedTag,
    });
  };

  const selectShowcaseCategory = (nextTag: string) => {
    track('hub_videos', 'category_select', { filter: nextTag });
  };

  const eyebrowText = t(hub.eyebrow);
  const nb3FreeView = cloudWeb && hub.id === 'nano-banana-3' && (
    !signedIn || account.account?.plan === 'free' || account.account?.plan === 'go' || gateway?.mediaEntitlement === 'not-included'
  );
  const grant = account.account?.signupGrant;
  const grantState = account.error || account.account?.billingUnavailable || gateway?.signupGrantState === 'unknown'
    ? 'unknown' : signupGrantState(grant);
  const summaryText = nb3FreeView
    ? t('Nano Banana 3 Lite generates 1K images. Upgrade for the flagship model and up to 8K resolution.')
    : t(hub.summary);
  const nb3GrantText = !nb3FreeView || (signedIn && account.account?.plan === 'go') || account.error ? undefined
    : account.account?.state === 'signed-out'
    ? t('Standard Free signup gift: $0.10 for 3 days, up to 100 Lite images at $0.001 each, shared with other eligible models.')
    : grantState === 'active' && grant && grant.allowedModels.includes(NB3_LITE_MODEL)
      ? t('Shared signup gift remaining: ${amount}. Expires {date}.', {
        amount: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(grant.remainingUsd)), date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(grant.expiresAt)),
      })
      : !signedIn || grantState === 'unknown' ? undefined
      : grantState === 'active'
        ? t('This signup gift does not cover Nano Banana 3 Lite.')
        : t('No active signup gift remains.');
  const primaryCtaText = hub.primaryCta ? t(hub.primaryCta) : t('Open in {studio}', { studio: t('Motion Studio') });
  const pricingHref = campaignPricingUrl(locale, 'opengame_model_hub_bf_pill', entryId);
  const claimBfOffer = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedId = entryId;
    if (bfPillImpressionEntryRef.current?.hubId !== hub.id) {
      bfPillImpressionEntryRef.current = { hubId: hub.id, entryId: clickedId };
    }
    markBfPillCheckoutReturn(clickedId);
    event.currentTarget.href = campaignPricingUrl(locale, 'opengame_model_hub_bf_pill', clickedId, {
      persistAuthContext: true,
    });
    routeUpgradeClick(event, 'opengame_model_hub_bf_pill', clickedId, { report: destination => track('hub_header', 'claim_offer', {
      hookId: 'model_hub_bf_pill',
      entryId: clickedId,
      campaignId: BLACK_FRIDAY_CAMPAIGN,
      destination,
    }) });
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
  };
  // Signed in, "View plans" opens the console plans dialog directly; before, it went to Settings › Subscription first.
  const viewPlans = () => {
    const entryId = newTrackingId();
    if (!signedIn) {
      setPendingAttribution('sign_in', 'model_hub_signin', entryId);
      track('hub_availability', 'sign_in', { hookId: 'model_hub_signin', entryId });
      onSettings('account');
      return;
    }
    if (cloudWeb) {
      setPendingAttribution('subscription', 'model_hub_upgrade', entryId);
      track('hub_availability', 'view_plans', { hookId: 'model_hub_upgrade', entryId });
      onSettings('subscription');
      return;
    }
    markPlansCheckoutReturn(entryId);
    void openPlansDialogWith({ hookId: 'model_hub_upgrade', entryId, studioId: 'model_hub', modality: 'all' }).then(
      () => track('hub_availability', 'view_plans', { hookId: 'model_hub_upgrade', entryId, destination: 'amr_plans' }),
      () => {
        // The local service could not open it: fall back to Settings › Subscription, as before (no plans destination).
        track('hub_availability', 'view_plans', { hookId: 'model_hub_upgrade', entryId });
        setPendingAttribution('subscription', 'model_hub_upgrade', entryId);
        onSettings('subscription');
      },
    );
  };

  const claimPromo = (event: MouseEvent<HTMLAnchorElement>) => {
    const clickedEntryId = entryId;
    markBfPillCheckoutReturn(clickedEntryId);
    track('hub_header', 'claim_offer', {
      campaignId: BLACK_FRIDAY_CAMPAIGN,
      hookId: 'model_hub_bf_pill',
      entryId: clickedEntryId,
      interactionMethod: event.detail === 0 ? 'keyboard' : 'pointer',
    });
    const targetUrl = campaignPricingUrl(locale, 'opengame_model_hub_bf_pill', clickedEntryId, {
      persistAuthContext: true,
    });
    event.currentTarget.href = targetUrl;
    window.setTimeout(() => setEntryId(newCampaignEntryId()), 0);
    if (isDesktopApp() && (event.button === 0 || event.button === 1)) {
      event.preventDefault();
      void openBillingAndRefreshOnFocus(targetUrl, undefined, { dispatchAccountChanged: false });
    }
  };

  if (isShowcaseHub) {
    const primaryCta = hub.primaryDestination ? (
      <Button
        type="button"
        variant="plain"
        className="om-hub-editorial-cta"
        onClick={() => {
          track('hub_hero', 'open_in_studio');
          openDestination(hub.primaryDestination!);
        }}
      >
        <span>{primaryCtaText}</span>
      </Button>
    ) : undefined;
    const headerPromo = bfActive && !isUltra && promoBadgeText ? (
      <a
        className="om-hub-promo-pill"
        href={pricingHref}
        {...pricingLinkTargetProps()}
        onAuxClick={event => { if (event.button === 1) (cloudWeb ? claimPromo : claimBfOffer)(event); }}
        onClick={cloudWeb ? claimPromo : claimBfOffer}
      >
        {promoBadgeText}
      </a>
    ) : undefined;
    return (
      <main className="om-explore om-model-hub-page">
        <div className="om-discovery-page om-model-hub om-model-hub-showcase" data-hub={hub.id}>
          <ModelShowcaseGallery
            galleryKey={hub.id}
            title={hub.latestModel}
            summary={summaryText}
            summaryNote={nb3GrantText}
            defaultModelLabel={hub.latestModel}
            cases={hub.cases ?? []}
            emptyKind={hub.primaryDestination?.scene.modality === 'video' ? 'video' : 'image'}
            headingLevel={1}
            searchQuery={query}
            headerPromo={headerPromo}
            headerCta={primaryCta}
            emptyCta={primaryCta}
            onRemix={launchShowcaseRemix}
            onOpenDetail={openShowcaseDetail}
            onSelectCategory={selectShowcaseCategory}
            onCopyPrompt={(item, copyStatus) => {
              track('hub_video_detail', 'copy_prompt', { template: item.id, copyStatus });
            }}
            impressionTracking={{
              enabled: accountKnown,
              resultKeyPrefix: hub.id,
              onCardImpression: (item, position, selectedTag, resultKey) => {
                if (!accountKnown) return false;
                let seen = seenShowcaseImpressions.get(resultKey);
                if (seen?.has(item.id)) return true;
                if (!seen) {
                  seen = new Set();
                  seenShowcaseImpressions.set(resultKey, seen);
                }
                seen.add(item.id);
                reportHubCardImpression(hub.id, item.id, position, signedIn, selectedTag);
                return true;
              },
            }}
            onToast={(message, tone) => toast.showToast(message, tone, 'feedback')}
          />
        </div>
        <StudioToastViewport {...toast} />
      </main>
    );
  }

  return <main className="om-explore om-model-hub-page" onKeyDown={event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.current?.focus(); }
  }}>
    <div className="om-gallery-sticky-header"><header className="om-gallery-header">
      <div className="om-gallery-wordmark"><BackToExploreButton onClick={() => { track('hub_header', 'back_to_explore'); onExplore(); }} /><span className="om-gallery-page-label">{hub.latestModel}</span></div>
      <div className="om-control-row om-gallery-header-actions">
        <label className="om-field om-search-field"><MotionIcon name="search" size={16} /><input ref={search} type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} onFocus={() => track('hub_header', 'search_focus')}
          placeholder={t('Search videos, creators, scenes…')} aria-label={t('Search videos')} /><kbd>{searchShortcut}</kbd></label>
        <GitHubLink className="om-button" />
      </div>
    </header></div>
    <div className="om-discovery-page om-model-hub" data-hub={hub.id}>

    <header className="om-model-hub-hero">
      <img src={hub.poster} alt="" />
      <div className="om-model-hub-hero-copy">
        <span className="om-model-hub-eyebrow"><RemixIcon name="sparkling-line" size={16} />{eyebrowText} · {hub.vendor}</span>
        <h1>{hub.latestModel}</h1>
        <p>{summaryText}</p>
        <div className="om-model-hub-actions">
          <Button
            variant="ghost"
            className="om-button h-auto"
            data-primary="media"
            onClick={() => {
              if (signedIn) {
                track('hub_hero', 'open_in_studio');
                onUse();
                return;
              }
              const entryId = newTrackingId();
              track('hub_hero', 'sign_in', { hookId: 'model_hub_signin', entryId });
              if (cloudWeb && !isDesktopApp() && hasEntitlementModalListeners()) {
                openEntitlementModal({ mode: 'guest', hookId: 'model_hub_signin', entryId });
                return;
              }
              setPendingAttribution('sign_in', 'model_hub_signin', entryId);
              onSettings('account');
            }}
          >
            {t('Open in {studio}', { studio: t('Motion Studio') })}
            <RemixIcon name="arrow-right-line" size={16} />
          </Button>
          {externalAgentSetup && (signedIn && mcpConnected ? (
            <Button
              variant="plain"
              className="om-button om-model-hub-connected"
              onClick={() => {
                track('hub_hero', 'manage_connection');
                if (onOpenMcp) onOpenMcp();
                else onProvider('opendesign');
              }}
              title={t('Connect MCP')}
            >
              <RemixIcon name="checkbox-circle-fill" size={16} />
              {t('Connected to {provider}', { provider: gateway?.label ?? 'OpenDesign' })} · MCP
            </Button>
          ) : (
            <Button
              variant="ghost"
              className="om-button h-auto"
              onClick={() => {
                track('hub_hero', 'manage_connection');
                if (onOpenMcp) onOpenMcp();
                else onProvider('opendesign');
              }}
            >
              <RemixIcon name="plug-line" size={16} />
              {t('Connect MCP')}
            </Button>
          ))}
          {onStartScenario && (
            <Button variant="ghost" type="button" className="om-button h-auto" onClick={() => { track('hub_hero', 'open_in_studio'); onStartScenario(); }}>
              <RemixIcon name="route-line" size={16} />{t('Start Gemini 4 Neon workflow')}
            </Button>
          )}
        </div>
      </div>
    </header>

    {hub.videos.length > 0 && <HubVideoWall hubId={hub.id} signedIn={accountKnown ? signedIn : undefined} videos={hub.videos} query={query} title={hub.title} />}

    <section aria-live="polite">
      <h2 className="om-subtitle">{t('Availability in OpenMotion')}</h2>
      {failed ? <Button variant="ghost" className="om-button h-auto" onClick={retry}>{t('Retry loading models')}</Button>
        : !catalog ? <Skeleton className="om-featured-template-skeleton" />
        : served.length ? <div className="om-model-hub-models">{served.map((model, index) => <Button variant="plain" key={model.id} className="om-model-hub-model" onClick={() => { track('hub_availability', 'select_model', { model: model.id, position: index }); onModel(model.id); }}>
            <ModelAvatar name={model.label} modelId={model.modelId} provider={{ id: model.provider, custom: model.source === 'custom' }} />
            <span><strong>{model.label}</strong><small>{model.provider} · {model.modelId}</small></span><RemixIcon name="arrow-right-s-line" size={16} />
          </Button>)}</div>
        : <div className="om-model-hub-paths">
            {providersEnabled && <p className="om-muted">{t('Two ways to use {model}:', { model: hub.modelName })}</p>}
            <div className="om-model-hub-path" data-recommended="true">
              <span className="om-model-hub-path-label">{t('Recommended')}</span>
              {/* Signed-in people are never asked to sign in again; they see what their plan needs instead. */}
              <strong><RemixIcon name="account-circle-line" size={16} />{t(signedIn ? 'Use it with your OpenDesign plan' : 'Sign in and subscribe')}</strong>
              <p>{t(signedIn ? '{model} appears here as soon as OpenDesign serves it on your plan. No API key needed.' : 'Sign in to OpenDesign with a paid plan and use {model} right away. No API key needed.', { model: hub.modelName })}</p>
              <Button variant="ghost" className="om-button h-auto" data-primary onClick={viewPlans}>{t(signedIn ? 'View plans' : 'Sign in')}<RemixIcon name="arrow-right-line" size={16} /></Button>
            </div>
            {providersEnabled && <div className="om-model-hub-path">
              <strong><RemixIcon name="plug-line" size={16} />{t('Connect your own API key')}</strong>
              <p>{t(provider?.available ? 'Your Gemini API key is connected. {model} appears here once your key has access.' : 'Add a Gemini API key with paid access. Usage is billed by Google.', { model: hub.modelName })}</p>
              <Button variant="ghost" className="om-button h-auto" onClick={() => { track('hub_availability', provider?.available ? 'manage_connection' : 'connect_key'); onProvider(hub.provider); }}><RemixIcon name="plug-line" size={16} />{t(provider?.available ? 'Model providers' : 'Connect {provider}', { provider: provider?.label ?? 'Gemini' })}</Button>
            </div>}
          </div>}
    </section>

    {companions.length > 0 && <section>
      <h2 className="om-subtitle">{t('Pair with {vendor} media models', { vendor: 'Google' })}</h2>
      <div className="om-model-hub-models">{companions.map((model, index) => <Button variant="plain" key={model.id} className="om-model-hub-model" onClick={() => { track('hub_availability', 'select_model', { model: model.id, position: served.length + index }); onModel(model.id); }}>
        <ModelAvatar name={model.label} modelId={model.modelId} provider={{ id: model.provider, custom: model.source === 'custom' }} />
        <span><strong>{model.label}</strong><small>{t(mediaLabels[model.modality])} · {model.provider}</small></span><RemixIcon name="arrow-right-s-line" size={16} />
      </Button>)}</div>
    </section>}

  </div></main>;
}
