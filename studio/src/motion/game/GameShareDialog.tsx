import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GameCard } from '../../../../shared/game-contract';
import {
  creatorProfilePublishId,
  type GameAvatarBackdrop,
  type GameCreatorPersona,
  type GamePixelAvatarId,
} from '../../../../shared/game-persona-contract';
import {
  buildGameSocialSharePayload,
  isPublicShareUrl,
  normalizeSocialShareUrl,
  type GameSocialSharePlatform,
} from '../../../../shared/game-social-share';
import type { AccountSummary } from '../../../../shared/provider-directory';
import type {
  WebPublicationRecord,
  WebPublishMode,
  WebPublishStatusResponse,
  WebPublishTargetKind,
} from '../../../../shared/web-publish';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { Tooltip } from '../../components/ui/Tooltip';
import { useDialogBehavior } from '../../components/ui/useDialogBehavior';
import { webPublishClient, webPublishErrorKind } from '../../components/webPublishClient';
import { useToast } from '../../hooks/useToast';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useAccountSummary } from '../AccountSettings';
import { gatewayRequest } from '../gatewayClient';
import { newTrackingId } from '../reporting';
import { notifyProvidersChanged } from '../useProviderDirectory';
import { coverUrl, genreCovers, genreLabels } from './gameCatalog';
import { formatCommunityCount } from './gameCommunityFeedData';
import { displayGamePlays } from './gameFeedEngine';
import { GamePixelAvatar } from './gamePixelAvatars';
import { GameSocialPlatformIcon } from './gameSocialPlatformIcons';
import './gamePersona.css';

export type GameShareDialogTarget =
  | {
      kind: 'game';
      game: GameCard;
      title: string;
      genreLabel?: string;
      creatorHandle: string;
      creatorAvatarId: GamePixelAvatarId;
      creatorBackdrop: GameAvatarBackdrop;
      publicUrl: string | null;
    }
  | {
      kind: 'creator-profile';
      persona: GameCreatorPersona;
      gamesCount: number;
      totalPlays: number;
      profileUrl?: string | null;
    };

