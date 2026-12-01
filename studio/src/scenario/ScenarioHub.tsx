import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { ScenarioCategory, ScenarioId } from '../../../shared/scenarios';
import type { TechniqueStudio } from '../../../shared/studio-catalog';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { AssetDraft } from '../motion/AssetComposer';
import {
  creativeStudios,
  mediaEditorDestination,
  type StudioDestination,
} from '../motion/creativeStudios';
import type { SkillParameters } from '../motion/skillCatalog';
import { setAdsStudioSeed } from './adsStudioSeed';
import { reportAdsClick } from './adsTracking';
import { AdsTemplateCollection } from './AdsTemplateCollection';
import { AdsTemplateRecreateDialog, type RecreateSinglePayload } from './AdsTemplateRecreateDialog';
import { curatedAdArtwork, curatedAdTemplates, type CuratedAdTemplate } from './curatedAdTemplates';
import { curatedAdTemplatesExtra } from './curatedAdTemplatesExtra';
import { curatedConversionTemplates } from './curatedConversionTemplates';
import { flagshipSuiteTemplates } from './sTierAdTemplates';
import { scenarioCover } from './scenarioCovers';
import '../design/design.css';
import '../motion/sceneDiscovery.css';
import './scenario.css';

const LazySkillsPage = lazy(() =>
  import('../motion/SkillsPage').then(module => ({ default: module.SkillsPage })),
);

type HeroKitSpec = {
  id: ScenarioId;
  icon: string;
  hudTagEn: string;
  hudTagZh: string;
  hudMetaEn: string;
  hudMetaZh: string;
  titleEn: string;
  titleZh: string;
  pillEn: string;
  pillZh: string;
  posterId: string;
  fallbackPoster: string;
  subThumbs: readonly string[];
};

const HERO_KIT_SPECS: readonly HeroKitSpec[] = [
  {
    id: 'black-friday',
    icon: 'image-2-line',
    hudTagEn: 'E-COMMERCE KIT',
    hudTagZh: '电商卖货全案',
    hudMetaEn: 'SOLIS · 4 Assets',
    hudMetaZh: 'SOLIS · 全套 4 项',
    titleEn: 'E-commerce Promo Kit',
    titleZh: '电商卖货全案',
    pillEn: 'E-commerce Promo Kit',
    pillZh: '电商卖货全案',
    posterId: 'conv-offer-skincare',
    fallbackPoster: curatedAdArtwork.ambrePerfumeImg,
    subThumbs: ['suite-solis-page', 'suite-solis-film', 'curated-northline-bag'],
  },
  {
    id: 'ai-influencer',
    icon: 'voiceprint-line',
    hudTagEn: 'AI CREATOR UGC',
    hudTagZh: '达人口播带货',
    hudMetaEn: '9:16 Reels · Voice',
    hudMetaZh: '9:16 竖屏 · 口播',
    titleEn: 'AI Creator & UGC',
    titleZh: 'AI 达人口播',
    pillEn: 'AI Creator & UGC',
    pillZh: 'AI 达人口播',
    posterId: 'trend-mirror-lip-ugc',
    fallbackPoster: curatedAdArtwork.miaPodcastImg,
    subThumbs: ['trend-gym-bottle-ugc', 'trend-desk-pov-reel', 'curated-sola-ugc'],
  },
  {
    id: 'design-full-chain',
    icon: 'layout-2-line',
    hudTagEn: 'PRODUCT LAUNCH',
    hudTagZh: '新品首发官网',
    hudMetaEn: 'AURA PRO · DTC Web',
    hudMetaZh: 'AURA PRO · 落地页',
    titleEn: 'Product Launch Kit',
    titleZh: '新品官网发布',
    pillEn: 'Product Launch Kit',
    pillZh: '新品官网发布',
    posterId: 'suite-aura-page',
    fallbackPoster: curatedAdArtwork.lumenAudioImg,
    subThumbs: ['suite-aura-detail', 'suite-biome-page', 'suite-solis-page'],
  },
  {
    id: 'motion-full-chain',
    icon: 'film-line',
    hudTagEn: 'BRAND FILM',
    hudTagZh: '品牌动效短片',
    hudMetaEn: '20s Motion · BGM',
    hudMetaZh: '20s 成片 · 定制配乐',
    titleEn: 'Brand Story Film',
    titleZh: '品牌动效短片',
    pillEn: 'Brand Story Film',
    pillZh: '品牌动效短片',
    posterId: 'suite-aura-film',
    fallbackPoster: curatedAdArtwork.kineticSneakerImg,
    subThumbs: ['suite-solis-film', 'suite-biome-film', 'trend-glacier-sneaker'],
  },
  {
    id: 'gemini-4-neon',
    icon: 'code-s-slash-line',
    hudTagEn: 'CODE MOTION',
    hudTagZh: '交互代码动效',
    hudMetaEn: 'Live HTML · 15s Loop',
    hudMetaZh: '实时交互 · 15s 循环',
    titleEn: 'Interactive Code Motion',
    titleZh: '交互代码动效',
    pillEn: 'Interactive Code Motion',
    pillZh: '交互代码动效',
    posterId: 'trend-spatial-glass-ui',
    fallbackPoster: curatedAdArtwork.atelierGiftImg,
    subThumbs: ['trend-chrome-earbuds', 'suite-aura-detail', 'trend-cyber-sunglasses'],
  },
];

