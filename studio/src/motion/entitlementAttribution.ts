import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountSummary } from '../../../shared/provider-directory';
import { sanitizeV2EntityId } from '../../../tracking/v2/contract.ts';
import type { EntitlementHookId, ProviderSetupEntry } from '../../../tracking/events.ts';
import { gatewayRequest } from './gatewayClient';
import {
  getCachedCloudDisklessMode,
  isCloudDisklessModeProbePending,
  isKnownCloudGuest,
  resolvePendingCloudDisklessMode,
  setCloudAuthHint,
} from '../utils/cloudRuntime';
import { newTrackingId, reportEntitlementRefresh, settingsEntryFrom, type AttributionModality } from './pageTracking';
import type { Fields } from './reporting';
import { UPGRADE_PLANS_OPENED_EVENT, type UpgradePlansOpenedDetail } from './trackingContext';
import { notifyProvidersChanged } from './useProviderDirectory';

type AttributionKind = 'sign_in' | 'subscription';
export type AttributionContext = {
  studioId?: string;
  modality?: AttributionModality;
  entryFrom?: ProviderSetupEntry;
  gameId?: string;
  templateId?: string;
};
export type EntryAttribution = {
  hookId: EntitlementHookId;
  entryId: string;
  studioId?: string;
  modality?: AttributionModality;
  entryFrom?: ProviderSetupEntry;
  gameId?: string;
  templateId?: string;
};
export type ConsumedAttribution = EntryAttribution;
type PendingAttribution = EntryAttribution & { expiresAt: number };
type ActiveTemplateAttribution = { gameId?: string; templateId?: string; expiresAt: number };
const PENDING_TTL_MS = 5 * 60 * 1000;
const ACTIVE_TEMPLATE_TTL_MS = 30 * 60 * 1000;
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
const validResourceId = (value?: string) => value && RESOURCE_ID_PATTERN.test(value) ? sanitizeV2EntityId(value) : undefined;
const pendingByKind = new Map<AttributionKind, PendingAttribution>();
let activeTemplateAttribution: ActiveTemplateAttribution | null = null;

/** Remembers the most recently engaged Game or Motion template so subsequent Settings/Pricing upgrades preserve its origin. */
export function rememberActiveTemplateAttribution(context: { gameId?: string; templateId?: string }) {
  const gameId = validResourceId(context.gameId);
  const templateId = validResourceId(context.templateId);
  if (!gameId && !templateId) return;
  activeTemplateAttribution = {
    ...(gameId ? { gameId } : {}),
    ...(templateId ? { templateId } : {}),
    expiresAt: Date.now() + ACTIVE_TEMPLATE_TTL_MS,
  };
}

/** Reads the most recent non-expired Game or Motion template engagement context, if any. */
export function readActiveTemplateAttribution(): { gameId?: string; templateId?: string } | null {
  if (!activeTemplateAttribution) return null;
  if (activeTemplateAttribution.expiresAt <= Date.now()) {
    activeTemplateAttribution = null;
    return null;
  }
  const { gameId, templateId } = activeTemplateAttribution;
  return { ...(gameId ? { gameId } : {}), ...(templateId ? { templateId } : {}) };
}

/** Resolves explicit template attribution before falling back to the most recent template engagement. */
export function resolveTemplateAttribution(context?: Pick<AttributionContext, 'gameId' | 'templateId'> | null) {
  const gameId = validResourceId(context?.gameId);
  const templateId = validResourceId(context?.templateId);
  return gameId || templateId ? { gameId, templateId } : readActiveTemplateAttribution();
}

export function templateTrackingIds(context?: Pick<AttributionContext, 'gameId' | 'templateId'> | null) {
  const attribution = resolveTemplateAttribution(context);
  return { work_id: attribution?.gameId, template_id: attribution?.templateId };
}

/** Clears remembered template attribution (useful in tests and explicit resets). */
export function clearActiveTemplateAttribution() {
  activeTemplateAttribution = null;
}

