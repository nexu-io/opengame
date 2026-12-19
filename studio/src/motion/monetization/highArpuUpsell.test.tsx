// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2_AREAS, V2_ELEMENTS, V2_HOOK_IDS, V2_NAV_TARGETS, V2_PAGES } from '../../../../tracking/v2/enums.ts';
import { Menu } from '../../components/ui/Menu';
import { I18nProvider } from '../../i18n/I18n';
import { preloadAllLocales, translate } from '../../i18n/messages';
import { languages } from '../../i18n/manifest';
import { V2RouteContext } from '../../router/V2RouteContext';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import { safeLocalStorage } from '../../utils/safeStorage';
import { YearEndAccountMenuItem } from '../BalanceEntry';
import { BLACK_FRIDAY_ENDS_AT, BLACK_FRIDAY_STARTS_AT } from '../campaignAttribution';
import { FirstExportUpsellBar, resetFirstExportUpsellDismissal } from './FirstExportUpsellBar';
import { AccountTierUpgradeBar } from './AccountTierUpgradeBar';
import { MonthlyToAnnualNudgeBar } from './MonthlyToAnnualNudgeBar';
import {
  ANNUAL_NUDGE_COOLDOWN_MS,
  accountMenuLowQuotaPlacementId,
  accountTierUpgradePlacementId,
  annualNudgePlacementId,
  deliverableAnnualStudioId,
  resetAccountTierUpgradeStateForTest,
  resetAnnualNudgeSessionForTest,
  resetAnnualNudgeStateForTest,
  resolveMonthlyToAnnualPlan,
  resolveTierUpgradeOffer,
} from './highArpuUpsell';

const mocks = vi.hoisted(() => ({
  account: null as Record<string, unknown> | null,
  reportEntitlementGateView: vi.fn(),
  reportEntitlementGateClick: vi.fn(),
  trackV2ElementViewedWithEntryId: vi.fn((props: { entry_id?: string }) => ({
    status: 'queued' as const,
    entryId: props.entry_id,
  })),
  trackV2ElementViewed: vi.fn(() => 'queued' as const),
  trackV2ElementClicked: vi.fn(() => 'queued' as const),
  isTrackingV2Active: vi.fn(() => true),
  isTrackingV2Protocol: vi.fn(() => true),
  trackMotion: vi.fn(async () => 'queued'),
}));

vi.mock('../AccountSettings', () => ({
  useAccountSummary: () => ({ account: mocks.account, refresh: vi.fn() }),
}));

vi.mock('../pageTracking', () => ({
  reportEntitlementGateView: mocks.reportEntitlementGateView,
  reportEntitlementGateClick: mocks.reportEntitlementGateClick,
}));

vi.mock('../tracking', () => ({
  trackMotion: mocks.trackMotion,
}));

