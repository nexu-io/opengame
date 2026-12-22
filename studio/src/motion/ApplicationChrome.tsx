import { setObservabilityContext } from '@openmotion/observability/browser';
import { syncMotionTrackingIdentity } from './trackingIdentity';
import { setTrackingV2IdentityPending, trackV2ElementClicked } from './trackingV2';
import { mapCreativePageToV2Page } from '../router/routeRegistry';
import { useV2RouteContext } from '../router/V2RouteContext';
import { sanitizeSnakeEnum } from '../../../tracking/v2/contract.ts';
import { usesHostedStudioAccount, useCloudFeatureEnabled } from '../utils/cloudFeatures';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../icons/RemixIcons';
import { Menu, MenuItem, MenuSeparator, MenuSubmenu, MenuRadioGroup, MenuRadioItem } from '../components/ui/Menu';
import { Tooltip } from '../components/ui/Tooltip';
import { languages, useI18n, type Locale } from '../i18n/I18n';
import { setStudioTheme, useStudioThemePreference } from '../utils/studioTheme';
import { exportDesktopDiagnosticBundle, getDesktopBridge, isDesktopApp } from '../utils/platformHost';
import { useOdSilentSignInPending } from './odSilentSignIn';
import { signOutHostedAccount, syncHostedActiveWorkspace, useAccountSummary, type CloudWorkspaceSummary } from './AccountSettings';
import { buildTeamConsoleUrl } from './teamInvite';
import { startDirectAccountSignIn } from './directSignIn';
import { clickMethod, clickOption, trackStudioClick } from './editorTracking';
import type { CreativePage } from './exploreTracking';
import { send } from './reporting';
import { repositorySupportLinks } from './githubRepository';
import type { SettingsSection } from './workspacePageRouting';
import { useEffect, useRef } from 'react';
import { StartEntry } from './StartEntry';
import { AccountAvatar, BalanceMenuItem, YearEndAccountMenuItem, planLabel, quotaShare } from './BalanceEntry';
import balanceStyles from './BalanceEntry.module.css';
import { useBlackFridayActive } from './campaignAttribution';
import { useCheckoutReturnRefresh } from './entitlementAttribution';
import { useCloudWebMode } from './entitlementModalBus';
import { isUltraPlanTier, normalizePlanTier } from './yearEndFlagships';
import { notifyProvidersChanged } from './useProviderDirectory';
import { preloadWorkspacePage } from '../router/lazyPages';
import { canInviteWorkspaceMembers } from './workspaceInvite';
import { navigateWorkspaceHistory } from '../utils/workspaceHistory';

/**
 * Resolve a safe workspace-level destination when switching workspaces from a
 * workspace-scoped entity route (e.g. `/agent/<chatId>`, `/design/projects/<id>`,
 * `/editor/<id>`) so the app exits the previous workspace's entity cleanly instead
 * of refetching it under the new workspace and showing a load failure (OPEND-8451).
 */
