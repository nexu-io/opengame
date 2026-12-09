// The account step in front of AI drawing in the remix panel (a hero, or a whole theme). Both use the Super
// Agent's own cards and rules for AI media: sign in first, then a plan that includes AI media, and a top-up
// card when the service refuses for the balance.
import { lazy, Suspense } from 'react';
import { ensureActiveLocaleNamespaces } from '../i18n/messages';
import { heroDrawSetup, type HeroDrawModel } from '../motion/game/heroDrawing';
import { peekCachedGateway } from '../motion/gatewayCache';
import { gatewayRequest } from '../motion/gatewayClient';
import { handleMonetizationGateError } from '../motion/monetization/monetizationGateBus';
import type { AccountSummary } from '../../../shared/provider-directory';
import { planMediaEntitlement } from '../../../shared/account-plan';
import type { SuperAgentActionCard } from '../../../shared/super-agent';
import { AccountHandoffCard } from './AccountHandoffCard';

// Loaded on demand like the conversation's own timeline, so its media strings stay out of this route's first bundle.
const GateActionCard = lazy(() => Promise.all([
  import('./ExecutionTimeline'),
  ensureActiveLocaleNamespaces(['assets']).catch(() => {}),
]).then(([module]) => ({ default: module.GateActionCard })));

export type RemixGate = Extract<SuperAgentActionCard['kind'], 'sign_in' | 'upgrade_free' | 'upgrade_go' | 'top_up'>;
export const REMIX_GATE_ENTRY = {
  sign_in: 'agent_media_signed_out', upgrade_free: 'agent_media_upgrade_free', upgrade_go: 'agent_media_upgrade_go', top_up: 'agent_media_balance_low',
} as const;

const PLAN_REFRESH_TIMEOUT_MS = 3000;

export function remixUpgradeGateForPlan(plan: string | null | undefined): 'upgrade_free' | 'upgrade_go' | undefined {
  if (planMediaEntitlement(plan ?? undefined) === 'included') return undefined;
  return (plan ?? '').trim().toLowerCase() === 'go' ? 'upgrade_go' : 'upgrade_free';
}

/**
 * What stands between the player and an AI drawing, and the image model to draw with when nothing does.
 * DEV ONLY: `?remixSignedOut=1` / `?remixPlan=free` preview the account steps without changing the account.
 */
export async function remixDrawGate(): Promise<{ gate: RemixGate | null; model?: HeroDrawModel }> {
  const forced = import.meta.env.DEV && typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const setup = await heroDrawSetup();
  const account = forced?.has('remixSignedOut') ? 'sign-in' : forced?.get('remixPlan') ? 'upgrade' : setup.account;
  if (account === 'sign-in') return { gate: 'sign_in' };
  if (account === 'upgrade') {
    const plan = forced?.get('remixPlan') ?? (await gatewayRequest<AccountSummary>('settings/account').catch(() => null))?.plan;
    return { gate: remixUpgradeGateForPlan(plan) ?? 'upgrade_free' };
  }
  return { gate: null, model: setup.model };
}

async function fetchLivePlanBounded(timeoutMs = PLAN_REFRESH_TIMEOUT_MS): Promise<string | undefined> {
  let timer: number | undefined;
  try {
    const summary = await Promise.race([
      gatewayRequest<AccountSummary>('settings/account?refresh=true').catch(() => null),
      new Promise<null>(resolve => {
        timer = window.setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return summary?.plan;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/**
 * Classifies a runtime AI drawing refusal through the shared monetization coordinator
 * (without opening the global modal) and resolves the matching inline Remix card or notice.
 *
 * Plan/balance cards apply only to the signed-in OpenDesign `account` route; BYOK refusals
 * return `{}` so callers display a plain failure message.
 */
export async function resolveRemixRefusal(
  error: unknown,
  providerId: string,
  timeoutMs = PLAN_REFRESH_TIMEOUT_MS,
): Promise<{ gate?: RemixGate; concurrency?: boolean }> {
  const cachedPlan = peekCachedGateway()?.status.providers.find(provider => provider.id === 'account')?.plan;
  const refusal = handleMonetizationGateError(error, { provider: providerId }, { openModal: false });
  if (!refusal) return {};
  if (refusal.kind === 'concurrency') return { concurrency: true };
  if (providerId !== 'account') return {};
  if (refusal.kind === 'plan') {
    const livePlan = await fetchLivePlanBounded(timeoutMs);
    const gate = remixUpgradeGateForPlan(livePlan ?? cachedPlan);
    return gate ? { gate } : {};
  }
  if (refusal.kind === 'balance') {
    return { gate: 'top_up' };
  }
  return {};
}

/** The Super Agent's own card for one gate: same copy, same sign-in / plans / top-up flow, same tracking. */
export function RemixGateCard({ gate, cardId, handoffKey, onResume, onOpenSettings, onOpenAccount, copy }: {
  gate: RemixGate;
  /** Stable per surface, e.g. `game-remix-theme-sign_in`. */
  cardId: string;
  /** Unique per attempt, so a second attempt gets a fresh hand-off. */
  handoffKey: string;
  onResume: () => void;
  onOpenSettings?: (card: SuperAgentActionCard, target: 'account' | 'api_key') => void;
  onOpenAccount?: () => void;
  /** First-view title / description for the sign-in and upgrade cards, so the card speaks to its own scene. */
  copy?: { title?: string; description?: string };
}) {
  if (gate === 'top_up') {
    return (
      <Suspense fallback={null}>
        <GateActionCard card={{ id: cardId, kind: gate, entry: REMIX_GATE_ENTRY[gate], provider: 'account' }} handoffKey={handoffKey} onResume={onResume} />
      </Suspense>
    );
  }
  return (
    <AccountHandoffCard
      card={{ id: cardId, kind: gate, entry: REMIX_GATE_ENTRY[gate] }}
      handoffKey={handoffKey}
      onResume={onResume}
      onOpenSettings={(card, target) => (onOpenSettings ? onOpenSettings(card, target) : onOpenAccount?.())}
      copy={copy}
    />
  );
}
