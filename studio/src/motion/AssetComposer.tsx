import { Button } from 'open-design-ui/button';
import * as tracking from './pageTracking';
import { Tooltip } from "../components/ui/Tooltip";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type Dispatch, type DragEvent, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { assetMediaUrl, type AssetReference, type AssetReferenceRole, type LibraryAsset } from '../../../shared/asset-library';
import { modelReferenceLimit, type GenerationJob } from '../../../shared/gateway';
import { modelCapabilities } from '../../../shared/model-capabilities';
import { useI18n } from '../i18n/I18n';
import { HAPPYWAN_PARAMETER_KEYS, HappyWanParamsOffer, happyWanBeyondLite, isHappyWanModel, useHappyWanCheckoutReturn } from './HappyWanOffer';
import { CreationModelPicker, GenerationModelPickers } from './GenerationModelPickers';
import { cn } from '../components/ui/cn';
import { Popover } from '../components/ui/Popover';
import { Skeleton } from '../components/ui/Skeleton';
import { RemixIcon } from '../icons/RemixIcons';
import { gatewayRequest, type Modality } from './gatewayClient';
import { assetRequest } from './assetClient';
import { IconButton } from 'open-design-ui/icon-button';
import { AssetTaskHistory } from './AssetTaskHistory';
import type { AssetChatSummary, AssetTaskMode } from './assetTasks';
import { AssetConversation } from './AssetConversation';
import { AssetGenerationCard, creationKinds } from './AssetCreationVisuals';
import { GenerationParameters, emptyParameters, ye08SignInFields, parameterDraftFromParams, parameterInputImageRatio, requestParameters, sanitizeParameterDraft, shotParameters, type ParameterDraft } from './GenerationParameters';
import { formatResolutionLabel, generationOptions } from '../../../shared/generation-options';
import { notifyProvidersChanged } from './useProviderDirectory';
import { useWorkspaceChrome } from './WorkspaceFrame';
import { useMediaCatalog } from './useMediaCatalog';
import type { StudioCreation } from './CreativeWorkspace';
import { studioExamples } from './sceneShowcase';
import { buildCapabilityParameters, buildCapabilityPrompt, defaultCapabilities, defaultCapabilityControlChoice, findCapability, resolveCapabilityOptions } from '../../../shared/capability-registry';
import { isFeatureScene, needsImage, sceneFeature, sceneVideoFeature } from './creativeStudios';
import { imageFeaturePrompt, imageFeatures, relightControls, type RelightChoices } from '../../../shared/image-features';
import { videoFeatureParameters, videoFeaturePrompt, videoFeatures } from '../../../shared/video-features';
import { FieldTextarea } from '../components/ui/FormField';
import { Select } from '../components/ui/Select';
import { SelectArrow } from '../components/ui/SelectArrow';
import { attachableReferenceLimit, creationModels } from './creationModels';
import { isOpenDesignProvider, modelFamilyLabel, providerDisplayName } from './imageMenuModels';
import { hasLiveSignInPerk, signInPerkFocus, signInPerkText } from './signInPerks';
import { isAccountMediaPlanBlocked, isUnifiedCloudGateway, needsUnifiedCloudMediaUpgrade } from '../../../shared/monetization-gate';
import { registeredProvider } from '../../../shared/provider-registry';
import { ProviderSetupNotice } from './ProviderSetupNotice';
import { setPendingAttribution, useCheckoutReturnRefresh } from './entitlementAttribution';
import { detectMonetizationGateFromError, handleMonetizationGateError, openResolutionGate } from './monetization/monetizationGateBus';
import { useLastAccountSummary } from './AccountSettings';
import { newCampaignEntryId, useBlackFridayActive } from './campaignAttribution';
import { TouchpointExposure, signInFromTouchpoint } from './imageTouchpoints';
import { yearEndFields } from './yearEndTracking';
import { routeGateUpgradeClick } from './upgradeRouting';
import { StudioFreeGateCard } from './monetization/StudioFreeGateCard';
import { send } from './reporting';
import * as generationTracking from './generationTracking';
import { getStudioRandomInspirations, pickNextRandomInspiration } from '../super-agent/studioPromptStarters';

