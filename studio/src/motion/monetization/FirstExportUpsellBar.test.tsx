// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18n';
import { V2RouteContext } from '../../router/V2RouteContext';
import { safeLocalStorage } from '../../utils/safeStorage';
import { PRIVATE_SCOPE_STORAGE_KEY } from '../privateAccountStorage';
import {
  FIRST_EXPORT_UPSELL_COOLDOWN_MS,
  FirstExportUpsellBar,
  isFirstExportUpsellInCooldown,
  resetFirstExportUpsellDismissal,
} from './FirstExportUpsellBar';

const mocks = vi.hoisted(() => ({
  account: { state: 'signed-in', plan: 'free', billingUnavailable: false } as Record<string, unknown>,
  openBalanceGate: vi.fn(),
  reportEntitlementGateView: vi.fn(),
  reportEntitlementGateClick: vi.fn(),
  isTrackingV2Protocol: vi.fn(() => true),
  trackV2ElementViewedWithEntryId: vi.fn((props: { entry_id?: string }) => ({
    status: 'queued' as const,
    entryId: props.entry_id,
  })),
  trackV2ElementClicked: vi.fn(),
}));

vi.mock('../AccountSettings', () => ({
  useAccountSummary: () => ({ account: mocks.account, refresh: vi.fn() }),
}));

vi.mock('./monetizationGateBus', () => ({
  openBalanceGate: mocks.openBalanceGate,
}));

vi.mock('../pageTracking', () => ({
  reportEntitlementGateView: mocks.reportEntitlementGateView,
  reportEntitlementGateClick: mocks.reportEntitlementGateClick,
}));

vi.mock('../trackingV2', () => ({
  getV2ActivePageContext: () => null,
  isTrackingV2Protocol: mocks.isTrackingV2Protocol,
  trackV2ElementViewedWithEntryId: mocks.trackV2ElementViewedWithEntryId,
  trackV2ElementClicked: mocks.trackV2ElementClicked,
}));