export function workspaceSwitchExitHref(href: string): string | null {
  try {
    const url = new URL(href, 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (/^\/agent\/.+/.test(path)) return '/agent';
    if (/^\/design\/projects\/.+/.test(path)) return '/design';
    if (/^\/editor\/.+/.test(path)) return '/motion';
    if (/^\/assets\/.+/.test(path)) return '/assets';
    if (/^\/scenarios\/[^/]+\/.+/.test(path)) return '/scenarios';
    if (/^\/studios\/tv\/.+/.test(path)) return '/studios/tv';
    if (path === '/studios/game' && (url.searchParams.has('game') || url.searchParams.has('project'))) {
      return '/studios/game';
    }
    if (url.searchParams.has('chat')) return '/agent';
    if (url.searchParams.has('designProject')) return '/design';
    if (url.searchParams.has('project') || /^#project\/.+/.test(url.hash)) return '/explore';
    return null;
  } catch {
    return null;
  }
}

const avatarSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const themeLabels = { light: 'Light', dark: 'Dark', system: 'System' } as const;
/** Plans with nothing above them: the account menu shows no upgrade for these. Legacy `go max` / `go_max` count as Max. */
const TOP_PLANS = new Set(['max', 'ultra', 'team', 'enterprise']);

export function WorkspaceUtilityActions({ openSettings }: { openSettings: (section: SettingsSection) => void }) {
  const { t } = useI18n();
  const modelProvidersEnabled = useCloudFeatureEnabled('modelProviders');
  const item = (label: string, icon: string, action: () => void) => (
    <Tooltip label={t(label)} side="top">
      <IconButton variant="ghost" className="motion-icon-button" aria-label={t(label)} onPointerEnter={() => preloadWorkspacePage('settings')} onFocus={() => preloadWorkspacePage('settings')} onClick={action} icon={<RemixIcon name={icon} size={18} />} />
    </Tooltip>
  );
  return <nav className="motion-sidebar-utilities" aria-label={t('Application navigation')}>
    {item('Settings', 'settings-3-line', () => openSettings('general'))}
    {modelProvidersEnabled && item('Model providers', 'brain-line', () => openSettings('providers'))}
    {item('Help', 'question-line', () => openSettings('help'))}
  </nav>;
}

export function ApplicationAccountMenu({
  settings,
  openSettings,
  trackingPage,
  variant = 'header',
}: {
  settings: SettingsSection | null;
  openSettings: (section: SettingsSection) => void;
  trackingPage?: CreativePage;
  variant?: 'header' | 'sidebar';
}) {
  const { t, locale, setLocale } = useI18n();
  const brandKitEnabled = useCloudFeatureEnabled('brandKit');
  const desktopApp = isDesktopApp();
  const silentSignInPending = useOdSilentSignInPending();
  const { account, refresh } = useAccountSummary();
  const cloudWeb = useCloudWebMode();
  const showGuestAvatar = usesHostedStudioAccount(cloudWeb) && account?.state === 'signed-out';
  useEffect(() => {
    if (!account?.authMode) {
      setTrackingV2IdentityPending(true);
      return;
    }
    setObservabilityContext({
      userId: account.state === 'signed-in' ? (account.userId ?? null) : null,
      workspaceId: account.activeWorkspace?.id ?? null,
      workspaceRole: account.activeWorkspace?.role ?? null,
      authMode: account.authMode ?? null,
    });
    syncMotionTrackingIdentity({
      signedIn: account.state === 'signed-in',
      userId: account.state === 'signed-in' ? (account.appUserId ?? account.userId ?? null) : null,
      workspaceId: account.activeWorkspace?.externalWorkspaceId ?? account.activeWorkspace?.id ?? null,
      workspaceRole: account.activeWorkspace?.role ?? null,
      planTier: account.state === 'signed-in' && !account.billingUnavailable ? (account.plan ?? null) : null,
    });
  }, [account]);
  const theme = useStudioThemePreference();
  const accountState = account?.state, previousState = useRef<string | undefined>(undefined);
  // A header sign-in finishes in the browser: announce it here, since Settings > Account is not open to do so.
  useEffect(() => {
    if (previousState.current === 'authorizing' && accountState === 'signed-in') { notifyProvidersChanged(); window.dispatchEvent(new Event('motion:account-changed')); }
    // A header sign-in that fails in the background shows its reason and recovery on Settings > Account.
    if (previousState.current === 'authorizing' && accountState !== 'signed-in' && account?.errorCode && trackingPage) openSettings('account');
    previousState.current = accountState;
  }, [accountState, account?.errorCode, trackingPage, openSettings]);
  // Plan and balance load once per sign-in, not again on every SPA route.
  const showAccountBilling = Boolean(trackingPage);
  useEffect(() => { if (showAccountBilling && accountState === 'signed-in') void refresh(true, true); }, [showAccountBilling, accountState, refresh]);
  // Top-ups happen in the browser: read the balance again when the visitor comes back to Studio.
  useEffect(() => {
    if (!showAccountBilling || accountState !== 'signed-in') return;
    const onReturn = () => { if (document.visibilityState === 'visible') void refresh(true, true); };
    window.addEventListener('focus', onReturn); document.addEventListener('visibilitychange', onReturn);
    return () => { window.removeEventListener('focus', onReturn); document.removeEventListener('visibilitychange', onReturn); };
  }, [showAccountBilling, accountState, refresh]);
  const userName = account?.user?.name?.trim() || account?.user?.email?.trim() || t('Account');
  const avatarInitial = avatarSegmenter.segment(userName)[Symbol.iterator]().next().value?.segment;
  async function signOut() {
    try {
      await signOutHostedAccount();
    } catch {
      openSettings('account');
    }
  }

  const signedIn = account?.state === 'signed-in';
  const activeWorkspace = signedIn ? account?.activeWorkspace ?? null : null;
  const workspaces = signedIn ? (account?.workspaces ?? (activeWorkspace ? [activeWorkspace] : [])) : [];
  const canInviteMembers = Boolean(activeWorkspace) && canInviteWorkspaceMembers(signedIn, activeWorkspace);
  const lastObservedWorkspaceIdRef = useRef<string | null>(null);
  const manualSwitchInFlightRef = useRef(false);
  useEffect(() => {
    const currentId = activeWorkspace?.id ?? null;
    if (!signedIn || !currentId) {
      lastObservedWorkspaceIdRef.current = null;
      return;
    }
    const previousId = lastObservedWorkspaceIdRef.current;
    lastObservedWorkspaceIdRef.current = currentId;
    if (!previousId || previousId === currentId || manualSwitchInFlightRef.current) return;
    // Server recovered a revoked/removed workspace back to personal workspace (OPEND-8359):
    // leave any stale workspace-scoped entity route cleanly and notify mounted surfaces.
    const exitHref = typeof window !== 'undefined' ? workspaceSwitchExitHref(window.location.href) : null;
    void (async () => {
      if (exitHref) {
        await navigateWorkspaceHistory(exitHref, true);
      }
      window.dispatchEvent(new Event('motion:account-changed'));
      notifyProvidersChanged();
    })();
  }, [signedIn, activeWorkspace?.id]);
  const switchWorkspace = async (workspaceId: string, externalWorkspaceId?: string | null) => {
    if (!workspaceId || workspaceId === activeWorkspace?.id) return;
    trackV2ElementClicked({ ...v2RouteFields, area: 'user_menu', element: 'section_select', option_value: 'other' });
    manualSwitchInFlightRef.current = true;
    try {
      const res = await fetch('/motion-api/account/workspaces/switch', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      });
      if (!res.ok) {
        // Stale/removed team clicked (403/404): refresh account state so removed team disappears and UI recovers.
        manualSwitchInFlightRef.current = false;
        void refresh(true, true);
        return;
      }
      const payload = (await res.json().catch(() => null)) as { activeWorkspace?: CloudWorkspaceSummary | null } | null;
      const nextWorkspace = payload?.activeWorkspace?.id
        ? payload.activeWorkspace
        : workspaces.find(w => w.id === workspaceId) ?? null;
      if (nextWorkspace) {
        lastObservedWorkspaceIdRef.current = nextWorkspace.id;
        syncHostedActiveWorkspace(nextWorkspace);
      }
      if (externalWorkspaceId) {
        await fetch('/api/design/workspaces/select', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: externalWorkspaceId }),
        }).catch(() => {});
      }
      const exitHref = typeof window !== 'undefined' ? workspaceSwitchExitHref(window.location.href) : null;
      if (exitHref) {
        await navigateWorkspaceHistory(exitHref, true);
      }
      window.dispatchEvent(new Event('motion:account-changed'));
      notifyProvidersChanged();
    } catch {
      // Keep menu resilient on transient network errors.
    } finally {
      manualSwitchInFlightRef.current = false;
    }
  };
  const openTeamConsole = (intent: 'members' | 'invite' | 'create') => {
    trackV2ElementClicked({
      ...v2RouteFields,
      area: 'user_menu',
      element: 'open_external',
      nav_target: 'external',
      option_value:
        intent === 'create'
          ? 'create_workspace'
          : intent === 'members'
            ? 'manage_members'
            : 'invite_teammates',
    });
    const href = buildTeamConsoleUrl(account, intent);
    if (href) {
      window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    openSettings('account');
  };
  const balance = signedIn && !account.billingUnavailable && account.balance != null ? account.balance : null;
  const quota = signedIn ? account.quota : undefined, share = quotaShare(quota);
  const planText = signedIn && account.plan && !account.billingUnavailable ? planLabel(account.plan, t) : null;
  const campaignActive = useBlackFridayActive();
  const billingAvailable = signedIn && !account.billingUnavailable;
  const showYearEndMenuItem = campaignActive && billingAvailable && !isUltraPlanTier(account.plan);
  // Touchpoint 06 outcome: the menu row is gone by the time the visitor returns from checkout, so the chrome listens.
  // Cloud Web has no local account refresh: the hosted checkout return is followed through markExternalCheckoutPending.
  const markYearEndCheckoutReturn = useCheckoutReturnRefresh(trackingPage ?? 'explore', 'header_pricing',
    { modality: 'all' }, { enabled: Boolean(trackingPage) && showYearEndMenuItem && !cloudWeb });
  // A known plan below the top tier gets a plain Upgrade row outside campaigns; during campaigns YearEndAccountMenuItem owns the offer.
  const normalizedPlanTier = planText !== null ? normalizePlanTier(account!.plan) : undefined;
  const normalizedPlanRaw = planText !== null ? account!.plan!.trim().toLowerCase().replace(/^go[ _]/, '') : '';
  const canUpgrade = !showYearEndMenuItem && planText !== null && !TOP_PLANS.has(normalizedPlanRaw) && !(normalizedPlanTier && TOP_PLANS.has(normalizedPlanTier));

  const routeCtx = useV2RouteContext({ page: mapCreativePageToV2Page(trackingPage) });
  const v2RouteFields = {
    page: routeCtx.page,
    ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
  };
  const menuBody = (
    <>
      <MenuItem onClick={() => {
        trackV2ElementClicked({ ...v2RouteFields, area: 'user_menu', element: 'open_account', nav_target: 'account' });
        if (trackingPage) send('ui_click', { page_name: trackingPage, area: 'header', element: 'open_account' });
        openSettings('account');
      }}><span className="om-menu-label"><RemixIcon name="user-3-line" size={16} /><span className={balanceStyles.identity}><strong>{userName}</strong>{planText && <span className={balanceStyles.plan}>{planText}</span>}</span></span></MenuItem>
      {canUpgrade && <MenuItem className="om-account-upgrade" onClick={() => {
        trackV2ElementClicked({ ...v2RouteFields, area: 'user_menu', element: 'upgrade', hook_id: 'plan_tier_gate', nav_target: 'account' });
        if (trackingPage) send('ui_click', { page_name: trackingPage, area: 'header', element: 'open_upgrade' });
        openSettings('subscription');
      }}><span className="om-menu-label"><RemixIcon name="sparkling-line" size={16} />{t('Upgrade')}</span></MenuItem>}
      {(balance !== null || share !== null) && <BalanceMenuItem balance={balance} quota={quota} trackingPage={trackingPage} openUsage={() => openSettings('subscription')} />}
      {showYearEndMenuItem && <YearEndAccountMenuItem plan={account.plan} billingInterval={account.billingInterval} share={share} trackingPage={trackingPage} onCheckout={markYearEndCheckoutReturn} />}
      {!showYearEndMenuItem && <MenuSeparator />}
      <MenuItem onClick={() => {
        trackV2ElementClicked({ ...v2RouteFields, area: 'user_menu', element: 'manage_subscription', hook_id: 'workspace_upgrade', nav_target: 'account' });
        if (trackingPage) send('ui_click', { page_name: trackingPage, area: 'header', element: 'open_subscription' });
        openSettings('subscription');
      }}><span className="om-menu-label"><RemixIcon name="bank-card-line" size={16} />{t('Subscription & usage')}</span></MenuItem>
      {brandKitEnabled && <MenuItem onClick={() => openSettings('brand-kit')}><span className="om-menu-label"><RemixIcon name="palette-line" size={16} />{t('Brand Kit')}</span></MenuItem>}
      {signedIn && (workspaces.length > 0 || canInviteMembers) && (
        <>
          <MenuSeparator />
          {workspaces.length > 0 && (
            <MenuSubmenu
              aria-label={t('Workspace')}
              className="om-selection-panel om-menu-panel"
              label={<span className="om-menu-label"><RemixIcon name="stack-line" size={16} />{t('Workspace')}</span>}
              detail={activeWorkspace?.name ?? workspaces[0]?.name}
            >
              <MenuRadioGroup value={activeWorkspace?.id ?? workspaces[0]?.id ?? ''}>
                {workspaces.map(ws => (
                  <MenuRadioItem
                    key={ws.id}
                    value={ws.id}
                    closeOnClick
                    onClick={() => void switchWorkspace(ws.id, ws.externalWorkspaceId)}
                  >
                    {ws.name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              <MenuSeparator />
              <MenuItem onClick={() => openTeamConsole('create')}>
                <span className="om-menu-label">
                  <RemixIcon name="add-line" size={16} />
                  {t('Create workspace')}
                  <RemixIcon className="om-menu-external" name="external-link-line" size={14} />
                </span>
              </MenuItem>
            </MenuSubmenu>
          )}
          {canInviteMembers && (
            <>
              <MenuItem onClick={() => openTeamConsole('members')}>
                <span className="om-menu-label">
                  <RemixIcon name="group-line" size={16} />
                  {t('Members')}
                  <RemixIcon className="om-menu-external" name="external-link-line" size={14} />
                </span>
              </MenuItem>
              <MenuItem onClick={() => openTeamConsole('invite')}>
                <span className="om-menu-label">
                  <RemixIcon name="user-add-line" size={16} />
                  {t('Invite members')}
                  <RemixIcon className="om-menu-external" name="external-link-line" size={14} />
                </span>
              </MenuItem>
            </>
          )}
        </>
      )}
      <MenuSeparator />
      <MenuItem onClick={() => openSettings('mcp')}>
        <span className="om-menu-label">
          <RemixIcon name="plug-line" size={16} />
          {t('MCP · Connect Agent')}
        </span>
      </MenuItem>
      <MenuItem onClick={() => openSettings('general')}><span className="om-menu-label"><RemixIcon name="settings-3-line" size={16} />{t('Settings')}</span></MenuItem>
      <MenuSubmenu aria-label={t('Appearance')} className="om-selection-panel om-menu-panel" label={<span className="om-menu-label"><RemixIcon name="sun-line" size={16} />{t('Appearance')}</span>} detail={t(themeLabels[theme])}>
        <MenuRadioGroup value={theme}>
          {(['light', 'dark', 'system'] as const).map(value => (
            <MenuRadioItem key={value} value={value} closeOnClick onClick={event => {
              if (theme === value) return;
              trackV2ElementClicked({ ...v2RouteFields, area: 'user_menu', element: 'toggle_theme', option_value: sanitizeSnakeEnum(value) });
              trackStudioClick('settings', 'theme_toggle', undefined, clickMethod(event), clickOption(value));
              setStudioTheme(value);
            }}>
              {t(themeLabels[value])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubmenu>
      <MenuSubmenu aria-label={t('Language')} className="om-selection-panel om-menu-panel" label={<span className="om-menu-label"><RemixIcon name="global-line" size={16} />{t('Language')}</span>} detail={languages.find(language => language.locale === locale)?.label}>
        <MenuRadioGroup value={locale} onValueChange={value => setLocale(value as Locale)}>{languages.map(language => <MenuRadioItem key={language.locale} value={language.locale} closeOnClick>{language.label}</MenuRadioItem>)}</MenuRadioGroup>
      </MenuSubmenu>
      <MenuSeparator />
      {repositorySupportLinks.map(link => <MenuItem key={link.href} render={<a href={link.href} target="_blank" rel="noopener noreferrer" />}><span className="om-menu-label"><RemixIcon name={link.icon} size={16} />{t(link.label)}<RemixIcon className="om-menu-external" name="external-link-line" size={14} /></span></MenuItem>)}
      {desktopApp && (
        <>
          <MenuItem onClick={() => { void getDesktopBridge()?.checkForUpdates(); openSettings('about'); }}>
            <span className="om-menu-label"><RemixIcon name="refresh-line" size={16} />{t('Check for updates')}</span>
          </MenuItem>
          <MenuItem onClick={() => { void exportDesktopDiagnosticBundle(); }}>
            <span className="om-menu-label"><RemixIcon name="download-2-line" size={16} />{t('Export diagnostic logs')}</span>
          </MenuItem>
        </>
      )}
      {account?.authMode === 'oidc' && signedIn && <MenuItem onClick={() => void signOut()}><span className="om-menu-label"><RemixIcon name="login-box-line" mirrored size={16} />{t('Sign out')}</span></MenuItem>}
      <MenuItem onClick={() => openSettings('help')}><span className="om-menu-label"><RemixIcon name="question-line" size={16} />{t('Help')}</span></MenuItem>
    </>
  );

  const avatarGlyph = signedIn ? (
    <AccountAvatar initial={avatarInitial} share={share} />
  ) : silentSignInPending ? (
    <span className="ui-skeleton om-avatar-skeleton" data-testid="od-silent-signin-avatar" />
  ) : (
    <>
      <RemixIcon className="om-default-avatar-icon om-default-avatar-icon-outline" name="user-3-line" size={14} />
      <svg className="om-default-avatar-icon om-default-avatar-icon-solid" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 22H4V20C4 17.2386 6.23858 15 9 15H15C17.7614 15 20 17.2386 20 20V22ZM12 13C8.68629 13 6 10.3137 6 7C6 3.68629 8.68629 1 12 1C15.3137 1 18 3.68629 18 7C18 10.3137 15.3137 13 12 13Z" /></svg>
    </>
  );

  if (variant === 'sidebar') {
    if (trackingPage && account && account.state !== 'signed-in' && !silentSignInPending && !showGuestAvatar) {
      return (
        <div className="om-app-sidebar-auth-row">
          <div className="om-app-sidebar-start-wrap">
            <StartEntry account={account} trackingPage={trackingPage} openAccount={() => openSettings('account')} />
          </div>
          <Menu
            tooltip={t('Account menu')}
            modal={false}
            side="top"
            align="end"
            aria-label={t('Account menu')}
            className="om-account-menu om-selection-panel om-menu-panel"
            trigger={
              <IconButton
                variant="ghost"
                type="button"
                className="om-app-sidebar-account-more"
                aria-label={t('Account menu')}
                onPointerEnter={() => preloadWorkspacePage('settings')}
                onFocus={() => preloadWorkspacePage('settings')}
                icon={<RemixIcon name="settings-3-line" size={16} />}
              />
            }
          >
            {menuBody}
          </Menu>
        </div>
      );
    }

    if (showGuestAvatar) {
      return (
        <Button
          variant="plain"
          type="button"
          className="om-nav-item om-account-trigger om-app-sidebar-guest-btn"
          aria-label={t('Sign in')}
          title={t('Sign in')}
          onClick={() => {
            trackV2ElementClicked({
              ...v2RouteFields,
              area: 'sidebar',
              element: 'sign_in',
              hook_id: 'header_signin',
              nav_target: 'account',
            });
            if (trackingPage) send('ui_click', { page_name: trackingPage, area: 'sidebar', element: 'sign_in' });
            void startDirectAccountSignIn('header_signin', () => openSettings('account'));
          }}
        >
          <span className="om-avatar" aria-hidden="true">
            {avatarGlyph}
          </span>
        </Button>
      );
    }

    return (
      <Menu
        modal={false}
        side="top"
        align="start"
        aria-label={t('Account menu')}
        className="om-account-menu om-selection-panel om-menu-panel"
        trigger={
          <Button
            variant="plain"
            type="button"
            className="om-nav-item om-account-trigger om-app-sidebar-account-btn"
            aria-current={settings === 'account' || settings === 'subscription' ? 'page' : undefined}
            aria-label={t('Account menu')}
            onPointerEnter={() => preloadWorkspacePage('settings')}
            onFocus={() => preloadWorkspacePage('settings')}
          >
            <span className="om-avatar" aria-hidden="true" data-round={signedIn || silentSignInPending || undefined}>
              {avatarGlyph}
            </span>
            <span className="om-app-sidebar-account-copy">
              <strong>{userName}</strong>
              {planText && <small>{planText}</small>}
            </span>
            <RemixIcon name="more-2-line" size={14} className="om-app-sidebar-account-chevron" />
          </Button>
        }
      >
        {menuBody}
      </Menu>
    );
  }

  // Not signed in: the avatar becomes the sign-in call to action. While the account loads the avatar stays, so it never flashes.
  if (trackingPage && account && account.state !== 'signed-in' && !silentSignInPending) return <StartEntry account={account} trackingPage={trackingPage} openAccount={() => openSettings('account')} />;
  const headerTooltip = signedIn && share !== null
    ? `${t('Plan quota')} · ${t('Remaining')} ${Math.round(share * 100)}%`
    : t('Account menu');
  return <Menu tooltip={headerTooltip} modal={false} side="bottom" align="end" aria-label={t('Account menu')} className="om-account-menu om-selection-panel om-menu-panel" trigger={<Button variant="plain" type="button" className="om-nav-item om-account-trigger" aria-current={settings === 'account' || settings === 'subscription' ? 'page' : undefined} aria-label={t('Account menu')} onPointerEnter={() => preloadWorkspacePage('settings')} onFocus={() => preloadWorkspacePage('settings')}><span className="om-avatar" aria-hidden="true" data-round={signedIn || silentSignInPending || undefined}>{avatarGlyph}</span></Button>}>
      {menuBody}
    </Menu>;
}
