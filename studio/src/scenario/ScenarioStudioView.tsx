import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { Button } from 'open-design-ui/button';
import type { ScenarioBriefField, ScenarioDefinition, ScenarioStepDefinition } from '../../../shared/scenarios';
import type { PoolItem, PoolRef, ScenarioBundleReceipt, ScenarioRun, ScenarioStepState } from '../../../shared/scenario-runs';
import { FieldInput } from '../components/ui/FormField';
import type { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { uploadLibraryAsset } from '../motion/assetClient';
import type { PoolExportOptions } from './AssetPoolPanel';
import { assetMediaUrl } from '../../../shared/asset-library';
import { scenarioStudio, studioDeliverables } from './scenarioStudios';
import {
  buildCampaignBoardCards,
  parseQuickProductUrl,
  quickUrlSamples,
  resolveCampaignIdentity,
  sellingAngles,
  type CampaignCreativeCard,
  type CampaignCreativeKind,
} from './studioShowcaseData';
import type { ScenarioRunApi } from './stepContract';
import { briefPresetsFor } from './steps/briefPresets';
import { PoolItemPreviewDialog, PoolThumb } from './PoolItemPreview';
import { SocialPlatformGlyph } from './steps/SocialPlatformGlyph';
import { productBrief, readProducts, studioUsesProduct, type StudioProduct } from './productLibrary';
import { StudioProductPicker } from './StudioProductPicker';
import {
  consumeAdsStudioSeed,
  readRunVisualSeed,
  saveRunVisualSeed,
  type PersistedVisualSeed,
} from './adsStudioSeed';
import {
  reportAdsClick,
  reportAdsReferenceUpload,
} from './adsTracking';

const AUTOSAVE_DELAY_MS = 800;
const hiddenStudioPresets = new Set(['bf-keyboard', 'design-saas', 'motion-reel', 'gemini-3d', 'inf-review']);
const productFieldIds = new Set(['productName', 'productDescription', 'pageUrl']);
const HANDOFF_POLL_MS = 8000;
const HANDOFF_POLL_LIMIT_MS = 15 * 60 * 1000;

type DeliverableState = 'waiting' | 'making' | 'ready' | 'failed' | 'skipped';

export type ScenarioStudioViewProps = {
  scenario: ScenarioDefinition;
  run: ScenarioRun | null;
  api: ScenarioRunApi;
  toast: Pick<ReturnType<typeof useToast>, 'showToast'>;
  poolItems: PoolItem[];
  onAddPoolItems(items: { ref: PoolRef; label?: string; tags?: string[]; stepId?: string | null; source: PoolItem['source'] }[]): Promise<string[]>;
  onRemovePoolItem(poolItemId: string): Promise<void>;
  onRegisterFlush?(flush: (() => Promise<boolean>) | null): void;
  onOpenDesignProject(id: string): void;
  onOpenMotionProject(id: string): Promise<boolean>;
  onCopyAgentPrompt(customPrompt?: string): Promise<boolean>;
  onRunInSuperAgent?(idea?: string): Promise<{ chatId: string; runId: string | null } | null>;
  onOpenAgentChat?(chatId: string): void;
  onExportBundle(options?: PoolExportOptions): Promise<ScenarioBundleReceipt | null>;
  exportingBundle: boolean;
  onSwitchToManual?: () => void;
  onOpenStepInManual?: (stepId: string) => void;
  onOpenMcp(example?: string): void;
};

function briefText(brief: Record<string, string | string[]> | undefined, id: string) {
  const value = brief?.[id];
  return typeof value === 'string' ? value : '';
}

export function studioInputFields(scenario: ScenarioDefinition): ScenarioBriefField[] {
  return scenario.briefFields.filter(field => field.id !== 'idea' && field.required);
}

function latestIteration(state: ScenarioStepState | undefined) {
  if (!state?.iterations.length) return undefined;
  return state.iterations.find(iteration => iteration.id === state.activeIterationId) ?? state.iterations[state.iterations.length - 1];
}

export function deliverableState(state: ScenarioStepState | undefined): DeliverableState {
  if (state?.status === 'skipped') return 'skipped';
  const iteration = latestIteration(state);
  if (iteration?.job && (iteration.job.state === 'queued' || iteration.job.state === 'running')) return 'making';
  if (iteration?.job?.state === 'failed') return 'failed';
  if (state?.status === 'done' || (iteration && iteration.outputs.length > 0)) return 'ready';
  if (state?.status === 'in-progress') return 'making';
  return 'waiting';
}

type AgentTask = { chatId: string; runId: string | null; state: 'idle' | 'running' | 'waiting' | 'failed' | 'cancelled' };
const AGENT_POLL_MS = 4000;
const AGENT_TASK_KEY = 'om-studio-agent-task:';
const AGENT_TASK_STATES: readonly AgentTask['state'][] = ['idle', 'running', 'waiting', 'failed', 'cancelled'];
const agentTaskMessages: Record<AgentTask['state'], string> = {
  running: 'Super Agent is making the kit in the background. Each output appears here as soon as it is ready.',
  waiting: 'Super Agent is waiting for you to approve a step.',
  idle: 'Super Agent finished making the kit.',
  failed: 'Super Agent stopped before the kit was finished.',
  cancelled: 'Super Agent stopped before the kit was finished.',
};

export function readAgentTask(runId: string | undefined | null): AgentTask | null {
  if (!runId) return null;
  try {
    const raw = window.localStorage.getItem(AGENT_TASK_KEY + runId);
    if (raw === null) return null;
    const value = JSON.parse(raw);
    if (value && typeof value.chatId === 'string' && AGENT_TASK_STATES.includes(value.state)) {
      return { chatId: value.chatId, runId, state: value.state };
    }
    window.localStorage.removeItem(AGENT_TASK_KEY + runId);
    return null;
  } catch {
    return null;
  }
}

function writeAgentTask(runId: string | null, task: AgentTask): void {
  if (!runId) return;
  try { window.localStorage.setItem(AGENT_TASK_KEY + runId, JSON.stringify(task)); } catch { /* ignore */ }
}

export const restoredStatus = (state: ScenarioStepState | undefined): ScenarioStepState['status'] =>
  latestIteration(state)?.outputs.length ? 'done' : 'todo';

function stepOutputs(step: ScenarioStepDefinition, state: ScenarioStepState | undefined, run: ScenarioRun | null, poolById: Map<string, PoolItem>) {
  const seen = new Set<string>();
  const items: PoolItem[] = [];
  const add = (item: PoolItem | undefined) => { if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); } };
  for (const iteration of [...(state?.iterations ?? [])].reverse()) {
    for (const output of iteration.outputs) if (output.type === 'pool') add(poolById.get(output.poolItemId));
  }
  for (const item of run?.pool ?? []) if (item.stepId === step.id) add(item);
  const iteration = latestIteration(state);
  const posts = iteration?.outputs.flatMap(output => output.type === 'social' ? output.posts : []) ?? [];
  const scripts = iteration?.outputs.flatMap(output => output.type === 'script' ? [output.text] : []) ?? [];
  const domestic = new Set(['xiaohongshu', 'douyin', 'weibo', 'bilibili', 'wechat']);
  const ordered = posts.map((post, index) => ({ post, index }))
    .sort((a, b) => Number(domestic.has(a.post.platform)) - Number(domestic.has(b.post.platform)) || a.index - b.index)
    .map(entry => entry.post);
  const shown = ordered.length ? items.filter(item => item.kind !== 'text') : items;
  return { items: shown, posts: ordered, scripts: ordered.length ? [] : scripts };
}

