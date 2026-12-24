import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button } from 'open-design-ui/button';
import {
  findScenario,
  scenarioConcisePrompt,
  type ScenarioCategory,
  type ScenarioId,
} from '../../../shared/scenarios';
import type { ScenarioRun } from '../../../shared/scenario-runs';
import { buildSuperAgentHandoff, type SuperAgentHandoffPayload } from '../../../shared/capability-hub';
import type { SuperAgentContextTag } from '../../../shared/super-agent';
import type { TechniqueStudio } from '../../../shared/studio-catalog';
import { useOptionalWorkspaceChrome } from '../motion/WorkspaceChromeContext';
import { preloadSuperAgentHandoffTargets } from '../motion/superAgentHandoff';
import { Menu, MenuItem } from '../components/ui/Menu';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useCloudFeatureEnabled } from '../utils/cloudFeatures';
import { useIsKnownCloudGuest, usePrivateCacheEpoch } from '../utils/cloudRuntime';
import { ensureActiveLocaleNamespaces, useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { AssetDraft } from '../motion/AssetComposer';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch } from '../motion/swrCache';
import {
  creativeStudios,
  mediaEditorDestination,
  type StudioDestination,
} from '../motion/creativeStudios';
import type { SkillParameters } from '../motion/skillCatalog';
import { AdsHeroKitStage } from './AdsHeroKitStage';
import { AdsHubCampaignMenu } from './AdsHubCampaignMenu';
import {
  HERO_CHANNEL_OPTIONS,
  HERO_STYLE_OPTIONS,
  resolveHeroSubmitLabelKey,
  resolveSkippedStepsForChannel,
  sanitizePhotoTitle,
} from './adsHubOptions';
import {
  setAdsStudioSeed,
  writeSavedOutputsPanelPref,
} from './adsStudioSeed';
import {
  AdsTemplateCollection,
  type AdsVerticalTrack,
} from './AdsTemplateCollection';
import { AdsTemplateRecreateDialog, type AdsTemplateDraft, type RecreateSinglePayload } from './AdsTemplateRecreateDialog';
import { reportAdsClick, reportAdsHubPageView } from './adsTracking';
import { curatedAdArtwork, type CuratedAdTemplate } from './curatedAdTemplates';
import { scenarioClient } from './scenarioClient';
import type { StudioSceneId } from './scenarioStudios';
import { StudioProductDialog } from './StudioProductPicker';
import { buildHeroProductAttachments, resolveHeroProductImages, useAdsHubProduct } from './useAdsHubProduct';
import '../../../packages/design-system/studio/discovery.css';
import '../motion/sceneDiscovery.css';
import '../design/design.css';
import './scenarioStyles';

const LazySkillsPage = lazy(() =>
  Promise.all([
    import('../motion/SkillsPage'),
    ensureActiveLocaleNamespaces(['skills', 'assets']).catch(() => {}),
  ]).then(([module]) => ({ default: module.SkillsPage })),
);

export type AdsStudioDraft = {
  brief: RefObject<{
    heroUrl: string;
    agentFollowUp: string;
    verticalTrack: AdsVerticalTrack;
    scene: StudioSceneId;
  } | null>;
  template: RefObject<AdsTemplateDraft | null>;
};

export type ScenarioHubProps = {
  draft?: AdsStudioDraft;
  category: ScenarioCategory | null;
  active: boolean;
  onCategory(category: ScenarioCategory | null): void;
  onOpenScenario(id: ScenarioId, runId?: string): void;
  onExplore?: () => void;
  isMarketingRoute?: boolean;
  skillId?: string | null;
  onSkillChange?: (id: string | null) => void;
  onCreate?: (destination: StudioDestination, draft?: AssetDraft) => void;
  skillBriefs?: Map<string, SkillParameters>;
  hasProject?: boolean;
};