/** Carries a touchpoint's hook_id, entry_id and scene context across in-app navigation into Settings sign-in or subscription POST. */
export function setPendingAttribution(
  kind: AttributionKind,
  hookId: EntitlementHookId,
  entryId: string,
  context?: AttributionContext,
) {
  const gameId = validResourceId(context?.gameId);
  const templateId = validResourceId(context?.templateId);
  pendingByKind.set(kind, {
    hookId,
    entryId,
    ...(context?.studioId ? { studioId: context.studioId } : {}),
    ...(context?.modality ? { modality: context.modality } : {}),
    ...(context?.entryFrom ? { entryFrom: context.entryFrom } : {}),
    ...(gameId ? { gameId } : {}),
    ...(templateId ? { templateId } : {}),
    expiresAt: Date.now() + PENDING_TTL_MS,
  });
}

export function peekPendingAttribution(kind: AttributionKind): EntryAttribution | null {
  const entry = pendingByKind.get(kind);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return {
    hookId: entry.hookId,
    entryId: entry.entryId,
    ...(entry.studioId ? { studioId: entry.studioId } : {}),
    ...(entry.modality ? { modality: entry.modality } : {}),
    ...(entry.entryFrom ? { entryFrom: entry.entryFrom } : {}),
    ...(entry.gameId ? { gameId: entry.gameId } : {}),
    ...(entry.templateId ? { templateId: entry.templateId } : {}),
  };
}

export function consumePendingAttribution(
  kind: AttributionKind,
  fallbackHookId: EntitlementHookId,
  fallbackEntryId?: string,
): EntryAttribution {
  const entry = pendingByKind.get(kind);
  pendingByKind.delete(kind);
  if (entry && entry.expiresAt > Date.now()) {
    return {
      hookId: entry.hookId,
      entryId: entry.entryId,
      ...(entry.studioId ? { studioId: entry.studioId } : {}),
      ...(entry.modality ? { modality: entry.modality } : {}),
      ...(entry.entryFrom ? { entryFrom: entry.entryFrom } : {}),
      ...(entry.gameId ? { gameId: entry.gameId } : {}),
      ...(entry.templateId ? { templateId: entry.templateId } : {}),
    };
  }
  return { hookId: fallbackHookId, entryId: fallbackEntryId || newTrackingId() };
}

export function resolveSettingsAttribution(attribution: EntryAttribution): EntryAttribution {
  const entryFrom = attribution.entryFrom ?? settingsEntryFrom();
  const studioId = attribution.studioId ?? (
    entryFrom === 'agent_game_publish_signed_out'
      ? 'game'
      : entryFrom === 'agent_design_deploy_signed_out'
        ? 'design'
        : undefined
  );
  const { gameId, templateId } = resolveTemplateAttribution(attribution) ?? {};
  return {
    hookId: attribution.hookId,
    entryId: attribution.entryId,
    ...(studioId ? { studioId } : {}),
    ...(attribution.modality ? { modality: attribution.modality } : {}),
    ...(entryFrom ? { entryFrom } : {}),
    ...(gameId ? { gameId } : {}),
    ...(templateId ? { templateId } : {}),
  };
}

/** Normalized plan name only when the account is signed in and billing data is readable. */
export function readAccountPlan(summary: AccountSummary | null | undefined): string | undefined {
  return summary?.state === 'signed-in' && !summary.billingUnavailable
    ? summary.plan?.trim().toLowerCase() || undefined
    : undefined;
}

export function evaluateEntitlementRefresh(
  prevPlan: string | undefined,
  updated: AccountSummary | null | undefined,
): { billingOk: boolean; planChanged: boolean } {
  const billingOk = Boolean(updated && updated.state === 'signed-in' && !updated.billingUnavailable);
  const nextPlan = readAccountPlan(updated);
  const planChanged = Boolean(billingOk && prevPlan && nextPlan && nextPlan !== prevPlan);
  return { billingOk, planChanged };
}