/** Curated luxury editorial material tones matching OpenDesign's visual system. */
const BRAND_PRESET_PALETTES: readonly { primary: string; en: string; zh: string }[] = [
  { primary: 'var(--motion-strong)', en: 'Editorial Ivory & Obsidian', zh: '极简象牙白与曜石黑' },
  { primary: 'oklch(0.9 0.06 58)', en: 'Warm Silk Cream', zh: '暖米丝绸色调' },
  { primary: 'oklch(0.67 0.09 54)', en: 'Cognac Leather', zh: '焦糖暖棕色调' },
  { primary: 'oklch(0.71 0.03 256)', en: 'Architectural Slate', zh: '冷调建筑灰蓝' },
  { primary: 'oklch(0.68 0.21 37)', en: 'Ember Vermilion Accent', zh: '炽橙高对比促单色调' },
];

const KIND_LABELS: Record<CampaignCreativeKind, { en: string; zh: string; icon: string }> = {
  image: { en: 'Product Shots', zh: '商品主图', icon: 'image-line' },
  page: { en: 'Web Page', zh: '独立站页', icon: 'layout-2-line' },
  video: { en: 'Video Ads', zh: '带货大片', icon: 'movie-line' },
  audio: { en: 'Audio', zh: '配音 / 配乐', icon: 'music-2-line' },
  social: { en: 'Social Posts', zh: '社媒投放帖', icon: 'chat-1-line' },
};

