// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSummary } from '../../../../shared/provider-directory';
import { I18nProvider } from '../../i18n/I18n';
import { V2RouteContext } from '../../router/V2RouteContext';
import { setHostedSubscriptionAccount } from '../accountOffer';
import { gatewayRequest } from '../gatewayClient';
import { closeMonetizationGate, openBalanceGate } from './monetizationGateBus';
import { MonetizationGateModal, resetResumedCheckoutsForTests } from './MonetizationGateModal';

vi.mock('../tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('../gatewayClient', () => ({
  gatewayRequest: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

describe('OPEND-8240 MonetizationGateModal recharge recovery beyond 3 minutes', () => {
  let root: Root;
  let container: HTMLDivElement;
  let currentSummary: AccountSummary;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T01:00:00.000Z'));
    resetResumedCheckoutsForTests();
    closeMonetizationGate();
    setVisibility('visible');
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '0.00' };
    vi.mocked(gatewayRequest).mockReset();
    vi.mocked(gatewayRequest).mockImplementation(async () => ({ ...currentSummary }));

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    closeMonetizationGate();
    resetResumedCheckoutsForTests();
    setHostedSubscriptionAccount(null);
    setVisibility('visible');
    vi.useRealTimers();
  });

  async function renderModal() {
    const route = {
      arrival: { arrivalKey: 'studio:game', page: 'studio' as const, scene: 'game' as const, studio: 'game' as const, workType: 'game' as const },
      suppressed: false,
    };
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <V2RouteContext.Provider value={route}>
            <MonetizationGateModal />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });
  }

  async function clickCheckoutCta() {
    const cta = document.querySelector<HTMLAnchorElement>('[data-testid="monetization-gate-cta"]')!;
    expect(cta).toBeTruthy();
    cta.addEventListener('click', event => event.preventDefault());
    await act(async () => {
      cta.click();
    });
  }

  it('auto-resumes exactly once when returning from Stripe checkout after >3 minutes away in a hidden tab', async () => {
    const onRecovered = vi.fn(async () => {});
    await renderModal();

    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: '11111111-1111-4111-8111-111111111111',
        onRecovered,
      });
    });

    await clickCheckoutCta();
    const callsBeforeHide = vi.mocked(gatewayRequest).mock.calls.length;

    // User switches to Stripe checkout tab for 5 minutes (well past the old 3-minute hard-stop).
    setVisibility('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });
    // No wasted background requests while the tab was hidden.
    expect(vi.mocked(gatewayRequest).mock.calls.length).toBe(callsBeforeHide);
    expect(onRecovered).not.toHaveBeenCalled();

    // User completes Stripe checkout and returns to Studio tab.
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '20.00' };
    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(onRecovered).toHaveBeenCalledTimes(1);

    // Subsequent focus events never trigger a duplicate resume.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it('re-arms fast polling after returning >3 minutes later when webhook credit settles seconds after focus', async () => {
    const onRecovered = vi.fn(async () => {});
    await renderModal();

    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: '22222222-2222-4222-8222-222222222222',
        onRecovered,
      });
    });

    await clickCheckoutCta();
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    });

    // User returns to Studio before Stripe webhook finishes crediting.
    setVisibility('visible');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(onRecovered).not.toHaveBeenCalled();

    // Webhook commits 8 seconds after focus; re-armed 5s poll catches it automatically.
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '15.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it('continues adaptive polling beyond 3 minutes in a visible split-screen window and resumes once', async () => {
    const onRecovered = vi.fn(async () => {});
    await renderModal();

    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: '33333333-3333-4333-8333-333333333333',
        onRecovered,
      });
    });

    await clickCheckoutCta();

    // Advance 3m30s while visible (past old 36 * 5s = 180s hard-stop).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(210_000);
    });
    expect(document.querySelector('[data-testid="monetization-gate-poll-timeout"]')).toBeNull();
    expect(onRecovered).not.toHaveBeenCalled();

    // Credit lands at 4m00s while still visible; slow 15s poll catches it automatically.
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '10.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it('guarantees checkout-scoped idempotency across modal reopen with the same entryId and cleans up on dismiss', async () => {
    const onRecovered = vi.fn(async () => {});
    const sameEntryId = '44444444-4444-4444-8444-444444444444';
    await renderModal();

    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: sameEntryId,
        onRecovered,
      });
    });
    await clickCheckoutCta();
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '25.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);

    // Even if another stale gate opens with the identical checkout entryId, it will not double-resume,
    // and still closes cleanly instead of stranding the modal open.
    await act(async () => {
      closeMonetizationGate();
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: sameEntryId,
        onRecovered,
      });
    });
    await clickCheckoutCta();
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '30.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="balance-gate-dialog"]')).toBeNull();

    // A second distinct self-initiated recharge in the same session (no caller entryId) still auto-resumes.
    const secondResume = vi.fn(async () => {});
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '0.00' };
    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        onRecovered: secondResume,
      });
    });
    await clickCheckoutCta();
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '12.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(secondResume).toHaveBeenCalledTimes(1);

    // Dismissing an unpaid modal stops focus recovery so later focus never fires onRecovered.
    const dismissedResume = vi.fn(async () => {});
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '0.00' };
    await act(async () => {
      closeMonetizationGate();
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'game',
        entryId: '55555555-5555-4555-8555-555555555555',
        onRecovered: dismissedResume,
      });
    });
    await clickCheckoutCta();
    const closeBtn = document.querySelector<HTMLButtonElement>('.om-mg-close')!;
    await act(async () => {
      closeBtn.click();
    });
    currentSummary = { state: 'signed-in', plan: 'plus', balance: '50.00' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(dismissedResume).not.toHaveBeenCalled();
  });

  it('shows contact-owner notice without checkout CTA for team admin/editor and resumes after owner tops up (ODC-116)', async () => {
    const onRecovered = vi.fn(async () => {});
    setHostedSubscriptionAccount({
      state: 'signed-in',
      plan: 'pro',
      balance: '0.00',
      activeWorkspace: {
        id: 'ws_team_1',
        slug: 'design-team',
        name: 'Design Core',
        role: 'editor',
        workspaceType: 'team',
      },
    });
    currentSummary = { state: 'signed-in', plan: 'pro', balance: '0.00' };

    const route = {
      arrival: { arrivalKey: 'studio:design', page: 'studio' as const, scene: 'design' as const, studio: 'design' as const, workType: 'design' as const },
      suppressed: false,
    };
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <V2RouteContext.Provider value={route}>
            <MonetizationGateModal />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });

    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'design',
        entryId: '66666666-6666-4666-8666-666666666666',
        onRecovered,
      });
    });

    const dialog = document.querySelector<HTMLElement>('[data-testid="balance-gate-dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('data-role-notice')).toBe('team-member');
    expect(document.querySelector('[data-testid="monetization-gate-cta"]')).toBeNull();
    const notice = document.querySelector('[data-testid="monetization-gate-contact-owner"]');
    expect(notice?.textContent).toContain('Design Core');
    expect(notice?.textContent).toContain('Owner');

    // Once Owner tops up, member clicks Check balance and auto-resumes cleanly.
    currentSummary = { state: 'signed-in', plan: 'pro', balance: '25.00' };
    const checkBtn = document.querySelector<HTMLButtonElement>('[data-testid="monetization-gate-member-check"]')!;
    expect(checkBtn).not.toBeNull();
    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(onRecovered).toHaveBeenCalledTimes(1);

    // Team owner still receives the full top-up checkout CTA.
    closeMonetizationGate();
    setHostedSubscriptionAccount({
      state: 'signed-in',
      plan: 'pro',
      balance: '0.00',
      activeWorkspace: {
        id: 'ws_team_1',
        slug: 'design-team',
        name: 'Design Core',
        role: 'owner',
        workspaceType: 'team',
      },
    });
    currentSummary = { state: 'signed-in', plan: 'pro', balance: '0.00' };
    await act(async () => {
      openBalanceGate({
        reason: 'insufficient_balance',
        pageName: 'creative_studio',
        studioId: 'design',
        entryId: '77777777-7777-4777-8777-777777777777',
      });
    });
    expect(document.querySelector('[data-testid="monetization-gate-contact-owner"]')).toBeNull();
    expect(document.querySelector('[data-testid="monetization-gate-cta"]')).not.toBeNull();
  });
});
