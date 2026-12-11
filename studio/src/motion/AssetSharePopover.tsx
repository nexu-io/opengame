import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssetVersion, LibraryAsset } from '../../../shared/asset-library';
import type { AssetShareMutationMode, AssetShareRecord } from '../../../shared/asset-share';
import { Popover } from '../components/ui/Popover';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { assetShareClient } from './assetShareClient';
import './assetSharePopover.css';

export interface AssetSharePopoverProps {
  asset: LibraryAsset;
  version: AssetVersion;
  versionNumber: number;
  active?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  onNotify?: (message: string, variant?: 'info' | 'error') => void;
}

type ActiveMutation = AssetShareMutationMode | 'stop' | null;
type ShareNotice = 'created_copied' | 'rotated_copied' | 'ready_to_copy' | null;

/**
 * Cloud library version-pinned share popover (OPEND-6768 / ASSET-17).
 * Manages creating, copying, rotating, reopening, and disabling a read-only share link
 * strictly locked to `(asset.id, version.id)`.
 */
export function AssetSharePopover({
  asset,
  version,
  versionNumber,
  active = true,
  disabled = false,
  readOnly = false,
  onNotify,
}: AssetSharePopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [share, setShare] = useState<AssetShareRecord | null>(null);
  const [activeOp, setActiveOp] = useState<ActiveMutation>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<ShareNotice>(null);

  // Request bookkeeping is split per lifecycle so a status refresh and a mutation can never
  // deadlock or clobber each other:
  // - versionGen invalidates everything when the inspected asset/version changes.
  // - refreshGen supersedes an in-flight status refresh (it owns the Refresh spinner).
  // - mutationGen + mutationInFlight mark the mutation that owns `activeOp` and the share state.
  // - stateGen decides which response may write the authoritative `share`/`error` state.
  const versionGenRef = useRef(0);
  const refreshGenRef = useRef(0);
  const mutationGenRef = useRef(0);
  const mutationInFlightRef = useRef(false);
  const stateGenRef = useRef(0);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const tRef = useRef(t);
  tRef.current = t;

  // Reset state whenever the inspected asset or pinned version changes so stale URLs never bleed across versions.
  useEffect(() => {
    versionGenRef.current += 1;
    refreshGenRef.current += 1;
    mutationGenRef.current += 1;
    mutationInFlightRef.current = false;
    stateGenRef.current += 1;
    setOpen(false);
    setLoading(false);
    setLoaded(false);
    setShare(null);
    setActiveOp(null);
    setError(null);
    setCopied(false);
    setNotice(null);
  }, [asset.id, version.id]);

  // Dismiss floating popover immediately when navigating away from the asset view.
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const refreshStatus = useCallback(async () => {
    const versionGen = versionGenRef.current;
    const refreshGen = ++refreshGenRef.current;
    const stateGen = ++stateGenRef.current;
    const isCurrentRefresh = () =>
      versionGen === versionGenRef.current && refreshGen === refreshGenRef.current;
    // A mutation that started while this refresh was in flight owns the authoritative share state,
    // so a late status response must not overwrite the post-mutation share.
    const canWriteShare = () =>
      isCurrentRefresh() && stateGen === stateGenRef.current && !mutationInFlightRef.current;
    setLoading(true);
    setError(null);
    try {
      const response = await assetShareClient.getStatus(asset.id, version.id);
      if (!canWriteShare()) return;
      setShare(response.share);
      setLoaded(true);
    } catch (err) {
      if (!canWriteShare()) return;
      setError(err instanceof Error ? err.message : tRef.current('Could not check share status'));
    } finally {
      // The spinner belongs to the refresh lifecycle only, so it is released even when a newer
      // refresh or mutation has taken over the share state.
      if (isCurrentRefresh()) setLoading(false);
    }
  }, [asset.id, version.id]);

  useEffect(() => {
    if (!open) {
      setNotice(null);
      return;
    }
    void refreshStatus();
  }, [open, refreshStatus]);

  const copyShareUrl = useCallback(
    async (url: string, notifyUser = true): Promise<boolean> => {
      let ok = false;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(url);
        ok = true;
      } catch {
        ok = false;
      }

      if (ok) {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
        if (notifyUser) onNotifyRef.current?.(t('Share link copied'), 'info');
        return true;
      }

      setCopied(false);
      if (notifyUser) onNotifyRef.current?.(t('Could not copy share link'), 'error');
      return false;
    },
    [t],
  );

  const runMutation = useCallback(
    async (op: Exclude<ActiveMutation, null>, copyOnSuccess = false) => {
      if (readOnly || activeOp) return;
      const versionGen = versionGenRef.current;
      const mutationGen = ++mutationGenRef.current;
      mutationInFlightRef.current = true;
      const isCurrentMutation = () =>
        versionGen === versionGenRef.current && mutationGen === mutationGenRef.current;
      // Supersede any in-flight status refresh so its stale response cannot overwrite the share
      // state this mutation is about to publish, and clear its spinner so the Refresh button never
      // remains stuck loading.
      refreshGenRef.current += 1;
      stateGenRef.current += 1;
      setLoading(false);
      setActiveOp(op);
      setError(null);
      setNotice(null);
      try {
        const result =
          op === 'stop'
            ? await assetShareClient.stop(asset.id, version.id)
            : await assetShareClient.mutate(asset.id, version.id, op);
        if (!isCurrentMutation()) return;
        setShare(result.share);
        setLoaded(true);

        if (op === 'stop') {
          setCopied(false);
          onNotifyRef.current?.(t('Share link disabled'), 'info');
          return;
        }

        if (op === 'resume') {
          onNotifyRef.current?.(t('Share link reopened'), 'info');
          return;
        }

        const copiedLink = Boolean(copyOnSuccess && result.share.url) && (await copyShareUrl(result.share.url!, false));
        if (!isCurrentMutation()) return;

        if (op === 'rotate') {
          if (copiedLink) {
            setNotice('rotated_copied');
            onNotifyRef.current?.(t('Share link rotated and copied'), 'info');
          } else {
            setNotice('ready_to_copy');
            onNotifyRef.current?.(t('Share link rotated — previous link disabled'), 'info');
          }
          return;
        }

        if (copiedLink) {
          setNotice('created_copied');
          onNotifyRef.current?.(t('Share link created and copied'), 'info');
        } else if (result.share.url) {
          setNotice('ready_to_copy');
          onNotifyRef.current?.(t('Share link ready — click Copy share link'), 'info');
        }
      } catch (err) {
        if (!isCurrentMutation()) return;
        const message = err instanceof Error ? err.message : t('Could not update share link');
        setError(message);
        onNotifyRef.current?.(message, 'error');
      } finally {
        // Always settle this mutation, even when a status refresh ran while it was in flight
        // (closing and reopening the popover triggers one): otherwise `activeOp` would stay set and
        // every control in the popover would remain disabled.
        if (isCurrentMutation()) {
          // Publish the post-mutation share state as authoritative for any older in-flight refresh.
          stateGenRef.current += 1;
          mutationInFlightRef.current = false;
          setActiveOp(null);
        }
      }
    },
    [activeOp, asset.id, copyShareUrl, readOnly, t, version.id],
  );

  const isActive = share?.status === 'active' && Boolean(share.url);
  const isStopped = share?.status === 'stopped';
  const mutating = activeOp !== null;

  const handleToggleAccess = () => {
    if (readOnly || mutating || (loading && !loaded)) return;
    if (isActive) void runMutation('stop');
    else if (isStopped) void runMutation('resume');
    else void runMutation('create', true);
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      initialFocus={false}
      aria-label={t('Cloud share')}
      className="om-asset-share-popover"
      trigger={
        <Button
          variant="ghost"
          type="button"
          disabled={disabled}
          className="om-button om-asset-share-trigger"
          data-active={open || undefined}
          data-live={isActive || undefined}
          aria-label={t('Share')}
          aria-expanded={open}
        >
          <RemixIcon name="share-forward-line" size={15} />
          <span>{t('Share')}</span>
          {isActive && <span className="om-asset-share-dot" aria-hidden="true" />}
        </Button>
      }
    >
      <div className="om-asset-share-head">
        <div className="om-asset-share-head-title">
          <strong>{t('Share')}</strong>
          <span className="om-asset-share-pill">V{versionNumber}</span>
          {isActive && (
            <span className="om-asset-share-pill" data-state="active">
              {t('Sharing')}
            </span>
          )}
          {isStopped && <span className="om-asset-share-pill">{t('Disabled')}</span>}
        </div>
        <div className="om-asset-share-head-actions">
          <IconButton
            variant="plain"
            className="om-asset-share-head-btn"
            aria-label={t('Refresh status')}
            title={t('Refresh status')}
            disabled={loading || mutating}
            onClick={() => void refreshStatus()}
            icon={
              <RemixIcon
                name="refresh-line"
                size={15}
                className={loading ? 'om-asset-share-spin' : undefined}
              />
            }
          />
          <IconButton
            variant="plain"
            className="om-asset-share-head-btn"
            aria-label={t('Close')}
            title={t('Close')}
            onClick={() => setOpen(false)}
            icon={<RemixIcon name="close-line" size={15} />}
          />
        </div>
      </div>

      <div className="om-asset-share-row">
        <div className="om-asset-share-row-text">
          <strong>{t('Link access')}</strong>
          <span>
            {t(
              'Anyone with the link can view V{version} read-only. Source projects and workspace assets stay private.',
              { version: versionNumber },
            )}
          </span>
        </div>
        <Button
          variant="plain"
          type="button"
          role="switch"
          aria-checked={isActive}
          aria-label={t('Link access')}
          disabled={readOnly || mutating || (loading && !loaded)}
          className="om-asset-share-switch"
          onClick={handleToggleAccess}
        >
          <span className="om-asset-share-switch-thumb" aria-hidden="true" />
        </Button>
      </div>

      {isStopped && (
        <p className="om-asset-share-notice" role="status">
          {t('This share link is disabled. Reopen it or generate a new link to share again.')}
        </p>
      )}

      {isActive && notice && (
        <div className="om-asset-share-confirm" role="status">
          <RemixIcon name="checkbox-circle-line" size={14} />
          <span>
            {notice === 'created_copied'
              ? t('Share link created and copied')
              : notice === 'rotated_copied'
                ? t('Share link rotated and copied')
                : t('Share link ready — click Copy share link')}
          </span>
        </div>
      )}

      {isActive && share?.url && (
        <div className="om-asset-share-url-row">
          <RemixIcon name="link" size={13} />
          <span className="om-asset-share-url-text" title={share.url}>
            {share.url}
          </span>
          <a
            className="om-asset-share-url-open"
            href={share.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('Open in new window')}
          >
            <RemixIcon name="external-link-line" size={13} />
          </a>
        </div>
      )}

      {error && (
        <div className="om-asset-share-error" role="alert">
          <RemixIcon name="error-warning-line" size={14} />
          <span>{error}</span>
        </div>
      )}

      <div className="om-asset-share-actions">
        {isActive && share?.url ? (
          <>
            <Button
              variant="plain"
              type="button"
              className="om-asset-share-btn om-asset-share-btn--primary"
              disabled={mutating}
              onClick={() => void copyShareUrl(share.url!)}
            >
              <RemixIcon name={copied ? 'check-line' : 'link'} size={15} />
              <span>{t(copied ? 'Share link copied' : 'Copy share link')}</span>
            </Button>
            {!readOnly && (
              <div className="om-asset-share-secondary-row">
                <Button
                  variant="plain"
                  type="button"
                  className="om-asset-share-btn om-asset-share-btn--tonal"
                  disabled={mutating}
                  onClick={() => void runMutation('rotate', true)}
                >
                  <RemixIcon
                    name={activeOp === 'rotate' ? 'loader-4-line' : 'refresh-line'}
                    size={15}
                    className={activeOp === 'rotate' ? 'om-asset-share-spin' : undefined}
                  />
                  <span>{t(activeOp === 'rotate' ? 'Rotating link…' : 'Rotate link')}</span>
                </Button>
                <Button
                  variant="plain"
                  type="button"
                  className="om-asset-share-btn om-asset-share-btn--danger"
                  disabled={mutating}
                  onClick={() => void runMutation('stop')}
                >
                  <RemixIcon
                    name={activeOp === 'stop' ? 'loader-4-line' : 'link-unlink'}
                    size={15}
                    className={activeOp === 'stop' ? 'om-asset-share-spin' : undefined}
                  />
                  <span>{t(activeOp === 'stop' ? 'Disabling link…' : 'Disable link')}</span>
                </Button>
              </div>
            )}
          </>
        ) : isStopped ? (
          <>
            <Button
              variant="plain"
              type="button"
              className="om-asset-share-btn om-asset-share-btn--primary"
              disabled={readOnly || mutating}
              onClick={() => void runMutation('resume')}
            >
              <RemixIcon
                name={activeOp === 'resume' ? 'loader-4-line' : 'refresh-line'}
                size={15}
                className={activeOp === 'resume' ? 'om-asset-share-spin' : undefined}
              />
              <span>{t(activeOp === 'resume' ? 'Reopening share link…' : 'Reopen share link')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-asset-share-btn om-asset-share-btn--tonal"
              disabled={readOnly || mutating}
              onClick={() => void runMutation('rotate', true)}
            >
              <RemixIcon
                name={activeOp === 'rotate' ? 'loader-4-line' : 'link'}
                size={15}
                className={activeOp === 'rotate' ? 'om-asset-share-spin' : undefined}
              />
              <span>{t(activeOp === 'rotate' ? 'Rotating link…' : 'Generate new link')}</span>
            </Button>
          </>
        ) : (
          <Button
            variant="plain"
            type="button"
            className="om-asset-share-btn om-asset-share-btn--primary"
            disabled={readOnly || mutating || (loading && !loaded)}
            onClick={() => void runMutation('create', true)}
          >
            <RemixIcon
              name={activeOp === 'create' ? 'loader-4-line' : 'share-forward-line'}
              size={15}
              className={activeOp === 'create' ? 'om-asset-share-spin' : undefined}
            />
            <span>{t(activeOp === 'create' ? 'Creating share link…' : 'Create & copy share link')}</span>
          </Button>
        )}
      </div>

      <div className="om-asset-share-meta">
        <span>{t('Pinned to V{version} · Read-only', { version: versionNumber })}</span>
        {share && <span>{t('Link #{count}', { count: share.rotationVersion })}</span>}
      </div>
    </Popover>
  );
}
