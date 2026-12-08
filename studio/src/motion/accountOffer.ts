import { attributedEntryId, buildPlacementId, currentProductId } from '../../../shared/product-identity';
import { isDesktopApp } from '../utils/platformHost';
import type { EntryAttribution } from './entitlementAttribution';

/** What the account page promises about multimodal generation, and the optional campaign shown beside it. */
export const MULTIMODAL_CAPABILITIES = [
  { icon: 'image-line', label: 'Images' },
  { icon: 'film-line', label: 'Video' },
  { icon: 'voiceprint-line', label: 'Voiceover' },
  { icon: 'music-2-line', label: 'Music' },
] as const;

export type AccountOffer = { title: string; detail?: string; startsAt: string; endsAt?: string };

/**
 * The note beside the sign-in and upgrade guides: the lowest price that includes multimodal generation. Plus is the
 * lowest plan with image, video and audio models (Free and Go have none), and its standing annual price is $168 a
 * year, $14 a month billed yearly (open-design.ai/pricing, read 2026-11-21; Pro $840, Max $1,680 a year). No price is delivered to
 * Studio by Prism or AMR, so update this copy in settings-ui.json for every locale when that price changes. A
 * time-limited campaign sets `endsAt`.
 */
export const ACCOUNT_OFFER: AccountOffer | null = {
  title: 'Multimodal from $14/mo',
  startsAt: '2026-11-19T00:00:00Z',
};

export const DEFAULT_CONSOLE_URL = 'https://open-design.ai';

export function buildSubscriptionUrl(
  consoleUrl?: string | null,
  entrySource = 'openmotion_manage_subscription',
  options?: {
    useUpgradeHandoff?: boolean;
    targetPath?: string;
    requireAuth?: boolean;
    expectedAppUserId?: string | null;
  },
): string {
  const params = new URLSearchParams({
    billing: 'plan',
    od_origin: 'openmotion',
    od_entry_source: entrySource,
    od_entry_id: crypto.randomUUID(),
    od_entry_at: new Date().toISOString(),
  });
  if (options?.useUpgradeHandoff) {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : DEFAULT_CONSOLE_URL;
    const handoff = new URL('/auth/upgrade-handoff', baseOrigin);
    if (options.targetPath) {
      handoff.searchParams.set('targetPath', options.targetPath);
    }
    if (options.requireAuth) {
      handoff.searchParams.set('requireAuth', '1');
      if (options.expectedAppUserId) {
        handoff.searchParams.set('expectedAppUserId', options.expectedAppUserId);
      }
    }
    for (const [key, value] of params.entries()) {
      handoff.searchParams.set(key, value);
    }
    return handoff.href;
  }
  const url = new URL((consoleUrl || DEFAULT_CONSOLE_URL).replace(/\/+$/, '') + '/dashboard');
  url.search = params.toString();
  return url.href;
}

export interface HostedSubscriptionAccount {
  state?: 'signed-in' | 'signed-out' | 'authorizing' | 'reauth-required' | 'unavailable';
  authMode?: 'oidc' | 'dev';
  appUserId?: string | null;
  consoleUrl?: string | null;
}

let hostedSubscriptionAccount: HostedSubscriptionAccount | null = null;

export function setHostedSubscriptionAccount(account: HostedSubscriptionAccount | null): void {
  hostedSubscriptionAccount = account;
}

export function getHostedSubscriptionAccount(): HostedSubscriptionAccount | null {
  return hostedSubscriptionAccount;
}

/**
 * Builds the hosted Web/Desktop subscription management URL for cloud mode without
 * calling the local-only `settings/account/subscription` desktop gateway endpoint.
 * Browser OIDC sessions route through same-origin `/auth/upgrade-handoff` so AMR
 * binds the target OpenDesign Console session to the signed-in account.
 *
 * `requireAuth` marks a link that must end in the visitor's own console session: the handoff then signs a guest in
 * before it lands the plans page, so one click works whether the browser already holds a session or not.
 */
export function buildCloudSubscriptionUrl(
  attribution: Pick<EntryAttribution, 'hookId' | 'entryId' | 'studioId' | 'modality' | 'gameId' | 'templateId'>,
  account: HostedSubscriptionAccount | null = hostedSubscriptionAccount,
  options?: { requireAuth?: boolean; billing?: 'plan' | 'recharge' },
): string {
  const params = new URLSearchParams({
    billing: options?.billing ?? 'plan',
    od_origin: currentProductId(),
    od_entry_source: attribution.hookId,
    od_entry_id: attributedEntryId(attribution.entryId),
    od_entry_at: new Date().toISOString(),
    od_placement_id: buildPlacementId(
      'gui',
      'studio',
      attribution.studioId ?? 'settings',
      attribution.modality ?? 'all',
    ),
    ...(attribution.gameId ? { game_id: attribution.gameId } : {}),
    ...(attribution.templateId ? { template_id: attribution.templateId } : {}),
  });
  const useUpgradeHandoff = !isDesktopApp() && account?.authMode !== 'dev';
  if (useUpgradeHandoff) {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : DEFAULT_CONSOLE_URL;
    const handoff = new URL('/auth/upgrade-handoff', baseOrigin);
    handoff.searchParams.set('targetPath', '/dashboard');
    if (options?.requireAuth || account?.state === 'signed-in') {
      handoff.searchParams.set('requireAuth', '1');
      if (account?.appUserId) {
        handoff.searchParams.set('expectedAppUserId', account.appUserId);
      }
    }
    for (const [key, value] of params.entries()) {
      handoff.searchParams.set(key, value);
    }
    return handoff.href;
  }
  const consoleBase = (account?.consoleUrl || DEFAULT_CONSOLE_URL).replace(/\/+$/, '');
  const url = new URL(`${consoleBase}/dashboard`);
  url.search = params.toString();
  return url.href;
}

export function activeAccountOffer(now = Date.now(), offer = ACCOUNT_OFFER) {
  if (!offer || now < Date.parse(offer.startsAt)) return null;
  return offer.endsAt === undefined || now <= Date.parse(offer.endsAt) ? offer : null;
}
