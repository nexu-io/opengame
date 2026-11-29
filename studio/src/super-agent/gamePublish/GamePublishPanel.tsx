import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useAccountSummary } from '../../motion/AccountSettings';
import { BLACK_FRIDAY_CAMPAIGN, campaignPricingUrl, newCampaignEntryId, useBlackFridayActive } from '../../motion/campaignAttribution';
import { readAccountPlan, useCheckoutReturnRefresh } from '../../motion/entitlementAttribution';
import { reportEntitlementGateClick, reportEntitlementGateView } from '../../motion/pageTracking';
import { downloadPackage } from './gamePackage';
import { gamePublishActions, useGamePublishSession, type GamePublishChooseOptions, type GamePublishSession } from './gamePublishStore';
import { GamePublishResultAction } from './GamePublishThread';
import { ENABLED_PUBLISH_PLATFORMS, GAME_PUBLISH_PLATFORMS, gamePublishPlatform, type GamePublishPlatform, type GamePublishPlatformId } from './platforms';
import { PlatformIcon } from '../../../../packages/design-system/react/PlatformIcon';
import { CompactLink, WechatProgress } from './WechatProgress';
import { PlatformInlineControls, PlatformProgress } from './PlatformStepControls';
import { useOpenDesignPublishSignIn } from './useOpenDesignPublishSignIn';
import './gamePublish.css';

type Notify = (message: string, tone?: 'info' | 'error') => void;

/**
 * Right-hand publish panel, docked inside the Artifact viewer next to the game preview.
 * Fixed position and height; one step at a time. Real work (OpenDesign link, packages) reports
 * its real result; console steps record what the user says they did.
 */
