// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationJob, Model } from '../../../../shared/gateway';
import { I18nProvider } from '../../i18n/I18n';
import { AssetGenerationCard } from '../AssetCreationVisuals';
import { BLACK_FRIDAY_STARTS_AT } from '../campaignAttribution';
import { GenerationParameters, emptyParameters } from '../GenerationParameters';
import { MediaGenerator } from '../MediaGenerator';
import { MediaModelPopover } from '../MediaModelPopover';
import { usePlayerStore } from '../../player/store/playerStore';
import { TemplateUsageBadge } from '../TemplateUsageBadge';
import { PRIVATE_SCOPE_STORAGE_KEY } from '../privateAccountStorage';
import { safeLocalStorage } from '../../utils/safeStorage';
import {
  getTemplateUsageCount,
  recordTemplateUsage,
  resetTemplateUsageForTests,
  templateSeedUsageCount,
} from '../templateUsageCount';
import {
  getImageResolutionLock,
  handleLockedModelGateClick,
  handleLockedResolutionGateClick,
} from './composerModelGates';
import { deliverableUpsellStudioId, FirstExportUpsellBar, resetFirstExportUpsellDismissal } from './FirstExportUpsellBar';
import { GenerationWaitUpsellBar, resetGenerationWaitUpsellDismissal } from './GenerationWaitUpsellBar';
import { resolveTieredUpsellAudience, resolveUpsellAudience } from './InlineUpgradeStrip';
import { MonetizationGateModal } from './MonetizationGateModal';
import { closeMonetizationGate, getMonetizationGateSnapshot } from './monetizationGateBus';
import { hasEntitlementImproved } from './monetizationGatePresentation';
import {
  isReturningUpsellInCooldown,
  RETURNING_UPSELL_COOLDOWN_MS,
  ReturningUserUpsellBar,
  resetReturningUpsellCooldown,
} from './ReturningUserUpsellBar';
import { buildCloudSubscriptionUrl } from '../accountOffer';
import { clearUpgradeIntent, peekUpgradeIntent } from '../upgradeIntent';

const mocks = vi.hoisted(() => ({
  account: { state: 'signed-in', appUserId: 'user-wave2', plan: 'free', billingUnavailable: false } as Record<string, unknown>,
  trackV2ElementViewedWithEntryId: vi.fn((props: { entry_id?: string }) => ({
    status: 'queued' as const,
    entryId: props.entry_id,
  })),
  trackV2ElementClicked: vi.fn(),
  reportEntitlementGateView: vi.fn(),
  reportEntitlementGateClick: vi.fn(),
  reportEntitlementModalView: vi.fn(),
  reportEntitlementModalClick: vi.fn(),
  reportEntitlementRefresh: vi.fn(),
  openEntitlementModal: vi.fn(),
  hasEntitlementModalListeners: vi.fn(() => true),
}));

vi.mock('../AccountSettings', async importOriginal => {
  const actual = await importOriginal<typeof import('../AccountSettings')>();
  return {
    ...actual,
    useAccountSummary: () => ({ account: mocks.account, refresh: vi.fn(async () => mocks.account) }),
  };
});

vi.mock('../trackingV2', () => ({
  getV2ActivePageContext: () => ({ page: 'studio', studio: 'design', workType: 'design' }),
  isTrackingV2Protocol: () => true,
  appendV2CheckoutParams: vi.fn(),
  trackV2ElementViewed: vi.fn(),
  trackV2ElementViewedWithEntryId: mocks.trackV2ElementViewedWithEntryId,
  trackV2ElementClicked: mocks.trackV2ElementClicked,
}));

vi.mock('../pageTracking', () => ({
  reportEntitlementGateView: mocks.reportEntitlementGateView,
  reportEntitlementGateClick: mocks.reportEntitlementGateClick,
  reportEntitlementModalView: mocks.reportEntitlementModalView,
  reportEntitlementModalClick: mocks.reportEntitlementModalClick,
  reportEntitlementRefresh: mocks.reportEntitlementRefresh,
}));

vi.mock('../entitlementModalBus', async importOriginal => {
  const actual = await importOriginal<typeof import('../entitlementModalBus')>();
  return {
    ...actual,
    useCloudWebMode: () => false,
    openEntitlementModal: mocks.openEntitlementModal,
    hasEntitlementModalListeners: mocks.hasEntitlementModalListeners,
  };
});