export function ScenarioStudioView({
  scenario,
  run,
  api,
  toast,
  poolItems,
  onAddPoolItems,
  onRemovePoolItem,
  onRegisterFlush,
  onOpenDesignProject,
  onOpenMotionProject,
  onCopyAgentPrompt,
  onRunInSuperAgent,
  onOpenAgentChat,
  onExportBundle: _onExportBundle,
  exportingBundle: _exportingBundle,
  onOpenMcp,
}: ScenarioStudioViewProps) {
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith('zh');
  const studio = scenarioStudio(scenario.id);
  const inputFields = useMemo(() => studioInputFields(scenario), [scenario]);
  const deliverables = useMemo(() => studioDeliverables(scenario), [scenario]);
  const presets = useMemo(() => briefPresetsFor(scenario.id, locale).filter(preset => !hiddenStudioPresets.has(preset.id)), [scenario.id, locale]);
  const poolById = useMemo(() => new Map(poolItems.map(item => [item.id, item])), [poolItems]);
  const references = useMemo(() => poolItems.filter(item => item.stepId === null && !item.tags.includes('product') && (item.source === 'upload' || item.source === 'workspace')), [poolItems]);
  const briefFieldIds = useMemo(() => new Set(scenario.briefFields.map(field => field.id)), [scenario]);
  const usesProduct = studioUsesProduct(briefFieldIds);
  const urlSamples = quickUrlSamples[scenario.id] ?? [];

  const productFor = (brief: Record<string, string | string[]> | undefined) => {
    const name = briefText(brief, 'productName');
    return name ? readProducts().find(product => product.name === name) ?? null : null;
  };
  const [product, setProduct] = useState<StudioProduct | null>(() => usesProduct ? productFor(run?.brief) : null);

  const fieldIds = useMemo(() => {
    const extra = ['salePrice', 'originalPrice', 'promoCode', 'discountPercent', 'cta', 'tone', 'visualStyle', 'voiceStyle', 'codeStyle', 'aspect', 'pageUrl', 'brandName']
      .filter(id => briefFieldIds.has(id));
    return Array.from(new Set(['idea', ...inputFields.map(field => field.id), ...extra]));
  }, [briefFieldIds, inputFields]);

  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fieldIds.map(id => [id, briefText(run?.brief, id)])));
  const [selectedStyleId, setSelectedStyleId] = useState<string>(() => studio.styleOptions[0]?.id ?? '');
  const [quickUrl, setQuickUrl] = useState(() => briefText(run?.brief, 'pageUrl'));

  // Ads Studio State: Brand accent, Format Filter & Real Output Preview
  const [brandAccent, setBrandAccent] = useState<string>(BRAND_PRESET_PALETTES[0].primary);
  const [activeKindFilter, setActiveKindFilter] = useState<'all' | CampaignCreativeKind>('all');
  const [openRailStep, setOpenRailStep] = useState<1 | 2 | 3>(1);
  const [sourceMode, setSourceMode] = useState<'upload' | 'url'>(() => (usesProduct ? 'upload' : 'url'));
  const [showOfferFields, setShowOfferFields] = useState(false);
  const [lightboxCard, setLightboxCard] = useState<CampaignCreativeCard | null>(null);
  const [previewPoolItem, setPreviewPoolItem] = useState<PoolItem | null>(null);
  const [seedNotice, setSeedNotice] = useState<{ title: string; poster?: string } | null>(null);
  const [visualSeed, setVisualSeed] = useState<PersistedVisualSeed | null>(() =>
    readRunVisualSeed(scenario.id),
  );

  const dirty = useRef(new Set<string>());
  const latest = useRef(values);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [making, setMaking] = useState(false);
  const [handedOffAt, setHandedOffAt] = useState<number | null>(null);
  const [agentTask, setAgentTask] = useState<AgentTask | null>(() => readAgentTask(run?.id));
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const selectRailStep = (next: 1 | 2 | 3) => {
    setOpenRailStep(next);
    reportAdsClick('ads_workbench', 'select_chapter', {
      sceneId: scenario.id,
      chapterIndex: next,
    });
  };

  useEffect(() => {
    setBrandAccent(BRAND_PRESET_PALETTES[0].primary);
    setOpenRailStep(1);
    setActiveKindFilter('all');

    const seed = consumeAdsStudioSeed(scenario.id);
    if (!seed) {
      setSeedNotice(null);
      setVisualSeed(readRunVisualSeed(scenario.id));
      return;
    }

    const patch: Record<string, string> = {};
    if (seed.url) {
      setQuickUrl(seed.url);
      setSourceMode('url');
      const parsed = parseQuickProductUrl(seed.url, scenario.id, isZh);
      if (parsed) Object.assign(patch, parsed.patch);
    } else {
      setSourceMode(usesProduct ? 'upload' : 'url');
    }
    setShowOfferFields(false);
    if (seed.brand) {
      if (briefFieldIds.has('productName')) patch.productName = seed.brand;
      if (briefFieldIds.has('brandName')) patch.brandName = seed.brand;
      if (briefFieldIds.has('personaName')) patch.personaName = seed.brand;
    }
    if (seed.idea) {
      if (briefFieldIds.has('idea')) patch.idea = seed.idea;
      else if (briefFieldIds.has('productDescription')) patch.productDescription = seed.idea;
    }
    if (seed.salePrice && briefFieldIds.has('salePrice')) patch.salePrice = seed.salePrice;
    if (seed.originalPrice && briefFieldIds.has('originalPrice')) patch.originalPrice = seed.originalPrice;
    if (seed.promoCode && briefFieldIds.has('promoCode')) patch.promoCode = seed.promoCode;

    if (Object.keys(patch).length > 0) {
      update(patch);
    }
    if (seed.uploadedReference) {
      const { reference, name } = seed.uploadedReference;
      void (async () => {
        try {
          const ensured = await api.ensureRun();
          const alreadyInPool = ensured.pool.some(
            item => item.ref.type === 'asset' && item.ref.assetId === reference.assetId && item.ref.versionId === reference.versionId,
          );
          if (!alreadyInPool) {
            await onAddPoolItems([
              {
                ref: { type: 'asset', assetId: reference.assetId, versionId: reference.versionId },
                label: name,
                tags: ['product'],
                stepId: null,
                source: 'upload',
              },
            ]);
          }
        } catch {
          // Ignore if run creation fails on mount; user can still upload manually
        }
      })();
    }
    const nextVisual: PersistedVisualSeed | null =
      seed.sourceTemplatePoster || seed.sourceTemplateId || seed.customProductPreview
        ? {
            sourceTemplateId: seed.sourceTemplateId,
            sourceTemplateTitle: seed.sourceTemplateTitle,
            sourceTemplatePoster: seed.sourceTemplatePoster,
            customProductPreview: seed.customProductPreview,
            brand: seed.brand,
          }
        : null;
    setVisualSeed(nextVisual);
    saveRunVisualSeed(scenario.id, nextVisual);
    setSeedNotice({
      title: seed.sourceTemplateTitle
        ? (isZh
          ? `已带入「${seed.sourceTemplateTitle}」`
          : `From "${seed.sourceTemplateTitle}"`)
        : (isZh
          ? '已带入你的商品信息'
          : 'Brief pre-filled'),
      poster: seed.sourceTemplatePoster,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.id]);

  const runIdRef = useRef(run?.id ?? null);
  useEffect(() => {
    const previous = runIdRef.current;
    runIdRef.current = run?.id ?? null;
    if (!previous || !run || previous === run.id) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    dirty.current.clear();
    const reset = Object.fromEntries(fieldIds.map(id => [id, briefText(run.brief, id)]));
    latest.current = reset;
    setValues(reset);
    setHandedOffAt(null);
    setAgentTask(readAgentTask(run.id));
    if (usesProduct) setProduct(productFor(run.brief));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldIds, run]);

  useEffect(() => {
    setValues(previous => {
      const next = { ...previous };
      for (const id of fieldIds) if (!dirty.current.has(id) && run?.brief?.[id] !== undefined) next[id] = briefText(run.brief, id);
      latest.current = next;
      return next;
    });
  }, [fieldIds, run?.brief]);

  const pendingSave = useRef<Promise<boolean> | null>(null);
  const flush = useCallback((): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (pendingSave.current) return pendingSave.current.then(ok => (ok && dirty.current.size ? flushRef.current() : ok));
    if (!dirty.current.size) return Promise.resolve(true);
    const save = async () => {
      try {
        while (dirty.current.size) {
          const patch = Object.fromEntries([...dirty.current].map(id => [id, latest.current[id] ?? '']));
          await api.mutate('studio-brief', 'update_brief', { brief: patch });
          for (const id of Object.keys(patch)) if (latest.current[id] === patch[id]) dirty.current.delete(id);
        }
        return true;
      } catch {
        return false;
      }
    };
    pendingSave.current = save().finally(() => { pendingSave.current = null; });
    return pendingSave.current;
  }, [api]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    onRegisterFlush?.(async () => {
      const synced = await productSyncRef.current();
      return synced && flushRef.current();
    });
    return () => onRegisterFlush?.(null);
  }, [onRegisterFlush]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); if (dirty.current.size) void flushRef.current(); }, []);

  const update = (patch: Record<string, string>) => {
    for (const id of Object.keys(patch)) {
      if (briefFieldIds.has(id)) dirty.current.add(id);
    }
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setValues(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
  };

  useEffect(() => {
    if (handedOffAt === null) return;
    const id = setInterval(() => {
      if (Date.now() - handedOffAt > HANDOFF_POLL_LIMIT_MS) { clearInterval(id); return; }
      void api.refresh().catch(() => {});
    }, HANDOFF_POLL_MS);
    return () => clearInterval(id);
  }, [api, handedOffAt]);

  const agentWorking = agentTask?.state === 'running' || agentTask?.state === 'waiting';

  useEffect(() => {
    if (!agentWorking) return;
    const id = setInterval(() => void api.refresh().catch(() => {}), AGENT_POLL_MS);
    return () => clearInterval(id);
  }, [agentWorking, api]);

  const chosen = deliverables.filter(step => run?.steps[step.id]?.status !== 'skipped');
  const chosenStepIds = useMemo(() => new Set(chosen.map(step => step.id)), [chosen]);

  const toggleDeliverable = async (stepId: string, include: boolean) => {
    if (toggling) return;
    if (!include && chosen.length <= 1) {
      toast.showToast(t('Keep at least one output'), 'error', 'feedback');
      return;
    }
    setToggling(stepId);
    try {
      await api.ensureRun();
      await api.mutate(`studio-output:${stepId}:${include ? 'on' : 'off'}`, 'update_step', {
        stepId,
        status: include ? restoredStatus(run?.steps[stepId]) : 'skipped',
      });
    } catch {
      // handled
    } finally {
      setToggling(null);
    }
  };

  const poolRef = useRef(poolItems);
  poolRef.current = poolItems;
  const productSync = useRef<Promise<boolean>>(Promise.resolve(true));
  const productSyncRef = useRef(async () => true);

  const selectProduct = (next: StudioProduct) => {
    setProduct(next);
    update(productBrief(next, briefFieldIds));
    productSync.current = productSync.current.then(() => syncProductPhotos(next));
    return productSync.current;
  };
  productSyncRef.current = async () => {
    if (await productSync.current) return true;
    if (!product) return true;
    productSync.current = syncProductPhotos(product);
    return productSync.current;
  };
  const syncProductPhotos = async (next: StudioProduct) => {
    let poolItems = poolRef.current;
    try { poolItems = (await api.ensureRun()).pool; } catch { /* fallback */ }
    const known = new Set(poolItems.flatMap(item => item.ref.type === 'asset' ? [item.ref.assetId + '/' + item.ref.versionId] : []));
    const keep = new Set(next.images.map(image => image.assetId + '/' + image.versionId));
    const latestRun = await api.ensureRun().catch(() => run);
    const usedAsOutput = new Set(Object.values(latestRun?.steps ?? {}).flatMap(state =>
      state.iterations.flatMap(iteration => [
        ...iteration.outputs.flatMap(output => output.type === 'pool' ? [output.poolItemId] : output.type === 'social' ? output.posts.flatMap(post => post.mediaPoolItemIds) : []),
        ...iteration.inputs,
      ])));
    const stale = poolItems.filter(item => item.tags.includes('product') && item.stepId === null && !usedAsOutput.has(item.id)
      && !(item.ref.type === 'asset' && keep.has(item.ref.assetId + '/' + item.ref.versionId)));
    const items = next.images
      .filter(image => !known.has(image.assetId + '/' + image.versionId))
      .map(image => ({ ref: { type: 'asset' as const, assetId: image.assetId, versionId: image.versionId }, label: `${next.name} · ${image.name}`, tags: ['product'], stepId: null, source: 'upload' as const }));
    if (!items.length && !stale.length) return true;
    try {
      await api.ensureRun();
      for (const item of stale) await onRemovePoolItem(item.id);
      if (items.length) await onAddPoolItems(items);
      return true;
    } catch {
      toast.showToast(t('Could not add the product photos'), 'error', 'feedback');
      return false;
    }
  };

  const applyFirstPreset = () => {
    const preset = presets[0];
    if (!preset) return;
    update(Object.fromEntries(
      Object.entries(preset.values).filter((entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !(product && productFieldIds.has(entry[0])),
      ),
    ));
    toast.showToast(isZh ? `已载入品牌示例「${preset.label}」` : `Loaded sample "${preset.label}"`, 'info', 'feedback');
  };

  const handleImportUrl = (overrideUrl?: string) => {
    const targetUrl = (overrideUrl ?? quickUrl).trim();
    if (!targetUrl) return;
    setQuickUrl(targetUrl);
    const parsed = parseQuickProductUrl(targetUrl, scenario.id, isZh);
    if (!parsed) {
      toast.showToast(isZh ? '请输入有效的商品或官网链接' : 'Please enter a valid URL', 'error', 'feedback');
      return;
    }
    update(parsed.patch);
    toast.showToast(
      parsed.isSample
        ? (isZh ? `已填入示例商品「${parsed.patch.productName ?? targetUrl}」` : `Filled sample brief for ${parsed.patch.productName ?? targetUrl}`)
        : (isZh ? '已保存链接，生成时将交由 Agent 自动读取' : 'URL saved — Agent will read it when generating'),
      'info',
      'feedback',
    );
  };

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast.showToast(isZh ? `已复制「${label}」文案` : `Copied ${label} copy`, 'info', 'feedback');
      } catch {
        toast.showToast(t('Could not copy. Select and copy the text manually.'), 'error', 'feedback');
      }
    },
    [isZh, t, toast],
  );

  // Build live Ads Studio Campaign Board cards
  const customBrandLabel = values.productName?.trim() || values.brandName?.trim() || values.personaName?.trim() || visualSeed?.brand || '';
  const selectedStyleOption = studio.styleOptions.find(opt => opt.id === selectedStyleId);
  const uploadedProductPhoto = product?.images[0]
    ? assetMediaUrl(product.images[0].assetId, product.images[0].versionId)
    : null;
  const liveContext = useMemo(() => ({
    brand: customBrandLabel || undefined,
    idea: values.idea?.trim() || undefined,
    salePrice: values.salePrice?.trim() || undefined,
    originalPrice: values.originalPrice?.trim() || undefined,
    promoCode: values.promoCode?.trim() || undefined,
    cta: values.cta?.trim() || undefined,
    styleLabel: selectedStyleOption ? (isZh ? selectedStyleOption.zhLabel : selectedStyleOption.label) : undefined,
    sourceTemplateId: visualSeed?.sourceTemplateId,
    sourceTemplatePoster: visualSeed?.sourceTemplatePoster,
    sourceTemplateTitle: visualSeed?.sourceTemplateTitle,
    customProductPreview: uploadedProductPhoto ?? visualSeed?.customProductPreview ?? null,
  }), [
    customBrandLabel,
    isZh,
    selectedStyleOption,
    uploadedProductPhoto,
    values.cta,
    values.idea,
    values.originalPrice,
    values.promoCode,
    values.salePrice,
    visualSeed?.customProductPreview,
    visualSeed?.sourceTemplateId,
    visualSeed?.sourceTemplatePoster,
    visualSeed?.sourceTemplateTitle,
  ]);

  const rawCards = useMemo(
    () => buildCampaignBoardCards(scenario.id, isZh, liveContext),
    [isZh, liveContext, scenario.id],
  );

  const campaignIdentity = useMemo(
    () => resolveCampaignIdentity(scenario.id, isZh, liveContext, brandAccent),
    [brandAccent, isZh, liveContext, scenario.id],
  );

  // Filter board preview cards by chosen deliverable steps
  const boardCards = useMemo(() => {
    return rawCards.filter(card => chosenStepIds.has(card.stepId));
  }, [chosenStepIds, rawCards]);

  const visibleCards = useMemo(() => {
    return boardCards.filter(card => {
      if (activeKindFilter !== 'all' && card.kind !== activeKindFilter) return false;
      return true;
    });
  }, [activeKindFilter, boardCards]);

  const availableKinds = useMemo(() => {
    const set = new Set<CampaignCreativeKind>(boardCards.map(c => c.kind));
    return (['image', 'page', 'video', 'audio', 'social'] as const).filter(k => set.has(k));
  }, [boardCards]);

  // Real generated outputs from backend (surfaced cleanly inside the top Draft popover)
  const realOutputsByStep = useMemo(() => {
    return deliverables.flatMap(step => {
      const out = stepOutputs(step, run?.steps[step.id], run, poolById);
      if (!out.items.length && !out.posts.length && !out.scripts.length) return [];
      return [{ step, ...out }];
    });
  }, [deliverables, poolById, run]);
  const hasRealOutputs = realOutputsByStep.length > 0;

  const missing = [{ id: 'idea', label: 'Core idea' }, ...inputFields].filter(field => !(values[field.id] ?? '').trim());

  const makeKit = async () => {
    if (making || agentWorking) return;
    if (usesProduct && !(values.productName ?? '').trim()) {
      toast.showToast(t('Choose or add a product first'), 'error', 'feedback');
      return;
    }
    if (missing.length) {
      toast.showToast(t('Fill in {field} first', { field: t(missing[0].label) }), 'error', 'feedback');
      return;
    }
    setMaking(true);
    try {
      if (!(await productSyncRef.current())) return;
      if (!(await flush())) {
        toast.showToast(t('Could not save brief revision.'), 'error', 'feedback');
        return;
      }
      if (onRunInSuperAgent) {
        const started = await onRunInSuperAgent(latest.current.idea);
        if (started) {
          reportAdsClick('ads_workbench', 'create_asset', { sceneId: scenario.id });
          const task: AgentTask = { chatId: started.chatId, runId: started.runId, state: 'running' };
          writeAgentTask(task.runId, task);
          if (!runIdRef.current || !task.runId || runIdRef.current === task.runId) {
            setAgentTask(task);
            setHandedOffAt(null);
          }
        }
        return;
      }
      if (await onCopyAgentPrompt(latest.current.idea)) {
        reportAdsClick('ads_workbench', 'create_asset', { sceneId: scenario.id });
        setHandedOffAt(Date.now());
      }
    } finally {
      setMaking(false);
    }
  };

  const realOutputCount = useMemo(
    () => realOutputsByStep.reduce((sum, entry) => sum + entry.items.length + entry.posts.length + entry.scripts.length, 0),
    [realOutputsByStep],
  );

  const openRealOutputItem = (item: PoolItem) => {
    setPreviewPoolItem(null);
    reportAdsClick('ads_workbench', 'open_editor', { sceneId: scenario.id });
    if (item.ref.type === 'design') onOpenDesignProject(item.ref.projectId);
    else if (item.ref.type === 'motion') void onOpenMotionProject(item.ref.projectId);
    else if (item.ref.type === 'asset') {
      window.open(`/assets/${encodeURIComponent(item.ref.assetId)}?version=${encodeURIComponent(item.ref.versionId)}`, '_blank', 'noopener,noreferrer');
    }
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length) return;
    setUploading(true);
    try {
      await api.ensureRun();
      const items: { ref: PoolRef; label: string; stepId: null; source: 'upload' }[] = [];
      for (const file of files) {
        try {
          const asset = await uploadLibraryAsset(file);
          items.push({ ref: { type: 'asset', assetId: asset.id, versionId: asset.currentVersionId }, label: asset.name || file.name, stepId: null, source: 'upload' });
        } catch {
          toast.showToast(t('Could not upload {name}', { name: file.name }), 'error', 'feedback');
        }
      }
      reportAdsReferenceUpload(files.length, items.length);
      if (items.length) await onAddPoolItems(items);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className="om-ads-shell om-ads-shell--clean"
      data-studio-view={scenario.id}
      data-stage="board"
      style={{ '--om-ads-brand': brandAccent } as CSSProperties}
    >
      {/* Unified 2-Column Live Studio Workbench: Left Deliverable Board | Right 01->03 Rail */}
      <div className="om-ads-workspace">
        {/* LEFT / CENTER STAGE: Clean Visual Campaign Board */}
        <section className="om-ads-canvas" aria-label={isZh ? 'Campaign 物料墙' : 'Campaign Board'}>
          <div className="om-ads-canvas-toolbar">
            <div className="om-ads-filter-row" role="tablist" aria-label={isZh ? '按物料类型筛选' : 'Filter by deliverable'}>
              <Button
                variant="plain"
                type="button"
                role="tab"
                aria-selected={activeKindFilter === 'all'}
                className="om-ads-filter-pill"
                onClick={() => setActiveKindFilter('all')}
              >
                <span>{isZh ? '全部' : 'All'}</span>
                <small>{boardCards.length}</small>
              </Button>
              {availableKinds.map(kind => {
                const count = boardCards.filter(c => c.kind === kind).length;
                return (
                  <Button
                    key={kind}
                    variant="plain"
                    type="button"
                    role="tab"
                    aria-selected={activeKindFilter === kind}
                    className="om-ads-filter-pill"
                    onClick={() => setActiveKindFilter(kind)}
                  >
                    <span>{isZh ? KIND_LABELS[kind].zh : KIND_LABELS[kind].en}</span>
                    <small>{count}</small>
                  </Button>
                );
              })}
            </div>

            <div className="om-ads-toolbar-right">
              <span
                className="om-ads-board-status"
                data-live={hasRealOutputs ? 'true' : undefined}
              >
                {hasRealOutputs
                  ? (isZh ? `已生成 ${realOutputCount} 件真实成品 · 点击可预览或打开` : `${realOutputCount} generated · Click to inspect`)
                  : (isZh ? `套组结构参考 · 预计 ${studio.zhEtaLabel}` : `Kit reference · ${studio.etaLabel}`)}
              </span>
            </div>
          </div>

          {/* Minimal Cohesive Brand DNA Strip (Links Right-Rail Style & Color to Entire Board) */}
          <div className="om-ads-dna-strip" aria-label={isZh ? '统一视觉体系' : 'Unified visual DNA'}>
            <div className="om-ads-dna-left">
              <img src={campaignIdentity.thumb} alt="" className="om-ads-dna-thumb" />
              <strong className="om-ads-dna-brand">{campaignIdentity.brandTitle}</strong>
              <span className="om-ads-dna-dot" aria-hidden="true">·</span>
              <span className="om-ads-dna-palette" aria-label={isZh ? '套组主色' : 'Campaign palette'}>
                {campaignIdentity.palette.map((hex, i) => (
                  <i key={`${hex}-${i}`} style={{ backgroundColor: hex }} />
                ))}
              </span>
              {selectedStyleOption && (
                <Button
                  variant="plain"
                  type="button"
                  className="om-ads-dna-style"
                  onClick={() => selectRailStep(2)}
                >
                  {isZh ? selectedStyleOption.zhLabel : selectedStyleOption.label}
                </Button>
              )}
            </div>
            <span className="om-ads-dna-meta">
              {campaignIdentity.isDerivedAnchor
                ? (isZh ? `以主视觉为锚点 · 同系列延展 ${availableKinds.length} 类载体` : `Anchored to hero · ${availableKinds.length} carrier formats`)
                : (isZh ? `同系列商业物料 · 1 商品 → ${availableKinds.length} 类载体` : `Unified campaign · 1 SKU → ${availableKinds.length} formats`)}
            </span>
          </div>

          {/* Real Background Super Agent Progress Bar */}
          {agentWorking && (
            <div className="om-ads-batch-banner" role="status">
              <RemixIcon name="loader-4-line" size={15} className="om-studio-handoff-spin" />
              <div className="om-ads-batch-banner-copy">
                <strong>
                  {isZh ? '后台 Super Agent 正在批量生成整套物料，成品产出后将直接显示在下方…' : 'Background Agent is assembling your kit — outputs appear below as they finish…'}
                </strong>
                <div className="om-ads-progress-track">
                  <div className="om-ads-progress-fill" style={{ width: '45%' }} />
                </div>
              </div>
            </div>
          )}

          {/* Real Generated Outputs Surfaced Directly on the Campaign Board */}
          {hasRealOutputs && (
            <section className="om-ads-real-outputs" aria-label={isZh ? '本次已生成成品' : 'Generated deliverables'}>
              <div className="om-ads-real-outputs-head">
                <strong>{isZh ? `本次已生成成品（${realOutputCount}）` : `Generated deliverables (${realOutputCount})`}</strong>
                <span>{isZh ? '点击卡片可预览详情、进入专业编辑器，或点右上角全部导出' : 'Click any deliverable to preview, open in editor, or Export all'}</span>
              </div>
              <div className="om-ads-real-outputs-grid">
                {realOutputsByStep.map(({ step, items, posts, scripts }) => (
                  <Fragment key={step.id}>
                    {items.map(item => (
                      <article
                        key={item.id}
                        className="om-ads-real-card"
                        role="button"
                        tabIndex={0}
                        onClick={() => setPreviewPoolItem(item)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setPreviewPoolItem(item);
                          }
                        }}
                      >
                        <div className="om-ads-real-card-thumb">
                          <PoolThumb item={item} run={run} size="lg" hoverPreview />
                        </div>
                        <div className="om-ads-real-card-foot">
                          <strong title={item.label}>{item.label}</strong>
                          <span>{t(step.title)}</span>
                        </div>
                      </article>
                    ))}
                    {posts.map((post, postIdx) => {
                      const copyBody = [post.title, post.text, post.hashtags?.join(' ')].filter(Boolean).join('\n\n');
                      return (
                        <article key={`${step.id}:post:${post.platform}:${postIdx}`} className="om-ads-real-copy-card">
                          <div className="om-ads-real-copy-head">
                            <SocialPlatformGlyph platform={post.platform} size="sm" />
                            <strong>{post.title || post.platform}</strong>
                            <Button
                              variant="plain"
                              type="button"
                              className="om-ads-real-copy-btn"
                              onClick={() => void copyText(copyBody, post.platform)}
                            >
                              <RemixIcon name="file-copy-line" size={12} />
                              <span>{isZh ? '复制' : 'Copy'}</span>
                            </Button>
                          </div>
                          <p>{post.text}</p>
                        </article>
                      );
                    })}
                    {scripts.map((scriptText, scriptIdx) => (
                      <article key={`${step.id}:script:${scriptIdx}`} className="om-ads-real-copy-card">
                        <div className="om-ads-real-copy-head">
                          <RemixIcon name="file-text-line" size={14} />
                          <strong>{t(step.title)}</strong>
                          <Button
                            variant="plain"
                            type="button"
                            className="om-ads-real-copy-btn"
                            onClick={() => void copyText(scriptText, t(step.title))}
                          >
                            <RemixIcon name="file-copy-line" size={12} />
                            <span>{isZh ? '复制' : 'Copy'}</span>
                          </Button>
                        </div>
                        <p>{scriptText}</p>
                      </article>
                    ))}
                  </Fragment>
                ))}
              </div>
              <div className="om-ads-real-outputs-divider">
                <span>{isZh ? '以下为套组结构参考' : 'Reference kit structure below'}</span>
              </div>
            </section>
          )}

          {/* MAIN CAMPAIGN BOARD GRID — Cohesive Carrier-Differentiated Moodboard */}
          <div className="om-ads-grid om-ads-grid--clean">
            {visibleCards.map(card => {
              const angleMeta = sellingAngles.find(a => a.id === card.angle);
              const fullCopy = [card.headline, card.subcopy, card.hashtags?.join(' ')].filter(Boolean).join('\n\n');
              const shortTitle = card.headline.includes('·')
                ? card.headline.split('·').slice(-1)[0].trim()
                : card.headline;
              const isWidePage = Boolean(card.isHeroWide && activeKindFilter === 'all');
              const isDerivedPage = card.kind === 'page' && card.visualMode === 'derived';
              const isSocialFeedCard = card.kind === 'social';
              const isDerivedImage = card.kind === 'image' && card.visualMode === 'derived';

              return (
                <article
                  key={card.id}
                  className="om-ads-card om-ads-card--clean"
                  data-kind={card.kind}
                  data-wide={isWidePage ? 'true' : undefined}
                  data-visual-mode={card.visualMode}
                  data-crop={card.cropVariant}
                  style={{ '--om-card-accent': brandAccent } as CSSProperties}
                >
                  {/* Carrier-Native Stage */}
                  <div
                    className="om-ads-card-stage"
                    onClick={() => setLightboxCard(card)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setLightboxCard(card);
                      }
                    }}
                  >
                    {isDerivedPage ? (
                      <div className="om-ads-derived-page">
                        <div className="om-ads-derived-browser-bar" aria-hidden="true">
                          <span className="om-ads-derived-dots"><i /><i /><i /></span>
                          <span className="om-ads-derived-url">{card.domain || 'shop.yourbrand.com'}</span>
                        </div>
                        <div className="om-ads-derived-page-body">
                          <div className="om-ads-derived-page-copy">
                            <span className="om-ads-derived-eyebrow">{campaignIdentity.brandTitle}</span>
                            <h4>{shortTitle}</h4>
                            <p>{card.subcopy}</p>
                            <div className="om-ads-derived-page-actions">
                              <span className="om-ads-derived-cta">{card.ctaText}</span>
                              {card.priceTag && (
                                <span className="om-ads-derived-price">
                                  {card.priceTag.split('·')[0].trim()}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="om-ads-derived-page-art">
                            <img src={card.poster} alt={card.headline} loading="lazy" />
                          </div>
                        </div>
                      </div>
                    ) : isSocialFeedCard ? (
                      <div className="om-ads-derived-social">
                        <div className="om-ads-derived-social-art">
                          <img src={card.poster} alt={card.headline} loading="lazy" />
                        </div>
                        <div className="om-ads-derived-social-foot">
                          <div className="om-ads-derived-social-head">
                            {card.platform && <SocialPlatformGlyph platform={card.platform} size="sm" />}
                            <strong>{campaignIdentity.brandTitle}</strong>
                            <span>{card.ratio}</span>
                          </div>
                          <p>{card.subcopy}</p>
                        </div>
                      </div>
                    ) : (
                      <img src={card.poster} alt={card.headline} loading="lazy" />
                    )}

                    {/* Subtle Cohesive Blueprint Cue for Derived Image Variants */}
                    {isDerivedImage && (
                      <span className="om-ads-derived-cue">
                        {card.cropVariant === 'detail'
                          ? (isZh ? '同系列细节延展' : 'Detail variant')
                          : card.cropVariant === 'scene'
                            ? (isZh ? '同系列场景延展' : 'Scene variant')
                            : (isZh ? '同系列转化延展' : 'Offer variant')}
                      </span>
                    )}

                    {card.kind === 'video' && (
                      <>
                        <span className="om-ads-video-play-badge" aria-hidden="true">
                          <RemixIcon name="play-fill" size={18} />
                        </span>
                        <div className="om-ads-video-timeline" aria-hidden="true">
                          <span className="om-ads-video-time">{card.duration || '00:30'}</span>
                          <span className="om-ads-video-track">
                            <span className="om-ads-video-fill" />
                          </span>
                          <span className="om-ads-video-beats">
                            {isZh ? '钩子 · 卖点 · 促单' : 'Hook · Proof · CTA'}
                          </span>
                        </div>
                      </>
                    )}

                    {/* Hover-Only Quick Actions Dock (Real Actions Only) */}
                    <div className="om-ads-hover-dock" onClick={event => event.stopPropagation()}>
                      <Button variant="plain" type="button" onClick={() => setLightboxCard(card)} title={isZh ? '放大预览' : 'Preview'}>
                        <RemixIcon name="fullscreen-line" size={13} />
                        <span>{isZh ? '预览' : 'Preview'}</span>
                      </Button>
                      {(card.kind === 'social' || card.kind === 'page') && (
                        <Button variant="plain" type="button" onClick={() => void copyText(fullCopy, card.channelLabel)} title={isZh ? '复制参考文案' : 'Copy copy'}>
                          <RemixIcon name="file-copy-line" size={13} />
                          <span>{isZh ? '复制' : 'Copy'}</span>
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Clean Merchant-Focused Caption */}
                  <div className="om-ads-card-caption-line">
                    <strong title={card.headline}>
                      {card.platform ? <SocialPlatformGlyph platform={card.platform} size="sm" /> : null}
                      <span>{shortTitle}</span>
                    </strong>
                    {card.visualMode === 'anchor' ? (
                      <span className="om-ads-angle-mini">{isZh ? '主视觉锚点' : 'Hero Anchor'}</span>
                    ) : angleMeta ? (
                      <span className="om-ads-angle-mini">{isZh ? angleMeta.zhLabel : angleMeta.label}</span>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* RIGHT INSPECTOR PANEL: Unified 01→03 Guided Creation Rail */}
        <aside className="om-ads-inspector om-ads-inspector--clean" aria-label={isZh ? '控制面板' : 'Inspector'}>
          <div className="om-ads-inspector-body om-ads-inspector-body--compact">
              {/* Clean Inline 3-Step Flow Trail (No Stacked Horizontal Bars) */}
              <nav className="om-ads-flow-stepper" aria-label={isZh ? '生成步骤' : 'Creation steps'}>
                {([
                  { num: 1 as const, zh: '放商品', en: 'Product' },
                  { num: 2 as const, zh: '选风格', en: 'Style' },
                  { num: 3 as const, zh: '选成品', en: 'Output' },
                ]).map((step, idx) => {
                  const isCurrent = openRailStep === step.num;
                  const isDone = openRailStep > step.num;
                  return (
                    <Fragment key={step.num}>
                      {idx > 0 && (
                        <span className="om-ads-flow-sep" aria-hidden="true">
                          <RemixIcon name="arrow-right-s-line" size={13} />
                        </span>
                      )}
                      <Button
                        variant="plain"
                        type="button"
                        className="om-ads-flow-step"
                        data-active={isCurrent || undefined}
                        data-done={isDone || undefined}
                        aria-current={isCurrent ? 'step' : undefined}
                        onClick={() => selectRailStep(step.num)}
                      >
                        <i className="om-ads-flow-num" lang="en">
                          {isDone ? <RemixIcon name="check-line" size={10} /> : step.num}
                        </i>
                        <span className="om-ads-flow-label">{isZh ? step.zh : step.en}</span>
                      </Button>
                    </Fragment>
                  );
                })}
              </nav>

              {seedNotice && (
                <div className="om-onb-seed-banner om-onb-seed-banner--rail" role="status">
                  {seedNotice.poster && (
                    <img src={seedNotice.poster} alt="" className="om-onb-seed-thumb" />
                  )}
                  <div className="om-onb-seed-copy">
                    <span>{seedNotice.title}</span>
                  </div>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-onb-seed-close"
                    aria-label={isZh ? '关闭提示' : 'Dismiss'}
                    onClick={() => setSeedNotice(null)}
                  >
                    <RemixIcon name="close-line" size={14} />
                  </Button>
                </div>
              )}

              {/* STEP 1: PRODUCT & BRIEF (2 Crisp Blocks Only) */}
              {openRailStep === 1 && (
                <div className="om-ads-flow-pane">
                  <div className="om-ads-rail-block">
                    <div className="om-ads-rail-subhead">
                      <span>{isZh ? '商品素材' : 'Product'}</span>
                      {usesProduct ? (
                        <div className="om-ads-source-switch" role="tablist" aria-label={isZh ? '商品导入方式' : 'Import mode'}>
                          <Button
                            variant="plain"
                            type="button"
                            role="tab"
                            aria-selected={sourceMode === 'upload'}
                            onClick={() => setSourceMode('upload')}
                          >
                            {isZh ? '传图' : 'Photo'}
                          </Button>
                          <Button
                            variant="plain"
                            type="button"
                            role="tab"
                            aria-selected={sourceMode === 'url'}
                            onClick={() => setSourceMode('url')}
                          >
                            {isZh ? '贴链接' : 'URL'}
                          </Button>
                        </div>
                      ) : urlSamples[0] ? (
                        <Button
                          variant="plain"
                          type="button"
                          className="om-ads-rail-link"
                          onClick={() => handleImportUrl(urlSamples[0].url)}
                        >
                          {isZh ? '试填示例' : 'Sample'}
                        </Button>
                      ) : null}
                    </div>

                    {sourceMode === 'upload' && usesProduct ? (
                      <StudioProductPicker selected={product} onSelect={next => void selectProduct(next)} toast={toast} />
                    ) : (
                      <div className="om-ads-url-wrap">
                        <div className="om-ads-compact-url">
                          <RemixIcon name="link" size={13} />
                          <input
                            type="text"
                            value={quickUrl}
                            placeholder={isZh ? '粘贴官网 / 电商商品链接…' : 'Paste product or store URL…'}
                            onChange={event => setQuickUrl(event.target.value)}
                            onKeyDown={event => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                handleImportUrl();
                              }
                            }}
                          />
                          <Button
                            variant="plain"
                            type="button"
                            className="om-ads-compact-url-btn"
                            disabled={!quickUrl.trim()}
                            onClick={() => handleImportUrl()}
                          >
                            {isZh ? '应用' : 'Apply'}
                          </Button>
                        </div>
                        {(urlSamples[0] || presets.length > 0) && (
                          <Button
                            variant="plain"
                            type="button"
                            className="om-ads-rail-link om-ads-rail-link--sample"
                            onClick={() => (urlSamples[0] ? handleImportUrl(urlSamples[0].url) : applyFirstPreset())}
                          >
                            {isZh ? '没有链接？点此试填示例商品' : 'Try sample product'}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  {inputFields.some(field => !(usesProduct && field.id === 'productName')) && (
                    <div className="om-studio-fields">
                      {inputFields.filter(field => !(usesProduct && field.id === 'productName')).map(field => (
                        <FieldInput key={field.id} density="compact" aria-label={t(field.label)} value={values[field.id] ?? ''}
                          placeholder={t(field.label)} maxLength={field.maxLength} onChange={event => update({ [field.id]: event.target.value })} />
                      ))}
                    </div>
                  )}

                  <div className="om-ads-rail-block">
                    <div className="om-ads-rail-subhead">
                      <span>{isZh ? '卖点描述' : 'Key selling point'}</span>
                      <Button variant="plain" type="button" className="om-ads-attach-link" onClick={() => fileInput.current?.click()}>
                        <RemixIcon name="upload-2-line" size={12} />
                        {uploading ? t('Uploading…') : (isZh ? `参考图${references.length ? ` (${references.length})` : ''}` : `Refs${references.length ? ` (${references.length})` : ''}`)}
                      </Button>
                    </div>
                    <textarea
                      className="om-ads-clean-textarea"
                      rows={3}
                      aria-label={t('Core idea')}
                      value={values.idea ?? ''}
                      placeholder={isZh ? '一句话写清核心卖点、参数或赠品机制…' : 'One line on key benefits, specs, or offer…'}
                      onChange={event => update({ idea: event.target.value })}
                    />
                    <input ref={fileInput} type="file" accept="image/*,video/*,audio/*" multiple hidden onChange={event => void upload(event)} />
                  </div>

                  {scenario.id === 'black-friday' && (
                    <div className="om-ads-rail-block">
                      <Button
                        variant="plain"
                        type="button"
                        className="om-ads-offer-toggle"
                        aria-expanded={showOfferFields}
                        onClick={() => setShowOfferFields(v => !v)}
                      >
                        <span>{isZh ? '促销价格与折扣码' : 'Offer & promo code'}</span>
                        <span className="om-ads-offer-toggle-val">
                          {values.salePrice || values.promoCode
                            ? [values.salePrice, values.promoCode].filter(Boolean).join(' · ')
                            : (isZh ? '选填' : 'Optional')}
                          <RemixIcon name={showOfferFields ? 'arrow-up-s-line' : 'arrow-down-s-line'} size={14} />
                        </span>
                      </Button>
                      {showOfferFields && (
                        <div className="om-studio-offer-grid">
                          <label>
                            <span>{isZh ? '活动价' : 'Sale'}</span>
                            <FieldInput density="compact" value={values.salePrice ?? ''} placeholder="¥599" onChange={e => update({ salePrice: e.target.value })} />
                          </label>
                          <label>
                            <span>{isZh ? '原价' : 'Was'}</span>
                            <FieldInput density="compact" value={values.originalPrice ?? ''} placeholder="¥999" onChange={e => update({ originalPrice: e.target.value })} />
                          </label>
                          <label>
                            <span>{isZh ? '折扣码' : 'Code'}</span>
                            <FieldInput density="compact" value={values.promoCode ?? ''} placeholder="BF40" onChange={e => update({ promoCode: e.target.value })} />
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: VISUAL STYLE & BRAND COLOR */}
              {openRailStep === 2 && (
                <div className="om-ads-flow-pane">
                  <div className="om-ads-rail-block">
                    <div className="om-ads-rail-subhead">
                      <span>{isZh ? '视觉基调' : 'Visual direction'}</span>
                    </div>
                    <div className="om-ads-flow-style-list">
                      {studio.styleOptions.map(opt => {
                        const activeStyle = selectedStyleId === opt.id;
                        return (
                          <Button
                            key={opt.id}
                            variant="plain"
                            type="button"
                            className="om-ads-flow-style-item"
                            data-selected={activeStyle ? 'true' : undefined}
                            onClick={() => {
                              setSelectedStyleId(opt.id);
                              update(opt.patch);
                            }}
                          >
                            <span className="om-ads-flow-style-copy">
                              <strong>{isZh ? opt.zhLabel : opt.label}</strong>
                              <small>{isZh ? opt.zhHint : opt.hint}</small>
                            </span>
                            {activeStyle && <RemixIcon name="check-line" size={14} />}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  {briefFieldIds.has('visualStyle') && (
                    <div className="om-ads-flow-color-row">
                      <span>{isZh ? '品牌主色' : 'Brand tone'}</span>
                      <div className="om-ads-swatches" role="group" aria-label={isZh ? '品牌色' : 'Brand color'}>
                        {BRAND_PRESET_PALETTES.map(palette => (
                          <Button
                            key={palette.primary}
                            variant="plain"
                            type="button"
                            className="om-ads-swatch"
                            title={isZh ? palette.zh : palette.en}
                            style={{ backgroundColor: palette.primary }}
                            aria-pressed={brandAccent === palette.primary}
                            onClick={() => {
                              setBrandAccent(palette.primary);
                              const baseStyle = selectedStyleOption ? (isZh ? selectedStyleOption.zhLabel : selectedStyleOption.label) : '';
                              const toneLabel = isZh ? palette.zh : palette.en;
                              update({ visualStyle: baseStyle ? `${baseStyle} · ${toneLabel}` : toneLabel });
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 3: DELIVERABLE KIT & CONFIRM */}
              {openRailStep === 3 && (
                <div className="om-ads-flow-pane">
                  <div className="om-ads-rail-block">
                    <div className="om-ads-rail-subhead">
                      <span>{isZh ? '勾选生成物料' : 'Deliverables'}</span>
                      <span>{isZh ? `共 ${boardCards.length} 件` : `${boardCards.length} items`}</span>
                    </div>
                    <div className="om-ads-flow-deliv-list">
                      {deliverables.map(step => {
                        const included = run?.steps[step.id]?.status !== 'skipped';
                        const meta = studio.deliverableMeta[step.id];
                        return (
                          <Button
                            key={step.id}
                            variant="plain"
                            type="button"
                            role="checkbox"
                            aria-checked={included}
                            disabled={toggling !== null}
                            className="om-ads-flow-deliv-item"
                            data-studio-choose={step.id}
                            data-included={included ? 'true' : 'false'}
                            onClick={() => void toggleDeliverable(step.id, !included)}
                          >
                            <span className="om-ads-flow-deliv-left">
                              <span className="om-ads-flow-deliv-check">
                                <RemixIcon name={included ? 'check-line' : 'add-line'} size={12} aria-hidden="true" />
                              </span>
                              <strong>{t(step.title)}</strong>
                            </span>
                            {meta && (
                              <small>{isZh ? meta.zhQuantity : meta.quantity}</small>
                            )}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="om-ads-flow-recap">
                    <div>
                      <span>{isZh ? '商品' : 'Product'}</span>
                      <strong>{values.productName?.trim() || values.brandName?.trim() || visualSeed?.brand || (isZh ? '默认示例' : 'Sample')}</strong>
                    </div>
                    <div>
                      <span>{isZh ? '风格' : 'Style'}</span>
                      <strong>{selectedStyleOption ? (isZh ? selectedStyleOption.zhLabel : selectedStyleOption.label) : '—'}</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Context-Aware Single Primary CTA Footer */}
              <div className="om-ads-inspector-footer om-ads-inspector-footer--sticky">
                <div className="om-ads-flow-cta-row">
                  {openRailStep > 1 && (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-ads-flow-back-btn"
                      aria-label={isZh ? '上一步' : 'Back'}
                      onClick={() => selectRailStep(openRailStep === 3 ? 2 : 1)}
                    >
                      <RemixIcon name="arrow-left-line" size={15} />
                    </Button>
                  )}

                  {openRailStep < 3 ? (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-ads-flow-primary-btn"
                      onClick={() => selectRailStep(openRailStep === 1 ? 2 : 3)}
                    >
                      <span>
                        {openRailStep === 1
                          ? (isZh ? '下一步：选风格' : 'Next: Style')
                          : (isZh ? '下一步：选成品' : 'Next: Output')}
                      </span>
                      <RemixIcon name="arrow-right-line" size={14} />
                    </Button>
                  ) : (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-ads-flow-primary-btn"
                      disabled={making || agentWorking || toggling !== null}
                      onClick={() => void makeKit()}
                    >
                      <span>
                        {isZh
                          ? `立即生成整套物料 · ${boardCards.length} 件`
                          : `Generate Full Kit · ${boardCards.length}`}
                      </span>
                      <RemixIcon name="arrow-right-line" size={14} />
                    </Button>
                  )}
                </div>

                {openRailStep < 3 && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-ads-demo-link"
                    disabled={making || agentWorking || toggling !== null}
                    onClick={() => void makeKit()}
                  >
                    <span>
                      {isZh ? '跳过，直接生成整套物料' : 'Skip & generate now'}
                    </span>
                  </Button>
                )}

                {agentTask && (
                  <div className="om-studio-handoff" role="status" data-agent-task={agentTask.state}>
                    <RemixIcon name={agentTask.state === 'running' ? 'loader-4-line' : 'checkbox-circle-line'} size={14} className={agentTask.state === 'running' ? 'om-studio-handoff-spin' : undefined} />
                    <span>{t(agentTaskMessages[agentTask.state])}</span>
                    {onOpenAgentChat && <Button variant="plain" size="sm" onClick={() => onOpenAgentChat(agentTask.chatId)}>{t('See the process')}</Button>}
                  </div>
                )}
                {handedOffAt !== null && (
                  <div className="om-studio-handoff" role="status">
                    <RemixIcon name="checkbox-circle-line" size={14} />
                    <span>{t('Copied. Paste it into your connected Agent and the kit fills in below as it is made.')}</span>
                    <Button variant="plain" size="sm" onClick={() => onOpenMcp()}>{t('Connect an Agent')}</Button>
                  </div>
                )}
              </div>
            </div>
        </aside>
      </div>

      {/* Lightbox for zooming any reference card */}
      {lightboxCard && (
        <div className="om-showcase-lightbox" role="dialog" aria-modal="true" onClick={() => setLightboxCard(null)}>
          <div className="om-showcase-lightbox-inner" onClick={event => event.stopPropagation()}>
            <header>
              <strong>{lightboxCard.headline} · {lightboxCard.channelLabel}</strong>
              <Button variant="ghost" size="sm" icon={<RemixIcon name="close-line" size={16} />} onClick={() => setLightboxCard(null)}>
                {t('Close')}
              </Button>
            </header>
            <img src={lightboxCard.poster} alt={lightboxCard.headline} />
            <div className="om-ads-lightbox-foot">
              <p>{lightboxCard.subcopy}</p>
              <Button
                variant="secondary"
                size="sm"
                icon={<RemixIcon name="file-copy-line" size={14} />}
                onClick={() => {
                  const full = [lightboxCard.headline, lightboxCard.subcopy, lightboxCard.hashtags?.join(' ')].filter(Boolean).join('\n\n');
                  void copyText(full, lightboxCard.channelLabel);
                }}
              >
                {isZh ? '复制参考文案' : 'Copy reference copy'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Real Generated Deliverable Preview Dialog */}
      <PoolItemPreviewDialog
        item={previewPoolItem}
        run={run}
        canUseInCurrentStep={false}
        onClose={() => setPreviewPoolItem(null)}
        onOpen={openRealOutputItem}
      />
    </div>
  );
}