type WhyRatioKey = '16:9' | '1:1' | '3:4' | '9:16';
const WHY_RATIOS: readonly { id: WhyRatioKey; labelEn: string; labelZh: string; dim: string }[] = [
  { id: '16:9', labelEn: 'Store Hero', labelZh: '官网首屏', dim: '1920×1080' },
  { id: '1:1', labelEn: 'Feed Card', labelZh: '信息流方图', dim: '1080×1080' },
  { id: '3:4', labelEn: 'Social Post', labelZh: '小红书 / 详情', dim: '1200×1600' },
  { id: '9:16', labelEn: 'Short Reel', labelZh: '竖屏短视频', dim: '1080×1920' },
];

type HowStepSpec = {
  id: string;
  num: number;
  icon: string;
  shortEn: string;
  shortZh: string;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
};

const HOW_STEPS: readonly HowStepSpec[] = [
  {
    id: 'pick',
    num: 1,
    icon: 'flashlight-line',
    shortEn: 'Pick where it goes',
    shortZh: '选择投放位置',
    titleEn: "Pick where it's going",
    titleZh: '选择投放位置',
    descEn: 'E-commerce kit, DTC landing page, AI UGC reel, brand film, or code motion. Pick the placement, not the model.',
    descZh: '电商卖货、独立站页、达人口播、品牌短片或交互动效。选的是投放去处，不是模型参数。',
  },
  {
    id: 'fill',
    num: 2,
    icon: 'edit-line',
    shortEn: 'Fill in a few blanks',
    shortZh: '填几个空',
    titleEn: 'Fill in a few blanks',
    titleZh: '填几个空',
    descEn: 'Paste a store URL or drop in product name, angle, and offer—lighting and composition rules are already built into the kit.',
    descZh: '粘贴商品链接，或填品牌、产品、卖点各几个词——光影、构图与版式规则已经写在模板里。',
  },
  {
    id: 'generate',
    num: 3,
    icon: 'sparkling-line',
    shortEn: 'Generate',
    shortZh: '生成',
    titleEn: 'Generate',
    titleZh: '生成',
    descEn: 'Headlines and offer badges render cleanly with locked product packaging. One brand look, every ratio you need.',
    descZh: '卖点与优惠标精准入画，锁定商品包装与品牌光影。一套视觉，一次出齐全部所需比例。',
  },
  {
    id: 'ship',
    num: 4,
    icon: 'share-forward-line',
    shortEn: 'Ship it',
    shortZh: '发布',
    titleEn: 'Ship it',
    titleZh: '发布',
    descEn: 'Swap photos, tweak copy in-place, or export the full campaign bundle directly to your store and ad channels.',
    descZh: '随时换图改字微调，或整包导出直接发到独立站、电商详情页与社媒投放后台。',
  },
];

type DeliverableSpec = {
  id: string;
  scenarioId: ScenarioId;
  icon: string;
  titleEn: string;
  titleZh: string;
  captionEn: string;
  captionZh: string;
  posterId: string;
  fallbackPoster: string;
  fullWidth?: boolean;
};

const WHAT_DELIVERABLES: readonly DeliverableSpec[] = [
  {
    id: 'stills',
    scenarioId: 'black-friday',
    icon: 'image-2-line',
    titleEn: 'All-ratio studio hero & product stills',
    titleZh: '全渠道比例棚拍主图',
    captionEn: 'Product Stills',
    captionZh: '棚拍主图',
    posterId: 'conv-offer-skincare',
    fallbackPoster: curatedAdArtwork.ambrePerfumeImg,
  },
  {
    id: 'landing',
    scenarioId: 'design-full-chain',
    icon: 'layout-2-line',
    titleEn: 'Launch-ready DTC & promo landing pages',
    titleZh: '可直接发布的独立站与详情页',
    captionEn: 'Landing Page',
    captionZh: '独立站首屏',
    posterId: 'suite-aura-page',
    fallbackPoster: curatedAdArtwork.lumenAudioImg,
  },
  {
    id: 'film',
    scenarioId: 'motion-full-chain',
    icon: 'film-line',
    titleEn: 'Horizontal & vertical brand promo films',
    titleZh: '横版与竖版品牌质感短片',
    captionEn: 'Brand Film',
    captionZh: '品牌短片',
    posterId: 'suite-aura-film',
    fallbackPoster: curatedAdArtwork.kineticSneakerImg,
  },
  {
    id: 'ugc',
    scenarioId: 'ai-influencer',
    icon: 'voiceprint-line',
    titleEn: 'Natural-voice 9:16 AI creator UGC reels',
    titleZh: '自然口播 AI 达人 9:16 带货视频',
    captionEn: 'AI UGC Reel',
    captionZh: '达人口播',
    posterId: 'trend-mirror-lip-ugc',
    fallbackPoster: curatedAdArtwork.miaPodcastImg,
  },
  {
    id: 'motion',
    scenarioId: 'gemini-4-neon',
    icon: 'code-s-slash-line',
    titleEn: 'Social seeding kits & interactive code motion — offer cards, launch banners, 15s loops…',
    titleZh: '社媒种草图文与交互代码动效——优惠卡片、新品弹窗、信息流循环片……',
    captionEn: 'Code Motion',
    captionZh: '交互动效',
    posterId: 'trend-spatial-glass-ui',
    fallbackPoster: curatedAdArtwork.atelierGiftImg,
    fullWidth: true,
  },
];

