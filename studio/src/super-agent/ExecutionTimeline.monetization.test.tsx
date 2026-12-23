// @vitest-environment happy-dom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { I18nProvider } from '../i18n/I18n';
import { setHostedSubscriptionAccount } from '../motion/accountOffer';
import { closeMonetizationGate, getMonetizationGateSnapshot } from '../motion/monetization/monetizationGateBus';
import * as trackingV2 from '../motion/trackingV2';
import { V2RouteContext } from '../router/V2RouteContext';
import { ExecutionTimeline, GateActionCard } from './ExecutionTimeline';

vi.mock('../motion/gatewayClient', () => ({ gatewayRequest: vi.fn(async () => ({ state: 'signed-out', consoleUrl: '' })) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  closeMonetizationGate();
  setHostedSubscriptionAccount(null);
  vi.restoreAllMocks();
});

async function render(node: ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<I18nProvider>{node}</I18nProvider>);
  });
}

describe('monetization gate card tracking and studio attribution', () => {
  it('tracks PilotFailureCard view and manual top-up click with real studio without auto-opening the modal', async () => {
    const viewSpy = vi.spyOn(trackingV2, 'trackV2ElementViewed');
    const clickSpy = vi.spyOn(trackingV2, 'trackV2ElementClicked');
    const chat: SuperAgentChat = {
      id: 'chat-pilot-quota',
      title: 'CRM prototype',
      engine: 'codex',
      model: 'default',
      reasoning: 'default',
      permissionMode: 'on-request',
      state: 'failed',
      error: 'Not enough credits to continue.',
      pilotFailure: { code: 'quota_exceeded', canContinue: false, guidance: 'top_up' },
      createdAt: 100,
      updatedAt: 200,
      artifacts: [],
      approvals: [],
      messages: [
        { id: 'u1', role: 'user', text: 'Build a CRM prototype', createdAt: 100 },
      ],
    };
    const designRouteCtx = {
      arrival: {
        page: 'chat' as const,
        studio: 'design' as const,
        workType: 'design' as const,
      },
      suppressed: false,
    };

    await render(
      <V2RouteContext.Provider value={designRouteCtx}>
        <ExecutionTimeline
          chat={chat}
          busy={false}
          sending={false}
          onContinue={vi.fn()}
          onOpenArtifactId={vi.fn()}
          onPreviewAttachment={vi.fn()}
          onCopyText={vi.fn()}
          onApprove={vi.fn()}
        />
      </V2RouteContext.Provider>,
    );

    // Rendering the quota_exceeded card must NOT auto-open the balance gate modal.
    expect(getMonetizationGateSnapshot()).toBeNull();
    expect(viewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'chat',
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'insufficient_balance_gate',
      }),
      { studio: 'design' },
    );

    // Manual CTA click on PilotFailureCard tracks click with real studio and opens modal with the same entry_id.
    const btn = Array.from(container!.querySelectorAll<HTMLButtonElement>('button'))
      .find(b => b.textContent?.includes('Top up credits'));
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
    const gate = getMonetizationGateSnapshot();
    expect(gate).not.toBeNull();
    expect(gate?.kind).toBe('balance');
    expect(gate?.reason).toBe('insufficient_balance');
    expect(gate?.studioId).toBe('design');
    expect(gate?.hookId).toBe('failure_card_topup');
    expect(clickSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'chat',
        area: 'entitlement_gate',
        element: 'recharge',
        hook_id: 'insufficient_balance_gate',
        entry_id: gate?.entryId,
      }),
      { studio: 'design' },
    );

    // Switching directly to another failed chat remounts PilotFailureCard and reports a fresh exposure.
    const firstEntryId = (viewSpy.mock.calls[0]?.[0] as { entry_id?: string } | undefined)?.entry_id;
    const nextChat: SuperAgentChat = { ...chat, id: 'chat-pilot-quota-2', updatedAt: 300 };
    await act(async () => {
      root!.render(
        <I18nProvider>
          <V2RouteContext.Provider value={designRouteCtx}>
            <ExecutionTimeline
              chat={nextChat}
              busy={false}
              sending={false}
              onContinue={vi.fn()}
              onOpenArtifactId={vi.fn()}
              onPreviewAttachment={vi.fn()}
              onCopyText={vi.fn()}
              onApprove={vi.fn()}
            />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });
    expect(viewSpy).toHaveBeenCalledTimes(2);
    const secondEntryId = (viewSpy.mock.calls[1]?.[0] as { entry_id?: string } | undefined)?.entry_id;
    expect(secondEntryId).toBeTruthy();
    expect(secondEntryId).not.toBe(firstEntryId);
  });

  it('passes active V2RouteContext studio through GateActionCard instead of hardcoding game', async () => {
    const viewSpy = vi.spyOn(trackingV2, 'trackV2ElementViewed');
    const motionRouteCtx = {
      arrival: {
        page: 'chat' as const,
        studio: 'motion' as const,
        workType: 'motion' as const,
      },
      suppressed: false,
    };

    await render(
      <V2RouteContext.Provider value={motionRouteCtx}>
        <GateActionCard
          card={{ id: 'card-motion-topup', kind: 'top_up', entry: 'agent_media_balance_low' }}
          handoffKey="chat-motion:1:card-motion-topup"
        />
      </V2RouteContext.Provider>,
    );

    expect(viewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'chat',
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'insufficient_balance_gate',
      }),
      { studio: 'motion' },
    );

    const btn = Array.from(container!.querySelectorAll<HTMLButtonElement>('button'))
      .find(b => b.textContent?.includes('Top up credits'));
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
    expect(getMonetizationGateSnapshot()?.studioId).toBe('motion');
  });

  it('threads active V2RouteContext studio through billing_attention handleViewBilling and detectMonetizationGateFromError', async () => {
    const clickSpy = vi.spyOn(trackingV2, 'trackV2ElementClicked');
    const designRouteCtx = {
      arrival: {
        page: 'chat' as const,
        studio: 'design' as const,
        workType: 'design' as const,
      },
      suppressed: false,
    };

    await render(
      <V2RouteContext.Provider value={designRouteCtx}>
        <GateActionCard
          card={{ id: 'card-design-billing', kind: 'billing_attention', entry: 'agent_billing_attention' }}
          handoffKey="chat-design:1:card-design-billing"
        />
      </V2RouteContext.Provider>,
    );

    const billingBtn = Array.from(container!.querySelectorAll<HTMLButtonElement>('button'))
      .find(b => b.textContent?.includes('View billing') || b.textContent?.includes('Open billing') || b.textContent?.includes('Manage'));
    expect(billingBtn).toBeDefined();
    await act(async () => {
      billingBtn!.click();
    });
    expect(clickSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 'chat',
        area: 'entitlement_gate',
        element: 'manage_subscription',
      }),
      { studio: 'design' },
    );
    expect(getMonetizationGateSnapshot()?.studioId).toBe('design');

    // detectMonetizationGateFromError should default studioId to active V2 studio when caller omits it.
    vi.spyOn(trackingV2, 'getV2ActivePageContext').mockReturnValue({
      page: 'chat',
      studio: 'super_agent',
      workType: 'none',
    } as ReturnType<typeof trackingV2.getV2ActivePageContext>);
    const { detectMonetizationGateFromError } = await import('../motion/monetization/monetizationGateBus');
    const req = detectMonetizationGateFromError(
      { code: 'insufficient_balance', status: 402 },
      { pageName: 'creative_studio', provider: 'opendesign' },
    );
    expect(req?.studioId).toBe('super_agent');
  });

  it('shows non-intrusive contact-owner notices instead of checkout buttons for team admin/editor on mid-run depletion (ODC-116)', async () => {
    setHostedSubscriptionAccount({
      state: 'signed-in',
      plan: 'pro',
      balance: '0.00',
      activeWorkspace: {
        id: 'ws_team_2',
        slug: 'studio-team',
        name: 'Alpha Studio',
        role: 'admin',
        workspaceType: 'team',
      },
    });
    const designRouteCtx = {
      arrival: { page: 'chat' as const, studio: 'design' as const, workType: 'design' as const },
      suppressed: false,
    };

    // 1) GateActionCard top_up
    await render(
      <V2RouteContext.Provider value={designRouteCtx}>
        <GateActionCard
          card={{ id: 'card-team-topup', kind: 'top_up', entry: 'agent_top_up' }}
          handoffKey="chat-team:1:card-team-topup"
        />
      </V2RouteContext.Provider>,
    );
    expect(container!.querySelector('[data-testid="gate-action-contact-owner"]')?.textContent).toContain('Alpha Studio');
    expect(container!.querySelector('[data-testid="gate-action-check-balance"]')).not.toBeNull();
    expect(container!.textContent).not.toContain('Top up credits');
    expect(container!.textContent).not.toContain('More plans');

    // 2) PilotFailureCard top_up
    const chat: SuperAgentChat = {
      id: 'chat-team-pilot-quota',
      title: 'Team prototype',
      engine: 'codex',
      model: 'default',
      reasoning: 'default',
      permissionMode: 'on-request',
      state: 'failed',
      error: 'Not enough credits to continue.',
      pilotFailure: { code: 'quota_exceeded', canContinue: false, guidance: 'top_up' },
      createdAt: 100,
      updatedAt: 200,
      artifacts: [],
      approvals: [],
      messages: [{ id: 'u1', role: 'user', text: 'Build dashboard', createdAt: 100 }],
    };
    await act(async () => {
      root!.render(
        <I18nProvider>
          <V2RouteContext.Provider value={designRouteCtx}>
            <ExecutionTimeline
              chat={chat}
              busy={false}
              sending={false}
              onContinue={vi.fn()}
              onOpenArtifactId={vi.fn()}
              onPreviewAttachment={vi.fn()}
              onCopyText={vi.fn()}
              onApprove={vi.fn()}
            />
          </V2RouteContext.Provider>
        </I18nProvider>,
      );
    });
    expect(container!.querySelector('[data-testid="pilot-failure-contact-owner"]')?.textContent).toContain('Alpha Studio');
    expect(container!.querySelector('[data-testid="pilot-failure-check-balance"]')).not.toBeNull();
    expect(container!.textContent).not.toContain('Top up credits');
  });
});