export function GamePublishPanel({ artifactId, coverUrl, coverUrls, presentation = 'drawer', onChooseDouyin, onNotify }: {
  artifactId: string;
  coverUrl?: string;
  coverUrls?: readonly string[];
  presentation?: 'drawer' | 'studio';
  onChooseDouyin?: (artifactId: string, options: GamePublishChooseOptions) => void;
  onNotify?: Notify;
}) {
  const { t } = useI18n();
  const { account, error: accountError } = useAccountSummary();
  const session = useGamePublishSession(artifactId);

  const coverCandidates = (() => {
    const out: string[] = [];
    for (const raw of [...(coverUrls ?? []), ...(coverUrl ? [coverUrl] : [])]) {
      const trimmed = raw?.trim();
      if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    }
    return out;
  })();
  const coverKey = coverCandidates.join('\0');
  const [coverIdx, setCoverIdx] = useState(0);
  const [selectedPlatformId, setSelectedPlatformId] = useState<GamePublishPlatformId | null>(null);
  const [managingPlatformId, setManagingPlatformId] = useState<GamePublishPlatformId | null>(null);
  useEffect(() => {
    setCoverIdx(0);
  }, [coverKey]);
  useEffect(() => {
    setSelectedPlatformId(null);
    setManagingPlatformId(null);
  }, [artifactId]);
  const activeCoverUrl = coverCandidates[coverIdx];

  // Resolve any deferred OpenDesign link decision once the account summary resolves or fails, even after panel reopen.
  useEffect(() => {
    if (!session?.linkDeferred || (!account && !accountError)) return;
    gamePublishActions.resolveDeferredLink(artifactId, account?.state === 'signed-in');
  }, [account, accountError, artifactId, session?.linkDeferred]);

  if (!session?.open) return null;
  const platform = gamePublishPlatform(session.platformId);
  const managedPlatform = managingPlatformId ? gamePublishPlatform(managingPlatformId) : undefined;
  const close = () => gamePublishActions.close(artifactId);

  const launchPlatform = (id: GamePublishPlatformId) => {
    setManagingPlatformId(null);
    setSelectedPlatformId(id);
    const options = !account && !accountError ? { deferLink: true } : { signedIn: account?.state === 'signed-in' };
    if (id === 'douyin-minigame' && onChooseDouyin) onChooseDouyin(artifactId, options);
    else gamePublishActions.choose(artifactId, id, options);
  };

  const header = (title: string, back?: { label: string; onClick: () => void }) => (
    <header className="om-gp-head">
      {back && (
        <Button variant="plain" type="button" className="om-gp-back" onClick={back.onClick}>
          <RemixIcon name="arrow-left-s-line" size={15} />
          <span>{back.label}</span>
        </Button>
      )}
      <h2 className="om-gp-title">{title}</h2>
      <Button variant="plain" type="button" className="om-gp-close" aria-label={t('Close')} onClick={close}>
        <RemixIcon name="close-line" size={16} />
      </Button>
    </header>
  );

  // Platform cards display explicit Published / In progress / Not published status badges.
  // Clicking a card selects it instead of abruptly starting publish; the explicit Publish / Continue / Manage button triggers action.
  const tiles = (list: readonly GamePublishPlatform[]) => (
    <div className="om-gp-platforms" role="group" aria-label={t('Choose a platform')}>
      {list.map(item => {
        const isPublished = session.published.includes(item.id);
        const isRunning = !isPublished && session.platformId === item.id && session.view === 'step';
        const isSelected = selectedPlatformId === item.id;
        const statusState = isPublished ? 'published' : isRunning ? 'running' : 'unpublished';
        const statusLabel = isPublished ? t('Published') : isRunning ? t('In progress') : t('Not published');
        const actionLabel = isPublished ? t('Manage') : isRunning ? t('Continue') : t('Publish');

        return (
          <div
            key={item.id}
            className="om-gp-platform-card"
            data-platform-id={item.id}
            data-state={statusState}
            data-selected={isSelected || undefined}
            onClick={() => setSelectedPlatformId(item.id)}
          >
            <span className="om-gp-platform-status" data-state={statusState}>
              <span className="om-gp-platform-status-dot" aria-hidden="true" />
              <span>{statusLabel}</span>
            </span>
            <span className="om-gp-platform-mark">
              {item.icon
                ? <PlatformIcon platform={item.icon} />
                : <span className="om-platform-icon om-gp-badge" aria-hidden="true">{item.badge}</span>}
            </span>
            <span className="om-gp-platform-name">{t(item.name)}</span>
            <div className="om-gp-platform-action">
              <Button
                variant="plain"
                type="button"
                className="om-gp-platform-action-btn"
                data-primary={!isPublished || undefined}
                onClick={event => {
                  event.stopPropagation();
                  if (isPublished) {
                    setManagingPlatformId(item.id);
                  } else {
                    launchPlatform(item.id);
                  }
                }}
              >
                {actionLabel}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );

  const enabled = GAME_PUBLISH_PLATFORMS.filter(item => ENABLED_PUBLISH_PLATFORMS.includes(item.id));

  let body: ReactNode;
  let foot: ReactNode;
  let head: ReactNode;

  if (managedPlatform && session.published.includes(managedPlatform.id)) {
    head = header(t(managedPlatform.name), {
      label: t('Platforms'),
      onClick: () => setManagingPlatformId(null),
    });
    const pkg = session.package?.state === 'ready' && session.package.result ? session.package.result : null;
    body = (
      <div className="om-gp-manage">
        <div className="om-gp-manage-summary">
          <span className="om-gp-platform-mark">
            {managedPlatform.icon
              ? <PlatformIcon platform={managedPlatform.icon} />
              : <span className="om-platform-icon om-gp-badge" aria-hidden="true">{managedPlatform.badge}</span>}
          </span>
          <div className="om-gp-manage-copy">
            <div className="om-gp-manage-title-row">
              <strong>{t(managedPlatform.name)}</strong>
              <span className="om-gp-platform-status" data-state="published">
                <span className="om-gp-platform-status-dot" aria-hidden="true" />
                <span>{t('Published')}</span>
              </span>
            </div>
            <p>{t('Published on {platform}', { platform: t(managedPlatform.name) })}</p>
          </div>
        </div>

        {session.linkUrl && (
          <div className="om-gp-manage-row">
            <div className="om-gp-manage-row-label">{t('OpenDesign play link')}</div>
            <CompactLink url={session.linkUrl} onNotify={onNotify} />
          </div>
        )}

        {pkg && (
          <div className="om-gp-manage-row">
            <div className="om-gp-manage-row-label">{pkg.fileName}</div>
            <Button variant="plain" type="button" className="om-gp-text-btn" onClick={() => downloadPackage(pkg)}>
              {t('Download')}
            </Button>
          </div>
        )}

        {managedPlatform.resultAction && managedPlatform.resultHref && (
          <GamePublishResultAction action={managedPlatform.resultAction} href={managedPlatform.resultHref} />
        )}

        <div className="om-gp-manage-actions">
          <Button
            variant="plain"
            type="button"
            className="om-gp-primary"
            onClick={() => launchPlatform(managedPlatform.id)}
          >
            <RemixIcon name="refresh-line" size={14} />
            <span>{t('Update & republish')}</span>
          </Button>
        </div>
      </div>
    );
    foot = (
      <>
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={() => setManagingPlatformId(null)}>
          {t('Publish to another platform')}
        </Button>
        <span className="om-gp-spacer" />
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={close}>{t('Close')}</Button>
      </>
    );
  } else if (platform?.id === 'wechat' && session.view !== 'list') {
    // WeChat is guided by the Agent in the conversation; the panel only shows where things stand.
    head = header(t(platform.name), { label: t('Platforms'), onClick: () => gamePublishActions.showList(artifactId) });
    body = <WechatProgress session={session} onNotify={onNotify} />;
    foot = (
      <>
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={close}>{t('Hide for now')}</Button>
        <span className="om-gp-spacer" />
      </>
    );
  } else if (session.view === 'list' || !platform) {
    head = header(t('Choose a platform'));
    body = (
      <>
        <div className="om-gp-hero">
          {activeCoverUrl ? (
            <img
              key={activeCoverUrl}
              src={activeCoverUrl}
              alt=""
              onError={() => setCoverIdx(idx => idx + 1)}
            />
          ) : (
            <span className="om-gp-hero-placeholder"><RemixIcon name="gamepad-line" size={22} /></span>
          )}
          <div>
            <strong>{session.gameTitle}</strong>
            <p>{t('Pick one to start. Steps are shown one at a time.')}</p>
          </div>
        </div>
        {tiles(enabled)}
        <OpenDesignChoice session={session} onNotify={onNotify} />
      </>
    );
  } else {
    // Without a conversation, the same step controls stay beside the game preview.
    head = header(t(platform.name), { label: t('Platforms'), onClick: () => gamePublishActions.showList(artifactId) });
    body = (
      <>
        {!session.chatId && <PlatformInlineControls session={session} onNotify={onNotify} />}
        <PlatformProgress session={session} onNotify={onNotify} />
        {session.view === 'result' && <GamePublishResultAction action={platform.resultAction} href={platform.resultHref} />}
      </>
    );
    foot = session.view === 'result' ? (
      <>
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={() => gamePublishActions.showList(artifactId)}>{t('Publish to another platform')}</Button>
        <span className="om-gp-spacer" />
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={close}>{t('Close')}</Button>
      </>
    ) : (
      <>
        <Button variant="plain" type="button" className="om-gp-secondary" onClick={close}>{t('Hide for now')}</Button>
        <span className="om-gp-spacer" />
      </>
    );
  }

  return (
    <aside className="om-gp-panel" data-presentation={presentation} aria-label={t('Publish panel')}>
      {head}
      <div className="om-gp-body">{body}</div>
      {foot && <footer className="om-gp-foot">{foot}</footer>}
    </aside>
  );
}

/**
 * OpenDesign, one small line under the platform tiles, checked by default: every platform picked above also
 * publishes the OpenDesign play link. "Only OpenDesign" publishes the link on its own.
 * Adds direct sign-in hook for guests and Unlisted (Go+) upgrade hook for Free users with full attribution.
 */
function OpenDesignChoice({ session, onNotify }: { session: GamePublishSession; onNotify?: Notify }) {
  const { locale, t } = useI18n();
  const { account, signedIn, authorizing, signingIn, startSignIn: startPanelSignIn } = useOpenDesignPublishSignIn(session.artifactId, onNotify, 'game_publish_panel_signin', false);
  const campaign = useBlackFridayActive();
  const [upgradeEntryId, setUpgradeEntryId] = useState(newCampaignEntryId);
  const markCheckoutReturn = useCheckoutReturnRefresh('creative_studio', 'game_publish_unlisted_upgrade');
  const reportedGateRef = useRef<string | null>(null);

  const plan = readAccountPlan(account);
  const isFreePlan = signedIn && plan === 'free';
  const isPaidPlan = signedIn && Boolean(plan) && plan !== 'free';
  const needsSignIn = Boolean(account && !signedIn && (session.linkToo || session.linkError?.authRequired));

  // Report gate impression once per distinct state.
  useEffect(() => {
    if (needsSignIn && reportedGateRef.current !== 'signin') {
      reportedGateRef.current = 'signin';
      reportEntitlementGateView('creative_studio', 'game_publish_panel_signin', {
        studio_id: 'game',
        publish_target: 'game',
      });
    } else if (isFreePlan && reportedGateRef.current !== 'unlisted') {
      reportedGateRef.current = 'unlisted';
      reportEntitlementGateView('creative_studio', 'game_publish_unlisted_upgrade', {
        studio_id: 'game',
        publish_target: 'game',
        entry_id: upgradeEntryId,
        ...(campaign ? { campaign_id: BLACK_FRIDAY_CAMPAIGN } : {}),
      });
    }
  }, [needsSignIn, isFreePlan, upgradeEntryId, campaign]);

  function handleUpgradeClick() {
    const clickedId = upgradeEntryId;
    markCheckoutReturn(clickedId);
    reportEntitlementGateClick('creative_studio', 'open_pricing', 'game_publish_unlisted_upgrade', {
      studio_id: 'game',
      publish_target: 'game',
      entry_id: clickedId,
      ...(campaign ? { campaign_id: BLACK_FRIDAY_CAMPAIGN } : {}),
    });
    window.setTimeout(() => setUpgradeEntryId(newCampaignEntryId()), 0);
  }

  const upgradeHref = campaignPricingUrl(locale, 'opengame_publish_unlisted', upgradeEntryId, { studioId: 'game', modality: 'all' });

  return (
    <div className="om-gp-od-block">
      {session.linkUrl ? (
        <div className="om-gp-od-line" data-done>
          <RemixIcon name="checkbox-circle-fill" size={14} />
          <span className="om-gp-od-line-text">{t('Live on OpenDesign')}</span>
          <CompactLink url={session.linkUrl} onNotify={onNotify} />
        </div>
      ) : (
        <div className="om-gp-od-line" data-failed={session.linkError ? true : undefined}>
          <label className="om-gp-od-line-text">
            <input
              type="checkbox"
              checked={session.linkToo}
              disabled={session.linkPublishing}
              onChange={event => gamePublishActions.setLinkToo(session.artifactId, event.target.checked)}
            />
            <span>
              {session.linkPublishing ? t('Publishing on OpenDesign…')
                : session.linkError ? (session.linkError.authRequired ? t('Sign in to OpenDesign to publish your play link.') : t('Publishing failed: {message}', { message: session.linkError.message }))
                  : t('Also publish on OpenDesign')}
            </span>
          </label>
          {!session.linkPublishing && !needsSignIn && (
            <Button variant="plain" type="button" className="om-gp-text-btn" onClick={() => void gamePublishActions.publishLink(session.artifactId)}>
              {session.linkError ? t('Try again') : t('Publish to OpenDesign')}
            </Button>
          )}
        </div>
      )}

      {needsSignIn && !session.linkUrl && (
        <div className="om-gp-monetization-card" data-testid="game-publish-signin-hook">
          <div className="om-gp-monetization-copy">
            <strong>{t('Sign in to publish a live play link')}</strong>
            <span>{t('Get an instant OpenDesign play URL you can share for playtesting.')}</span>
          </div>
          <Button
            variant="plain"
            type="button"
            className="om-gp-primary om-gp-monetization-btn"
            disabled={signingIn || authorizing}
            onClick={() => void startPanelSignIn()}
          >
            <RemixIcon name={authorizing ? 'loader-4-line' : 'login-box-line'} size={14} className={authorizing ? 'animate-spin motion-reduce:animate-none' : undefined} />
            <span>{authorizing ? t('Waiting for sign-in…') : t('Sign in with OpenDesign')}</span>
          </Button>
        </div>
      )}

      {isFreePlan && (
        <div className="om-gp-monetization-card" data-tone="upgrade" data-testid="game-publish-unlisted-hook">
          <div className="om-gp-monetization-copy">
            <strong>
              <RemixIcon name="eye-off-line" size={13} />
              <span>{t('Unlisted link (private playtest)')}</span>
            </strong>
            <span>{t('Free links are shared in the community. Upgrade to Go+ to keep playtest links unlisted.')}</span>
          </div>
          <a
            className="om-gp-upgrade-link"
            href={upgradeHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleUpgradeClick}
          >
            <RemixIcon name="sparkling-line" size={13} />
            <span>{campaign ? t('Upgrade · 50% OFF') : t('Upgrade to Go+')}</span>
            <RemixIcon name="external-link-line" size={12} />
          </a>
        </div>
      )}

      {isPaidPlan && (
        <div className="om-gp-unlisted-badge" data-testid="game-publish-unlisted-unlocked">
          <RemixIcon name="shield-check-line" size={13} />
          <span>{t('Unlisted playtest links unlocked on your plan')}</span>
        </div>
      )}
    </div>
  );
}