type CloudAccountSummaryPayload = AccountSummary & {
  authenticated?: boolean;
  user?: {
    name?: string | null;
    displayName?: string | null;
    email?: string | null;
    planTier?: string | null;
  } | null;
  billing?: {
    plan?: string;
    unavailable?: boolean;
  };
};

const SIGNED_OUT_ENTITLEMENT_SUMMARY: AccountSummary = { state: 'signed-out', consoleUrl: '' };

function normalizeEntitlementSummary(raw: CloudAccountSummaryPayload | null | undefined): AccountSummary | null {
  if (!raw) return null;
  const consoleUrl = raw.consoleUrl ?? '';
  if (raw.state) {
    return {
      ...raw,
      consoleUrl,
      plan: raw.plan ?? raw.billing?.plan ?? raw.user?.planTier ?? undefined,
      billingUnavailable: raw.billingUnavailable ?? raw.billing?.unavailable,
    };
  }
  const signedIn = Boolean(raw.authenticated);
  return {
    ...raw,
    state: signedIn ? 'signed-in' : 'signed-out',
    consoleUrl,
    plan: raw.billing?.plan ?? raw.user?.planTier ?? raw.plan ?? undefined,
    billingUnavailable: raw.billing?.unavailable ?? raw.billingUnavailable,
  };
}

async function hasCloudBrowserSession(): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  try {
    const response = await fetch('/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) return false;
    const data = (await response.json().catch(() => null)) as { authenticated?: unknown } | null;
    return data?.authenticated === true;
  } catch {
    return false;
  }
}

async function readEntitlementAccountSummary(refresh: boolean): Promise<AccountSummary | null> {
  const cloud = getCachedCloudDisklessMode()
    || (isCloudDisklessModeProbePending() && await resolvePendingCloudDisklessMode());
  if (!cloud) {
    return gatewayRequest<AccountSummary>(refresh ? 'settings/account?refresh=true' : 'settings/account');
  }
  const wasKnownGuest = isKnownCloudGuest();
  if (wasKnownGuest) {
    // Avoid hitting authenticated `account/summary` for known cloud guests; on post-checkout focus return,
    // probe guest-safe `/auth/session` first so visitors who signed in during checkout still hydrate cleanly.
    if (!refresh) return SIGNED_OUT_ENTITLEMENT_SUMMARY;
    const signedInNow = await hasCloudBrowserSession();
    if (!signedInNow) return SIGNED_OUT_ENTITLEMENT_SUMMARY;
  }
  const raw = await gatewayRequest<CloudAccountSummaryPayload>(
    refresh ? 'account/summary?refresh=true' : 'account/summary',
    'GET',
    undefined,
    { suppressAuthRecovery: true },
  );
  const summary = normalizeEntitlementSummary(raw);
  if (wasKnownGuest && summary?.state === 'signed-in') {
    setCloudAuthHint('authenticated');
  }
  return summary;
}

export function captureCurrentPlan(): Promise<string | undefined> {
  return readEntitlementAccountSummary(false)
    .then(summary => readAccountPlan(summary))
    .catch(() => undefined);
}

/** Shared post-checkout account refresh and attribution reporting. */
export function refreshEntitlementAfterCheckout(
  trackingPage: NonNullable<Fields<'entitlement_refresh_result'>['page_name']>,
  hookId: EntitlementHookId,
  entryId: string,
  prevPlanPromise: Promise<string | undefined> = Promise.resolve(undefined),
  onError?: (message: string) => void,
  context?: AttributionContext,
): Promise<void> {
  const extra = {
    ...(context?.studioId ? { studio_id: context.studioId } : {}),
    ...(context?.modality ? { modality: context.modality } : {}),
    ...(context?.entryFrom ? { entry_from: context.entryFrom } : {}),
  };
  return Promise.all([prevPlanPromise, readEntitlementAccountSummary(true)])
    .then(([prevPlan, updated]) => {
      const { billingOk, planChanged } = evaluateEntitlementRefresh(prevPlan, updated);
      reportEntitlementRefresh(trackingPage, hookId, entryId, billingOk ? 'success' : 'failure', planChanged, extra);
      if (billingOk) {
        notifyProvidersChanged();
        window.dispatchEvent(new Event('motion:account-changed'));
      }
    })
    .catch((error: unknown) => {
      reportEntitlementRefresh(trackingPage, hookId, entryId, 'failure', false, extra);
      if (onError) onError(error instanceof Error ? error.message : String(error));
    });
}