describe('Wave 2 Monetization Pack (E03, E19, E15, E20, E21, E22)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    closeMonetizationGate();
    clearUpgradeIntent();
    resetFirstExportUpsellDismissal();
    resetGenerationWaitUpsellDismissal();
    resetReturningUpsellCooldown();
    resetTemplateUsageForTests();
    mocks.account = { state: 'signed-in', appUserId: 'user-wave2', plan: 'free', billingUnavailable: false };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    closeMonetizationGate();
    clearUpgradeIntent();
  });

  describe('E03 · Locked model gate attribution', () => {
    const flagshipModel: Model = {
      id: 'opendesign:nano-banana-3',
      provider: 'opendesign',
      modelId: 'nano-banana-3',
      label: 'Nano Banana 3',
      modality: 'image',
      source: 'live',
      mode: 'text-to-image',
    };

    it('opens plan gate with model_picker_upgrade and strict od_placement_id for Free/Go users', async () => {
      const entryId = '11111111-2222-4333-8444-555555555555';
      handleLockedModelGateClick({
        lockedModel: flagshipModel,
        entryId,
        isGuest: false,
        studioId: 'design',
        modality: 'image',
        pageName: 'creative_studio',
        v2Page: 'studio',
        v2Scene: 'image',
      });

      const gate = getMonetizationGateSnapshot();
      expect(gate).toMatchObject({
        reason: 'plan_not_included',
        hookId: 'model_picker_upgrade',
        studioId: 'design',
        modality: 'image',
        entryId,
        placementId: 'cloud_web__studio__design__image__model_picker_upgrade',
      });

      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><MonetizationGateModal /></I18nProvider>);
      });
      const cta = document.querySelector<HTMLAnchorElement>('[data-testid="monetization-gate-cta"]')!;
      expect(new URL(cta.href).searchParams.get('od_placement_id')).toBe('cloud_web__studio__design__image__model_picker_upgrade');
    });

    it('saves draft + upgradeIntent and opens guest login modal for signed-out guests', () => {
      const onSaveDraft = vi.fn();
      const entryId = '22222222-3333-4444-8555-666666666666';
      handleLockedModelGateClick({
        lockedModel: flagshipModel,
        entryId,
        isGuest: true,
        studioId: 'motion',
        modality: 'video',
        pageName: 'creative_studio',
        v2Page: 'studio',
        v2Scene: 'video',
        draftPreserved: true,
        onSaveDraft,
      });

      expect(onSaveDraft).toHaveBeenCalledOnce();
      expect(peekUpgradeIntent()?.attribution).toMatchObject({
        hookId: 'model_picker_upgrade',
        entryId,
        studioId: 'motion',
        modality: 'video',
        placementId: 'cloud_web__studio__motion__video__model_picker_upgrade',
      });
      expect(mocks.openEntitlementModal).toHaveBeenCalledWith(expect.objectContaining({
        mode: 'guest',
        hookId: 'model_picker_upgrade',
        entryId,
        draftPreserved: true,
      }), { signInClickReported: true });
    });

    it('does not render a selected checkmark on locked rows in MediaModelPopover', async () => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MediaModelPopover
              open
              onOpenChange={vi.fn()}
              title="Image model"
              modality="image"
              list={[flagshipModel]}
              providers={[]}
              selectedModel={flagshipModel}
              onSelect={vi.fn()}
              dock={{
                label: m => m.label,
                total: 1,
                filtering: false,
                tier: () => ({ locked: true, badge: <span data-testid="lock-pill">Plus</span> }),
              }}
            />
          </I18nProvider>,
        );
      });
      const option = document.querySelector<HTMLButtonElement>('.om-sa-mode-model-row[role="option"]')!;
      expect(option.getAttribute('data-locked')).toBe('true');
      expect(option.getAttribute('aria-selected')).toBe('false');
      expect(option.getAttribute('data-active')).toBeNull();
      expect(option.querySelector('[data-testid="lock-pill"]')).not.toBeNull();
      expect(option.querySelectorAll(':scope > svg')).toHaveLength(0);
    });
  });

  describe('E15 · FirstExportUpsellBar verified copy, tiered ladder & plan_id protocol', () => {
    it('shows Free->Plus, Plus->Pro, Pro->Max with verified copy, hides Max/Ultra, and syncs plan & plan_id', async () => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <FirstExportUpsellBar studioId="design" placementId="cloud_web__artifact_ready__design__all__e15_deliverable" />
            <MonetizationGateModal />
          </I18nProvider>,
        );
      });

      const bar = host.querySelector('[data-testid="first-export-upsell-bar"]')!;
      expect(bar.textContent).not.toMatch(/20 concurrent|30\+|3 cloud deploys|Seedream|Nano Banana|HappyWan|GPT Image/i);
      expect(bar.textContent).toMatch(/image, video & audio/i);
      expect(bar.getAttribute('data-target-plan')).toBe('plus');
      expect(bar.getAttribute('data-placement-id')).toBe('cloud_web__artifact_ready__design__all__e15_deliverable');
      expect(deliverableUpsellStudioId('game-project')).toBe('game');
      expect(deliverableUpsellStudioId('asset-3d')).toBe('game');
      expect(deliverableUpsellStudioId('design-project')).toBe('design');
      expect(deliverableUpsellStudioId('motion-export')).toBe('motion');

      // Plus -> Pro (2K HD + Seedream 5.5) with plan=pro&plan_id=pro
      mocks.account = { state: 'signed-in', appUserId: 'user-plus', plan: 'plus', billingUnavailable: false };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <FirstExportUpsellBar studioId="design" placementId="cloud_web__artifact_ready__design__all__e15_deliverable" />
            <MonetizationGateModal />
          </I18nProvider>,
        );
      });
      const proBar = host.querySelector('[data-testid="first-export-upsell-bar"]')!;
      expect(proBar.getAttribute('data-target-plan')).toBe('pro');
      expect(proBar.textContent).toMatch(/2K/i);
      expect(proBar.textContent).toMatch(/flagship models/i);
      expect(proBar.textContent).not.toMatch(/Seedream|Nano Banana|HappyWan|GPT Image/i);
      await act(async () => { proBar.querySelector<HTMLButtonElement>('button')!.click(); });
      const proCta = document.querySelector<HTMLAnchorElement>('[data-testid="monetization-gate-cta"]')!;
      expect(new URL(proCta.href).searchParams.get('plan')).toBe('pro');
      expect(new URL(proCta.href).searchParams.get('plan_id')).toBe('pro');

      const cloudUrl = buildCloudSubscriptionUrl(
        { hookId: 'export_done_upsell', entryId: '33333333-4444-4555-8666-777777777777', studioId: 'design', placementId: 'cloud_web__artifact_ready__design__all__e15_deliverable' },
        { state: 'signed-in', authMode: 'dev', consoleUrl: 'https://open-design.ai' },
        { recommendedPlan: 'pro' },
      );
      expect(new URL(cloudUrl).searchParams.get('plan')).toBe('pro');
      expect(new URL(cloudUrl).searchParams.get('plan_id')).toBe('pro');
    });
  });

  describe('E20 · Real image resolution caps (1K / 2K / 4K)', () => {
    const nb3: Pick<Model, 'provider' | 'modality' | 'modelId'> = {
      provider: 'opendesign',
      modality: 'image',
      modelId: 'nano-banana-3',
    };
    const gptImage2: Pick<Model, 'provider' | 'modality' | 'modelId'> = {
      provider: 'opendesign',
      modality: 'image',
      modelId: 'gpt-image-2',
    };

    it('matches shared/image-resolution-cap.ts across Free, Plus (incl. gpt-image-2), Pro, Max, and BYOK', () => {
      // Free/Go -> 1K unlocked, 2K Pro, 4K Max
      expect(getImageResolutionLock({ model: nb3, value: '1K', account: { state: 'signed-in', plan: 'free' } })).toBeNull();
      expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan: 'free' } })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro', resolutionBucket: '2k' });
      expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan: 'free' } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max', resolutionBucket: '4k' });

      // Plus -> standard model 1K cap; gpt-image-2 gets 2K cap
      expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan: 'plus' } })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro' });
      expect(getImageResolutionLock({ model: gptImage2, value: '2K', account: { state: 'signed-in', plan: 'plus' } })).toBeNull();
      expect(getImageResolutionLock({ model: gptImage2, value: '4K', account: { state: 'signed-in', plan: 'plus' } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });

      // Pro -> 2K unlocked, 4K Max
      expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan: 'pro' } })).toBeNull();
      expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan: 'pro' } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });

      // Max -> 4K unlocked
      expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan: 'max' } })).toBeNull();

      // Non-OpenDesign BYOK -> never locked
      expect(getImageResolutionLock({ model: { provider: 'fal', modality: 'image', modelId: 'flux' }, value: '4K', account: { state: 'signed-in', plan: 'free' } })).toBeNull();

      // Suffixed / aliased plan names normalize via normalizePlanTier before cap lookup
      for (const plan of ['free_monthly', 'go-annual', 'go_monthly']) {
        expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan } })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro' });
        expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });
        expect(getImageResolutionLock({ model: nb3, value: '2K', providerPlan: plan })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro' });
      }
      for (const plan of ['plus_monthly', 'plus-annual', 'go-plus', 'go plus']) {
        expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan } })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro' });
        expect(getImageResolutionLock({ model: gptImage2, value: '2K', account: { state: 'signed-in', plan } })).toBeNull();
        expect(getImageResolutionLock({ model: gptImage2, value: '4K', account: { state: 'signed-in', plan } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });
        expect(getImageResolutionLock({ model: nb3, value: '2K', providerPlan: plan })).toMatchObject({ requiredPlan: 'pro', tierLabel: 'Pro' });
      }
      for (const plan of ['pro_yearly', 'pro_monthly', 'go-pro', 'go pro']) {
        expect(getImageResolutionLock({ model: nb3, value: '2K', account: { state: 'signed-in', plan } })).toBeNull();
        expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan } })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });
        expect(getImageResolutionLock({ model: nb3, value: '4K', providerPlan: plan })).toMatchObject({ requiredPlan: 'max', tierLabel: 'Max' });
      }
      for (const plan of ['max_monthly', 'ultra_yearly']) {
        expect(getImageResolutionLock({ model: nb3, value: '4K', account: { state: 'signed-in', plan } })).toBeNull();
      }
    });

    it('renders Pro/Max badges in GenerationParameters, keeps active resolution intact on locked click, and opens target-tier modal', async () => {
      const model: Model = {
        id: 'opendesign:nano-banana-3',
        provider: 'opendesign',
        modelId: 'nano-banana-3',
        label: 'Nano Banana 3',
        modality: 'image',
        source: 'live',
        mode: 'text-to-image',
        generationOptions: {
          delivery: 'native',
          fields: [
            {
              key: 'resolution',
              label: 'Resolution',
              kind: 'choice',
              default: '1K',
              choices: [
                { value: '1K', label: '1K' },
                { value: '2K', label: '2K' },
                { value: '4K', label: '4K' },
              ],
            },
          ],
        },
      };
      const onChange = vi.fn();
      const onLocked = (val: string, labelText: string, entryId?: string) => {
        const lock = getImageResolutionLock({ model, value: val, account: { state: 'signed-in', plan: 'plus' } });
        if (lock) {
          handleLockedResolutionGateClick({
            lock,
            labelText,
            entryId,
            isGuest: false,
            studioId: 'design',
            modality: 'image',
            pageName: 'creative_studio',
            v2Page: 'studio',
            v2Scene: 'image',
          });
        }
      };

      await act(async () => {
        root.render(
          <I18nProvider key="en-e20" initialLocale="en">
            <GenerationParameters
              model={model}
              draft={{ ...emptyParameters, values: { resolution: '1K' } }}
              layout="image-dock"
              renderImagePicker={({ panel }) => <div data-testid="dock-panel">{panel}</div>}
              isLockedResolution={val => Boolean(getImageResolutionLock({ model, value: val, account: { state: 'signed-in', plan: 'plus' } }))}
              lockedResolutionTier={val => getImageResolutionLock({ model, value: val, account: { state: 'signed-in', plan: 'plus' } })?.tierLabel}
              onLockedResolutionClick={onLocked}
              onChange={onChange}
            />
            <MonetizationGateModal />
          </I18nProvider>,
        );
      });

      expect(host.querySelector('[data-testid="resolution-lock-pro"]')?.textContent).toBe('Pro');
      expect(host.querySelector('[data-testid="resolution-lock-max"]')?.textContent).toBe('Max');

      // Verify image-dock suppresses the duplicate blue-purple Year-End strip under Resolution
      // (the left model picker column already renders the single popover-level Year-End footer).
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(BLACK_FRIDAY_STARTS_AT + 60_000);
      try {
        await act(async () => {
          root.render(
            <I18nProvider key="zh-e20" initialLocale="zh-CN">
              <GenerationParameters
                model={model}
                draft={{ ...emptyParameters, values: { resolution: '1K' } }}
                layout="image-dock"
                renderImagePicker={({ panel }) => <div data-testid="dock-panel">{panel}</div>}
                isLockedResolution={val => Boolean(getImageResolutionLock({ model, value: val, account: { state: 'signed-in', plan: 'plus' } }))}
                lockedResolutionTier={val => getImageResolutionLock({ model, value: val, account: { state: 'signed-in', plan: 'plus' } })?.tierLabel}
                onLockedResolutionClick={onLocked}
                onChange={onChange}
              />
              <MonetizationGateModal />
            </I18nProvider>,
          );
        });
        expect(host.querySelector('.om-resolution-yearend-hint')).toBeNull();
      } finally {
        vi.useRealTimers();
      }

      const fourKBtn = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="dock-panel"] button')].find(b => b.textContent?.includes('4K'))!;
      await act(async () => { fourKBtn.click(); });

      expect(onChange).not.toHaveBeenCalled();
      expect(getMonetizationGateSnapshot()).toMatchObject({
        kind: 'resolution',
        resolutionLabel: '4K',
        requiredPlan: 'max',
        placementId: 'cloud_web__studio__design__image__res_lock_4k',
      });
      const cta = document.querySelector<HTMLAnchorElement>('[data-testid="monetization-gate-cta"]')!;
      expect(new URL(cta.href).searchParams.get('od_placement_id')).toBe('cloud_web__studio__design__image__res_lock_4k');
      expect(new URL(cta.href).searchParams.get('plan')).toBe('max');
      expect(new URL(cta.href).searchParams.get('plan_id')).toBe('max');
    });
  });

  describe('E21 · Generation wait non-blocking upsell strip', () => {
    const runningJob: GenerationJob = {
      id: 'job-wait-1',
      projectId: 'proj-1',
      state: 'running',
      modality: 'video',
      prompt: 'Cinematic sunrise over neon Tokyo',
      model: { id: 'opendesign:seedance', provider: 'opendesign', modelId: 'seedance', label: 'Seedance', modality: 'video', source: 'live', mode: 'text-to-video' },
      assets: [],
      createdAt: 0,
      updatedAt: 0,
    };

    it('ladders Free->Plus, Plus->Pro, Pro->Max once at container level, hides inside AssetGenerationCard and Max/Ultra/Team, and suppresses alongside concurrency banner states', async () => {
      const onCancel = vi.fn();
      const secondRunningJob: GenerationJob = { ...runningJob, id: 'job-wait-2' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <div>
              <AssetGenerationCard job={runningJob} studioId="motion" pageName="creative_studio" onCancel={onCancel} onView={vi.fn()} />
              <AssetGenerationCard job={secondRunningJob} studioId="motion" pageName="creative_studio" onCancel={onCancel} onView={vi.fn()} />
              <GenerationWaitUpsellBar jobs={[runningJob, secondRunningJob]} studioId="motion" pageName="creative_studio" />
            </div>
          </I18nProvider>,
        );
      });

      // Mounted once at list/container level (not duplicated per AssetGenerationCard).
      const bars = host.querySelectorAll('[data-testid="e21-wait-upsell-bar"]');
      expect(bars).toHaveLength(1);
      const bar = bars[0]!;
      expect(bar.getAttribute('data-target-plan')).toBe('plus');
      expect(bar.getAttribute('data-placement-id')).toBe('cloud_web__studio__motion__video__wait_upsell');

      const dismiss = bar.querySelector<HTMLButtonElement>('button[aria-label]');
      expect(dismiss).not.toBeNull();
      await act(async () => { dismiss!.click(); });

      expect(host.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
      expect(onCancel).not.toHaveBeenCalled();

      // Suppressed whenever resolveConcurrencyQueueBannerState would show the concurrency notice:
      // 1) queueReason === 'concurrency_limit', 2) stage/phase === 'queued_concurrency', 3) saturated running slots.
      const concurrencyCases = [
        [runningJob, { ...secondRunningJob, state: 'queued' as const, queueReason: 'concurrency_limit' as const }],
        [runningJob, { ...secondRunningJob, state: 'queued' as const, phase: 'queued_concurrency' as const }],
        [runningJob, { ...secondRunningJob, state: 'queued' as const, stage: 'queued_concurrency' }],
        [
          runningJob,
          { ...runningJob, id: 'job-run-2' },
          { ...runningJob, id: 'job-run-3' },
          { ...runningJob, id: 'job-queued-saturated', state: 'queued' as const },
        ],
      ];
      for (const [idx, jobs] of concurrencyCases.entries()) {
        resetGenerationWaitUpsellDismissal();
        await act(async () => {
          root.render(
            <I18nProvider initialLocale="en">
              <GenerationWaitUpsellBar key={`concurrency-${idx}`} jobs={jobs} studioId="motion" pageName="creative_studio" />
            </I18nProvider>,
          );
        });
        expect(host.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
      }

      // Server-busy queueing does NOT show the concurrency banner, so E21 stays visible.
      resetGenerationWaitUpsellDismissal();
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GenerationWaitUpsellBar
              key="server-busy"
              jobs={[{ ...runningJob, state: 'queued', queueReason: 'server_busy' }]}
              studioId="motion"
              pageName="creative_studio"
            />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="e21-wait-upsell-bar"]')).not.toBeNull();

      // Plus -> Pro
      resetGenerationWaitUpsellDismissal();
      mocks.account = { state: 'signed-in', appUserId: 'user-plus', plan: 'plus', billingUnavailable: false };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GenerationWaitUpsellBar key="plus" jobs={[runningJob]} studioId="motion" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      const proWait = host.querySelector('[data-testid="e21-wait-upsell-bar"]');
      expect(proWait).not.toBeNull();
      expect(proWait!.getAttribute('data-target-plan')).toBe('pro');
      expect(proWait!.textContent).toMatch(/2K/i);
      expect(proWait!.textContent).not.toMatch(/Seedream|Nano Banana|HappyWan|GPT Image/i);

      // Pro -> Max
      resetGenerationWaitUpsellDismissal();
      mocks.account = { state: 'signed-in', appUserId: 'user-pro', plan: 'pro', billingUnavailable: false };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GenerationWaitUpsellBar key="pro" jobs={[runningJob]} studioId="motion" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      const maxWait = host.querySelector('[data-testid="e21-wait-upsell-bar"]');
      expect(maxWait).not.toBeNull();
      expect(maxWait!.getAttribute('data-target-plan')).toBe('max');

      // Max / Ultra / Team stay clean
      for (const topPlan of ['max', 'ultra', 'team']) {
        resetGenerationWaitUpsellDismissal();
        mocks.account = { state: 'signed-in', appUserId: `user-${topPlan}`, plan: topPlan, billingUnavailable: false };
        await act(async () => {
          root.render(
            <I18nProvider initialLocale="en">
              <GenerationWaitUpsellBar key={topPlan} jobs={[runningJob]} studioId="motion" pageName="creative_studio" />
            </I18nProvider>,
          );
        });
        expect(host.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
      }
    });

    it('shares E21 dismissal across mounted keep-alive instances', async () => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <div>
              <GenerationWaitUpsellBar jobs={[runningJob]} studioId="motion" pageName="creative_studio" />
              <GenerationWaitUpsellBar jobs={[runningJob]} studioId="motion" pageName="creative_studio" />
            </div>
          </I18nProvider>,
        );
      });
      const bars = host.querySelectorAll('[data-testid="e21-wait-upsell-bar"]');
      expect(bars).toHaveLength(2);
      const dismiss = bars[0]!.querySelector<HTMLButtonElement>('button[aria-label]');
      expect(dismiss).not.toBeNull();
      await act(async () => { dismiss!.click(); });
      expect(host.querySelectorAll('[data-testid="e21-wait-upsell-bar"]')).toHaveLength(0);
    });

    it('renders E21 inside the Motion MediaGenerator dialog for active jobs and suppresses it when concurrency queue banner is active', async () => {
      const activeJobs: GenerationJob[] = [runningJob];
      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes('models/capabilities')) return Response.json({ providers: [{ id: 'opendesign', available: true }], routes: {} });
        if (url.includes('/models?')) return Response.json({ models: [runningJob.model], nextOffset: null });
        if (url.includes('project/status')) return Response.json({ projectId: 'proj-1' });
        if (url.includes('/generations?')) return Response.json({ jobs: activeJobs });
        return Response.json({});
      });
      vi.stubGlobal('fetch', fetchMock);
      usePlayerStore.setState({ timelineProjectId: 'proj-1' });
      try {
        await act(async () => {
          root.render(
            <I18nProvider initialLocale="en">
              <MediaGenerator
                request={{ id: 'mg-e21-running', intent: 'generate', modality: 'video', prompt: 'sunrise' }}
                onClose={vi.fn()}
                onSettings={vi.fn()}
              />
            </I18nProvider>,
          );
        });
        const bar = host.querySelector('[data-testid="e21-wait-upsell-bar"]');
        expect(bar).not.toBeNull();
        expect(bar!.getAttribute('data-target-plan')).toBe('plus');
        expect(bar!.getAttribute('data-placement-id')).toBe('cloud_web__studio__motion__video__wait_upsell');
        expect(host.querySelector('[data-testid="concurrency-queue-upgrade-bar"]')).toBeNull();

        // Concurrency-limited queue job shows the concurrency banner and suppresses E21.
        activeJobs.splice(0, activeJobs.length, {
          ...runningJob,
          id: 'job-mg-conc',
          state: 'queued',
          phase: 'queued_busy',
          queueReason: 'concurrency_limit',
          concurrencyLimit: 3,
        });
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        resetGenerationWaitUpsellDismissal();
        await act(async () => {
          root.render(
            <I18nProvider initialLocale="en">
              <MediaGenerator
                request={{ id: 'mg-e21-concurrency', intent: 'generate', modality: 'video', prompt: 'sunrise' }}
                onClose={vi.fn()}
                onSettings={vi.fn()}
              />
            </I18nProvider>,
          );
        });
        expect(host.querySelector('[data-testid="concurrency-queue-upgrade-bar"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
      } finally {
        usePlayerStore.getState().reset();
        vi.unstubAllGlobals();
      }
    });

    it('normalizes suffixed and aliased plan strings across resolveUpsellAudience and resolveTieredUpsellAudience', () => {
      for (const plan of ['free', 'free_monthly', 'go', 'go_monthly', 'go-annual']) {
        expect(resolveUpsellAudience({ state: 'signed-in', plan })).toBe('free');
        expect(resolveTieredUpsellAudience({ state: 'signed-in', plan })).toEqual({ audience: 'free', targetTier: 'plus' });
      }
      for (const plan of ['plus', 'plus_monthly', 'plus-annual', 'go-plus', 'go_plus', 'go plus']) {
        expect(resolveUpsellAudience({ state: 'signed-in', plan })).toBeNull();
        expect(resolveTieredUpsellAudience({ state: 'signed-in', plan })).toEqual({ audience: 'free', targetTier: 'pro' });
      }
      for (const plan of ['pro', 'pro_monthly', 'pro-yearly', 'go-pro', 'go_pro', 'go pro']) {
        expect(resolveUpsellAudience({ state: 'signed-in', plan })).toBeNull();
        expect(resolveTieredUpsellAudience({ state: 'signed-in', plan })).toEqual({ audience: 'free', targetTier: 'max' });
      }
      for (const plan of ['max', 'max_monthly', 'ultra', 'ultra_yearly', 'team', 'team_pro', 'enterprise', 'unknown_plan', '', '   ', undefined]) {
        expect(resolveUpsellAudience({ state: 'signed-in', plan })).toBeNull();
        expect(resolveTieredUpsellAudience({ state: 'signed-in', plan })).toBeNull();
      }
    });
  });

  describe('E22 · Template usage cold-start + persistent +1 + returning Free/Go soft upsell', () => {
    it('produces deterministic seed in [160, 1680], respects ?templates=real, and persists +1 across remount', async () => {
      const seedA = templateSeedUsageCount('plants-vs-zombies');
      const seedB = templateSeedUsageCount('plants-vs-zombies');
      expect(seedA).toBe(seedB);
      expect(seedA).toBeGreaterThanOrEqual(160);
      expect(seedA).toBeLessThanOrEqual(1680);
      expect(getTemplateUsageCount('plants-vs-zombies', { search: '' })).toBe(seedA);
      expect(getTemplateUsageCount('plants-vs-zombies', { search: '?templates=real' })).toBe(0);

      await act(async () => {
        root.render(<I18nProvider initialLocale="zh-CN"><TemplateUsageBadge templateId="plants-vs-zombies" /></I18nProvider>);
      });
      const badge = host.querySelector('[data-testid="template-usage-count"]')!;
      const before = Number(badge.getAttribute('data-usage-count'));
      expect(before).toBe(seedA);
      // Compact number only in visible text; full localized label preserved in title & aria-label.
      expect(badge.textContent?.trim()).not.toContain('人用过');
      expect(badge.getAttribute('title')).toContain('人用过');
      expect(badge.getAttribute('aria-label')).toContain('人用过');

      await act(async () => { recordTemplateUsage('plants-vs-zombies'); });
      const after = Number(host.querySelector('[data-testid="template-usage-count"]')!.getAttribute('data-usage-count'));
      expect(after).toBe(seedA + 1);

      // Remounting reads the persisted +1 increment from localStorage.
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      await act(async () => {
        root.render(<I18nProvider initialLocale="zh-CN"><TemplateUsageBadge templateId="plants-vs-zombies" /></I18nProvider>);
      });
      expect(Number(host.querySelector('[data-testid="template-usage-count"]')!.getAttribute('data-usage-count'))).toBe(seedA + 1);
    });

    it('shows ReturningUserUpsellBar only for Free/Go with >= 2 sessions, enforces 7-day cooldown, and carries e22 placementId', async () => {
      // < 2 sessions -> hidden
      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><ReturningUserUpsellBar historyCount={1} studioId="super_agent" /></I18nProvider>);
      });
      expect(host.querySelector('[data-testid="e22-returning-upsell-bar"]')).toBeNull();

      // >= 2 sessions -> shown
      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><ReturningUserUpsellBar historyCount={3} studioId="super_agent" /></I18nProvider>);
      });
      const bar = host.querySelector('[data-testid="e22-returning-upsell-bar"]')!;
      expect(bar).not.toBeNull();
      expect(bar.getAttribute('data-placement-id')).toBe('cloud_web__returning__super_agent__all__e22_soft_upsell');

      const dismiss = bar.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!;
      await act(async () => { dismiss.click(); });
      expect(host.querySelector('[data-testid="e22-returning-upsell-bar"]')).toBeNull();
      expect(isReturningUpsellInCooldown('user-wave2', Date.now() + 3 * 24 * 60 * 60 * 1000)).toBe(true);
      expect(isReturningUpsellInCooldown('user-wave2', Date.now() + RETURNING_UPSELL_COOLDOWN_MS + 1000)).toBe(false);
    });

    it('keys E22 storage by userId and re-evaluates cooldown when the account changes', async () => {
      mocks.account = {
        state: 'signed-in',
        userId: 'acct-one',
        plan: 'free',
        billingUnavailable: false,
        user: { email: 'shared@example.com' },
      };
      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><ReturningUserUpsellBar historyCount={3} studioId="super_agent" /></I18nProvider>);
      });
      const bar = host.querySelector('[data-testid="e22-returning-upsell-bar"]');
      expect(bar).not.toBeNull();
      await act(async () => {
        bar!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click();
      });
      expect(host.querySelector('[data-testid="e22-returning-upsell-bar"]')).toBeNull();
      expect(isReturningUpsellInCooldown('acct-one')).toBe(true);
      expect(isReturningUpsellInCooldown('shared@example.com')).toBe(false);

      mocks.account = {
        state: 'signed-in',
        userId: 'acct-two',
        plan: 'free',
        billingUnavailable: false,
        user: { email: 'shared@example.com' },
      };
      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><ReturningUserUpsellBar historyCount={3} studioId="super_agent" /></I18nProvider>);
      });
      expect(host.querySelector('[data-testid="e22-returning-upsell-bar"]')).not.toBeNull();
    });

    it('hides E22 locally without persisting when the private storage epoch has moved', async () => {
      mocks.account = {
        state: 'signed-in',
        userId: 'acct-stale-epoch',
        plan: 'free',
        billingUnavailable: false,
      };
      await act(async () => {
        root.render(<I18nProvider initialLocale="en"><ReturningUserUpsellBar historyCount={3} studioId="super_agent" /></I18nProvider>);
      });
      const bar = host.querySelector('[data-testid="e22-returning-upsell-bar"]');
      expect(bar).not.toBeNull();
      const storage = safeLocalStorage()!;
      const previousScope = storage.getItem(PRIVATE_SCOPE_STORAGE_KEY);
      storage.setItem(PRIVATE_SCOPE_STORAGE_KEY, 'moved-private-scope');
      try {
        await act(async () => {
          bar!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click();
        });
      } finally {
        if (previousScope === null) storage.removeItem(PRIVATE_SCOPE_STORAGE_KEY);
        else storage.setItem(PRIVATE_SCOPE_STORAGE_KEY, previousScope);
      }
      expect(host.querySelector('[data-testid="e22-returning-upsell-bar"]')).toBeNull();
      expect(isReturningUpsellInCooldown('acct-stale-epoch')).toBe(false);
    });
  });

  describe('MonetizationGatePresentation · hasEntitlementImproved plan-alias normalization', () => {
    it('normalizes aliased plans, compares rank against requiredPlan, and fails closed on unknown or same-tier plans', () => {
      const signedIn = (plan: string | undefined, balance?: string) => ({
        state: 'signed-in' as const,
        plan,
        balance,
        billingUnavailable: false,
      });

      // Lower-tier aliases must NOT unlock Pro/Max plan or resolution gates
      for (const alias of ['Go Plus', 'go_plus', 'plus_monthly', 'go_monthly']) {
        expect(hasEntitlementImproved('plan', 'free', null, null, signedIn(alias), { requiredPlan: 'pro' })).toBe(false);
        expect(hasEntitlementImproved('resolution', 'free', null, null, signedIn(alias), { requiredPlan: 'pro' })).toBe(false);
        expect(hasEntitlementImproved('balance', 'free', null, null, signedIn(alias), { reason: 'plan_not_included', requiredPlan: 'pro' })).toBe(false);
      }
      expect(hasEntitlementImproved('resolution', 'plus_monthly', null, null, signedIn('pro_yearly'), { requiredPlan: 'max' })).toBe(false);
      expect(hasEntitlementImproved('plan', 'plus_monthly', null, null, signedIn('pro_yearly'), { requiredPlan: 'max' })).toBe(false);

      // Genuine upgrades through aliased plan strings unlock matching gates
      expect(hasEntitlementImproved('plan', 'free', null, null, signedIn('go_monthly'), { requiredPlan: 'go' })).toBe(true);
      expect(hasEntitlementImproved('plan', 'free', null, null, signedIn('go_monthly'))).toBe(false);
      expect(hasEntitlementImproved('plan', 'free', null, null, signedIn('Go Plus'))).toBe(true);
      expect(hasEntitlementImproved('plan', 'go_monthly', null, null, signedIn('plus_monthly'), { requiredPlan: 'plus' })).toBe(true);
      expect(hasEntitlementImproved('plan', 'Go Plus', null, null, signedIn('pro_yearly'), { requiredPlan: 'pro' })).toBe(true);
      expect(hasEntitlementImproved('resolution', 'plus_monthly', null, null, signedIn('pro_yearly'), { requiredPlan: 'pro' })).toBe(true);
      expect(hasEntitlementImproved('plan', 'pro_yearly', null, null, signedIn('go_max'), { requiredPlan: 'max' })).toBe(true);
      expect(hasEntitlementImproved('resolution', 'pro_yearly', null, null, signedIn('go_max'), { requiredPlan: 'max' })).toBe(true);
      expect(hasEntitlementImproved('resolution', 'pro', null, null, signedIn('ultra_yearly'), { requiredPlan: 'max' })).toBe(true);

      // Same-tier alias swaps and downgrades must NOT count as improvements
      expect(hasEntitlementImproved('plan', 'plus', null, null, signedIn('plus_monthly'), { requiredPlan: 'plus' })).toBe(false);
      expect(hasEntitlementImproved('resolution', 'pro', null, null, signedIn('pro_yearly'), { requiredPlan: 'pro' })).toBe(false);
      expect(hasEntitlementImproved('concurrency', 'plus', null, null, signedIn('Go Plus'))).toBe(false);
      expect(hasEntitlementImproved('balance', 'plus', 5, null, signedIn('plus_monthly', '5'))).toBe(false);
      expect(hasEntitlementImproved('plan', 'pro', null, null, signedIn('plus_monthly'), { requiredPlan: 'plus' })).toBe(false);

      // Unknown / 'other' / undefined plans fail closed on plan/resolution/concurrency gates
      for (const unknownPlan of [undefined, '', 'team', 'enterprise', 'custom_vip']) {
        expect(hasEntitlementImproved('plan', 'free', null, null, signedIn(unknownPlan), { requiredPlan: 'pro' })).toBe(false);
        expect(hasEntitlementImproved('resolution', 'plus', null, null, signedIn(unknownPlan), { requiredPlan: 'max' })).toBe(false);
        expect(hasEntitlementImproved('concurrency', 'free', null, null, signedIn(unknownPlan))).toBe(false);
        expect(hasEntitlementImproved('plan', unknownPlan, null, null, signedIn('pro_yearly'), { requiredPlan: 'pro' })).toBe(false);
      }
      // Balance top-up still recovers even for unknown/enterprise plan labels
      expect(hasEntitlementImproved('balance', 'enterprise', 0, null, signedIn('enterprise', '10'))).toBe(true);
    });
  });
});
