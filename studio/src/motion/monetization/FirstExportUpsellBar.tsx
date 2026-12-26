import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { planMediaEntitlement } from '../../../../shared/account-plan';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type { CreativePage } from '../exploreTracking';
import { useI18n } from '../../i18n/I18n';
import { mapCreativePageToV2Page } from '../../router/routeRegistry';
import { useV2RouteContext } from '../../router/V2RouteContext';
import { useAccountSummary } from '../AccountSettings';
import { useCloudDisklessMode } from '../../utils/cloudRuntime';
import {
  TEAM_INVITE_COOLDOWN_KEYS,
  dismissInvitePrompt,
  isInvitePromptDismissed,
  openTeamInvitePage,
  shouldShowSoloTeamInvitePrompt,
  subscribeInvitePromptDismissal,
  trackTeamInviteViewed,
} from '../teamInvite';
import { getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from '../swrCache';
import { newCampaignEntryId } from '../campaignAttribution';
import { templateTrackingIds } from '../entitlementAttribution';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../pageTracking';
import { isTrackingV2Protocol, trackV2ElementClicked, trackV2ElementViewedWithEntryId } from '../trackingV2';
import { toV2MonetizationStudio, type MonetizationStudioId } from '../../../../shared/monetization-studio';
import { openBalanceGate } from './monetizationGateBus';
import { Tooltip } from '../../components/ui/Tooltip';
import { RiCloseLine, RiSparklingLine, RiUserAddLine } from 'open-design-ui/icons';
import './monetizationGate.css';

const DISMISSED_KEY_PREFIX = 'opengame.first-export-upsell.dismissed.v1:';
const dismissedAccountsInMemory = new Set<string>();
const dismissalListeners = new Set<() => void>();
subscribePrivateStorageInvalidation(() => {
  dismissedAccountsInMemory.clear();
  for (const listener of dismissalListeners) listener();
});

function accountDismissalKey(account?: AccountSummary | null): string {
  if (!account || account.state !== 'signed-in') return 'anonymous';
  const appUserId = (account as AccountSummary & { appUserId?: string | null }).appUserId?.trim();
  const raw = appUserId || account.user?.email?.trim().toLowerCase() || account.user?.name?.trim().toLowerCase();
  return raw || 'signed-in';
}

function readDismissed(accountKey: string): boolean {
  if (dismissedAccountsInMemory.has(accountKey)) return true;
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(`${DISMISSED_KEY_PREFIX}${accountKey}`) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(accountKey: string): void {
  dismissedAccountsInMemory.add(accountKey);
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(`${DISMISSED_KEY_PREFIX}${accountKey}`, '1');
  } catch {
    // Keep in-memory dismissal when storage is unavailable.
  }
  for (const listener of dismissalListeners) listener();
}

/**
 * Pure check for whether the commercial FirstExportUpsellBar will render for an account
 * (Free/Go tier, billing healthy, and not dismissed). Used by sibling collab invite prompts
 * to guarantee commercial upsells and team-invite prompts never stack in the same container.
 */
export function isFirstExportUpsellVisible(account?: AccountSummary | null): boolean {
  if (!account || account.state !== 'signed-in' || account.billingUnavailable) return false;
  if (planMediaEntitlement(account.plan) !== 'not-included') return false;
  return !readDismissed(accountDismissalKey(account));
}

/** Test hook: reset all per-account dismissal state. */
export function resetFirstExportUpsellDismissal(): void {
  dismissedAccountsInMemory.clear();
  try {
    if (typeof window !== 'undefined') {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(DISMISSED_KEY_PREFIX)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage failures in restricted environments.
  }
  for (const listener of dismissalListeners) listener();
}

const STUDIO_COPY: Record<MonetizationStudioId, { title: string; subtitle: string }> = {
  motion: {
    title: 'Upgrade to Plus to unlock hosted image, video & audio generation',
    subtitle: 'Includes 20 concurrent tasks and 30+ flagship models.',
  },
  tv: {
    title: 'Upgrade to Plus to unlock hosted image, video & audio generation',
    subtitle: 'Includes 20 concurrent tasks and 30+ flagship models.',
  },
  ads: {
    title: 'Upgrade to Plus to unlock hosted image, video & audio generation',
    subtitle: 'Includes 20 concurrent tasks and 30+ flagship models.',
  },
  game: {
    title: 'Upgrade to Plus to unlock AI game art, SFX & music',
    subtitle: 'Includes 20 concurrent tasks and hosted multimodal models.',
  },
  design: {
    title: 'Upgrade to Plus to unlock flagship models & hosted generation',
    subtitle: 'Includes 20 concurrent tasks and hosted multimodal models.',
  },
  super_agent: {
    title: 'Upgrade to Plus to unlock flagship models & hosted generation',
    subtitle: 'Includes 20 concurrent tasks and hosted image, video & audio models.',
  },
};

export interface FirstExportUpsellBarProps {
  studioId: MonetizationStudioId;
  pageName?: CreativePage;
  className?: string;
  /** Suppress the post-export solo team invite bar when a parent surface already renders one (e.g. RenderQueue). */
  suppressCollabInvite?: boolean;
}

/**
 * Lightweight inline bar shown once per account after a Free/Go user's first export or deliverable.
 * Never blocks download/play actions, stays silent for Plus+ accounts, and syncs dismissal across mounted bars.
 */
export function FirstExportUpsellBar({
  studioId,
  pageName = 'creative_studio',
  className,
  suppressCollabInvite = false,
}: FirstExportUpsellBarProps) {
  const { t } = useI18n();
  const cloudMode = useCloudDisklessMode();
  const { account } = useAccountSummary({ eager: false });
  const accountKey = accountDismissalKey(account);
  const storageEpoch = getPrivateStorageEpoch();
  const [dismissed, setDismissed] = useState(() => readDismissed(accountKey));
  const [collabDismissed, setCollabDismissed] = useState(() =>
    isInvitePromptDismissed(TEAM_INVITE_COOLDOWN_KEYS.exportBanner),
  );
  const [entryId, setEntryId] = useState<string>(newCampaignEntryId);
  const entryIdRef = useRef(entryId);
  entryIdRef.current = entryId;
  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(pageName) });
  const v2Studio = toV2MonetizationStudio(studioId);
  const viewedAccountRef = useRef<string | null>(null);

  useEffect(() => {
    const sync = () => setDismissed(readDismissed(accountKey));
    sync();
    dismissalListeners.add(sync);
    return () => {
      dismissalListeners.delete(sync);
    };
  }, [accountKey]);

  useEffect(() => {
    const syncCollab = () => setCollabDismissed(isInvitePromptDismissed(TEAM_INVITE_COOLDOWN_KEYS.exportBanner));
    syncCollab();
    return subscribeInvitePromptDismissal(syncCollab);
  }, []);

  const eligible = Boolean(
    !dismissed
      && account?.state === 'signed-in'
      && !account.billingUnavailable
      && planMediaEntitlement(account.plan) === 'not-included',
  );
  const showCollabInvite = Boolean(
    !eligible
      && !suppressCollabInvite
      && cloudMode
      && !collabDismissed
      && shouldShowSoloTeamInvitePrompt(account),
  );

  useEffect(() => {
    if (!showCollabInvite || routeCtx.suppressed) return;
    trackTeamInviteViewed({
      page: routeCtx.page,
      ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
      area: 'export_complete',
      viewKey: `export_collab_invite:${studioId}:${accountKey}`,
      ctx: { studio: v2Studio },
    });
  }, [showCollabInvite, routeCtx.suppressed, routeCtx.page, routeCtx.scene, studioId, accountKey, v2Studio]);

  useEffect(() => {
    if (!eligible || routeCtx.suppressed || viewedAccountRef.current === accountKey) return;
    viewedAccountRef.current = accountKey;
    const v2Result = trackV2ElementViewedWithEntryId(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'gate',
        hook_id: 'artifact_upgrade',
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: v2Studio, viewKey: `first_export_upsell_bar:${studioId}` },
    );
    const effectiveEntryId =
      v2Result?.status === 'duplicate' && v2Result.entryId ? v2Result.entryId : entryIdRef.current;
    if (effectiveEntryId !== entryIdRef.current) {
      entryIdRef.current = effectiveEntryId;
      setEntryId(effectiveEntryId);
    }
    reportEntitlementGateView(pageName, 'export_done_upsell', {
      studio_id: studioId,
      entry_id: effectiveEntryId,
    });
  }, [eligible, routeCtx.suppressed, routeCtx.page, routeCtx.scene, accountKey, pageName, studioId, v2Studio]);

  if (!eligible) {
    if (!showCollabInvite) return null;
    const inviteLabel = t('Invite teammates', undefined, 'publish popover');
    return (
      <div
        className={[
          'mt-2 flex items-center gap-2.5 rounded-lg border border-border bg-bg-2 px-2.5 py-2 text-step-11 text-text-2',
          className,
        ].filter(Boolean).join(' ')}
        role="region"
        aria-label={inviteLabel}
        data-testid="export-collab-invite-bar"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <RiUserAddLine size={14} className="shrink-0 text-text-3" />
          <span className="truncate">
            {t('Sharing with teammates? Invite them to collaborate')}
          </span>
        </span>
        <Tooltip label={inviteLabel} side="top">
          <Button
            size="xs"
            variant="plain"
            type="button"
            className="om-collab-invite-btn"
            data-testid="export-collab-invite-btn"
            aria-label={inviteLabel}
            onClick={() => {
              openTeamInvitePage(account, {
                page: routeCtx.page,
                ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
                area: 'export_complete',
                optionValue: 'invite_teammates_export',
                source: 'export_done',
                ctx: { studio: v2Studio },
              });
            }}
          >
            <RiUserAddLine size={13} />
            <span>{t('Invite')}</span>
          </Button>
        </Tooltip>
        <Button
          size="sm"
          variant="plain"
          type="button"
          className="ml-auto shrink-0"
          aria-label={t('Close')}
          onClick={() => {
            trackV2ElementClicked(
              {
                page: routeCtx.page,
                ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
                area: 'export_complete',
                element: 'dismiss',
                option_value: 'invite_teammates_export',
              },
              { studio: v2Studio },
            );
            dismissInvitePrompt(TEAM_INVITE_COOLDOWN_KEYS.exportBanner, 14);
          }}
        >
          <RiCloseLine size={14} />
        </Button>
      </div>
    );
  }

  const copy = STUDIO_COPY[studioId];

  function handleUpgrade() {
    const clickedId = entryIdRef.current;
    reportEntitlementGateClick(pageName, 'open_pricing', 'export_done_upsell', {
      studio_id: studioId,
      entry_id: clickedId,
    });
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'artifact_upgrade',
        entry_id: clickedId,
        ...templateTrackingIds(),
      },
      { studio: v2Studio },
    );
    openBalanceGate({
      reason: 'plan_not_included',
      pageName,
      studioId,
      modality: 'all',
      entryId: clickedId,
      hookId: 'export_done_upsell',
    });
    if (typeof isTrackingV2Protocol !== 'function' || !isTrackingV2Protocol()) {
      setEntryId(newCampaignEntryId());
    }
  }

  function handleDismiss() {
    trackV2ElementClicked(
      {
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'entitlement_gate',
        element: 'dismiss',
        hook_id: 'artifact_upgrade',
        entry_id: entryIdRef.current,
        ...templateTrackingIds(),
      },
      { studio: v2Studio },
    );
    if (isCurrentPrivateStorageEpoch(storageEpoch)) writeDismissed(accountKey);
  }

  return (
    <div
      className={['om-first-export-upsell-bar', className].filter(Boolean).join(' ')}
      role="status"
      data-testid="first-export-upsell-bar"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        padding: '8px 10px',
        marginTop: '8px',
        borderRadius: 'var(--motion-radius-lg, 10px)',
        border: '1px solid var(--motion-border-subtle)',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: '1 1 200px' }}>
        <strong style={{ fontSize: 'var(--motion-text-sm, 12px)', color: 'var(--motion-text)' }}>
          {t(copy.title)}
        </strong>
        <span style={{ fontSize: 'var(--motion-text-xs, 11px)', color: 'var(--motion-muted)' }}>
          {t(copy.subtitle)}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
        <Button size="xs" variant="primary" type="button" onClick={handleUpgrade}>
          <RiSparklingLine size={13} />
          {t('Upgrade to Plus')}
        </Button>
        <Button
          size="sm"
          variant="plain"
          type="button"
          aria-label={t('Dismiss')}
          onClick={handleDismiss}
        >
          <RiCloseLine size={14} />
        </Button>
      </div>
    </div>
  );
}