describe('FirstExportUpsellBar', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.isTrackingV2Protocol.mockReturnValue(true);
    mocks.trackV2ElementViewedWithEntryId.mockImplementation((props: { entry_id?: string }) => ({
      status: 'queued' as const,
      entryId: props.entry_id,
    }));
    resetFirstExportUpsellDismissal();
    mocks.account = { state: 'signed-in', appUserId: 'user-a', plan: 'free', billingUnavailable: false };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('renders for Free accounts, emits V2 exposure, and opens Plus gate on click', async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="motion" pageName="studio" />
        </I18nProvider>,
      );
    });

    const bar = host.querySelector('[data-testid="first-export-upsell-bar"]');
    expect(bar).not.toBeNull();
    expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'studio',
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'artifact_upgrade',
      }),
      { studio: 'motion', viewKey: 'first_export_upsell_bar:motion' },
    );

    const upgradeBtn = Array.from(bar!.querySelectorAll('button')).find(b => /Upgrade Plus/i.test(b.textContent ?? ''));
    expect(upgradeBtn).toBeTruthy();
    expect(bar!.querySelector('.om-first-export-upsell-subtitle')).toBeNull();
    await act(async () => { upgradeBtn!.click(); });

    expect(mocks.trackV2ElementClicked).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'studio',
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'artifact_upgrade',
      }),
      { studio: 'motion' },
    );
    expect(mocks.openBalanceGate).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'plan_not_included',
        hookId: 'export_done_upsell',
        studioId: 'motion',
      }),
    );
  });

  it('ladders Plus -> Pro, Pro -> Max, and stays hidden for Max / Ultra / Team accounts', async () => {
    mocks.account = { state: 'signed-in', appUserId: 'user-plus', plan: 'plus', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    const plusBar = host.querySelector('[data-testid="first-export-upsell-bar"]');
    expect(plusBar).not.toBeNull();
    expect(plusBar!.getAttribute('data-target-plan')).toBe('pro');
    expect(plusBar!.textContent).toContain('2K HD');
    expect(plusBar!.textContent).not.toMatch(/Seedream|Nano Banana|HappyWan|GPT Image/i);
    const proBtn = Array.from(plusBar!.querySelectorAll('button')).find(b => /Upgrade Pro/i.test(b.textContent ?? ''))!;
    await act(async () => { proBtn.click(); });
    expect(mocks.openBalanceGate).toHaveBeenCalledWith(expect.objectContaining({ requiredPlan: 'pro' }));

    mocks.openBalanceGate.mockClear();
    mocks.account = { state: 'signed-in', appUserId: 'user-pro', plan: 'pro', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="design" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    const proBar = host.querySelector('[data-testid="first-export-upsell-bar"]');
    expect(proBar).not.toBeNull();
    expect(proBar!.getAttribute('data-target-plan')).toBe('max');
    const maxBtn = Array.from(proBar!.querySelectorAll('button')).find(b => /Upgrade Max/i.test(b.textContent ?? ''))!;
    await act(async () => { maxBtn.click(); });
    expect(mocks.openBalanceGate).toHaveBeenCalledWith(expect.objectContaining({ requiredPlan: 'max' }));

    for (const topPlan of ['max', 'ultra', 'team']) {
      mocks.trackV2ElementViewedWithEntryId.mockClear();
      mocks.account = { state: 'signed-in', appUserId: `user-${topPlan}`, plan: topPlan, billingUnavailable: false };
      await act(async () => {
        root.render(
          <I18nProvider>
            <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
      expect(mocks.trackV2ElementViewedWithEntryId).not.toHaveBeenCalled();
    }
  });

  it('dismisses permanently once closed and tracks V2 dismiss', async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });

    const dismissBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
    expect(dismissBtn).not.toBeNull();
    await act(async () => { dismissBtn!.click(); });

    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
    expect(mocks.trackV2ElementClicked).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'entitlement_gate',
        element: 'dismiss',
        hook_id: 'artifact_upgrade',
      }),
      { studio: 'game' },
    );

    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
  });

  it('enforces the per-account slot cap across concurrently mounted bars, hides on dismiss, and isolates per account', async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <div>
            <FirstExportUpsellBar studioId="motion" pageName="studio" />
            <FirstExportUpsellBar studioId="design" pageName="studio" />
            <FirstExportUpsellBar studioId="game" pageName="studio" />
          </div>
        </I18nProvider>,
      );
    });

    // Across multiple concurrently mounted deliverable cards, only one E15 bar claims the 7-day slot.
    expect(host.querySelectorAll('[data-testid="first-export-upsell-bar"]').length).toBe(1);
    expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledTimes(1);
    expect(mocks.reportEntitlementGateView).toHaveBeenCalledTimes(1);

    const firstDismiss = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
    expect(firstDismiss).not.toBeNull();
    await act(async () => { firstDismiss!.click(); });

    // Dismissing hides the claimed bar and keeps all sibling instances hidden for user-a.
    expect(host.querySelectorAll('[data-testid="first-export-upsell-bar"]').length).toBe(0);

    // Switching to another Free account in the same browser shows a single upsell bar for user-b.
    mocks.account = { state: 'signed-in', appUserId: 'user-b', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <div>
            <FirstExportUpsellBar studioId="motion" pageName="studio" />
            <FirstExportUpsellBar studioId="game" pageName="studio" />
          </div>
        </I18nProvider>,
      );
    });

    expect(host.querySelectorAll('[data-testid="first-export-upsell-bar"]').length).toBe(1);
  });

  it('enforces a 7-day exposure cooldown across remounts even without dismissal', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.UTC(2026, 11, 19, 10, 0, 0);
    vi.setSystemTime(t0);
    try {
      await act(async () => {
        root.render(
          <I18nProvider>
            <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      // First exposure stays visible in the current mount and writes lastShownAt.
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();
      expect(isFirstExportUpsellInCooldown('user-a', t0 + 2 * 24 * 60 * 60 * 1000)).toBe(true);

      // Remounting 3 days later (without clicking Dismiss) stays quiet inside 7-day cooldown.
      vi.setSystemTime(t0 + 3 * 24 * 60 * 60 * 1000);
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      await act(async () => {
        root.render(
          <I18nProvider>
            <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();

      // After 7 days, the bar is eligible to appear again.
      vi.setSystemTime(t0 + FIRST_EXPORT_UPSELL_COOLDOWN_MS + 1000);
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      await act(async () => {
        root.render(
          <I18nProvider>
            <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('adopts duplicate entry_id on remount, preserves entry_id across repeat clicks under v2, and suppresses views when route is suppressed', async () => {
    const adoptedId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    mocks.trackV2ElementViewedWithEntryId.mockReturnValueOnce({
      status: 'duplicate',
      entryId: adoptedId,
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <V2RouteContext.Provider
            value={{
              arrival: { arrivalKey: 'studio:motion', page: 'studio', scene: 'video', studio: 'motion', workType: 'motion' },
              suppressed: false,
            }}
          >
            <FirstExportUpsellBar studioId="motion" pageName="studio" />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });

    const upgradeBtn = Array.from(host.querySelectorAll('button')).find(b => /Upgrade Plus/i.test(b.textContent ?? ''))!;
    await act(async () => { upgradeBtn.click(); });
    await act(async () => { upgradeBtn.click(); });

    expect(mocks.trackV2ElementClicked).toHaveBeenCalledTimes(2);
    for (const [props] of mocks.trackV2ElementClicked.mock.calls) {
      expect(props).toMatchObject({
        page: 'studio',
        scene: 'video',
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'artifact_upgrade',
        entry_id: adoptedId,
      });
    }

    // Suppressed route context must emit zero views.
    mocks.trackV2ElementViewedWithEntryId.mockClear();
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => {
      root.render(
        <I18nProvider>
          <V2RouteContext.Provider value={{ arrival: null, suppressed: true }}>
            <FirstExportUpsellBar studioId="motion" pageName="studio" />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });
    expect(mocks.trackV2ElementViewedWithEntryId).not.toHaveBeenCalled();
  });

  it('unifies zh-CN campaign discount badge to 低至 4 折 while keeping -60% for non-Chinese locales', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-20T12:00:00+08:00'));
    try {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
          </I18nProvider>,
        );
      });
      const zhBadge = host.querySelector<HTMLElement>('.om-wave2-upsell-discount');
      expect(zhBadge).not.toBeNull();
      expect(zhBadge!.textContent).toBe('低至 4 折');

      await act(async () => { root.unmount(); });
      for (const locale of ['en', 'ja'] as const) {
        resetFirstExportUpsellDismissal();
        root = createRoot(host);
        await act(async () => {
          root.render(
            <I18nProvider key={locale} initialLocale={locale}>
              <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
            </I18nProvider>,
          );
        });
        const badge = host.querySelector<HTMLElement>('.om-wave2-upsell-discount');
        expect(badge, locale).not.toBeNull();
        expect(badge!.textContent, locale).toBe('-60%');
        await act(async () => { root.unmount(); });
      }
      root = createRoot(host);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not flash or emit V2/V1 exposures when switching from an eligible account to a dismissed or in-cooldown account', async () => {
    // 1. Seed a dismissed account (user-b-dismissed) and an in-cooldown account (user-c-cooldown).
    mocks.account = { state: 'signed-in', userId: 'user-b-dismissed', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    const dismissBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!;
    await act(async () => { dismissBtn.click(); });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();

    // Put user-c-cooldown in 7-day cooldown and unmount so its active slot belongs to another mount.
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    mocks.account = { state: 'signed-in', userId: 'user-c-cooldown', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();
    expect(isFirstExportUpsellInCooldown('user-c-cooldown')).toBe(true);
    await act(async () => { root.unmount(); });

    // 2. Mount fresh bar on eligible account A -> bar displays and tracks A's impression.
    root = createRoot(host);
    mocks.trackV2ElementViewedWithEntryId.mockClear();
    mocks.reportEntitlementGateView.mockClear();
    mocks.account = { state: 'signed-in', userId: 'user-a-eligible', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();
    expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledTimes(1);
    expect(mocks.reportEntitlementGateView).toHaveBeenCalledTimes(1);

    // 3. Switch the mounted instance to dismissed account B -> zero flash and zero V2/V1 exposure.
    mocks.trackV2ElementViewedWithEntryId.mockClear();
    mocks.reportEntitlementGateView.mockClear();
    mocks.account = { state: 'signed-in', userId: 'user-b-dismissed', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
    expect(mocks.trackV2ElementViewedWithEntryId).not.toHaveBeenCalled();
    expect(mocks.reportEntitlementGateView).not.toHaveBeenCalled();

    // 4. Switch to eligible account D (renders), then switch to in-cooldown account C -> zero flash and zero V2/V1 exposure.
    mocks.account = { state: 'signed-in', userId: 'user-d-eligible', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).not.toBeNull();

    mocks.trackV2ElementViewedWithEntryId.mockClear();
    mocks.reportEntitlementGateView.mockClear();
    mocks.account = { state: 'signed-in', userId: 'user-c-cooldown', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
    expect(mocks.trackV2ElementViewedWithEntryId).not.toHaveBeenCalled();
    expect(mocks.reportEntitlementGateView).not.toHaveBeenCalled();
  });

  it('hides E15 locally without persisting dismissal when the private storage epoch has moved', async () => {
    mocks.account = { state: 'signed-in', userId: 'acct-e15-stale-epoch', plan: 'free', billingUnavailable: false };
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="game" pageName="creative_studio" />
        </I18nProvider>,
      );
    });
    const bar = host.querySelector('[data-testid="first-export-upsell-bar"]');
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

    expect(host.querySelector('[data-testid="first-export-upsell-bar"]')).toBeNull();
    expect(storage.getItem('opengame.first-export-upsell.dismissed.v1:acct-e15-stale-epoch')).toBeNull();
  });

  it('attributes studioId="ads" to ads in V1/gate while mapping V2 tracking studio to motion', async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstExportUpsellBar studioId="ads" pageName="creative_studio" />
        </I18nProvider>,
      );
    });

    const bar = host.querySelector('[data-testid="first-export-upsell-bar"]');
    expect(bar).not.toBeNull();
    expect(mocks.trackV2ElementViewedWithEntryId).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'artifact_upgrade',
      }),
      { studio: 'motion', viewKey: 'first_export_upsell_bar:ads' },
    );
    expect(mocks.reportEntitlementGateView).toHaveBeenCalledWith(
      'creative_studio',
      'export_done_upsell',
      expect.objectContaining({ studio_id: 'ads' }),
    );

    const upgradeBtn = Array.from(bar!.querySelectorAll('button')).find(b => /Upgrade(?: to)? Plus/i.test(b.textContent ?? ''));
    expect(upgradeBtn).toBeTruthy();
    await act(async () => { upgradeBtn!.click(); });

    expect(mocks.trackV2ElementClicked).toHaveBeenCalledWith(
      expect.objectContaining({ element: 'upgrade', hook_id: 'artifact_upgrade' }),
      { studio: 'motion' },
    );
    expect(mocks.reportEntitlementGateClick).toHaveBeenCalledWith(
      'creative_studio',
      'open_pricing',
      'export_done_upsell',
      expect.objectContaining({ studio_id: 'ads' }),
    );
    expect(mocks.openBalanceGate).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'plan_not_included',
        hookId: 'export_done_upsell',
        studioId: 'ads',
      }),
    );
  });
});
