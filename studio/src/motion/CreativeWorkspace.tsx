import '../../../packages/design-system/studio/mcp.css';
import './assets.css';
import './sceneDiscovery.css';
import { StudioComingSoon } from './StudioComingSoon';
import { studioComingSoon } from './creativeStudios';
import { Button } from 'open-design-ui/button';
import type { TechniqueStudio } from '../../../shared/studio-catalog';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { WorkspaceResourceActions } from './WorkspaceResourceActions';
import { BackToExploreButton } from './BackToExploreButton';
import { AssetsPage } from './AssetsPage';
import { findCinemaTemplate, type CinemaTemplate } from './cinemaTemplates';
import type { AssetDraft } from './AssetComposer';
import { useMediaCatalog } from './useMediaCatalog';
import { destinationTarget, reportCreativeClick } from './exploreTracking';
import { reportCapabilitySwitch } from './generationTracking';
import { isFeatureScene, mediaEditorDestination, mediaLabels, scenesForStudio, studioIconTone, studioDestination, studioDraftKey, supportsScene, type StudioDestination, type StudioScene } from './creativeStudios';
import { DesignSceneTabs, type DesignTabId } from '../design/scenes/DesignSceneTabs';
import { SoundSceneTabs } from './SoundSceneTabs';
import { findSoundTab, isSfxModel, type SoundTabId } from './soundTabs';
import type { MediaShowcaseHubId } from './mediaHubTargets';
import type { StudioRouteTab } from './workspacePageRouting';

export type StudioCreation = {
  destination: StudioDestination;
  catalog: ReturnType<typeof useMediaCatalog>;
  initialDraft?: AssetDraft;
  draftKey?: string;
  initialTab?: StudioRouteTab | null;
  communityHub?: MediaShowcaseHubId | null;
  /** Incremented only when arriving from an Explore model banner card click, signaling a one-shot composer model sync. */
  communityHubArrival?: number;
  onSelectStudioTab?: (tab: StudioRouteTab | null, hub?: MediaShowcaseHubId | null, replace?: boolean) => void;
  soundTab?: SoundTabId;
  selectSoundTab?: (tabId: SoundTabId, nextDraft?: AssetDraft, model?: string | null) => void;
  remember: (draft: AssetDraft) => void;
  useAsFirstFrame?: (reference: AssetDraft['references'][number]) => void;
  reuseInScene?: (sceneId: StudioScene['id'], draft: AssetDraft, model?: string | null) => void;
  chooseModel: (model: string | null, replace?: boolean) => void;
  /** Opens the scene's generation page, optionally with a prompt already filled in. */
  openCreate?: (prompt?: string, scene?: StudioScene['id'] | 'sfx') => void;
  /** Scene switcher rendered directly above the floating dock in Image Studio. */
  dockSceneSwitcher?: ReactNode;
  /** Optional portal host inside the top studio bar for Video Studio view tabs. */
  barTabsContainer?: HTMLElement | null;
  /** The generation page's current tracking entry, so the scene switcher's click joins the view it leaves. */
  onTrackingEntry?: (entryId: string | undefined) => void;
};