function circularOffset(index: number, activeIndex: number, total: number): number {
  let diff = index - activeIndex;
  const half = Math.floor(total / 2);
  if (diff > half) diff -= total;
  if (diff < -half) diff += total;
  return diff;
}

export type ScenarioHubProps = {
  category: ScenarioCategory | null;
  active: boolean;
  onCategory(category: ScenarioCategory | null): void;
  onOpenScenario(id: ScenarioId, runId?: string): void;
  onExplore(): void;
  isMarketingRoute?: boolean;
  skillId?: string | null;
  onSkillChange?: (id: string | null) => void;
  onCreate?: (destination: StudioDestination, draft?: AssetDraft) => void;
  skillBriefs?: Map<string, SkillParameters>;
  hasProject?: boolean;
};

export function ScenarioHub({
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
  const isZh = locale.toLowerCase().startsWith('zh');
  const hubScrollRef = useRef<HTMLElement>(null);
  const templatesSectionRef = useRef<HTMLElement>(null);
  const howSectionRef = useRef<HTMLElement>(null);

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

  // Hero 5-card layered carousel state
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroHovered, setHeroHovered] = useState(false);

  // Section 2 multi-ratio crop spotlight state
  const [activeRatioIdx, setActiveRatioIdx] = useState(0);

  // Section 3 interactive 4-step workflow state
  const [howStepIdx, setHowStepIdx] = useState(0);
  const [howManual, setHowManual] = useState(false);
  const [howHovered, setHowHovered] = useState(false);
  const [howInView, setHowInView] = useState(false);
  const [howSelectedKitId, setHowSelectedKitId] = useState<ScenarioId>('black-friday');

  // Section 4 deliverable spotlight state
  const [activeWhatIdx, setActiveWhatIdx] = useState(0);

  const [heroRecreateTarget, setHeroRecreateTarget] = useState<CuratedAdTemplate | null>(null);

  // Sync hero card focus if category prop maps to a specific campaign focus
  useEffect(() => {
    if (category === 'campaign') setHeroIdx(0);
    else if (category === 'role') setHeroIdx(1);
  }, [category]);

  const templateById = useMemo(
    () =>
      new Map<string, CuratedAdTemplate>(
        [
          ...flagshipSuiteTemplates,
          ...curatedConversionTemplates,
          ...curatedAdTemplatesExtra,
          ...curatedAdTemplates,
        ].map(item => [item.id, item] as const),
      ),
    [],
  );

  const pic = useCallback(
    (id: string, fallback: string) => templateById.get(id)?.poster ?? fallback,
    [templateById],
  );

  // Gentle auto-rotation for Hero layered carousel (pauses on hover, modal, or reduced motion)
  useEffect(() => {
    if (!active || heroHovered || heroRecreateTarget) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setHeroIdx(prev => (prev + 1) % HERO_KIT_SPECS.length);
      }
    }, 5200);
    return () => window.clearInterval(id);
  }, [active, heroHovered, heroRecreateTarget]);

  // Subtle ratio crop animation in Section 2 ("Why")
  useEffect(() => {
    if (!active || heroRecreateTarget) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setActiveRatioIdx(prev => (prev + 1) % WHY_RATIOS.length);
      }
    }, 2800);
    return () => window.clearInterval(id);
  }, [active, heroRecreateTarget]);

  // Observe Section 3 visibility to auto-cycle the 4-step workflow preview
  useEffect(() => {
    const rootEl = hubScrollRef.current;
    const target = howSectionRef.current;
    if (!rootEl || !target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.target === target) setHowInView(entry.isIntersecting);
        }
      },
      { root: rootEl, threshold: 0.18 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active || !howInView || howHovered || howManual || heroRecreateTarget) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setHowStepIdx(prev => (prev + 1) % HOW_STEPS.length);
      }
    }, 3800);
    return () => window.clearInterval(id);
  }, [active, heroRecreateTarget, howHovered, howInView, howManual]);

  const activeHeroKit = HERO_KIT_SPECS[heroIdx] ?? HERO_KIT_SPECS[0];
  const activeHeroPoster =
    pic(activeHeroKit.posterId, activeHeroKit.fallbackPoster) || scenarioCover(activeHeroKit.id);
  const activeRatio = WHY_RATIOS[activeRatioIdx] ?? WHY_RATIOS[0];

  const stepHero = (direction: -1 | 1) => {
    setHeroIdx(prev => (prev + direction + HERO_KIT_SPECS.length) % HERO_KIT_SPECS.length);
  };

  const handleOpenKit = (scenarioId: ScenarioId, area: 'ads_hero' | 'ads_kits', position?: number) => {
    reportAdsClick(area, area === 'ads_hero' ? 'start_use' : 'open_scene', {
      sceneId: scenarioId,
      position,
    });
    onOpenScenario(scenarioId);
  };

  const handleHeroCreateSingle = (payload: RecreateSinglePayload) => {
    const basePrompt = isZh ? payload.template.promptZh : payload.template.promptEn;
    const customLines = [
      isZh ? `品牌 / 商品：${payload.brand}` : `Brand / Product: ${payload.brand}`,
      payload.sellingPoint
        ? isZh
          ? `核心卖点：${payload.sellingPoint}`
          : `Selling point: ${payload.sellingPoint}`
        : '',
      payload.priceTag
        ? isZh
          ? `价格/优惠标：${payload.priceTag}`
          : `Offer badge: ${payload.priceTag}`
        : '',
      isZh ? `输出比例：${payload.aspect}` : `Aspect ratio: ${payload.aspect}`,
      basePrompt,
    ]
      .filter(Boolean)
      .join('\n');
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

  const handleHeroUpgradeToKit = (scenarioId: ScenarioId, payload: RecreateSinglePayload) => {
    setAdsStudioSeed({
      targetScenarioId: scenarioId,
      brand: payload.brand,
      idea: payload.sellingPoint,
      salePrice: payload.priceTag || undefined,
      aspect: payload.aspect,
      sourceTemplateId: payload.template.id,
      sourceTemplateTitle: isZh ? payload.template.titleZh : payload.template.titleEn,
      sourceTemplatePoster: payload.template.poster,
      customProductPreview: payload.customProductPreview,
      uploadedReference: payload.uploadedReference,
    });
    setHeroRecreateTarget(null);
    onOpenScenario(scenarioId);
  };

  const whyMasterImg = pic('suite-solis-page', curatedAdArtwork.atelierGiftImg);
  const whyWideImg = pic('suite-solis-film', curatedAdArtwork.ambrePerfumeImg);
  const whySquareImg = pic('conv-offer-skincare', curatedAdArtwork.ambrePerfumeImg);
  const whyPortraitImg = pic('trend-glazed-serum', curatedAdArtwork.kazeTeaImg);

  return (
    <div className="om-ads-hub-shell" data-skill-detail-open={Boolean(activeSkillId) || undefined}>
      <main
        ref={hubScrollRef}
        className="om-explore om-ads-framer-hub om-rz-hub"
        data-scenario-hub=""
        data-category={category ?? 'all'}
        data-active={active ? 'true' : 'false'}
        aria-label="Ads Studio"
      >
        {/* SECTION 1 — HERO: Atmospheric Backdrop + 5-Card Layered Interactive Carousel + Centered Title & Single Primary CTA */}
        <header className="om-rz-hero">
          <div className="om-rz-hero-backdrop" aria-hidden="true">
            {activeHeroPoster && (
              <img
                key={activeHeroKit.id}
                src={activeHeroPoster}
                alt=""
                className="om-rz-hero-backdrop-img"
                draggable={false}
              />
            )}
            <div className="om-rz-hero-backdrop-aura" />
            <div className="om-rz-hero-backdrop-fade" />
          </div>

          <div
            className="om-rz-carousel"
            role="region"
            aria-label={isZh ? '广告工作室核心投放场景' : 'Ads Studio core placements'}
            onMouseEnter={() => setHeroHovered(true)}
            onMouseLeave={() => setHeroHovered(false)}
          >
            {HERO_KIT_SPECS.map((kit, idx) => {
              const offset = circularOffset(idx, heroIdx, HERO_KIT_SPECS.length);
              const isCenter = offset === 0;
              const poster = pic(kit.posterId, kit.fallbackPoster) || scenarioCover(kit.id);
              const thumbSrcs = kit.subThumbs.map(id => pic(id, kit.fallbackPoster));
              return (
                <div
                  key={kit.id}
                  className="om-rz-card"
                  data-slot={offset}
                  data-active={isCenter || undefined}
                  data-scenario-card={kit.id}
                  role="button"
                  tabIndex={isCenter || Math.abs(offset) === 1 ? 0 : -1}
                  aria-label={isZh ? kit.titleZh : kit.titleEn}
                  onClick={() => {
                    if (isCenter) {
                      handleOpenKit(kit.id, 'ads_hero', idx);
                    } else {
                      setHeroIdx(idx);
                    }
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      if (isCenter) {
                        handleOpenKit(kit.id, 'ads_hero', idx);
                      } else {
                        setHeroIdx(idx);
                      }
                    } else if (event.key === 'ArrowRight') {
                      event.preventDefault();
                      stepHero(1);
                    } else if (event.key === 'ArrowLeft') {
                      event.preventDefault();
                      stepHero(-1);
                    }
                  }}
                >
                  <img src={poster} alt="" className="om-rz-card-media" draggable={false} />
                  <div className="om-rz-card-glow" aria-hidden="true" />
                  <div className="om-rz-card-dim" aria-hidden="true" />

                  {/* Top HUD pills (mirrors Rezona center-card HUD) */}
                  <div className="om-rz-card-hud" aria-hidden="true">
                    <span className="om-rz-hud-pill">
                      <i className="om-rz-hud-dot" />
                      <span>{isZh ? kit.hudTagZh : kit.hudTagEn}</span>
                    </span>
                    <span className="om-rz-hud-pill om-rz-hud-pill--meta">
                      <i className="om-rz-hud-dot" />
                      <span>{isZh ? kit.hudMetaZh : kit.hudMetaEn}</span>
                    </span>
                  </div>

                  {/* Mini preview strip along bottom of center card */}
                  <div className="om-rz-card-strip" aria-hidden="true">
                    {thumbSrcs.map((src, thumbIdx) => (
                      <span key={thumbIdx} className="om-rz-card-mini">
                        <img src={src} alt="" draggable={false} />
                      </span>
                    ))}
                  </div>

                  {/* Bottom frosted glass pill */}
                  <div className="om-rz-card-pill">
                    <RemixIcon name={kit.icon} size={15} />
                    <span>{isZh ? kit.pillZh : kit.pillEn}</span>
                  </div>
                </div>
              );
            })}

            <IconButton
              type="button"
              variant="secondary"
              size="md"
              className="om-rz-arrow om-rz-arrow--left"
              aria-label={isZh ? '上一个场景' : 'Previous placement'}
              icon={<RemixIcon name="arrow-left-s-line" size={18} />}
              onClick={event => {
                stepHero(-1);
                event.currentTarget.blur();
              }}
            />
            <IconButton
              type="button"
              variant="secondary"
              size="md"
              className="om-rz-arrow om-rz-arrow--right"
              aria-label={isZh ? '下一个场景' : 'Next placement'}
              icon={<RemixIcon name="arrow-right-s-line" size={18} />}
              onClick={event => {
                stepHero(1);
                event.currentTarget.blur();
              }}
            />
          </div>

          <div className="om-rz-hero-copy">
            <h1 className="om-fr-hero-title om-rz-hero-title">
              {isZh ? '广告工作室' : 'Ads Studio'}
            </h1>
            <p className="om-rz-hero-sub">
              {isZh
                ? '从商品链接到全套可投放广告'
                : 'From product brief to full-stack ad campaigns'}
            </p>
            <div className="om-rz-hero-cta-row">
              <Button
                type="button"
                size="md"
                variant="primary"
                className="om-rz-hero-cta"
                onClick={() => handleOpenKit(activeHeroKit.id, 'ads_hero', heroIdx)}
              >
                {isZh ? '开始创作' : 'Start creating'}
              </Button>
            </div>
          </div>
        </header>

        <div className="om-rz-body">
          {/* SECTION 2 — WHY CHOOSE ADS STUDIO (2+1 Asymmetric Bento Left + Multi-Ratio Visual Stage Right) */}
          <section className="om-rz-section" aria-labelledby="om-rz-why-heading">
            <div className="om-rz-section-head">
              <h2 id="om-rz-why-heading" className="om-rz-section-title">
                {isZh ? '品牌与商家为什么选择广告工作室' : 'Why brands choose Ads Studio'}
              </h2>
              <p className="om-rz-section-sub">
                {isZh
                  ? '你的商品图与链接已就绪，整套投放素材不必从零开始。'
                  : "Your product link or photo is already ready—ad assets don't need to start from zero."}
              </p>
            </div>

            <div className="om-rz-why-row">
              <div className="om-rz-why-bento">
                <div className="om-rz-why-top">
                  <article className="om-rz-why-card">
                    <h3>{isZh ? '0 提示词门槛' : '0 Prompting'}</h3>
                    <p>
                      {isZh
                        ? '贴商品链接或传 1 张图，无需写复杂提示词，也不用反复调风格指南。'
                        : 'Paste a URL or drop one photo. No prompt engineering or style guide setup.'}
                    </p>
                  </article>
                  <article className="om-rz-why-card">
                    <h3>{isZh ? '5 种物料类型' : '5 Asset Formats'}</h3>
                    <p>
                      {isZh
                        ? '棚拍主图、独立站页、品牌短片、AI 口播与交互代码动效。'
                        : 'Studio stills, DTC pages, promo films, AI UGC reels, and code motion.'}
                    </p>
                  </article>
                </div>
                <article className="om-rz-why-card om-rz-why-card--wide">
                  <h3>{isZh ? '1 套视觉，全部尺寸' : '1 Brand Look, Every Size'}</h3>
                  <p>
                    {isZh
                      ? '一次生成锁定瓶身包装与光影，覆盖独立站、电商详情与信息流需要的每一种比例。'
                      : 'Generate once with locked packaging and lighting—sized for storefronts, feeds, and vertical reels.'}
                  </p>
                </article>
              </div>

              <div className="om-rz-why-visual" aria-label={isZh ? '一图延展全渠道比例预览' : 'Multi-ratio asset preview'}>
                <div className="om-rz-why-canvas">
                  {/* Top-left 16:9 card */}
                  <figure
                    className="om-rz-ratio-shot om-rz-ratio-shot--wide"
                    data-active={activeRatio.id === '16:9' || undefined}
                  >
                    <img src={whyWideImg} alt="" draggable={false} />
                    <figcaption>1920×1080</figcaption>
                  </figure>

                  {/* Top-center 1:1 card */}
                  <figure
                    className="om-rz-ratio-shot om-rz-ratio-shot--square"
                    data-active={activeRatio.id === '1:1' || undefined}
                  >
                    <img src={whySquareImg} alt="" draggable={false} />
                    <figcaption>1:1</figcaption>
                  </figure>

                  {/* Right 9:16 portrait card */}
                  <figure
                    className="om-rz-ratio-shot om-rz-ratio-shot--tall"
                    data-active={activeRatio.id === '9:16' || undefined}
                  >
                    <img src={whyPortraitImg} alt="" draggable={false} />
                    <figcaption>9:16</figcaption>
                  </figure>

                  {/* Master center composition with live animated smart-crop frame */}
                  <figure className="om-rz-ratio-master">
                    <img src={whyMasterImg} alt="" draggable={false} />
                    <div className="om-rz-crop-frame" data-ratio={activeRatio.id} aria-hidden="true">
                      <span className="om-rz-crop-badge">{activeRatio.dim}</span>
                    </div>
                  </figure>
                </div>

                <div className="om-rz-ratio-pills" role="group" aria-label={isZh ? '切换投放比例' : 'Preview ratio'}>
                  {WHY_RATIOS.map((ratio, idx) => (
                    <Button
                      key={ratio.id}
                      type="button"
                      variant="plain"
                      size="sm"
                      className="om-rz-ratio-pill"
                      aria-pressed={activeRatioIdx === idx}
                      onClick={() => setActiveRatioIdx(idx)}
                    >
                      <span>{ratio.id}</span>
                      <span className="om-rz-ratio-pill-label">
                        {isZh ? ratio.labelZh : ratio.labelEn}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* SECTION 3 — HOW IT WORKS (Interactive 4-Step Live Stage Left + 4 Vertical Icon Steps Right) */}
          <section
            ref={howSectionRef}
            id="ads-how-it-works"
            className="om-rz-section"
            aria-labelledby="om-rz-how-heading"
          >
            <div className="om-rz-section-head">
              <h2 id="om-rz-how-heading" className="om-rz-section-title">
                {isZh ? '如何使用' : 'How it works'}
              </h2>
              <p className="om-rz-section-sub">
                {isZh ? '四步完成。不写提示词，不查尺寸。' : 'Four steps. No prompt wrestling, no dimension hunting.'}
              </p>
            </div>

            <div
              className="om-rz-how-row"
              onMouseEnter={() => setHowHovered(true)}
              onMouseLeave={() => setHowHovered(false)}
            >
              {/* Left: Live 4-step interactive product preview card */}
              <div className="om-rz-how-stage">
                <div className="om-rz-how-frame">
                  <div className="om-rz-how-stepper" role="tablist" aria-label={isZh ? '工作流步骤预览' : 'Workflow preview steps'}>
                    {HOW_STEPS.map((step, idx) => (
                      <Button
                        key={step.id}
                        type="button"
                        variant="plain"
                        role="tab"
                        aria-selected={howStepIdx === idx}
                        className="om-rz-how-step-chip"
                        onClick={() => {
                          setHowStepIdx(idx);
                          setHowManual(true);
                        }}
                      >
                        <span className="om-rz-step-num">{step.num}</span>
                        <span className="om-rz-step-short">{isZh ? step.shortZh : step.shortEn}</span>
                      </Button>
                    ))}
                  </div>

                  <div key={howStepIdx} className="om-rz-how-canvas">
                    {howStepIdx === 0 && (
                      <div className="om-rz-mock-pick">
                        <div className="om-rz-mock-pills">
                          {HERO_KIT_SPECS.map(kit => (
                            <Button
                              key={kit.id}
                              type="button"
                              variant="plain"
                              className="om-rz-mock-pill"
                              aria-pressed={howSelectedKitId === kit.id}
                              onClick={() => setHowSelectedKitId(kit.id)}
                            >
                              {isZh ? kit.pillZh : kit.pillEn}
                            </Button>
                          ))}
                        </div>
                        <Button
                          type="button"
                          variant="primary"
                          size="md"
                          className="om-rz-mock-cta"
                          onClick={() => {
                            setHowStepIdx(1);
                            setHowManual(true);
                          }}
                        >
                          {isZh ? '下一步 · 填写商品信息' : 'Continue'}
                        </Button>
                      </div>
                    )}

                    {howStepIdx === 1 && (
                      <div className="om-rz-mock-form">
                        <div className="om-rz-mock-row">
                          <span className="om-rz-mock-label">{isZh ? '品牌名称' : 'Brand'}</span>
                          <span className="om-rz-mock-field">SOLIS BOTANICALS</span>
                        </div>
                        <div className="om-rz-mock-row">
                          <span className="om-rz-mock-label">{isZh ? '核心商品' : 'Product'}</span>
                          <span className="om-rz-mock-field">
                            {isZh ? '鎏金多肽精华套装' : 'Glow Peptide Serum Duo'}
                          </span>
                        </div>
                        <div className="om-rz-mock-row">
                          <span className="om-rz-mock-label">{isZh ? '视觉氛围' : 'Visual Mood'}</span>
                          <span className="om-rz-mock-field">
                            {isZh ? '暖米洞石自然日光 · 大牌棚拍' : 'Sunlit travertine studio light'}
                          </span>
                        </div>
                        <div className="om-rz-mock-row">
                          <span className="om-rz-mock-label">{isZh ? '促销利益点' : 'Offer'}</span>
                          <span className="om-rz-mock-field om-rz-mock-field--caret">
                            {isZh ? '新品首发买正装赠中样' : '20% OFF Launch Bundle'}
                          </span>
                        </div>
                        <div className="om-rz-mock-form-foot">
                          <Button
                            type="button"
                            variant="primary"
                            size="md"
                            className="om-rz-mock-cta"
                            onClick={() => handleOpenKit(howSelectedKitId, 'ads_kits')}
                          >
                            {isZh ? '立即生成全套' : 'Generate'}
                          </Button>
                        </div>
                      </div>
                    )}

                    {howStepIdx === 2 && (
                      <div className="om-rz-mock-gen">
                        <div className="om-rz-mock-gen-grid">
                          <figure className="om-rz-mock-gen-card">
                            <img src={whySquareImg} alt="" draggable={false} />
                            <figcaption>{isZh ? '3:4 主视觉' : '3:4 Hero'}</figcaption>
                          </figure>
                          <figure className="om-rz-mock-gen-card">
                            <img src={whyMasterImg} alt="" draggable={false} />
                            <figcaption>{isZh ? '16:9 官网首屏' : '16:9 DTC Page'}</figcaption>
                          </figure>
                          <figure className="om-rz-mock-gen-card">
                            <img src={whyWideImg} alt="" draggable={false} />
                            <figcaption>{isZh ? '30s 品牌短片' : '30s Film'}</figcaption>
                          </figure>
                        </div>
                        <div className="om-rz-mock-gen-status">
                          <RemixIcon name="check-line" size={14} />
                          <span>
                            {isZh
                              ? '已锁定 SOLIS 包装与暖石光影 · 同步生成 4 种比例'
                              : 'Packaging & lighting locked · 4 aspect ratios ready'}
                          </span>
                        </div>
                      </div>
                    )}

                    {howStepIdx === 3 && (
                      <div className="om-rz-mock-ship">
                        <div className="om-rz-mock-channels">
                          {[
                            { labelZh: 'Shopify / 独立站首屏', labelEn: 'Shopify / DTC Storefront', spec: '16:9 · HTML' },
                            { labelZh: 'TikTok / 抖音竖屏带货', labelEn: 'TikTok / Reels Ad', spec: '9:16 · MP4' },
                            { labelZh: '小红书 / Instagram 种草', labelEn: 'IG / Xiaohongshu Feed', spec: '3:4 · PNG' },
                          ].map(item => (
                            <div key={item.spec} className="om-rz-mock-channel-row">
                              <span className="om-rz-mock-channel-check">
                                <RemixIcon name="check-line" size={13} />
                              </span>
                              <span className="om-rz-mock-channel-name">
                                {isZh ? item.labelZh : item.labelEn}
                              </span>
                              <span className="om-rz-mock-channel-spec">{item.spec}</span>
                            </div>
                          ))}
                        </div>
                        <Button
                          type="button"
                          variant="primary"
                          size="md"
                          className="om-rz-mock-cta"
                          onClick={() => handleOpenKit(howSelectedKitId, 'ads_kits')}
                        >
                          {isZh ? '进入工作台开始制作' : 'Open Ads Workbench'}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: 4 vertical icon-tile steps */}
              <ol className="om-rz-how-steps">
                {HOW_STEPS.map((step, idx) => (
                  <li key={step.id} className="om-rz-how-step-li">
                    <Button
                      type="button"
                      variant="plain"
                      className="om-rz-how-step-btn"
                      data-active={howStepIdx === idx || undefined}
                      onMouseEnter={() => {
                        setHowStepIdx(idx);
                      }}
                      onClick={() => {
                        setHowStepIdx(idx);
                        setHowManual(true);
                      }}
                    >
                      <span className="om-rz-icon-tile" aria-hidden="true">
                        <RemixIcon name={step.icon} size={22} />
                      </span>
                      <span className="om-rz-how-step-copy">
                        <h3>{isZh ? step.titleZh : step.titleEn}</h3>
                        <p>{isZh ? step.descZh : step.descEn}</p>
                      </span>
                    </Button>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          {/* SECTION 4 — WHAT YOU'LL GET (2x2+1 Feature Grid Left + Layered 5-Asset Stage Right) */}
          <section className="om-rz-section" aria-labelledby="om-rz-what-heading">
            <div className="om-rz-section-head">
              <h2 id="om-rz-what-heading" className="om-rz-section-title">
                {isZh ? '你将获得' : "What you'll get"}
              </h2>
              <p className="om-rz-section-sub">
                {isZh
                  ? '五种物料类型，覆盖每一项商业投放规格。'
                  : 'Five commercial asset types, covering every placement spec.'}
              </p>
            </div>

            <div className="om-rz-what-row">
              <div className="om-rz-what-left">
                <div className="om-rz-what-grid">
                  {WHAT_DELIVERABLES.filter(item => !item.fullWidth).map((item, idx) => (
                    <Button
                      key={item.id}
                      type="button"
                      variant="plain"
                      className="om-rz-what-item"
                      data-active={activeWhatIdx === idx || undefined}
                      onMouseEnter={() => setActiveWhatIdx(idx)}
                      onFocus={() => setActiveWhatIdx(idx)}
                      onClick={() => handleOpenKit(item.scenarioId, 'ads_kits', idx)}
                    >
                      <span className="om-rz-icon-tile om-rz-icon-tile--lg" aria-hidden="true">
                        <RemixIcon name={item.icon} size={22} />
                      </span>
                      <span className="om-rz-what-label">
                        {isZh ? item.titleZh : item.titleEn}
                      </span>
                    </Button>
                  ))}
                </div>

                {WHAT_DELIVERABLES.filter(item => item.fullWidth).map(item => {
                  const fullIdx = WHAT_DELIVERABLES.length - 1;
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant="plain"
                      className="om-rz-what-item om-rz-what-item--wide"
                      data-active={activeWhatIdx === fullIdx || undefined}
                      onMouseEnter={() => setActiveWhatIdx(fullIdx)}
                      onFocus={() => setActiveWhatIdx(fullIdx)}
                      onClick={() => handleOpenKit(item.scenarioId, 'ads_kits', fullIdx)}
                    >
                      <span className="om-rz-icon-tile om-rz-icon-tile--lg" aria-hidden="true">
                        <RemixIcon name={item.icon} size={22} />
                      </span>
                      <span className="om-rz-what-label">
                        {isZh ? item.titleZh : item.titleEn}
                      </span>
                    </Button>
                  );
                })}
              </div>

              <div className="om-rz-what-stage" aria-label={isZh ? '五类交付物料展示' : 'Five deliverable previews'}>
                <div className="om-rz-what-fan">
                  {WHAT_DELIVERABLES.map((item, idx) => {
                    const poster = pic(item.posterId, item.fallbackPoster);
                    const isSpotlit = activeWhatIdx === idx;
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        variant="plain"
                        className="om-rz-what-card"
                        data-slot={idx}
                        data-active={isSpotlit || undefined}
                        onMouseEnter={() => setActiveWhatIdx(idx)}
                        onClick={() => handleOpenKit(item.scenarioId, 'ads_kits', idx)}
                      >
                        <span className="om-rz-what-card-media">
                          <img src={poster} alt="" draggable={false} />
                        </span>
                        <span className="om-rz-what-card-caption">
                          {isZh ? item.captionZh : item.captionEn}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* SECTION 5 — CURATED AD TEMPLATES (110+ Commercial Templates & 1-Click Recreate) */}
          <section
            ref={templatesSectionRef}
            className="om-rz-section om-rz-section--templates"
            aria-labelledby="om-ads-templates-heading"
          >
            <div className="om-rz-section-head">
              <h2 id="om-ads-templates-heading" className="om-rz-section-title">
                {isZh ? '精选广告模板，单张快试或扩全套' : 'Curated ad templates — try one or build the kit'}
              </h2>
              <p className="om-rz-section-sub">
                {isZh
                  ? '选一张顺眼的商业样片 10 秒换图做同款，满意再一键扩展为同系列整套投放物料。'
                  : 'Pick any proven commercial creative to swap in your product in seconds, or expand into a full campaign kit.'}
              </p>
            </div>

            <AdsTemplateCollection
              root={hubScrollRef}
              active={active && !activeSkillId}
              activeSkillId={activeSkillId}
              onSelectSkill={id => handleSkillSelect(activeSkillId === id ? null : id)}
              onOpenScenario={id => onOpenScenario(id)}
              onCreate={onCreate}
            />
          </section>
        </div>
      </main>

      {heroRecreateTarget && (
        <AdsTemplateRecreateDialog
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
    </div>
  );
}
