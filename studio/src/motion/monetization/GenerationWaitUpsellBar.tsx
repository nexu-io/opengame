import { useEffect, useMemo, useState } from 'react';
import type { GenerationJob } from '../../../../shared/gateway';
import type { MonetizationModality } from '../../../../shared/product-identity';
import { normalizeStudio } from '../../../../tracking/v2/contract.ts';
import { useI18n } from '../../i18n/I18n';
import { mapCreativePageToV2Page } from '../../router/routeRegistry';
import { safeSessionStorage } from '../../utils/safeStorage';
import { useAccountSummary } from '../AccountSettings';
import { readAccountPlan } from '../entitlementAttribution';
import type { CreativePage } from '../exploreTracking';
import { getV2ActivePageContext } from '../trackingV2';
import {
  resolveConcurrencyQueueBannerState,
  type ConcurrencyQueueJobLike,
} from './ConcurrencyQueueUpgradeBar';
import { buildStudioPlacementId } from './composerModelGates';
import { InlineUpgradeStrip, resolveTieredUpsellAudience, type UpgradeTargetTier } from './InlineUpgradeStrip';

const SESSION_DISMISSED_KEY = 'opendesign.e21-wait-upsell.dismissed.v1';
const waitDismissedListeners = new Set<() => void>();
let waitDismissedInMemory = false;

const WAIT_COPY_BY_TIER: Record<UpgradeTargetTier, { title: string; cta: string }> = {
  plus: {
    title: 'Upgrade Plus to unlock cloud AI image, video & audio',
    cta: 'Upgrade Plus',
  },
  pro: {
    title: 'Upgrade Pro for 2K HD images, flagship models & priority queue',
    cta: 'Upgrade Pro',
  },
  max: {
    title: 'Upgrade Max for 4K ultra-HD images & larger quota',
    cta: 'Upgrade Max',
  },
};

function readWaitDismissed(): boolean {
  if (waitDismissedInMemory) return true;
  try {
    return safeSessionStorage()?.getItem(SESSION_DISMISSED_KEY) === '1';
  } catch {
    // fail-open: sessionStorage reads may throw in restricted browsing modes.
    return false;
  }
}

function writeWaitDismissed(): void {
  waitDismissedInMemory = true;
  try {
    safeSessionStorage()?.setItem(SESSION_DISMISSED_KEY, '1');
  } catch {
    // fail-open: keep in-memory dismissal when sessionStorage is restricted.
  }
  for (const listener of waitDismissedListeners) listener();
}

export function resetGenerationWaitUpsellDismissal(): void {
  waitDismissedInMemory = false;
  try {
    safeSessionStorage()?.removeItem(SESSION_DISMISSED_KEY);
  } catch {
    // fail-open: ignore storage cleanup errors in restricted environments.
  }
}

type WaitUpsellJobLike = Pick<GenerationJob, 'id' | 'modality' | 'state'> & ConcurrencyQueueJobLike;

/**
 * E21 · Lightweight non-blocking single-line tiered upsell bar during the 15–60s generation wait window.
 * Rendered once at the job-list/container level and suppressed whenever the concurrency-queue banner
 * would show (`resolveConcurrencyQueueBannerState`).
 * Guest/Free/Go -> Plus, Plus -> Pro, Pro -> Max, Max/Ultra/Team -> hidden; dismissible without disrupting the job.
 */
export function GenerationWaitUpsellBar({
  jobs,
  job,
  pageName = 'assets',
  studioId,
  planOverride,
}: {
  jobs?: readonly WaitUpsellJobLike[];
  job?: WaitUpsellJobLike;
  pageName?: CreativePage;
  studioId?: string;
  planOverride?: string | null;
}) {
  const { t } = useI18n();
  const { account } = useAccountSummary({ eager: false });
  const [dismissed, setDismissed] = useState(readWaitDismissed);

  useEffect(() => {
    const sync = () => setDismissed(readWaitDismissed());
    sync();
    waitDismissedListeners.add(sync);
    return () => {
      waitDismissedListeners.delete(sync);
    };
  }, []);

  const effectiveJobs = useMemo(
    () => (jobs ? jobs : job ? [job] : []),
    [jobs, job],
  );
  const effectivePlan = useMemo(() => {
    if (planOverride !== undefined) return planOverride;
    if (account?.state !== 'signed-in' || account.billingUnavailable) return null;
    return readAccountPlan(account) ?? null;
  }, [account, planOverride]);
  const concurrencyBanner = useMemo(
    () => resolveConcurrencyQueueBannerState(effectiveJobs, effectivePlan),
    [effectiveJobs, effectivePlan],
  );

  const activeJob = job && (job.state === 'queued' || job.state === 'running')
    ? job
    : effectiveJobs.find(item => item.state === 'running' || item.state === 'queued');

  if (dismissed || !activeJob || concurrencyBanner?.canUpgrade) return null;
  const offer = resolveTieredUpsellAudience(account, { allowGuest: true });
  if (!offer) return null;

  const activeStudio = studioId
    || getV2ActivePageContext()?.studio
    || (pageName === 'assets' ? 'assets' : 'motion');
  const modality: MonetizationModality =
    activeJob.modality === 'image' || activeJob.modality === 'video' || activeJob.modality === 'audio' ? activeJob.modality : 'all';
  const placementId = buildStudioPlacementId(activeStudio, modality, 'wait_upsell');
  const copy = WAIT_COPY_BY_TIER[offer.targetTier];

  return (
    <InlineUpgradeStrip
      testId="e21-wait-upsell-bar"
      surface="wait"
      compact
      dismissible
      onDismiss={() => {
        setDismissed(true);
        writeWaitDismissed();
      }}
      audience={offer.audience}
      requiredPlan={offer.targetTier}
      title={t(copy.title)}
      ctaLabel={t(offer.audience === 'guest' ? 'Sign in to upgrade' : copy.cta)}
      pageName={pageName}
      v2Page={mapCreativePageToV2Page(pageName)}
      v2Area="entitlement_gate"
      studioId={activeStudio}
      v2Studio={normalizeStudio(activeStudio)}
      modality={modality}
      v2HookId="plan_tier_gate"
      entitlementHookId="studio_free_gate"
      placementId={placementId}
      viewKey={`e21_wait_upsell:${activeStudio}:${modality}:${offer.targetTier}`}
    />
  );
}