type TrackingPageName = NonNullable<Fields<'entitlement_refresh_result'>['page_name']>;

/**
 * Arms one checkout return for a single touchpoint entry.
 *
 * State stays local to the hook call, so unmounting an entry (or hiding it inside a React
 * `<Activity mode="hidden">` boundary along with its effects) cannot leave a stale refresh behind for
 * another entry or a later test. A parent that stays mounted across route switches owns the listener
 * for a child that lives inside `<Activity>`; the child then defers to it with `{ enabled: false }`
 * instead of attaching a second listener for the same hook.
 */
export function useCheckoutReturnRefresh(
  trackingPage: TrackingPageName,
  hookId: EntitlementHookId,
  context?: AttributionContext,
  options?: { enabled?: boolean },
) {
  const enabled = options?.enabled ?? true;
  // A checkout started while enabled is still followed to its return after the entry hides (e.g. the campaign ends).
  const [armed, setArmed] = useState(false);
  const pendingRef = useRef<{
    entryId: string;
    trackingPage: TrackingPageName;
    prevPlanPromise?: Promise<string | undefined>;
  } | undefined>(undefined);
  const studioId = context?.studioId;
  const modality = context?.modality;
  const entryFrom = context?.entryFrom;

  useEffect(() => {
    if (!enabled && !armed) return;
    const refreshContext: AttributionContext = {
      ...(studioId ? { studioId } : {}),
      ...(modality ? { modality } : {}),
      ...(entryFrom ? { entryFrom } : {}),
    };
    const onReturn = () => {
      const pending = pendingRef.current;
      if (!pending?.prevPlanPromise || document.visibilityState !== 'visible') return;
      const { prevPlanPromise } = pending;
      pending.prevPlanPromise = undefined;
      void refreshEntitlementAfterCheckout(pending.trackingPage, hookId, pending.entryId, prevPlanPromise, undefined, refreshContext);
    };
    // A guest's upgrade click opens the plans dialog only after sign-in; returning from the sign-in page spent the
    // pending refresh, so the dialog opening arms it again. One entry claims the event when several share a hook.
    const onPlansOpened = (event: Event) => {
      const detail = (event as CustomEvent<UpgradePlansOpenedDetail>).detail;
      if (!detail || detail.claimed || detail.hookId !== hookId) return;
      const owns = pendingRef.current?.entryId === detail.entryId;
      if (!enabled && !owns) return;
      const claim = () => {
        if (detail.claimed) return;
        detail.claimed = true;
        const previous = pendingRef.current;
        pendingRef.current = {
          entryId: detail.entryId,
          trackingPage: previous?.entryId === detail.entryId ? previous.trackingPage : trackingPage,
          prevPlanPromise: captureCurrentPlan(),
        };
      };
      // The entry that holds this click takes it at once. Otherwise entries sharing a hook (the header banner and the
      // game feed banner) differ by studio: the clicked studio's entry next, an entry with no studio of its own last.
      if (owns) claim();
      else if (studioId && detail.studioId) { if (studioId === detail.studioId) queueMicrotask(claim); }
      else queueMicrotask(() => queueMicrotask(claim));
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener(UPGRADE_PLANS_OPENED_EVENT, onPlansOpened);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener(UPGRADE_PLANS_OPENED_EVENT, onPlansOpened);
    };
  }, [enabled, armed, trackingPage, hookId, studioId, modality, entryFrom]);

  return useCallback((entryId: string) => {
    if (!enabled) return;
    pendingRef.current = { entryId, trackingPage, prevPlanPromise: captureCurrentPlan() };
    setArmed(true);
  }, [enabled, trackingPage]);
}