const PLATFORM_LABELS: Record<GameSocialSharePlatform, string> = {
  x: 'X',
  discord: 'Discord',
  reddit: 'Reddit',
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  telegram: 'Telegram',
  weibo: 'Weibo',
  xiaohongshu: 'Xiaohongshu',
  instagram: 'Instagram',
  wechat: 'WeChat',
};

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall back to execCommand */ }
  try {
    if (typeof document === 'undefined') return false;
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function mergePublicationStatus(
  prev: WebPublishStatusResponse | null,
  targetKind: WebPublishTargetKind,
  targetId: string,
  title: string,
  publication: WebPublicationRecord,
): WebPublishStatusResponse {
  const previousList = prev?.publications ?? [];
  const nextList = [publication, ...previousList.filter(item => item.filePath !== publication.filePath)];
  return {
    ...(prev ?? {}),
    targetKind,
    targetId,
    projectId: targetId,
    title: prev?.title ?? title,
    accountSignedIn: true,
    accountState: 'signed-in',
    freshness: publication.contentFingerprint ? 'fresh' : (prev?.freshness ?? 'unknown'),
    fileCount: publication.fileCount,
    totalBytes: publication.totalBytes,
    bundledAssetCount: publication.bundledAssetCount ?? prev?.bundledAssetCount ?? 0,
    ...(publication.optimization ?? prev?.optimization ? { optimization: publication.optimization ?? prev?.optimization } : {}),
    publications: nextList,
    deployments: nextList,
    active: publication,
  };
}

export function GameShareDialog({
  open,
  target,
  onClose,
  onPublished,
  onProfilePublished,
  onShared,
}: {
  open: boolean;
  target: GameShareDialogTarget | null;
  onClose: () => void;
  onPublishGame?: (game: GameCard) => void;
  onPublished?: (game: GameCard, url: string) => void;
  onProfilePublished?: (url: string) => void;
  onShared?: (platform: GameSocialSharePlatform) => void;
}) {
  const { t: translate, locale } = useI18n();
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars, 'game for you');
  const toast = useToast();
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const [copiedKey, setCopiedKey] = useState<'link' | 'message' | null>(null);
  const [publishStatus, setPublishStatus] = useState<WebPublishStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [activeOp, setActiveOp] = useState<WebPublishMode | 'stop' | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [deployNotice, setDeployNotice] = useState<'ready_to_copy' | 'copied' | null>(null);

  const statusGenerationRef = useRef(0);
  const deployAfterSignInKeyRef = useRef<string | null>(null);
  const prevAccountStateRef = useRef<AccountSummary['state'] | undefined>(undefined);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const translateRef = useRef(translate);
  translateRef.current = translate;

  const isProfile = target?.kind === 'creator-profile';
  const publishTargetKind: WebPublishTargetKind = isProfile ? 'html' : 'game';
  const publishTargetId = target
    ? target.kind === 'game'
      ? target.game.id
      : creatorProfilePublishId(target.persona.username)
    : null;
  const targetKey = target
    ? target.kind === 'game'
      ? `game:${target.game.id}`
      : `profile:${target.persona.username}`
    : '';
  const targetTitle = target
    ? target.kind === 'game'
      ? target.title
      : `${target.persona.displayName} (@${target.persona.username})`
    : '';
  const targetExternalUrl = target?.kind === 'game' ? target.game.external?.url : undefined;

  const { account, refresh: refreshAccount, setAccount } = useAccountSummary({
    eager: open && Boolean(target),
  });
  const refreshAccountRef = useRef(refreshAccount);
  refreshAccountRef.current = refreshAccount;

  useDialogBehavior({ open, onClose, containerRef: dialogRef });

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!publishTargetId) return;
    const reqGen = ++statusGenerationRef.current;
    setStatusLoading(true);
    setStatusError(null);
    try {
      const next = await webPublishClient.getStatus(publishTargetKind, publishTargetId, {
        title: targetTitle,
        embedUrl: targetExternalUrl,
      });
      if (reqGen !== statusGenerationRef.current) return;
      setPublishStatus(next);
    } catch (err) {
      if (reqGen !== statusGenerationRef.current) return;
      // Passive status check failures must never mask existing public links, and can be retried inline.
      setStatusError(
        err instanceof Error
          ? err.message
          : translateRef.current('Could not check live link status', undefined, 'game for you'),
      );
    } finally {
      if (reqGen === statusGenerationRef.current) {
        setStatusLoading(false);
      }
    }
  }, [publishTargetId, publishTargetKind, targetExternalUrl, targetTitle]);

  useEffect(() => {
    statusGenerationRef.current += 1;
    deployAfterSignInKeyRef.current = null;
    setPublishStatus(null);
    setStatusLoading(false);
    setStatusError(null);
    setActiveOp(null);
    setDeployNotice(null);
    setCopiedKey(null);
    if (!open || !publishTargetId) return;
    void refreshAccountRef.current();
    void refreshStatus();
  }, [open, targetKey, publishTargetId, refreshStatus]);

  const runDeploy = useCallback(async (deployMode: WebPublishMode) => {
    if (!target || !publishTargetId || activeOp) return;
    const reqGen = ++statusGenerationRef.current;
    setActiveOp(deployMode);
    setStatusError(null);
    setDeployNotice(null);
    try {
      const published = await webPublishClient.publish(publishTargetKind, publishTargetId, {
        deployMode,
        name: targetTitle,
        embedUrl: targetExternalUrl,
      });
      if (reqGen !== statusGenerationRef.current) return;
      setPublishStatus(prev => mergePublicationStatus(prev, publishTargetKind, publishTargetId, targetTitle, published.publication));
      if (published.url) {
        if (target.kind === 'game') {
          onPublished?.(target.game, published.url);
        } else {
          onProfilePublished?.(published.url);
        }
        const copied = await writeClipboard(published.url);
        if (copied) {
          setDeployNotice('copied');
          setCopiedKey('link');
          if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
          copiedTimerRef.current = setTimeout(() => setCopiedKey(null), 1800);
          toast.showToast(t('Deployed! Playable link copied'), 'info', 'feedback');
        } else {
          setDeployNotice('ready_to_copy');
          toast.showToast(t('Deployed! Ready to copy & share'), 'info', 'feedback');
        }
      }
    } catch (err) {
      if (reqGen !== statusGenerationRef.current) return;
      setStatusError(err instanceof Error ? err.message : t('Deploy failed. Please try again.'));
      if (webPublishErrorKind(err) === 'auth_required') {
        void refreshAccount();
      } else if (webPublishErrorKind(err) === 'conflict') {
        void refreshStatus();
      }
    } finally {
      if (reqGen === statusGenerationRef.current) {
        setActiveOp(null);
      }
    }
  }, [
    activeOp,
    onProfilePublished,
    onPublished,
    publishTargetId,
    publishTargetKind,
    refreshAccount,
    refreshStatus,
    t,
    target,
    targetExternalUrl,
    targetTitle,
    toast,
  ]);

  useEffect(() => {
    const nextState = account?.state;
    const prevState = prevAccountStateRef.current;
    prevAccountStateRef.current = nextState;
    if (
      open
      && target
      && nextState === 'signed-in'
      && prevState
      && prevState !== 'signed-in'
      && deployAfterSignInKeyRef.current === targetKey
    ) {
      deployAfterSignInKeyRef.current = null;
      notifyProvidersChanged();
      window.dispatchEvent(new Event('motion:account-changed'));
      void runDeploy('publish');
    }
  }, [account?.state, open, runDeploy, target, targetKey]);

  const handleAccountAction = async (action: 'login' | 'cancel') => {
    if (!target) return;
    setAuthBusy(true);
    setStatusError(null);
    const keyAtSignIn = targetKey;
    deployAfterSignInKeyRef.current = action === 'login' ? keyAtSignIn : null;
    const entryId = action === 'login' ? newTrackingId() : undefined;
    try {
      const hookId = target.kind === 'game' ? 'game_publish_signin' : 'cloud_share_signin';
      const body = action === 'login' && entryId ? { hookId, entryId } : {};
      const next = await gatewayRequest<AccountSummary>(`settings/account/${action}`, 'POST', body);
      setAccount(next);
      notifyProvidersChanged();
      window.dispatchEvent(new Event('motion:account-changed'));
      if (action === 'login' && next.state === 'signed-in' && deployAfterSignInKeyRef.current === keyAtSignIn) {
        deployAfterSignInKeyRef.current = null;
        void runDeploy('publish');
      }
    } catch (err) {
      if (deployAfterSignInKeyRef.current === keyAtSignIn) {
        deployAfterSignInKeyRef.current = null;
      }
      setStatusError(err instanceof Error ? err.message : translate('Could not connect OpenDesign account'));
    } finally {
      setAuthBusy(false);
    }
  };

  const runStopSharing = useCallback(async () => {
    if (!target || !publishTargetId || activeOp) return;
    const reqGen = ++statusGenerationRef.current;
    setActiveOp('stop');
    setStatusError(null);
    setDeployNotice(null);
    try {
      const stopped = await webPublishClient.unpublish(publishTargetKind, publishTargetId, {
        embedUrl: targetExternalUrl,
      });
      if (reqGen !== statusGenerationRef.current) return;
      setPublishStatus(prev => {
        if (!prev) return prev;
        const previousList = prev.publications ?? [];
        const nextList = stopped.publication
          ? [stopped.publication, ...previousList.filter(item => item.filePath !== stopped.publication!.filePath)]
          : previousList;
        return {
          ...prev,
          publications: nextList,
          deployments: nextList,
          active: stopped.publication ?? (prev.active ? { ...prev.active, status: 'stopped', url: null } : null),
        };
      });
      toast.showToast(translate('Sharing paused'), 'info', 'feedback');
    } catch (err) {
      if (reqGen !== statusGenerationRef.current) return;
      setStatusError(err instanceof Error ? err.message : t('Deploy failed. Please try again.'));
      if (webPublishErrorKind(err) === 'auth_required') {
        void refreshAccount();
      } else if (webPublishErrorKind(err) === 'conflict') {
        void refreshStatus();
      }
    } finally {
      if (reqGen === statusGenerationRef.current) {
        setActiveOp(null);
      }
    }
  }, [activeOp, publishTargetId, publishTargetKind, refreshAccount, refreshStatus, t, target, targetExternalUrl, toast, translate]);

  const cloudPublishedUrl =
    publishStatus?.active?.status === 'published' && publishStatus.active.url
      ? publishStatus.active.url
      : null;
  // Every game and creator profile must deploy through OpenDesign Cloud before sharing
  // (never fall back to raw external third-party URLs). For creator profiles, allow a
  // pre-fetched OpenDesign Cloud URL to display while the live status check settles.
  const cachedProfileCloudUrl =
    publishStatus === null
    && target?.kind === 'creator-profile'
    && isPublicShareUrl(target.profileUrl)
      ? normalizeSocialShareUrl(target.profileUrl)
      : null;

  const liveUrl = useMemo(
    () => cloudPublishedUrl ?? cachedProfileCloudUrl,
    [cloudPublishedUrl, cachedProfileCloudUrl],
  );

  const requiresDeployStep = Boolean(target);
  const resolvedGenreLabel = useMemo(() => {
    if (!target || target.kind !== 'game') return undefined;
    if (target.genreLabel?.trim()) return target.genreLabel;
    const key = genreLabels[target.game.genre];
    return key ? translate(key) : undefined;
  }, [target, translate]);

  const sharePayload = useMemo(() => {
    if (!target) return null;
    if (target.kind === 'creator-profile') {
      return buildGameSocialSharePayload({
        kind: 'creator-profile',
        title: target.persona.displayName,
        creatorHandle: target.persona.username,
        url: liveUrl ?? undefined,
        locale,
      });
    }
    return buildGameSocialSharePayload({
      kind: 'game',
      title: target.title,
      genre: resolvedGenreLabel,
      creatorHandle: target.creatorHandle,
      url: liveUrl ?? undefined,
      locale,
    });
  }, [liveUrl, locale, resolvedGenreLabel, target]);

  if (!open || !target || !sharePayload) return null;

  const resolvedAccountState: AccountSummary['state'] | undefined =
    account?.state ?? publishStatus?.accountState ?? (publishStatus ? (publishStatus.accountSignedIn ? 'signed-in' : 'signed-out') : undefined);
  const accountResolved = account !== null || publishStatus !== null;
  const signedIn = resolvedAccountState === 'signed-in';
  const authorizing = resolvedAccountState === 'authorizing';
  const publishState = publishStatus?.active?.status ?? 'none';

  const markCopied = (key: 'link' | 'message') => {
    setCopiedKey(key);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => {
      setCopiedKey(current => (current === key ? null : current));
    }, 1800);
  };

  const handleCopyLink = async () => {
    if (!sharePayload.url) return;
    const ok = await writeClipboard(sharePayload.url);
    if (ok) {
      markCopied('link');
      toast.showToast(translate('Share link copied'), 'info', 'feedback');
    } else {
      toast.showToast(t('Could not copy automatically'), 'error');
    }
  };

  const handleCopyMessage = async () => {
    if (!sharePayload.url) return;
    const ok = await writeClipboard(sharePayload.copyText);
    if (ok) {
      markCopied('message');
      toast.showToast(t('Share link & message copied'), 'info', 'feedback');
    } else {
      toast.showToast(t('Could not copy automatically'), 'error');
    }
  };

  const handleCopyAndOpen = async (platform: GameSocialSharePlatform, entryUrl?: string) => {
    if (!sharePayload.url) return;
    // Open the blank destination tab synchronously before awaiting clipboard writes so popup blockers stay quiet.
    const pendingWindow = entryUrl ? window.open('about:blank', '_blank') : null;
    const ok = await writeClipboard(sharePayload.copyText);
    if (!ok) {
      pendingWindow?.close();
      toast.showToast(t('Could not copy automatically'), 'error');
      return;
    }
    toast.showToast(
      platform === 'wechat'
        ? t('Copied! Paste into WeChat to share with friends')
        : t('Copied! Paste into {platform} to post', { platform: t(PLATFORM_LABELS[platform]) }),
      'info',
      'feedback',
    );
    if (entryUrl) {
      if (pendingWindow) {
        pendingWindow.opener = null;
        pendingWindow.location.href = entryUrl;
      } else {
        window.open(entryUrl, '_blank', 'noopener,noreferrer');
      }
    }
    onShared?.(platform);
  };

  const gameFallbackCover = target.kind === 'game' ? genreCovers[target.game.genre] : undefined;
  const gameCover = target.kind === 'game' ? (coverUrl(target.game) ?? gameFallbackCover) : null;
  const step2Unlocked = Boolean(liveUrl);

  const step1DoneLabel = isProfile ? t('Public profile live') : t('Live link ready');
  const step1ActiveLabel = isProfile ? t('Publish profile page') : t('Deploy live link');
  const deployPromptText = isProfile
    ? publishState === 'stopped'
      ? t('Your public profile link is currently paused. Reopen it or create a new link to share.')
      : t('Publish your creator profile page to generate a public link anyone can open to see your games.')
    : publishState === 'stopped'
      ? t('The public link for this game is currently paused. Reopen it or create a new link to share.')
      : t('Deploy this game first to generate a public link anyone can open and play right away.');
  const signInPromptText = isProfile
    ? t('Sign in with your OpenDesign account to publish your creator profile and create a shareable link.')
    : t('Sign in with your OpenDesign account to deploy this game and create a shareable link.');
  const deployButtonLabel = activeOp === 'publish'
    ? t('Deploying…')
    : isProfile
      ? t('Publish profile & get link')
      : t('Deploy & get link');
  const lockedPlaceholderText = isProfile
    ? t('Publish first to unlock your public profile link and social share buttons.')
    : t('Deploy first to unlock your playable link and social share buttons.');

  const modal = (
    <div
      ref={backdropRef}
      className="om-game-modal-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="om-game-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="om-game-share-title"
        tabIndex={-1}
      >
        <div className="om-game-modal-head">
          <div className="om-game-modal-title-group">
            <h2 id="om-game-share-title">
              {isProfile ? t('Share creator profile') : t('Share game')}
            </h2>
            <p>{t('Invite friends to play or remix on social platforms.')}</p>
          </div>
          <Tooltip label={translate('Close')} portalContainer={backdropRef}>
            <IconButton
              variant="plain"
              type="button"
              className="om-game-modal-close"
              aria-label={translate('Close')}
              onClick={onClose}
              icon={<RemixIcon name="close-line" size={18} />}
            />
          </Tooltip>
        </div>

        <div className="om-game-modal-body">
          <div className="om-game-share-preview">
            {target.kind === 'game' ? (
              <>
                {gameCover && (
                  <img
                    className="om-game-share-cover"
                    src={gameCover}
                    alt=""
                    onError={event => {
                      const el = event.currentTarget;
                      if (gameFallbackCover && el.dataset.fallbackApplied !== '1' && el.src !== gameFallbackCover) {
                        el.dataset.fallbackApplied = '1';
                        el.src = gameFallbackCover;
                      }
                    }}
                  />
                )}
                <div className="om-persona-choice-copy">
                  <strong>{target.title}</strong>
                  <span>
                    {target.creatorHandle} · {t('{count} plays', { count: formatCommunityCount(displayGamePlays(target.game), locale) })}
                  </span>
                </div>
                <div className="om-game-share-avatar-slot">
                  <GamePixelAvatar
                    avatarId={target.creatorAvatarId}
                    backdrop={target.creatorBackdrop}
                    size={36}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="om-game-share-avatar-slot">
                  <GamePixelAvatar
                    avatarId={target.persona.avatarId}
                    backdrop={target.persona.avatarBackdrop}
                    size={44}
                  />
                </div>
                <div className="om-persona-choice-copy">
                  <strong>{target.persona.displayName}</strong>
                  <span>
                    @{target.persona.username} · {t('{count} games', { count: target.gamesCount })} · {t('{count} plays', { count: formatCommunityCount(target.totalPlays, locale) })}
                  </span>
                </div>
              </>
            )}
          </div>

          {requiresDeployStep && (
            <div className="om-share-stepper" aria-label={t('Deploy & share steps')}>
              <span
                className="om-share-step-chip"
                data-active={!step2Unlocked ? 'true' : undefined}
                data-done={step2Unlocked ? 'true' : undefined}
              >
                <span className="om-share-step-num" aria-hidden="true">
                  {step2Unlocked ? <RemixIcon name="check-line" size={12} /> : '1'}
                </span>
                <span>{step2Unlocked ? step1DoneLabel : step1ActiveLabel}</span>
              </span>
              <RemixIcon name="arrow-right-s-line" size={14} className="om-share-step-arrow" />
              <span
                className="om-share-step-chip"
                data-active={step2Unlocked ? 'true' : undefined}
              >
                <span className="om-share-step-num" aria-hidden="true">2</span>
                <span>{t('Copy & share')}</span>
              </span>
            </div>
          )}

          {requiresDeployStep && !step2Unlocked && (
            <div className="om-game-share-deploy-card" data-testid="game-share-deploy-step">
              {statusLoading && !accountResolved ? (
                <div className="om-game-share-deploy-row">
                  <span className="om-game-share-deploy-status">
                    <RemixIcon name="loader-4-line" size={16} className="om-sa-spin" />
                    <span>{t('Checking live link status…')}</span>
                  </span>
                </div>
              ) : signedIn ? (
                <div className="om-game-share-deploy-row">
                  <p className="om-game-share-deploy-desc">{deployPromptText}</p>
                  <div className="om-game-share-deploy-actions">
                    {publishState === 'stopped' ? (
                      <>
                        <Button
                          variant="plain"
                          type="button"
                          className="om-persona-btn-primary"
                          disabled={Boolean(activeOp)}
                          onClick={() => void runDeploy('resume')}
                        >
                          <RemixIcon
                            name={activeOp === 'resume' ? 'loader-4-line' : 'refresh-line'}
                            size={15}
                            className={activeOp === 'resume' ? 'om-sa-spin' : undefined}
                          />
                          <span>{activeOp === 'resume' ? t('Deploying…') : translate('Reopen share link')}</span>
                        </Button>
                        <Button
                          variant="plain"
                          type="button"
                          className="om-persona-btn-tonal"
                          disabled={Boolean(activeOp)}
                          onClick={() => void runDeploy('new_link')}
                        >
                          <RemixIcon name="upload-line" size={15} />
                          <span>{translate('Publish new link')}</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-primary"
                        disabled={Boolean(activeOp)}
                        onClick={() => void runDeploy('publish')}
                      >
                        <RemixIcon
                          name={activeOp === 'publish' ? 'loader-4-line' : 'upload-line'}
                          size={15}
                          className={activeOp === 'publish' ? 'om-sa-spin' : undefined}
                        />
                        <span>{deployButtonLabel}</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : authorizing ? (
                <div className="om-game-share-deploy-row">
                  <span className="om-game-share-deploy-status">
                    <RemixIcon name="loader-4-line" size={16} className="om-sa-spin" />
                    <span>{translate('Complete OpenDesign sign-in in your browser…')}</span>
                  </span>
                  {account?.userCode && <code className="om-game-share-auth-code">{account.userCode}</code>}
                  <div className="om-game-share-deploy-actions">
                    {account?.authorizationUrl && (
                      <a
                        className="om-persona-btn-primary"
                        href={account.authorizationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>{translate('Open sign-in page')}</span>
                        <RemixIcon name="external-link-line" size={14} />
                      </a>
                    )}
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      disabled={authBusy}
                      onClick={() => void handleAccountAction('cancel')}
                    >
                      <span>{translate('Cancel sign-in')}</span>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="om-game-share-deploy-row">
                  <p className="om-game-share-deploy-desc">{signInPromptText}</p>
                  <div className="om-game-share-deploy-actions">
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-primary"
                      disabled={authBusy}
                      onClick={() => void handleAccountAction('login')}
                    >
                      <RemixIcon name={authBusy ? 'loader-4-line' : 'login-box-line'} size={15} className={authBusy ? 'om-sa-spin' : undefined} />
                      <span>{isProfile ? t('Sign in & publish') : t('Sign in & deploy')}</span>
                    </Button>
                  </div>
                </div>
              )}

              {statusError && (
                <div className="om-game-share-error" role="alert">
                  <span>{statusError}</span>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-tonal"
                    disabled={statusLoading || Boolean(activeOp)}
                    onClick={() => void refreshStatus()}
                  >
                    <span>{translate('Retry')}</span>
                  </Button>
                </div>
              )}
            </div>
          )}

          {step2Unlocked && (
            <>
              {cloudPublishedUrl && (
                <div className="om-game-share-live-bar">
                  <span className="om-game-share-live-status">
                    <span className="om-game-share-live-dot" aria-hidden="true" />
                    <span>
                      {deployNotice === 'copied'
                        ? t('Deployed! Playable link copied')
                        : step1DoneLabel}
                    </span>
                  </span>
                  <div className="om-game-share-deploy-actions">
                    {publishStatus?.freshness === 'outdated' && (
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-tonal"
                        disabled={Boolean(activeOp)}
                        onClick={() => void runDeploy('publish')}
                      >
                        <RemixIcon
                          name={activeOp === 'publish' ? 'loader-4-line' : 'refresh-line'}
                          size={14}
                          className={activeOp === 'publish' ? 'om-sa-spin' : undefined}
                        />
                        <span>{activeOp === 'publish' ? t('Deploying…') : translate('Update live link')}</span>
                      </Button>
                    )}
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      disabled={Boolean(activeOp)}
                      onClick={() => void runStopSharing()}
                    >
                      <RemixIcon
                        name={activeOp === 'stop' ? 'loader-4-line' : 'eye-off-line'}
                        size={14}
                        className={activeOp === 'stop' ? 'om-sa-spin' : undefined}
                      />
                      <span>{translate('Stop sharing')}</span>
                    </Button>
                  </div>
                </div>
              )}

              <div className="om-game-share-link-row" data-testid="game-share-link-row">
                <RemixIcon name="link" size={15} className="om-game-share-link-icon" />
                <span className="om-game-share-link-url" title={sharePayload.url}>
                  {sharePayload.url}
                </span>
                <Tooltip label={translate('Open in new window')} portalContainer={backdropRef}>
                  <a
                    className="om-persona-icon-btn"
                    href={sharePayload.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={translate('Open in new window')}
                  >
                    <RemixIcon name="external-link-line" size={15} />
                  </a>
                </Tooltip>
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-btn-primary"
                  onClick={() => void handleCopyLink()}
                >
                  <RemixIcon name={copiedKey === 'link' ? 'check-line' : 'file-copy-line'} size={15} />
                  <span>{copiedKey === 'link' ? t('Copied') : translate('Copy link')}</span>
                </Button>
              </div>

              <div className="om-game-share-copy-box" data-testid="game-share-message-box">
                <div className="om-game-share-copy-main">
                  <span className="om-game-share-copy-label">{t('Share message')}</span>
                  <div className="om-game-share-copy-text">{sharePayload.copyText}</div>
                </div>
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-btn-tonal"
                  onClick={() => void handleCopyMessage()}
                >
                  <RemixIcon name={copiedKey === 'message' ? 'check-line' : 'file-copy-line'} size={15} />
                  <span>{copiedKey === 'message' ? t('Copied') : t('Copy message')}</span>
                </Button>
              </div>
            </>
          )}

          {!step2Unlocked && (
            <div className="om-game-share-copy-box" data-locked="true">
              <div className="om-game-share-copy-text">{lockedPlaceholderText}</div>
            </div>
          )}

          <div
            className="om-social-share-grid"
            data-locked={!step2Unlocked ? 'true' : undefined}
          >
            {sharePayload.platforms.map(entry => {
              const label = t(PLATFORM_LABELS[entry.platform]);
              if (step2Unlocked && entry.mode === 'intent' && entry.shareUrl) {
                return (
                  <a
                    key={entry.platform}
                    href={entry.shareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="om-social-share-button"
                    data-platform={entry.platform}
                    onClick={() => onShared?.(entry.platform)}
                  >
                    <span className="om-social-share-badge">
                      <GameSocialPlatformIcon platform={entry.platform} size={36} />
                    </span>
                    <span>{label}</span>
                  </a>
                );
              }
              return (
                <Button
                  key={entry.platform}
                  variant="plain"
                  type="button"
                  disabled={!step2Unlocked}
                  className="om-social-share-button"
                  data-platform={entry.platform}
                  onClick={() => void handleCopyAndOpen(entry.platform, entry.entryUrl)}
                >
                  <span className="om-social-share-badge">
                    <GameSocialPlatformIcon platform={entry.platform} size={36} />
                  </span>
                  <span>{label}</span>
                </Button>
              );
            })}
          </div>
        </div>
      </div>
      <StudioToastViewport {...toast} />
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
}