export function ScenarioHub({
  draft,
  category,
  active,
  onCategory: _onCategory,
  onOpenScenario,
  onExplore: _onExplore,
  isMarketingRoute = false,
  skillId = null,
  onSkillChange,
  onCreate,
  skillBriefs,
  hasProject = false,
}: ScenarioHubProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const chrome = useOptionalWorkspaceChrome();
  const accountEpoch = usePrivateCacheEpoch();
  const cloudGuest = useIsKnownCloudGuest();
  const workflowsEnabled = useCloudFeatureEnabled('workflows');
  const hubScrollRef = useRef<HTMLElement>(null);
  const templatesSectionRef = useRef<HTMLElement>(null);
  const trackedActiveRef = useRef(false);

  useEffect(() => {
    if (active && !trackedActiveRef.current) {
      trackedActiveRef.current = true;
      reportAdsHubPageView(hasProject);
    } else if (!active) {
      trackedActiveRef.current = false;
    }
  }, [active, hasProject]);

  const [localSkillId, setLocalSkillId] = useState<string | null>(skillId);
  useEffect(() => {
    setLocalSkillId(skillId);
  }, [skillId]);
  const activeSkillId = isMarketingRoute ? skillId : localSkillId;
  const handleSkillSelect = useCallback(
    (nextId: string | null) => {
      setLocalSkillId(nextId);
      if (isMarketingRoute && onSkillChange) {
        onSkillChange(nextId);
      }
    },
    [isMarketingRoute, onSkillChange],
  );

  const marketingStudio = useMemo(
    () =>
      creativeStudios.find(
        (entry): entry is TechniqueStudio =>
          entry.surface === 'techniques' && entry.id === 'marketing',
      ),
    [],
  );
  const activeSkillStudio = useMemo(() => {
    if (!activeSkillId) return marketingStudio;
    return (
      creativeStudios.find(
        (entry): entry is TechniqueStudio =>
          entry.surface === 'techniques' && entry.techniques.some(id => id === activeSkillId),
      ) ?? undefined
    );
  }, [activeSkillId, marketingStudio]);

  const verticalTrack: AdsVerticalTrack = 'commerce';
  const [scene, setScene] = useState<StudioSceneId>(() => {
    if (category === 'campaign') return 'ecommerce';
    if (category === 'role') return 'social';
    return draft?.brief.current?.scene ?? 'all';
  });
  const [heroUrl, setHeroUrl] = useState(() => draft?.brief.current?.heroUrl ?? '');
  useLayoutEffect(() => {
    if (draft) draft.brief.current = { heroUrl, agentFollowUp: '', verticalTrack, scene };
  }, [draft, heroUrl, verticalTrack, scene]);

  const [heroRecreateTarget, setHeroRecreateTarget] = useState<CuratedAdTemplate | null>(null);
  const [activeHeroCaseId, setActiveHeroCaseId] = useState<string>('white-musk');
  const [heroChannelIdx, setHeroChannelIdx] = useState(0);
  const [heroStyleIdx, setHeroStyleIdx] = useState(0);
  const [heroStyleTemplate, setHeroStyleTemplate] = useState<CuratedAdTemplate | null>(null);
  const [styleAppliedSeq, setStyleAppliedSeq] = useState(0);
  const [styleJustApplied, setStyleJustApplied] = useState(false);
  const stylePulseTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (stylePulseTimerRef.current !== null) {
      window.clearTimeout(stylePulseTimerRef.current);
    }
  }, []);
  const [heroSubmitting, setHeroSubmitting] = useState(false);
  const heroInputRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  const {
    heroDragOver,
    productDialogOpen,
    setProductDialogOpen,
    selectedProduct,
    heroPhoto,
    handleSelectProduct,
    clearSelectedProduct,
    handleHeroPaste,
    handleHeroDragOver,
    handleHeroDragLeave,
    handleHeroDrop,
  } = useAdsHubProduct({ active, heroUrl, toast });

  const activeHeroChannel = HERO_CHANNEL_OPTIONS[heroChannelIdx] ?? HERO_CHANNEL_OPTIONS[0];
  const activeHeroStyle = HERO_STYLE_OPTIONS[heroStyleIdx] ?? HERO_STYLE_OPTIONS[0];

  useEffect(() => {
    if (category === 'campaign') setScene('ecommerce');
    else if (category === 'role') setScene('social');
    else if (category === null && !draft) setScene('all');
  }, [category, draft]);

  const handleHeroStart = async (overrideBrief?: string) => {
    if (heroSubmitting) return;
    if (heroPhoto?.uploading) {
      toast.showToast(t('Uploading product image, please wait a moment'), 'info', 'feedback');
      return;
    }
    if (heroPhoto && !heroPhoto.uploaded) {
      toast.showToast(t('Could not upload {name}', { name: heroPhoto.name }), 'error', 'feedback');
      return;
    }
    const raw = overrideBrief ?? heroUrl;
    const productImages = resolveHeroProductImages(selectedProduct, heroPhoto);
    const hasPhoto = productImages.length > 0;
    const hasProductContext = Boolean(selectedProduct || hasPhoto);
    if (overrideBrief === undefined && raw.trim().length === 0 && !hasProductContext) {
      toast.showToast(t('Please enter a product link or brief first'), 'error', 'feedback');
      heroInputRef.current?.focus();
      return;
    }
    const trimmed = raw.trim();
    const targetId: ScenarioId =
      activeHeroChannel.id === 'launch-x' ? 'design-full-chain' : 'black-friday';

    const urlMatch = trimmed.match(/https?:\/\/\S+|www\.\S+/i);
    const urlPart = urlMatch ? urlMatch[0] : (selectedProduct?.url?.trim() || undefined);
    const ideaPart = urlMatch
      ? trimmed.replace(urlMatch[0], '').replace(/^[\s·—-]+/, '').trim()
      : trimmed;
    const effectiveIdea = ideaPart || selectedProduct?.description?.trim() || '';
    const activeChannelLabel = t(activeHeroChannel.labelKey);
    const activeChannelTrigger = t(activeHeroChannel.triggerKey);
    const activeChannelSub = t(activeHeroChannel.subKey);
    const activeStyleLabel = t(activeHeroStyle.labelKey);
    const activeStyleSub = t(activeHeroStyle.subKey);

    reportAdsClick('ads_hero', 'try_prompt', {
      sceneId: targetId,
      promptEdited: Boolean(trimmed || hasProductContext),
    });

    if (chrome?.openInSuperAgent) {
      const submitEpoch = getPrivateStorageEpoch();
      const stillCurrent = () => mountedRef.current && isCurrentPrivateStorageEpoch(submitEpoch);
      setHeroSubmitting(true);
      chrome.preloadSurface?.('agent');
      preloadSuperAgentHandoffTargets();
      try {
        const scenarioDef = findScenario(targetId);
        const visiblePrompt = trimmed
          || (selectedProduct?.name
            ? t('Create a "{channel}" marketing kit for {product}', { channel: activeChannelLabel, product: selectedProduct.name })
            : t('Create a "{channel}" marketing kit based on this product photo', { channel: activeChannelLabel }));
        const cleanPhotoLabel = sanitizePhotoTitle(heroPhoto?.name);
        const chatTitleSource = ideaPart
          || selectedProduct?.name
          || (urlPart ? urlPart.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] : '')
          || cleanPhotoLabel
          || activeChannelLabel;
        const chatTitle = chatTitleSource.slice(0, 60);
        const requestToken = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const skippedSteps = resolveSkippedStepsForChannel(activeHeroChannel.id, targetId);

        let ensuredRun: ScenarioRun | null = null;
        if (workflowsEnabled && !cloudGuest && scenarioDef) {
          try {
            const productDesc = selectedProduct?.description?.trim();
            const briefIdea = productDesc && effectiveIdea && effectiveIdea !== productDesc
              ? `${effectiveIdea}\n${productDesc}`
              : (effectiveIdea || visiblePrompt);
            const briefPayload: Record<string, string | string[]> = {
              idea: briefIdea,
              aspect: activeHeroChannel.aspect,
              language: locale,
              ...(selectedProduct?.name ? { productName: selectedProduct.name } : {}),
              ...(urlPart ? { pageUrl: urlPart } : {}),
              ...(activeHeroStyle.id !== 'auto'
                ? { visualStyle: `${activeStyleLabel} — ${activeStyleSub}` }
                : {}),
            };
            const created = await scenarioClient.create({
              requestId: `ads-hub-create-${requestToken}`,
              scenarioId: targetId,
              title: chatTitle,
              brief: briefPayload,
              locale,
            });
            if (!stillCurrent()) return;
            ensuredRun = created.run;
          } catch (err) {
            if (!stillCurrent() || (err instanceof DOMException && err.name === 'AbortError')) return;
            console.warn('[marketing-studio] scenarioClient.create failed; launching Super Agent without bound run', err);
            ensuredRun = null;
          }

          if (productImages.length > 0 && ensuredRun) {
            try {
              const added = await scenarioClient.addPool({
                runId: ensuredRun.id,
                expectedRevision: ensuredRun.revision,
                requestId: `ads-hub-pool-${requestToken}`,
                items: productImages.map(item => ({
                  ref: {
                    type: 'asset' as const,
                    assetId: item.reference.assetId,
                    versionId: item.reference.versionId,
                  },
                  label: item.name,
                  tags: ['product', 'product-photo'],
                  source: 'upload' as const,
                })),
              });
              if (!stillCurrent()) return;
              ensuredRun = added.run;
            } catch (err) {
              if (!stillCurrent() || (err instanceof DOMException && err.name === 'AbortError')) return;
              console.warn('[marketing-studio] scenarioClient.addPool failed; keeping created run', err);
            }
          }

          for (const stepId of skippedSteps) {
            if (!ensuredRun || !ensuredRun.steps[stepId]) continue;
            try {
              const updated = await scenarioClient.updateStep({
                runId: ensuredRun.id,
                expectedRevision: ensuredRun.revision,
                requestId: `ads-hub-skip-${stepId}-${requestToken}`,
                stepId,
                status: 'skipped',
              });
              if (!stillCurrent()) return;
              ensuredRun = updated.run;
            } catch (err) {
              if (!stillCurrent() || (err instanceof DOMException && err.name === 'AbortError')) return;
              console.warn(`[marketing-studio] scenarioClient.updateStep(${stepId}) failed; keeping created run`, err);
            }
          }

          if (!stillCurrent()) return;
          if (ensuredRun) {
            writeSavedOutputsPanelPref(ensuredRun.id, true);
          }
        }
        if (!stillCurrent()) return;

        const extraAttachments = buildHeroProductAttachments(selectedProduct, productImages, t('Product reference'));

        const styleRefTitle = heroStyleTemplate ? t(heroStyleTemplate.titleEn) : null;
        const styleRefPrompt = heroStyleTemplate
          ? (locale === 'zh-CN' ? (heroStyleTemplate.promptZh || heroStyleTemplate.promptEn) : (heroStyleTemplate.promptEn || heroStyleTemplate.promptZh))
          : null;

        const contextTags: SuperAgentContextTag[] = [
          {
            kind: 'mode',
            label: t('Marketing Studio · {channel}', { channel: activeChannelTrigger }),
            source: 'explicit',
            tone: 'agent',
          },
          ...(styleRefTitle
            ? [{
                kind: 'param' as const,
                label: t('Style · {title}', { title: styleRefTitle }),
                source: 'explicit' as const,
              }]
            : activeHeroStyle.id !== 'auto'
              ? [{
                  kind: 'param' as const,
                  label: activeStyleLabel,
                  source: 'explicit' as const,
                }]
              : []),
        ];

        const baseWorkflowInstructions = scenarioDef
          ? scenarioConcisePrompt(scenarioDef, ensuredRun, { customPrompt: visiblePrompt, locale })
          : '';
        const adsGuidanceLines = [
          '[Marketing Studio Quick-Start Directives]',
          `- Distribution channel pack: ${activeChannelLabel} (${activeChannelSub}; primary aspect: ${activeHeroChannel.aspect}).`,
          styleRefTitle
            ? `- Selected template visual direction: "${styleRefTitle}"${styleRefPrompt ? ` — ${styleRefPrompt}` : ''}. Match its art direction, lighting, typography hierarchy, and pacing while featuring the user's actual product.`
            : activeHeroStyle.id === 'auto'
              ? '- Visual style direction: Auto-match palette, lighting, and typography to the product category and brand tone.'
              : `- Visual style direction: ${activeStyleLabel} — ${activeStyleSub}.`,
          selectedProduct
            ? `- Saved library product: "${selectedProduct.name}"${selectedProduct.description ? ` — ${selectedProduct.description}` : ''}.`
            : null,
          urlPart
            ? `- Product URL guidance: Inspect ${urlPart} using available web/browser tools to ground the exact product name, appearance, selling points, price, and official product photos (import useful product photos into the asset library for visual consistency). If the site hits an anti-bot wall, login wall, or CAPTCHA, do not fabricate product details — stop concisely and ask the user for a product screenshot or photo.`
            : null,
          productImages.length > 0
            ? `- Product references locked (${productImages.length}): ${productImages.map(item => `assetId="${item.reference.assetId}", versionId="${item.reference.versionId}" ("${item.name}")`).join('; ')}. Preserve exact product shape, color, packaging, and branding across every generated image and video.`
            : null,
          '- Execution: Proceed directly with the active pipeline steps (respecting any skipped steps) and write deliverables back to the workflow asset pool when a runId is bound. Do not ask redundant intake-form questions.',
        ].filter(Boolean).join('\n');

        const hiddenInstructions = [baseWorkflowInstructions, adsGuidanceLines]
          .filter(Boolean)
          .join('\n\n');

        const basePayload: SuperAgentHandoffPayload = scenarioDef
          ? buildSuperAgentHandoff(
              {
                kind: 'workflow',
                id: scenarioDef.id,
                title: t(scenarioDef.title),
                subtitle: t(scenarioDef.subtitle),
                category: scenarioDef.category,
                ...(ensuredRun ? { runId: ensuredRun.id } : {}),
                ...(extraAttachments.length > 0 ? { attachments: extraAttachments } : {}),
              },
              {
                prompt: visiblePrompt,
                hiddenInstructions,
                contextTags,
                locale,
                autoSend: true,
                newChat: true,
              },
            )
          : {
              prompt: visiblePrompt,
              hiddenInstructions,
              ...(extraAttachments.length > 0 ? { attachments: extraAttachments } : {}),
              contextTags,
              autoSend: true,
              newChat: true,
            };

        const payload: SuperAgentHandoffPayload = {
          ...basePayload,
          title: chatTitle,
          interactionTrack: 'direct',
          requestId: `ads-hub-${requestToken}`,
        };

        chrome.openInSuperAgent(payload);
        if (overrideBrief === undefined) {
          setHeroUrl('');
          clearSelectedProduct();
          setHeroStyleTemplate(null);
        }
        return;
      } finally {
        setHeroSubmitting(false);
      }
    }

    setAdsStudioSeed({
      targetScenarioId: targetId,
      url: urlPart,
      brand: selectedProduct?.name || undefined,
      idea: effectiveIdea || undefined,
      aspect: activeHeroChannel.aspect,
      sizePack: activeHeroChannel.sizePack,
      channelPack: activeHeroChannel.id,
      channelLabel: activeChannelLabel,
      stylePresetId: activeHeroStyle.id === 'auto' ? undefined : activeHeroStyle.id,
      batchCount: activeHeroChannel.batchCount,
      commerceGoal: activeHeroChannel.commerceGoal,
      preferredSourceMode: hasPhoto && !urlPart ? 'upload' : 'url',
      customProductPreview: heroPhoto?.previewUrl ?? null,
      uploadedReference: productImages[0] ?? null,
      sourceTemplateTitle: t('Marketing Studio Quick Start'),
      sourceTemplatePoster: heroPhoto?.previewUrl ?? curatedAdArtwork.ambrePerfumeImg,
    });
    onOpenScenario(targetId);
  };

  const handleHeroCreateSingle = (payload: RecreateSinglePayload) => {
    const resolvedPrompt = locale === 'zh-CN'
      ? (payload.template.promptZh || payload.template.promptEn)
      : (payload.template.promptEn || payload.template.promptZh);
    const customLines = [
      t('Brand / Product: {brand}', { brand: payload.brand }),
      payload.sellingPoint ? t('Selling point: {text}', { text: payload.sellingPoint }) : '',
      payload.priceTag ? t('Offer badge: {text}', { text: payload.priceTag }) : '',
      t('Aspect ratio: {aspect}', { aspect: payload.aspect }),
      resolvedPrompt,
    ].filter(Boolean).join('\n');
    setHeroRecreateTarget(null);
    if (onCreate) {
      const modality = payload.template.createModality === 'video' ? 'video' : 'image';
      const references = payload.uploadedReference ? [payload.uploadedReference] : [];
      onCreate(
        mediaEditorDestination(modality === 'video' ? 'text-to-video' : 'text-to-image'),
        {
          modality,
          prompt: customLines,
          shotPreferences: { aspect: payload.aspect },
          references,
        },
      );
      return;
    }
    if (payload.template.skillId) {
      handleSkillSelect(payload.template.skillId);
    }
  };

  const applyTemplateStyleToComposer = useCallback((template: CuratedAdTemplate) => {
    setHeroRecreateTarget(null);
    setHeroStyleTemplate(template);
    setStyleAppliedSeq(prev => prev + 1);
    setStyleJustApplied(true);
    if (stylePulseTimerRef.current !== null) {
      window.clearTimeout(stylePulseTimerRef.current);
    }
    stylePulseTimerRef.current = window.setTimeout(() => {
      setStyleJustApplied(false);
      stylePulseTimerRef.current = null;
    }, 1600);
    hubScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(() => {
      heroInputRef.current?.focus();
    }, 220);
  }, []);

  const handleHeroUpgradeToKit = (_scenarioId: ScenarioId, payload: RecreateSinglePayload) => {
    applyTemplateStyleToComposer(payload.template);
  };

  const submitLabel = heroPhoto?.uploading || heroSubmitting
    ? t('Uploading…')
    : t(resolveHeroSubmitLabelKey(activeHeroChannel.id));

  return (
    <div className="om-ads-hub-shell" data-skill-detail-open={Boolean(activeSkillId) || undefined}>
      <main
        ref={hubScrollRef}
        className="om-explore om-ads-framer-hub"
        data-scenario-hub=""
        data-category={category ?? 'all'}
        data-active={active ? 'true' : 'false'}
        aria-label={t('Marketing Studio')}
      >
        <header className="om-fr-hero om-fr-hero--sume" data-track={verticalTrack} data-hero-case={activeHeroCaseId}>
          <div className="om-sume-ambient-stage" aria-hidden="true">
            <span className="om-sume-ambient-wash om-sume-ambient-wash--aqua" data-active={activeHeroCaseId === 'white-musk' ? 'true' : undefined} />
            <span className="om-sume-ambient-wash om-sume-ambient-wash--gold" data-active={activeHeroCaseId === 'bo-h100' ? 'true' : undefined} />
            <span className="om-sume-ambient-wash om-sume-ambient-wash--linen" data-active={activeHeroCaseId === 'atelier-nom-jacket' ? 'true' : undefined} />
          </div>
          {workflowsEnabled && !cloudGuest && (
            <div className="om-sume-topbar-float">
              <AdsHubCampaignMenu key={`hub-kits-${accountEpoch}`} active={active} onOpenScenario={onOpenScenario} />
            </div>
          )}
          <div className="om-fr-container om-sume-hero-inner">
            <AdsHeroKitStage active={active} onActiveCaseChange={setActiveHeroCaseId} />

            <div className="om-sume-headline om-sume-headline--kit">
              <h1 className="om-fr-hero-title">
                {t('Drop a product photo, get a full-channel marketing kit')}
              </h1>
            </div>

            <div className="om-sume-composer om-sume-composer--kit">
              <div
                className="om-fr-hero-command-bar om-sume-composer-panel"
                data-drag-over={heroDragOver ? 'true' : undefined}
                data-style-applied={styleJustApplied ? 'true' : undefined}
                onDragOver={handleHeroDragOver}
                onDragLeave={handleHeroDragLeave}
                onDrop={handleHeroDrop}
              >
                {(selectedProduct || heroPhoto || heroStyleTemplate) && (
                  <div className="om-sume-composer-top">
                    {(selectedProduct || heroPhoto) && (
                      <span className="om-sume-file-chip" data-product-chip={selectedProduct?.id ?? 'photo'}>
                        {heroPhoto ? (
                          <img
                            src={heroPhoto.previewUrl}
                            alt={selectedProduct?.name ?? heroPhoto.name}
                            className="om-sume-file-chip-thumb"
                            draggable={false}
                          />
                        ) : (
                          <RemixIcon name="box-3-line" size={14} aria-hidden="true" />
                        )}
                        <Button
                          variant="plain"
                          type="button"
                          className="om-sume-file-chip-name"
                          onClick={() => setProductDialogOpen(true)}
                        >
                          {selectedProduct?.name ?? heroPhoto?.name}
                          {selectedProduct && selectedProduct.images.length > 1
                            ? ` · ${t('{count} photos', { count: selectedProduct.images.length })}`
                            : ''}
                        </Button>
                        <Button
                          variant="plain"
                          type="button"
                          className="om-sume-file-chip-remove"
                          aria-label={t('Remove product photo')}
                          onClick={clearSelectedProduct}
                        >
                          <RemixIcon name="close-line" size={11} aria-hidden="true" />
                        </Button>
                      </span>
                    )}
                    {heroStyleTemplate && (
                      <span
                        key={`${heroStyleTemplate.id}-${styleAppliedSeq}`}
                        className="om-sume-file-chip om-sume-style-chip"
                        data-just-applied={styleJustApplied ? 'true' : undefined}
                      >
                        <img
                          src={heroStyleTemplate.poster}
                          alt={t(heroStyleTemplate.titleEn)}
                          className="om-sume-file-chip-thumb"
                          draggable={false}
                        />
                        <span className="om-sume-file-chip-name">
                          {t('Style · {title}', { title: t(heroStyleTemplate.titleEn) })}
                        </span>
                        {styleJustApplied && (
                          <RemixIcon name="check-line" size={12} className="om-sume-style-chip-check" aria-hidden="true" />
                        )}
                        <Button
                          variant="plain"
                          type="button"
                          className="om-sume-file-chip-remove"
                          aria-label={t('Remove style reference')}
                          onClick={() => {
                            setHeroStyleTemplate(null);
                            setStyleJustApplied(false);
                          }}
                        >
                          <RemixIcon name="close-line" size={11} aria-hidden="true" />
                        </Button>
                      </span>
                    )}
                  </div>
                )}

                <textarea
                  ref={heroInputRef}
                  rows={2}
                  className="om-sume-composer-input"
                  value={heroUrl}
                  aria-label={t('Product URL or campaign brief')}
                  placeholder={heroStyleTemplate
                    ? t('Style applied — paste a product URL or upload a product photo to generate…')
                    : t('Paste a product URL (Naver / Shopify / Amazon), or describe your product…')}
                  onChange={event => setHeroUrl(event.target.value)}
                  onPaste={handleHeroPaste}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void handleHeroStart();
                    }
                  }}
                />

                <div className="om-sume-composer-footer">
                  <div className="om-sume-composer-controls">
                    <Menu
                      presentation="panel"
                      align="start"
                      className="om-sume-select-menu om-sume-select-menu--rich"
                      aria-label={t('Select distribution channel')}
                      trigger={
                        <Button
                          variant="plain"
                          type="button"
                          className="om-sume-ghost-select"
                          data-hero-channel-select=""
                          aria-label={t('Select distribution channel')}
                        >
                          <span>{t(activeHeroChannel.triggerKey)}</span>
                          <RemixIcon name="arrow-down-s-line" size={13} className="om-sume-select-caret" aria-hidden="true" />
                        </Button>
                      }
                    >
                      {HERO_CHANNEL_OPTIONS.map((option, index) => (
                        <MenuItem
                          key={option.id}
                          className="om-sume-select-item"
                          data-selected={index === heroChannelIdx ? 'true' : undefined}
                          onClick={() => setHeroChannelIdx(index)}
                        >
                          <span className="om-sume-select-item-row">
                            <span className="om-sume-select-item-copy">
                              <strong>{t(option.labelKey)}</strong>
                              <small>{t(option.subKey)}</small>
                            </span>
                            {index === heroChannelIdx ? <RemixIcon name="check-line" size={13} aria-hidden="true" /> : null}
                          </span>
                        </MenuItem>
                      ))}
                    </Menu>

                    <Menu
                      presentation="panel"
                      align="start"
                      className="om-sume-select-menu om-sume-select-menu--rich"
                      aria-label={t('Switch visual style')}
                      trigger={
                        <Button
                          variant="plain"
                          type="button"
                          className="om-sume-ghost-select"
                          data-hero-style-select=""
                          aria-label={t('Switch visual style')}
                        >
                          <span>{t(activeHeroStyle.labelKey)}</span>
                          <RemixIcon name="arrow-down-s-line" size={13} className="om-sume-select-caret" aria-hidden="true" />
                        </Button>
                      }
                    >
                      {HERO_STYLE_OPTIONS.map((option, index) => (
                        <MenuItem
                          key={option.id}
                          className="om-sume-select-item"
                          data-selected={index === heroStyleIdx ? 'true' : undefined}
                          onClick={() => setHeroStyleIdx(index)}
                        >
                          <span className="om-sume-select-item-row">
                            <span className="om-sume-select-item-copy">
                              <strong>{t(option.labelKey)}</strong>
                              <small>{t(option.subKey)}</small>
                            </span>
                            {index === heroStyleIdx ? <RemixIcon name="check-line" size={13} aria-hidden="true" /> : null}
                          </span>
                        </MenuItem>
                      ))}
                    </Menu>
                  </div>

                  <div className="om-sume-composer-actions">
                    <Button
                      variant="plain"
                      type="button"
                      className="om-sume-tool-btn"
                      data-hero-product-trigger=""
                      data-filled={selectedProduct || heroPhoto ? 'true' : undefined}
                      aria-label={t('Product')}
                      onClick={() => setProductDialogOpen(true)}
                    >
                      <RemixIcon name={selectedProduct || heroPhoto ? 'box-3-line' : 'add-line'} size={14} aria-hidden="true" />
                      <span>{t('Product')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={heroSubmitting}
                      className="om-fr-hero-command-cta om-sume-submit-btn"
                      aria-label={submitLabel}
                      title={submitLabel}
                      onClick={() => void handleHeroStart()}
                    >
                      <RemixIcon
                        name={heroPhoto?.uploading || heroSubmitting ? 'loader-4-line' : 'arrow-up-line'}
                        size={16}
                        className="om-sume-submit-arrow"
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </header>

        <div className="om-fr-container om-fr-sections om-sume-sections">
          <section
            ref={templatesSectionRef}
            className="om-fr-section om-sume-templates-section"
            aria-labelledby="om-ads-templates-heading"
          >
            <div className="om-sume-templates-head">
              <div className="om-sume-templates-head-copy">
                <h2 id="om-ads-templates-heading" className="om-sume-templates-title">
                  {t('Marketing templates')}
                </h2>
                <p className="om-sume-templates-sub">
                  {t('Pick an image or short-video template to recreate in the same style')}
                </p>
              </div>
            </div>

            <AdsTemplateCollection
              templateDraft={draft?.template}
              root={hubScrollRef}
              active={active && !activeSkillId}
              activeSkillId={activeSkillId}
              onSelectSkill={id => handleSkillSelect(activeSkillId === id ? null : id)}
              onOpenScenario={id => onOpenScenario(id)}
              onApplyStyleTemplate={template => applyTemplateStyleToComposer(template)}
              onCreate={onCreate}
            />
          </section>
        </div>
      </main>

      {heroRecreateTarget && (
        <AdsTemplateRecreateDialog
          draft={draft?.template}
          template={heroRecreateTarget}
          onClose={() => setHeroRecreateTarget(null)}
          onCreateSingle={handleHeroCreateSingle}
          onUpgradeToKit={handleHeroUpgradeToKit}
          onOpenSkill={handleSkillSelect}
        />
      )}

      {activeSkillId && (
        <Suspense fallback={null}>
          <LazySkillsPage
            detailOnly
            studio={activeSkillStudio}
            skillId={activeSkillId}
            onSkillChange={handleSkillSelect}
            onCreate={onCreate}
            briefs={skillBriefs}
            hasProject={hasProject}
          />
        </Suspense>
      )}
      <StudioProductDialog
        open={productDialogOpen}
        onOpenChange={setProductDialogOpen}
        selected={selectedProduct}
        onSelect={handleSelectProduct}
        onDeleted={deletedId => {
          if (selectedProduct?.id === deletedId) clearSelectedProduct();
        }}
        toast={toast}
      />
      <StudioToastViewport {...toast} />
    </div>
  );
}
