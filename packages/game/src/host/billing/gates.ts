import type { UpgradeAttribution } from '@opendesignai/contracts';
import { classifyMonetizationGateError } from '../../../../../shared/monetization-gate.ts';
import { directAttributedBillingUrl } from '../../../../../shared/product-identity.ts';
import type { HostedSubscriptionAccount } from '../../../../../studio/src/motion/accountOffer.ts';
import type { EntryAttribution } from '../../../../../studio/src/motion/entitlementAttribution.ts';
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

export function notifyEntitlementStateChanged() {
  const account = gameAccount();
  if (account.owner()) {
    void account.billing.refresh();
    account.notify();
  }
}

export function closeMonetizationGate() {
  // Mounted Game delegates billing dialogs to the host shell instead of an in-DOM modal.
}

export function getHostedSubscriptionAccount(): HostedSubscriptionAccount | null {
  return null;
}

export function buildCloudSubscriptionUrl(
  attribution: Pick<EntryAttribution, 'hookId' | 'entryId' | 'studioId' | 'modality' | 'gameId' | 'templateId'>,
  _account?: HostedSubscriptionAccount | null,
  options?: { requireAuth?: boolean; persistAuthContext?: boolean; billing?: 'plan' | 'recharge' },
): string {
  return directAttributedBillingUrl({
    target: options?.billing === 'recharge' ? 'r' : 'd',
    entryId: attribution.entryId,
    touchpoint: attribution.hookId,
    studioId: attribution.studioId,
    modality: attribution.modality,
  });
}

export function handleMonetizationGateError(error: unknown, context?: MonetizationGateContext, options?: { openModal?: boolean }) {
  const gate = detectMonetizationGateFromError(error, context);
  if (gate && (gate.kind === 'plan' || gate.kind === 'balance')) {
    notifyEntitlementStateChanged();
  }
  if (gate && options?.openModal !== false) openGate(gate);
  return gate;
}

type GateOptions = Omit<MonetizationGateRequest, 'kind'>;
export const openBalanceGate = (options: GateOptions = {}) => openGate({ kind: 'balance', ...options });
export const openConcurrencyGate = (options: GateOptions = {}) => openGate({ kind: 'concurrency', ...options });

export function resolveWorkspaceBillingNotice(
  account?: { activeWorkspace?: { workspaceType?: 'personal' | 'team'; role?: 'owner' | 'admin' | 'editor' | 'viewer'; name?: string } | null } | null,
) {
  const ws = account?.activeWorkspace ?? null;
  if (!ws || ws.workspaceType !== 'team') {
    return { isTeamNonOwner: false, workspaceName: ws?.name?.trim() || null, role: ws?.role ?? null };
  }
  const role = ws.role ?? null;
  return { isTeamNonOwner: role !== null && role !== 'owner', workspaceName: ws.name?.trim() || null, role };
}
