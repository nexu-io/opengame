import type { UpgradeAttribution } from '@opendesignai/contracts';
import { classifyMonetizationGateError } from '../../../../../shared/monetization-gate.ts';
import type { MonetizationGateContext, MonetizationGateRequest } from '../../../../../studio/src/motion/monetization/monetizationGateBus.ts';
import { currentReturnToPath, gameAccount } from '../account/index.ts';

const hooks = {
  plan: 'studio_free_gate', balance: 'balance_gate_topup',
  resolution: 'studio_res_gate', concurrency: 'concurrency_gate_upgrade',
} as const;

function reasonFor(gate: MonetizationGateRequest): UpgradeAttribution['gateReason'] {
  if (gate.reason === 'plan_not_included' || gate.kind === 'plan') return 'plan_locked';
  if (gate.reason === 'quota_exceeded') return 'quota_exhausted';
  if (gate.kind === 'resolution') return 'resolution_locked';
  if (gate.reason === 'insufficient_balance') return 'insufficient_credits';
  return 'other';
}

export function detectMonetizationGateFromError(error: unknown, context: MonetizationGateContext = {}): MonetizationGateRequest | null {
  const { provider, ...fields } = context;
  const gate = classifyMonetizationGateError(error, { provider });
  if (!gate) return null;
  return { pageName: 'creative_studio', ...gate, ...fields, hookId: context.hookId ?? hooks[gate.kind] };
}

function inferStudioIdFromReturnTo(returnTo: string): string {
  const pathname = returnTo.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  if (pathname.startsWith('/design') || pathname.startsWith('/studios/design')) return 'design';
  if (
    pathname.startsWith('/motion')
    || pathname.startsWith('/cinema')
    || pathname.startsWith('/studios/motion')
    || pathname.startsWith('/studios/shorts')
  ) {
    return 'motion';
  }
  if (pathname.startsWith('/agent')) return 'super_agent';
  if (pathname.startsWith('/game') || pathname.startsWith('/studios/game')) return 'game';
  return 'super_agent';
}

function openGate(gate: MonetizationGateRequest) {
  const account = gameAccount();
  const returnTo = currentReturnToPath();
  const {
    studioId = inferStudioIdFromReturnTo(returnTo),
    modality,
    hookId = hooks[gate.kind],
    entryId = crypto.randomUUID(),
  } = gate;
  const gateReason = reasonFor(gate);
  const attribution = { studioId, gateReason, modality: modality === 'all' ? undefined : modality };
  const request = { hookId, entryId, attribution };
  const checkout = gateReason === 'insufficient_credits' || gate.reason === 'billing_past_due';
  const failed = account.failureHandler('billing');
  const resume = gate.onRecovered && (() => {
    if (currentReturnToPath() === returnTo) return gate.onRecovered?.();
  });
  void account.billing.open(checkout ? request : { ...request, mode: 'upgrade', returnTo }, resume).catch(failed);
}

export function handleMonetizationGateError(error: unknown, context?: MonetizationGateContext, options?: { openModal?: boolean }) {
  const gate = detectMonetizationGateFromError(error, context);
  if (gate && (gate.kind === 'plan' || gate.kind === 'balance')) {
    const account = gameAccount();
    if (account.owner()) {
      void account.billing.refresh();
      account.notify();
    }
  }
  if (gate && options?.openModal !== false) openGate(gate);
  return gate;
}

type GateOptions = Omit<MonetizationGateRequest, 'kind'>;
export const openMonetizationGate = (gate: MonetizationGateRequest) => openGate(gate);
export const openBalanceGate = (options: GateOptions = {}) => openGate({ kind: 'balance', ...options });
export const openConcurrencyGate = (options: GateOptions = {}) => openGate({ kind: 'concurrency', ...options });
export const openResolutionGate = (options: GateOptions = {}) => openGate({ kind: 'resolution', reason: 'high_resolution', ...options });

export function failureCardHookId(gate: Pick<MonetizationGateRequest, 'kind' | 'reason'>) {
  if (gate.kind === 'plan') return 'failure_card_tier_upgrade' as const;
  if (gate.kind === 'concurrency') return 'failure_card_concurrency' as const;
  if (gate.kind === 'resolution') return 'studio_res_gate' as const;
  return gate.reason === 'billing_past_due' ? 'failure_card_billing_attention' as const : 'failure_card_topup' as const;
}

type HostWorkspaceSummary = {
  id?: string;
  name?: string;
  role?: 'owner' | 'admin' | 'editor' | 'viewer';
  workspaceType?: string | null;
  externalWorkspaceId?: string | null;
};

type HostBillingAccount = {
  activeWorkspace?: HostWorkspaceSummary | null;
  workspaces?: readonly HostWorkspaceSummary[];
};

export function resolveWorkspaceBillingNotice(account?: HostBillingAccount | null) {
  const ws = account?.activeWorkspace ?? null;
  const matchedWs = ws
    ? account?.workspaces?.find(item =>
      (ws.id && item.id === ws.id) || (ws.externalWorkspaceId && item.externalWorkspaceId === ws.externalWorkspaceId),
    )
    : undefined;
  const workspaceType = ws?.workspaceType ?? matchedWs?.workspaceType ?? null;
  const role = ws?.role ?? matchedWs?.role ?? null;
  const workspaceName = (ws?.name ?? matchedWs?.name)?.trim() || null;
  if (!ws || workspaceType !== 'team') {
    return { isTeamNonOwner: false, workspaceName, role };
  }
  return { isTeamNonOwner: role !== null && role !== 'owner', workspaceName, role };
}
