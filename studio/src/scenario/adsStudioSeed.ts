import type { AssetReference } from '../../../shared/asset-library';
import type { ScenarioId } from '../../../shared/scenarios';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';

const MARKETING_STUDIO_USED_PREFIX = 'om.marketingStudio.used.v2:';

export function resolveMarketingStudioAccountKey(
  account: { state?: string; userId?: string; appUserId?: string | null; user?: { email?: string } } | null | undefined,
  cloudGuest: boolean,
): string | null {
  if (cloudGuest || !account) return null;
  if (account.state && account.state !== 'signed-in') return null;
  const raw = account.userId?.trim() || account.appUserId?.trim() || account.user?.email?.trim();
  return raw ? raw.toLowerCase() : null;
}

export function hasUsedMarketingStudio(accountKey: string | null | undefined): boolean {
  if (typeof window === 'undefined' || !accountKey) return false;
  try {
    return safeLocalStorage()?.getItem(`${MARKETING_STUDIO_USED_PREFIX}${accountKey}`) === '1';
  } catch {
    // fail-open: localStorage may be unavailable in restricted contexts
    return false;
  }
}

export function markMarketingStudioUsed(accountKey: string | null | undefined): void {
  if (typeof window === 'undefined' || !accountKey) return;
  try {
    safeLocalStorage()?.setItem(`${MARKETING_STUDIO_USED_PREFIX}${accountKey}`, '1');
  } catch {
    // fail-open: localStorage may be unavailable or full
  }
}

export type UploadedSeedReference = {
  reference: AssetReference;
  name: string;
};

export type GameDeliverySlotId =
  | 'cover'
  | 'social'
  | 'store-shots'
  | 'promo-video'
  | 'in-game-offers';

export type AdsChannelPackId =
  | 'quick-hero'
  | 'all-channel'
  | 'storefront'
  | 'short-video'
  | 'social-seed'
  | 'launch-x';

export type AdsHeroGuestDraft = {
  heroUrl: string;
  channelId: AdsChannelPackId;
  styleId: string;
  styleTemplateId?: string;
  createdAt: number;
};

export type AdsStudioSeed = {
  targetScenarioId?: ScenarioId;
  url?: string;
  brand?: string;
  idea?: string;
  salePrice?: string;
  originalPrice?: string;
  promoCode?: string;
  commerceGoal?: string;
  aspect?: string;
  sizePack?: string;
  channelPack?: AdsChannelPackId;
  channelLabel?: string;
  stylePresetId?: string;
  isGameSeed?: boolean;
  targetDeliverySlot?: GameDeliverySlotId;
  preselectedSpecId?: string;
  batchCount?: number;
  sourceTemplateId?: string;
  sourceTemplateTitle?: string;
  sourceTemplatePoster?: string;
  customProductPreview?: string | null;
  uploadedReference?: UploadedSeedReference | null;
  uploadedReferences?: UploadedSeedReference[];
  preferredSourceMode?: 'upload' | 'url';
  /** Explicitly starts a blank new draft without auto-resuming the latest historical run. */
  startBlank?: boolean;
  createdAt: number;
};

export type PersistedVisualSeed = {
  sourceTemplateId?: string;
  sourceTemplateTitle?: string;
  sourceTemplatePoster?: string;
  customProductPreview?: string | null;
  brand?: string;
  isGameSeed?: boolean;
  targetDeliverySlot?: GameDeliverySlotId;
  preselectedSpecId?: string;
};

const SEED_STORAGE_KEY = 'om-ads-studio-seed';
const HERO_GUEST_DRAFT_KEY = 'om-ads-hero-guest-draft';
const HERO_GUEST_DRAFT_TTL_MS = 30 * 60 * 1000;
const RUN_VISUAL_PREFIX = 'om-ads-run-visual:';
const RUN_PANEL_STORAGE_PREFIX = 'om-ads-run-panel:';
const SEED_TTL_MS = 10 * 60 * 1000;
const STRICT_MODE_REPLAY_MS = 1500;

export function readSavedOutputsPanelPref(runId: string | null | undefined): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'outputs') return true;
    const effectiveRunId = runId || params.get('run');
    if (!effectiveRunId) return false;
    return safeSessionStorage()?.getItem(RUN_PANEL_STORAGE_PREFIX + effectiveRunId) === 'outputs';
  } catch {
    // fail-open: Restricted browser storage should never block opening the deliverables board.
    return false;
  }
}

export function saveAdsHeroGuestDraft(draft: Omit<AdsHeroGuestDraft, 'createdAt'>): void {
  if (typeof window === 'undefined') return;
  try {
    safeSessionStorage()?.setItem(
      HERO_GUEST_DRAFT_KEY,
      JSON.stringify({ ...draft, createdAt: Date.now() }),
    );
  } catch {
    // fail-open: browser storage may be unavailable
  }
}

export function consumeAdsHeroGuestDraft(): AdsHeroGuestDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const storage = safeSessionStorage();
    const raw = storage?.getItem(HERO_GUEST_DRAFT_KEY);
    if (!raw) return null;
    storage?.removeItem(HERO_GUEST_DRAFT_KEY);
    const parsed = JSON.parse(raw) as AdsHeroGuestDraft;
    if (!parsed || typeof parsed.createdAt !== 'number') return null;
    if (Date.now() - parsed.createdAt > HERO_GUEST_DRAFT_TTL_MS) return null;
    return parsed;
  } catch {
    // fail-open: sessionStorage may be unavailable or contain corrupt draft JSON
    return null;
  }
}