export interface AssetGuideExample { title: string; prompt: string; poster: string; clip?: string; posterAspect?: number }
export interface AssetDraft { modality: Modality; prompt: string; capabilityOptions?: Record<string, string>; relight?: RelightChoices; videoChoices?: Record<string, string>; shotPreferences?: { aspect: string; duration?: number }; preferredModel?: string; model?: string; parameters?: Record<string, unknown>; target?: { asset: LibraryAsset; versionId: string }; guideExample?: AssetGuideExample; references: { reference: AssetReference; name: string }[] }
export function AssetComposer({ active, studio, composerLayout, dockHeader, dockCardRef, dockCollapsed = false, canCollapseDock = false, onDockCollapsedChange, draft, setDraft, agentReferences, setAgentReferences, jobs, showCurrentJob = true, mode, onMode, taskIds, history, selectingTask, onNew, onChatChanged, onChatStarted, onCancel, onView, onRetrySave, onResume, onRetryJob, onReference, onUploadReference, onUploadFiles, uploadingReferences = false, onCreated, onError, onInfo, onClose, onResolvedModel, trackingEntryId }: {
  active: boolean; studio?: StudioCreation; composerLayout?: 'sidebar' | 'dock'; dockHeader?: ReactNode; dockCardRef?: RefObject<HTMLDivElement | null>; dockCollapsed?: boolean; canCollapseDock?: boolean; onDockCollapsedChange?: (collapsed: boolean) => void; draft: AssetDraft; setDraft: Dispatch<SetStateAction<AssetDraft>>; jobs: GenerationJob[]; showCurrentJob?: boolean;
  agentReferences: AssetDraft['references']; setAgentReferences: (references: AssetDraft['references']) => void;
  mode: AssetTaskMode; onMode: (mode: AssetTaskMode) => void; taskIds: { direct?: string; agent?: string };
  history: Omit<ComponentProps<typeof AssetTaskHistory>, 'trigger'>; selectingTask: boolean; onNew: () => void;
  onChatChanged: (chat: AssetChatSummary) => void; onChatStarted: (id: string) => void;
  onCancel: (job: GenerationJob) => void; onView: (job: GenerationJob) => void; onRetrySave?: (job: GenerationJob) => Promise<void>; onRetryJob?: (job: GenerationJob) => Promise<void>; onReference: (targetRole?: AssetReferenceRole) => void; onUploadReference?: () => void;
  onUploadFiles?: (files: File[], source?: 'drop' | 'paste', target?: { mode: 'frames'; supportsEndFrame: boolean }) => void; uploadingReferences?: boolean;
  /** `submittedEntryId`: the page entry the generation was submitted under, read before the request. */
  onCreated: (job: GenerationJob, submittedEntryId?: string) => void; onResume?: (job: GenerationJob) => Promise<void>; onError: (message: string) => void; onInfo?: (message: string) => void; onClose: () => void;
  /** The model the picker currently shows, so the page can report it with its composer exposure and gallery clicks. */
  onResolvedModel?: (model: string | null) => void;
  /** The generation page's entry_id for this (scene, model) view; composer clicks and submit results carry it. */
  trackingEntryId?: string;
}) {
  const { t, locale } = useI18n(), { openModelSettings, openProviderSettings, openAccountSettings, openSubscriptionSettings } = useWorkspaceChrome();
  const trackingPage = studio ? 'creative_studio' as const : 'assets' as const;
  const account = useLastAccountSummary();
  const campaign = useBlackFridayActive();
  const studioId = studio?.destination.studio.id;
  const effectiveStudioId = studioId ?? 'assets';
  // Back from the plans page after a locked-model click, refresh the account so the upgraded models unlock.
  const markModelPickerCheckout = useCheckoutReturnRefresh(trackingPage, 'model_picker_upgrade', { studioId: effectiveStudioId, modality: draft.modality }, { enabled: active });
  const scene = studio?.destination.scene;
  const imageWorkspace = studio?.destination.studio.id === 'design' && scene?.modality === 'image';
  const videoWorkspace = studio?.destination.studio.id === 'cinema' && scene?.modality === 'video';
  const offerWorkspace = imageWorkspace || studio?.destination.studio.id === 'cinema';
  const videoLanding = Boolean(studio?.destination.landing && scene?.modality === 'video');
  const mediaWorkspace = imageWorkspace || videoLanding || videoWorkspace;
  const isDock = composerLayout === 'dock' || (composerLayout === undefined && imageWorkspace);
  const isVideoSidebar = !isDock && videoWorkspace;
  const formAppearance = mediaWorkspace ? 'boxed' : 'standard';
  const formPopupClass = mediaWorkspace ? 'om-media-form-popup' : undefined;
  const showSceneIntro = !mediaWorkspace;
  const feature = scene && sceneFeature(scene);
  const featureRule = feature ? imageFeatures[feature] : undefined;
  const videoFeature = scene && sceneVideoFeature(scene);
  const videoFeatureRule = videoFeature ? videoFeatures[videoFeature] : undefined;
  const activeCapabilityId = feature ?? videoFeature ?? scene?.id;
  const promptId = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const lastRandomPromptRef = useRef<string | null>(null);
  const mediaRandomInspirations = useMemo(
    () => getStudioRandomInspirations(
      draft.modality === 'video'
        ? 'video'
        : draft.modality === 'audio'
          ? (scene?.id === 'speech' ? 'speech' : scene?.id === 'sfx' ? 'sfx' : 'music')
          : 'image',
      locale,
    ),
    [draft.modality, scene?.id, locale],
  );
  const handlePickRandomMediaStarter = () => {
    const picked = pickNextRandomInspiration(mediaRandomInspirations, draft.prompt, lastRandomPromptRef.current);
    if (!picked) return;
    lastRandomPromptRef.current = picked;
    setDraft(current => ({ ...current, prompt: picked }));
    promptRef.current?.focus();
  };
  const libraryCatalog = useMediaCatalog(active && !studio);
  const { catalog: gateway, failed, retry } = studio?.catalog ?? libraryCatalog;
  const runtimeCapabilities = gateway?.capabilities ?? defaultCapabilities;
  const activeCapability = activeCapabilityId ? findCapability(activeCapabilityId, runtimeCapabilities) : undefined;
  const capabilityControls = activeCapability?.input.controls ?? [];
  const mergedCapabilityOptions: Record<string, string> = {
    ...(draft.relight as Record<string, string> | undefined),
    ...(draft.videoChoices ?? {}),
    ...(draft.capabilityOptions ?? {}),
  };
  // Image and video feature scenes scope to OpenDesign routes; eligibility itself is capability-driven.
  const featureMode = isFeatureScene(scene);
  const modelId = studio?.destination.model ?? draft.model;
  const [busy, setBusy] = useState(false), [agentSending, setAgentSending] = useState(false);
  const [parameterDrafts, setParameterDrafts] = useState<Record<string, ParameterDraft>>({});
  useEffect(() => {
    if (!draft.shotPreferences || draft.parameters) return;
    setParameterDrafts(current => (Object.keys(current).length ? {} : current));
  }, [draft.shotPreferences?.aspect, draft.shotPreferences?.duration, draft.parameters]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [syncing, setSyncing] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepth = useRef(0);
  const prevModelSwitchRef = useRef<{ sceneId?: string; refCount: number; modelId?: string; modelLabel?: string; modelLimit: number } | undefined>(undefined);
  const selectedTask = history.tasks.find(task => task.key === history.selectedKey);
  const switching = busy || agentSending || selectingTask;
  const resolvedModels = creationModels(
    gateway, draft.modality, modelId, studio?.destination, draft.references.length, draft.preferredModel,
  );
  const { available, selected, choices, compatible, preferred, accountPrompt } = resolvedModels;
  // Studio forms report composer clicks with the Studio, scene and the model currently shown in the picker.
  const generationContext: generationTracking.GenerationContext | undefined = studio
    ? { studio: studioId, scene: scene?.id, model: selected?.id ?? preferred?.id ?? modelId ?? null, entryId: trackingEntryId, modality: draft.modality }
    : undefined;
  const resolvedModelId = selected?.id ?? preferred?.id ?? modelId ?? null;
  // Tracked aspect/resolution defaults follow the option set in use: the edit options once a reference is attached.
  const trackedOptions = selected && draft.references.length > 0 ? generationOptions(selected, true) ?? selected.generationOptions : selected?.generationOptions;
  useEffect(() => { onResolvedModel?.(resolvedModelId); }, [onResolvedModel, resolvedModelId]);
  const unifiedCloudOnly = isUnifiedCloudGateway(gateway?.status.providers);
  const cloudFeatureUnavailable = featureMode && unifiedCloudOnly && !available.length;
  const cloudUpgradeNeeded = needsUnifiedCloudMediaUpgrade(gateway?.status.providers);
  const cloudModelsUnavailable = cloudFeatureUnavailable || cloudUpgradeNeeded;
  const preferredProvider = preferred && gateway?.status.providers.find(provider => provider.id === preferred.provider);
  const unconfiguredPreferred = Boolean(studio && gateway && preferred && !selected && preferredProvider && !preferredProvider.available && !cloudModelsUnavailable);
  const providerLabel = preferredProvider?.label ?? (preferred && registeredProvider(preferred.provider)?.label) ?? preferred?.provider ?? '';
  const accountProvider = gateway?.status.providers.find(provider => provider.id === 'account');
  const accountNotIncluded = isAccountMediaPlanBlocked({
    providers: gateway?.status.providers,
    activeModel: selected ?? preferred,
    hasAvailableModel: available.length > 0,
  });
  const accountPlan = selected?.provider === 'account' ? accountProvider?.plan?.trim().toLowerCase() : undefined;
  // Signed out, the account models follow the Free plan's resolution locks; the lock starts sign-in (touchpoint ye_08).
  const guestHighRes = preferred?.provider === 'account' && !selected && accountPrompt === 'sign-in';
  const highResLockedForPlan = Boolean(
    guestHighRes || selected?.provider === 'account'
      && (accountNotIncluded || (accountPlan && !['pro', 'max', 'ultra', 'team', 'enterprise'].includes(accountPlan))),
  );
  const isLockedHighRes = (value: string) => highResLockedForPlan && /^(2k|4k|2160p|1440p)$/i.test(value.trim());
  const capabilityMaxReferences = scene?.id === 'text-to-video' ? undefined : activeCapability?.input.maxReferences;
  const maximumReferences = selected
    ? Math.min(modelReferenceLimit(selected), featureRule?.maxReferences ?? Infinity, capabilityMaxReferences ?? Infinity)
    : 0;
  const attachableReferences = scene ? attachableReferenceLimit(resolvedModels, scene, runtimeCapabilities) : maximumReferences;
  const showReferenceSection = Boolean(scene && (needsImage(scene) || ((scene.modality === 'image' || scene.modality === 'video' || Boolean(videoFeature)) && maximumReferences > 0)));
  const gridReferences = Boolean(isDock || (mediaWorkspace && attachableReferences > 1));
  // hw_07's checkout follower lives here: its line sits in a popover that closes on the click.
  const happyWanParamsReturn = useHappyWanCheckoutReturn('hw_07', 'cinema');
  const [videoMediaMode, setVideoMediaMode] = useState<'reference' | 'frames'>(() => {
    if (draft.references.some(item => item.reference.role === 'first_frame' || item.reference.role === 'last_frame')) return 'frames';
    if (draft.references.some(item => item.reference.role === 'reference')) return 'reference';
    return scene?.id === 'image-to-video' ? 'frames' : 'reference';
  });
  const [mentionOpen, setMentionOpen] = useState(false);
  const [batchCount, setBatchCount] = useState(1);
  const prevSceneIdRef = useRef(scene?.id);
  useEffect(() => {
    dragDepth.current = 0;
    setDraggingFiles(false);
    setMentionOpen(false);
    setBatchCount(1);
    if (prevSceneIdRef.current !== scene?.id) {
      prevSceneIdRef.current = scene?.id;
      setVideoMediaMode(
        draft.references.some(item => item.reference.role === 'first_frame' || item.reference.role === 'last_frame')
          ? 'frames'
          : scene?.id === 'image-to-video'
            ? 'frames'
            : 'reference',
      );
    }
  }, [scene?.id]);
  useEffect(() => {
    if (draft.target) setBatchCount(1);
  }, [draft.target]);
  useEffect(() => {
    const currentSceneId = scene?.id;
    const currentRefCount = draft.references.length;
    const currentModelId = selected?.id;
    const currentModelLabel = selected ? modelFamilyLabel(selected) : undefined;
    const currentModelLimit = selected ? modelReferenceLimit(selected) : 0;
    const prev = prevModelSwitchRef.current;
    if (
      featureMode
      && prev
      && prev.sceneId === currentSceneId
      && prev.refCount <= 1
      && currentRefCount >= 2
      && prev.modelId
      && prev.modelLimit === 1
      && currentModelId
      && currentModelId !== prev.modelId
    ) {
      onInfo?.(t('{from} supports 1 reference image. Switched to {to}.', {
        from: prev.modelLabel ?? prev.modelId,
        to: currentModelLabel ?? currentModelId,
      }));
    }
    prevModelSwitchRef.current = {
      sceneId: currentSceneId,
      refCount: currentRefCount,
      modelId: currentModelId,
      modelLabel: currentModelLabel,
      modelLimit: currentModelLimit,
    };
  }, [draft.references.length, featureMode, onInfo, scene?.id, selected, t]);
  const parameterModel = selected ?? (cloudUpgradeNeeded ? undefined : preferred);
  const videoSupportsEndFrame = Boolean(
    isVideoSidebar && parameterModel?.modality === 'video' && modelCapabilities(parameterModel).video.lastFrame,
  );
  const videoFirstFrameItem = isVideoSidebar && videoMediaMode === 'frames'
    ? (draft.references.find(item => item.reference.role === 'first_frame') ?? draft.references.find(item => item.reference.role !== 'last_frame'))
    : undefined;
  const videoLastFrameItem = isVideoSidebar && videoMediaMode === 'frames'
    ? draft.references.find(item => item.reference.role === 'last_frame')
    : undefined;
  const framesUploadTarget = isVideoSidebar && videoMediaMode === 'frames'
    ? { mode: 'frames' as const, supportsEndFrame: videoSupportsEndFrame }
    : undefined;
  const hasFileTransfer = (transfer?: DataTransfer | null) => Boolean(transfer && Array.from(transfer.types).includes('Files'));
  const dropBlocked = uploadingReferences || (framesUploadTarget
    ? Boolean(videoFirstFrameItem) && (!videoSupportsEndFrame || Boolean(videoLastFrameItem))
    : draft.references.length >= attachableReferences);
  const handleReferenceDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current++;
    setDraggingFiles(true);
  };
  const handleReferenceDragOver = (event: DragEvent<HTMLElement>) => {
    if (!onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const handleReferenceDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDraggingFiles(false);
  };
  const handleReferenceDrop = (event: DragEvent<HTMLElement>) => {
    if (!onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDraggingFiles(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) {
      if (framesUploadTarget) onUploadFiles(files, 'drop', framesUploadTarget);
      else onUploadFiles(files, 'drop');
    }
  };
  const handleComposerDragOver = (event: DragEvent<HTMLElement>) => {
    if (!showReferenceSection || !onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const handleComposerDrop = (event: DragEvent<HTMLElement>) => {
    if (!showReferenceSection || !onUploadFiles || !hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDraggingFiles(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) {
      if (framesUploadTarget) onUploadFiles(files, 'drop', framesUploadTarget);
      else onUploadFiles(files, 'drop');
    }
  };
  const hasUploadFiles = Boolean(onUploadFiles);
  const onUploadFilesRef = useRef(onUploadFiles);
  const framesUploadTargetRef = useRef(framesUploadTarget);
  useLayoutEffect(() => {
    onUploadFilesRef.current = onUploadFiles;
    framesUploadTargetRef.current = framesUploadTarget;
  }, [onUploadFiles, framesUploadTarget]);
  useEffect(() => {
    if (!active || mode !== 'direct' || !showReferenceSection || !hasUploadFiles) return;
    const isImageClipboardFile = (file: File) => file.type.startsWith('image/')
      || (!file.type && /\.(png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff?)$/i.test(file.name));
    const handleDocumentPaste = (event: ClipboardEvent) => {
      const upload = onUploadFilesRef.current;
      if (!upload || document.querySelector('[role="dialog"]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inEditable = Boolean(target && (target.matches('textarea, input, [contenteditable="true"]') || target.isContentEditable));
      const plainText = typeof event.clipboardData?.getData === 'function' ? event.clipboardData.getData('text/plain') : '';
      if (inEditable && plainText.trim().length > 0) return;
      const items = Array.from(event.clipboardData?.items ?? []);
      const itemFiles = items
        .filter(item => item.kind === 'file')
        .map(item => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      const files = itemFiles.length ? itemFiles : Array.from(event.clipboardData?.files ?? []);
      const images = files.filter(isImageClipboardFile);
      if (!images.length) return;
      event.preventDefault();
      const frameTarget = framesUploadTargetRef.current;
      if (frameTarget) upload(images, 'paste', frameTarget);
      else upload(images, 'paste');
    };
    document.addEventListener('paste', handleDocumentPaste);
    return () => document.removeEventListener('paste', handleDocumentPaste);
  }, [active, hasUploadFiles, mode, showReferenceSection]);
  const featureWithoutModels = Boolean(studio && gateway && featureMode && !compatible.length);
  const cloudProvider = unifiedCloudOnly ? gateway?.status.providers[0] : undefined;
  const cloudEmptyCatalog = cloudFeatureUnavailable && cloudProvider?.available === false;
  const unknownReferences = selected?.provider === 'opendesign' && selected.modality === 'image' && selected.supportsImageReference === undefined;
  const cloudModelMissing = !!gateway && !!modelId?.startsWith('opendesign:') && !selected && !unconfiguredPreferred && !cloudModelsUnavailable;
  const openDesignMissing = featureWithoutModels && !unifiedCloudOnly;
  const setupProvider = unconfiguredPreferred ? preferred!.provider : openDesignMissing ? 'opendesign' : undefined;
  const syncModels = async () => {
    const provider = selected?.provider ?? (cloudModelMissing ? 'opendesign' : undefined);
    if ((!provider && !cloudFeatureUnavailable) || syncing) return; setSyncing(true);
    try {
      if (unifiedCloudOnly) await gatewayRequest('models/catalog?refresh=true', 'GET');
      else await gatewayRequest(`settings/providers/${provider}/sync`, 'POST', {});
      notifyProvidersChanged();
    }
    catch (error) { onError((error as Error).message); }
    finally { if (mounted.current) setSyncing(false); }
  };
  const capabilityBlocked = Boolean(activeCapability && (activeCapability.status !== 'live' || !activeCapability.channels.gui));
  const minimumReferences = Math.max(
    activeCapability?.input.minReferences ?? 0,
    featureRule?.minReferences ?? (scene && needsImage(scene) ? 1 : 0),
  );
  const missingFirstFrameForEnd = Boolean(isVideoSidebar && videoMediaMode === 'frames' && videoLastFrameItem && !videoFirstFrameItem);
  const invalidReferences = draft.references.length < minimumReferences
    || draft.references.length > maximumReferences
    || missingFirstFrameForEnd
    || Boolean(videoLastFrameItem && !videoSupportsEndFrame);
  const missingBlendReferences = feature === 'image-blend' && minimumReferences >= 2 && draft.references.length < minimumReferences;
  const shotPreferences = draft.shotPreferences ?? (studio?.destination.studio.id === 'shorts' ? { aspect: '9:16' } : undefined);
  const parameterModelKey = parameterModel
    ? (isOpenDesignProvider(parameterModel.provider) ? `opendesign:${parameterModel.modelId}` : parameterModel.id)
    : '';
  const parameterKey = parameterModel ? `${scene?.id ?? 'direct'}:${parameterModelKey}` : '';
  const studioDefaultValues = (model?: typeof parameterModel): Record<string, unknown> | undefined => {
    if (!model || model.defaults?.quality !== undefined || !isOpenDesignProvider(model.provider) || !/^gpt-image-2\.6-/.test(model.modelId)) return undefined;
    const qualityField = model.generationOptions?.fields.find(field => field.key === 'quality');
    return qualityField?.choices?.some(choice => choice.value === 'medium') ? { quality: 'medium' } : undefined;
  };
  const activeDefaultValues = studioDefaultValues(parameterModel);
  const restoredParameters = (model: NonNullable<typeof parameterModel>): ParameterDraft => {
    if (draft.model !== model.id || !draft.parameters) {
      const base = shotParameters(model, shotPreferences);
      if (!videoFeature) return base;
      const seeded = videoFeatureParameters(videoFeature, model);
      return Object.keys(seeded).length ? { ...base, values: { ...base.values, ...seeded } } : base;
    }
    return parameterDraftFromParams(draft.parameters, model, draft.references.length > 0);
  };
  const rawParameters = parameterModel ? parameterDrafts[parameterKey] ?? restoredParameters(parameterModel) : emptyParameters;
  const parameters = parameterModel ? sanitizeParameterDraft(rawParameters, parameterModel, draft.references.length > 0) : emptyParameters;
  const inputImageRatio = parameterModel && parameterInputImageRatio(parameterModel, parameters, draft.references.length > 0);
  const kind = creationKinds.find(k => k.id === draft.modality)!;
  const latest = jobs.find(job => job.id === taskIds.direct);
  const promptOptional = Boolean(featureRule?.promptOptional || (activeCapability && !activeCapability.input.promptRequired));
  const promptReady = Boolean(draft.prompt.trim() || promptOptional);
  const submitRef = useRef<(autoRetry?: boolean) => Promise<void>>(async () => {});
  const submit = async (autoRetry = false) => {
    if (!selected || accountNotIncluded || !promptReady || busy || uploadingReferences || invalidReferences || capabilityBlocked) return; setBusy(true);
    const studioContext = studio
      ? { studio: studio.destination.studio.id, scene: studio.destination.scene.id, model: selected.id, ...(activeCapability ? { capabilityId: activeCapability.id } : {}) }
      : undefined;
    // Whether the request reached the gateway: a throw before it is the Studio's own parameter check.
    let requestSent = false;
    let submitDetails: { parameters?: Record<string, unknown>; entryId?: string } = { parameters: generationTracking.withShapeDefaults(selected, parameters.values, trackedOptions), entryId: trackingEntryId };
    try {
      const parsed = requestParameters(parameters, selected, draft.references.length > 0, studioDefaultValues(selected));
      submitDetails = { parameters: generationTracking.withShapeDefaults(selected, { ...parameters.values, ...parsed }, trackedOptions), entryId: trackingEntryId };
      const outputRecord = parsed.output && typeof parsed.output === 'object' && !Array.isArray(parsed.output)
        ? parsed.output as { resolution?: unknown }
        : undefined;
      const effectiveResolution = typeof parsed.resolution === 'string'
        ? parsed.resolution
        : typeof outputRecord?.resolution === 'string'
          ? outputRecord.resolution
          : undefined;
      if (effectiveResolution && isLockedHighRes(effectiveResolution)) {
        const resField = ((draft.references.length > 0 ? generationOptions(selected, true) : undefined) ?? selected.generationOptions)?.fields.find(field => field.key === 'resolution');
        const resLabel = formatResolutionLabel(resField?.choices?.find(choice => choice.value === effectiveResolution)?.label ?? effectiveResolution);
        openResolutionGate({ resolutionLabel: resLabel, pageName: trackingPage, studioId: effectiveStudioId, modality: draft.modality });
        tracking.reportAssetGenerationSubmit(draft.modality, 'failure', draft.references.length, Boolean(draft.target), studioContext, { ...submitDetails, failureReason: 'plan_gate' });
        return;
      }
      const prompt = activeCapability
        ? buildCapabilityPrompt(activeCapability.id, draft.prompt, mergedCapabilityOptions, runtimeCapabilities)
        : feature ? imageFeaturePrompt(feature, draft.prompt, draft.relight)
        : videoFeature ? videoFeaturePrompt(videoFeature, draft.prompt, draft.videoChoices)
        : draft.prompt;
      const effectiveCapabilityOptions = activeCapability
        ? resolveCapabilityOptions(activeCapability, mergedCapabilityOptions)
        : mergedCapabilityOptions;
      const submittedParameters = activeCapability
        ? buildCapabilityParameters(activeCapability, effectiveCapabilityOptions, { ...parsed, ...featureRule?.parameters })
        : { ...parsed, ...featureRule?.parameters };
      const submittedCapabilityId = activeCapability?.id === 'text-to-video' && draft.references.length > 0
        ? 'image-to-video'
        : activeCapability?.id;
      const submittedReferences: AssetReference[] = isVideoSidebar
        ? (videoMediaMode === 'frames'
            ? [
                ...(videoFirstFrameItem
                  ? [{
                      assetId: videoFirstFrameItem.reference.assetId,
                      versionId: videoFirstFrameItem.reference.versionId,
                      ...(videoLastFrameItem || videoFirstFrameItem.reference.role === 'first_frame' ? { role: 'first_frame' as const } : {}),
                    }]
                  : []),
                ...(videoLastFrameItem && videoSupportsEndFrame
                  ? [{
                      assetId: videoLastFrameItem.reference.assetId,
                      versionId: videoLastFrameItem.reference.versionId,
                      role: 'last_frame' as const,
                    }]
                  : []),
              ]
            : draft.references.map(r => ({
                assetId: r.reference.assetId,
                versionId: r.reference.versionId,
                ...(maximumReferences > 1 && (draft.references.length > 1 || r.reference.role === 'reference') ? { role: 'reference' as const } : {}),
              })))
        : draft.references.map(r => r.reference);
      const nativeCountField = ((draft.references.length > 0 ? generationOptions(selected, true) : undefined) ?? selected.generationOptions)?.fields.find(field => field.presentation === 'count');
      const runCount = !nativeCountField && !draft.target && (isDock || isVideoSidebar)
        ? Math.max(1, Math.min(4, batchCount))
        : 1;
      const baseRequest = {
        action: 'generate' as const,
        modality: draft.modality,
        prompt,
        model: selected.id,
        mode: selected.mode,
        parameters: submittedParameters,
        ...(submittedCapabilityId ? { capabilityId: submittedCapabilityId } : {}),
        ...(Object.keys(effectiveCapabilityOptions).length ? { capabilityOptions: effectiveCapabilityOptions } : {}),
        ...(draft.target ? { assetId: draft.target.asset.id, parentVersionId: draft.target.versionId } : {}),
        references: submittedReferences,
      };
      requestSent = true;
      // The page entry this submit belongs to, fixed now so a model switch before the response cannot move it.
      const created = (job: GenerationJob) => (submitDetails.entryId ? onCreated(job, submitDetails.entryId) : onCreated(job));
      if (runCount <= 1) {
        const result = await assetRequest<{ job: GenerationJob }>({ ...baseRequest, requestId: crypto.randomUUID() });
        if (mounted.current) {
          // Keep the text-to-video ratio in the editor while the submitted video follows its first frame.
          setDraft(current => current === draft ? { ...current, model: selected.id, parameters: { ...parameters.values, ...parsed } } : current);
          created(result.job);
        }
        tracking.reportAssetGenerationSubmit(draft.modality, 'success', draft.references.length, Boolean(draft.target), studioContext, submitDetails);
      } else {
        const settled = await Promise.allSettled(
          Array.from({ length: runCount }, () => assetRequest<{ job: GenerationJob }>({ ...baseRequest, requestId: crypto.randomUUID() })),
        );
        const createdJobs = settled
          .filter((item): item is PromiseFulfilledResult<{ job: GenerationJob }> => item.status === 'fulfilled')
          .map(item => item.value.job);
        const rejectedReasons = settled
          .filter((item): item is PromiseRejectedResult => item.status === 'rejected')
          .map(item => item.reason);
        const primaryFailure = rejectedReasons.find(reason => Boolean(detectMonetizationGateFromError(reason))) ?? rejectedReasons[0];
        if (createdJobs.length > 0) {
          if (mounted.current) {
            setDraft(current => current === draft ? { ...current, model: selected.id, parameters: { ...parameters.values, ...parsed } } : current);
            for (const job of createdJobs) created(job);
            if (primaryFailure) {
              const gate = handleMonetizationGateError(
                primaryFailure,
                { pageName: trackingPage, studioId: effectiveStudioId, modality: draft.modality, provider: selected.provider },
                { openModal: mounted.current },
              );
              if (!gate) onError((primaryFailure as Error).message);
            }
          }
          tracking.reportAssetGenerationSubmit(draft.modality, 'success', draft.references.length, Boolean(draft.target), studioContext, submitDetails);
        } else if (primaryFailure) {
          throw primaryFailure;
        }
      }
    } catch (error) {
      if (autoRetry) {
        tracking.reportAssetGenerationSubmit(draft.modality, 'failure', draft.references.length, Boolean(draft.target), studioContext,
          { ...submitDetails, failureReason: requestSent
            ? generationTracking.submitFailureReason(error, detectMonetizationGateFromError(error, { provider: selected.provider })?.kind)
            : 'local_validation' });
        throw error;
      }
      const gate = handleMonetizationGateError(
        error,
        {
          pageName: trackingPage,
          studioId: effectiveStudioId,
          modality: draft.modality,
          provider: selected.provider,
          onRecovered: () => {
            if (!mounted.current) return;
            return submitRef.current(true);
          },
        },
        { openModal: mounted.current },
      );
      tracking.reportAssetGenerationSubmit(draft.modality, 'failure', draft.references.length, Boolean(draft.target), studioContext,
        { ...submitDetails, failureReason: requestSent || gate ? generationTracking.submitFailureReason(error, gate?.kind) : 'local_validation' });
      if (!gate && mounted.current) onError((error as Error).message);
    } finally { if (mounted.current) setBusy(false); }
  };
  submitRef.current = submit;
  const referenceControls = (items: AssetDraft['references'], update: (references: AssetDraft['references']) => void, maximum = Infinity) => <div className="om-asset-references"><Button variant="plain" className="om-nav-item om-creation-reference" onClick={() => onReference()} disabled={items.length >= maximum}><RemixIcon name="add-line" size={16} />{t('Reference asset')}</Button>{items.map(item => <Button variant="plain" key={`${item.reference.assetId}/${item.reference.versionId}/${item.reference.role ?? ''}`} className="om-badge om-nav-item" onClick={() => update(items.filter(r => r !== item))} aria-label={t('Remove reference: {name}', { name: item.name })}><RemixIcon name="image-line" size={14} /><span>{item.name}</span><RemixIcon name="close-line" size={14} /></Button>)}</div>;
  const references = referenceControls(draft.references, references => setDraft({ ...draft, references }), maximumReferences);

  const providerSettingsButton = <IconButton variant="plain" className="om-nav-item" aria-label={t('Model providers')} onClick={openModelSettings} icon={<RemixIcon name="settings-3-line" size={15} />} />;
  const providerHeading = <div className="om-creation-row"><span className="om-eyebrow">{t('Provider')}</span>{providerSettingsButton}</div>;
  const modelHeading = <div className="om-creation-row"><span className="om-eyebrow">{t('Generation model')}</span>{providerSettingsButton}</div>;
  const studioModelHeading = <span className="om-eyebrow">{t('Generation model')}</span>;
  const speechPrompt = scene?.id === 'speech' || selected?.mode === 'text-to-speech';
  const insertReferenceMention = (name: string) => {
    const token = `@${name} `;
    setDraft(current => {
      const textarea = promptRef.current;
      const cursor = textarea ? (textarea.selectionStart ?? current.prompt.length) : current.prompt.length;
      const before = current.prompt.slice(0, cursor);
      const after = current.prompt.slice(textarea ? (textarea.selectionEnd ?? cursor) : cursor);
      const trimmedBefore = before.endsWith('@') ? before.slice(0, -1) : before;
      const separator = trimmedBefore.length > 0 && !/\s$/.test(trimmedBefore) ? ' ' : '';
      return { ...current, prompt: `${trimmedBefore}${separator}${token}${after}` };
    });
    setMentionOpen(false);
    promptRef.current?.focus();
  };
  const defaultVideoHint = isVideoSidebar && !promptOptional && (scene?.id === 'text-to-video' || scene?.id === 'image-to-video')
    ? 'Describe subject motion, camera movement, and mood. Type @ to reference media…'
    : undefined;
  const dockComposerRef = useRef<HTMLElement>(null);
  const dockRectRef = useRef<{ width: number; height: number } | null>(null);
  const prevDockCollapsedRef = useRef(dockCollapsed);
  const dockAnimsRef = useRef<Animation[]>([]);
  const captureDockSurfaceRect = () => {
    const surface = dockComposerRef.current?.querySelector<HTMLElement>('.om-image-dock-pill, .om-image-dock-card');
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    if (rect.width >= 8 && rect.height >= 8) {
      dockRectRef.current = { width: rect.width, height: rect.height };
    }
  };
  useLayoutEffect(() => {
    if (!isDock) {
      prevDockCollapsedRef.current = dockCollapsed;
      dockRectRef.current = null;
      return;
    }
    const composer = dockComposerRef.current;
    const surface = composer?.querySelector<HTMLElement>(dockCollapsed ? '.om-image-dock-pill' : '.om-image-dock-card') ?? null;
    if (!composer || !surface) {
      prevDockCollapsedRef.current = dockCollapsed;
      return;
    }
    const prevCollapsed = prevDockCollapsedRef.current;
    prevDockCollapsedRef.current = dockCollapsed;
    for (const anim of dockAnimsRef.current) anim.cancel();
    dockAnimsRef.current = [];
    const prevRect = dockRectRef.current;
    const nextRect = surface.getBoundingClientRect();
    const reduceMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shouldAnimate = prevCollapsed !== dockCollapsed
      && !reduceMotion
      && typeof surface.animate === 'function'
      && Boolean(prevRect && prevRect.width >= 8 && prevRect.height >= 8 && nextRect.width >= 8 && nextRect.height >= 8);
    if (shouldAnimate && prevRect) {
      const anims: Animation[] = [];
      const prevOverflow = surface.style.overflow;
      surface.style.overflow = 'hidden';
      const maxMorphWidth = Math.max(prevRect.width, nextRect.width);
      const computed = getComputedStyle(surface);
      const cardRadius = dockCollapsed ? '18px' : (computed.borderRadius || '18px');
      const targetPadTop = computed.paddingTop || '12px';
      const targetPadBottom = computed.paddingBottom || '12px';
      const surfaceAnim = dockCollapsed
        ? surface.animate([
            {
              width: `${prevRect.width}px`,
              maxWidth: `${maxMorphWidth}px`,
              height: `${prevRect.height}px`,
              borderRadius: cardRadius,
              opacity: 0.96,
            },
            {
              width: `${nextRect.width}px`,
              maxWidth: `${maxMorphWidth}px`,
              height: `${nextRect.height}px`,
              borderRadius: '999px',
              opacity: 1,
            },
          ], { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
        : surface.animate([
            {
              width: `${prevRect.width}px`,
              height: `${prevRect.height}px`,
              borderRadius: '999px',
              paddingTop: '0px',
              paddingBottom: '0px',
              transform: 'translateY(2px)',
            },
            {
              width: `${nextRect.width}px`,
              height: `${nextRect.height}px`,
              borderRadius: cardRadius,
              paddingTop: targetPadTop,
              paddingBottom: targetPadBottom,
              transform: 'translateY(0)',
            },
          ], { duration: 380, easing: 'cubic-bezier(0.18, 0.95, 0.3, 1)' });
      const restoreOverflow = () => { surface.style.overflow = prevOverflow; };
      surfaceAnim.onfinish = restoreOverflow;
      surfaceAnim.oncancel = restoreOverflow;
      anims.push(surfaceAnim);

      const inner = composer.querySelector<HTMLElement>(dockCollapsed ? '.om-dock-pill-inner' : '.om-dock-body');
      if (inner && typeof inner.animate === 'function') {
        anims.push(inner.animate(
          dockCollapsed
            ? [
                { opacity: 0, transform: 'translateY(4px) scale(0.92)' },
                { opacity: 1, transform: 'translateY(0) scale(1)' },
              ]
            : [
                { opacity: 0, transform: 'translateY(10px) scale(0.98)' },
                { opacity: 1, transform: 'translateY(0) scale(1)' },
              ],
          {
            duration: dockCollapsed ? 240 : 280,
            delay: dockCollapsed ? 75 : 70,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards',
          },
        ));
      }

      if (!dockCollapsed) {
        const tray = composer.querySelector<HTMLElement>('.om-dock-above-tray');
        if (tray && typeof tray.animate === 'function') {
          anims.push(tray.animate([
            { opacity: 0, transform: 'translateY(18px) scale(0.94)' },
            { opacity: 1, transform: 'translateY(0) scale(1)' },
          ], {
            duration: 320,
            delay: 75,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards',
          }));
        }
      }
      dockAnimsRef.current = anims;
    }
    if (nextRect.width >= 8 && nextRect.height >= 8) {
      dockRectRef.current = { width: nextRect.width, height: nextRect.height };
    }
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        for (const anim of dockAnimsRef.current) anim.cancel();
        dockAnimsRef.current = [];
      };
    }
    const ro = new ResizeObserver(() => {
      const r = surface.getBoundingClientRect();
      if (r.width >= 8 && r.height >= 8) {
        dockRectRef.current = { width: r.width, height: r.height };
      }
    });
    ro.observe(surface);
    return () => {
      ro.disconnect();
      for (const anim of dockAnimsRef.current) anim.cancel();
      dockAnimsRef.current = [];
    };
  }, [isDock, dockCollapsed]);
  // Auto-grow the floating Image dock prompt upward as the user types multi-line descriptions.
  useLayoutEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    if (!isDock) {
      el.style.height = '';
      el.style.overflowY = '';
      return;
    }
    el.style.height = 'auto';
    const next = Math.min(Math.max(el.scrollHeight, 44), 124);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 124 ? 'auto' : 'hidden';
  }, [draft.prompt, isDock, dockCollapsed]);
  const promptInput: ComponentProps<'textarea'> = {
    id: promptId,
    maxLength: 20000,
    'aria-label': mediaWorkspace ? undefined : t('Asset prompt'),
    placeholder: t(promptOptional ? 'Optional: add anything the model should know.' : defaultVideoHint ?? scene?.hint ?? (speechPrompt ? 'Write the words you want spoken.' : kind.hint)),
    value: draft.prompt,
    onChange: event => {
      const nextValue = event.target.value;
      setDraft({ ...draft, prompt: nextValue });
      const cursor = event.target.selectionStart ?? nextValue.length;
      const shouldMention = (isVideoSidebar || isDock) && draft.references.length > 0 && /(?:^|[^A-Za-z0-9._%+-])@$/.test(nextValue.slice(0, cursor));
      if (shouldMention) {
        setMentionOpen(true);
      } else if (isDock && mentionOpen) {
        setMentionOpen(false);
      }
    },
    onKeyDown: event => {
      if (isDock && mentionOpen && event.key === 'Escape') {
        event.preventDefault();
        setMentionOpen(false);
      }
    },
  };
  const mentionTrigger = isVideoSidebar && draft.references.length > 0 && (
    <Popover
      side="right"
      align="start"
      open={mentionOpen}
      onOpenChange={setMentionOpen}
      aria-label={t('Reference asset')}
      className={cn('om-vertical-popover', formPopupClass)}
      trigger={<Button variant="plain" className="om-mention-trigger" aria-label={t('Mention asset')}>
        <span aria-hidden="true">@</span><span>{t('Mention asset')}</span>
      </Button>}
    >
      <div className="om-vertical-popover-head">
        <strong>{t('Reference asset')}</strong>
      </div>
      <div className="om-vertical-menu" role="group" aria-label={t('Reference asset')}>
        {draft.references.map(item => (
          <Button
            variant="plain"
            key={`${item.reference.assetId}/${item.reference.versionId}`}
            className="om-vertical-option"
            onClick={() => insertReferenceMention(item.name)}
          >
            <img className="om-mention-thumb" src={assetMediaUrl(item.reference.assetId, item.reference.versionId)} alt="" />
            <span className="om-vertical-option-label">@{item.name}</span>
          </Button>
        ))}
      </div>
    </Popover>
  );
  const promptField = mediaWorkspace ? <div className={isVideoSidebar ? 'om-label om-video-prompt-card' : 'om-label'}>
    <div className={isVideoSidebar ? 'om-video-prompt-header' : 'om-creation-row'}>
      <label className="om-eyebrow" htmlFor={promptId}>{t(isVideoSidebar ? 'Prompt' : 'Detailed description')}</label>
      {isVideoSidebar ? mentionTrigger : (
        <Button type="button" variant="plain" className="om-nav-item" onClick={handlePickRandomMediaStarter}><RemixIcon name="sparkling-line" size={14} /><span>{t('Random inspiration')}</span></Button>
      )}
    </div>
    <div className="om-field" data-form-field="intrinsic">
      <FieldTextarea ref={promptRef} {...promptInput} appearance="embedded" className="om-media-prompt" />
    </div>
  </div> : <div className="om-creation-prompt">
    <div className="om-creation-row">
      <label className="om-eyebrow" htmlFor={promptId}><RemixIcon name="pen-nib-line" size={14} />{t(speechPrompt ? 'Speech text' : 'Your idea')}</label>
      <Button type="button" variant="plain" className="om-nav-item" onClick={handlePickRandomMediaStarter}><RemixIcon name="sparkling-line" size={14} /><span>{t('Random inspiration')}</span></Button>
    </div>
    <textarea ref={promptRef} {...promptInput} />
    {!scene && (maximumReferences > 0 || draft.references.length > 0) && references}
    {!mediaWorkspace && <div className="om-creation-prompt-footer">
      <span className="om-eyebrow">{t(draft.references.length ? 'References stay linked to their versions' : 'Start with a few words. Make it your own.')}</span>
      <span className="om-eyebrow">{draft.prompt.length.toLocaleString()} / 20k</span>
    </div>}
  </div>;

  const signInGateVisible = Boolean(openDesignMissing || (unconfiguredPreferred && preferred?.provider === 'account'));
  const prevSignInGate = useRef(false);
  useEffect(() => {
    if (signInGateVisible && !prevSignInGate.current) {
      tracking.reportEntitlementGateView(trackingPage, 'studio_generate', { studio_id: effectiveStudioId, modality: draft.modality });
    }
    prevSignInGate.current = signInGateVisible;
  }, [signInGateVisible, trackingPage, effectiveStudioId, draft.modality]);

  const configureProvider = (providerId: string) => {
    if (providerId === 'account') {
      const entryId = tracking.newTrackingId();
      setPendingAttribution('sign_in', 'studio_generate', entryId, { studioId: effectiveStudioId, modality: draft.modality });
      send('ui_click', { page_name: trackingPage, area: 'asset_create', element: 'sign_in', hook_id: 'studio_generate', entry_id: entryId, studio_id: effectiveStudioId, modality: draft.modality });
      (openAccountSettings ?? openModelSettings)();
      return;
    }
    (openProviderSettings ? () => openProviderSettings(providerId) : openModelSettings)();
  };
  const providerSetupMessage = t('Configure a provider or sign in to use media models.');
  const openDesignSetupMessage = t('This feature uses OpenDesign models. Add an OpenDesign Cloud API key or sign in to continue.');
  const manageProviders = <Button variant="ghost" className="om-button h-auto" onClick={openModelSettings}>{t('Model providers')}</Button>;
  const configureOpenDesign = <>
    <Button variant="ghost" className="om-button h-auto" onClick={() => configureProvider('opendesign')}>{t('Configure {provider}', { provider: providerDisplayName('opendesign', gateway?.status.providers) })}</Button>
    <Button variant="ghost" className="om-button h-auto" onClick={() => configureProvider('account')}>{t('Sign in with OpenDesign')}</Button>
  </>;
  const manageProvidersNotice = imageWorkspace
    ? <ProviderSetupNotice message={providerSetupMessage}>{manageProviders}</ProviderSetupNotice>
    : <div className="om-creation-setup"><RemixIcon name="plug-line" size={20} /><p className="om-muted">{providerSetupMessage}</p>{manageProviders}</div>;
  const openDesignSetup = imageWorkspace
    ? <ProviderSetupNotice message={openDesignSetupMessage}>{configureOpenDesign}</ProviderSetupNotice>
    : <div className="om-creation-setup" role="status"><RemixIcon name="plug-line" size={20} /><p className="om-muted">{openDesignSetupMessage}</p><div className="om-control-row">{configureOpenDesign}</div></div>;
  const rememberAccountModel = () => {
    if (preferred && modelId !== preferred.id) setDraft(current => ({ ...current, model: preferred.id }));
  };
  const showInlineSubscriptionNotice = !mediaWorkspace;
  const subscriptionNotice = showInlineSubscriptionNotice ? <StudioFreeGateCard
    pageName={trackingPage}
    studioId={effectiveStudioId}
    modality={draft.modality}
    onUpgrade={rememberAccountModel}
    onManageSubscription={() => (openSubscriptionSettings ?? openAccountSettings ?? openModelSettings)()}
  /> : null;
  const cloudFeatureNotice = <ProviderSetupNotice message={t(cloudEmptyCatalog
    ? 'No media models available yet. Check your OpenDesign plan or sync models in Settings.'
    : 'No compatible OpenDesign models are currently available for this feature. Check Model gateway or sync models.')}>
    <Button variant="ghost" onClick={openModelSettings}>{t('Model gateway')}</Button>
    <Button variant="ghost" disabled={syncing} onClick={() => void syncModels()}>{t(syncing ? 'Working…' : 'Sync models')}</Button>
  </ProviderSetupNotice>;
  const chooseModel = (model: string) => {
    const current = selected?.id ?? preferred?.id ?? modelId;
    if (generationContext && model !== current) generationTracking.reportModelSelect(generationContext, current, model);
    setDraft(current => ({ ...current, model, parameters: undefined }));
    if (studio) studio.chooseModel(model);
  };
  const multiRatioCandidate = useMemo(() => {
    if (!isDock) return undefined;
    const pool = available.length > 0 ? available : compatible;
    return pool.find(candidate => {
      if (candidate.id === parameterModel?.id) return false;
      const opts = (draft.references.length > 0 ? generationOptions(candidate, true) : undefined) ?? candidate.generationOptions ?? generationOptions(candidate, false);
      return Boolean(opts?.fields.some(field => field.presentation === 'ratio' || field.key === 'aspect_ratio' || field.key === 'ratio'));
    });
  }, [isDock, available, compatible, parameterModel?.id, draft.references.length]);
  const switchToMultiRatioModel = multiRatioCandidate
    ? () => {
        chooseModel(multiRatioCandidate.id);
        onInfo?.(t('Switched to {to}.', { to: modelFamilyLabel(multiRatioCandidate) }));
      }
    : undefined;
  // hw_07 reads whether the account still needs to sign in or upgrade for this model.
  const accountGuide = preferred?.provider === 'account' && !selected ? accountPrompt : undefined;
  // Generation page touchpoint ig_03: visitors on the image and video pages get a Generate button that starts sign-in.
  const touchpointModality = scene?.modality === 'video' ? 'video' as const : 'image' as const;
  const touchpointPlace = { area: 'asset_create' as const, modality: touchpointModality, studioId: effectiveStudioId };
  const guestGenerate = Boolean(studio && (scene?.modality === 'image' || scene?.modality === 'video')) && accountGuide === 'sign-in';
  // ig_03 follows the chosen model: Nano names its images, HappyWan its videos, any other model says "free" and names both on hover.
  const guestPerkFocus = signInPerkFocus(preferred ? modelFamilyLabel(preferred) : undefined, preferred?.modelId);
  const guestPerkLive = guestGenerate && hasLiveSignInPerk(guestPerkFocus);
  const guestPerk = guestPerkLive ? signInPerkText(guestPerkFocus, t) : undefined;
  const guestGenerateLabel = !guestPerkLive ? t('Sign in to generate') : guestPerkFocus === 'both' ? t('Sign in to generate for free') : guestPerk!;
  const [guestGenerateEntryId, setGuestGenerateEntryId] = useState(newCampaignEntryId);
  const guestFields = yearEndFields('ig_03', { account, campaign });
  const setup = <>
      {unconfiguredPreferred && (mediaWorkspace
        ? <ProviderSetupNotice message={t('{provider} needs setup before generating.', { provider: providerLabel })}>
          <Button variant="ghost" className="om-button h-auto" onClick={() => configureProvider(preferred!.provider)}>
            {preferred!.provider === 'account' ? t('Sign in with OpenDesign') : t('Configure {provider}', { provider: providerLabel })}
          </Button>
        </ProviderSetupNotice>
        : <p className="om-muted" role="status">{t('{provider} needs setup before generating.', { provider: providerLabel })}</p>)}
      {studio && gateway && !available.length && compatible.length > 0 && !unconfiguredPreferred && !accountNotIncluded && !cloudModelsUnavailable && (imageWorkspace
        ? manageProvidersNotice
        : <Button variant="ghost" className="om-button h-auto" onClick={openModelSettings}>{t('Configure a provider or sign in to use media models.')}</Button>)}
      {showInlineSubscriptionNotice && accountNotIncluded && subscriptionNotice}
      {gateway && modelId && !selected && !unconfiguredPreferred && !featureWithoutModels && !accountNotIncluded && !cloudModelsUnavailable && <p className="om-muted" role="status">{scene && <strong>{gateway.models.find(model => model.id === modelId)?.label ?? modelId} · </strong>}{t('This task’s model is unavailable. Choose a model to continue.')}</p>}
  </>;
  const pickerLayout = isVideoSidebar ? 'video-hero' : isDock ? 'dock' : 'default';
  const hasModelPicker = Boolean(gateway && !failed && !cloudModelsUnavailable && (studio ? compatible.length > 0 : choices.length > 0));
  const modelPickerNotice = !hasModelPicker && !failed && gateway
    ? (cloudUpgradeNeeded ? subscriptionNotice
      : cloudFeatureUnavailable ? cloudFeatureNotice
        : openDesignMissing ? openDesignSetup
          : accountNotIncluded ? null : manageProvidersNotice)
    : undefined;
  const modelPickerControl = hasModelPicker ? (studio
    ? <CreationModelPicker models={compatible} providers={gateway!.status.providers} selected={preferred} appearance={formAppearance} layout={pickerLayout} active={active}
      hideProvider={unifiedCloudOnly} suppressCampaign={mediaWorkspace}
      accountPrompt={accountPrompt} providerHeading={providerHeading} modelHeading={studioModelHeading} disabled={busy} onChoose={chooseModel}
      onLockedModelClick={() => {
        const entryId = newCampaignEntryId();
        markModelPickerCheckout(entryId);
        // Straight to the console plans page, like the year-end upgrade links: no intermediate gate dialog.
        routeGateUpgradeClick('opengame_model_picker', entryId, {
          locale,
          context: { studioId: effectiveStudioId, modality: draft.modality },
          recommendedPlan: 'plus',
          report: destination => tracking.reportEntitlementGateClick(trackingPage, 'open_pricing', 'model_picker_upgrade', {
            studio_id: effectiveStudioId,
            modality: draft.modality,
            entry_id: entryId,
            destination,
          }),
        });
      }}
      popupClassName={formPopupClass} onManageProviders={openModelSettings} onConfigureProvider={configureProvider}
      onOpenModels={generationContext ? () => generationTracking.reportModelPickerOpen(generationContext) : undefined} />
    : <GenerationModelPickers models={choices} preferred={preferred} modelHeading={modelHeading} layout={isDock ? 'dock' : 'default'} disabled={busy} onChoose={chooseModel} />)
    : failed
      ? <Button variant="ghost" className="om-button h-auto" onClick={retry}><RemixIcon name="refresh-line" size={16} />{t('Retry loading models')}</Button>
      : !gateway ? <Skeleton className="om-asset-model-skeleton" /> : null;
  const modelPicker = hasModelPicker ? modelPickerControl : <>
    {!isDock && modelHeading}
    {modelPickerControl}
    {modelPickerNotice}
  </>;
  const modelNotice = unknownReferences || cloudModelMissing ? <p className="om-muted" role="status">{unknownReferences && t('Image editing capability is unknown. Sync models to check reference support.')} <Button variant="ghost" className="om-button h-auto" disabled={syncing} onClick={() => void syncModels()}>{t(syncing ? 'Working…' : 'Sync models')}</Button></p> : selected && draft.references.length > 0 && <p className="om-muted">{t(maximumReferences ? draft.modality === 'video' ? (maximumReferences > 1 ? 'Supports first & end frames or up to {count} reference images.' : 'This video model uses one image as its first frame.') : 'This model edits up to {count} image references.' : 'This model cannot use asset references. Choose an image model that supports editing, or remove the references.', { count: maximumReferences })}</p>;
  const happyWanParams = Boolean(accountGuide && draft.modality === 'video' && parameterModel && isHappyWanModel(parameterModel.id, parameterModel.label));
  const parametersLayout = isVideoSidebar ? 'video-strip' : isDock ? 'image-dock' : 'default';
  const showStudioBatch = !draft.target && (isDock || isVideoSidebar);
  const generationSettings = parameterModel && <GenerationParameters key={parameterKey} model={parameterModel} draft={parameters}
    defaultValues={activeDefaultValues} appearance={formAppearance} layout={parametersLayout} popupClassName={formPopupClass}
    hasInputImage={draft.references.length > 0} hidden={Object.keys(featureRule?.parameters ?? {})}
    batchCount={showStudioBatch ? batchCount : undefined}
    onBatchCountChange={showStudioBatch ? setBatchCount : undefined}
    isLockedResolution={isLockedHighRes}
    suppressCampaign={mediaWorkspace}
    onSwitchRatioModel={switchToMultiRatioModel}
    // hw_07: guests and plans without video see what Plus adds on HappyWan's options; nothing is blocked here.
    optionMark={happyWanParams ? (key, value) => happyWanBeyondLite(key, value) ? 'Plus' : undefined : undefined}
    fieldFooter={happyWanParams ? key => HAPPYWAN_PARAMETER_KEYS.includes(key) ? <HappyWanParamsOffer studioId="cinema" checkoutReturn={happyWanParamsReturn} /> : null : undefined}
    lockedResolutionSignIn={guestHighRes}
    onLockedResolutionClick={(value, labelText, entryId, event) => {
      if (generationContext) generationTracking.reportResolutionSelect(generationContext, value, true);
      // The parameters' exposure suppresses the campaign in media workspaces; the click uses the same campaign state.
      if (guestHighRes) {
        signInFromTouchpoint(event ?? { detail: 1 }, { area: 'generation_params', modality: touchpointModality, studioId: effectiveStudioId },
          ye08SignInFields(campaign && !mediaWorkspace), entryId ?? newCampaignEntryId(), () => (openAccountSettings ?? openModelSettings)());
        return;
      }
      openResolutionGate({ resolutionLabel: labelText, pageName: trackingPage, studioId: effectiveStudioId, modality: draft.modality, ...(entryId ? { entryId } : {}) });
    }}
    onChange={value => {
      if (generationContext) {
        // Report the ratio and resolution controls only when their value actually changes.
        const ratioKey = ['aspect_ratio', 'ratio'].find(key => key in value.values || key in parameters.values);
        const resolutionKey = ['resolution', 'size'].find(key => key in value.values || key in parameters.values);
        if (ratioKey && value.values[ratioKey] !== parameters.values[ratioKey]) generationTracking.reportAspectSelect(generationContext, value.values[ratioKey]);
        if (resolutionKey && value.values[resolutionKey] !== parameters.values[resolutionKey]) generationTracking.reportResolutionSelect(generationContext, value.values[resolutionKey], false);
        if ('duration' in value.values && value.values.duration !== parameters.values.duration) generationTracking.reportDurationSelect(generationContext, value.values.duration);
      }
      setParameterDrafts(current => ({ ...current, [parameterKey]: value }));
      try {
        const nextParameters = { ...value.values, ...requestParameters(value, parameterModel, draft.references.length > 0, activeDefaultValues) };
        setDraft(current => {
          if (selected) return { ...current, model: selected.id, parameters: nextParameters };
          // In preview mode, keep current.model unpinned and avoid overwriting parameters belonging to a different pinned model.
          if (current.model && current.model !== parameterModel.id) return current;
          return { ...current, parameters: nextParameters };
        });
      }
      catch { /* Keep invalid JSON or conflicting parameters in the local editor until corrected. */ }
    }} />;
  const emeraldPrimary = isVideoSidebar || isDock;
  // Every Generate click, before any sign-in, plan, resolution or validation gate (#880).
  const reportGenerate = (event: { detail: number }) => {
    if (generationContext) generationTracking.reportGenerateClick(generationContext, { capability: activeCapability?.id ?? activeCapabilityId, parameters: generationTracking.withShapeDefaults(selected, parameters.values, trackedOptions),
      referenceCount: draft.references.length, prompt: draft.prompt, batchCount: showStudioBatch ? batchCount : undefined, modality: draft.modality, method: generationTracking.interactionMethod(event) });
  };
  const generate = guestGenerate ? <Button variant="plain" className={emeraldPrimary ? 'om-button om-creation-submit-button om-emerald-cta' : 'om-button om-creation-submit-button'} data-primary
    data-testid="guest-generate" data-perk={guestPerkLive ? guestPerkFocus : undefined} title={guestPerk} disabled={busy}
    onClick={event => {
      const entryId = guestGenerateEntryId;
      // Counted with every other Generate click (#880), so guest sign-in clicks compare with submitted generations.
      reportGenerate(event);
      rememberAccountModel();
      signInFromTouchpoint(event, touchpointPlace, guestFields, entryId, () => (openAccountSettings ?? openModelSettings)());
      window.setTimeout(() => setGuestGenerateEntryId(newCampaignEntryId()), 0);
    }}>
    <TouchpointExposure fields={guestFields} place={touchpointPlace} element="sign_in" hookId="studio_generate" entryId={guestGenerateEntryId} variant={guestPerkLive ? guestPerkFocus : 'standard'} />
    <RemixIcon name="login-box-line" size={emeraldPrimary ? 16 : 19} />{guestGenerateLabel}
  </Button> : !mediaWorkspace && setupProvider ? <Button variant="plain" className="om-button om-creation-submit-button" data-primary onClick={() => configureProvider(setupProvider)}>
    <RemixIcon name="plug-line" size={19} />{t('Set up to generate')}<RemixIcon name="arrow-right-line" size={18} />
  </Button> : <Button variant="plain" className={emeraldPrimary ? 'om-button om-creation-submit-button om-emerald-cta' : 'om-button om-creation-submit-button'} data-primary
    disabled={busy || uploadingReferences || !selected || accountNotIncluded || !promptReady || invalidReferences || capabilityBlocked} onClick={event => {
      reportGenerate(event);
      void submit();
    }}>
    <RemixIcon name="sparkling-fill" size={emeraldPrimary ? 16 : 19} />{t(busy ? 'Submitting your idea…' : featureRule?.actionLabel ?? kind.action)}
    {!emeraldPrimary && <RemixIcon name="arrow-right-line" size={18} />}
  </Button>;

  const renderReferenceThumbnails = () => draft.references.length > 0 && (
    <div className="om-scene-source-files" data-layout={gridReferences ? 'grid' : undefined}>
      {draft.references.map((item, index) => {
        const { assetId, versionId } = item.reference;
        const key = assetId + '/' + versionId;
        const preview = <><img src={assetMediaUrl(assetId, versionId)} alt="" /><span>{item.name}</span></>;
        const removeLabel = t('Remove reference: {name}', { name: item.name });
        const removeIcon = <RemixIcon name="close-line" size={gridReferences ? 13 : 16} />;
        const remove = () => setDraft(current => ({
          ...current, references: current.references.filter(reference => reference !== item),
        }));
        return mediaWorkspace ? (gridReferences ? <div key={key} className="om-scene-source-file" data-layout="grid" title={item.name}>
          <img src={assetMediaUrl(assetId, versionId)} alt="" />
          {feature === 'image-blend' ? (
            <span className={isDock ? 'sr-only' : 'om-scene-source-index'}>{t('Image {index}', { index: index + 1 })}</span>
          ) : null}
          <span className="om-sr-only">{item.name}</span>
          <IconButton variant="plain" className="om-scene-source-remove" aria-label={removeLabel} icon={removeIcon} onClick={remove} />
        </div> : <div key={key} className="om-scene-source-file">
          {preview}
          <IconButton variant="plain" aria-label={removeLabel} icon={removeIcon} onClick={remove} />
        </div>) : <Button variant="plain" key={key} className="om-nav-item" aria-label={removeLabel} onClick={remove}>
          {preview}{removeIcon}
        </Button>;
      })}
    </div>
  );

  const renderReferenceSection = () => {
    if (!showReferenceSection || !scene) return null;
    const blendHint = missingBlendReferences && (
      <p className={cn('om-muted om-scene-source-status', isDock && draft.references.length > 0 && 'sr-only')} role="status">
        <RemixIcon name="information-line" size={14} />
        {t('Add at least {min} images to blend ({count}/{min}).', { min: minimumReferences, count: draft.references.length })}
      </p>
    );
    if (isDock) {
      return (
        <section className="om-scene-source om-dock-source" aria-label={t('Reference media')}
          data-dragging={draggingFiles || undefined} data-drop-blocked={draggingFiles && dropBlocked ? 'true' : undefined}
          onDragEnter={handleReferenceDragEnter} onDragOver={handleReferenceDragOver} onDragLeave={handleReferenceDragLeave} onDrop={handleReferenceDrop}>
          {renderReferenceThumbnails()}
          {draft.references.length > 0 && attachableReferences > 1 && (
            <div className="om-dock-ref-actions">
              <span className="om-scene-source-count">{draft.references.length} / {attachableReferences}</span>
              {draft.references.length > 1 && (
                <Button variant="plain" className="om-video-card-reset" onClick={() => setDraft(current => ({ ...current, references: [] }))}>
                  {t('Reset')}
                </Button>
              )}
            </div>
          )}
          {blendHint}
        </section>
      );
    }
    if (isVideoSidebar) {
      const clearReferences = () => {
        if (generationContext) generationTracking.reportReferenceClear(generationContext, draft.references.length);
        setDraft(current => ({ ...current, references: [] }));
      };
      /** Opens the asset picker for one slot; the click is reported with how many references the draft already holds. */
      const addVideoReference = (role: 'reference' | 'first_frame' | 'last_frame', pickerRole: 'reference' | 'first_frame' | 'last_frame' | undefined = role) => {
        if (generationContext) generationTracking.reportReferenceAdd(generationContext, role, draft.references.length);
        onReference(pickerRole);
      };
      const removeReference = (target: AssetDraft['references'][number]) => setDraft(current => ({
        ...current,
        references: current.references.filter(reference => reference !== target),
      }));
      const switchVideoMediaMode = (nextMode: 'reference' | 'frames') => {
        if (nextMode === videoMediaMode) return;
        if (generationContext) generationTracking.reportReferenceModeSwitch(generationContext, nextMode);
        setVideoMediaMode(nextMode);
        setDraft(current => {
          if (!current.references.length) return current;
          if (nextMode === 'frames') {
            const first = current.references.find(item => item.reference.role === 'first_frame') ?? current.references[0];
            const second = videoSupportsEndFrame
              ? (current.references.find(item => item.reference.role === 'last_frame') ?? current.references.find(item => item !== first))
              : undefined;
            const nextRefs: AssetDraft['references'] = [
              { ...first, reference: { assetId: first.reference.assetId, versionId: first.reference.versionId, role: 'first_frame' } },
              ...(second ? [{ ...second, reference: { assetId: second.reference.assetId, versionId: second.reference.versionId, role: 'last_frame' as const } }] : []),
            ];
            return { ...current, references: nextRefs };
          }
          const seen = new Set<string>();
          const nextRefs: AssetDraft['references'] = [];
          for (const item of current.references) {
            const key = `${item.reference.assetId}/${item.reference.versionId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            nextRefs.push({
              ...item,
              reference: {
                assetId: item.reference.assetId,
                versionId: item.reference.versionId,
                ...(attachableReferences > 1 ? { role: 'reference' as const } : {}),
              },
            });
          }
          return { ...current, references: nextRefs };
        });
      };
      return (
        <section
          className="om-scene-source om-video-media-wrap"
          data-dragging={draggingFiles || undefined}
          data-drop-blocked={draggingFiles && dropBlocked ? 'true' : undefined}
          onDragEnter={handleReferenceDragEnter}
          onDragOver={handleReferenceDragOver}
          onDragLeave={handleReferenceDragLeave}
          onDrop={handleReferenceDrop}
        >
          <div className="om-video-mode-tabs" role="group" aria-label={t('Reference media')}>
            <Button variant="plain" className="om-video-mode-tab" aria-pressed={videoMediaMode === 'reference'} onClick={() => switchVideoMediaMode('reference')}>
              {t('Reference media')}
            </Button>
            <Button variant="plain" className="om-video-mode-tab" aria-pressed={videoMediaMode === 'frames'} onClick={() => switchVideoMediaMode('frames')}>
              {t('First & end frames')}
            </Button>
          </div>

          <div className="om-video-media-card">
            <div className="om-scene-source-header">
              <h3 className="om-eyebrow om-video-card-title">{t(videoMediaMode === 'frames' ? 'First & end frames' : 'Reference media')}</h3>
              <div className="om-video-card-actions">
                {attachableReferences > 1 && videoMediaMode === 'reference' && (
                  <span className="om-eyebrow om-scene-source-count">{draft.references.length} / {attachableReferences}</span>
                )}
                {draft.references.length > 0 ? (
                  <Button variant="plain" className="om-video-card-reset" onClick={clearReferences}>{t('Reset')}</Button>
                ) : (
                  <span className="om-video-card-meta">{t('Optional')}</span>
                )}
              </div>
            </div>

            {videoMediaMode === 'frames' ? (
              <>
                <div className="om-video-frames-grid">
                  <div className="om-video-frame-slot" data-filled={Boolean(videoFirstFrameItem) || undefined}>
                    {videoFirstFrameItem ? (
                      <>
                        <Button variant="plain" className="om-video-frame-preview-btn" aria-label={t('First frame')} onClick={() => addVideoReference('first_frame')}>
                          <img src={assetMediaUrl(videoFirstFrameItem.reference.assetId, videoFirstFrameItem.reference.versionId)} alt="" />
                          <span className="om-video-frame-scrim" aria-hidden="true" />
                          <span className="om-video-frame-tag">{t('First frame')}</span>
                        </Button>
                        <IconButton
                          variant="plain"
                          className="om-video-frame-remove"
                          aria-label={t('Remove reference: {name}', { name: videoFirstFrameItem.name })}
                          icon={<RemixIcon name="close-line" size={12} />}
                          onClick={() => removeReference(videoFirstFrameItem)}
                        />
                      </>
                    ) : (
                      <Button
                        variant="plain"
                        className="om-video-frame-empty-btn"
                        disabled={uploadingReferences}
                        aria-busy={uploadingReferences || undefined}
                        onClick={() => addVideoReference('first_frame')}
                      >
                        <RemixIcon name={uploadingReferences ? 'loader-4-line' : 'add-line'} size={15} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />
                        <span>{t('Add first frame')}</span>
                      </Button>
                    )}
                  </div>
                  {videoSupportsEndFrame && (videoFirstFrameItem || videoLastFrameItem) && (
                    <Tooltip label={t('Swap first and end frames')} wrap>
                      <IconButton
                        variant="plain"
                        className="om-video-frame-swap"
                        aria-label={t('Swap first and end frames')}
                        icon={<RemixIcon name="repeat-line" size={13} />}
                        onClick={() => setDraft(current => {
                          const first = current.references.find(item => item.reference.role !== 'last_frame');
                          const last = current.references.find(item => item.reference.role === 'last_frame');
                          if (!first && !last) return current;
                          const next: AssetDraft['references'] = [];
                          if (last) next.push({ ...last, reference: { ...last.reference, role: 'first_frame' } });
                          if (first) next.push({ ...first, reference: { ...first.reference, role: 'last_frame' } });
                          return { ...current, references: next };
                        })}
                      />
                    </Tooltip>
                  )}
                  {videoSupportsEndFrame || videoLastFrameItem ? (
                    <div className="om-video-frame-slot" data-filled={Boolean(videoLastFrameItem) || undefined}>
                      {videoLastFrameItem ? (
                        <>
                          <Button variant="plain" className="om-video-frame-preview-btn" aria-label={t('End frame')} onClick={() => addVideoReference('last_frame')} disabled={!videoSupportsEndFrame}>
                            <img src={assetMediaUrl(videoLastFrameItem.reference.assetId, videoLastFrameItem.reference.versionId)} alt="" />
                            <span className="om-video-frame-scrim" aria-hidden="true" />
                            <span className="om-video-frame-tag">{t(videoSupportsEndFrame ? 'End frame' : 'First frame only')}</span>
                          </Button>
                          <IconButton
                            variant="plain"
                            className="om-video-frame-remove"
                            aria-label={t('Remove reference: {name}', { name: videoLastFrameItem.name })}
                            icon={<RemixIcon name="close-line" size={12} />}
                            onClick={() => removeReference(videoLastFrameItem)}
                          />
                        </>
                      ) : (
                        <Button
                          variant="plain"
                          className="om-video-frame-empty-btn"
                          disabled={uploadingReferences}
                          aria-busy={uploadingReferences || undefined}
                          onClick={() => addVideoReference('last_frame')}
                        >
                          <RemixIcon name={uploadingReferences ? 'loader-4-line' : 'add-line'} size={15} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />
                          <span>{t('Add end frame')}</span>
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="om-video-frame-slot om-video-frame-slot-soon" aria-disabled="true">
                      <RemixIcon name="add-line" size={14} />
                      <span>{t('End frame')}</span>
                      <small>{t('First frame only')}</small>
                    </div>
                  )}
                </div>
                {missingFirstFrameForEnd && (
                  <p className="om-muted" role="status">{t('Add a first frame to pair with the end frame.')}</p>
                )}
              </>
            ) : (
              <div className="om-video-ref-row">
                {draft.references.length < attachableReferences && (
                  <div className="om-source-actions om-video-ref-add-wrap" role={onUploadFiles ? 'group' : undefined} tabIndex={onUploadFiles ? 0 : undefined} aria-label={onUploadFiles ? t('Drop or paste images here') : undefined}>
                    <Tooltip label={t('Choose an asset')} wrap>
                      <Button
                        variant="plain"
                        className="om-compact-add-tile"
                        aria-label={t('Choose an asset')}
                        disabled={uploadingReferences}
                        aria-busy={uploadingReferences || undefined}
                        onClick={() => addVideoReference('reference', attachableReferences > 1 ? 'reference' : undefined)}
                      >
                        <RemixIcon name={uploadingReferences ? 'loader-4-line' : 'add-line'} size={18} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />
                        <span className="sr-only">{t(uploadingReferences ? 'Uploading…' : 'Choose an asset')}</span>
                      </Button>
                    </Tooltip>
                  </div>
                )}
                {draft.references.map((item, index) => {
                  const { assetId, versionId } = item.reference;
                  return (
                    <div key={`${assetId}/${versionId}/${item.reference.role ?? ''}`} className="om-scene-source-file om-video-ref-thumb" title={item.name}>
                      <img src={assetMediaUrl(assetId, versionId)} alt="" />
                      <span className="om-video-ref-index" aria-hidden="true">@{index + 1}</span>
                      <span className="om-sr-only">{item.name}</span>
                      <IconButton
                        variant="plain"
                        className="om-video-frame-remove"
                        aria-label={t('Remove reference: {name}', { name: item.name })}
                        icon={<RemixIcon name="close-line" size={12} />}
                        onClick={() => removeReference(item)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      );
    }

    return (
      <section className="om-scene-source" data-dragging={draggingFiles || undefined} data-drop-blocked={draggingFiles && dropBlocked ? 'true' : undefined}
        onDragEnter={handleReferenceDragEnter} onDragOver={handleReferenceDragOver} onDragLeave={handleReferenceDragLeave} onDrop={handleReferenceDrop}>
        <div className="om-scene-source-header">
          <h3 className="om-eyebrow">{t(imageWorkspace ? 'Reference media' : scene.modality === 'video' ? 'First frame' : needsImage(scene) ? 'Reference asset' : 'Reference image')}</h3>
          <div className="om-video-card-actions">
            {attachableReferences > 1 && <span className="om-eyebrow om-scene-source-count">{draft.references.length} / {attachableReferences}</span>}
          </div>
        </div>
        <div>
          {renderReferenceThumbnails()}
          {draft.references.length < attachableReferences && (
            <div className="om-source-actions" role={onUploadFiles ? 'group' : undefined} tabIndex={onUploadFiles ? 0 : undefined} aria-label={onUploadFiles ? t('Drop or paste images here') : undefined}>
              {!mediaWorkspace && onUploadReference && <Button variant="ghost" className="om-button h-auto" disabled={uploadingReferences} aria-busy={uploadingReferences || undefined} onClick={onUploadReference}>
                <RemixIcon name={uploadingReferences ? 'loader-4-line' : 'upload-line'} size={18} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />
                {t(uploadingReferences ? 'Uploading…' : 'Upload image')}
              </Button>}
              <Button variant={mediaWorkspace ? 'plain' : 'ghost'} className={mediaWorkspace ? 'om-unified-add-btn' : 'om-button h-auto'} disabled={uploadingReferences} aria-busy={uploadingReferences || undefined} onClick={() => onReference()}>
                <RemixIcon name={uploadingReferences ? 'loader-4-line' : 'add-line'} size={16} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />
                <span>{t(uploadingReferences ? 'Uploading…' : 'Choose an asset')}</span>
              </Button>
              {onUploadFiles && <p className="om-muted om-source-hint">{t('Drop or paste images here')}</p>}
            </div>
          )}
        </div>
        {blendHint}
      </section>
    );
  };

  const renderLightingFields = () => (capabilityControls.length ? capabilityControls : relightControls).map(control => {
    const label = t(control.label);
    const selectedChoice = control.choices.find(choice => choice.value === mergedCapabilityOptions[control.key])
      ?? defaultCapabilityControlChoice(control);
    const selectChoice = (value: string) => setDraft(current => ({
      ...current,
      relight: { ...current.relight, [control.key]: value },
      capabilityOptions: { ...current.capabilityOptions, [control.key]: value },
    }));
    if (isDock) {
      return <div className="om-image-setting" key={control.key}>
        <div className="om-image-setting-head"><strong>{label}</strong></div>
        <div className="om-option-pills" role="group" aria-label={label}>
          {control.choices.map(choice => (
            <Button key={choice.value} variant="plain" className="om-option-pill"
              aria-pressed={selectedChoice.value === choice.value} onClick={() => selectChoice(choice.value)}>
              {t(choice.label)}
            </Button>
          ))}
        </div>
      </div>;
    }
    return <div className="om-relight-field" key={control.key}>
      <span className="om-eyebrow">{label}</span>
      <Select appearance="boxed" popupClassName={formPopupClass} label={label} value={selectedChoice.value}
        options={control.choices.map(choice => ({ value: choice.value, label: t(choice.label) }))} onCommit={selectChoice} />
    </div>;
  });

  const renderCapabilityControls = () => <>
    {feature === 'relight' && <section className="om-relight-controls" aria-label={t('Lighting')}>{renderLightingFields()}</section>}
    {videoFeatureRule && <section className="om-relight-controls" aria-label={t(scene!.label)}>
      {(capabilityControls.length ? capabilityControls : videoFeatureRule.controls).map(control => <div className="om-relight-field" key={control.key}>
        <span className="om-eyebrow">{t(control.label)}</span>
        <Select appearance={formAppearance} popupClassName={formPopupClass} label={t(control.label)} value={mergedCapabilityOptions[control.key] ?? defaultCapabilityControlChoice(control).value}
          options={control.choices.map(choice => ({ value: choice.value, label: t(choice.label) }))}
          onCommit={value => setDraft(current => ({
            ...current,
            videoChoices: { ...current.videoChoices, [control.key]: value },
            capabilityOptions: { ...current.capabilityOptions, [control.key]: value },
          }))} />
      </div>)}
    </section>}
    {!feature && !videoFeatureRule && capabilityControls.length > 0 && <section className="om-relight-controls" aria-label={t(activeCapability?.title ?? scene?.label ?? 'Options')}>
      {capabilityControls.map(control => <div className="om-relight-field" key={control.key}>
        <span className="om-eyebrow">{t(control.label)}</span>
        <Select appearance={formAppearance} popupClassName={formPopupClass} label={t(control.label)} value={mergedCapabilityOptions[control.key] ?? defaultCapabilityControlChoice(control).value}
          options={control.choices.map(choice => ({ value: choice.value, label: t(choice.label) }))}
          onCommit={value => setDraft(current => ({ ...current, capabilityOptions: { ...current.capabilityOptions, [control.key]: value } }))} />
      </div>)}
    </section>}
  </>;

  if (isDock) {
    if (dockCollapsed) {
      const pillPreview = draft.prompt.trim() || t(scene?.label ?? 'Create image');
      const pillModel = parameterModel ? modelFamilyLabel(parameterModel) : undefined;
      return <aside ref={dockComposerRef} className="om-asset-composer om-creation-surface om-image-dock-composer" data-active={active} data-mode={mode} data-layout="dock"
        data-collapsed="true" data-form-surface="subtle" aria-label={t('Create asset')}
        onDragEnter={event => {
          if (hasFileTransfer(event.dataTransfer)) {
            captureDockSurfaceRect();
            onDockCollapsedChange?.(false);
          }
        }}
        onDragOver={handleComposerDragOver} onDrop={handleComposerDrop}>
        <Button
          variant="plain"
          className="om-image-dock-pill"
          aria-label={t('Expand composer')}
          onClick={() => {
            captureDockSurfaceRect();
            if (generationContext) generationTracking.reportComposerToggle(generationContext, true);
            onDockCollapsedChange?.(false);
            window.requestAnimationFrame(() => promptRef.current?.focus({ preventScroll: true }));
          }}
        >
          <span className="om-dock-pill-inner">
            <RemixIcon name="sparkling-line" size={15} className="om-dock-pill-spark" />
            <span className="om-dock-pill-text">{pillPreview}</span>
            {draft.references.length > 0 && (
              <span className="om-dock-pill-refs" aria-hidden="true">@{draft.references.length}</span>
            )}
            {pillModel && <span className="om-dock-pill-model">{pillModel}</span>}
            <span className="om-dock-pill-expand" aria-hidden="true">
              <RemixIcon name="arrow-down-s-line" size={16} />
            </span>
          </span>
        </Button>
      </aside>;
    }
    const showDockReferenceStrip = Boolean(showReferenceSection && scene && (draft.references.length > 0 || feature === 'image-blend'));
    const showDockAddButton = Boolean(showReferenceSection && attachableReferences > 0);
    const hasDockCapabilityControls = !feature && !videoFeatureRule && capabilityControls.length > 0;
    const hasSetupContent = Boolean(
      unconfiguredPreferred
      || (studio && gateway && !available.length && compatible.length > 0 && !unconfiguredPreferred && !accountNotIncluded && !cloudModelsUnavailable)
      || (showInlineSubscriptionNotice && accountNotIncluded)
      || (gateway && modelId && !selected && !unconfiguredPreferred && !featureWithoutModels && !accountNotIncluded && !cloudModelsUnavailable),
    );
    const hasDockNotices = Boolean(hasSetupContent || modelPickerNotice || unknownReferences || cloudModelMissing);
    const showCollapseHandle = Boolean(canCollapseDock && onDockCollapsedChange);
    return <aside ref={dockComposerRef} className="om-asset-composer om-creation-surface om-image-dock-composer" data-active={active} data-mode={mode} data-layout="dock"
      data-form-surface="subtle" aria-label={t('Create asset')}
      onDragOver={handleComposerDragOver} onDrop={handleComposerDrop}>
      {(hasDockNotices || hasDockCapabilityControls) && (
        <div className="om-dock-above-tray">
          {hasDockCapabilityControls && <div className="om-dock-capability-bar">{renderCapabilityControls()}</div>}
          {modelPickerNotice && <div className="om-creation-model om-dock-model-notice">{modelPickerNotice}</div>}
          {hasSetupContent && setup}
          {(unknownReferences || cloudModelMissing) && modelNotice}
        </div>
      )}
      <div ref={dockCardRef} className="om-image-dock-card" data-dragging={draggingFiles || undefined}>
        <div className="om-dock-body">
          {(dockHeader || showCollapseHandle) && (
            <div className="om-image-dock-scenes">
              {dockHeader}
              {showCollapseHandle && (
                <Tooltip label={t('Collapse composer')} wrap>
                  <IconButton
                    variant="ghost"
                    aria-label={t('Collapse composer')}
                    icon={<RemixIcon name="arrow-down-s-line" size={16} />}
                    onClick={() => {
                      if (generationContext) generationTracking.reportComposerToggle(generationContext, false);
                      captureDockSurfaceRect();
                      onDockCollapsedChange?.(true);
                    }}
                  />
                </Tooltip>
              )}
            </div>
          )}
          <div className="om-dock-prompt-row">
            {showDockReferenceStrip && renderReferenceSection()}
            <label className="sr-only" htmlFor={promptId}>{t('Prompt')}</label>
            <FieldTextarea ref={promptRef} {...promptInput} appearance="embedded" className="om-media-prompt om-dock-prompt-input" rows={2} />
            {mentionOpen && draft.references.length > 0 && (
              <div className={cn('om-vertical-popover om-dock-mention-popover', formPopupClass)} role="listbox" aria-label={t('Reference asset')}>
                <div className="om-vertical-popover-head">
                  <strong>{t('Reference asset')}</strong>
                </div>
                <div className="om-vertical-menu" role="group" aria-label={t('Reference asset')}>
                  {draft.references.map((item, index) => (
                    <Button
                      variant="plain"
                      key={`${item.reference.assetId}/${item.reference.versionId}`}
                      className="om-vertical-option"
                      onClick={() => insertReferenceMention(String(index + 1))}
                    >
                      <img className="om-mention-thumb" src={assetMediaUrl(item.reference.assetId, item.reference.versionId)} alt="" />
                      <span className="om-vertical-option-label">@{index + 1} · {item.name}</span>
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="om-dock-bottom-bar">
            <div className="om-dock-controls-row">
              {showDockAddButton && (
                <Tooltip label={t('Choose an asset')} wrap>
                  <IconButton
                    variant="ghost"
                    className="om-dock-add-btn"
                    aria-label={t(uploadingReferences ? 'Uploading…' : 'Choose an asset')}
                    aria-busy={uploadingReferences || undefined}
                    disabled={uploadingReferences || draft.references.length >= attachableReferences}
                    onClick={() => onReference()}
                    icon={<RemixIcon name={uploadingReferences ? 'loader-4-line' : 'add-line'} size={17} className={uploadingReferences ? 'animate-spin motion-reduce:animate-none' : undefined} />}
                  />
                </Tooltip>
              )}
              {feature === 'relight' && (
                <Popover side="top" align="start" initialFocus={false} aria-label={t('Lighting settings')}
                  className={cn('om-image-settings-popover om-relight-popover', formPopupClass)}
                  trigger={<Button variant="plain" className="om-dock-pill om-relight-trigger">
                    <RemixIcon name="sun-line" size={15} />{t('Lighting settings')}<SelectArrow />
                  </Button>}>
                  {renderLightingFields()}
                </Popover>
              )}
              {modelPickerControl && <div className="om-creation-model om-dock-model-slot">{modelPickerControl}</div>}
              {generationSettings}
            </div>
            <div className="om-dock-actions">
              {generate}
            </div>
          </div>
        </div>
      </div>
    </aside>;
  }

  return <aside className={isVideoSidebar ? 'om-asset-composer om-creation-surface om-video-sidebar-composer' : 'om-asset-composer om-creation-surface'} data-active={active} data-mode={mode}
    data-layout={isVideoSidebar ? 'video-sidebar' : undefined}
    data-form-surface={mediaWorkspace ? 'subtle' : undefined} aria-label={t('Create asset')}
    onDragOver={handleComposerDragOver} onDrop={handleComposerDrop}>
    {scene ? showSceneIntro && <header className="om-studio-form-heading" data-landing={studio?.destination.landing}>
      {scene.modality === 'image' && <img src={studioExamples(studio!.destination)[0].poster} alt="" />}
      {!studio?.destination.landing && <h2 className="om-title">{t(scene.label)}</h2>}
      <p className="om-muted">{t(scene.hint)}</p>
    </header> : <header className="om-task-toolbar">
      <h2 className="om-sr-only">{t(draft.target ? 'Create a new version' : 'Creative studio')}</h2>
      {/* Temporarily hide the Agent tab; existing conversations remain available in Tasks. */}
      <div className="om-choice-tabs om-task-modes" role="group" aria-label={t('Task type')}>{(['direct'] as const).map(value => <Tooltip label={t(value === 'direct' ? 'Direct generation' : 'Agent conversation')} wrap key={value}><Button variant="plain" className="om-nav-item" aria-pressed={mode === value} aria-label={t(value === 'direct' ? 'Direct generation' : 'Agent conversation')} disabled={switching} onClick={() => onMode(value)}><RemixIcon name={value === 'direct' ? 'sparkling-line' : 'chat-1-line'} size={15} /><span>{t(value === 'direct' ? 'Generate' : 'Agent')}</span></Button></Tooltip>)}</div>
      <AssetTaskHistory tooltip={selectedTask?.title ?? t('New task')} {...history} trigger={<Button variant="plain" className="om-nav-item om-task-picker" aria-label={t('Select task')} disabled={switching}><span>{selectingTask ? t('Loading tasks…') : selectedTask?.title ?? t('New task')}</span><RemixIcon name="arrow-down-s-line" size={14} /></Button>} />
      <Tooltip label={t('New task')} wrap><IconButton aria-label={t('New task')} icon={<RemixIcon name="add-line" size={17} />} disabled={switching} onClick={onNew} /></Tooltip>
      <Tooltip label={t('Close creator')} wrap><IconButton aria-label={t('Close creator')} icon={<RemixIcon name="close-line" size={17} />} onClick={onClose} /></Tooltip>
    </header>}
    {!scene && <div className="om-asset-chat-panel" hidden={mode !== 'agent'}><AssetConversation conversationId={taskIds.agent} onChanged={onChatChanged} onStarted={onChatStarted} onSending={setAgentSending} active={active && mode === 'agent'} references={agentReferences.map(r => r.reference)} referenceControls={referenceControls(agentReferences, setAgentReferences)} jobs={jobs} onCancel={onCancel} onView={onView} onRetrySave={onRetrySave} onResume={onResume} onRetryJob={onRetryJob} onError={onError} /></div>}{mode === 'direct' && <>
      {isVideoSidebar ? (
        <>
          <div className="om-asset-direct-scroll">
            {showCurrentJob && latest && <div className="om-asset-current-job"><AssetGenerationCard job={latest} pageName={trackingPage} studioId={effectiveStudioId} onCancel={onCancel} onView={onView} onRetrySave={onRetrySave} onResume={onResume} onRetryJob={onRetryJob} /></div>}
            <div className="om-asset-direct om-video-sidebar-stack">
              <div className="om-creation-model">{modelPicker}</div>
              {renderReferenceSection()}
              {renderCapabilityControls()}
              {promptField}
              {generationSettings}
              {setup}
              {modelNotice}
              {inputImageRatio && <p className="om-muted" role="status">{t('Aspect ratio follows the first frame.')} {t('Fixed ratio choices are unavailable while a first frame is attached. Remove it to restore your text-to-video ratio.')}</p>}
            </div>
          </div>
          <div className="om-media-submit om-video-sidebar-submit">{generate}</div>
        </>
      ) : (
        <div className="om-asset-direct-scroll">
          {showCurrentJob && latest && <div className="om-asset-current-job"><AssetGenerationCard job={latest} pageName={trackingPage} studioId={effectiveStudioId} onCancel={onCancel} onView={onView} onRetrySave={onRetrySave} onResume={onResume} onRetryJob={onRetryJob} /></div>}
          <div className="om-asset-direct">
            {draft.target && <div className="om-card om-asset-edit-target"><span><RemixIcon name="history-line" size={16} />{draft.target.asset.name} · V{draft.target.asset.versions.findIndex(v => v.id === draft.target!.versionId) + 1}</span><Button variant="plain" className="om-nav-item" onClick={() => setDraft({ ...draft, target: undefined })}>{t('Create separately')}</Button></div>}
            {!scene && <div className="om-creation-types" role="group" aria-label={t('Media type')}>{creationKinds.map(item => <Button variant="plain" key={item.id} className="om-creation-type" data-tone={item.id} aria-pressed={draft.modality === item.id} disabled={Boolean(draft.target) && item.id !== draft.modality} onClick={() => setDraft({ ...draft, modality: item.id, model: undefined, parameters: undefined, ...(item.id === 'audio' ? { references: [] } : {}) })}><span className="om-creation-icon" data-tone={item.id}><RemixIcon name={item.icon} size={20} /></span><span>{t(item.label)}</span>{draft.modality === item.id && <RemixIcon name="check-line" size={13} />}</Button>)}</div>}
            {renderReferenceSection()}
            {renderCapabilityControls()}
            {!scene && <div className="om-creation-scene"><span className="om-badge"><RemixIcon name={selected?.mode === 'text-to-speech' ? 'voiceprint-line' : kind.icon} size={14} />{t(selected?.mode === 'text-to-speech' ? 'Text to speech' : draft.modality === 'audio' ? 'Music & sound' : draft.modality === 'video' ? draft.references.length ? 'Image to video' : 'Create video' : draft.references.length && selected?.supportsImageReference ? 'Edit image' : 'Create image')}</span><span className="om-eyebrow">{t('Settings follow your model')}</span></div>}
            {promptField}
            {!mediaWorkspace && <><div className="om-creation-model">{modelPicker}</div>{setup}{modelNotice}</>}
            {inputImageRatio && <p className="om-muted" role="status">{t('Aspect ratio follows the first frame.')} {t('Fixed ratio choices are unavailable while a first frame is attached. Remove it to restore your text-to-video ratio.')}</p>}
            {!mediaWorkspace && generationSettings}
          </div>
          {mediaWorkspace && <>
            <div className="om-creation-submit om-media-parameters">
              {generationSettings}
              <div className="om-creation-model">{modelPicker}</div>
              {setup}
              {modelNotice}
            </div>
            <div className="om-media-submit">{generate}</div>
          </>}
        </div>
      )}
    {!mediaWorkspace && <div className="om-creation-submit" data-video={scene?.modality === 'video' || undefined}>
      {generate}
      {!offerWorkspace && <>
        <p className="om-creation-save-note"><RemixIcon name="stack-line" size={13} />{t('Saved automatically to your library')}</p>
        <p className="om-eyebrow om-creation-billing">{t('Model usage is billed to your configured account.')}</p>
      </>}
    </div>}
    </>}
  </aside>;
}