export function CreativeWorkspace({ destination, soundTab, studioTab, communityHub, communityHubArrival, onSelectStudioTab, skill, visit, onNavigate, onOpenStudio, breadcrumb, onBackToExplore, onExplore, onCollection, onOpenBrandKit, onSelectDesignScene, hasProject, active, drafts, cinemaTemplate: explicitCinemaTemplate, cinemaTemplateId }: {
  cinemaTemplate?: CinemaTemplate;
  cinemaTemplateId?: string | null;
  studioTab?: StudioRouteTab | null;
  communityHub?: MediaShowcaseHubId | null;
  communityHubArrival?: number;
  onSelectStudioTab?: (tab: StudioRouteTab | null, hub?: MediaShowcaseHubId | null, replace?: boolean) => void;
  onOpenBrandKit?: () => void;
  onSelectDesignScene?: (scene: DesignTabId) => void;
  soundTab?: SoundTabId | null;
  onOpenStudio: (next: StudioDestination) => void; breadcrumb?: ReactNode; onBackToExplore?: () => void;
  skill: string | null; onCollection: (studio: TechniqueStudio, replace?: boolean) => void; onExplore: () => void; drafts: RefObject<Map<string, AssetDraft>>; destination: StudioDestination | null; active: boolean; visit: number; onNavigate: (next: StudioDestination, nextSoundTab?: SoundTabId | null, replace?: boolean) => void; hasProject: boolean;
}) {
  const { t, locale } = useI18n();
  const landingTabsRef = useRef<HTMLElement>(null);
  const [videoBarTabsHost, setVideoBarTabsHost] = useState<HTMLDivElement | null>(null);
  const trackingEntry = useRef<string | undefined>(undefined);
  const comingSoon = studioComingSoon(destination?.studio);
  const catalog = useMediaCatalog(active && Boolean(destination) && !comingSoon,
    destination?.studio.id === 'design' || destination?.studio.id === 'cinema');
  const landingSceneId = destination?.landing ? destination.scene.id : null;
  useEffect(() => {
    if (!landingSceneId) return;
    const activeTab = landingTabsRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    activeTab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [landingSceneId]);
  if (!destination) return null;
  const { scene, studio } = destination;
  if (comingSoon && studio.surface === 'techniques') return <div className="om-assets-host om-creative-workspace"><StudioComingSoon studio={studio} onExploreSkills={() => onCollection(studio, true)} /></div>;
  const isSoundStudio = studio.id === 'sound';
  const activeSoundTab: SoundTabId | undefined = isSoundStudio
    ? (destination.landing ? (scene.id === 'speech' ? 'speech' : 'music') : (soundTab ?? (scene.id === 'speech' ? 'speech' : 'music')))
    : undefined;
  const cinemaTemplate = explicitCinemaTemplate ?? findCinemaTemplate(cinemaTemplateId ?? undefined);
  const draftKey = activeSoundTab ? `sound/${activeSoundTab}` : studioDraftKey(destination, skill) + (cinemaTemplate ? '/' + cinemaTemplate.id : '');
  const initialDraft: AssetDraft | undefined = drafts.current.get(draftKey) ?? (cinemaTemplate && {
    modality: 'video',
    prompt: (locale === 'zh-CN' ? cinemaTemplate.zh : cinemaTemplate.en).prompt,
    preferredModel: cinemaTemplate.model.id,
    shotPreferences: { aspect: cinemaTemplate.aspect, duration: cinemaTemplate.duration },
    references: [],
  });
  const firstFrameScene = studio.scenes.find(id => id === 'image-to-video');
  const useAsFirstFrame = scene.modality === 'image' ? (reference: AssetDraft['references'][number]) => {
    const next = destination.landing || !firstFrameScene ? mediaEditorDestination('image-to-video') : studioDestination(studio, firstFrameScene);
    const key = studioDraftKey(next, skill);
    const previous = drafts.current.get(key);
    const firstFrameRef: AssetDraft['references'][number] = {
      ...reference,
      reference: { ...reference.reference, role: 'first_frame' },
    };
    drafts.current.set(key, { ...previous, modality: 'video', prompt: previous?.prompt ?? '', references: [firstFrameRef] });
    onOpenStudio(next);
  } : undefined;
  const reuseInScene = (sceneId: StudioScene['id'], nextDraft: AssetDraft, model: string | null = null) => {
    const next = destination.landing || destination.mediaTab ? mediaEditorDestination(sceneId, model) : studioDestination(studio, sceneId, model);
    drafts.current.set(studioDraftKey(next, skill), nextDraft);
    onNavigate(next);
  };
  const pinned = catalog.catalog?.models.find(model => model.id === destination.model);
  const openCreate = destination.home ? (prompt?: string, sceneId?: StudioScene['id'] | 'sfx') => {
    const isSfx = sceneId === 'sfx';
    const target = scenesForStudio(studio).find(item => item.id === (isSfx ? 'music' : (sceneId ?? scene.id))) ?? scene;
    const next: StudioDestination = { ...studioDestination(studio, target.id, destination.model), mediaTab: true };
    if (prompt !== undefined) {
      const targetTab = isSfx ? 'sfx' : target.id === 'speech' ? 'speech' : 'music';
      const key = `sound/${targetTab}`;
      const previous = drafts.current.get(key);
      drafts.current.set(key, { ...previous, modality: next.scene.modality, prompt, references: previous?.references ?? [] });
    }
    onNavigate(next, isSfx ? 'sfx' : null);
  } : undefined;
  const selectSoundTab = isSoundStudio ? (tabId: SoundTabId, nextDraft?: AssetDraft, model?: string | null) => {
    const tabDef = findSoundTab(tabId);
    if (!tabDef) return;
    if (nextDraft) drafts.current.set(`sound/${tabId}`, nextDraft);
    const targetScene = scenesForStudio(studio).find(item => item.id === tabDef.backingScene) ?? scene;
    const keepPinned = model !== undefined
      ? model
      : pinned && supportsScene(pinned, targetScene) && (tabId === 'sfx' ? isSfxModel(pinned) : tabId === 'music' ? !isSfxModel(pinned) : true)
        ? pinned.id
        : null;
    const next: StudioDestination = { studio, scene: targetScene, model: keepPinned, ...(destination.mediaTab ? { mediaTab: true as const } : {}) };
    reportCreativeClick('creative_studio', 'studio_bar', 'scene_tab', destinationTarget(next));
    onNavigate(next, tabId === 'music' || tabId === 'speech' ? null : tabId);
  } : undefined;
  const showSoundBar = isSoundStudio && !destination.landing && !destination.home;
  const isImageStudio = studio.id === 'design' && scene.modality === 'image';
  const showImageBar = isImageStudio && destination.landing;
  const isVideoStudio = studio.id === 'cinema' && scene.modality === 'video';
  const showVideoBar = isVideoStudio && destination.landing;
  const showMediaBar = showImageBar || showVideoBar;
  const hideHeading = showSoundBar || isImageStudio || showVideoBar;
  // Unify Create video & Image to video in the Video Studio top bar while preserving /create/image-to-video deep links.
  const barScenes = scenesForStudio(studio).filter(item => !(isVideoStudio && item.id === 'image-to-video'));
  const isBarSceneActive = (item: StudioScene) =>
    item.id === scene.id || (isVideoStudio && item.id === 'text-to-video' && scene.id === 'image-to-video');
  const heading = destination.landing ? scene.label : destination.mediaTab ? mediaLabels[scene.modality] : studio.title;
  const imageDockTabs = isImageStudio ? (
    <nav ref={landingTabsRef} className="om-dock-scene-tabs" aria-label={t('Scenes')}>
      {scenesForStudio(studio).map(item => (
        <Button
          variant="plain"
          className="om-nav-item om-dock-scene-tab"
          key={item.id}
          aria-current={item.id === scene.id ? 'page' : undefined}
          onClick={() => {
            if (item.id === scene.id) return;
            const next = destination.landing
              ? mediaEditorDestination(item, !isFeatureScene(item) && pinned && supportsScene(pinned, item) ? pinned.id : null)
              : { studio, scene: item, model: pinned && supportsScene(pinned, item) ? pinned.id : null };
            reportCreativeClick('creative_studio', 'studio_bar', 'scene_tab', destinationTarget(next));
            reportCapabilitySwitch({ studio: studio.id, scene: scene.id, model: destination.model, modality: scene.modality, entryId: trackingEntry.current }, scene.id, item.id);
            onNavigate(next);
          }}
        >
          <RemixIcon name={item.icon} size={14} />
          <span>{t(item.label)}</span>
        </Button>
      ))}
      {!destination.landing && onSelectDesignScene && <DesignSceneTabs activeTab={null} onSelectDesignScene={onSelectDesignScene} />}
    </nav>
  ) : undefined;
  const showTopStudioBar = !isImageStudio || Boolean(onBackToExplore || onOpenBrandKit);
  return <div className="om-assets-host om-creative-workspace">
    {breadcrumb}
    {destination.home ? (onBackToExplore ? <BackToExploreButton onClick={onBackToExplore} /> : null) : <>
    <header className="om-studio-bar" data-sound-bar={showSoundBar || undefined} data-image-bar={showImageBar || undefined} data-video-bar={showVideoBar || undefined} data-image-dock-bar={isImageStudio || undefined} data-empty={!showTopStudioBar || undefined}>
      {!showSoundBar && !showVideoBar && onBackToExplore && <BackToExploreButton onClick={onBackToExplore} />}
      <h1 className={hideHeading ? 'sr-only' : 'om-subtitle'}>
        {!hideHeading && <span className="om-studio-heading-icon" data-tone={destination.landing ? scene.modality : studioIconTone(studio)}><RemixIcon name={destination.landing ? scene.icon : studio.icon} size={18} /></span>}
        {t(heading)}
      </h1>
      {isImageStudio ? null : destination.landing ? <nav ref={landingTabsRef} className="om-asset-tabs" aria-label={t('Scenes')}>{barScenes.map(item => <Button variant="plain" className={showImageBar ? 'om-nav-item om-image-scene-tab' : showVideoBar ? 'om-nav-item om-video-scene-tab' : 'om-nav-item'} key={item.id}
        aria-current={isBarSceneActive(item) ? 'page' : undefined} onClick={() => {
        if (isBarSceneActive(item)) return;
        // Feature scenes open without a pin so their defaults apply, as in the Image and Video menus.
        const next = mediaEditorDestination(item, !isFeatureScene(item) && pinned && supportsScene(pinned, item) ? pinned.id : null);
        reportCreativeClick('creative_studio', 'studio_bar', 'scene_tab', destinationTarget(next));
        onNavigate(next);
      }}>
        {showMediaBar && <RemixIcon name={item.icon} size={14} />}
        {t(item.label)}
      </Button>)}</nav> : isSoundStudio && activeSoundTab && selectSoundTab ? (
        <nav className="om-asset-tabs om-sound-studio-tabs" aria-label={t('Scenes')}>
          <SoundSceneTabs activeTab={activeSoundTab} capabilities={catalog.catalog?.capabilities} onSelectTab={tabId => selectSoundTab(tabId)} />
        </nav>
      ) : <nav className="om-asset-tabs" aria-label={t('Scenes')}>{barScenes.map(item => <Button variant="plain" className="om-nav-item" key={item.id}
        aria-current={isBarSceneActive(item) ? 'page' : undefined} onClick={() => {
        if (isBarSceneActive(item)) return;
        const next = { studio, scene: item, model: pinned && supportsScene(pinned, item) ? pinned.id : null };
        reportCreativeClick('creative_studio', 'studio_bar', 'scene_tab', destinationTarget(next));
        onNavigate(next);
      }}>{t(item.label)}</Button>)}{studio.id === 'design' && onSelectDesignScene && <DesignSceneTabs activeTab={null} onSelectDesignScene={onSelectDesignScene} />}</nav>}
      {isVideoStudio && <div ref={setVideoBarTabsHost} className="om-studio-bar-views" />}
      {showVideoBar && onBackToExplore && <BackToExploreButton onClick={onBackToExplore} />}
      {onOpenBrandKit && <div className="om-control-row om-studio-library-link"><WorkspaceResourceActions onBrandKit={onOpenBrandKit} /></div>}
    </header>
    </>}
    <div key={`${studio.id}:${scene.modality}`} className="om-creative-workspace-body om-route-surface">
    <AssetsPage key={isSoundStudio ? `sound/${visit}${destination.home ? ':home' : ''}` : `${studio.id}:${scene.modality}:${skill ?? ''}:${cinemaTemplate?.id ?? ''}:${visit}`} active={active} hasProject={hasProject} studio={{ destination, catalog, draftKey, initialTab: studioTab, communityHub, communityHubArrival, onSelectStudioTab, soundTab: activeSoundTab, selectSoundTab, useAsFirstFrame, reuseInScene, initialDraft, dockSceneSwitcher: imageDockTabs, onTrackingEntry: (entryId: string | undefined) => { trackingEntry.current = entryId; }, barTabsContainer: isVideoStudio ? videoBarTabsHost : undefined,
      remember: draft => drafts.current.set(draftKey, draft), chooseModel: (model, replace) => onNavigate({ ...destination, model }, activeSoundTab === 'music' || activeSoundTab === 'speech' ? null : activeSoundTab, replace), openCreate }} />
    </div>
  </div>;
}