export function clearAdsHeroGuestDraft(): void {
  if (typeof window === 'undefined') return;
  try {
    safeSessionStorage()?.removeItem(HERO_GUEST_DRAFT_KEY);
  } catch {
    // fail-open
  }
}

export function writeSavedOutputsPanelPref(runId: string | null | undefined, open: boolean): void {
  if (!runId || typeof window === 'undefined') return;
  try {
    const storage = safeSessionStorage();
    if (open) storage?.setItem(RUN_PANEL_STORAGE_PREFIX + runId, 'outputs');
    else storage?.removeItem(RUN_PANEL_STORAGE_PREFIX + runId);
  } catch {
    // fail-open: Persisting the outputs panel view preference is optional.
  }
}

let memorySeed: AdsStudioSeed | null = null;
let lastConsumed: { scenarioId: ScenarioId; seed: AdsStudioSeed; consumedAt: number } | null = null;

export function setAdsStudioSeed(seed: Omit<AdsStudioSeed, 'createdAt'>): void {
  const payload: AdsStudioSeed = { ...seed, createdAt: Date.now() };
  memorySeed = payload;
  lastConsumed = null;
  try {
    window.sessionStorage.setItem(SEED_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // fail-open: sessionStorage may be unavailable in private mode or quota-exceeded contexts
  }
}

export function seedAdsStudioFromTemplate(
  scenarioId: ScenarioId,
  payload: {
    brand: string;
    sellingPoint: string;
    priceTag: string;
    aspect: string;
    template: { id: string; titleZh: string; titleEn: string; poster: string };
    customProductPreview?: string | null;
    uploadedReference?: UploadedSeedReference | null;
  },
  isZh: boolean,
): void {
  setAdsStudioSeed({
    targetScenarioId: scenarioId,
    ...(payload.brand.trim() ? { brand: payload.brand.trim() } : {}),
    ...(payload.sellingPoint.trim() ? { idea: payload.sellingPoint.trim() } : {}),
    salePrice: payload.priceTag.trim() || undefined,
    aspect: payload.aspect,
    sourceTemplateId: payload.template.id,
    sourceTemplateTitle: isZh ? payload.template.titleZh : payload.template.titleEn,
    sourceTemplatePoster: payload.template.poster,
    customProductPreview: payload.customProductPreview,
    uploadedReference: payload.uploadedReference,
  });
}

export function peekAdsStudioSeed(scenarioId: ScenarioId): AdsStudioSeed | null {
  return readAdsStudioSeed(scenarioId, false);
}

export function consumeAdsStudioSeed(scenarioId: ScenarioId): AdsStudioSeed | null {
  return readAdsStudioSeed(scenarioId, true);
}

function readAdsStudioSeed(scenarioId: ScenarioId, consume: boolean): AdsStudioSeed | null {
  let candidate = memorySeed;
  if (!candidate) {
    try {
      const raw = window.sessionStorage.getItem(SEED_STORAGE_KEY);
      if (raw) candidate = JSON.parse(raw) as AdsStudioSeed;
    } catch {
      candidate = null;
    }
  }
  if (!candidate) {
    // React 18 StrictMode runs mount effects twice in dev; replay the just-consumed seed
    if (
      lastConsumed &&
      lastConsumed.scenarioId === scenarioId &&
      Date.now() - lastConsumed.consumedAt < STRICT_MODE_REPLAY_MS
    ) {
      return lastConsumed.seed;
    }
    return null;
  }
  if (Date.now() - candidate.createdAt > SEED_TTL_MS) {
    if (consume) clearAdsStudioSeed();
    return null;
  }
  if (candidate.targetScenarioId && candidate.targetScenarioId !== scenarioId) {
    return null;
  }
  if (!consume) return candidate;
  lastConsumed = { scenarioId, seed: candidate, consumedAt: Date.now() };
  memorySeed = null;
  try {
    window.sessionStorage.removeItem(SEED_STORAGE_KEY);
  } catch {
    // ignore
  }
  return candidate;
}

export function clearAdsStudioSeed(): void {
  memorySeed = null;
  lastConsumed = null;
  try {
    window.sessionStorage.removeItem(SEED_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function saveRunVisualSeed(key: string, seed: PersistedVisualSeed | null): void {
  try {
    if (!seed) {
      window.sessionStorage.removeItem(`${RUN_VISUAL_PREFIX}${key}`);
      return;
    }
    window.sessionStorage.setItem(`${RUN_VISUAL_PREFIX}${key}`, JSON.stringify(seed));
  } catch {
    // fail-open: sessionStorage may be unavailable in private mode or quota-exceeded contexts
  }
}

export function readRunVisualSeed(key: string): PersistedVisualSeed | null {
  try {
    const raw = window.sessionStorage.getItem(`${RUN_VISUAL_PREFIX}${key}`);
    return raw ? (JSON.parse(raw) as PersistedVisualSeed) : null;
  } catch {
    // fail-open: sessionStorage may be unavailable or contain corrupt visual seed JSON
    return null;
  }
}