vi.mock('../trackingV2', async importOriginal => {
  const actual = await importOriginal<typeof import('../trackingV2')>();
  return {
    ...actual,
    isTrackingV2Active: mocks.isTrackingV2Active,
    isTrackingV2Protocol: mocks.isTrackingV2Protocol,
    onTrackingV2Activated: vi.fn(() => () => {}),
    trackV2ElementViewedWithEntryId: mocks.trackV2ElementViewedWithEntryId,
    trackV2ElementViewed: mocks.trackV2ElementViewed,
    trackV2ElementClicked: mocks.trackV2ElementClicked,
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function expectInV2Dictionary(props: Record<string, unknown>) {
  expect((V2_PAGES as readonly string[]).includes(String(props.page))).toBe(true);
  expect((V2_AREAS as readonly string[]).includes(String(props.area))).toBe(true);
  expect((V2_ELEMENTS as readonly string[]).includes(String(props.element))).toBe(true);
  expect((V2_HOOK_IDS as readonly string[]).includes(String(props.hook_id))).toBe(true);
  if (props.nav_target !== undefined) {
    expect((V2_NAV_TARGETS as readonly string[]).includes(String(props.nav_target))).toBe(true);
  }
}

describe('E25 + E26 high-ARPU upsell resolvers & components', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await preloadAllLocales();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BLACK_FRIDAY_STARTS_AT + 60 * 60 * 1000);
    vi.clearAllMocks();
    mocks.isTrackingV2Active.mockReturnValue(true);
    mocks.isTrackingV2Protocol.mockReturnValue(true);
    mocks.trackV2ElementViewedWithEntryId.mockImplementation((props: { entry_id?: string }) => ({
      status: 'queued' as const,
      entryId: props.entry_id,
    }));
    resetAnnualNudgeStateForTest();
    resetAccountTierUpgradeStateForTest();
    resetFirstExportUpsellDismissal();
    setCachedCloudDisklessMode(true);
    safeLocalStorage()?.clear();
    mocks.account = null;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    document.body.innerHTML = '';
    setCachedCloudDisklessMode(null);
    resetAnnualNudgeStateForTest();
    resetAccountTierUpgradeStateForTest();
    resetFirstExportUpsellDismissal();
    vi.useRealTimers();
  });

  describe('audience & placement resolvers', () => {
    it('resolves E25 strictly for signed-in monthly paid subscribers only', () => {
      for (const plan of ['go', 'plus', 'pro', 'max', 'ultra'] as const) {
        expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan, billingInterval: 'month' })).toBe(plan);
        expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan, billingInterval: 'year' })).toBeNull();
        expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan })).toBeNull();
      }
      expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan: 'plus_monthly' })).toBe('plus');
      expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan: 'plus_annual' })).toBeNull();
      expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan: 'free', billingInterval: 'month' })).toBeNull();
      expect(resolveMonthlyToAnnualPlan({ state: 'signed-in', plan: 'plus', billingInterval: 'month', billingUnavailable: true })).toBeNull();
      expect(resolveMonthlyToAnnualPlan({ state: 'signed-out' })).toBeNull();
      expect(resolveMonthlyToAnnualPlan(null)).toBeNull();
    });

    it('resolves E26 tier ladder strictly for signed-in Plus / Pro / Max only', () => {
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'plus' })?.targetPlan).toBe('pro');
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'pro' })?.targetPlan).toBe('max');
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'max' })?.targetPlan).toBe('ultra');
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'ultra' })).toBeNull();
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'free' })).toBeNull();
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'go' })).toBeNull();
      expect(resolveTierUpgradeOffer({ state: 'signed-in', plan: 'plus', billingUnavailable: true })).toBeNull();
      expect(resolveTierUpgradeOffer({ state: 'signed-out' })).toBeNull();
    });

    it('builds canonical od_placement_id values for E25 and E26', () => {
      expect(deliverableAnnualStudioId('game-project')).toBe('game');
      expect(deliverableAnnualStudioId('design-project')).toBe('design');
      expect(deliverableAnnualStudioId('motion-export')).toBe('motion');
      expect(annualNudgePlacementId('game')).toBe('cloud_web__annual_nudge__game__all__e25_monthly_to_annual');
      expect(accountTierUpgradePlacementId('pro')).toBe('cloud_web__account__all__all__e26_tier_upgrade_pro');
      expect(accountMenuLowQuotaPlacementId('ultra')).toBe('cloud_web__account_menu__all__all__e26_low_quota_ultra');
    });
  });

  describe('E25 MonthlyToAnnualNudgeBar', () => {
    it('renders for monthly Plus with official zh-CN copy, full URL params, and V2 tracking', async () => {
      mocks.account = {
        state: 'signed-in',
        authMode: 'oidc',
        appUserId: 'usr_plus_m',
        plan: 'plus',
        billingInterval: 'month',
      };

      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <V2RouteContext.Provider
              value={{
                arrival: { arrivalKey: 'chat:game', page: 'chat', scene: 'game', studio: 'game', workType: 'game' },
                suppressed: false,
              }}
            >
              <MonthlyToAnnualNudgeBar artifactId="game:g-101" artifactKind="game-project" pageName="creative_studio" />
            </V2RouteContext.Provider>
          </I18nProvider>,
        );
      });

      const bar = host.querySelector<HTMLElement>('[data-testid="e25-monthly-to-annual-bar"]');
      expect(bar).not.toBeNull();
      expect(bar!.textContent).toContain('转为年付 · 低至 4 折，剩余周期按比例折抵');
      expect(bar!.textContent).not.toContain('立省 60%');
      expect(bar!.textContent).not.toContain('全场 4 折');

      const link = bar!.querySelector<HTMLAnchorElement>('a')!;
      expect(link.textContent).toBe('转为年付');
      const url = new URL(link.href);
      expect(url.pathname).toBe('/auth/upgrade-handoff');
      expect(url.searchParams.get('targetPath')).toBe('/zh/pricing');
      expect(url.searchParams.get('plan')).toBe('plus');
      expect(url.searchParams.get('plan_id')).toBe('plus');
      expect(url.searchParams.get('interval')).toBe('yearly');
      expect(url.searchParams.get('billing_interval')).toBe('yearly');
      expect(url.searchParams.get('billing_cycle')).toBe('yearly');
      expect(url.searchParams.get('od_placement_id')).toBe('cloud_web__annual_nudge__game__all__e25_monthly_to_annual');

      expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledTimes(1);
      const [viewProps, viewCtx] = mocks.trackV2ElementViewedWithEntryId.mock.calls[0]!;
      expectInV2Dictionary(viewProps as Record<string, unknown>);
      expect(viewCtx).toEqual({ studio: 'game', viewKey: 'e25_monthly_to_annual:game:plus' });

      link.addEventListener('click', event => event.preventDefault());
      await act(async () => { link.click(); });
      expect(mocks.trackV2ElementClicked).toHaveBeenCalledTimes(1);
      const [clickProps] = mocks.trackV2ElementClicked.mock.calls[0]!;
      expectInV2Dictionary(clickProps as Record<string, unknown>);
      expect(clickProps).toMatchObject({
        page: 'chat',
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'artifact_upgrade',
        nav_target: 'pricing',
        entry_id: viewProps.entry_id,
      });
    });

    it('stays hidden for annual subscribers, Free, and guests, and is mutually exclusive with FirstExportUpsellBar', async () => {
      // Annual Plus -> hidden
      mocks.account = { state: 'signed-in', appUserId: 'usr_annual', plan: 'plus', billingInterval: 'year' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MonthlyToAnnualNudgeBar artifactId="a-annual" artifactKind="game-project" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).toBeNull();

      // Free user -> E25 hidden, FirstExportUpsellBar visible
      mocks.account = { state: 'signed-in', appUserId: 'usr_free', plan: 'free' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <div>
              <FirstExportUpsellBar studioId="game" />
              <MonthlyToAnnualNudgeBar artifactId="a-free" artifactKind="game-project" />
            </div>
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).toBeNull();

      // Monthly Go -> E25 visible, FirstExportUpsellBar hidden (strictly mutually exclusive)
      mocks.account = { state: 'signed-in', appUserId: 'usr_go_m', plan: 'go', billingInterval: 'month' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <div>
              <FirstExportUpsellBar studioId="game" />
              <MonthlyToAnnualNudgeBar artifactId="a-go" artifactKind="game-project" />
            </div>
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).not.toBeNull();

      // Guest -> hidden
      mocks.account = { state: 'signed-out' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MonthlyToAnnualNudgeBar artifactId="a-guest" artifactKind="game-project" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).toBeNull();
    });

    it('caps impressions to once per 7 days per account and silences for 7 days on dismiss via safeLocalStorage()', async () => {
      mocks.account = { state: 'signed-in', appUserId: 'usr_cap', plan: 'pro', billingInterval: 'month' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <div>
              <MonthlyToAnnualNudgeBar artifactId="art-1" artifactKind="game-project" />
              <MonthlyToAnnualNudgeBar artifactId="art-2" artifactKind="design-project" />
            </div>
          </I18nProvider>,
        );
      });
      // Only one deliverable bar displays in the same view
      expect(host.querySelectorAll('[data-testid="e25-monthly-to-annual-bar"]')).toHaveLength(1);

      // Simulate reload within 7 days: stays suppressed
      await act(async () => { root.unmount(); });
      resetAnnualNudgeSessionForTest();
      root = createRoot(host);
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MonthlyToAnnualNudgeBar artifactId="art-3" artifactKind="motion-export" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).toBeNull();

      // Advance 7 days -> eligible again, then dismiss -> silenced for another 7 days
      vi.setSystemTime(Date.now() + ANNUAL_NUDGE_COOLDOWN_MS + 1000);
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MonthlyToAnnualNudgeBar artifactId="art-4" artifactKind="design-project" />
          </I18nProvider>,
        );
      });
      const bar = host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')!;
      expect(bar).not.toBeNull();
      const dismissBtn = bar.querySelector<HTMLButtonElement>(`button[aria-label="${translate('zh-CN', 'Dismiss')}"]`)!;
      await act(async () => { dismissBtn.click(); });
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).toBeNull();
      expect(safeLocalStorage()?.getItem('opendesign.e25-annual-nudge.v1:usr_cap')).toContain('dismissedUntil');

      // Different account is completely unaffected
      mocks.account = { state: 'signed-in', appUserId: 'usr_other', plan: 'max', billingInterval: 'month' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <MonthlyToAnnualNudgeBar artifactId="art-5" artifactKind="motion-project" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="e25-monthly-to-annual-bar"]')).not.toBeNull();
    });
  });

  describe('E26 Placement A: AccountTierUpgradeBar (/account balance view)', () => {
    it.each([
      {
        currentPlan: 'plus',
        targetPlan: 'pro',
        expectedText: '升级 Pro，解锁 2K 超清生图、旗舰模型与高速队列',
      },
      {
        currentPlan: 'pro',
        targetPlan: 'max',
        expectedText: '升级 Max，解锁 4K 超清生图与更大额度',
      },
      {
        currentPlan: 'max',
        targetPlan: 'ultra',
        expectedText: '升级 Ultra，解锁更高并发与大额创作额度',
      },
    ])('recommends $targetPlan for $currentPlan subscriber with full attribution, dismissal, and V2 tracking', async ({
      currentPlan,
      targetPlan,
      expectedText,
    }) => {
      const account = {
        state: 'signed-in' as const,
        authMode: 'oidc' as const,
        appUserId: `usr_${currentPlan}`,
        plan: currentPlan,
      };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <AccountTierUpgradeBar account={account} />
          </I18nProvider>,
        );
      });

      const bar = host.querySelector<HTMLElement>('[data-testid="e26-account-tier-upgrade-bar"]');
      expect(bar).not.toBeNull();
      expect(bar!.textContent).toContain(expectedText);
      expect(bar!.textContent).toContain('低至 4 折');
      expect(bar!.textContent).not.toContain('立省 60%');
      expect(bar!.textContent).not.toContain('全场 4 折');

      const link = bar!.querySelector<HTMLAnchorElement>('a')!;
      const url = new URL(link.href);
      expect(url.searchParams.get('plan')).toBe(targetPlan);
      expect(url.searchParams.get('plan_id')).toBe(targetPlan);
      expect(url.searchParams.get('interval')).toBe('yearly');
      expect(url.searchParams.get('billing_interval')).toBe('yearly');
      expect(url.searchParams.get('billing_cycle')).toBe('yearly');
      expect(url.searchParams.get('od_placement_id')).toBe(`cloud_web__account__all__all__e26_tier_upgrade_${targetPlan}`);

      expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledTimes(1);
      const [viewProps] = mocks.trackV2ElementViewedWithEntryId.mock.calls[0]!;
      expectInV2Dictionary(viewProps as Record<string, unknown>);

      link.addEventListener('click', event => event.preventDefault());
      await act(async () => { link.click(); });
      expect(mocks.trackV2ElementClicked).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 'account',
          area: 'account',
          element: 'upgrade',
          hook_id: 'workspace_upgrade',
          nav_target: 'pricing',
          entry_id: viewProps.entry_id,
        }),
        { studio: 'none' },
      );

      const dismissBtn = bar!.querySelector<HTMLButtonElement>(`button[aria-label="${translate('zh-CN', 'Dismiss')}"]`)!;
      await act(async () => { dismissBtn.click(); });
      expect(host.querySelector('[data-testid="e26-account-tier-upgrade-bar"]')).toBeNull();
    });

    it('does not render for Free, Go, Ultra, or signed-out accounts', async () => {
      for (const account of [
        { state: 'signed-in' as const, plan: 'free' },
        { state: 'signed-in' as const, plan: 'go' },
        { state: 'signed-in' as const, plan: 'ultra' },
        { state: 'signed-out' as const },
      ]) {
        await act(async () => {
          root.render(
            <I18nProvider initialLocale="zh-CN">
              <AccountTierUpgradeBar account={account} />
            </I18nProvider>,
          );
        });
        expect(host.querySelector('[data-testid="e26-account-tier-upgrade-bar"]')).toBeNull();
      }
    });
  });

  describe('E26 Placement B: BalanceEntry low-quota <=25% tier upsell', () => {
    it.each([
      { plan: 'plus', targetPlan: 'pro', title: '额度偏低 · 升级 Pro', subtitle: '解锁 2K 超清生图、旗舰模型与高速队列' },
      { plan: 'pro', targetPlan: 'max', title: '额度偏低 · 升级 Max', subtitle: '解锁 4K 超清生图与更大额度' },
      { plan: 'max', targetPlan: 'ultra', title: '额度偏低 · 升级 Ultra', subtitle: '解锁更高并发与大额创作额度' },
    ])('shows $plan -> $targetPlan low-quota upsell during and outside campaign with strict URL params', async ({
      plan,
      targetPlan,
      title,
      subtitle,
    }) => {
      mocks.account = { state: 'signed-in', authMode: 'oidc', appUserId: `u_${plan}`, plan };

      // 1. Inside campaign window: shows "低至 4 折"
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <Menu open trigger={<button type="button">menu</button>}>
              <YearEndAccountMenuItem plan={plan} billingInterval="month" share={0.2} trackingPage="explore" />
            </Menu>
          </I18nProvider>,
        );
      });
      const item = document.querySelector<HTMLAnchorElement>('[data-testid="account-yearend-offer"]')!;
      expect(item).not.toBeNull();
      expect(item.textContent).toContain(title);
      expect(item.textContent).toContain(subtitle);
      expect(item.textContent).toContain('低至 4 折');
      expect(item.textContent).not.toContain('立省 60%');
      expect(item.textContent).not.toContain('全场 4 折');

      const url = new URL(item.href);
      expect(url.searchParams.get('plan')).toBe(targetPlan);
      expect(url.searchParams.get('plan_id')).toBe(targetPlan);
      expect(url.searchParams.get('interval')).toBe('yearly');
      expect(url.searchParams.get('billing_interval')).toBe('yearly');
      expect(url.searchParams.get('billing_cycle')).toBe('yearly');
      expect(url.searchParams.get('od_placement_id')).toBe(`cloud_web__account_menu__all__all__e26_low_quota_${targetPlan}`);

      item.addEventListener('click', event => event.preventDefault());
      await act(async () => { item.click(); });
      expect(mocks.trackV2ElementViewed).toHaveBeenCalledTimes(1);
      expect(mocks.trackV2ElementClicked).toHaveBeenCalledTimes(1);
      expect(mocks.trackV2ElementClicked.mock.calls[0]![0]).toMatchObject({
        area: 'user_menu',
        element: 'upgrade',
        nav_target: 'pricing',
        hook_id: 'pricing_cta',
        entry_id: (mocks.trackV2ElementViewed.mock.calls[0]![0] as { entry_id: string }).entry_id,
      });

      // 2. Outside campaign window: still renders low-quota tier recommendation without campaign discount badge
      vi.setSystemTime(BLACK_FRIDAY_ENDS_AT + 60_000);
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <Menu open trigger={<button type="button">menu</button>}>
              <YearEndAccountMenuItem key="off-season" plan={plan} billingInterval="year" share={0.18} trackingPage="explore" />
            </Menu>
          </I18nProvider>,
        );
      });
      const offSeasonItem = document.querySelector<HTMLAnchorElement>('[data-testid="account-yearend-offer"]')!;
      expect(offSeasonItem).not.toBeNull();
      expect(offSeasonItem.textContent).toContain(title);
      expect(offSeasonItem.textContent).not.toContain('低至 4 折');
      expect(new URL(offSeasonItem.href).searchParams.get('plan_id')).toBe(targetPlan);
    });

    it('keeps Ultra hidden and preserves Free / normal-quota behavior', async () => {
      mocks.account = { state: 'signed-in', authMode: 'oidc', appUserId: 'u_ultra', plan: 'ultra' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <Menu open trigger={<button type="button">menu</button>}>
              <YearEndAccountMenuItem plan="ultra" share={0.1} trackingPage="explore" />
            </Menu>
          </I18nProvider>,
        );
      });
      expect(document.querySelector('[data-testid="account-yearend-offer"]')).toBeNull();

      // Plus with healthy quota (60%) keeps standard campaign copy without E26 low-quota placement
      mocks.account = { state: 'signed-in', authMode: 'oidc', appUserId: 'u_plus_ok', plan: 'plus' };
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <Menu open trigger={<button type="button">menu</button>}>
              <YearEndAccountMenuItem plan="plus" share={0.6} trackingPage="explore" />
            </Menu>
          </I18nProvider>,
        );
      });
      const healthyItem = document.querySelector<HTMLAnchorElement>('[data-testid="account-yearend-offer"]')!;
      expect(healthyItem).not.toBeNull();
      expect(healthyItem.getAttribute('data-target-plan')).toBeNull();
      expect(healthyItem.textContent).toContain('年终特惠 · 低至 4 折');
    });
  });

  describe('11-locale localization completeness & evergreen copy guardrails', () => {
    const newKeys = [
      'Switch to Annual · Up to 60% off, prorated credit for remaining time',
      'Switch to annual billing offer',
      'Recommended plan upgrade',
      'Upgrade to Max',
      'Upgrade to Pro for 2K HD images, flagship models & priority queue',
      'Upgrade to Max for 4K ultra-HD images & larger quota',
      'Upgrade to Ultra for higher concurrency & heavy-duty quota',
      'Quota running low · Upgrade to Pro',
      'Quota running low · Upgrade to Max',
      'Quota running low · Upgrade to Ultra',
      'Unlock 2K HD images, flagship models & priority queue',
      'Unlock 4K ultra-HD images & larger quota',
      'Unlock higher concurrency & heavy-duty quota',
    ] as const;

    const forbiddenModelNames = /seedream|nano\s*banana|happy\s*wan|magi-?2|glm-?5|minimax|deepseek|gpt\s*image/i;

    it('provides non-empty evergreen localized copy without specific model names in all 11 locales', () => {
      for (const key of newKeys) {
        expect(key).not.toMatch(forbiddenModelNames);
      }
      for (const { locale } of languages) {
        if (locale === 'en') continue;
        for (const key of newKeys) {
          const localized = translate(locale, key);
          expect(localized.trim(), `${locale}: ${key}`).not.toBe('');
          expect(localized, `${locale}: ${key}`).not.toBe(key);
          expect(localized, `${locale}: ${key} must not name specific models`).not.toMatch(forbiddenModelNames);
          expect(localized, `${locale}: ${key} must not hardcode flat 60% off`).not.toMatch(/立省\s*60%|全场\s*4\s*折/);
        }
      }
    });
  });
});
